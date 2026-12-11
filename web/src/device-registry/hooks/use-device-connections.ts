import { useCallback, useMemo } from "react";
import {
  bindDevdCompanionLan,
  bridgeAuthToken,
  clearDevdCompanionLan,
  createDevdWebLease,
  getBridgeBootstrap,
  getDevdDeviceIdentity,
  getDevdSerialSession,
  normalizeBaseUrl,
  probeDevice,
  releaseDevdWebLease,
  scanDevdDevices,
  toErrorEnvelope,
} from "../../api/client";
import type {
  DevdDevice,
  DeviceRecord,
  DeviceTarget,
  LanCompanionBinding,
  ProbeResult,
} from "../../api/types";
import { findFirmwareArtifactForIdentity } from "../../firmware/catalog";
import { makeMockUsbSerialRecord } from "../../fixtures/mockDevices";
import type { AddDeviceInput, AddDeviceResult, DeviceChannelTransport } from "../context";
import {
  devdLanBaseUrl,
  devdLogicalDeviceId,
  isManageableDevdDevice,
  mergeRememberedChannels,
  rememberedDevdChannel,
  resolveManualHttpChannelPersistence,
} from "../registry-channels";
import {
  DEVD_SERIAL_SESSION_LIMITS,
  type DeviceOperationContext,
  type DeviceRegistryCore,
  type DeviceRuntimeSnapshot,
  LEGACY_CLOSED_RUNTIME,
  nextPendingDevdLeaseKey,
  type PendingDevdLease,
  waitForPendingDevdLeaseRelease,
} from "../registry-core";
import {
  acceptsFirmwareMismatch,
  assertProbeResultIdentity,
  firmwareMismatchError,
  recordFromDevdProbe,
  recordFromProbe,
} from "../registry-probes";
import {
  type DevdLeaseSnapshot,
  recordFromStoredTarget,
  staleAddDeviceResult,
  upsertRecord,
} from "../registry-records";
import type { DeviceReads } from "./use-device-reads";
import type { DeviceRuntime } from "./use-device-runtime";
import { useKnownChannelConnection } from "./use-known-channel-connection";
import type { UsbSerialConnections } from "./use-usb-serial";

export type ConnectionContext = {
  core: DeviceRegistryCore;
  records: DeviceRecord[];
  currentDeviceOperation: DeviceReads["currentDeviceOperation"];
  invalidateDeviceReads: DeviceReads["invalidateDeviceReads"];
  closeDeviceRuntime: DeviceRuntime["closeDeviceRuntime"];
  captureDeviceRuntime: DeviceRuntime["captureDeviceRuntime"];
  markClosedRuntimeUnavailable: DeviceRuntime["markClosedRuntimeUnavailable"];
  markDeviceRuntimeUnavailable: DeviceRuntime["markDeviceRuntimeUnavailable"];
  restoreDevdRuntime: DeviceRuntime["restoreDevdRuntime"];
  startDevdLeaseHeartbeat: DeviceRuntime["startDevdLeaseHeartbeat"];
};

type DevdAddSession = {
  deps: ConnectionContext;
  generation: number;
  input: AddDeviceInput;
  baseUrl: string;
  operationContext?: DeviceOperationContext;
  pendingLeaseKey: string | null;
  pendingLease: PendingDevdLease | null;
  releaseUnscopedDevdAdd: (() => void) | null;
  existingOperationRecord?: DeviceRecord;
  existingRuntimeClosed: boolean;
  existingRuntimeSnapshot?: DeviceRuntimeSnapshot;
};

type DevdSelection =
  | { ok: true; device: DevdDevice; bridgeAuth: boolean }
  | { ok: false; result: AddDeviceResult };

type DevdLeaseAcquisition =
  | { ok: true; lease: DevdLeaseSnapshot; reusableLease: boolean }
  | { ok: false; result: AddDeviceResult };

type DevdProbeResult =
  | { ok: true; result: ProbeResult; record: DeviceRecord }
  | { ok: false; result: AddDeviceResult };

type CompanionProbe = {
  result: ProbeResult;
  successfulBaseUrl: string;
  preferredBaseUrl: string;
  fallbackBaseUrl: string;
  mdnsBaseUrl: string;
};

export type DeviceConnections = {
  addDevice: (
    input: AddDeviceInput,
    operationContext?: DeviceOperationContext,
  ) => Promise<AddDeviceResult>;
  addDevdDevice: (
    input: AddDeviceInput,
    operationContext?: DeviceOperationContext,
  ) => Promise<AddDeviceResult>;
  confirmDevdCompanionLan: (deviceId: string, devdBaseUrl: string) => Promise<AddDeviceResult>;
  dismissDevdCompanionLan: (deviceId: string, devdBaseUrl: string) => Promise<AddDeviceResult>;
  connectKnownDeviceChannel: (
    deviceId: string,
    transport: DeviceChannelTransport,
    options?: Pick<AddDeviceInput, "ignoreFirmwareMismatch">,
  ) => Promise<AddDeviceResult>;
  rememberDiscoveredChannels: (devdBaseUrl: string, devices: DevdDevice[]) => void;
  attachMockUsbSerialDevice: () => AddDeviceResult;
  stageDeviceRecord: (record: DeviceRecord) => void;
};

function operationCurrent(
  deps: ConnectionContext,
  operationContext?: DeviceOperationContext,
): boolean {
  return (
    !operationContext ||
    deps.currentDeviceOperation(operationContext.deviceId, operationContext.token)
  );
}

