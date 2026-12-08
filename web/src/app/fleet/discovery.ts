import { normalizeBaseUrl } from "../../api/client";
import type { DevdDevice, DeviceRecord, LanCompanionCandidate, UpsStatus } from "../../api/types";
import type { DeviceChannelTransport } from "../../device-registry/context";
import {
  channelBadgeLabel,
  preferredRecordTransport,
  sortTransportsByPreference,
} from "../shared/channels";
import type { FleetDeviceEntry } from "../shared/types";

export type DiscoveredLogicalDevice = {
  key: string;
  deviceId: string | null;
  displayName: string;
  endpoint: string;
  existingRecord: DeviceRecord | null;
  pendingCompanionCandidate: LanCompanionCandidate | null;
  channels: Partial<Record<Extract<DeviceChannelTransport, "http" | "devd">, DevdDevice>>;
  availableTransports: Array<Extract<DeviceChannelTransport, "http" | "devd">>;
  connectionLabel: string;
  firmwareLabel: string;
  logLabel: string;
};

export function hasTransportFailure(record: DeviceRecord | null | undefined): boolean {
  return Boolean(
    record &&
      record.errorSource !== "read" &&
      (record.connectionState === "error" ||
        record.streamState === "error" ||
        (record.connectionState === "offline" && record.error !== null)),
  );
}

export function resolveSelectedRecord(
  deviceId: string | null,
  records: DeviceRecord[],
  fleetEntries: FleetDeviceEntry[],
  allowTemporaryRegistry = true,
) {
  if (!deviceId) return null;
  const registryRecord = records.find((record) => record.target.deviceId === deviceId) ?? null;
  const fleetRecord =
    fleetEntries.find((entry) => entry.record.target.deviceId === deviceId)?.record ?? null;
  if (!registryRecord) return fleetRecord;
  if (!fleetRecord) {
    return registryRecord.target.temporary && !allowTemporaryRegistry ? null : registryRecord;
  }
  const registryActionFailure =
    registryRecord.target.transport === "http" &&
    registryRecord.error &&
    !hasTransportFailure(registryRecord);
  if (
    (hasTransportFailure(registryRecord) || registryActionFailure) &&
    !hasTransportFailure(fleetRecord)
  ) {
    return fleetRecord;
  }
  if (registryRecord.target.temporary) return fleetRecord;
  if (registryRecord.target.temporary && !registryRecord.status && fleetRecord.status) {
    return fleetRecord;
  }
  return registryRecord;
}

export function devdLogicalDeviceId(device: DevdDevice): string | null {
  return device.binding?.logical_device_id ?? device.identity?.device_id ?? null;
}

export function bindTargetLabel(record: DeviceRecord): string {
  return `${record.target.alias} (${record.target.deviceId})`;
}

export function discoveryUsbChannel(device: DevdDevice): DevdDevice | null {
  return device.transport === "lan" ? null : device;
}

export function discoveryHttpChannel(device: DevdDevice): DevdDevice | null {
  if (device.transport === "lan") return device;
  if (!device.lan_address) return null;
  return {
    ...device,
    transport: "lan",
    port_path: null,
    lan_address: device.lan_address,
    connection: (device.lan_conflict_addresses?.length ?? 0) > 0 ? "error" : "connected",
  };
}

