import type { DevdSerialSession } from "../api/client";
import {
  buildAdvancedPowerCapabilities,
  buildAdvancedPowerDefaults,
} from "../api/runtimeModeProfiles";
import type {
  ChargeControlDetail,
  DevdWebLease,
  DeviceRecord,
  DeviceSettings,
  DeviceTarget,
  SerialLogEntry,
  SerialTraceEntry,
  UpsStatus,
} from "../api/types";
import type { AddDeviceResult, CommandResult, DeviceChannelTransport } from "./context";
import {
  hydrateRememberedChannels,
  isDevdLeaseInvalidError,
  mergeRememberedChannels,
  rememberedHttpBaseUrls,
} from "./registry-channels";
import { DEVD_SERIAL_SESSION_LIMITS } from "./registry-core";
import { serialLogFromFrame } from "./registry-serial";

export type DeviceReadRequest = {
  deviceId: string;
  transport: DeviceChannelTransport;
  generation: number;
  baseUrl?: string;
};

export function canApplyDeviceRead(
  record: DeviceRecord,
  request: DeviceReadRequest,
  currentGeneration = request.generation,
  currentTransport = record.target.transport ?? "http",
): boolean {
  return (
    currentGeneration === request.generation &&
    record.target.deviceId === request.deviceId &&
    currentTransport === request.transport &&
    (record.target.transport ?? "http") === request.transport &&
    (request.transport === "http" ||
      !record.serial?.source ||
      (request.transport === "serial" && record.serial.source === "web_serial") ||
      (request.transport === "devd" && record.serial.source === "devd")) &&
    (request.transport !== "http" ||
      request.baseUrl === undefined ||
      rememberedHttpBaseUrls(record).includes(request.baseUrl))
  );
}

export function sameDeviceRuntime(candidate: DeviceRecord, previous: DeviceRecord): boolean {
  if (candidate.target.deviceId !== previous.target.deviceId) return false;
  if (candidate.runtimeId !== undefined || previous.runtimeId !== undefined)
    return candidate.runtimeId === previous.runtimeId;
  if (previous.serial?.source === "devd")
    return (
      candidate.serial?.source === "devd" &&
      candidate.serial.baseUrl === previous.serial.baseUrl &&
      candidate.serial.leaseId === previous.serial.leaseId
    );
  if (previous.serial?.source === "web_serial") return candidate.serial?.source === "web_serial";
  return (
    candidate.target.transport === previous.target.transport &&
    candidate.target.baseUrl === previous.target.baseUrl
  );
}

export function markClosedRuntimeUnavailableRecord(
  candidate: DeviceRecord,
  previous: DeviceRecord,
): DeviceRecord {
  if (!sameDeviceRuntime(candidate, previous)) return candidate;
  return {
    ...candidate,
    connectionState: "offline",
    streamState: "error",
    error: null,
    errorSource: undefined,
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
  };
}

export type DeviceSettingsPatch = {
  wifi_configured?: boolean | null;
  wifi_ssid?: string | null;
  log_level?: DeviceSettings["log_level"];
  manual_charge?: DeviceSettings["manual_charge"];
  charge_capabilities?: DeviceSettings["charge_capabilities"];
  advanced_power?: DeviceSettings["advanced_power"];
  advanced_power_capabilities?: DeviceSettings["advanced_power_capabilities"];
};

export type DeviceStatusPatch = {
  charge_control?: UpsStatus["charge_control"];
  chargeControlDetail?: ChargeControlDetail | null;
};

export function recordFromStoredTarget(target: DeviceTarget): DeviceRecord {
  const nextTarget = hydrateRememberedChannels(target);
  return {
    target: nextTarget,
    identity: null,
    network: null,
    settings: null,
    status: null,
    connectionState: nextTarget.transport === "serial" ? "offline" : "connecting",
    streamState: nextTarget.transport === "serial" ? "error" : "idle",
    error:
      nextTarget.transport === "serial"
        ? {
            code: "serial_reconnect_required",
            message: "USB CDC devices require a fresh browser permission grant",
            retryable: true,
            details: null,
          }
        : null,
    lastUpdated: null,
    serial:
      nextTarget.transport === "devd"
        ? {
            connected: false,
            source: "devd",
            baseUrl: nextTarget.baseUrl,
            protocol: nextTarget.serialProtocol ?? "mains-aegis.cdc.v1",
            logs: [],
            trace: [],
          }
        : undefined,
  };
}