async function addHttpDeviceFromTarget(
  deps: ConnectionContext,
  input: AddDeviceInput,
  baseUrl: string,
  operationContext?: DeviceOperationContext,
): Promise<AddDeviceResult> {
  const bootstrap = await getBridgeBootstrap(baseUrl);
  if (bootstrap?.app?.mode === "http_service" || bootstrap?.app?.mode === "http_service_api_only") {
    return {
      ok: false,
      error: {
        code: "devd_http_service_requires_devd_panel",
        message:
          "This endpoint is a mains-aegis-devd HTTP service. Connect it from the devd panel, not LAN status.",
        retryable: false,
        details: null,
      },
    };
  }
  const result = await probeDevice(baseUrl);
  assertProbeResultIdentity(
    result,
    input.expectedDeviceId ?? operationContext?.deviceId ?? result.identity.device_id,
  );
  if (
    operationContext &&
    !deps.currentDeviceOperation(operationContext.deviceId, operationContext.token)
  )
    return staleAddDeviceResult();
  const firmwareMatch = await findFirmwareArtifactForIdentity(result.identity);
  if (!firmwareMatch && !acceptsFirmwareMismatch(input.ignoreFirmwareMismatch, result.identity))
    return { ok: false, error: firmwareMismatchError(result.identity) };
  const persistedHttpChannel = resolveManualHttpChannelPersistence({
    baseUrl,
    rememberedHttpBaseUrl: input.rememberedHttpBaseUrl,
    rememberedHttpMdnsHost: input.rememberedHttpMdnsHost,
    rememberedHttpFallbackBaseUrl: input.rememberedHttpFallbackBaseUrl,
    identityHostnameFqdn: result.identity.hostname_fqdn,
    networkIpv4: result.network.ipv4,
  });
  const existingRecord = deps.core.recordsRef.current.find(
    (candidate) => candidate.target.deviceId === result.identity.device_id,
  );
  const target: DeviceTarget = {
    deviceId: result.identity.device_id,
    baseUrl: persistedHttpChannel.savedBaseUrl,
    alias: input.alias?.trim() || result.identity.hostname,
    location: input.location?.trim() || "Unassigned",
    addedAt: existingRecord?.target.addedAt ?? new Date().toISOString(),
    transport: "http",
    preferredTransport: "http",
    rememberedChannels: {
      http: {
        baseUrl: persistedHttpChannel.rememberedHttpBaseUrl,
        seenAt: new Date().toISOString(),
        source: "manual",
        mdnsHost: persistedHttpChannel.rememberedHttpMdnsHost,
        fallbackBaseUrl: persistedHttpChannel.rememberedHttpFallbackBaseUrl,
      },
    },
  };
  const record = recordFromProbe(
    target,
    result,
    "online",
    result.identity.capabilities.sse ? "idle" : "polling",
  );
  if (
    operationContext &&
    (operationContext.deviceId !== result.identity.device_id ||
      !deps.currentDeviceOperation(operationContext.deviceId, operationContext.token))
  )
    return staleAddDeviceResult();
  if (existingRecord) {
    const closedRuntime = await deps.closeDeviceRuntime(result.identity.device_id, existingRecord);
    if (
      operationContext &&
      !deps.currentDeviceOperation(operationContext.deviceId, operationContext.token)
    ) {
      deps.markClosedRuntimeUnavailable(existingRecord, closedRuntime);
      return staleAddDeviceResult();
    }
  }
  deps.invalidateDeviceReads(result.identity.device_id);
  deps.core.setRecords((current) => upsertRecord(current, record));
  return { ok: true, record };
}

function clearPendingLease(session: DevdAddSession): void {
  if (
    session.pendingLeaseKey &&
    session.pendingLease &&
    session.deps.core.pendingDevdLeases.current.get(session.pendingLeaseKey) ===
      session.pendingLease
  )
    session.deps.core.pendingDevdLeases.current.delete(session.pendingLeaseKey);
  session.pendingLease = null;
  session.pendingLeaseKey = null;
}

async function releasePendingLease(session: DevdAddSession): Promise<void> {
  const leaseToRelease = session.pendingLease;
  if (!leaseToRelease) return;
  await leaseToRelease.release();
  clearPendingLease(session);
}

async function scanAndSelectDevdDevice(session: DevdAddSession): Promise<DevdSelection> {
  const { baseUrl, input } = session;
  const bridgeAuth = bridgeAuthToken(baseUrl) !== null;
  const scan = await scanDevdDevices(baseUrl);
  if (!devdAddIsCurrent(session)) return { ok: false, result: staleAddDeviceResult() };
  const manageableDevices = scan.devices.filter((device) => isManageableDevdDevice(device));
  const selectedDevice = input.devdDeviceId
    ? manageableDevices.find((device) => device.id === input.devdDeviceId)
    : manageableDevices.length === 1
      ? manageableDevices[0]
      : null;
  if (!selectedDevice) {
    return {
      ok: false,
      result: {
        ok: false,
        error: {
          code:
            manageableDevices.length === 0 ? "devd_no_manageable_device" : "devd_multiple_devices",
          message:
            manageableDevices.length === 0
              ? "No USB CDC or LAN device is available through mains-aegis-devd"
              : "Multiple devices are available; select one device before adding the devd control surface",
          retryable: false,
          details: { devices: manageableDevices },
        },
      },
    };
  }
  return { ok: true, device: selectedDevice, bridgeAuth };
}

function devdAddIsCurrent(session: DevdAddSession): boolean {
  return (
    session.deps.core.lifecycleGeneration.current === session.generation &&
    operationCurrent(session.deps, session.operationContext)
  );
}

