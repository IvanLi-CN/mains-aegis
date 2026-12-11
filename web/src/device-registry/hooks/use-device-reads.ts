import { useCallback } from "react";
import {
  bridgeAuthToken,
  getDevdDeviceIdentity,
  getDevdDeviceSettings,
  getDevdDeviceTrace,
  getDevdSerialSession,
  isTransportErrorEnvelope,
  probeDevice,
  toErrorEnvelope,
} from "../../api/client";
import type { DeviceRecord, DeviceTarget } from "../../api/types";
import { makeMockRecord } from "../../fixtures/mockDevices";
import { errorFromSerialFailure } from "../../serial/transport";
import type { DeviceChannelTransport } from "../context";
import {
  isDevdLeaseInvalidError,
  promoteRememberedHttpEndpoint,
  rememberedDevdChannel,
  rememberedHttpBaseUrls,
  resolvePreferredTransport,
  withRememberedHttpFallback,
} from "../registry-channels";
import { DEVD_SERIAL_SESSION_LIMITS, type DeviceRegistryCore } from "../registry-core";
import {
  assertProbeResultIdentity,
  recordFromDevdDeviceSnapshot,
  recordFromProbe,
} from "../registry-probes";
import {
  appendSerialLog,
  canApplyDeviceRead,
  type DeviceReadRequest,
  type DeviceStatusPatch,
  isDevdSerial,
  liveStatusErrorState,
  mergeDevdSerial,
  mergeDeviceRecord,
  patchSerialStatusRecord,
  recoverReadRecord,
  upsertRecord,
} from "../registry-records";
import { serialLogFromFrame } from "../registry-serial";

type BridgeAuthTarget = Pick<DeviceTarget, "baseUrl" | "bridgeAuth">;

type ReadRuntime = {
  currentDeviceOperation: (deviceId: string, operation: number) => boolean;
  currentDeviceRead: (request: DeviceReadRequest) => boolean;
  setRecordError: (deviceId: string, error: DeviceRecord["error"]) => void;
  resolveBridgeAuthState: (target: BridgeAuthTarget) => Promise<boolean>;
  updateDevdSerialSnapshot: (
    deviceId: string,
    baseUrl: string,
    operationToken?: number,
    readRequest?: DeviceReadRequest,
  ) => Promise<boolean>;
};

type HttpReadState = { baseUrl: string | null };

type SetSerialCommandError = (
  deviceId: string,
  error: DeviceRecord["error"],
  operation?: "command" | "read",
  readRequest?: DeviceReadRequest,
  operationToken?: number,
) => void;

export type DeviceReads = {
  beginDeviceRead: (
    deviceId: string,
    transport: DeviceChannelTransport,
    baseUrl?: string,
  ) => DeviceReadRequest;
  invalidateDeviceReads: (deviceId: string) => number;
  currentDeviceOperation: (deviceId: string, operation: number) => boolean;
  currentDeviceRead: (request: DeviceReadRequest) => boolean;
  setRecordError: (deviceId: string, error: DeviceRecord["error"]) => void;
  setSerialCommandError: SetSerialCommandError;
  markDeviceReadSuccess: (request: DeviceReadRequest, patch?: DeviceStatusPatch) => void;
  refreshDevice: (deviceId: string) => Promise<void>;
  resolveBridgeAuthState: (target: BridgeAuthTarget) => Promise<boolean>;
  updateDevdSerialSnapshot: ReadRuntime["updateDevdSerialSnapshot"];
};

export type ReadFences = Pick<
  DeviceReads,
  | "beginDeviceRead"
  | "invalidateDeviceReads"
  | "currentDeviceOperation"
  | "currentDeviceRead"
  | "setRecordError"
  | "resolveBridgeAuthState"
>;

export type SnapshotReads = Pick<
  DeviceReads,
  "setSerialCommandError" | "markDeviceReadSuccess" | "updateDevdSerialSnapshot"