export type DevdLeaseSnapshot = Pick<
  DevdWebLease,
  "lease_id" | "expires_at" | "heartbeat_interval_ms" | "lease_ttl_ms"
>;

export function mergeDevdSerial(
  record: DeviceRecord,
  baseUrl: string,
  session: DevdSerialSession,
  lease?: DevdLeaseSnapshot,
): DeviceRecord {
  const liveError =
    session.connected && record.error?.code !== "devd_stream_failed"
      ? liveStatusErrorState(record)
      : {
          error: record.error,
          errorSource: record.errorSource,
          commandError: record.commandError,
        };
  return {
    ...record,
    target: {
      ...record.target,
      transport: "devd",
      rememberedChannels: mergeRememberedChannels(record.target.rememberedChannels, {
        devd: {
          baseUrl,
          devdDeviceId: record.target.rememberedChannels?.devd?.devdDeviceId,
          seenAt: new Date().toISOString(),
          transport: record.target.rememberedChannels?.devd?.transport ?? "usb",
        },
      }),
      serialProtocol: session.protocol,
    },
    connectionState: session.connected ? "online" : record.connectionState,
    ...liveError,
    lastUpdated: session.status ? new Date().toISOString() : record.lastUpdated,
    status: session.status ?? record.status,
    settings: session.settings,
    network:
      record.network && session.status
        ? {
            ...record.network,
            state: session.status.network.state,
            ipv4: session.status.network.ipv4,
            last_error: session.status.network.last_error,
          }
        : record.network,
    serial: {
      connected: session.connected,
      source: "devd",
      baseUrl,
      leaseId: lease?.lease_id ?? record.serial?.leaseId,
      leaseExpiresAt: lease?.expires_at ?? record.serial?.leaseExpiresAt,
      heartbeatIntervalMs: lease?.heartbeat_interval_ms ?? record.serial?.heartbeatIntervalMs,
      leaseTtlMs: lease?.lease_ttl_ms ?? record.serial?.leaseTtlMs,
      protocol: session.protocol,
      status: session.status ?? null,
      logs: session.logs,
      trace: session.trace,
    },
  };
}

export function upsertRecord(records: DeviceRecord[], record: DeviceRecord): DeviceRecord[] {
  const existing = records.find(
    (candidate) => candidate.target.deviceId === record.target.deviceId,
  );
  const next = records.filter((candidate) => candidate.target.deviceId !== record.target.deviceId);
  next.push(existing ? mergeDeviceRecord(existing, record) : record);
  return next;
}

export function mergeDeviceRecord(existing: DeviceRecord, incoming: DeviceRecord): DeviceRecord {
  const preferIncomingTarget =
    incoming.connectionState === "online" || incoming.connectionState === "connecting";
  return {
    ...existing,
    ...incoming,
    target: preferIncomingTarget
      ? {
          ...incoming.target,
          alias: incoming.target.alias || existing.target.alias,
          location: incoming.target.location || existing.target.location,
          preferredTransport:
            incoming.target.preferredTransport ?? existing.target.preferredTransport,
          rememberedChannels: mergeRememberedChannels(
            existing.target.rememberedChannels,
            incoming.target.rememberedChannels,
          ),
        }
      : {
          ...existing.target,
          preferredTransport:
            incoming.target.preferredTransport ?? existing.target.preferredTransport,
          rememberedChannels: mergeRememberedChannels(
            existing.target.rememberedChannels,
            incoming.target.rememberedChannels,
          ),
          serialProtocol: incoming.target.serialProtocol ?? existing.target.serialProtocol,
        },
    serial:
      incoming.target.transport === "http" && existing.target.transport !== "http"
        ? incoming.serial
        : (incoming.serial ?? existing.serial),
    settings: incoming.settings ?? existing.settings,
    status: incoming.status ?? existing.status,
    chargeControlDetail: incoming.chargeControlDetail ?? existing.chargeControlDetail,
    network: incoming.network ?? existing.network,
    identity: incoming.identity ?? existing.identity,
    connectionState:
      incoming.connectionState === "online" || existing.connectionState === "online"
        ? "online"
        : incoming.connectionState,
    streamState: incoming.streamState,
    error: mergedRecordError(existing, incoming),
    errorSource: mergedRecordErrorSource(existing, incoming),
    commandError:
      incoming.commandError !== undefined ? incoming.commandError : existing.commandError,
    lastUpdated: incoming.lastUpdated ?? existing.lastUpdated,
  };
}

