import { useEffect } from "react";
import {
  type DevdSerialEvent,
  type DevdSerialEventStream,
  getStatus,
  subscribeDevdSerialEvents,
  toErrorEnvelope,
} from "../../api/client";
import { type StatusStream, subscribeStatusStream } from "../../api/statusStream";
import type { DeviceRecord, UpsStatus } from "../../api/types";
import { subscribeDemoRuntime, syncDemoRuntimeFromUrl } from "../../demo/runtime";
import type { DemoSeed } from "../../fixtures/mockDevices";
import {
  rememberedHttpBaseUrl,
  rememberedHttpBaseUrls,
  resolvePreferredTransport,
  withRememberedHttpFallback,
} from "../registry-channels";
import type { DeviceRegistryCore } from "../registry-core";
import {
  appendSerialLog,
  appendSerialTrace,
  canApplyDeviceRead,
  liveStatusErrorState,
} from "../registry-records";
import { releaseDevdLeaseForRecord } from "../registry-runtime";
import { assertStatusIdentity } from "../registry-serial";
import { recordWithSerialStatus } from "../registry-serial-session";
import { getDemoSeed, loadInitialRecords, persistRecords } from "../registry-storage";
import type { DeviceReads } from "./use-device-reads";

type MutableRef<T> = { current: T };

type DevdStreamReads = {
  beginDeviceRead: DeviceReads["beginDeviceRead"];
  updateDevdSerialSnapshot: DeviceReads["updateDevdSerialSnapshot"];
};

type HttpStreamReads = {
  beginDeviceRead: DeviceReads["beginDeviceRead"];
  currentDeviceOperation: DeviceReads["currentDeviceOperation"];
  currentDeviceRead: DeviceReads["currentDeviceRead"];
};

type DevdStreamMeta = {
  baseUrl: string;
  leaseId: string;
  runtimeId: DeviceRecord["runtimeId"];
  attempts: number;
  retryTimer?: number;
};

const DEVD_STREAM_MAX_ATTEMPTS = 6;
const devdStreamMeta = new WeakMap<DeviceRegistryCore, Map<string, DevdStreamMeta>>();

function getDevdStreamMeta(core: DeviceRegistryCore): Map<string, DevdStreamMeta> {
  let meta = devdStreamMeta.get(core);
  if (!meta) {
    meta = new Map();
    devdStreamMeta.set(core, meta);
  }
  return meta;
}

function devdStreamBackoffMs(attempts: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.max(0, attempts - 1));
}

function forgetDevdStream(core: DeviceRegistryCore, deviceId: string): void {
  const meta = getDevdStreamMeta(core);
  window.clearTimeout(meta.get(deviceId)?.retryTimer);
  meta.delete(deviceId);
  core.devdStreams.current.get(deviceId)?.close();
  core.devdStreams.current.delete(deviceId);
}

export function resetRegistryRuntime(core: DeviceRegistryCore): void {
  core.lifecycleGeneration.current += 1;
  for (const record of core.recordsRef.current) releaseDevdLeaseForRecord(record, true);
  for (const stream of core.streams.current.values()) stream.close();
  core.streams.current.clear();
  core.streamBaseUrls.current.clear();
  for (const deviceId of getDevdStreamMeta(core).keys()) forgetDevdStream(core, deviceId);
  for (const heartbeat of core.devdLeaseHeartbeats.current.values())
    window.clearInterval(heartbeat);
  core.devdLeaseHeartbeats.current.clear();
  for (const [deviceId, pendingLease] of core.pendingDevdLeases.current) {
    void pendingLease
      .release()
      .then(() => {
        if (core.pendingDevdLeases.current.get(deviceId) === pendingLease)
          core.pendingDevdLeases.current.delete(deviceId);
      })
      .catch(() => undefined);
  }
  for (const session of core.serialSessions.current.values()) void session.close();
  core.serialSessions.current.clear();
  for (const [deviceId, generation] of core.deviceReadGenerations.current)
    core.deviceReadGenerations.current.set(deviceId, generation + 1);
  for (const [deviceId, operation] of core.deviceOperationGenerations.current)
    core.deviceOperationGenerations.current.set(deviceId, operation + 1);
}