>;

function applyMockRefresh(core: DeviceRegistryCore, deviceId: string): void {
  core.setRecords((current) =>
    current.map((record) =>
      record.target.deviceId === deviceId
        ? record.target.transport === "serial"
          ? {
              ...record,
              connectionState: "online",
              streamState: "streaming",
              ...liveStatusErrorState(record),
              serial: record.serial ? { ...record.serial, connected: true } : record.serial,
              lastUpdated: new Date().toISOString(),
            }
          : mergeDeviceRecord(record, makeMockRecord(record.target))
        : record,
    ),
  );
}

function markRefreshConnecting(core: DeviceRegistryCore, deviceId: string): void {
  core.setRecords((current) =>
    current.map((record) =>
      record.target.deviceId === deviceId
        ? { ...record, connectionState: "connecting", error: null }
        : record,
    ),
  );
}

async function refreshSerialDevice(
  core: DeviceRegistryCore,
  deviceId: string,
  operation: number,
  readGeneration: number,
  reads: ReadRuntime,
): Promise<void> {
  const session = core.serialSessions.current.get(deviceId);
  if (!session) {
    core.setRecords((current) =>
      current.map((record) =>
        record.target.deviceId === deviceId
          ? {
              ...record,
              connectionState: "offline",
              streamState: "error",
              error: {
                code: "serial_disconnected",
                message: "USB CDC device is not connected in this browser session",
                retryable: true,
                details: null,
              },
              serial: record.serial ? { ...record.serial, connected: false } : record.serial,
            }
          : record,
      ),
    );
    return;
  }
  core.setRecords((current) =>
    current.map((record) =>
      record.target.deviceId === deviceId
        ? { ...record, connectionState: "connecting", error: null }
        : record,
    ),
  );
  try {
    const status = await session.requestStatus();
    if (
      !reads.currentDeviceOperation(deviceId, operation) ||
      core.deviceReadGenerations.current.get(deviceId) !== readGeneration
    )
      return;
    core.setRecords((current) =>
      current.map((record) =>
        record.target.deviceId === deviceId
          ? {
              ...record,
              status,
              network: record.identity?.network ?? record.network,
              connectionState: "online",
              streamState: "streaming",
              ...liveStatusErrorState(record),
              lastUpdated: new Date().toISOString(),
            }
          : record,
      ),
    );
  } catch (error) {
    if (
      !reads.currentDeviceOperation(deviceId, operation) ||
      core.deviceReadGenerations.current.get(deviceId) !== readGeneration
    )
      return;
    if (core.serialSessions.current.get(deviceId) === session) {
      core.serialSessions.current.delete(deviceId);
      await session.close().catch(() => undefined);
    }
    if (
      !reads.currentDeviceOperation(deviceId, operation) ||
      core.deviceReadGenerations.current.get(deviceId) !== readGeneration
    )
      return;
    reads.setRecordError(deviceId, errorFromSerialFailure(error));
  }
}

async function refreshDevdDevice(
  core: DeviceRegistryCore,
  deviceId: string,
  existing: DeviceRecord,
  target: DeviceTarget,
  operation: number,
  readGeneration: number,
  reads: ReadRuntime,
): Promise<void> {
  const devdBaseUrl =
    rememberedDevdChannel(existing)?.baseUrl ?? existing.serial?.baseUrl ?? target.baseUrl;
  const devdDeviceId = rememberedDevdChannel(existing)?.devdDeviceId ?? target.deviceId;
  if (existing.serial?.leaseId) {
    if (
      !(await reads.updateDevdSerialSnapshot(deviceId, devdBaseUrl, operation, {
        deviceId,
        transport: "devd",
        generation: readGeneration,
      }))
    )
      return;
    return;
  }
  const devdTarget = {
    ...target,
    baseUrl: devdBaseUrl,
    transport: "devd" as const,
    preferredTransport: target.preferredTransport,
  };
  const identity = await getDevdDeviceIdentity(devdBaseUrl, devdDeviceId);
  const settings = await getDevdDeviceSettings(devdBaseUrl, devdDeviceId);
  const traceSession = await getDevdDeviceTrace(
    devdBaseUrl,
    devdDeviceId,
    DEVD_SERIAL_SESSION_LIMITS,
  );
  const record = recordFromDevdDeviceSnapshot(
    devdTarget,
    identity,
    traceSession.status ?? null,
    settings,
    traceSession,
    core.devdLeaseHeartbeats.current.has(deviceId) || core.serialSessions.current.has(deviceId)
      ? existing.runtimeId
      : undefined,
  );
  if (
    !reads.currentDeviceOperation(deviceId, operation) ||
    core.deviceReadGenerations.current.get(deviceId) !== readGeneration
  )
    return;
  core.setRecords((current) => upsertRecord(current, record));
}

