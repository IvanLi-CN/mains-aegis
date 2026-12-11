import { AlertTriangle, ChevronRight } from "lucide-react";
import { Fragment } from "react";

import type { ActiveAlert, ActiveAlertsSnapshot, DeviceRecord, UpsStatus } from "../../api/types";
import { formatCurrent, formatPercent, formatTemp, formatVoltage } from "../../utils/format";
import { getAlertCopy } from "../shared/alert-copy";
import { batteryIssueGuidance } from "../shared/battery-issues";
import { formatPowerWatts, formatRemainingMinutes, outputPowerW10 } from "../shared/format";
import { hardwareCapabilityHeadline, resolveUpsHardwareCapability } from "../shared/hardware";
import { overviewInputSourceLabel } from "../shared/overview";
import { PageLayout } from "../shared/page-layout";
import { deviceSectionHref, navigateAnchor, navigationHref } from "../shared/route";
import { thermalStateTone } from "../shared/thermal";
import type { ActiveAlertsViewState, OverviewTone } from "../shared/types";

export type OverviewAttentionItem = {
  key: string;
  title: string;
  detail: string;
  href: string;
  tone: "warning" | "critical";
};

export function overviewAttentionItems(
  record: DeviceRecord,
  snapshot: ActiveAlertsSnapshot | null,
  alertsUnavailable = false,
): OverviewAttentionItem[] {
  const items: OverviewAttentionItem[] = [];
  const alerts = alertsUnavailable ? undefined : snapshot?.alerts;
  const primary = alerts?.find((alert) => alert.severity === "critical") ?? alerts?.[0];
  if (alertsUnavailable) {
    items.push({
      key: "alerts:unavailable",
      title: "Alerts unavailable",
      detail: "Current alerts could not be checked.",
      href: deviceSectionHref(record, "safety"),
      tone: "warning",
    });
  } else if (primary) {
    const copy = getAlertCopy(primary);
    items.push({
      key: `alert:${primary.alert_id}:${primary.instance_id}`,
      title: copy.title,
      detail: primary.summary ?? copy.summary,
      href: deviceSectionHref(record, "safety"),
      tone: primary.severity,
    });
  }
  const issue = record.status?.battery.issue_detail;
  if (issue) {
    const guidance = batteryIssueGuidance(issue, record.status);
    items.push({
      key: `issue:${issue}`,
      title: guidance.title,
      detail: guidance.cause,
      href: deviceSectionHref(record, "battery"),
      tone: "warning",
    });
  }
  return items;
}

export function overviewBackupWord(status: UpsStatus | null | undefined): string {
  if (!status) return "Unknown";
  if (status.battery.no_battery) return "No pack";
  if (status.battery.discharge_ready === false) return "Not ready";
  if (status.battery.discharge_ready !== true) return "Unknown";
  const soc = status.battery.soc_pct;
  if (typeof soc !== "number") return "Unknown";
  return soc < 25 ? "Low" : "Ready";
}

export function overviewAlertSoundWord(alerts: ActiveAlert[]): string {
  if (alerts.length === 0) return "—";
  if (alerts.some((alert) => alert.sound_state === "audible")) return "Audible";
  if (alerts.every((alert) => alert.sound_state === "muted")) return "Muted";
  return "Silent";
}

export function overviewSessionText(record: DeviceRecord): string {
  const summary = record.chargeControlDetail?.summary;
  const snapshot = record.status?.charge_control;
  if (summary?.manual_active ?? snapshot?.manual_active) {
    const remaining = formatRemainingMinutes(summary?.remaining_minutes);
    return `Manual charge session${(summary?.takeover ?? snapshot?.takeover) ? " (takeover)" : ""}${
      remaining === "--" ? "" : ` - ${remaining} left`
    }`;
  }
  if (snapshot?.stop_inhibit || summary?.stop_inhibit) {
    return "Manual stop latched";
  }
  return (summary?.mode ?? snapshot?.mode) === "auto"
    ? "Automatic charge control"
    : "Charge control unavailable";
}

export type OverviewReadout = {
  label: string;
  value: string;
  tone?: OverviewTone;
};

export type OverviewReadoutGroup = {
  key: string;
  title: string;
  rows: OverviewReadout[];
  tone: OverviewTone;
  href: string;
};

