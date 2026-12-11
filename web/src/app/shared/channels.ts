import { normalizeBaseUrl } from "../../api/client";
import type { DeviceRecord } from "../../api/types";
import type { DeviceChannelTransport } from "../../device-registry/context";

export function activeRecordTransport(record: DeviceRecord): DeviceChannelTransport | null {
  if (record.serial?.connected) return record.serial.source === "devd" ? "devd" : "serial";
  if (record.target.transport === "devd" && record.connectionState === "online") return "devd";
  if (
    (record.target.transport ?? "http") === "http" &&
    (record.connectionState === "online" ||
      record.network?.state === "connected" ||
      record.status?.network.state === "connected")
  ) {
    return "http";
  }
  if (record.target.transport === "serial" && record.connectionState === "online") return "serial";
  return null;
}

export function deviceSettingsAvailable(record: DeviceRecord): boolean {
  const activeTransport = activeRecordTransport(record);
  if (activeTransport === "serial") return Boolean(record.settings);
  if (activeTransport === "http") return Boolean(record.settings);
  if (activeTransport === "devd") return Boolean(record.settings);
  return false;
}

export function preferredRecordTransport(record: DeviceRecord): DeviceChannelTransport {
  const preferred = record.target.preferredTransport;
  if (preferred && hasRememberedChannel(record, preferred)) return preferred;
  if (hasRememberedChannel(record, "devd")) return "devd";
  if (hasRememberedChannel(record, "http")) return "http";
  return "serial";
}

export function availableRecordChannels(record: DeviceRecord): DeviceChannelTransport[] {
  return sortTransportsByPreference(
    (["devd", "http", "serial"] as DeviceChannelTransport[]).filter((transport) =>
      hasRememberedChannel(record, transport),
    ),
    preferredRecordTransport(record),
  );
}

export function hasRememberedChannel(
  record: DeviceRecord,
  transport: DeviceChannelTransport,
): boolean {
  if (transport === "http")
    return Boolean(
      record.target.rememberedChannels?.http || (record.target.transport ?? "http") === "http",
    );
  if (transport === "devd")
    return Boolean(
      record.target.rememberedChannels?.devd ||
        record.target.transport === "devd" ||
        record.serial?.source === "devd",
    );
  // A devd USB binding and the serial channel share one physical port; a
  // second "Use USB" action for it is ambiguous.
  const devdChannel = record.target.rememberedChannels?.devd;
  const devdOwnsUsb =
    (devdChannel && (devdChannel.transport ?? "usb") !== "lan") || record.serial?.source === "devd";
  if (devdOwnsUsb) return false;
  return Boolean(
    record.target.rememberedChannels?.serial ||
      record.target.transport === "serial" ||
      (record.serial && record.serial.source !== "devd"),
  );
}

export function rememberedHttpBaseUrl(record: DeviceRecord): string | null {
  return (
    record.target.rememberedChannels?.http?.baseUrl ??
    ((record.target.transport ?? "http") === "http" ? record.target.baseUrl : null)
  );
}

export function rememberedHttpBaseUrls(record: DeviceRecord): string[] {
  const candidates = [
    record.target.rememberedChannels?.http?.baseUrl,
    record.target.rememberedChannels?.http?.fallbackBaseUrl,
    (record.target.transport ?? "http") === "http" ? record.target.baseUrl : null,
  ];
  const result: string[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const baseUrl = normalizeBaseUrl(candidate);
    if (baseUrl && !result.includes(baseUrl)) result.push(baseUrl);
  }
  return result;
}

export function rememberedDevdBaseUrl(record: DeviceRecord): string | null {
  return (
    record.target.rememberedChannels?.devd?.baseUrl ??
    (record.serial?.source === "devd"
      ? (record.serial.baseUrl ?? null)
      : record.target.transport === "devd"
        ? record.target.baseUrl
        : null)
  );
}

export function sortTransportsByPreference<T extends DeviceChannelTransport>(
  transports: T[],
  preferred: DeviceChannelTransport,
): T[] {
  const order: DeviceChannelTransport[] = [preferred, "devd", "http", "serial"];
  return [...transports].sort((left, right) => order.indexOf(left) - order.indexOf(right));
}

export function transportBadgeClass(transport: DeviceChannelTransport): "http" | "serial" | "devd" {
  if (transport === "http") return "http";
  if (transport === "devd") return "devd";
  return "serial";
}

export function channelBadgeLabel(transport: DeviceChannelTransport): string {
  if (transport === "http") return "WiFi";
  if (transport === "devd") return "devd";
  return "USB";
}

export function channelActionLabel(
  transport: DeviceChannelTransport,
  record?: DeviceRecord,
): string {
  if (transport === "http") return "WiFi";
  if (transport === "devd")
    return record?.target.rememberedChannels?.devd?.transport === "lan" ? "devd LAN" : "devd USB";
  return "Web Serial";
}

export function channelDiscoverActionText(transport: DeviceChannelTransport): string {
  return transport === "http" ? "Add WiFi" : "Bind USB";
}

export function channelDiscoverBusyText(transport: DeviceChannelTransport): string {
  return transport === "http" ? "Adding" : "Binding";
}

export function channelUseText(
  transport: DeviceChannelTransport,
  active = false,
  record?: DeviceRecord,
): string {
  return `${active ? "Using" : "Use"} ${channelActionLabel(transport, record)}`;
}

export function channelOpenText(transport: DeviceChannelTransport): string {
  return `Open with ${channelActionLabel(transport)}`;
}