async function refreshHttpDevice(
  core: DeviceRegistryCore,
  deviceId: string,
  existing: DeviceRecord,
  target: DeviceTarget,
  operation: number,
  readGeneration: number,
  httpState: HttpReadState,
  reads: ReadRuntime,
): Promise<void> {
  const {
    value: { nextTarget, result },
  } = await withRememberedHttpFallback(
    existing,
    async (httpBaseUrl) => {
      httpState.baseUrl = httpBaseUrl;
      const httpTarget =
        httpBaseUrl === target.baseUrl
          ? target
          : {
              ...target,
              baseUrl: httpBaseUrl,
              transport: "http" as const,
            };
      const bridgeAuth = await reads.resolveBridgeAuthState(httpTarget);
      const nextTarget = bridgeAuth ? { ...httpTarget, bridgeAuth: true } : httpTarget;
      const result = await probeDevice(
        httpTarget.baseUrl,
        undefined,
        bridgeAuth ? { bridgeAuth: true } : undefined,
      );
      assertProbeResultIdentity(result, deviceId);
      return {
        nextTarget: promoteRememberedHttpEndpoint(nextTarget, httpBaseUrl),
        result,
      };
    },
    {
      beforeOperation: () => reads.currentDeviceOperation(deviceId, operation),
    },
  );
  if (
    !reads.currentDeviceOperation(deviceId, operation) ||
    core.deviceReadGenerations.current.get(deviceId) !== readGeneration
  )
    return;
  core.setRecords((current) => {
    if (
      !reads.currentDeviceOperation(deviceId, operation) ||
      core.deviceReadGenerations.current.get(deviceId) !== readGeneration
    )
      return current;
    const previous = current.find((record) => record.target.deviceId === deviceId);
    if (!previous) return current;
    if (httpState.baseUrl !== null && !rememberedHttpBaseUrls(previous).includes(httpState.baseUrl))
      return current;
    const streaming =
      core.streams.current.has(deviceId) &&
      core.streamBaseUrls.current.get(deviceId) === httpState.baseUrl;
    const streamState = result.identity.capabilities.sse
      ? streaming
        ? previous.streamState
        : "idle"
      : "polling";
    return upsertRecord(
      current,
      recordFromProbe(nextTarget, result, "online", streamState, previous.runtimeId),
    );
  });
}

function applyHttpRefreshFailure(
  core: DeviceRegistryCore,
  deviceId: string,
  operation: number,
  readGeneration: number,
  httpReadBaseUrl: string | null,
  cachedBridgeAuth: boolean,
  error: unknown,
  reads: ReadRuntime,
): void {
  if (
    !reads.currentDeviceOperation(deviceId, operation) ||
    core.deviceReadGenerations.current.get(deviceId) !== readGeneration
  )
    return;
  const envelope = toErrorEnvelope(error);
  core.setRecords((current) =>
    current.map((record) =>
      record.target.deviceId === deviceId &&
      (httpReadBaseUrl === null || rememberedHttpBaseUrls(record).includes(httpReadBaseUrl))
        ? {
            ...record,
            target: {
              ...record.target,
              bridgeAuth: record.target.bridgeAuth || cachedBridgeAuth ? true : undefined,
            },
            connectionState: envelope.retryable ? "offline" : "error",
            streamState: "polling",
            error: envelope,
            errorSource: "transport",
            commandError: record.commandError,
          }
        : record,
    ),
  );
}

