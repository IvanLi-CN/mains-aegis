import { useCallback } from "react";
import { decodeDefmtFrame } from "../../api/client";
import type {
  DeviceRecord,
  DeviceSettings,
  DeviceTarget,
  FirmwareArtifactMatch,
  Identity,
  SerialLogEntry,
  SerialTraceEntry,
  UpsStatus,
} from "../../api/types";
import {
  findBundledFirmwareArtifact,
  findFirmwareArtifactForIdentity,
  firmwareArtifactElfPath,
  firmwareCatalogSourceLabel,
} from "../../firmware/catalog";
import {
  errorFromSerialFailure,
  isWebSerialSupported,
  type SerialFrame,
  type SerialHelloFrame,
  type SerialPortLike,
  type SerialTraceEvent,
  WebSerialTransport,
} from "../../serial/transport";
import type { AddDeviceInput, AddDeviceResult } from "../context";
import {
  DEVD_SERIAL_SESSION_LIMITS,
  type DeviceOperationContext,
  type DeviceRegistryCore,
  type DeviceRuntimeSnapshot,
} from "../registry-core";
import {
  acceptsFirmwareMismatch,
  bytesToHex,
  firmwareMismatchError,
  recordFromSerialProbe,
} from "../registry-probes";
import { staleAddDeviceResult, upsertRecord } from "../registry-records";
import { loadUsbProbeSettings, serialLogFromFrame, serialTraceFromEvent } from "../registry-serial";
import {
  appendSerialLogToSession,
  appendSerialTraceToSession,
  findSessionDeviceId,
  handleSerialFrame,
} from "../registry-serial-session";
import type { DeviceReads } from "./use-device-reads";
import type { DeviceRuntime } from "./use-device-runtime";

type UsbSerialInput = Pick<AddDeviceInput, "alias" | "location" | "ignoreFirmwareMismatch">;

type SerialConnectSession = {
  core: DeviceRegistryCore;
  generation: number;
  input: UsbSerialInput;
  operationContext?: DeviceOperationContext;
  operationPreviousRecord?: DeviceRecord;
  previousRuntimeClosed: boolean;
  previousRuntimeSnapshot?: DeviceRuntimeSnapshot;
  openedTransport: WebSerialTransport | null;
  transportRef: WebSerialTransport | null;
  disconnected: boolean;
  pendingLogs: SerialLogEntry[];
  pendingTrace: SerialTraceEntry[];
  currentDeviceOperation: DeviceReads["currentDeviceOperation"];
  invalidateDeviceReads: DeviceReads["invalidateDeviceReads"];
  setRecordError: DeviceReads["setRecordError"];
  closeDeviceRuntime: DeviceRuntime["closeDeviceRuntime"];
  markClosedRuntimeUnavailable: DeviceRuntime["markClosedRuntimeUnavailable"];
  markDeviceRuntimeUnavailable: DeviceRuntime["markDeviceRuntimeUnavailable"];
  restorePreviousRuntime: DeviceRuntime["restorePreviousRuntime"];
};

type SerialProbe = {
  hello: SerialHelloFrame;
  status: UpsStatus;
  settings: DeviceSettings | null;
  identity: Identity;
  firmwareMatch: FirmwareArtifactMatch | null;
  target: DeviceTarget;
  bundledElfPath: string | null;
};

export type UsbSerialConnections = {
  connectUsbSerialDevice: (
    input?: UsbSerialInput,
    operationContext?: DeviceOperationContext,
  ) => Promise<AddDeviceResult>;
  disconnectUsbSerialDevice: (deviceId: string) => Promise<void>;
  prepareWebSerialFlashPort: (deviceId: string) => Promise<SerialPortLike | null>;
};