function mergedRecordError(existing: DeviceRecord, incoming: DeviceRecord): DeviceRecord["error"] {
  if (incoming.error !== null) return incoming.error;
  if (existing.errorSource === "command") return existing.error ?? existing.commandError ?? null;
  return incoming.commandError ?? null;
}

function mergedRecordErrorSource(
  existing: DeviceRecord,
  incoming: DeviceRecord,
): DeviceRecord["errorSource"] {
  if (incoming.error !== null) return incoming.errorSource;
  if (existing.errorSource === "command" && (existing.error || existing.commandError))
    return "command";
  return incoming.commandError ? "command" : undefined;
}

export function liveStatusErrorState(
  record: DeviceRecord,
): Pick<DeviceRecord, "error" | "errorSource" | "commandError"> {
  if (record.errorSource === "command") {
    return {
      error: record.error,
      errorSource: record.errorSource,
      commandError: record.commandError,
    };
  }
  if (record.errorSource === "read") {
    return {
      error: record.error,
      errorSource: record.errorSource,
      commandError: record.commandError,
    };
  }
  if (record.error && record.errorSource !== "transport") {
    return {
      error: record.error,
      errorSource: record.errorSource,
      commandError: record.commandError,
    };
  }
  return {
    error: record.commandError ?? null,
    errorSource: record.commandError ? "command" : undefined,
    commandError: record.commandError,
  };
}

export function staleDeviceOperationResult(): CommandResult {
  return {
    ok: false,
    error: {
      code: "device_operation_superseded",
      message: "The device connection changed before the operation completed",
      retryable: true,
      details: null,
    },
  };
}

export function staleAddDeviceResult(): AddDeviceResult {
  return {
    ok: false,
    error: staleAddDeviceError(),
  };
}

function staleAddDeviceError(): NonNullable<DeviceRecord["error"]> {
  return {
    code: "device_operation_superseded",
    message: "The device connection changed before the operation completed",
    retryable: true,
    details: null,
  };
}

export function isDevdSerial(record: DeviceRecord): record is DeviceRecord & {
  serial: NonNullable<DeviceRecord["serial"]> & {
    source: "devd";
    baseUrl: string;
  };
} {
  return (
    record.serial?.source === "devd" &&
    record.serial.baseUrl !== undefined &&
    record.serial.baseUrl !== null
  );
}

export function appendSerialLog(record: DeviceRecord, entry: SerialLogEntry): DeviceRecord {
  if (!record.serial) return record;
  return {
    ...record,
    serial: {
      ...record.serial,
      logs: [...record.serial.logs, entry].slice(-DEVD_SERIAL_SESSION_LIMITS.logsLimit),
    },
  };
}

export function appendSerialTrace(record: DeviceRecord, entry: SerialTraceEntry): DeviceRecord {
  if (!record.serial) return record;
  return {
    ...record,
    serial: {
      ...record.serial,
      trace: [...record.serial.trace, entry].slice(-DEVD_SERIAL_SESSION_LIMITS.traceLimit),
    },
  };
}

export function updateSerialSettings(
  record: DeviceRecord,
  patch: DeviceSettingsPatch,
  target: string,
  message: string,
): DeviceRecord {
  const nextSettings = mergeDeviceSettings(record.settings ?? defaultDeviceSettings(), patch);
  const nextRecord: DeviceRecord = {
    ...record,
    settings: nextSettings,
  };
  if (!record.serial) return nextRecord;
  return appendSerialLog(
    nextRecord,
    serialLogFromFrame({ type: "log", level: "info", target, message }),
  );
}