export function useRegistryPersistenceEffect(
  demoSeed: DemoSeed | null,
  records: DeviceRecord[],
): void {
  useEffect(() => {
    if (demoSeed) return;
    persistRecords(records);
  }, [demoSeed, records]);
}

export function useDemoRuntimeSyncEffect(
  seedRef: MutableRef<DemoSeed | null>,
  initialDemoSeed: DemoSeed | undefined,
  setActiveDemoSeed: (seed: DemoSeed | null) => void,
  core: DeviceRegistryCore,
): void {
  useEffect(() => {
    const applySeed = () => {
      const nextSeed = getDemoSeed(initialDemoSeed);
      if (seedRef.current === nextSeed) return;
      seedRef.current = nextSeed;
      setActiveDemoSeed(nextSeed);
      resetRegistryRuntime(core);
      core.setRecords(loadInitialRecords(nextSeed));
    };
    // Back/Forward replays a share URL without a reload: re-read it first so
    // the registry loads the scene that URL describes.
    const onPopState = () => {
      syncDemoRuntimeFromUrl(window.location.search);
      applySeed();
    };
    const unsubscribe = subscribeDemoRuntime(applySeed);
    window.addEventListener("popstate", onPopState);
    return () => {
      unsubscribe();
      window.removeEventListener("popstate", onPopState);
    };
  }, [core, initialDemoSeed, seedRef, setActiveDemoSeed]);
}

export function usePollingEffect(
  core: DeviceRegistryCore,
  refreshDevice: DeviceReads["refreshDevice"],
): void {
  useEffect(() => {
    const interval = window.setInterval(() => {
      for (const record of core.recordsRef.current) {
        if (
          resolvePreferredTransport(record, core.serialSessions.current) === "http" &&
          !core.streams.current.has(record.target.deviceId)
        ) {
          void refreshDevice(record.target.deviceId);
        }
      }
    }, 10000);
    return () => window.clearInterval(interval);
  }, [core, refreshDevice]);
}

function handleDevdStreamEvent(
  core: DeviceRegistryCore,
  deviceId: string,
  meta: DevdStreamMeta,
  subscription: DevdSerialEventStream,
  event: DevdSerialEvent,
): void {
  const ownsStream = (record: DeviceRecord) =>
    record.target.deviceId === deviceId &&
    core.devdStreams.current.get(deviceId) === subscription &&
    matchesDevdStream(record, meta);
  if (!core.recordsRef.current.some(ownsStream)) return;
  meta.attempts = 0;
  core.setRecords((current) =>
    current.map((record) => {
      if (!ownsStream(record)) return record;
      if (event.kind === "serial_status" && event.payload.status)
        return recordWithSerialStatus(record, event.payload.status);
      const live = {
        ...record,
        streamState: "streaming",
        connectionState: "online",
        ...liveStatusErrorState(record),
      } as const;
      if (event.kind === "serial_trace" && event.payload.trace)
        return appendSerialTrace(live, event.payload.trace);
      if (event.kind === "serial_log" && event.payload.log)
        return appendSerialLog(live, event.payload.log);
      return live;
    }),
  );
}

