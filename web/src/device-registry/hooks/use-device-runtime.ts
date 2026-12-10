import { useCallback } from "react";
import {
  bridgeAuthToken,
  createDevdWebLease,
  getDevdSerialSession,
  heartbeatDevdWebLease,
  probeDevice,
  releaseDevdWebLease,
  toErrorEnvelope,
} from "../../api/client";
import type { DevdWebLease, DeviceRecord } from "../../api/types";
import {
  isDevdLeaseInvalidError,
  mergeRememberedChannels,
  promoteRememberedHttpEndpoint,
  rememberedDevdChannel,
  withRememberedHttpFallback,
} from "../registry-channels";
import {
  DEVD_SERIAL_SESSION_LIMITS,
  type DevdLeaseHeartbeatControl,
  type DeviceOperationContext,
  type DeviceRegistryCore,
  type DeviceRuntimeSnapshot,
  LEGACY_CLOSED_RUNTIME,
  type PendingDevdLease,
} from "../registry-core";
import {
  assertProbeResultIdentity,
  recordFromDevdProbe,
  recordFromProbe,
} from "../registry-probes";
import { markClosedRuntimeUnavailableRecord, upsertRecord } from "../registry-records";
import { disconnectDevdSerialDevice } from "../registry-runtime";
import type { DeviceReads } from "./use-device-reads";

export type DeviceRuntime = {
  captureDeviceRuntime: (deviceId: string) => DeviceRuntimeSnapshot;
  closeDeviceRuntime: (deviceId: string, record?: DeviceRecord) => Promise<DeviceRuntimeSnapshot>;
  startDevdLeaseHeartbeat: (
    record: DeviceRecord,
    operationContext?: DeviceOperationContext,
  ) => DevdLeaseHeartbeatControl;
  restorePreviousRuntime: (
    record: DeviceRecord,
    operationContext?: DeviceOperationContext,
  ) => Promise<boolean>;
  restoreHttpRuntime: (
    record: DeviceRecord,
    operationContext?: DeviceOperationContext,
  ) => Promise<boolean>;
  restoreDevdRuntime: (
    record: DeviceRecord,
    operationContext?: DeviceOperationContext,
  ) => Promise<boolean>;
  markClosedRuntimeUnavailable: (
    record: DeviceRecord,
    runtimeSnapshot?: DeviceRuntimeSnapshot,
  ) => void;
  markDeviceRuntimeUnavailable: (
    record: DeviceRecord,
    error: NonNullable<DeviceRecord["error"]>,
    operationContext?: DeviceOperationContext,
  ) => void;
  removeDevice: (deviceId: string) => void;
};

function operationCurrent(
  currentDeviceOperation: DeviceReads["currentDeviceOperation"],
  operationContext?: DeviceOperationContext,
): boolean {
  return (
    !operationContext || currentDeviceOperation(operationContext.deviceId, operationContext.token)
  );
}

function releasePendingDevdLease(
  core: DeviceRegistryCore,
  deviceId: string,
  pendingLease: PendingDevdLease,
): void {
  if (core.pendingDevdLeases.current.get(deviceId) !== pendingLease) return;
  void pendingLease
    .release()
    .then(() => {
      if (core.pendingDevdLeases.current.get(deviceId) === pendingLease)
        core.pendingDevdLeases.current.delete(deviceId);
    })
    .catch(() => undefined);
}