function applySerialReadError(
  core: DeviceRegistryCore,
  deviceId: string,
  error: DeviceRecord["error"],
  readRequest: DeviceReadRequest | undefined,
  currentDeviceRead: ReadRuntime["currentDeviceRead"],
  setRecordError: ReadRuntime["setRecordError"],
): void {
  if (readRequest && !currentDeviceRead(readRequest)) return;
  if (readRequest?.transport === "devd" && isDevdLeaseInvalidError(error)) {
    const record = core.recordsRef.current.find(
      (candidate) => candidate.target.deviceId === deviceId,
    );
    if (
      !record ||
      !canApplyDeviceRead(
        record,
        readRequest,
        core.deviceReadGenerations.current.get(readRequest.deviceId),
        resolvePreferredTransport(record, core.serialSessions.current),
      )
    )
      return;
    setRecordError(deviceId, error);
    return;
  }
  core.setRecords((current) =>
    current.map((record) =>
      record.target.deviceId === deviceId &&
      (!readRequest ||
        canApplyDeviceRead(
          record,
          readRequest,
          core.deviceReadGenerations.current.get(readRequest.deviceId),
          resolvePreferredTransport(record, core.serialSessions.current),
        ))
        ? {
            ...record,
            connectionState: record.connectionState,
            streamState: "error",
            error,
            errorSource: "read",
            commandError: record.commandError,
            serial:
              record.serial &&
              (readRequest?.transport === "serial" || readRequest?.transport === "devd")
                ? {
                    ...record.serial,
                    connected: record.serial.connected,
                  }
                : record.serial,
          }
        : record,
    ),
  );
}

function applyNonSessionCommandError(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  deviceId: string,
  error: DeviceRecord["error"],
  setRecordError: ReadRuntime["setRecordError"],
): void {
  if (!core.serialSessions.current.has(deviceId)) {
    const currentRecord = records.find((record) => record.target.deviceId === deviceId);
    if (currentRecord && isDevdSerial(currentRecord)) {
      if (isTransportErrorEnvelope(error)) {
        setRecordError(deviceId, error);
        return;
      }
    }
    let handledByDevd = false;
    core.setRecords((current) =>
      current.map((record) => {
        if (record.target.deviceId !== deviceId || !isDevdSerial(record)) return record;
        handledByDevd = true;
        return appendSerialLog(
          {
            ...record,
            connectionState: "online",
            streamState: "polling",
            error,
            errorSource: "command",
            commandError: error,
            serial: { ...record.serial, connected: true },
            lastUpdated: new Date().toISOString(),
          },
          serialLogFromFrame({
            type: "log",
            level: "error",
            target: "devd",
            message: `${error?.code ?? "devd_error"}: ${error?.message ?? "devd USB command failed"}`,
          }),
        );
      }),
    );
    if (!handledByDevd) {
      const httpCommandFailure = !isTransportErrorEnvelope(error);
      if (httpCommandFailure) {
        core.setRecords((current) =>
          current.map((record) =>
            record.target.deviceId === deviceId && record.target.transport === "http"
              ? {
                  ...record,
                  connectionState: "online",
                  streamState: record.streamState === "streaming" ? "streaming" : "polling",
                  error,
                  errorSource: "command",
                  commandError: error,
                  lastUpdated: new Date().toISOString(),
                }
              : record,
          ),
        );
      } else {
        setRecordError(deviceId, error);
      }
    }
    return;
  }
  applySerialSessionCommandError(core, deviceId, error);
}