function handleDevdStreamError(
  core: DeviceRegistryCore,
  reads: DevdStreamReads,
  record: DeviceRecord,
  devdBaseUrl: string,
  subscription: DevdSerialEventStream,
): void {
  if (core.devdStreams.current.get(record.target.deviceId) !== subscription) return;
  const deviceId = record.target.deviceId;
  const states = getDevdStreamMeta(core);
  const meta = states.get(deviceId);
  if (
    !meta ||
    !core.recordsRef.current.some(
      (candidate) => candidate.target.deviceId === deviceId && matchesDevdStream(candidate, meta),
    )
  )
    return;
  const operationToken = core.deviceOperationGenerations.current.get(deviceId);
  subscription.close();
  core.devdStreams.current.delete(deviceId);
  const attempts = ++meta.attempts;
  const exhausted = attempts >= DEVD_STREAM_MAX_ATTEMPTS;
  // Reconnect with bounded backoff; surface the failure instead of silently
  // re-subscribing with the same broken lease.
  core.setRecords((current) =>
    current.map((candidate) =>
      candidate.target.deviceId === deviceId && matchesDevdStream(candidate, meta)
        ? {
            ...candidate,
            streamState: exhausted ? "error" : "polling",
            error: {
              code: "devd_stream_failed",
              message: exhausted
                ? "The devd serial event stream stopped after repeated failures."
                : "The devd serial event stream failed; reconnecting with backoff.",
              retryable: true,
              details: { attempts },
            },
            errorSource: "transport",
          }
        : candidate,
    ),
  );
  void reads
    .updateDevdSerialSnapshot(
      record.target.deviceId,
      devdBaseUrl,
      operationToken,
      reads.beginDeviceRead(record.target.deviceId, "devd"),
    )
    .then((updated) => {
      if (
        !updated ||
        exhausted ||
        states.get(deviceId) !== meta ||
        core.deviceOperationGenerations.current.get(deviceId) !== operationToken
      )
        return;
      const current = core.recordsRef.current.find(
        (candidate) => candidate.target.deviceId === deviceId,
      );
      if (!current || !matchesDevdStream(current, meta)) return;
      meta.retryTimer = window.setTimeout(() => {
        meta.retryTimer = undefined;
        if (
          states.get(deviceId) !== meta ||
          core.deviceOperationGenerations.current.get(deviceId) !== operationToken
        )
          return;
        const latest = core.recordsRef.current.find(
          (candidate) => candidate.target.deviceId === deviceId,
        );
        if (!latest || !matchesDevdStream(latest, meta)) return;
        subscribeDevdRecordStream(core, reads, latest);
      }, devdStreamBackoffMs(attempts));
    })
    .catch(() => undefined);
}

function matchesDevdStream(record: DeviceRecord, meta: DevdStreamMeta): boolean {
  return (
    record.target.transport === "devd" &&
    record.runtimeId === meta.runtimeId &&
    record.serial?.source === "devd" &&
    record.serial.connected &&
    (record.serial.baseUrl ?? "") === meta.baseUrl &&
    record.serial.leaseId === meta.leaseId
  );
}

function subscribeDevdRecordStream(
  core: DeviceRegistryCore,
  reads: DevdStreamReads,
  record: DeviceRecord,
): void {
  if (
    record.target.transport !== "devd" ||
    record.serial?.source !== "devd" ||
    !record.serial.leaseId ||
    !record.serial.connected
  )
    return;
  const { leaseId, baseUrl: devdBaseUrl = "" } = record.serial;
  const baseUrl = devdBaseUrl ?? "";
  const deviceId = record.target.deviceId;
  const states = getDevdStreamMeta(core);
  let meta = states.get(deviceId);
  if (!meta || !matchesDevdStream(record, meta)) {
    forgetDevdStream(core, deviceId);
    meta = { baseUrl, leaseId, runtimeId: record.runtimeId, attempts: 0 };
    states.set(deviceId, meta);
  }
  if (
    core.devdStreams.current.has(deviceId) ||
    meta.retryTimer !== undefined ||
    meta.attempts >= DEVD_STREAM_MAX_ATTEMPTS
  )
    return;
  const activeMeta = meta;
  let subscription: DevdSerialEventStream;
  subscription = subscribeDevdSerialEvents(baseUrl, leaseId, {
    onEvent: (event) => handleDevdStreamEvent(core, deviceId, activeMeta, subscription, event),
    onError: () => handleDevdStreamError(core, reads, record, baseUrl, subscription),
  });
  core.devdStreams.current.set(deviceId, subscription);
}