async function buildRestoredDevdRuntime(
  record: DeviceRecord,
  baseUrl: string,
  devdDeviceId: string,
  lease: DevdWebLease,
  operationContext: DeviceOperationContext | undefined,
  currentDeviceOperation: DeviceReads["currentDeviceOperation"],
  startDevdLeaseHeartbeat: DeviceRuntime["startDevdLeaseHeartbeat"],
): Promise<{
  restored: DeviceRecord;
  heartbeatControl: DevdLeaseHeartbeatControl;
} | null> {
  const bridgeAuth = record.target.bridgeAuth || bridgeAuthToken(baseUrl) !== null;
  const result = await probeDevice(
    baseUrl,
    lease.lease_id,
    bridgeAuth ? { bridgeAuth: true } : undefined,
  );
  assertProbeResultIdentity(result, record.target.deviceId);
  if (result.identity.device_id !== record.target.deviceId)
    throw new Error("devd runtime restoration resolved a different device");
  const session = await getDevdSerialSession(baseUrl, {
    ...DEVD_SERIAL_SESSION_LIMITS,
    leaseId: lease.lease_id,
  });
  if (!operationCurrent(currentDeviceOperation, operationContext)) return null;
  const target = {
    ...record.target,
    baseUrl,
    transport: "devd" as const,
    preferredTransport: "devd" as const,
    bridgeAuth: bridgeAuth || undefined,
    rememberedChannels: mergeRememberedChannels(record.target.rememberedChannels, {
      devd: {
        baseUrl,
        devdDeviceId,
        seenAt: new Date().toISOString(),
        transport: "usb" as const,
      },
    }),
    serialProtocol: session.protocol,
  };
  const restored = recordFromDevdProbe(target, result, session, lease);
  const heartbeatControl = startDevdLeaseHeartbeat(restored, operationContext);
  return { restored, heartbeatControl };
}

export function useRuntimeClosures(
  core: DeviceRegistryCore,
): Pick<DeviceRuntime, "captureDeviceRuntime" | "closeDeviceRuntime"> {
  const {
    closedRuntimeIds,
    closingDeviceRuntimes,
    devdLeaseHeartbeats,
    devdStreams,
    serialSessions,
    streams,
    streamBaseUrls,
  } = core;

  const captureDeviceRuntime = useCallback(
    (deviceId: string): DeviceRuntimeSnapshot => {
      return {
        serialSession: serialSessions.current.get(deviceId),
        stream: streams.current.get(deviceId),
        devdStream: devdStreams.current.get(deviceId),
        heartbeat: devdLeaseHeartbeats.current.get(deviceId),
      };
    },
    [devdLeaseHeartbeats, devdStreams, serialSessions, streams],
  );

  const closeDeviceRuntime = useCallback(
    async (deviceId: string, record?: DeviceRecord) => {
      while (true) {
        const pendingClose = closingDeviceRuntimes.current.get(deviceId);
        if (!pendingClose) break;
        await pendingClose.catch(() => undefined);
      }
      const runtimeSnapshot = captureDeviceRuntime(deviceId);
      const closePromise = (async () => {
        const heartbeat = devdLeaseHeartbeats.current.get(deviceId);
        if (record?.serial?.source === "devd") await disconnectDevdSerialDevice(record);
        if (heartbeat !== undefined && devdLeaseHeartbeats.current.get(deviceId) === heartbeat) {
          window.clearInterval(heartbeat);
          devdLeaseHeartbeats.current.delete(deviceId);
        }
        if (runtimeSnapshot.stream && streams.current.get(deviceId) === runtimeSnapshot.stream) {
          runtimeSnapshot.stream.close();
          streams.current.delete(deviceId);
          streamBaseUrls.current.delete(deviceId);
        }
        if (
          runtimeSnapshot.devdStream &&
          devdStreams.current.get(deviceId) === runtimeSnapshot.devdStream
        ) {
          runtimeSnapshot.devdStream.close();
          devdStreams.current.delete(deviceId);
        }
        if (
          runtimeSnapshot.serialSession &&
          serialSessions.current.get(deviceId) === runtimeSnapshot.serialSession
        ) {
          serialSessions.current.delete(deviceId);
          await runtimeSnapshot.serialSession.close().catch(() => undefined);
        }
        if (record)
          closedRuntimeIds.current.set(deviceId, record.runtimeId ?? LEGACY_CLOSED_RUNTIME);
        return runtimeSnapshot;
      })();
      closingDeviceRuntimes.current.set(deviceId, closePromise);
      try {
        return await closePromise;
      } finally {
        if (closingDeviceRuntimes.current.get(deviceId) === closePromise)
          closingDeviceRuntimes.current.delete(deviceId);
      }
    },
    [
      captureDeviceRuntime,
      closedRuntimeIds,
      closingDeviceRuntimes,
      devdLeaseHeartbeats,
      devdStreams,
      serialSessions,
      streamBaseUrls,
      streams,
    ],
  );

  return { captureDeviceRuntime, closeDeviceRuntime };
}