function applySerialSessionCommandError(
  core: DeviceRegistryCore,
  deviceId: string,
  error: DeviceRecord["error"],
): void {
  const log = serialLogFromFrame({
    type: "log",
    level: "error",
    target: "usb_cdc",
    message: `${error?.code ?? "serial_error"}: ${error?.message ?? "USB CDC command failed"}`,
  });
  core.setRecords((current) =>
    current.map((record) =>
      record.target.deviceId === deviceId
        ? appendSerialLog(
            {
              ...record,
              connectionState: "online",
              streamState: "streaming",
              error,
              errorSource: "command",
              commandError: error,
              serial: record.serial ? { ...record.serial, connected: true } : record.serial,
              lastUpdated: new Date().toISOString(),
            },
            log,
          )
        : record,
    ),
  );
}

export function useDeviceReadFences(core: DeviceRegistryCore): ReadFences {
  const {
    deviceReadGenerations,
    deviceOperationGenerations,
    devdLeaseHeartbeats,
    pendingDevdLeases,
    setRecords,
  } = core;

  const beginDeviceRead = useCallback(
    (deviceId: string, transport: DeviceChannelTransport, baseUrl?: string): DeviceReadRequest => {
      const generation = (deviceReadGenerations.current.get(deviceId) ?? 0) + 1;
      deviceReadGenerations.current.set(deviceId, generation);
      return { deviceId, transport, generation, baseUrl };
    },
    [deviceReadGenerations],
  );

  const invalidateDeviceReads = useCallback(
    (deviceId: string): number => {
      const pendingLease = pendingDevdLeases.current.get(deviceId);
      if (pendingLease) {
        void pendingLease.release().catch(() => undefined);
      }
      const generation = (deviceReadGenerations.current.get(deviceId) ?? 0) + 1;
      deviceReadGenerations.current.set(deviceId, generation);
      const operation = (deviceOperationGenerations.current.get(deviceId) ?? 0) + 1;
      deviceOperationGenerations.current.set(deviceId, operation);
      return operation;
    },
    [deviceOperationGenerations, deviceReadGenerations, pendingDevdLeases],
  );

  const currentDeviceOperation = useCallback(
    (deviceId: string, operation: number) =>
      (deviceOperationGenerations.current.get(deviceId) ?? 0) === operation,
    [deviceOperationGenerations],
  );

  const currentDeviceRead = useCallback(
    (request: DeviceReadRequest) => {
      return deviceReadGenerations.current.get(request.deviceId) === request.generation;
    },
    [deviceReadGenerations],
  );

  const setRecordError = useCallback(
    (deviceId: string, error: DeviceRecord["error"]) => {
      const leaseInvalid = isDevdLeaseInvalidError(error);
      if (leaseInvalid) {
        const heartbeat = devdLeaseHeartbeats.current.get(deviceId);
        if (heartbeat !== undefined) {
          window.clearInterval(heartbeat);
          devdLeaseHeartbeats.current.delete(deviceId);
        }
      }
      invalidateDeviceReads(deviceId);
      setRecords((current) =>
        current.map((record) =>
          record.target.deviceId === deviceId
            ? {
                ...record,
                connectionState: error?.retryable || leaseInvalid ? "offline" : "error",
                streamState: "error",
                error,
                errorSource: "transport",
                commandError: record.commandError,
                serial: record.serial
                  ? {
                      ...record.serial,
                      connected: false,
                      ...(leaseInvalid && record.serial.source === "devd"
                        ? {
                            leaseId: undefined,
                            leaseExpiresAt: undefined,
                          }
                        : {}),
                    }
                  : record.serial,
              }
            : record,
        ),
      );
    },
    [devdLeaseHeartbeats, invalidateDeviceReads, setRecords],
  );

  const resolveBridgeAuthState = useCallback(async (target: BridgeAuthTarget) => {
    if (target.bridgeAuth) return true;
    return bridgeAuthToken(target.baseUrl) !== null;
  }, []);

  return {
    beginDeviceRead,
    invalidateDeviceReads,
    currentDeviceOperation,
    currentDeviceRead,
    setRecordError,
    resolveBridgeAuthState,
  };
}

