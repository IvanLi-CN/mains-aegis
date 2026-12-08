import type { DeviceRecord, UpsStatus } from "../../api/types";
import { formatVoltage, timeAgo } from "../../utils/format";
import { deviceSeverity } from "../../utils/severity";
import { alertCopy } from "./alert-copy";
import { streamPresentation } from "./stream";
import { loadSummary } from "./summary";
import type { ActiveAlertsViewState } from "./types";

export function overviewInputSourceLabel(status: UpsStatus | null | undefined): string {
  switch (status?.input.source) {
    case "dcin":
      return "DCIN";
    case "usbc":
      return "USB-C";
    case "auto":
      return "Auto input";
    case "unknown":
      return "Unknown input";
    default:
      return status?.input.source ?? "--";
  }
}

export function overviewLoadWord(record: DeviceRecord): string {
  if (record.connectionState === "offline") return "Unknown";
  if (!record.status) return "Unknown";
  const load = loadSummary(record);
  if (load === "Powered") return "Both outputs live";
  if (load === "Partially powered") return "One output live";
  if (load === "Not powered") return "Output off";
  return "Unknown";
}

export function overviewVerdictWord(record: DeviceRecord): string {
  const status = record.status;
  if (record.connectionState === "offline") return "Offline";
  if (!status) return "Waiting for data";
  if (status.mode === "fault") return "Output blocked";
  if (status.battery.no_battery || status.battery.discharge_ready === false) {
    return "No backup";
  }
  if (status.mode === "backup") return "On battery";
  if (status.output.active === "none") return "Output off";
  return "Load protected";
}

export function DeviceVerdictLine({
  record,
  alerts,
}: {
  record: DeviceRecord;
  alerts?: ActiveAlertsViewState;
}) {
  const status = record.status;
  const severity = deviceSeverity(record);
  const stream = streamPresentation(record);
  const primary = [...(alerts?.snapshot?.alerts ?? [])].sort(
    (left, right) =>
      (left.severity === "critical" ? 0 : 1) - (right.severity === "critical" ? 0 : 1),
  )[0];
  const topAlert = primary ? (alertCopy[primary.alert_id]?.title ?? primary.alert_id) : null;
  return (
    <div className={`device-verdict severity-${severity}`} data-evidence-target="device-verdict">
      <strong className="device-verdict-word">{overviewVerdictWord(record)}</strong>
      <span className={`severity-chip severity-${severity}`}>{severity}</span>
      <span className="device-verdict-facts">
        {stream.label}
        {` · ${overviewInputSourceLabel(status)} ${formatVoltage(status?.input.input_vbus_mv)}`}
        {` · ${overviewLoadWord(record)}`}
        {typeof status?.battery.soc_pct === "number" ? ` · ${status.battery.soc_pct}% battery` : ""}
        {topAlert ? ` · ${topAlert}` : ""}
        {record.lastUpdated ? ` · updated ${timeAgo(record.lastUpdated)}` : ""}
      </span>
    </div>
  );
}