export function useDevdLeaseHeartbeat(
  core: DeviceRegistryCore,
  reads: DeviceReads,
): DeviceRuntime["startDevdLeaseHeartbeat"] {
  const { devdLeaseHeartbeats, setRecords } = core;
  const { currentDeviceOperation, invalidateDeviceReads } = reads;

  return useCallback(
    (
      record: DeviceRecord,
      operationContext?: DeviceOperationContext,
    ): DevdLeaseHeartbeatControl => {
      const leaseId = record.serial?.leaseId;
      const baseUrl = record.serial?.baseUrl ?? "";
      if (!leaseId)
        return {
          markCommitted: () => undefined,
          release: () => Promise.resolve(),
          releaseIfOwned: () => undefined,
          stopIfOwned: () => undefined,
        };
      const existing = devdLeaseHeartbeats.current.get(record.target.deviceId);
      if (existing !== undefined) window.clearInterval(existing);
      const intervalMs = Math.max(1000, Math.min(record.serial?.heartbeatIntervalMs ?? 2000, 5000));
      let heartbeat: number | undefined;
      let committed = !operationContext;
      let heartbeatPending = false;
      let heartbeatError: DeviceRecord["error"];
      let releasePromise: Promise<void> | undefined;
      const stopIfOwned = () => {
        if (
          heartbeat === undefined ||
          devdLeaseHeartbeats.current.get(record.target.deviceId) !== heartbeat
        )
          return;
        window.clearInterval(heartbeat);
        devdLeaseHeartbeats.current.delete(record.target.deviceId);
      };
      const isOwned = () =>
        heartbeat !== undefined &&
        devdLeaseHeartbeats.current.get(record.target.deviceId) === heartbeat;
      const release = (): Promise<void> => {
        if (releasePromise) return releasePromise;
        const nextRelease = releaseDevdWebLease(baseUrl, leaseId)
          .then(() => undefined)
          .catch((error) => {
            releasePromise = undefined;
            throw error;
          });
        releasePromise = nextRelease;
        return nextRelease;
      };
      const control: DevdLeaseHeartbeatControl = {
        markCommitted: () => {
          committed = true;
        },
        release,
        stopIfOwned,
        releaseIfOwned: () => {
          if (
            heartbeat === undefined ||
            devdLeaseHeartbeats.current.get(record.target.deviceId) !== heartbeat
          )
            return;
          stopIfOwned();
          void release().catch(() => undefined);
        },
      };
      heartbeat = window.setInterval(() => {
        if (
          operationContext &&
          !committed &&
          !currentDeviceOperation(operationContext.deviceId, operationContext.token)
        ) {
          control.releaseIfOwned();
          return;
        }
        if (heartbeatPending) return;
        heartbeatPending = true;
        void heartbeatDevdWebLease(baseUrl, leaseId)
          .then((lease) => {
            if (!isOwned()) return;
            const recoveredError = heartbeatError;
            heartbeatError = null;
            setRecords((current) =>
              current.map((candidate) =>
                candidate.target.deviceId === record.target.deviceId &&
                candidate.serial?.leaseId === leaseId
                  ? {
                      ...candidate,
                      ...(recoveredError && candidate.error === recoveredError
                        ? {
                            error: candidate.commandError ?? null,
                            errorSource: candidate.commandError ? ("command" as const) : undefined,
                          }
                        : {}),
                      serial: {
                        ...candidate.serial,
                        connected: true,
                        leaseExpiresAt: lease.expires_at,
                        heartbeatIntervalMs: lease.heartbeat_interval_ms,
                        leaseTtlMs: lease.lease_ttl_ms,
                      },
                    }
                  : candidate,
              ),
            );
          })
          .catch((error) => {
            if (!isOwned()) return;
            const envelope = toErrorEnvelope(error);
            heartbeatError = envelope;
            const leaseInvalid = isDevdLeaseInvalidError(envelope);
            if (leaseInvalid) {
              control.stopIfOwned();
              invalidateDeviceReads(record.target.deviceId);
            }
            setRecords((current) =>
              current.map((candidate) =>
                candidate.target.deviceId === record.target.deviceId &&
                candidate.serial?.leaseId === leaseId
                  ? applyHeartbeatFailure(candidate, envelope, leaseInvalid)
                  : candidate,
              ),
            );
          })
          .finally(() => {
            heartbeatPending = false;
          });
      }, intervalMs);
      devdLeaseHeartbeats.current.set(record.target.deviceId, heartbeat);
      return control;
    },
    [currentDeviceOperation, devdLeaseHeartbeats, invalidateDeviceReads, setRecords],
  );
}

