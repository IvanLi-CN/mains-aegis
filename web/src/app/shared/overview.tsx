import type { ActiveAlertsSnapshot, DeviceRecord, UpsStatus } from "../../api/types";
import { formatVoltage, timeAgo } from "../../utils/format";
import { activeAlertSeverity, deviceSeverity } from "../../utils/severity";
import { getAlertCopy } from "./alert-copy";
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

export function overviewVerdictWord(
  record: DeviceRecord,
  alerts?: ActiveAlertsSnapshot | null,
  alertsUnavailable = false,
): string {
  const status = record.status;
  if (record.connectionState === "offline") return "Offline";
  if (record.connectionState === "error") return "Connection error";
  if (status?.mode === "fault" || status?.mode === "blocked") return "Output blocked";
  if (activeAlertSeverity(alerts) === "critical") return "Critical alert";
  if (!status) return "Waiting for data";
  if (status.battery.no_battery || status.battery.discharge_ready === false) {
    return "No backup";
  }
  if (status.mode === "backup") return "On battery";
  if (status.output.active === "none") return "Output off";
  const severity = deviceSeverity(record, alerts);
  if (severity === "critical" || severity === "warning") return "Needs attention";
  if (status.battery.discharge_ready !== true) return "Backup unverified";
  if (alertsUnavailable) return "Alerts unavailable";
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
  const alertsUnavailable = Boolean(alerts?.error);
  const liveAlerts = alertsUnavailable ? null : alerts?.snapshot;
  const recordSeverity = deviceSeverity(record, liveAlerts);
  const severity = recordSeverity === "ok" && alertsUnavailable ? "warning" : recordSeverity;
  const stream = streamPresentation(record);
  const active = alerts?.snapshot?.alerts;
  const primary = active?.find((alert) => alert.severity === "critical") ?? active?.[0];
  const topAlert = primary ? getAlertCopy(primary).title : null;
  return (
    <div className={`device-verdict severity-${severity}`} data-evidence-target="device-verdict">
      <strong className="device-verdict-word">
        {overviewVerdictWord(record, liveAlerts, alertsUnavailable)}
      </strong>
      <span className={`severity-chip severity-${severity}`}>{severity}</span>
      <span className="device-verdict-facts">
        {stream.label}
        {` · ${overviewInputSourceLabel(status)} ${formatVoltage(status?.input.input_vbus_mv)}`}
        {` · ${overviewLoadWord(record)}`}
        {typeof status?.battery.soc_pct === "number" ? ` · ${status.battery.soc_pct}% battery` : ""}
        {topAlert ? ` · ${alertsUnavailable ? "Last seen: " : ""}${topAlert}` : ""}
        {record.lastUpdated ? ` · updated ${timeAgo(record.lastUpdated)}` : ""}
      </span>
    </div>
  );
}