export function buildDiscoveredLogicalDevices(
  devices: DevdDevice[],
  records: DeviceRecord[],
): DiscoveredLogicalDevice[] {
  const grouped = new Map<string, DiscoveredLogicalDevice>();
  for (const device of devices) {
    const deviceId = devdLogicalDeviceId(device);
    const key = deviceId ?? `pending:${device.id}`;
    const existing = grouped.get(key);
    const nextChannels = {
      ...(existing?.channels ?? {}),
    } as DiscoveredLogicalDevice["channels"];
    const usbChannel = discoveryUsbChannel(device);
    const httpChannel = discoveryHttpChannel(device);
    if (usbChannel) nextChannels.devd = usbChannel;
    if (httpChannel) nextChannels.http = httpChannel;
    const primaryDevice = nextChannels.devd ?? nextChannels.http ?? device;
    const existingRecord = deviceId
      ? (records.find((record) => record.target.deviceId === deviceId) ??
        existing?.existingRecord ??
        null)
      : null;
    const availableTransports = sortTransportsByPreference(
      (["devd", "http"] as const).filter((candidate) => nextChannels[candidate]),
      existingRecord
        ? preferredRecordTransport(existingRecord)
        : nextChannels.devd
          ? "devd"
          : "http",
    );
    const endpoints = availableTransports
      .map((candidate) => nextChannels[candidate])
      .filter((candidate): candidate is DevdDevice => Boolean(candidate))
      .map((candidate) => devdDeviceEndpoint(candidate));
    grouped.set(key, {
      key,
      deviceId,
      displayName: existingRecord?.target.alias ?? deviceId ?? primaryDevice.display_name,
      endpoint: endpoints.join(" / "),
      existingRecord,
      pendingCompanionCandidate: nextChannels.devd?.companion_lan_candidate ?? null,
      channels: nextChannels,
      availableTransports,
      connectionLabel: availableTransports
        .map(
          (candidate) =>
            `${channelBadgeLabel(candidate)} ${nextChannels[candidate]?.connection ?? "pending"}`,
        )
        .join(" / "),
      firmwareLabel: primaryDevice.identity?.firmware.build_id ?? "identity pending",
      logLabel: availableTransports
        .map(
          (candidate) =>
            `${channelBadgeLabel(candidate)} ${nextChannels[candidate]?.log_decode.status ?? "pending"}`,
        )
        .join(" / "),
    });
  }
  return Array.from(grouped.values());
}

export function buildFleetEntries(
  records: DeviceRecord[],
  devdDevices: DevdDevice[],
  devdTarget: string | null,
): FleetDeviceEntry[] {
  const entries = new Map<string, FleetDeviceEntry>();
  for (const record of records) {
    if (devdTarget && record.target.temporary) continue;
    entries.set(record.target.deviceId, {
      key: record.target.deviceId,
      record,
      saved: !record.target.temporary,
    });
  }
  if (!devdTarget) return Array.from(entries.values());
  const devdBaseUrl = normalizeBaseUrl(devdTarget);
  for (const discovered of buildDiscoveredLogicalDevices(devdDevices, records)) {
    if (!discovered.deviceId) continue;
    const current = entries.get(discovered.deviceId);
    const mergedRecord = buildFleetEntryRecord(
      discovered,
      current?.record ?? discovered.existingRecord,
      devdBaseUrl,
    );
    if (!mergedRecord) continue;
    entries.set(discovered.deviceId, {
      key: discovered.deviceId,
      record: mergedRecord,
      saved:
        current?.saved ??
        Boolean(discovered.existingRecord && !discovered.existingRecord.target.temporary),
    });
  }
  return Array.from(entries.values());
}

type FleetEntryChannels = {
  httpDevice: DevdDevice | null;
  devdDevice: DevdDevice | null;
  identity: DeviceRecord["identity"];
  httpBaseUrl: string | null;
  companionFallbackBaseUrl: string | null;
};

function resolveFleetEntryChannels(
  discovered: DiscoveredLogicalDevice,
  existingRecord: DeviceRecord | null | undefined,
): FleetEntryChannels {
  const httpDevice = discovered.channels.http ?? null;
  const devdDevice = discovered.channels.devd ?? null;
  const identity = httpDevice?.identity ?? devdDevice?.identity ?? existingRecord?.identity ?? null;
  const companion = httpDevice?.binding?.lan_companion ?? null;
  const companionBaseUrl = companion ? normalizeBaseUrl(companion.mdns_host) : null;
  const companionFallbackAddress = httpDevice?.lan_address ?? companion?.ip;
  const companionFallbackBaseUrl =
    companionFallbackAddress && companion
      ? normalizeBaseUrl(`${companionFallbackAddress}:${companion.port}`)
      : null;
  return {
    httpDevice,
    devdDevice,
    identity,
    httpBaseUrl: companionBaseUrl ?? devdLanBaseUrl(httpDevice, identity),
    companionFallbackBaseUrl,
  };
}