function applyHeartbeatFailure(
  record: DeviceRecord,
  error: NonNullable<DeviceRecord["error"]>,
  leaseInvalid: boolean,
): DeviceRecord {
  if (!leaseInvalid && record.error?.code === "devd_stream_failed") return record;
  if (!leaseInvalid) return { ...record, error, errorSource: "transport" };
  return {
    ...record,
    connectionState: "error",
    streamState: "error",
    error,
    errorSource: "transport",
    serial: record.serial && {
      ...record.serial,
      connected: false,
      leaseId: undefined,
      leaseExpiresAt: undefined,
    },
  };
}

export function useRuntimeRestoreHttp(
  core: DeviceRegistryCore,
  reads: DeviceReads,
): DeviceRuntime["restoreHttpRuntime"] {
  const { setRecords } = core;
  const { currentDeviceOperation, resolveBridgeAuthState } = reads;

  return useCallback(
    async (record: DeviceRecord, operationContext?: DeviceOperationContext): Promise<boolean> => {
      if (!operationCurrent(currentDeviceOperation, operationContext)) return false;
      try {
        const {
          value: { nextTarget, result },
        } = await withRememberedHttpFallback(
          record,
          async (baseUrl) => {
            const nextTarget =
              baseUrl === record.target.baseUrl
                ? { ...record.target, transport: "http" as const }
                : {
                    ...record.target,
                    baseUrl,
                    transport: "http" as const,
                  };
            const bridgeAuth = await resolveBridgeAuthState(nextTarget);
            const result = await probeDevice(
              baseUrl,
              undefined,
              bridgeAuth ? { bridgeAuth: true } : undefined,
            );
            assertProbeResultIdentity(result, record.target.deviceId);
            return {
              nextTarget: promoteRememberedHttpEndpoint(
                bridgeAuth ? { ...nextTarget, bridgeAuth: true } : nextTarget,
                baseUrl,
              ),
              result,
            };
          },
          {
            beforeOperation: () => operationCurrent(currentDeviceOperation, operationContext),
          },
        );
        if (!operationCurrent(currentDeviceOperation, operationContext)) return false;
        const streamState = result.identity.capabilities.sse ? "idle" : "polling";
        setRecords((current) => {
          if (!operationCurrent(currentDeviceOperation, operationContext)) return current;
          return upsertRecord(current, recordFromProbe(nextTarget, result, "online", streamState));
        });
        return true;
      } catch {
        return false;
      }
    },
    [currentDeviceOperation, resolveBridgeAuthState, setRecords],
  );
}