export function useDevdStreamsEffect(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  demoSeed: DemoSeed | null,
  reads: DeviceReads,
): void {
  const { beginDeviceRead, updateDevdSerialSnapshot } = reads;
  useEffect(() => {
    const streamReads: DevdStreamReads = { beginDeviceRead, updateDevdSerialSnapshot };
    for (const [deviceId, meta] of getDevdStreamMeta(core)) {
      const record = demoSeed
        ? undefined
        : records.find((candidate) => candidate.target.deviceId === deviceId);
      if (!record || !matchesDevdStream(record, meta)) forgetDevdStream(core, deviceId);
    }
    if (!demoSeed)
      for (const record of records) subscribeDevdRecordStream(core, streamReads, record);
  }, [beginDeviceRead, core, demoSeed, records, updateDevdSerialSnapshot]);
}

function handleHttpStreamStatus(
  core: DeviceRegistryCore,
  reads: HttpStreamReads,
  record: DeviceRecord,
  httpBaseUrl: string,
  subscription: StatusStream,
  status: UpsStatus,
): void {
  if (core.streams.current.get(record.target.deviceId) !== subscription) return;
  const currentRecord = core.recordsRef.current.find(
    (candidate) => candidate.target.deviceId === record.target.deviceId,
  );
  if (
    !currentRecord ||
    currentRecord.runtimeId !== record.runtimeId ||
    rememberedHttpBaseUrl(currentRecord) !== httpBaseUrl ||
    resolvePreferredTransport(currentRecord, core.serialSessions.current) !== "http"
  )
    return;
  const expectedDeviceId = currentRecord.identity?.device_id ?? currentRecord.target.deviceId;
  if (status.device_id !== expectedDeviceId) {
    // An unscoped or mismatched event cannot prove identity. Recover with
    // identity-checked REST; only the next periodic poll can reopen SSE.
    handleHttpStreamError(
      core,
      reads,
      record,
      httpBaseUrl,
      subscription,
      record.target.bridgeAuth ? { bridgeAuth: true } : undefined,
    );
    return;
  }
  core.setRecords((current) =>
    current.map((candidate) =>
      candidate.target.deviceId === record.target.deviceId &&
      candidate.target.transport === "http" &&
      candidate.runtimeId === record.runtimeId &&
      core.streams.current.get(record.target.deviceId) === subscription &&
      rememberedHttpBaseUrl(candidate) === httpBaseUrl &&
      resolvePreferredTransport(candidate, core.serialSessions.current) === "http"
        ? {
            ...candidate,
            status,
            connectionState: "online",
            streamState: "streaming",
            ...liveStatusErrorState(candidate),
            lastUpdated: new Date().toISOString(),
          }
        : candidate,
    ),
  );
}

function handleHttpStreamHeartbeat(
  core: DeviceRegistryCore,
  record: DeviceRecord,
  httpBaseUrl: string,
  subscription: StatusStream,
): void {
  if (core.streams.current.get(record.target.deviceId) !== subscription) return;
  core.setRecords((current) =>
    current.map((candidate) =>
      candidate.target.deviceId === record.target.deviceId &&
      candidate.target.transport === "http" &&
      candidate.runtimeId === record.runtimeId &&
      core.streams.current.get(record.target.deviceId) === subscription &&
      rememberedHttpBaseUrl(candidate) === httpBaseUrl &&
      resolvePreferredTransport(candidate, core.serialSessions.current) === "http"
        ? {
            ...candidate,
            streamState: "streaming",
          }
        : candidate,
    ),
  );
}