export function useDeviceSnapshotReads(
  core: DeviceRegistryCore,
  fences: ReadFences,
): SnapshotReads {
  const { deviceReadGenerations, devdStreams, recordsRef, setRecords, streams } = core;
  const { currentDeviceOperation, currentDeviceRead, invalidateDeviceReads, setRecordError } =
    fences;

  const updateDevdSerialSnapshot = useCallback(
    async (
      deviceId: string,
      baseUrl: string,
      operationToken?: number,
      readRequest?: DeviceReadRequest,
    ): Promise<boolean> => {
      if (operationToken !== undefined && !currentDeviceOperation(deviceId, operationToken))
        return false;
      if (readRequest && !currentDeviceRead(readRequest)) return false;
      const record = recordsRef.current.find((candidate) => candidate.target.deviceId === deviceId);
      const leaseId = record?.serial?.leaseId;
      if (!leaseId) throw new Error("devd Web lease is missing");
      if (
        record?.serial?.source !== "devd" ||
        record.serial.baseUrl !== baseUrl ||
        (readRequest &&
          !canApplyDeviceRead(
            record,
            readRequest,
            deviceReadGenerations.current.get(readRequest.deviceId),
            resolvePreferredTransport(record, core.serialSessions.current),
          ))
      )
        return false;
      const session = await getDevdSerialSession(baseUrl, {
        ...DEVD_SERIAL_SESSION_LIMITS,
        leaseId,
      });
      if (operationToken !== undefined && !currentDeviceOperation(deviceId, operationToken))
        return false;
      if (readRequest && !currentDeviceRead(readRequest)) return false;
      setRecords((current) =>
        current.map((record) =>
          record.target.deviceId === deviceId &&
          record.target.transport === "devd" &&
          record.serial?.source === "devd" &&
          record.serial.baseUrl === baseUrl &&
          record.serial.leaseId === leaseId &&
          (operationToken === undefined || currentDeviceOperation(deviceId, operationToken)) &&
          (!readRequest ||
            canApplyDeviceRead(
              record,
              readRequest,
              deviceReadGenerations.current.get(readRequest.deviceId),
              resolvePreferredTransport(record, core.serialSessions.current),
            ))
            ? mergeDevdSerial(record, baseUrl, session, {
                lease_id: leaseId,
                expires_at: record.serial?.leaseExpiresAt ?? "",
                heartbeat_interval_ms: record.serial?.heartbeatIntervalMs ?? 2000,
                lease_ttl_ms: record.serial?.leaseTtlMs ?? 8000,
              })
            : record,
        ),
      );
      return true;
    },
    [currentDeviceOperation, currentDeviceRead, deviceReadGenerations, recordsRef, setRecords],
  );

  const setSerialCommandError: SetSerialCommandError = useCallback(
    (
      deviceId: string,
      error: DeviceRecord["error"],
      operation: "command" | "read" = "command",
      readRequest?: DeviceReadRequest,
      operationToken?: number,
    ) => {
      if (operationToken !== undefined && !currentDeviceOperation(deviceId, operationToken)) return;
      if (operation === "command") invalidateDeviceReads(deviceId);
      if (operation === "read") {
        applySerialReadError(core, deviceId, error, readRequest, currentDeviceRead, setRecordError);
        return;
      }
      applyNonSessionCommandError(core, recordsRef.current, deviceId, error, setRecordError);
    },
    [
      core,
      currentDeviceOperation,
      currentDeviceRead,
      invalidateDeviceReads,
      recordsRef,
      setRecordError,
    ],
  );

  const markDeviceReadSuccess = useCallback(
    (request: DeviceReadRequest, patch?: DeviceStatusPatch) => {
      if (!currentDeviceRead(request)) return;
      setRecords((current) =>
        current.map((record) =>
          canApplyDeviceRead(
            record,
            request,
            deviceReadGenerations.current.get(request.deviceId),
            resolvePreferredTransport(record, core.serialSessions.current),
          )
            ? recoverReadRecord(
                patch
                  ? patchSerialStatusRecord(
                      record,
                      patch,
                      "manual_charge",
                      "Charge control detail refreshed",
                      false,
                    )
                  : record,
                request.transport,
                streams.current.has(request.deviceId) || devdStreams.current.has(request.deviceId),
              )
            : record,
        ),
      );
    },
    [currentDeviceRead, deviceReadGenerations, devdStreams, setRecords, streams],
  );

  return { setSerialCommandError, markDeviceReadSuccess, updateDevdSerialSnapshot };
}