async function addDevdLanDevice(
  session: DevdAddSession,
  selectedDevice: DevdDevice,
): Promise<AddDeviceResult> {
  const { deps, baseUrl, input, operationContext } = session;
  const identity =
    selectedDevice.identity ?? (await getDevdDeviceIdentity(baseUrl, selectedDevice.id));
  const lanBaseUrl = devdLanBaseUrl(selectedDevice, identity);
  if (!lanBaseUrl) {
    return {
      ok: false,
      error: {
        code: "devd_lan_address_missing",
        message: "This devd LAN device does not expose a direct hardware HTTP target yet",
        retryable: true,
        details: { device: selectedDevice },
      },
    };
  }
  const result = await probeDevice(lanBaseUrl);
  if (!devdAddIsCurrent(session)) return staleAddDeviceResult();
  assertProbeResultIdentity(result, identity.device_id);
  if (!devdAddIsCurrent(session)) return staleAddDeviceResult();
  const firmwareMatch = await findFirmwareArtifactForIdentity(result.identity);
  if (!firmwareMatch && !acceptsFirmwareMismatch(input.ignoreFirmwareMismatch, result.identity))
    return recoverDevdAddFailure(session, firmwareMismatchError(result.identity));
  if (!devdAddIsCurrent(session)) return staleAddDeviceResult();
  const target: DeviceTarget = {
    deviceId: result.identity.device_id,
    baseUrl: lanBaseUrl,
    alias: input.alias?.trim() || result.identity.hostname,
    location: input.location?.trim() || "LAN",
    addedAt: new Date().toISOString(),
    transport: "http",
    preferredTransport: "http",
    rememberedChannels: {
      http: {
        baseUrl: lanBaseUrl,
        seenAt: new Date().toISOString(),
        source: "devd_discovery",
      },
    },
  };
  const record = recordFromProbe(
    target,
    result,
    "online",
    result.identity.capabilities.sse ? "idle" : "polling",
  );
  if (
    operationContext &&
    (operationContext.deviceId !== result.identity.device_id ||
      !operationCurrent(deps, operationContext))
  )
    return staleAddDeviceResult();
  const existingRecord = deps.records.find(
    (candidate) => candidate.target.deviceId === result.identity.device_id,
  );
  if (
    existingRecord &&
    existingRecord.target.deviceId !== session.existingOperationRecord?.target.deviceId
  ) {
    const closedRuntime = await deps.closeDeviceRuntime(result.identity.device_id, existingRecord);
    if (operationContext && !operationCurrent(deps, operationContext)) {
      deps.markClosedRuntimeUnavailable(existingRecord, closedRuntime);
      return staleAddDeviceResult();
    }
  }
  if (session.existingOperationRecord) {
    session.existingRuntimeSnapshot = await deps.closeDeviceRuntime(
      session.existingOperationRecord.target.deviceId,
      session.existingOperationRecord,
    );
    if (operationContext && !operationCurrent(deps, operationContext)) {
      deps.markClosedRuntimeUnavailable(
        session.existingOperationRecord,
        session.existingRuntimeSnapshot,
      );
      return staleAddDeviceResult();
    }
  }
  deps.invalidateDeviceReads(result.identity.device_id);
  deps.core.setRecords((current) => upsertRecord(current, record));
  return { ok: true, record };
}

async function acquireUnscopedDevdAddLock(
  session: DevdAddSession,
  selectedDevice: DevdDevice,
): Promise<void> {
  if (session.operationContext) return;
  const { deps, baseUrl } = session;
  const lockKey = `${baseUrl}:${selectedDevice.id}`;
  const previous = deps.core.unscopedDevdAdds.current.get(lockKey);
  let releaseLock!: () => void;
  const lock = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  deps.core.unscopedDevdAdds.current.set(lockKey, lock);
  if (previous) await previous;
  session.releaseUnscopedDevdAdd = () => {
    if (deps.core.unscopedDevdAdds.current.get(lockKey) === lock)
      deps.core.unscopedDevdAdds.current.delete(lockKey);
    releaseLock();
  };
  session.existingOperationRecord = deps.core.recordsRef.current.find(
    (candidate) => candidate.target.deviceId === devdLogicalDeviceId(selectedDevice),
  );
}

type DevdLeaseResolution = {
  reusableLease: DevdLeaseSnapshot | null;
};

async function resolveDevdLease(
  session: DevdAddSession,
  selectedDevice: DevdDevice,
): Promise<DevdLeaseResolution> {
  const { deps, input, baseUrl, existingOperationRecord } = session;
  const rememberedDeviceId = existingOperationRecord
    ? (rememberedDevdChannel(existingOperationRecord)?.devdDeviceId ?? input.devdDeviceId ?? null)
    : (input.devdDeviceId ?? null);
  const existingLeaseExpired = Boolean(
    existingOperationRecord?.serial?.leaseExpiresAt &&
      Date.parse(existingOperationRecord.serial.leaseExpiresAt) <= Date.now(),
  );
  if (existingOperationRecord) {
    const pendingClose = deps.core.closingDeviceRuntimes.current.get(
      existingOperationRecord.target.deviceId,
    );
    if (pendingClose) await pendingClose.catch(() => undefined);
  }
  const closedRuntimeId = existingOperationRecord
    ? deps.core.closedRuntimeIds.current.get(existingOperationRecord.target.deviceId)
    : undefined;
  const existingRuntimeWasClosed =
    existingOperationRecord !== undefined &&
    closedRuntimeId !== undefined &&
    (closedRuntimeId === existingOperationRecord.runtimeId ||
      (closedRuntimeId === LEGACY_CLOSED_RUNTIME &&
        existingOperationRecord.runtimeId === undefined));
  const reusableLease =
    existingOperationRecord?.serial?.source === "devd" &&
    existingOperationRecord.serial.baseUrl === baseUrl &&
    existingOperationRecord.serial.leaseId &&
    !existingLeaseExpired &&
    rememberedDeviceId === selectedDevice.id &&
    !existingRuntimeWasClosed
      ? {
          lease_id: existingOperationRecord.serial.leaseId,
          expires_at: existingOperationRecord.serial.leaseExpiresAt ?? "",
          heartbeat_interval_ms: existingOperationRecord.serial.heartbeatIntervalMs ?? 2000,
          lease_ttl_ms: existingOperationRecord.serial.leaseTtlMs ?? 8000,
        }
      : null;
  return { reusableLease };
}