export type PowerPathNode = {
  key: "input" | "charger" | "output" | "battery";
  label: string;
  value: string;
  detail: string;
  state: string;
  tone: OverviewTone;
  href: string;
};

function powerPathInputNode(
  record: DeviceRecord,
  status: UpsStatus | null | undefined,
  offline: boolean,
): PowerPathNode {
  const mainsPresent = status?.input.mains_present;
  return {
    key: "input",
    label: "Mains input",
    value: overviewInputSourceLabel(status),
    detail: `${formatVoltage(status?.input.input_vbus_mv)} · ${formatCurrent(
      status?.input.input_ibus_ma,
    )}`,
    state: offline || mainsPresent === undefined ? "unknown" : mainsPresent ? "present" : "absent",
    tone: offline
      ? "offline"
      : mainsPresent === undefined
        ? "neutral"
        : mainsPresent
          ? "ok"
          : "warning",
    href: deviceSectionHref(record, "power"),
  };
}

function powerPathChargerNode(
  record: DeviceRecord,
  status: UpsStatus | null | undefined,
): PowerPathNode {
  const charger = status?.charger;
  const state = charger?.state;
  const actual = charger?.ibat_ma;
  const charging = (typeof actual === "number" && actual > 0) || state === "charging";
  const warning = state === "warn" || state === "warning";
  const fault = state === "fault" || state === "err";
  const unknown =
    !charger ||
    !status ||
    (state === "unknown" && !charging) ||
    (charger.allow_charge !== true && charger.allow_charge !== false && !charging);
  const chargeState = fault
    ? "fault"
    : unknown
      ? "unknown"
      : charging
        ? "charging"
        : charger?.allow_charge === true
          ? "permitted"
          : "idle";
  return {
    key: "charger",
    label: "Charger",
    value: state ?? "—",
    detail:
      typeof actual === "number"
        ? `${formatCurrent(actual)} pack current`
        : "Pack current unavailable",
    state: chargeState,
    tone: fault ? "critical" : warning ? "warning" : charging ? "ok" : "neutral",
    href: deviceSectionHref(record, "power"),
  };
}

function powerPathOutputNode(
  record: DeviceRecord,
  status: UpsStatus | null | undefined,
): PowerPathNode {
  const outputLive =
    status?.output.active === "both"
      ? "Both live"
      : status?.output.active === "out_a" || status?.output.active === "out_b"
        ? "One live"
        : status?.output.active === "none"
          ? "Off"
          : "Unknown";
  const liveTone = !status
    ? "neutral"
    : [status.output.out_a.state, status.output.out_b.state].some(
          (state) => state === "err" || state === "fault",
        )
      ? "critical"
      : [status.output.out_a.state, status.output.out_b.state].some(
            (state) => state === "warn" || state === "warning",
          )
        ? "warning"
        : outputLive === "Unknown"
          ? "neutral"
          : outputLive === "Off"
            ? "warning"
            : status.mode === "backup"
              ? "info"
              : "ok";
  return {
    key: "output",
    label: "Load outputs",
    value: outputLive,
    detail: formatPowerWatts(outputPowerW10(status)),
    state:
      outputLive === "Unknown" ? "unknown" : outputLive === "Off" ? "not supplying" : "supplying",
    tone: liveTone,
    href: deviceSectionHref(record, "power"),
  };
}

function powerPathBatteryNode(
  record: DeviceRecord,
  status: UpsStatus | null | undefined,
  offline: boolean,
): PowerPathNode {
  const soc = status?.battery.soc_pct;
  return {
    key: "battery",
    label: "Battery",
    value: formatPercent(soc),
    detail: `${formatVoltage(status?.battery.pack_mv)} · ${formatCurrent(
      status?.battery.current_ma,
    )}`,
    state: overviewBackupWord(status).toLowerCase(),
    tone: offline
      ? "offline"
      : !status || (status.battery.discharge_ready !== true && status.battery.no_battery !== true)
        ? "neutral"
        : status.battery.no_battery || status.battery.discharge_ready === false
          ? "critical"
          : typeof soc === "number" && soc < 25
            ? "warning"
            : "ok",
    href: deviceSectionHref(record, "battery"),
  };
}