export function patchSerialStatusRecord(
  record: DeviceRecord,
  patch: DeviceStatusPatch,
  target: string,
  message: string,
  clearError = true,
): DeviceRecord {
  const nextStatus = mergeDeviceStatus(record.status, patch);
  const nextRecord: DeviceRecord = {
    ...record,
    status: nextStatus,
    chargeControlDetail: patch.chargeControlDetail ?? record.chargeControlDetail ?? null,
    connectionState: clearError ? "online" : record.connectionState,
    streamState: clearError
      ? record.serial?.source === "web_serial"
        ? "streaming"
        : record.serial?.source === "devd"
          ? "polling"
          : record.streamState === "streaming"
            ? "streaming"
            : record.identity?.capabilities.sse
              ? "idle"
              : "polling"
      : record.streamState,
    error: clearError ? null : record.error,
    errorSource: clearError ? undefined : record.errorSource,
    commandError: clearError ? undefined : record.commandError,
  };
  if (!record.serial) return nextRecord;
  return appendSerialLog(
    nextRecord,
    serialLogFromFrame({ type: "log", level: "info", target, message }),
  );
}

export function recoverReadRecord(
  record: DeviceRecord,
  transport: DeviceChannelTransport,
  streamActive = false,
): DeviceRecord {
  if (!canRecoverReadRecord(record, transport)) return record;
  const streamState =
    transport === "serial"
      ? "streaming"
      : streamActive
        ? "streaming"
        : transport === "devd"
          ? "polling"
          : record.identity?.capabilities.sse
            ? "idle"
            : "polling";
  return {
    ...record,
    connectionState: "online",
    streamState,
    error:
      record.errorSource === "read" || record.errorSource === "transport"
        ? (record.commandError ?? null)
        : record.error,
    errorSource:
      record.errorSource === "read" || record.errorSource === "transport"
        ? record.commandError
          ? "command"
          : undefined
        : record.errorSource,
    commandError: record.commandError,
    serial:
      record.serial && (transport === "serial" || transport === "devd")
        ? {
            ...record.serial,
            connected:
              transport === "serial" || record.serial.leaseId ? true : record.serial.connected,
          }
        : record.serial,
  };
}

function canRecoverReadRecord(record: DeviceRecord, transport: DeviceChannelTransport): boolean {
  // LAN channels are legitimately lease-less; only a devd USB channel needs
  // an active lease to recover.
  const devdChannel = record.target.rememberedChannels?.devd;
  if (
    transport === "devd" &&
    devdChannel &&
    (devdChannel.transport ?? "usb") !== "lan" &&
    !record.serial?.leaseId
  )
    return false;
  if (
    transport === "devd" &&
    record.errorSource === "transport" &&
    isDevdLeaseInvalidError(record.error)
  )
    return false;
  return true;
}

export function mergeLanDeviceSnapshot(
  record: DeviceRecord,
  status: UpsStatus | undefined,
  settings: DeviceSettings,
  message: string,
): DeviceRecord {
  const nextRecord: DeviceRecord = {
    ...record,
    status: status ?? record.status,
    settings,
    network:
      status && record.network
        ? {
            ...record.network,
            state: status.network.state,
            ipv4: status.network.ipv4,
            last_error: status.network.last_error,
          }
        : record.network,
    connectionState: "online",
    error: null,
    errorSource: undefined,
    commandError: undefined,
    lastUpdated: status ? new Date().toISOString() : record.lastUpdated,
  };
  if (!record.serial) return nextRecord;
  return appendSerialLog(
    nextRecord,
    serialLogFromFrame({
      type: "log",
      level: "info",
      target: "lan_http",
      message,
    }),
  );
}