async function createDevdLeaseWithRecovery(
  session: DevdAddSession,
  selectedDevice: DevdDevice,
): Promise<DevdLeaseAcquisition> {
  const { deps, baseUrl, operationContext, existingOperationRecord } = session;
  try {
    return {
      ok: true,
      lease: await createDevdWebLease(baseUrl, selectedDevice.id),
      reusableLease: false,
    };
  } catch (error) {
    if (
      existingOperationRecord?.serial?.source !== "devd" ||
      toErrorEnvelope(error).code !== "device_lease_conflict"
    )
      throw error;
    if (operationContext && !operationCurrent(deps, operationContext))
      return { ok: false, result: staleAddDeviceResult() };
    session.existingRuntimeSnapshot = deps.captureDeviceRuntime(
      existingOperationRecord.target.deviceId,
    );
    const closedRuntime = await deps.closeDeviceRuntime(
      existingOperationRecord.target.deviceId,
      existingOperationRecord,
    );
    session.existingRuntimeSnapshot = closedRuntime;
    session.existingRuntimeClosed = true;
    if (operationContext && !operationCurrent(deps, operationContext)) {
      deps.markClosedRuntimeUnavailable(existingOperationRecord, session.existingRuntimeSnapshot);
      return { ok: false, result: staleAddDeviceResult() };
    }
    return {
      ok: true,
      lease: await createDevdWebLease(baseUrl, selectedDevice.id),
      reusableLease: false,
    };
  }
}

function registerPendingDevdLease(
  session: DevdAddSession,
  selectedDevice: DevdDevice,
  lease: DevdLeaseSnapshot,
): void {
  const { deps, baseUrl, operationContext, existingOperationRecord } = session;
  session.pendingLeaseKey =
    operationContext?.deviceId ??
    existingOperationRecord?.target.deviceId ??
    `pending:${baseUrl}:${selectedDevice.id}:${nextPendingDevdLeaseKey()}`;
  let releasePromise: Promise<void> | null = null;
  session.pendingLease = {
    release: async () => {
      if (!releasePromise)
        releasePromise = releaseDevdWebLease(baseUrl, lease.lease_id)
          .then(() => undefined)
          .catch((error) => {
            releasePromise = null;
            throw error;
          });
      await releasePromise;
    },
  };
  deps.core.pendingDevdLeases.current.set(session.pendingLeaseKey, session.pendingLease);
}

async function acquireDevdLease(
  session: DevdAddSession,
  selectedDevice: DevdDevice,
): Promise<DevdLeaseAcquisition> {
  const { reusableLease } = await resolveDevdLease(session, selectedDevice);
  if (!devdAddIsCurrent(session)) return { ok: false, result: staleAddDeviceResult() };
  if (reusableLease) return { ok: true, lease: reusableLease, reusableLease: true };
  const created = await createDevdLeaseWithRecovery(session, selectedDevice);
  if (!created.ok) return created;
  registerPendingDevdLease(session, selectedDevice, created.lease);
  if (!devdAddIsCurrent(session)) {
    await releasePendingLease(session).catch(() => undefined);
    return { ok: false, result: staleAddDeviceResult() };
  }
  return created;
}

async function probeDevdAdd(
  session: DevdAddSession,
  selectedDevice: DevdDevice,
  lease: DevdLeaseSnapshot,
  reusableLease: boolean,
  bridgeAuth: boolean,
): Promise<DevdProbeResult> {
  const { deps, baseUrl, input, operationContext } = session;
  const result = await probeDevice(
    baseUrl,
    lease.lease_id,
    bridgeAuth ? { bridgeAuth: true } : undefined,
  );
  assertProbeResultIdentity(
    result,
    session.existingOperationRecord?.target.deviceId ?? result.identity.device_id,
  );
  if (
    operationContext &&
    !deps.currentDeviceOperation(operationContext.deviceId, operationContext.token)
  )
    return { ok: false, result: staleAddDeviceResult() };
  const firmwareMatch = await findFirmwareArtifactForIdentity(result.identity);
  if (!firmwareMatch && !acceptsFirmwareMismatch(input.ignoreFirmwareMismatch, result.identity)) {
    if (!reusableLease) await releasePendingLease(session).catch(() => undefined);
    return {
      ok: false,
      result: {
        ok: false,
        error: firmwareMismatchError(result.identity),
      },
    };
  }
  const serialSession = await getDevdSerialSession(baseUrl, {
    ...DEVD_SERIAL_SESSION_LIMITS,
    leaseId: lease.lease_id,
  });
  const target: DeviceTarget = {
    deviceId: result.identity.device_id,
    baseUrl,
    alias: input.alias?.trim() || result.identity.hostname,
    location: input.location?.trim() || "devd",
    addedAt: new Date().toISOString(),
    preferredTransport: "devd",
    rememberedChannels: {
      devd: {
        baseUrl,
        devdDeviceId: selectedDevice.id,
        seenAt: new Date().toISOString(),
        transport: "usb",
      },
    },
    bridgeAuth: bridgeAuth || undefined,
    transport: "devd",
    serialProtocol: serialSession.protocol,
  };
  const record = recordFromDevdProbe(target, result, serialSession, lease);
  if (
    operationContext &&
    (operationContext.deviceId !== result.identity.device_id ||
      !operationCurrent(deps, operationContext))
  ) {
    if (!reusableLease) await releasePendingLease(session).catch(() => undefined);
  }
  if (
    operationContext &&
    (operationContext.deviceId !== result.identity.device_id ||
      !operationCurrent(deps, operationContext))
  )
    return { ok: false, result: staleAddDeviceResult() };
  return { ok: true, result, record };
}