function recoverHttpStreamStatus(
  core: DeviceRegistryCore,
  reads: HttpStreamReads,
  record: DeviceRecord,
  bridgeAuth: { bridgeAuth: boolean } | undefined,
  operationToken: number | undefined,
  readRequest: ReturnType<DeviceReads["beginDeviceRead"]>,
): Promise<void> {
  return withRememberedHttpFallback(
    record,
    (baseUrl) => getStatus(baseUrl, undefined, bridgeAuth),
    {
      beforeOperation: () =>
        reads.currentDeviceRead(readRequest) &&
        (operationToken === undefined ||
          reads.currentDeviceOperation(record.target.deviceId, operationToken)),
    },
  ).then(({ value: status, baseUrl }) => {
    const currentRecord = core.recordsRef.current.find(
      (candidate) => candidate.target.deviceId === record.target.deviceId,
    );
    assertStatusIdentity(status, currentRecord?.identity?.device_id ?? record.target.deviceId);
    if (
      operationToken !== undefined &&
      !reads.currentDeviceOperation(record.target.deviceId, operationToken)
    )
      return;
    if (!reads.currentDeviceRead(readRequest)) return;
    core.setRecords((current) =>
      current.map((candidate) =>
        candidate.target.deviceId === record.target.deviceId &&
        candidate.target.transport === "http" &&
        rememberedHttpBaseUrls(candidate).includes(baseUrl) &&
        canApplyDeviceRead(
          candidate,
          readRequest,
          core.deviceReadGenerations.current.get(readRequest.deviceId),
          resolvePreferredTransport(candidate, core.serialSessions.current),
        ) &&
        resolvePreferredTransport(candidate, core.serialSessions.current) === "http"
          ? {
              ...candidate,
              status,
              connectionState: "online",
              streamState: "polling",
              ...liveStatusErrorState(candidate),
              lastUpdated: new Date().toISOString(),
            }
          : candidate,
      ),
    );
  });
}

function handleHttpStreamRecoveryFailure(
  core: DeviceRegistryCore,
  reads: HttpStreamReads,
  record: DeviceRecord,
  httpBaseUrl: string,
  operationToken: number | undefined,
  readRequest: ReturnType<DeviceReads["beginDeviceRead"]>,
  error: unknown,
): void {
  if (
    operationToken !== undefined &&
    !reads.currentDeviceOperation(record.target.deviceId, operationToken)
  )
    return;
  if (!reads.currentDeviceRead(readRequest)) return;
  const envelope = toErrorEnvelope(error);
  core.setRecords((current) =>
    current.map((candidate) =>
      candidate.target.deviceId === record.target.deviceId &&
      candidate.target.transport === "http" &&
      rememberedHttpBaseUrl(candidate) === httpBaseUrl &&
      canApplyDeviceRead(
        candidate,
        readRequest,
        core.deviceReadGenerations.current.get(readRequest.deviceId),
        resolvePreferredTransport(candidate, core.serialSessions.current),
      ) &&
      resolvePreferredTransport(candidate, core.serialSessions.current) === "http"
        ? {
            ...candidate,
            connectionState: envelope.retryable ? "offline" : "error",
            streamState: "error",
            error: envelope,
            errorSource: "transport",
            commandError: candidate.commandError,
          }
        : candidate,
    ),
  );
}

function handleHttpStreamError(
  core: DeviceRegistryCore,
  reads: HttpStreamReads,
  record: DeviceRecord,
  httpBaseUrl: string,
  subscription: StatusStream,
  bridgeAuth: { bridgeAuth: boolean } | undefined,
): void {
  if (core.streams.current.get(record.target.deviceId) !== subscription) return;
  const currentRecord = core.recordsRef.current.find(
    (candidate) => candidate.target.deviceId === record.target.deviceId,
  );
  if (
    !currentRecord ||
    rememberedHttpBaseUrl(currentRecord) !== httpBaseUrl ||
    resolvePreferredTransport(currentRecord, core.serialSessions.current) !== "http"
  )
    return;
  const operationToken = core.deviceOperationGenerations.current.get(record.target.deviceId);
  const readRequest = reads.beginDeviceRead(record.target.deviceId, "http", httpBaseUrl);
  subscription.close();
  core.streams.current.delete(record.target.deviceId);
  core.streamBaseUrls.current.delete(record.target.deviceId);
  core.setRecords((current) =>
    current.map((candidate) =>
      candidate.target.deviceId === record.target.deviceId &&
      candidate.target.transport === "http" &&
      resolvePreferredTransport(candidate, core.serialSessions.current) === "http"
        ? { ...candidate, streamState: "polling" }
        : candidate,
    ),
  );
  void recoverHttpStreamStatus(core, reads, record, bridgeAuth, operationToken, readRequest).catch(
    (error) =>
      handleHttpStreamRecoveryFailure(
        core,
        reads,
        record,
        httpBaseUrl,
        operationToken,
        readRequest,
        error,
      ),
  );
}