function overviewPowerPath(record: DeviceRecord): PowerPathNode[] {
  const status = record.status;
  const offline = record.connectionState === "offline";
  const nodes = [
    powerPathInputNode(record, status, offline),
    powerPathChargerNode(record, status),
    powerPathOutputNode(record, status),
    powerPathBatteryNode(record, status, offline),
  ];
  return offline
    ? nodes.map((node) =>
        node.key === "charger" || node.key === "output"
          ? { ...node, state: "unknown", tone: "offline" as const }
          : node,
      )
    : nodes;
}

function batteryReadoutGroup(
  record: DeviceRecord,
  status: UpsStatus | null | undefined,
  soc: number | null | undefined,
  batteryTone: OverviewTone,
): OverviewReadoutGroup {
  return {
    key: "battery",
    title: "Battery",
    tone: batteryTone,
    href: deviceSectionHref(record, "battery"),
    rows: [
      { label: "State of charge", value: formatPercent(soc) },
      { label: "Pack", value: formatVoltage(status?.battery.pack_mv) },
      {
        label: "Current",
        value: formatCurrent(status?.battery.current_ma),
      },
      { label: "Backup", value: overviewBackupWord(status), tone: batteryTone },
    ],
  };
}

function alertsReadoutGroup(
  record: DeviceRecord,
  alerts: ActiveAlertsViewState | undefined,
  alertList: ActiveAlert[],
  criticalAlerts: number,
  warningAlerts: number,
  alertTone: OverviewTone,
): OverviewReadoutGroup {
  return {
    key: "alerts",
    title: "Alerts",
    tone: alertTone,
    href: deviceSectionHref(record, "safety"),
    rows: [
      {
        label: "Active",
        value: alerts?.error ? "Unavailable" : alerts?.snapshot ? String(alertList.length) : "—",
        tone: alertTone,
      },
      {
        label: "Critical",
        value: alerts?.snapshot && !alerts.error ? String(criticalAlerts) : "—",
      },
      { label: "Warning", value: alerts?.snapshot && !alerts.error ? String(warningAlerts) : "—" },
      { label: "Sound", value: alerts?.error ? "—" : overviewAlertSoundWord(alertList) },
    ],
  };
}

function thermalReadoutGroup(
  record: DeviceRecord,
  status: UpsStatus | null | undefined,
  thermalMax: number | null,
  tone: OverviewTone,
): OverviewReadoutGroup {
  return {
    key: "thermal",
    title: "Thermal",
    tone,
    href: deviceSectionHref(record, "safety"),
    rows: [
      {
        label: "TMP A",
        value: `${formatTemp(status?.thermal.tmp_a_c)} · ${status?.thermal.tmp_a_state ?? "—"}`,
      },
      {
        label: "TMP B",
        value: `${formatTemp(status?.thermal.tmp_b_c)} · ${status?.thermal.tmp_b_state ?? "—"}`,
      },
      {
        label: "Peak",
        value: formatTemp(thermalMax),
        tone,
      },
    ],
  };
}

function overviewReadoutGroups(
  record: DeviceRecord,
  alerts?: ActiveAlertsViewState,
): OverviewReadoutGroup[] {
  const status = record.status;
  const soc = status?.battery.soc_pct;
  const alertList = alerts?.snapshot?.alerts ?? [];
  const criticalAlerts = alertList.filter((alert) => alert.severity === "critical").length;
  const warningAlerts = alertList.length - criticalAlerts;
  const thermalMax = maxTemp(status);
  const thermalTones = [
    thermalStateTone(status?.thermal?.tmp_a_state, status?.thermal?.tmp_a_c),
    thermalStateTone(status?.thermal?.tmp_b_state, status?.thermal?.tmp_b_c),
  ];
  const thermalTone = thermalTones.includes("critical")
    ? "critical"
    : thermalTones.includes("warning")
      ? "warning"
      : thermalMax !== null && thermalTones.every((tone) => tone === "ok")
        ? "ok"
        : "neutral";
  const batteryTone: OverviewTone =
    !status || (status.battery.discharge_ready !== true && status.battery.no_battery !== true)
      ? "neutral"
      : status.battery.no_battery || status.battery.discharge_ready === false
        ? "critical"
        : typeof soc === "number" && soc < 25
          ? "warning"
          : "ok";
  const alertTone: OverviewTone = alerts?.error
    ? "warning"
    : criticalAlerts > 0
      ? "critical"
      : warningAlerts > 0
        ? "warning"
        : alerts?.snapshot
          ? "ok"
          : "neutral";
  return [
    batteryReadoutGroup(record, status, soc, batteryTone),
    alertsReadoutGroup(record, alerts, alertList, criticalAlerts, warningAlerts, alertTone),
    thermalReadoutGroup(record, status, thermalMax, thermalTone),
  ];
}