export function useDeviceRefresh(
  core: DeviceRegistryCore,
  reads: ReadFences & SnapshotReads,
): DeviceReads["refreshDevice"] {
  const { deviceOperationGenerations, recordsRef, serialSessions } = core;
  const {
    beginDeviceRead,
    currentDeviceOperation,
    currentDeviceRead,
    resolveBridgeAuthState,
    setRecordError,
    updateDevdSerialSnapshot,
  } = reads;

  return useCallback(
    async (deviceId: string) => {
      const existing = recordsRef.current.find((record) => record.target.deviceId === deviceId);
      if (
        !existing ||
        core.closingDeviceRuntimes.current.has(deviceId) ||
        core.pendingDevdLeases.current.has(deviceId)
      )
        return;
      const target = existing.target;
      const selectedTransport = resolvePreferredTransport(existing, serialSessions.current);
      const operation = deviceOperationGenerations.current.get(deviceId) ?? 0;
      const { generation: readGeneration } = beginDeviceRead(deviceId, selectedTransport);
      const readRuntime: ReadRuntime = {
        currentDeviceOperation,
        currentDeviceRead,
        setRecordError,
        resolveBridgeAuthState,
        updateDevdSerialSnapshot,
      };
      if (target.mock) {
        applyMockRefresh(core, deviceId);
        return;
      }
      if (selectedTransport === "serial") {
        await refreshSerialDevice(core, deviceId, operation, readGeneration, readRuntime);
        return;
      }
      if (existing.connectionState !== "online") markRefreshConnecting(core, deviceId);
      const cachedBridgeAuth = bridgeAuthToken(target.baseUrl) !== null;
      const httpState: HttpReadState = { baseUrl: null };
      try {
        if (selectedTransport === "devd") {
          await refreshDevdDevice(
            core,
            deviceId,
            existing,
            target,
            operation,
            readGeneration,
            readRuntime,
          );
          return;
        }
        await refreshHttpDevice(
          core,
          deviceId,
          existing,
          target,
          operation,
          readGeneration,
          httpState,
          readRuntime,
        );
      } catch (error) {
        applyHttpRefreshFailure(
          core,
          deviceId,
          operation,
          readGeneration,
          httpState.baseUrl,
          cachedBridgeAuth,
          error,
          readRuntime,
        );
      }
    },
    [
      beginDeviceRead,
      core,
      currentDeviceOperation,
      currentDeviceRead,
      deviceOperationGenerations,
      recordsRef,
      resolveBridgeAuthState,
      serialSessions,
      setRecordError,
      updateDevdSerialSnapshot,
    ],
  );
}

export function useDeviceReads(core: DeviceRegistryCore): DeviceReads {
  const fences = useDeviceReadFences(core);
  const snapshots = useDeviceSnapshotReads(core, fences);
  const refreshDevice = useDeviceRefresh(core, { ...fences, ...snapshots });
  return { ...fences, ...snapshots, refreshDevice };
}