function buildHttpRememberedChannel(
  channels: FleetEntryChannels,
  existingRecord: DeviceRecord | null | undefined,
) {
  return {
    baseUrl:
      channels.httpBaseUrl ??
      existingRecord?.target.rememberedChannels?.http?.baseUrl ??
      existingRecord?.target.baseUrl ??
      "",
    seenAt: new Date().toISOString(),
    source: "devd_discovery" as const,
    mdnsHost:
      channels.httpDevice?.binding?.lan_companion?.mdns_host ??
      existingRecord?.target.rememberedChannels?.http?.mdnsHost,
    fallbackBaseUrl:
      channels.companionFallbackBaseUrl ??
      existingRecord?.target.rememberedChannels?.http?.fallbackBaseUrl,
  };
}

function buildDevdRememberedChannel(
  devdDevice: DevdDevice,
  devdBaseUrl: string,
  devdRecordId: string,
) {
  return {
    baseUrl: devdBaseUrl,
    devdDeviceId: devdRecordId,
    seenAt: new Date().toISOString(),
    transport: devdDevice.transport === "mock" ? ("mock" as const) : ("usb" as const),
  };
}

function buildFleetEntryTarget(
  discovered: DiscoveredLogicalDevice,
  existingRecord: DeviceRecord | null | undefined,
  devdBaseUrl: string,
  deviceId: string,
  channels: FleetEntryChannels,
): DeviceRecord["target"] {
  const hasDevdChannel = Boolean(channels.devdDevice);
  const targetTransport = hasDevdChannel ? "devd" : "http";
  const targetBaseUrl = hasDevdChannel
    ? devdBaseUrl
    : (channels.httpBaseUrl ?? existingRecord?.target.baseUrl ?? devdBaseUrl);
  const devdRecordId =
    channels.devdDevice?.id ??
    channels.httpDevice?.id ??
    existingRecord?.target.rememberedChannels?.devd?.devdDeviceId ??
    deviceId;
  return {
    deviceId,
    baseUrl: targetBaseUrl,
    alias: existingRecord?.target.alias ?? channels.identity?.hostname ?? discovered.displayName,
    location: existingRecord?.target.location ?? "devd records",
    addedAt: existingRecord?.target.addedAt ?? new Date().toISOString(),
    transport: targetTransport as "devd" | "http",
    preferredTransport: targetTransport as "devd" | "http",
    rememberedChannels: {
      ...existingRecord?.target.rememberedChannels,
      ...(channels.httpDevice
        ? { http: buildHttpRememberedChannel(channels, existingRecord) }
        : {}),
      ...(channels.devdDevice
        ? { devd: buildDevdRememberedChannel(channels.devdDevice, devdBaseUrl, devdRecordId) }
        : {}),
    },
  } satisfies DeviceRecord["target"];
}

type FleetEntryConnection = {
  connected: boolean;
  connecting: boolean;
  errored: boolean;
  preserveTransportFailure: boolean;
  recoveredTransportFailure: boolean;
  recoveredActionError: boolean;
};

function resolveFleetEntryConnection(
  discovered: DiscoveredLogicalDevice,
  existingRecord: DeviceRecord | null | undefined,
): FleetEntryConnection {
  const httpDevice = discovered.channels.http ?? null;
  const devdDevice = discovered.channels.devd ?? null;
  const connected =
    httpDevice?.connection === "connected" || devdDevice?.connection === "connected";
  const connecting = httpDevice?.connection === "busy" || devdDevice?.connection === "busy";
  const errored = httpDevice?.connection === "error" || devdDevice?.connection === "error";
  const preserveTransportFailure =
    existingRecord?.target.temporary === true && hasTransportFailure(existingRecord);
  const recoveredTransportFailure =
    !preserveTransportFailure && connected && hasTransportFailure(existingRecord);
  const recoveredActionError =
    !preserveTransportFailure &&
    connected &&
    existingRecord?.target.transport === "http" &&
    Boolean(existingRecord.error) &&
    existingRecord.errorSource !== "read" &&
    !hasTransportFailure(existingRecord);
  return {
    connected,
    connecting,
    errored,
    preserveTransportFailure,
    recoveredTransportFailure,
    recoveredActionError,
  };
}