async function commitDevdAdd(
  session: DevdAddSession,
  result: ProbeResult,
  record: DeviceRecord,
  reusableLease: boolean,
): Promise<AddDeviceResult> {
  const { deps, operationContext, existingOperationRecord } = session;
  const existingRecord = deps.records.find(
    (candidate) => candidate.target.deviceId === result.identity.device_id,
  );
  if (
    existingRecord &&
    existingRecord.target.deviceId !== existingOperationRecord?.target.deviceId
  ) {
    const closedRuntime = await deps.closeDeviceRuntime(result.identity.device_id, existingRecord);
    if (operationContext && !operationCurrent(deps, operationContext)) {
      await releasePendingLease(session).catch(() => undefined);
      deps.markClosedRuntimeUnavailable(existingRecord, closedRuntime);
      return staleAddDeviceResult();
    }
  }
  if (existingOperationRecord && !session.existingRuntimeClosed && !reusableLease) {
    session.existingRuntimeSnapshot = deps.captureDeviceRuntime(
      existingOperationRecord.target.deviceId,
    );
    const closedRuntime = await deps.closeDeviceRuntime(
      existingOperationRecord.target.deviceId,
      existingOperationRecord,
    );
    session.existingRuntimeSnapshot = closedRuntime;
    session.existingRuntimeClosed = true;
    if (operationContext && !operationCurrent(deps, operationContext)) {
      await releasePendingLease(session).catch(() => undefined);
      deps.markClosedRuntimeUnavailable(existingOperationRecord, closedRuntime);
      return staleAddDeviceResult();
    }
  }
  if (!devdAddIsCurrent(session)) {
    if (!reusableLease) await releasePendingLease(session).catch(() => undefined);
    return staleAddDeviceResult();
  }
  deps.startDevdLeaseHeartbeat(record);
  clearPendingLease(session);
  deps.invalidateDeviceReads(result.identity.device_id);
  deps.core.setRecords((current) => upsertRecord(current, record));
  return { ok: true, record };
}

async function recoverDevdAddFailure(
  session: DevdAddSession,
  error: unknown,
): Promise<AddDeviceResult> {
  const { deps, operationContext, existingOperationRecord } = session;
  await releasePendingLease(session).catch(() => undefined);
  if (session.generation !== deps.core.lifecycleGeneration.current) return staleAddDeviceResult();
  const operationStillCurrent = devdAddIsCurrent(session);
  if (session.existingRuntimeClosed && existingOperationRecord && operationStillCurrent) {
    const restored = await deps.restoreDevdRuntime(existingOperationRecord, operationContext);
    const operationStillCurrentAfterRestore = operationCurrent(deps, operationContext);
    if (!restored && operationStillCurrentAfterRestore)
      deps.markDeviceRuntimeUnavailable(
        existingOperationRecord,
        toErrorEnvelope(error),
        operationContext,
      );
  }
  if (!operationStillCurrent || (operationContext && !operationCurrent(deps, operationContext))) {
    if (session.existingRuntimeClosed && existingOperationRecord)
      deps.markClosedRuntimeUnavailable(existingOperationRecord, session.existingRuntimeSnapshot);
    return staleAddDeviceResult();
  }
  return { ok: false, error: toErrorEnvelope(error) };
}

function buildDiscoveredChannelMemory(
  devdBaseUrl: string,
  devices: DevdDevice[],
): Map<string, Partial<NonNullable<DeviceTarget["rememberedChannels"]>>> {
  const discoveryByDeviceId = new Map<
    string,
    Partial<NonNullable<DeviceTarget["rememberedChannels"]>>
  >();
  const conflicts = new Set(
    devices.filter((device) => device.lan_conflict_addresses?.length).map(devdLogicalDeviceId),
  );
  for (const device of devices) {
    const logicalDeviceId = devdLogicalDeviceId(device);
    if (!logicalDeviceId) continue;
    const current = discoveryByDeviceId.get(logicalDeviceId) ?? {};
    const lanBaseUrl =
      device.lan_address && !conflicts.has(logicalDeviceId)
        ? devdLanBaseUrl(device, device.identity)
        : null;
    if (lanBaseUrl) {
      current.http = {
        baseUrl: lanBaseUrl,
        seenAt: new Date().toISOString(),
        source: "devd_discovery",
      };
    }
    if (device.transport !== "lan") {
      current.devd = {
        baseUrl: devdBaseUrl,
        devdDeviceId: device.id,
        seenAt: new Date().toISOString(),
        transport: device.transport === "mock" ? "mock" : "usb",
      };
    }
    discoveryByDeviceId.set(logicalDeviceId, current);
  }
  return discoveryByDeviceId;
}