export function OverviewGroupSection({ group }: { group: OverviewReadoutGroup }) {
  return (
    <section className="overview-group" key={group.key}>
      <h2 className="overview-group-title">
        <a href={navigationHref(group.href)} onClick={(event) => navigateAnchor(event, group.href)}>
          {group.title}
        </a>
        <ChevronRight size={14} aria-hidden="true" className="overview-group-chevron" />
      </h2>
      <dl className="overview-rows">
        {group.rows.map((row) => (
          <div
            className={`overview-row${row.tone && row.tone !== "neutral" ? ` tone-${row.tone}` : ""}`}
            key={row.label}
          >
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function DeviceOverviewPage({
  record,
  alerts,
}: {
  record: DeviceRecord;
  alerts?: ActiveAlertsViewState;
}) {
  const attention = overviewAttentionItems(
    record,
    alerts?.snapshot ?? null,
    Boolean(alerts?.error),
  );
  const groups = overviewReadoutGroups(record, alerts);
  const path = overviewPowerPath(record);
  const hardwareCapability = resolveUpsHardwareCapability(record);
  const hostProfile = record.status?.host?.power_profile ?? null;
  const tools = [
    { id: "power", label: "Power" },
    { id: "settings", label: "Settings" },
    { id: "device", label: "Device" },
    { id: "firmware", label: "Firmware" },
    { id: "api", label: "API & console" },
  ] as const;
  return (
    <PageLayout className="device-overview" data-evidence-target="device-overview">
      <section className="power-path" aria-label="Power path">
        {path.map((node, index) => (
          <Fragment key={node.key}>
            {index > 0 ? (
              <span
                className={`power-path-link${node.tone === "warning" || node.tone === "critical" ? " is-broken" : ""}`}
                aria-hidden="true"
              >
                <ChevronRight size={16} />
              </span>
            ) : null}
            <a
              className={`power-path-node tone-${node.tone}`}
              href={navigationHref(node.href)}
              onClick={(event) => navigateAnchor(event, node.href)}
            >
              <span className="power-path-label">{node.label}</span>
              <strong className="power-path-value">{node.value}</strong>
              <span className="power-path-detail">{node.detail}</span>
              <span className="power-path-state">{node.state}</span>
            </a>
          </Fragment>
        ))}
      </section>

      {attention.length > 0 ? (
        <section className="overview-attention" data-evidence-target="device-overview-attention">
          <h2>Needs attention</h2>
          <ul>
            {attention.map((item) => (
              <li key={item.key}>
                <a
                  className={`attention-row tone-${item.tone}`}
                  href={navigationHref(item.href)}
                  onClick={(event) => navigateAnchor(event, item.href)}
                >
                  <span className="attention-row-mark">
                    <AlertTriangle size={18} aria-hidden="true" />
                  </span>
                  <span className="attention-row-copy">
                    <strong>{item.title}</strong>
                    <span>{item.detail}</span>
                  </span>
                  <span className="attention-row-go" aria-hidden="true">
                    Open
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="overview-groups">
        {groups.map((group) => (
          <OverviewGroupSection key={group.key} group={group} />
        ))}
      </div>

      <footer className="overview-footer">
        <nav className="overview-tools" aria-label="Device tools">
          {tools.map((tool) => {
            const href = deviceSectionHref(record, tool.id);
            return (
              <a
                key={tool.id}
                href={navigationHref(href)}
                onClick={(event) => navigateAnchor(event, href)}
              >
                {tool.label}
              </a>
            );
          })}
        </nav>
        <p className="overview-facts">
          {overviewSessionText(record)}
          {hostProfile ? ` · host ${hostProfile}` : ""}
          {` · ${hardwareCapabilityHeadline(hardwareCapability)} · firmware ${
            record.identity?.firmware.package_version ?? "unknown"
          }`}
        </p>
      </footer>
    </PageLayout>
  );
}

export function maxTemp(status: UpsStatus | null | undefined): number | null {
  const values = [status?.thermal.tmp_a_c, status?.thermal.tmp_b_c].filter(
    (value): value is number => typeof value === "number",
  );
  if (values.length === 0) return null;
  return Math.max(...values);
}
