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
import type {
  DeviceOperationContext,
  DeviceRegistryCore,
  DeviceRuntimeSnapshot,
} from "../registry-core";
import { bytesToHex, firmwareMismatchError, recordFromSerialProbe } from "../registry-probes";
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
  records: DeviceRecord[];
  input: UsbSerialInput;
  operationContext?: DeviceOperationContext;
  operationPreviousRecord?: DeviceRecord;
  previousRuntimeClosed: boolean;
  previousRuntimeSnapshot?: DeviceRuntimeSnapshot;
  openedTransport: WebSerialTransport | null;
  transportRef: WebSerialTransport | null;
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
        if (frame.type === "log") session.pendingLogs.push(serialLogFromFrame(frame));
        if (frame.type === "error") {
          session.pendingLogs.push(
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
        session.pendingLogs.push(log);
        return;
      }
      appendSerialLogToSession(session.core, log, deviceId);
    },
    onClose: (error?: unknown) => {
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

function buildSerialTarget(
  session: SerialConnectSession,
  identity: Identity,
  protocol: string,
): DeviceTarget {
  return {
    deviceId: identity.device_id,
    baseUrl: `serial:${identity.device_id}`,
    alias: session.input.alias?.trim() || identity.hostname,
    location: session.input.location?.trim() || "USB",
    addedAt: new Date().toISOString(),
    transport: "serial",
    preferredTransport: "serial",
    rememberedChannels: {
      serial: {
        seenAt: new Date().toISOString(),
      },
    },
    serialProtocol: protocol,
  };
}

async function probeSerialDevice(
  session: SerialConnectSession,
  transport: WebSerialTransport,
): Promise<{ ok: true; probe: SerialProbe } | { ok: false; result: AddDeviceResult }> {
  const hello = await transport.hello();
  const status = await transport.requestStatus();
  const settings = await loadUsbProbeSettings(hello, transport);
  const identity = hello.identity;
  const firmwareMatch = await findFirmwareArtifactForIdentity(identity);
  if (!firmwareMatch && !session.input.ignoreFirmwareMismatch) {
    await transport.close().catch(() => undefined);
    session.openedTransport = null;
    return {
      ok: false,
      result: {
        ok: false,
        error: firmwareMismatchError(identity),
      },
    };
  }
  const target = buildSerialTarget(session, identity, hello.protocol);
  const decoderArtifact =
    firmwareMatch?.source === "github_release"
      ? await findBundledFirmwareArtifact(identity)
      : firmwareMatch?.artifact;
  const bundledElfPath = decoderArtifact ? firmwareArtifactElfPath(decoderArtifact) : null;
  return {
    ok: true,
    probe: {
      hello,
      status,
      settings,
      identity,
      firmwareMatch,
      target,
      bundledElfPath,
    },
  };
}

function serialOperationCurrent(session: SerialConnectSession): boolean {
  return (
    !session.operationContext ||
    session.currentDeviceOperation(
      session.operationContext.deviceId,
      session.operationContext.token,
    )
  );
}

async function configureSerialSession(
  session: SerialConnectSession,
  transport: WebSerialTransport,
  probe: SerialProbe,
): Promise<AddDeviceResult | null> {
  if (
    session.operationContext &&
    (session.operationContext.deviceId !== probe.identity.device_id ||
      !serialOperationCurrent(session))
  ) {
    await transport.close().catch(() => undefined);
    session.openedTransport = null;
    return staleAddDeviceResult();
  }
  const identityPreviousRecord = session.records.find(
    (candidate) => candidate.target.deviceId === probe.identity.device_id,
  );
  if (identityPreviousRecord && identityPreviousRecord !== session.operationPreviousRecord) {
    const closedRuntime = await session.closeDeviceRuntime(
      probe.identity.device_id,
      identityPreviousRecord,
    );
    if (session.operationContext && !serialOperationCurrent(session)) {
      await transport.close().catch(() => undefined);
      session.openedTransport = null;
      session.markClosedRuntimeUnavailable(identityPreviousRecord, closedRuntime);
      return staleAddDeviceResult();
    }
  }
  session.core.serialSessions.current.set(probe.identity.device_id, transport);
  transport.setDefmtDecoder(
    probe.bundledElfPath
      ? (frame) =>
          decodeDefmtFrame({
            elf_path: probe.bundledElfPath ?? "",
            frame_hex: bytesToHex(frame),
          })
      : null,
  );
  if (session.operationContext && !serialOperationCurrent(session)) {
    session.core.serialSessions.current.delete(probe.identity.device_id);
    await transport.close().catch(() => undefined);
    session.openedTransport = null;
    return staleAddDeviceResult();
  }
  return null;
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

async function commitSerialRecord(
  session: SerialConnectSession,
  transport: WebSerialTransport,
  probe: SerialProbe,
): Promise<AddDeviceResult> {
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
  if (session.operationContext && !serialOperationCurrent(session)) {
    session.core.serialSessions.current.delete(probe.identity.device_id);
    await transport.close().catch(() => undefined);
    session.openedTransport = null;
    return staleAddDeviceResult();
  }
  session.invalidateDeviceReads(probe.identity.device_id);
  session.core.setRecords((current) => upsertRecord(current, record));
  session.openedTransport = null;
  return { ok: true, record };
}

async function recoverSerialConnectFailure(
  session: SerialConnectSession,
  error: unknown,
): Promise<AddDeviceResult> {
  await session.openedTransport?.close().catch(() => undefined);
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
        records,
        input,
        operationContext,
        operationPreviousRecord: operationContext
          ? records.find((candidate) => candidate.target.deviceId === operationContext.deviceId)
          : undefined,
        previousRuntimeClosed: false,
        openedTransport: null,
        transportRef: null,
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
        if (session.operationPreviousRecord) {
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
        const probed = await probeSerialDevice(session, transport);
        if (!probed.ok) return probed.result;
        const configured = await configureSerialSession(session, transport, probed.probe);
        if (configured) return configured;
        return await commitSerialRecord(session, transport, probed.probe);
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
      await session?.close();
      if (!currentDeviceOperation(deviceId, operationToken)) return;
      core.setRecords((current) =>
        current.map((record) =>
          record.target.deviceId === deviceId
            ? {
                ...record,
                connectionState: "offline",
                streamState: "idle",
                serial: record.serial ? { ...record.serial, connected: false } : record.serial,
                lastUpdated: new Date().toISOString(),
              }
            : record,
        ),
      );
    },
    [core, currentDeviceOperation, invalidateDeviceReads],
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