function mergeDiscoveredChannelMemory(
  core: DeviceRegistryCore,
  discoveryByDeviceId: Map<string, Partial<NonNullable<DeviceTarget["rememberedChannels"]>>>,
  invalidateDeviceReads: DeviceReads["invalidateDeviceReads"],
): void {
  for (const record of core.recordsRef.current) {
    const incoming = discoveryByDeviceId.get(record.target.deviceId);
    if (!incoming) continue;
    const currentHttp = record.target.rememberedChannels?.http;
    const nextHttp = incoming.http;
    const currentDevd = record.target.rememberedChannels?.devd;
    const nextDevd = incoming.devd;
    const activeDevdLease = record.serial?.source === "devd" && Boolean(record.serial.leaseId);
    const devdBindingChanged =
      Boolean(nextDevd) &&
      (currentDevd?.baseUrl !== nextDevd?.baseUrl ||
        currentDevd?.devdDeviceId !== nextDevd?.devdDeviceId);
    if (nextHttp && currentHttp?.baseUrl !== nextHttp.baseUrl) {
      invalidateDeviceReads(record.target.deviceId);
    }
    if (devdBindingChanged && !activeDevdLease) invalidateDeviceReads(record.target.deviceId);
  }
  core.setRecords((current) =>
    current.map((record) => {
      const memory = discoveryByDeviceId.get(record.target.deviceId);
      if (!memory) return record;
      const currentDevd = record.target.rememberedChannels?.devd;
      const activeDevdLease = record.serial?.source === "devd" && Boolean(record.serial.leaseId);
      const nextDevd = memory.devd;
      const devdBindingChanged =
        Boolean(nextDevd) &&
        (currentDevd?.baseUrl !== nextDevd?.baseUrl ||
          currentDevd?.devdDeviceId !== nextDevd?.devdDeviceId);
      const nextMemory =
        activeDevdLease && devdBindingChanged ? { ...memory, devd: undefined } : memory;
      return {
        ...record,
        target: {
          ...record.target,
          rememberedChannels: mergeRememberedChannels(record.target.rememberedChannels, nextMemory),
        },
      };
    }),
  );
}

async function probeCompanionLan(companion: LanCompanionBinding): Promise<CompanionProbe> {
  const companionIpBaseUrl = companion.ip.startsWith("mock:")
    ? companion.ip
    : `http://${companion.ip}:${companion.port}`;
  const companionMdnsBaseUrl = companion.mdns_host.startsWith("mock:")
    ? companion.mdns_host
    : `http://${companion.mdns_host}`;
  const fallbackBaseUrl = normalizeBaseUrl(companionIpBaseUrl);
  const mdnsBaseUrl = normalizeBaseUrl(companionMdnsBaseUrl);
  const preferredBaseUrl = mdnsBaseUrl;
  let successfulBaseUrl = preferredBaseUrl;
  let result: ProbeResult;
  try {
    result = await probeDevice(preferredBaseUrl);
  } catch (error) {
    if (!fallbackBaseUrl || fallbackBaseUrl === preferredBaseUrl) throw error;
    successfulBaseUrl = fallbackBaseUrl;
    result = await probeDevice(fallbackBaseUrl);
  }
  return { result, successfulBaseUrl, preferredBaseUrl, fallbackBaseUrl, mdnsBaseUrl };
}

export function useAddDeviceConnection(
  deps: ConnectionContext,
): Pick<DeviceConnections, "addDevice"> {
  const { currentDeviceOperation, invalidateDeviceReads } = deps;

  const addDevice = useCallback(
    async (
      input: AddDeviceInput,
      operationContext?: DeviceOperationContext,
    ): Promise<AddDeviceResult> => {
      const baseUrl = normalizeBaseUrl(input.target);
      const scopedOperation =
        operationContext ??
        (input.expectedDeviceId
          ? {
              deviceId: input.expectedDeviceId,
              token: invalidateDeviceReads(input.expectedDeviceId),
            }
          : undefined);
      if (
        scopedOperation &&
        !currentDeviceOperation(scopedOperation.deviceId, scopedOperation.token)
      )
        return staleAddDeviceResult();
      try {
        return await addHttpDeviceFromTarget(deps, input, baseUrl, scopedOperation);
      } catch (error) {
        if (
          scopedOperation &&
          !currentDeviceOperation(scopedOperation.deviceId, scopedOperation.token)
        )
          return staleAddDeviceResult();
        return { ok: false, error: toErrorEnvelope(error) };
      }
    },
    [currentDeviceOperation, deps, invalidateDeviceReads],
  );

  return { addDevice };
}