function serialTransportHandlers(session: SerialConnectSession) {
  return {
    onFrame: (frame: SerialFrame) => {
      const deviceId = session.transportRef
        ? findSessionDeviceId(session.core, session.transportRef)
        : null;
      if (!deviceId) {
        if (frame.type === "log") bufferProbeLog(session, serialLogFromFrame(frame));
        if (frame.type === "error") {
          bufferProbeLog(
            session,
            serialLogFromFrame({
              type: "log",
              level: "error",
              target: "usb_cdc",
              message: `${frame.error.code}: ${frame.error.message}`,
            }),
          );
        }
        return;
      }
      handleSerialFrame(session.core, frame, deviceId);
    },
    onTrace: (entry: SerialTraceEvent) => {
      const deviceId = session.transportRef
        ? findSessionDeviceId(session.core, session.transportRef)
        : null;
      if (!deviceId) {
        if (session.pendingTrace.length === DEVD_SERIAL_SESSION_LIMITS.traceLimit)
          session.pendingTrace.shift();
        session.pendingTrace.push(serialTraceFromEvent(entry));
        return;
      }
      appendSerialTraceToSession(session.core, entry, deviceId);
    },
    onDefmtLog: (decoded: { level: string; target: string; message: string }) => {
      const log = serialLogFromFrame({
        type: "log",
        level: decoded.level,
        target: decoded.target,
        message: decoded.message,
      });
      const deviceId = session.transportRef
        ? findSessionDeviceId(session.core, session.transportRef)
        : null;
      if (!deviceId) {
        bufferProbeLog(session, log);
        return;
      }
      appendSerialLogToSession(session.core, log, deviceId);
    },
    onClose: (error?: unknown) => {
      session.disconnected = true;
      if (!session.transportRef) return;
      const deviceId = findSessionDeviceId(session.core, session.transportRef);
      if (!deviceId) return;
      session.core.serialSessions.current.delete(deviceId);
      session.setRecordError(
        deviceId,
        error
          ? errorFromSerialFailure(error)
          : {
              code: "serial_disconnected",
              message: "USB CDC device disconnected",
              retryable: true,
              details: null,
            },
      );
    },
  };
}

function bufferProbeLog(session: SerialConnectSession, entry: SerialLogEntry) {
  if (session.pendingLogs.length === DEVD_SERIAL_SESSION_LIMITS.logsLimit)
    session.pendingLogs.shift();
  session.pendingLogs.push(entry);
}

function buildSerialTarget(
  session: SerialConnectSession,
  identity: Identity,
  protocol: string,
): DeviceTarget {
  const known = session.core.recordsRef.current.find(
    (record) => record.target.deviceId === identity.device_id,
  )?.target;
  const now = new Date().toISOString();
  return {
    deviceId: identity.device_id,
    baseUrl: `serial:${identity.device_id}`,
    alias: session.input.alias?.trim() || known?.alias || identity.hostname,
    location: session.input.location?.trim() || known?.location || "USB",
    addedAt: known?.addedAt ?? now,
    bridgeAuth: known?.bridgeAuth,
    transport: "serial",
    preferredTransport: "serial",
    rememberedChannels: {
      ...known?.rememberedChannels,
      serial: { seenAt: now },
    },
    serialProtocol: protocol,
  };
}

async function probeSerialDevice(
  session: SerialConnectSession,
  transport: WebSerialTransport,
): Promise<SerialProbe> {
  const hello = await transport.hello();
  const status = await transport.requestStatus();
  const settings = await loadUsbProbeSettings(hello, transport);
  const identity = hello.identity;
  if (session.operationContext && session.operationContext.deviceId !== identity.device_id) {
    throw new Error("The selected USB port belongs to a different device.");
  }
  const firmwareMatch = await findFirmwareArtifactForIdentity(identity);
  if (!firmwareMatch && !acceptsFirmwareMismatch(session.input.ignoreFirmwareMismatch, identity))
    throw { envelope: firmwareMismatchError(identity) };
  const target = buildSerialTarget(session, identity, hello.protocol);
  const decoderArtifact =
    firmwareMatch?.source === "github_release"
      ? await findBundledFirmwareArtifact(identity)
      : firmwareMatch?.artifact;
  const bundledElfPath = decoderArtifact ? firmwareArtifactElfPath(decoderArtifact) : null;
  return { hello, status, settings, identity, firmwareMatch, target, bundledElfPath };
}

function serialOperationCurrent(session: SerialConnectSession): boolean {
  return (
    session.generation === session.core.lifecycleGeneration.current &&
    (!session.operationContext ||
      session.currentDeviceOperation(
        session.operationContext.deviceId,
        session.operationContext.token,
      ))
  );
}

