import type { DeviceRecord } from "../../api/types";
import { timeAgo } from "../../utils/format";

export type StreamPresentation = {
  label: string;
  detail: string;
  tone: "ok" | "info" | "warning" | "critical" | "offline";
};

function offlinePresentation(record: DeviceRecord): StreamPresentation {
  return {
    label: "Offline",
    detail: record.error?.message ?? "No recent device data",
    tone: "offline",
  };
}

function connectingPresentation(record: DeviceRecord): StreamPresentation {
  return {
    label: "Connecting",
    detail: record.status ? "Refreshing device data" : "Waiting for the first device response",
    tone: "info",
  };
}

function connectionErrorPresentation(record: DeviceRecord, freshness: string): StreamPresentation {
  return {
    label: "Connection error",
    detail: record.error?.message ?? `Device data unavailable${freshness}`,
    tone: "critical",
  };
}

function dataErrorPresentation(record: DeviceRecord, freshness: string): StreamPresentation {
  return {
    label: "Data error",
    detail: record.error?.message ?? `Device data unavailable${freshness}`,
    tone: "warning",
  };
}

function degradedPresentation(record: DeviceRecord, freshness: string): StreamPresentation {
  return {
    label: "Data degraded",
    detail:
      record.error?.message ??
      (record.status
        ? `Transport reconnecting, polling fallback${freshness}`
        : `Stream error${freshness}`),
    tone: "warning",
  };
}

function pollingPresentation(record: DeviceRecord, freshness: string): StreamPresentation {
  return {
    label: record.status ? "Live data" : "Waiting",
    detail: record.status ? `Polling fallback${freshness}` : `Polling for device data${freshness}`,
    tone: record.status ? "info" : "warning",
  };
}

function livePresentation(record: DeviceRecord, freshness: string): StreamPresentation {
  return {
    label: record.status ? "Live" : "Waiting",
    detail: record.status
      ? `${record.streamState}${freshness}`
      : `Waiting for the first device response${freshness}`,
    tone: record.status ? "ok" : "warning",
  };
}

export function streamPresentation(record: DeviceRecord): StreamPresentation {
  const freshness = record.lastUpdated ? `, updated ${timeAgo(record.lastUpdated)}` : "";

  if (record.connectionState === "offline") return offlinePresentation(record);
  if (record.connectionState === "connecting") return connectingPresentation(record);
  if (record.connectionState === "error") return connectionErrorPresentation(record, freshness);
  if (record.errorSource === "read") return dataErrorPresentation(record, freshness);
  if (record.streamState === "error" || (record.error && record.errorSource === "transport"))
    return degradedPresentation(record, freshness);
  if (record.error) {
    return {
      label: "Action failed",
      detail: record.error.message,
      tone: "warning",
    };
  }
  if (record.streamState === "polling") return pollingPresentation(record, freshness);
  if (record.streamState === "streaming" || record.streamState === "idle")
    return livePresentation(record, freshness);
  return {
    label: "Unknown",
    detail: `${record.streamState}${freshness}`,
    tone: "info",
  };
}