export function useAddDevdDeviceConnection(
  deps: ConnectionContext,
): Pick<DeviceConnections, "addDevdDevice"> {
  const { currentDeviceOperation, records } = deps;

  const addDevdDevice = useCallback(
    async (
      input: AddDeviceInput,
      operationContext?: DeviceOperationContext,
    ): Promise<AddDeviceResult> => {
      const baseUrl = normalizeBaseUrl(input.target);
      const session: DevdAddSession = {
        deps,
        generation: deps.core.lifecycleGeneration.current,
        input,
        baseUrl,
        operationContext,
        pendingLeaseKey: null,
        pendingLease: null,
        releaseUnscopedDevdAdd: null,
        existingOperationRecord: operationContext
          ? records.find((candidate) => candidate.target.deviceId === operationContext.deviceId)
          : undefined,
        existingRuntimeClosed: false,
      };
      if (
        operationContext &&
        !currentDeviceOperation(operationContext.deviceId, operationContext.token)
      )
        return staleAddDeviceResult();
      try {
        if (operationContext) {
          await waitForPendingDevdLeaseRelease(
            deps.core.pendingDevdLeases.current,
            operationContext.deviceId,
          );
          if (!currentDeviceOperation(operationContext.deviceId, operationContext.token))
            return staleAddDeviceResult();
        }
        const selection = await scanAndSelectDevdDevice(session);
        if (!selection.ok) return selection.result;
        if (selection.device.transport === "lan")
          return await addDevdLanDevice(session, selection.device);
        await acquireUnscopedDevdAddLock(session, selection.device);
        const acquired = await acquireDevdLease(session, selection.device);
        if (!acquired.ok) return acquired.result;
        const probed = await probeDevdAdd(
          session,
          selection.device,
          acquired.lease,
          acquired.reusableLease,
          selection.bridgeAuth,
        );
        if (!probed.ok) return probed.result;
        return await commitDevdAdd(session, probed.result, probed.record, acquired.reusableLease);
      } catch (error) {
        return recoverDevdAddFailure(session, error);
      } finally {
        session.releaseUnscopedDevdAdd?.();
      }
    },
    [currentDeviceOperation, deps, records],
  );

  return { addDevdDevice };
}

async function commitCompanionLan(
  deps: ConnectionContext,
  previous: DeviceRecord | undefined,
  logicalDeviceId: string,
  target: DeviceTarget,
  result: ProbeResult,
  stillCurrent: () => boolean,
): Promise<AddDeviceResult> {
  const previousRuntimeSnapshot = previous
    ? await deps.closeDeviceRuntime(logicalDeviceId, previous)
    : undefined;
  if (!stillCurrent()) {
    if (previous) deps.markClosedRuntimeUnavailable(previous, previousRuntimeSnapshot);
    return staleAddDeviceResult();
  }
  let mergedRecord = recordFromProbe(
    target,
    result,
    "online",
    result.identity.capabilities.sse ? "idle" : "polling",
  );
  deps.core.setRecords((current) => {
    const existing = current.find((candidate) => candidate.target.deviceId === logicalDeviceId);
    const nextTarget: DeviceTarget = existing
      ? {
          ...target,
          alias: existing.target.alias || target.alias,
          location: existing.target.location || target.location,
          addedAt: existing.target.addedAt || target.addedAt,
        }
      : target;
    const nextRecord = recordFromProbe(
      nextTarget,
      result,
      "online",
      result.identity.capabilities.sse ? "idle" : "polling",
    );
    const merged = upsertRecord(current, nextRecord);
    mergedRecord =
      merged.find((candidate) => candidate.target.deviceId === logicalDeviceId) ?? nextRecord;
    return merged;
  });
  return { ok: true, record: mergedRecord };
}

export function useConfirmCompanionLanConnection(
  deps: ConnectionContext,
): Pick<DeviceConnections, "confirmDevdCompanionLan"> {
  const { currentDeviceOperation, invalidateDeviceReads, records } = deps;

  const confirmDevdCompanionLan = useCallback(
    async (deviceId: string, devdBaseUrl: string): Promise<AddDeviceResult> => {
      const operationToken = invalidateDeviceReads(deviceId);
      try {
        const updated = await bindDevdCompanionLan(deviceId, {}, devdBaseUrl);
        const companion = updated.binding?.lan_companion;
        if (!companion) {
          return {
            ok: false,
            error: {
              code: "companion_lan_bind_failed",
              message: "devd did not return a saved LAN companion binding",
              retryable: true,
              details: { deviceId },
            },
          };
        }
        const probe = await probeCompanionLan(companion);
        const logicalDeviceId =
          updated.binding?.logical_device_id ?? probe.result.identity.device_id;
        if (logicalDeviceId !== probe.result.identity.device_id)
          throw new Error(
            `LAN companion resolved to unexpected device ${probe.result.identity.device_id}`,
          );
        assertProbeResultIdentity(probe.result, logicalDeviceId);
        const logicalOperationToken =
          logicalDeviceId === deviceId ? operationToken : invalidateDeviceReads(logicalDeviceId);
        const stillCurrent = () =>
          currentDeviceOperation(deviceId, operationToken) &&
          currentDeviceOperation(logicalDeviceId, logicalOperationToken);
        if (!stillCurrent()) return staleAddDeviceResult();
        const firmwareMatch = await findFirmwareArtifactForIdentity(probe.result.identity);
        if (!firmwareMatch && !acceptsFirmwareMismatch(undefined, probe.result.identity))
          return { ok: false, error: firmwareMismatchError(probe.result.identity) };
        const target: DeviceTarget = {
          deviceId: logicalDeviceId,
          baseUrl: probe.successfulBaseUrl,
          alias: probe.result.identity.hostname,
          location: "LAN",
          addedAt: new Date().toISOString(),
          transport: "http",
          preferredTransport: "http",
          rememberedChannels: {
            http: {
              baseUrl: probe.preferredBaseUrl,
              seenAt: new Date().toISOString(),
              source: "devd_discovery",
              mdnsHost: companion.mdns_host,
              fallbackBaseUrl: probe.fallbackBaseUrl,
            },
            devd: {
              baseUrl: devdBaseUrl,
              devdDeviceId: updated.id,
              seenAt: new Date().toISOString(),
              transport: updated.transport === "mock" ? "mock" : "usb",
            },
          },
        };
        const previous = records.find((candidate) => candidate.target.deviceId === logicalDeviceId);
        return await commitCompanionLan(
          deps,
          previous,
          logicalDeviceId,
          target,
          probe.result,
          stillCurrent,
        );
      } catch (error) {
        return { ok: false, error: toErrorEnvelope(error) };
      }
    },
    [currentDeviceOperation, deps, invalidateDeviceReads, records],
  );

  return { confirmDevdCompanionLan };
}