async function configureSerialSession(
  session: SerialConnectSession,
  transport: WebSerialTransport,
  probe: SerialProbe,
): Promise<void> {
  if (!serialOperationCurrent(session)) throw new Error("USB connection was superseded");
  const identityPreviousRecord = session.core.recordsRef.current.find(
    (candidate) => candidate.target.deviceId === probe.identity.device_id,
  );
  if (session.disconnected) throw new Error("USB CDC disconnected during verification");
  if (identityPreviousRecord && !session.previousRuntimeClosed) {
    const closedRuntime = await session.closeDeviceRuntime(
      probe.identity.device_id,
      identityPreviousRecord,
    );
    session.operationPreviousRecord = identityPreviousRecord;
    session.previousRuntimeSnapshot = closedRuntime;
    session.previousRuntimeClosed = true;
  }
  transport.setDefmtDecoder(
    probe.bundledElfPath
      ? (frame) =>
          decodeDefmtFrame({
            elf_path: probe.bundledElfPath ?? "",
            frame_hex: bytesToHex(frame),
          })
      : null,
  );
}

function buildSerialConnectLogs(
  session: SerialConnectSession,
  probe: SerialProbe,
): SerialLogEntry[] {
  return [
    ...session.pendingLogs,
    serialLogFromFrame(
      probe.firmwareMatch
        ? {
            type: "log",
            level: "info",
            target: "firmware_catalog",
            message: `${firmwareCatalogSourceLabel(probe.firmwareMatch.source)} firmware artifact matched: ${probe.firmwareMatch.artifact.artifact_id}`,
          }
        : {
            type: "log",
            level: "warn",
            target: "firmware_catalog",
            message: `No GitHub Release or bundled firmware artifact matches build ${probe.identity.firmware.build_id}; defmt binary remains undecoded`,
          },
    ),
    ...(probe.firmwareMatch?.source === "github_release"
      ? [
          serialLogFromFrame({
            type: "log",
            level: probe.bundledElfPath ? "info" : "warn",
            target: "firmware_catalog",
            message: probe.bundledElfPath
              ? `GitHub Release firmware artifact matched: ${probe.firmwareMatch.artifact.artifact_id}; using bundled ELF for defmt decode`
              : `GitHub Release firmware artifact matched: ${probe.firmwareMatch.artifact.artifact_id}; defmt decode artifact is unavailable locally`,
          }),
        ]
      : []),
    serialLogFromFrame({
      type: "log",
      level: "info",
      target: "web",
      message: "USB CDC connected",
    }),
  ];
}

function commitSerialRecord(
  session: SerialConnectSession,
  transport: WebSerialTransport,
  probe: SerialProbe,
): AddDeviceResult {
  if (session.disconnected) throw new Error("USB CDC disconnected during verification");
  if (!serialOperationCurrent(session)) throw new Error("USB connection was superseded");
  const record = recordFromSerialProbe(
    probe.target,
    {
      identity: probe.identity,
      network: probe.identity.network,
      status: probe.status,
      settings: probe.settings,
    },
    probe.hello.protocol,
    buildSerialConnectLogs(session, probe),
    session.pendingTrace,
  );
  session.invalidateDeviceReads(probe.identity.device_id);
  session.core.serialSessions.current.set(probe.identity.device_id, transport);
  session.core.setRecords((current) => upsertRecord(current, record));
  session.pendingLogs = [];
  session.pendingTrace = [];
  session.openedTransport = null;
  return { ok: true, record };
}

async function recoverSerialConnectFailure(
  session: SerialConnectSession,
  error: unknown,
): Promise<AddDeviceResult> {
  await session.openedTransport?.close().catch(() => undefined);
  if (session.generation !== session.core.lifecycleGeneration.current)
    return staleAddDeviceResult();
  const operationStillCurrent = serialOperationCurrent(session);
  if (session.previousRuntimeClosed && session.operationPreviousRecord && operationStillCurrent) {
    const restored = await session.restorePreviousRuntime(
      session.operationPreviousRecord,
      session.operationContext,
    );
    if (!restored && serialOperationCurrent(session))
      session.markDeviceRuntimeUnavailable(
        session.operationPreviousRecord,
        errorFromSerialFailure(error),
        session.operationContext,
      );
  }
  if (session.operationContext && !serialOperationCurrent(session)) {
    if (session.previousRuntimeClosed && session.operationPreviousRecord)
      session.markClosedRuntimeUnavailable(
        session.operationPreviousRecord,
        session.previousRuntimeSnapshot,
      );
    return staleAddDeviceResult();
  }
  return { ok: false, error: errorFromSerialFailure(error) };
}