export function useRuntimeRestoreDevd(
  core: DeviceRegistryCore,
  reads: DeviceReads,
  startDevdLeaseHeartbeat: DeviceRuntime["startDevdLeaseHeartbeat"],
): DeviceRuntime["restoreDevdRuntime"] {
  const { pendingDevdLeases, setRecords } = core;
  const { currentDeviceOperation } = reads;

  return useCallback(
    async (record: DeviceRecord, operationContext?: DeviceOperationContext): Promise<boolean> => {
      const channel = rememberedDevdChannel(record);
      const baseUrl = record.serial?.baseUrl ?? channel?.baseUrl;
      const devdDeviceId = channel?.devdDeviceId;
      if (baseUrl === undefined || !devdDeviceId) return false;
      if (!operationCurrent(currentDeviceOperation, operationContext)) return false;

      let lease: DevdWebLease | null = null;
      try {
        lease = await createDevdWebLease(baseUrl, devdDeviceId);
        const restoredRuntime = await buildRestoredDevdRuntime(
          record,
          baseUrl,
          devdDeviceId,
          lease,
          operationContext,
          currentDeviceOperation,
          startDevdLeaseHeartbeat,
        );
        if (!restoredRuntime) {
          await releaseDevdWebLease(baseUrl, lease.lease_id).catch(() => undefined);
          return false;
        }
        const { restored, heartbeatControl } = restoredRuntime;
        const pendingLease: PendingDevdLease = {
          release: async () => {
            heartbeatControl.stopIfOwned();
            await heartbeatControl.release();
          },
        };
        pendingDevdLeases.current.set(record.target.deviceId, pendingLease);
        setRecords((current) => {
          if (!operationCurrent(currentDeviceOperation, operationContext)) return current;
          if (pendingDevdLeases.current.get(record.target.deviceId) === pendingLease)
            pendingDevdLeases.current.delete(record.target.deviceId);
          heartbeatControl.markCommitted();
          return upsertRecord(current, restored);
        });
        if (!operationCurrent(currentDeviceOperation, operationContext)) {
          releasePendingDevdLease(core, record.target.deviceId, pendingLease);
          return false;
        }
        return true;
      } catch {
        if (lease) await releaseDevdWebLease(baseUrl, lease.lease_id).catch(() => undefined);
        return false;
      }
    },
    [core, currentDeviceOperation, pendingDevdLeases, setRecords, startDevdLeaseHeartbeat],
  );
}

export function useRuntimeRestorePrevious(
  restoreHttpRuntime: DeviceRuntime["restoreHttpRuntime"],
  restoreDevdRuntime: DeviceRuntime["restoreDevdRuntime"],
): DeviceRuntime["restorePreviousRuntime"] {
  return useCallback(
    async (record: DeviceRecord, operationContext?: DeviceOperationContext): Promise<boolean> => {
      if (record.serial?.source === "devd" || record.target.transport === "devd")
        return restoreDevdRuntime(record, operationContext);
      if ((record.target.transport ?? "http") === "http")
        return restoreHttpRuntime(record, operationContext);
      return false;
    },
    [restoreDevdRuntime, restoreHttpRuntime],
  );
}

export function useRuntimeAvailability(
  core: DeviceRegistryCore,
  reads: DeviceReads,
): Pick<DeviceRuntime, "markClosedRuntimeUnavailable" | "markDeviceRuntimeUnavailable"> {
  const { devdLeaseHeartbeats, devdStreams, serialSessions, setRecords, streams } = core;
  const { currentDeviceOperation, invalidateDeviceReads } = reads;

  const markClosedRuntimeUnavailable = useCallback(
    (record: DeviceRecord, runtimeSnapshot?: DeviceRuntimeSnapshot) => {
      const deviceId = record.target.deviceId;
      setRecords((current) => {
        const replacedRuntime =
          (runtimeSnapshot?.serialSession !== undefined &&
            serialSessions.current.get(deviceId) !== undefined &&
            serialSessions.current.get(deviceId) !== runtimeSnapshot.serialSession) ||
          (runtimeSnapshot?.stream !== undefined &&
            streams.current.get(deviceId) !== undefined &&
            streams.current.get(deviceId) !== runtimeSnapshot.stream) ||
          (runtimeSnapshot?.devdStream !== undefined &&
            devdStreams.current.get(deviceId) !== undefined &&
            devdStreams.current.get(deviceId) !== runtimeSnapshot.devdStream) ||
          (runtimeSnapshot?.heartbeat !== undefined &&
            devdLeaseHeartbeats.current.get(deviceId) !== undefined &&
            devdLeaseHeartbeats.current.get(deviceId) !== runtimeSnapshot.heartbeat);
        if (replacedRuntime) return current;
        if (
          serialSessions.current.has(deviceId) ||
          streams.current.has(deviceId) ||
          devdStreams.current.has(deviceId) ||
          devdLeaseHeartbeats.current.has(deviceId)
        )
          return current;
        return current.map((candidate) =>
          candidate.target.deviceId === deviceId
            ? markClosedRuntimeUnavailableRecord(candidate, record)
            : candidate,
        );
      });
    },
    [devdLeaseHeartbeats, devdStreams, serialSessions, setRecords, streams],
  );

  const markDeviceRuntimeUnavailable = useCallback(
    (
      record: DeviceRecord,
      error: NonNullable<DeviceRecord["error"]>,
      operationContext?: DeviceOperationContext,
    ) => {
      if (!operationCurrent(currentDeviceOperation, operationContext)) return;
      const operation = invalidateDeviceReads(record.target.deviceId);
      setRecords((current) => {
        if (operationContext && !currentDeviceOperation(operationContext.deviceId, operation))
          return current;
        return current.map((candidate) =>
          candidate.target.deviceId === record.target.deviceId
            ? {
                ...candidate,
                connectionState: error.retryable ? "offline" : "error",
                streamState: "error",
                error,
                errorSource: "transport",
                serial:
                  candidate.serial?.source === "devd"
                    ? {
                        ...candidate.serial,
                        connected: false,
                        leaseId: undefined,
                        leaseExpiresAt: undefined,
                      }
                    : candidate.serial?.source === "web_serial"
                      ? { ...candidate.serial, connected: false }
                      : candidate.serial,
                lastUpdated: new Date().toISOString(),
              }
            : candidate,
        );
      });
    },
    [currentDeviceOperation, invalidateDeviceReads, setRecords],
  );

  return { markClosedRuntimeUnavailable, markDeviceRuntimeUnavailable };
}