export function useDismissCompanionLanConnection(
  deps: ConnectionContext,
): Pick<DeviceConnections, "dismissDevdCompanionLan"> {
  const { core, invalidateDeviceReads } = deps;

  const dismissDevdCompanionLan = useCallback(
    async (deviceId: string, devdBaseUrl: string): Promise<AddDeviceResult> => {
      invalidateDeviceReads(deviceId);
      try {
        const updated = await clearDevdCompanionLan(deviceId, devdBaseUrl);
        const logicalDeviceId = updated.binding?.logical_device_id ?? updated.identity?.device_id;
        const existing =
          logicalDeviceId === null
            ? null
            : (core.recordsRef.current.find(
                (record) => record.target.deviceId === logicalDeviceId,
              ) ?? null);
        if (existing) return { ok: true, record: existing };
        return {
          ok: true,
          record: recordFromStoredTarget({
            deviceId: logicalDeviceId ?? deviceId,
            baseUrl: normalizeBaseUrl(devdBaseUrl),
            alias: updated.display_name || "Saved device",
            location: "USB",
            addedAt: new Date().toISOString(),
            transport: "devd",
          }),
        };
      } catch (error) {
        return { ok: false, error: toErrorEnvelope(error) };
      }
    },
    [core, invalidateDeviceReads],
  );

  return { dismissDevdCompanionLan };
}

export function useRegistryMutations(
  deps: ConnectionContext,
): Pick<
  DeviceConnections,
  "rememberDiscoveredChannels" | "attachMockUsbSerialDevice" | "stageDeviceRecord"
> {
  const { core, invalidateDeviceReads } = deps;

  const rememberDiscoveredChannels = useCallback(
    (devdBaseUrl: string, devices: DevdDevice[]) => {
      const discoveryByDeviceId = buildDiscoveredChannelMemory(devdBaseUrl, devices);
      if (discoveryByDeviceId.size === 0) return;
      mergeDiscoveredChannelMemory(core, discoveryByDeviceId, invalidateDeviceReads);
    },
    [core, invalidateDeviceReads],
  );

  const attachMockUsbSerialDevice = useCallback((): AddDeviceResult => {
    const record = makeMockUsbSerialRecord();
    invalidateDeviceReads(record.target.deviceId);
    core.setRecords((current) => upsertRecord(current, record));
    return { ok: true, record };
  }, [core, invalidateDeviceReads]);

  const stageDeviceRecord = useCallback(
    (record: DeviceRecord) => {
      invalidateDeviceReads(record.target.deviceId);
      core.setRecords((current) => upsertRecord(current, record));
    },
    [core, invalidateDeviceReads],
  );

  return { rememberDiscoveredChannels, attachMockUsbSerialDevice, stageDeviceRecord };
}

export function useDeviceConnections(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  reads: DeviceReads,
  runtime: DeviceRuntime,
  usbSerial: UsbSerialConnections,
): DeviceConnections {
  const { currentDeviceOperation, invalidateDeviceReads } = reads;
  const {
    captureDeviceRuntime,
    closeDeviceRuntime,
    markClosedRuntimeUnavailable,
    markDeviceRuntimeUnavailable,
    restoreDevdRuntime,
    startDevdLeaseHeartbeat,
  } = runtime;
  const { connectUsbSerialDevice } = usbSerial;

  const deps = useMemo<ConnectionContext>(
    () => ({
      core,
      records,
      currentDeviceOperation,
      invalidateDeviceReads,
      closeDeviceRuntime,
      captureDeviceRuntime,
      markClosedRuntimeUnavailable,
      markDeviceRuntimeUnavailable,
      restoreDevdRuntime,
      startDevdLeaseHeartbeat,
    }),
    [
      captureDeviceRuntime,
      closeDeviceRuntime,
      core,
      currentDeviceOperation,
      invalidateDeviceReads,
      markClosedRuntimeUnavailable,
      markDeviceRuntimeUnavailable,
      records,
      restoreDevdRuntime,
      startDevdLeaseHeartbeat,
    ],
  );

  const { addDevice } = useAddDeviceConnection(deps);
  const { addDevdDevice } = useAddDevdDeviceConnection(deps);
  const { confirmDevdCompanionLan } = useConfirmCompanionLanConnection(deps);
  const { dismissDevdCompanionLan } = useDismissCompanionLanConnection(deps);
  const { rememberDiscoveredChannels, attachMockUsbSerialDevice, stageDeviceRecord } =
    useRegistryMutations(deps);
  const { connectKnownDeviceChannel } = useKnownChannelConnection(deps, {
    addDevice,
    addDevdDevice,
    connectUsbSerialDevice,
  });

  return {
    addDevice,
    addDevdDevice,
    confirmDevdCompanionLan,
    dismissDevdCompanionLan,
    connectKnownDeviceChannel,
    rememberDiscoveredChannels,
    attachMockUsbSerialDevice,
    stageDeviceRecord,
  };
}