function mergeDeviceSettings(current: DeviceSettings, patch: DeviceSettingsPatch): DeviceSettings {
  return {
    wifi: {
      configured: patch.wifi_configured ?? current.wifi.configured,
      ssid: patch.wifi_ssid === undefined ? current.wifi.ssid : patch.wifi_ssid,
    },
    log_level: patch.log_level ?? current.log_level,
    manual_charge: patch.manual_charge ?? current.manual_charge,
    charge_capabilities: patch.charge_capabilities ?? current.charge_capabilities,
    advanced_power: patch.advanced_power ?? current.advanced_power,
    advanced_power_capabilities:
      patch.advanced_power_capabilities ?? current.advanced_power_capabilities,
  };
}

function mergeDeviceStatus(current: UpsStatus | null, patch: DeviceStatusPatch): UpsStatus | null {
  if (!current) return current;
  return {
    ...current,
    charge_control: patch.charge_control ?? current.charge_control,
  };
}

function chargeControlSummaryFromDetail(
  detail: ChargeControlDetail,
): NonNullable<UpsStatus["charge_control"]> {
  return {
    mode: detail.summary.mode,
    manual_active: detail.summary.manual_active,
    takeover: detail.summary.takeover,
    stop_inhibit: detail.summary.stop_inhibit,
    last_stop_reason: detail.summary.last_stop_reason,
    requested_power_path: detail.readiness.planned_path.requested,
    bound_power_path: detail.readiness.planned_path.bound,
    start_state: detail.readiness.state,
    output_power_w10: detail.telemetry.output_power_w10,
    power_telemetry_fresh: detail.telemetry.power_telemetry_fresh,
  };
}

export function chargeControlPatchFromDetail(detail: ChargeControlDetail): DeviceStatusPatch {
  return {
    charge_control: chargeControlSummaryFromDetail(detail),
    chargeControlDetail: detail,
  };
}

export function chargeControlDetailFromErrorDetails(details: unknown): ChargeControlDetail | null {
  if (!details || typeof details !== "object") return null;
  if (
    "summary" in details &&
    "readiness" in details &&
    "telemetry" in details &&
    "evidence" in details
  ) {
    return details as ChargeControlDetail;
  }
  return null;
}

export function defaultDeviceSettings(): DeviceSettings {
  const ratedVoutMv = 12_000;
  return {
    wifi: {
      configured: false,
      ssid: null,
    },
    log_level: "info",
    manual_charge: {
      target: "full_100",
      speed: "ma_500",
      timer_h: 2,
      power_path: "auto",
    },
    charge_capabilities: {
      target_voltage_mv: 16_800,
      normal_current_ma: 500,
      dc_derated_current_ma: 100,
      dcin_input_limit_ma: 1_000,
      max_output_current_ma: 3_500,
      usb_pd_high_power_min_voltage_mv: 9_000,
      usb_pd_high_power_max_voltage_mv: 20_000,
      usb_pd_high_power_min_power_mw: 20_000,
      loop_start_max_power_without_confirm_w10: 20,
      loop_stop_power_latched_w10: 30,
      loop_telemetry_miss_limit: 2,
      supported_power_paths: ["auto", "dcin", "usbc"],
      auto_path_priority: ["usbc_pd_high_power", "dcin", "usbc"],
    },
    advanced_power: buildAdvancedPowerDefaults(ratedVoutMv),
    advanced_power_capabilities: buildAdvancedPowerCapabilities(ratedVoutMv),
  };
}

export function manualChargePreviewInput(prefs: DeviceSettings["manual_charge"]): {
  target: DeviceSettings["manual_charge"]["target"];
  current_ma: number;
  timer_minutes: number;
  power_path: DeviceSettings["manual_charge"]["power_path"];
} {
  return {
    target: prefs.target,
    current_ma: prefs.speed === "ma_100" ? 100 : 500,
    timer_minutes: prefs.timer_h * 60,
    power_path: prefs.power_path ?? "auto",
  };
}

export function serialCommandUnavailable(): CommandResult {
  return {
    ok: false,
    error: {
      code: "serial_session_required",
      message: "USB CDC device is not connected in this browser session",
      retryable: true,
      details: null,
    },
  };
}

export function deviceNotFoundResult(deviceId: string): CommandResult {
  return {
    ok: false,
    error: {
      code: "device_not_found",
      message: "The selected device is no longer in the local registry.",
      retryable: false,
      details: { deviceId },
    },
  };
}