export function useDeviceRemoval(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  reads: DeviceReads,
): DeviceRuntime["removeDevice"] {
  const { devdLeaseHeartbeats, devdStreams, serialSessions, setRecords, streams, streamBaseUrls } =
    core;
  const { invalidateDeviceReads } = reads;

  return useCallback(
    (deviceId: string) => {
      invalidateDeviceReads(deviceId);
      const record = records.find((candidate) => candidate.target.deviceId === deviceId);
      streams.current.get(deviceId)?.close();
      streams.current.delete(deviceId);
      streamBaseUrls.current.delete(deviceId);
      devdStreams.current.get(deviceId)?.close();
      devdStreams.current.delete(deviceId);
      const heartbeat = devdLeaseHeartbeats.current.get(deviceId);
      if (heartbeat !== undefined) window.clearInterval(heartbeat);
      devdLeaseHeartbeats.current.delete(deviceId);
      void serialSessions.current.get(deviceId)?.close();
      serialSessions.current.delete(deviceId);
      setRecords((current) => current.filter((record) => record.target.deviceId !== deviceId));
      if (record?.serial?.source === "devd") {
        void disconnectDevdSerialDevice(record).catch((error) => {
          console.warn("failed to disconnect devd device", error);
        });
      }
    },
    [
      devdLeaseHeartbeats,
      devdStreams,
      invalidateDeviceReads,
      records,
      serialSessions,
      setRecords,
      streamBaseUrls,
      streams,
    ],
  );
}

export function useDeviceRuntime(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  reads: DeviceReads,
): DeviceRuntime {
  const { captureDeviceRuntime, closeDeviceRuntime } = useRuntimeClosures(core);
  const startDevdLeaseHeartbeat = useDevdLeaseHeartbeat(core, reads);
  const restoreHttpRuntime = useRuntimeRestoreHttp(core, reads);
  const restoreDevdRuntime = useRuntimeRestoreDevd(core, reads, startDevdLeaseHeartbeat);
  const restorePreviousRuntime = useRuntimeRestorePrevious(restoreHttpRuntime, restoreDevdRuntime);
  const { markClosedRuntimeUnavailable, markDeviceRuntimeUnavailable } = useRuntimeAvailability(
    core,
    reads,
  );
  const removeDevice = useDeviceRemoval(core, records, reads);

  return {
    captureDeviceRuntime,
    closeDeviceRuntime,
    startDevdLeaseHeartbeat,
    restorePreviousRuntime,
    restoreHttpRuntime,
    restoreDevdRuntime,
    markClosedRuntimeUnavailable,
    markDeviceRuntimeUnavailable,
    removeDevice,
  };
}