function syncHttpRecordStream(
  core: DeviceRegistryCore,
  reads: HttpStreamReads,
  record: DeviceRecord,
): void {
  const selectedTransport = resolvePreferredTransport(record, core.serialSessions.current);
  const httpBaseUrl = rememberedHttpBaseUrl(record);
  const existingStream = core.streams.current.get(record.target.deviceId);
  if (existingStream && core.streamBaseUrls.current.get(record.target.deviceId) !== httpBaseUrl) {
    existingStream.close();
    core.streams.current.delete(record.target.deviceId);
    core.streamBaseUrls.current.delete(record.target.deviceId);
  }
  if (
    selectedTransport === "serial" ||
    selectedTransport === "devd" ||
    record.target.mock ||
    !record.identity?.capabilities.sse ||
    record.streamState !== "idle" ||
    core.streams.current.has(record.target.deviceId) ||
    !httpBaseUrl
  ) {
    return;
  }

  const bridgeAuth = record.target.bridgeAuth ? { bridgeAuth: true } : undefined;
  let subscription: StatusStream;
  subscription = subscribeStatusStream(
    httpBaseUrl,
    {
      onStatus: (status) =>
        handleHttpStreamStatus(core, reads, record, httpBaseUrl, subscription, status),
      onHeartbeat: () => handleHttpStreamHeartbeat(core, record, httpBaseUrl, subscription),
      onError: () =>
        handleHttpStreamError(core, reads, record, httpBaseUrl, subscription, bridgeAuth),
    },
    bridgeAuth,
  );

  core.streams.current.set(record.target.deviceId, subscription);
  core.streamBaseUrls.current.set(record.target.deviceId, httpBaseUrl);
}

export function useHttpStreamsEffect(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  reads: DeviceReads,
): void {
  const { beginDeviceRead, currentDeviceOperation, currentDeviceRead } = reads;
  useEffect(() => {
    const streamReads: HttpStreamReads = {
      beginDeviceRead,
      currentDeviceOperation,
      currentDeviceRead,
    };
    for (const record of records) syncHttpRecordStream(core, streamReads, record);
    for (const [deviceId, stream] of core.streams.current.entries()) {
      const record = records.find((candidate) => candidate.target.deviceId === deviceId);
      if (
        !record ||
        resolvePreferredTransport(record, core.serialSessions.current) !== "http" ||
        core.streamBaseUrls.current.get(deviceId) !== rememberedHttpBaseUrl(record)
      ) {
        stream.close();
        core.streams.current.delete(deviceId);
        core.streamBaseUrls.current.delete(deviceId);
      }
    }
  }, [beginDeviceRead, core, currentDeviceOperation, currentDeviceRead, records]);
}

export function useRegistryTeardownEffects(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
): void {
  useEffect(() => {
    const releaseLeases = () => {
      for (const record of records) releaseDevdLeaseForRecord(record, true);
    };
    window.addEventListener("pagehide", releaseLeases);
    return () => window.removeEventListener("pagehide", releaseLeases);
  }, [records]);

  useEffect(() => {
    return () => {
      resetRegistryRuntime(core);
    };
  }, [core]);
}
