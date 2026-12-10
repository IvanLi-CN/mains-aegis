import { useEffect, useRef } from "react";
import {
  type DevdSerialEvent,
  type DevdSerialEventStream,
  getStatus,
  subscribeDevdSerialEvents,
  toErrorEnvelope,
} from "../../api/client";
import { type StatusStream, subscribeStatusStream } from "../../api/statusStream";
import type { DeviceRecord, UpsStatus } from "../../api/types";
import type { DemoSeed } from "../../fixtures/mockDevices";
import { makeMockRecords } from "../../fixtures/mockDevices";
import {
  rememberedHttpBaseUrl,
  rememberedHttpBaseUrls,
  resolvePreferredTransport,
  withRememberedHttpFallback,
} from "../registry-channels";
import type { DeviceRegistryCore } from "../registry-core";
import { canApplyDeviceRead, liveStatusErrorState } from "../registry-records";
import { releaseDevdLeaseForRecord } from "../registry-runtime";
import { assertStatusIdentity } from "../registry-serial";
import {
  appendSerialLogToSession,
  appendSerialStatusToSession,
  appendSerialTraceToSession,
} from "../registry-serial-session";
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
  refreshDevice: DeviceReads["refreshDevice"];
};

type DevdStreamMeta = {
  baseUrl: string;
  leaseId: string;
  attempts: number;
  lastAttemptAt: number;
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

function resetSeedRuntime(core: DeviceRegistryCore): void {
  for (const stream of core.streams.current.values()) stream.close();
  core.streams.current.clear();
  core.streamBaseUrls.current.clear();
  for (const stream of core.devdStreams.current.values()) stream.close();
  core.devdStreams.current.clear();
  getDevdStreamMeta(core).clear();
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

function syncSeedFromUrl(
  seedRef: MutableRef<DemoSeed | null>,
  initialDemoSeed: DemoSeed | undefined,
  setActiveDemoSeed: (seed: DemoSeed | null) => void,
  core: DeviceRegistryCore,
): void {
  const querySeed = getDemoSeed(initialDemoSeed);
  const nextSeed = querySeed && seedRef.current ? seedRef.current : querySeed;
  if (seedRef.current === nextSeed) return;
  seedRef.current = nextSeed;
  setActiveDemoSeed(nextSeed);
  resetSeedRuntime(core);
  if (!nextSeed) {
    core.setRecords(loadInitialRecords(null));
    return;
  }
  core.setRecords(makeMockRecords(nextSeed));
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

export function useSeedSyncEffect(
  seedRef: MutableRef<DemoSeed | null>,
  initialDemoSeed: DemoSeed | undefined,
  setActiveDemoSeed: (seed: DemoSeed | null) => void,
  core: DeviceRegistryCore,
): void {
  useEffect(() => {
    const onPopState = () => syncSeedFromUrl(seedRef, initialDemoSeed, setActiveDemoSeed, core);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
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
          resolvePreferredTransport(record, core.serialSessions.current) !== "devd" &&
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
  record: DeviceRecord,
  devdBaseUrl: string,
  leaseId: string,
  subscription: DevdSerialEventStream,
  event: DevdSerialEvent,
): void {
  if (core.devdStreams.current.get(record.target.deviceId) !== subscription) return;
  // A live event means the stream recovered; the next failure starts from
  // the first backoff step again (keep the identity for the cleanup check).
  const meta = getDevdStreamMeta(core).get(record.target.deviceId);
  if (meta && meta.attempts > 0) {
    getDevdStreamMeta(core).set(record.target.deviceId, {
      ...meta,
      attempts: 0,
      lastAttemptAt: 0,
    });
  }
  if (event.kind === "serial_trace" && event.payload.trace)
    appendSerialTraceToSession(core, event.payload.trace, record.target.deviceId);
  if (event.kind === "serial_log" && event.payload.log)
    appendSerialLogToSession(core, event.payload.log, record.target.deviceId);
  if (event.kind === "serial_status" && event.payload.status)
    appendSerialStatusToSession(core, event.payload.status, record.target.deviceId);
  core.setRecords((current) =>
    current.map((candidate) =>
      candidate.target.deviceId === record.target.deviceId &&
      candidate.target.transport === "devd" &&
      candidate.serial?.source === "devd" &&
      candidate.serial.baseUrl === devdBaseUrl &&
      candidate.serial.leaseId === leaseId
        ? {
            ...candidate,
            streamState: "streaming",
            connectionState: "online",
            ...liveStatusErrorState(candidate),
            lastUpdated: new Date().toISOString(),
          }
        : candidate,
    ),
  );
}

function handleDevdStreamError(
  core: DeviceRegistryCore,
  reads: DevdStreamReads,
  record: DeviceRecord,
  devdBaseUrl: string,
  leaseId: string,
  subscription: DevdSerialEventStream,
): void {
  if (core.devdStreams.current.get(record.target.deviceId) !== subscription) return;
  const operationToken = core.deviceOperationGenerations.current.get(record.target.deviceId);
  core.devdStreams.current.get(record.target.deviceId)?.close();
  core.devdStreams.current.delete(record.target.deviceId);
  const meta = getDevdStreamMeta(core);
  const attempts = (meta.get(record.target.deviceId)?.attempts ?? 0) + 1;
  meta.set(record.target.deviceId, {
    baseUrl: devdBaseUrl,
    leaseId,
    attempts,
    lastAttemptAt: Date.now(),
  });
  const exhausted = attempts >= DEVD_STREAM_MAX_ATTEMPTS;
  // Reconnect with bounded backoff; surface the failure instead of silently
  // re-subscribing with the same broken lease.
  core.setRecords((current) =>
    current.map((candidate) =>
      candidate.target.deviceId === record.target.deviceId &&
      candidate.target.transport === "devd" &&
      candidate.serial?.source === "devd" &&
      candidate.serial.baseUrl === devdBaseUrl &&
      candidate.serial.leaseId === leaseId
        ? {
            ...candidate,
            streamState: exhausted ? "error" : "polling",
            error: {
              code: "devd_stream_failed",
              message: exhausted
                ? "The devd serial event stream stopped after repeated failures."
                : "The devd serial event stream failed; reconnecting with backoff.",
              retryable: true,
              details: { baseUrl: devdBaseUrl, leaseId, attempts },
            },
            errorSource: "transport",
          }
        : candidate,
    ),
  );
  if (!exhausted) {
    window.setTimeout(() => {
      const current = core.recordsRef.current.find(
        (candidate) => candidate.target.deviceId === record.target.deviceId,
      );
      if (current?.serial?.source !== "devd" || !current.serial.connected) return;
      subscribeDevdRecordStream(core, reads, current);
    }, devdStreamBackoffMs(attempts));
  }
  void reads
    .updateDevdSerialSnapshot(
      record.target.deviceId,
      devdBaseUrl,
      operationToken,
      reads.beginDeviceRead(record.target.deviceId, "devd"),
    )
    .catch(() => undefined);
}

function subscribeDevdRecordStream(
  core: DeviceRegistryCore,
  reads: DevdStreamReads,
  record: DeviceRecord,
): void {
  const devdBaseUrl = record.serial?.source === "devd" ? record.serial.baseUrl : null;
  const leaseId = record.serial?.leaseId;
  if (!devdBaseUrl || !leaseId || !record.serial?.connected) return;
  const meta = getDevdStreamMeta(core);
  const existingMeta = meta.get(record.target.deviceId);
  const existing = core.devdStreams.current.get(record.target.deviceId);
  if (existing && existingMeta?.baseUrl === devdBaseUrl && existingMeta.leaseId === leaseId) return;
  if (existing) {
    // A lease or base URL change invalidates the old subscription.
    existing.close();
    core.devdStreams.current.delete(record.target.deviceId);
  }
  if (
    existingMeta &&
    existingMeta.attempts > 0 &&
    (existingMeta.attempts >= DEVD_STREAM_MAX_ATTEMPTS ||
      Date.now() - existingMeta.lastAttemptAt < devdStreamBackoffMs(existingMeta.attempts))
  )
    return;
  let subscription: DevdSerialEventStream;
  subscription = subscribeDevdSerialEvents(devdBaseUrl, leaseId, {
    onEvent: (event) =>
      handleDevdStreamEvent(core, record, devdBaseUrl, leaseId, subscription, event),
    onError: () => handleDevdStreamError(core, reads, record, devdBaseUrl, leaseId, subscription),
  });
  core.devdStreams.current.set(record.target.deviceId, subscription);
  meta.set(record.target.deviceId, {
    baseUrl: devdBaseUrl,
    leaseId,
    attempts: existingMeta?.attempts ?? 0,
    lastAttemptAt: existingMeta?.lastAttemptAt ?? 0,
  });
}

export function useDevdStreamsEffect(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  demoSeed: DemoSeed | null,
  reads: DeviceReads,
): void {
  const { beginDeviceRead, updateDevdSerialSnapshot } = reads;
  useEffect(() => {
    if (demoSeed) return;
    const streamReads: DevdStreamReads = { beginDeviceRead, updateDevdSerialSnapshot };
    for (const record of records) subscribeDevdRecordStream(core, streamReads, record);
    for (const [deviceId, stream] of core.devdStreams.current.entries()) {
      const record = records.find((candidate) => candidate.target.deviceId === deviceId);
      const meta = getDevdStreamMeta(core).get(deviceId);
      const identityMatches =
        record &&
        record.serial?.source === "devd" &&
        record.serial.connected &&
        record.serial.baseUrl === meta?.baseUrl &&
        record.serial.leaseId === meta?.leaseId;
      if (!identityMatches) {
        stream.close();
        core.devdStreams.current.delete(deviceId);
        getDevdStreamMeta(core).delete(deviceId);
      }
    }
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
    rememberedHttpBaseUrl(currentRecord) !== httpBaseUrl ||
    resolvePreferredTransport(currentRecord, core.serialSessions.current) !== "http"
  )
    return;
  const expectedDeviceId = currentRecord.identity?.device_id ?? currentRecord.target.deviceId;
  if (!status.device_id) {
    subscription.close();
    core.streams.current.delete(record.target.deviceId);
    core.streamBaseUrls.current.delete(record.target.deviceId);
    core.setRecords((current) =>
      current.map((candidate) =>
        candidate.target.deviceId === record.target.deviceId &&
        candidate.target.transport === "http" &&
        rememberedHttpBaseUrl(candidate) === httpBaseUrl
          ? { ...candidate, streamState: "polling" }
          : candidate,
      ),
    );
    void reads.refreshDevice(record.target.deviceId);
    return;
  }
  if (status.device_id !== expectedDeviceId) return;
  core.setRecords((current) =>
    current.map((candidate) =>
      candidate.target.deviceId === record.target.deviceId &&
      candidate.target.transport === "http" &&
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
      rememberedHttpBaseUrl(candidate) === httpBaseUrl &&
      resolvePreferredTransport(candidate, core.serialSessions.current) === "http"
        ? {
            ...candidate,
            streamState: "streaming",
            lastUpdated: new Date().toISOString(),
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
      ) &&
      resolvePreferredTransport(candidate, core.serialSessions.current) === "http"
        ? {
            ...candidate,
            connectionState: envelope.retryable ? "offline" : "error",
            streamState: "error",
            error: envelope,
            errorSource: "transport",
            commandError: candidate.commandError,
            lastUpdated: new Date().toISOString(),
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
  const { beginDeviceRead, currentDeviceOperation, currentDeviceRead, refreshDevice } = reads;
  useEffect(() => {
    const streamReads: HttpStreamReads = {
      beginDeviceRead,
      currentDeviceOperation,
      currentDeviceRead,
      refreshDevice,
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
  }, [beginDeviceRead, core, currentDeviceOperation, currentDeviceRead, records, refreshDevice]);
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
    window.addEventListener("beforeunload", releaseLeases);
    return () => {
      window.removeEventListener("pagehide", releaseLeases);
      window.removeEventListener("beforeunload", releaseLeases);
    };
  }, [records]);

  const initialRecordsRef = useRef(records);
  useEffect(() => {
    return () => {
      for (const stream of core.streams.current.values()) stream.close();
      core.streams.current.clear();
      core.streamBaseUrls.current.clear();
      for (const stream of core.devdStreams.current.values()) stream.close();
      core.devdStreams.current.clear();
      for (const heartbeat of core.devdLeaseHeartbeats.current.values())
        window.clearInterval(heartbeat);
      core.devdLeaseHeartbeats.current.clear();
      for (const record of initialRecordsRef.current) releaseDevdLeaseForRecord(record, true);
      for (const session of core.serialSessions.current.values()) void session.close();
      core.serialSessions.current.clear();
    };
  }, [core]);
}