export function useUsbSerialConnections(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  reads: DeviceReads,
  runtime: DeviceRuntime,
): UsbSerialConnections {
  const { currentDeviceOperation, invalidateDeviceReads, setRecordError } = reads;
  const {
    captureDeviceRuntime,
    closeDeviceRuntime,
    markClosedRuntimeUnavailable,
    markDeviceRuntimeUnavailable,
    restorePreviousRuntime,
  } = runtime;

  const connectUsbSerialDevice = useCallback(
    async (
      input: UsbSerialInput = {},
      operationContext?: DeviceOperationContext,
    ): Promise<AddDeviceResult> => {
      if (!isWebSerialSupported()) {
        return {
          ok: false,
          error: {
            code: "serial_unsupported",
            message: "This browser does not expose the Web Serial API",
            retryable: false,
            details: null,
          },
        };
      }
      if (
        operationContext &&
        !currentDeviceOperation(operationContext.deviceId, operationContext.token)
      )
        return staleAddDeviceResult();

      const session: SerialConnectSession = {
        core,
        generation: core.lifecycleGeneration.current,
        input,
        operationContext,
        operationPreviousRecord: operationContext
          ? records.find((candidate) => candidate.target.deviceId === operationContext.deviceId)
          : undefined,
        previousRuntimeClosed: false,
        openedTransport: null,
        transportRef: null,
        disconnected: false,
        pendingLogs: [],
        pendingTrace: [],
        currentDeviceOperation,
        setRecordError,
        closeDeviceRuntime,
        markClosedRuntimeUnavailable,
        markDeviceRuntimeUnavailable,
        restorePreviousRuntime,
        invalidateDeviceReads,
      };
      try {
        // Release devd ownership before asking the browser to open that port.
        if (
          session.operationPreviousRecord?.serial?.source === "devd" &&
          session.operationPreviousRecord.serial.connected
        ) {
          session.previousRuntimeSnapshot = captureDeviceRuntime(
            session.operationPreviousRecord.target.deviceId,
          );
          const closedRuntime = await closeDeviceRuntime(
            session.operationPreviousRecord.target.deviceId,
            session.operationPreviousRecord,
          );
          session.previousRuntimeSnapshot = closedRuntime;
          session.previousRuntimeClosed = true;
          if (operationContext && !serialOperationCurrent(session)) {
            markClosedRuntimeUnavailable(
              session.operationPreviousRecord,
              session.previousRuntimeSnapshot,
            );
            return staleAddDeviceResult();
          }
        }
        const transport = await WebSerialTransport.request(serialTransportHandlers(session));
        session.openedTransport = transport;
        session.transportRef = transport;
        if (!serialOperationCurrent(session)) throw new Error("USB connection was superseded");
        const probe = await probeSerialDevice(session, transport);
        await configureSerialSession(session, transport, probe);
        return commitSerialRecord(session, transport, probe);
      } catch (error) {
        return recoverSerialConnectFailure(session, error);
      }
    },
    [
      captureDeviceRuntime,
      closeDeviceRuntime,
      core,
      currentDeviceOperation,
      invalidateDeviceReads,
      markClosedRuntimeUnavailable,
      markDeviceRuntimeUnavailable,
      records,
      restorePreviousRuntime,
      setRecordError,
    ],
  );

  const disconnectUsbSerialDevice = useCallback(
    async (deviceId: string) => {
      const operationToken = invalidateDeviceReads(deviceId);
      const session = core.serialSessions.current.get(deviceId);
      core.serialSessions.current.delete(deviceId);
      core.setRecords((current) =>
        current.map((record) =>
          record.target.deviceId === deviceId
            ? {
                ...record,
                connectionState: "offline",
                streamState: "idle",
                serial: record.serial ? { ...record.serial, connected: false } : record.serial,
              }
            : record,
        ),
      );
      try {
        await session?.close();
      } catch (error) {
        if (currentDeviceOperation(deviceId, operationToken))
          setRecordError(deviceId, errorFromSerialFailure(error));
        throw error;
      }
    },
    [core, currentDeviceOperation, invalidateDeviceReads, setRecordError],
  );

  const prepareWebSerialFlashPort = useCallback(
    async (deviceId: string): Promise<SerialPortLike | null> => {
      invalidateDeviceReads(deviceId);
      const session = core.serialSessions.current.get(deviceId);
      if (!session) return null;
      core.serialSessions.current.delete(deviceId);
      return session.releasePort();
    },
    [core, invalidateDeviceReads],
  );

  return { connectUsbSerialDevice, disconnectUsbSerialDevice, prepareWebSerialFlashPort };
}