function fleetEntryConnectionState(
  connection: FleetEntryConnection,
  existingRecord: DeviceRecord | null | undefined,
): DeviceRecord["connectionState"] {
  if (connection.preserveTransportFailure && existingRecord) return existingRecord.connectionState;
  if (connection.connected) return "online";
  if (connection.connecting) return "connecting";
  if (connection.errored) return "error";
  return existingRecord?.connectionState ?? "offline";
}

function fleetEntryStreamState(
  connection: FleetEntryConnection,
  existingRecord: DeviceRecord | null | undefined,
  currentStatus: UpsStatus | null,
): DeviceRecord["streamState"] {
  if (connection.preserveTransportFailure && existingRecord) return existingRecord.streamState;
  if (connection.recoveredTransportFailure || connection.recoveredActionError) {
    return currentStatus ? "polling" : "idle";
  }
  return existingRecord?.streamState ?? "idle";
}

function buildFleetEntrySerial(
  devdDevice: DevdDevice | null,
  devdBaseUrl: string,
  existingRecord: DeviceRecord | null | undefined,
): DeviceRecord["serial"] {
  if (existingRecord?.serial) return existingRecord.serial;
  if (!devdDevice) return undefined;
  return {
    connected: devdDevice.connection === "connected",
    source: "devd" as const,
    baseUrl: devdBaseUrl,
    protocol:
      devdDevice.identity?.firmware.protocol ??
      existingRecord?.target.serialProtocol ??
      "mains-aegis.cdc.v1",
    logs: [],
    trace: [],
  };
}

function buildFleetEntryRecord(
  discovered: DiscoveredLogicalDevice,
  existingRecord: DeviceRecord | null | undefined,
  devdBaseUrl: string,
): DeviceRecord | null {
  const deviceId = discovered.deviceId;
  if (!deviceId) return null;
  const channels = resolveFleetEntryChannels(discovered, existingRecord);
  const connection = resolveFleetEntryConnection(discovered, existingRecord);
  const currentStatus = channels.httpDevice?.status ?? channels.devdDevice?.status ?? null;
  return {
    target: buildFleetEntryTarget(discovered, existingRecord, devdBaseUrl, deviceId, channels),
    identity: channels.identity,
    network: channels.identity?.network ?? existingRecord?.network ?? null,
    settings: existingRecord?.settings ?? null,
    status:
      currentStatus ??
      (connection.recoveredTransportFailure ? null : (existingRecord?.status ?? null)),
    connectionState: fleetEntryConnectionState(connection, existingRecord),
    streamState: fleetEntryStreamState(connection, existingRecord, currentStatus),
    error: connection.recoveredTransportFailure ? null : (existingRecord?.error ?? null),
    errorSource: connection.recoveredTransportFailure ? undefined : existingRecord?.errorSource,
    commandError: existingRecord?.commandError,
    lastUpdated: new Date().toISOString(),
    serial: buildFleetEntrySerial(channels.devdDevice, devdBaseUrl, existingRecord),
  };
}

export function devdDeviceEndpoint(device: DevdDevice): string {
  if (device.transport === "lan") return device.lan_address ?? device.display_name;
  return device.port_path ?? device.display_name;
}

export function devdLanBaseUrl(
  device: DevdDevice | null,
  identity: DeviceRecord["identity"],
): string | null {
  const candidate =
    device?.lan_address?.trim() ||
    identity?.network.ipv4?.trim() ||
    identity?.hostname_fqdn?.trim() ||
    identity?.hostname?.trim() ||
    "";
  return candidate ? normalizeBaseUrl(candidate) : null;
}

export function isConnectableDevdDevice(device: DevdDevice): boolean {
  if (device.transport === "mock") return true;
  if (device.transport === "native_serial") return Boolean(device.port_path);
  if (device.transport !== "lan") return false;
  return isMainsAegisLanDevice(device) && (device.lan_conflict_addresses?.length ?? 0) === 0;
}

export function isMainsAegisLanDevice(device: DevdDevice): boolean {
  return device.transport === "lan" && device.identity?.firmware.protocol === "mains-aegis.cdc.v1";
}
