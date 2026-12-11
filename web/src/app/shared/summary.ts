import type { ActiveAlertsSnapshot, DeviceRecord } from "../../api/types";
import { activeAlertSeverity, deviceSeverity } from "../../utils/severity";
import {
  activeRecordTransport,
  availableRecordChannels,
  channelBadgeLabel,
  preferredRecordTransport,
  rememberedDevdBaseUrl,
  rememberedHttpBaseUrl,
} from "./channels";

export function powerSourceLabel(record: DeviceRecord): string {
  if (record.connectionState === "offline") return "Offline";
  const status = record.status;
  if (!status) return "--";
  if (status.mode === "backup") return "Battery";
  if (status.input.mains_present === true) return "Mains";
  if (status.input.mains_present === false) return "No mains";
  return "--";
}

export function loadSummary(record: DeviceRecord): string {
  if (record.connectionState === "offline") return "Unknown";
  const status = record.status;
  if (!status) return "--";
  if (status.output.active === "none") return "Not powered";
  if (status.output.active === "both") return "Powered";
  if (status.output.active === "out_a" || status.output.active === "out_b")
    return "Partially powered";
  return "--";
}

export function batterySummary(record: DeviceRecord): string {
  if (record.connectionState === "offline") return "Unknown";
  const battery = record.status?.battery;
  if (!battery) return "--";
  if (battery.no_battery) return "Not detected";
  if (battery.state === "fault" || battery.state === "err") return "Needs check";
  if (battery.soc_pct !== null && battery.soc_pct < 20) return "Low";
  if (battery.discharge_ready === false) return "Not ready";
  return "Ready";
}

export function attentionSummary(record: DeviceRecord, alerts?: ActiveAlertsSnapshot): string {
  const status = record.status;
  const severity = deviceSeverity(record, alerts);
  if (severity === "offline") return "Reconnect device";
  if (activeAlertSeverity(alerts) === "critical") return "Critical alert";
  if (activeAlertSeverity(alerts) === "warning" && severity !== "critical") return "Active warning";
  if (!status) return record.error?.message ?? "--";
  if (status.output.gate_reason && status.output.gate_reason !== "none") return "Protection active";
  if (status.thermal?.tmp_a_state === "hot" || status.thermal?.tmp_b_state === "hot")
    return "High temperature";
  if (status.battery.issue_detail) return "Battery attention";
  if (severity === "critical") return "Immediate attention";
  if (severity === "warning") return "Check soon";
  if (status.mode === "backup") return "On battery";
  return "Normal";
}

export function connectionSummary(record: DeviceRecord): string {
  if (record.connectionState === "online") return "Online";
  if (record.connectionState === "connecting") return "Connecting";
  if (record.connectionState === "offline") return "Offline";
  if (record.connectionState === "error") return "Connection error";
  if (record.network?.state === "connected" || record.status?.network.state === "connected")
    return "Online";
  return "Check connection";
}

export function connectionEndpointLabel(record: DeviceRecord): string {
  const activeTransport = activeRecordTransport(record);
  if (activeTransport === "serial") {
    return `${record.target.serialProtocol ?? record.serial?.protocol ?? "USB CDC"} · ${record.serial?.connected ? "connected" : "disconnected"}`;
  }
  if (activeTransport === "devd") {
    const endpoint = rememberedDevdBaseUrl(record) ?? record.target.baseUrl;
    if (record.target.rememberedChannels?.devd?.transport === "lan") {
      return `${endpoint} · devd LAN ${record.connectionState}`;
    }
    return `${endpoint} · devd USB ${record.serial?.connected ? "connected" : "disconnected"}`;
  }
  if (activeTransport === "http") {
    return rememberedHttpBaseUrl(record) ?? record.target.baseUrl;
  }
  const rememberedChannels = availableRecordChannels(record);
  if (rememberedChannels.length > 0) {
    const devdLan = record.target.rememberedChannels?.devd;
    if (devdLan?.transport === "lan") {
      return `${devdLan.baseUrl} · devd LAN ${record.connectionState}`;
    }
    return `Remembered ${rememberedChannels.map((transport) => channelBadgeLabel(transport)).join(" / ")}`;
  }
  return record.target.baseUrl;
}

export function companionChannelSummary(record: DeviceRecord): string | null {
  const httpChannel = record.target.rememberedChannels?.http;
  const devdChannel = record.target.rememberedChannels?.devd;
  if (!httpChannel && !devdChannel) return null;
  const segments: string[] = [];
  segments.push(`Preferred ${channelBadgeLabel(preferredRecordTransport(record))}`);
  if (httpChannel?.baseUrl) {
    segments.push(`Web direct ${httpChannel.baseUrl}`);
  }
  if (httpChannel?.fallbackBaseUrl) {
    segments.push(`WiFi fallback ${httpChannel.fallbackBaseUrl}`);
  }
  if (httpChannel?.mdnsHost) {
    segments.push(`devd mDNS ${httpChannel.mdnsHost}`);
  }
  return segments.join(" · ");
}
