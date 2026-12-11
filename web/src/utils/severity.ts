import type { ActiveAlertsSnapshot, DeviceRecord, UpsStatus } from "../api/types";

export type Severity = "critical" | "warning" | "info" | "ok" | "offline";

export function activeAlertSeverity(
  snapshot: ActiveAlertsSnapshot | null | undefined,
): "warning" | "critical" | null {
  if (!snapshot?.alerts.length) return null;
  return snapshot.alerts.some((alert) => alert.severity === "critical") ? "critical" : "warning";
}

export function deviceSeverity(
  record: DeviceRecord,
  snapshot?: ActiveAlertsSnapshot | null,
): Severity {
  if (record.connectionState === "offline") return "offline";
  const alerts = activeAlertSeverity(snapshot);
  if (
    alerts === "critical" ||
    record.connectionState === "error" ||
    record.status?.mode === "fault" ||
    record.status?.mode === "blocked"
  )
    return "critical";
  if (!record.status) return alerts ?? "info";
  if (record.status.battery.no_battery || record.status.battery.discharge_ready === false)
    return "critical";
  if (record.status.battery.issue_detail) return "critical";
  if (
    [record.status.thermal?.tmp_a_state, record.status.thermal?.tmp_b_state].some(
      (state) => state === "hot" || state === "fault" || state === "err",
    ) ||
    (record.status.thermal?.tmp_a_c ?? -Infinity) >= 60 ||
    (record.status.thermal?.tmp_b_c ?? -Infinity) >= 60
  )
    return "critical";
  if (
    [record.status.thermal?.tmp_a_state, record.status.thermal?.tmp_b_state].some(
      (state) => state === "warn" || state === "warm",
    ) ||
    (record.status.thermal?.tmp_a_c ?? -Infinity) >= 55 ||
    (record.status.thermal?.tmp_b_c ?? -Infinity) >= 55
  )
    return "warning";
  if (alerts === "warning") return "warning";
  if (record.status.battery.state !== "ok" || (record.status.battery.soc_pct ?? 100) < 25)
    return "warning";
  if (record.status.output.gate_reason && record.status.output.gate_reason !== "none")
    return "warning";
  if (record.status.mode === "backup" || record.status.mode === "assist") return "info";
  return "ok";
}

export function severityRank(severity: Severity): number {
  return { critical: 0, warning: 1, info: 2, ok: 3, offline: 4 }[severity];
}

export function modeLabel(mode: UpsStatus["mode"] | undefined): string {
  if (!mode) return "UNKNOWN";
  return mode.toUpperCase();
}
