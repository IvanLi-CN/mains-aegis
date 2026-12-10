import type { DevdSerialSession } from "../api/client";
import type {
  DeviceRecord,
  DeviceSettings,
  DeviceTarget,
  Identity,
  ProbeResult,
  SerialLogEntry,
  SerialTraceEntry,
  UpsStatus,
} from "../api/types";
import { type DevdLeaseSnapshot, mergeDevdSerial } from "./registry-records";

function newDeviceRuntimeId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  return `runtime-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function recordFromProbe(
  target: DeviceTarget,
  result: ProbeResult,
  connectionState: DeviceRecord["connectionState"],
  streamState: DeviceRecord["streamState"],
  runtimeId?: string,
): DeviceRecord {
  return {
    runtimeId: runtimeId ?? newDeviceRuntimeId(),
    target,
    identity: result.identity,
    network: result.network,
    settings: result.settings,
    status: result.status,
    connectionState,
    streamState,
    error: null,
    lastUpdated: new Date().toISOString(),
  };
}

export function recordFromSerialProbe(
  target: DeviceTarget,
  result: Omit<ProbeResult, "settings"> & { settings: DeviceSettings | null },
  protocol: string,
  logs: SerialLogEntry[] = [],
  trace: SerialTraceEntry[] = [],
): DeviceRecord {
  return {
    runtimeId: newDeviceRuntimeId(),
    target,
    identity: result.identity,
    network: result.network,
    settings: result.settings,
    status: result.status,
    connectionState: "online",
    streamState: "streaming",
    error: null,
    lastUpdated: new Date().toISOString(),
    serial: {
      connected: true,
      source: target.mock ? "mock" : "web_serial",
      protocol,
      logs,
      trace,
    },
  };
}

export function recordFromDevdProbe(
  target: DeviceTarget,
  result: ProbeResult,
  session: DevdSerialSession,
  lease: DevdLeaseSnapshot,
): DeviceRecord {
  return mergeDevdSerial(
    recordFromProbe(target, result, "online", "polling"),
    target.baseUrl,
    session,
    lease,
  );
}

export function recordFromDevdDeviceSnapshot(
  target: DeviceTarget,
  identity: Identity,
  status: UpsStatus | null,
  settings: DeviceSettings,
  session: Pick<DevdSerialSession, "connected" | "protocol" | "logs" | "trace">,
  runtimeId?: string,
): DeviceRecord {
  return {
    runtimeId: runtimeId ?? newDeviceRuntimeId(),
    target,
    identity,
    network: identity.network,
    settings,
    status,
    connectionState: session.connected ? "online" : "offline",
    streamState: "polling",
    error: null,
    lastUpdated: new Date().toISOString(),
    serial: {
      connected: session.connected,
      source: "devd",
      baseUrl: target.baseUrl,
      protocol: session.protocol,
      status,
      logs: session.logs,
      trace: session.trace,
    },
  };
}

export function firmwareMismatchError(identity: Identity): DeviceRecord["error"] {
  return {
    code: "firmware_artifact_mismatch",
    message: `Connected firmware build ${identity.firmware.build_id} does not match any available firmware artifact. defmt decode and safe diagnostics may be wrong. Ignore only if you intentionally run an out-of-catalog build.`,
    retryable: false,
    details: {
      device_id: identity.device_id,
      build_id: identity.firmware.build_id,
      git_sha: identity.firmware.git_sha,
      build_profile: identity.firmware.build_profile,
      features: identity.firmware.features,
    },
  };
}

export function mismatchConsentFromError(error: DeviceRecord["error"]) {
  if (error?.code !== "firmware_artifact_mismatch") return undefined;
  const details = error.details;
  if (
    !details ||
    typeof details !== "object" ||
    !("device_id" in details) ||
    !("build_id" in details)
  )
    return undefined;
  const { device_id: deviceId, build_id: buildId } = details;
  return typeof deviceId === "string" && typeof buildId === "string"
    ? { deviceId, buildId }
    : undefined;
}

export function acceptsFirmwareMismatch(
  consent: { deviceId: string; buildId: string } | undefined,
  identity: Identity,
): boolean {
  return consent?.deviceId === identity.device_id && consent.buildId === identity.firmware.build_id;
}

export function assertProbeResultIdentity(result: ProbeResult, expectedDeviceId: string): void {
  if (
    result.identity.device_id !== expectedDeviceId ||
    (result.status.device_id && result.status.device_id !== expectedDeviceId)
  ) {
    const actual =
      result.status.device_id && result.status.device_id !== expectedDeviceId
        ? result.status.device_id
        : result.identity.device_id;
    const error = new Error(
      `HTTP endpoint resolved to unexpected device ${actual}; expected ${expectedDeviceId}`,
    ) as Error & { envelope: NonNullable<DeviceRecord["error"]> };
    error.envelope = {
      code: "device_identity_mismatch",
      message: error.message,
      retryable: false,
      details: { actual, expected: expectedDeviceId },
    };
    throw error;
  }
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join(" ");
}
