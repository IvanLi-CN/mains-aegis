import { Activity, AlertTriangle, BatteryCharging, Cpu } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import {
  getDevdUvPrechargePolicy,
  getDirectUvPrechargePolicy,
  requestDevdBmsLowVoltagePrecharge,
  requestDirectBmsLowVoltagePrecharge,
} from "../../api/client";
import type {
  DeviceRecord,
  UpsStatus,
  UvPrechargeActionResponse,
  UvPrechargePolicy,
} from "../../api/types";
import { formatCurrent, formatPercent, formatVoltage } from "../../utils/format";
import { batteryIssueGuidance } from "../shared/battery-issues";
import { ButtonLabel } from "../shared/feedback";
import { boolLabel } from "../shared/format";
import { InfoPanel, MetricLine } from "../shared/info-panel";

export function BatteryPage({ record }: { record: DeviceRecord }) {
  const battery = record.status?.battery;
  const batteryGuidance = battery?.issue_detail
    ? batteryIssueGuidance(battery.issue_detail, record.status)
    : null;
  const cells = normalizeCellVoltages(battery?.cell_mv);
  const cellModel = buildCellBalanceModel(cells, battery);
  return (
    <section className="page-flow">
      <div className="detail-grid">
        <InfoPanel title="Pack status" icon={BatteryCharging}>
          <MetricLine label="State" value={battery?.state ?? "--"} />
          <MetricLine label="SOC" value={formatPercent(battery?.soc_pct)} />
          <MetricLine label="Pack voltage" value={formatVoltage(battery?.pack_mv)} />
          <MetricLine label="Current" value={formatCurrent(battery?.current_ma)} />
        </InfoPanel>
        <InfoPanel title="Cell voltages" icon={Activity}>
          <div className="battery-balance-summary">
            <span className={`balance-delta balance-delta-${cellModel.severity}`}>
              Delta {formatMillivolts(cellModel.deltaMv)}
            </span>
            <span>{cellModel.balanceLabel}</span>
            <span>Start {formatMillivolts(cellModel.startDeltaMv)}</span>
          </div>
          <section className="battery-cell-grid" aria-label="BMS cell voltages">
            {cellModel.cells.map((cell, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: BMS cells are positional
              <div className={`battery-cell-tile battery-cell-${cell.severity}`} key={index}>
                <span>
                  C{index + 1}
                  {cell.isBalancing ? <em>BAL</em> : null}
                </span>
                <strong>{formatVoltage(cell.value)}</strong>
                <small>{formatCellOffset(cell.offsetMv)}</small>
              </div>
            ))}
          </section>
        </InfoPanel>
        <InfoPanel title="BMS readiness" icon={Cpu}>
          <MetricLine label="No battery" value={boolLabel(battery?.no_battery, "yes", "no")} />
          <MetricLine
            label="Discharge ready"
            value={boolLabel(battery?.discharge_ready, "yes", "no")}
          />
          <MetricLine
            label="Recovery pending"
            value={boolLabel(battery?.recovery_pending, "yes", "no")}
          />
          <MetricLine label="Last result" value={battery?.last_result ?? "--"} />
        </InfoPanel>
        <InfoPanel title="BMS MOS" icon={Cpu}>
          <MetricLine label="CHG MOS" value={fetLabel(battery?.charge_fet_on)} />
          <MetricLine label="DSG MOS" value={fetLabel(battery?.discharge_fet_on)} />
          <MetricLine label="PCHG MOS" value={fetLabel(battery?.precharge_fet_on)} />
        </InfoPanel>
        <InfoPanel title="Issue detail" icon={AlertTriangle}>
          {batteryGuidance ? (
            <div className="battery-issue-detail">
              <strong>{batteryGuidance.title}</strong>
              <p>{batteryGuidance.cause}</p>
              <p>
                <b>Impact:</b> {batteryGuidance.impact}
              </p>
              <p>
                <b>Next step:</b> {batteryGuidance.action}
              </p>
              <small>Diagnostic code: {battery?.issue_detail}</small>
            </div>
          ) : (
            <p className="panel-note">
              No active battery issue reported by the v1 status snapshot.
            </p>
          )}
        </InfoPanel>
        <LowVoltagePrechargePanel record={record} battery={battery} />
      </div>
    </section>
  );
}

type UvPrechargeState = {
  policy: UvPrechargePolicy | null;
  confirming: boolean;
  setConfirming: (value: boolean) => void;
  busy: boolean;
  message: string | null;
  error: string | null;
  canRead: boolean;
  canRequest: boolean;
  start: () => Promise<void>;
};

function useUvPrecharge(
  record: DeviceRecord,
  battery: UpsStatus["battery"] | undefined,
): UvPrechargeState {
  const transport =
    record.target.transport ??
    (record.serial?.source === "devd"
      ? "devd"
      : record.serial?.source === "web_serial"
        ? "serial"
        : "http");
  const baseUrl = record.target.baseUrl || record.serial?.baseUrl || "";
  const deviceId = record.target.deviceId;
  const canReadPrecharge = baseUrl.length > 0 && (transport === "devd" || transport === "http");
  const canRequestPrecharge = canReadPrecharge && battery?.issue_detail === "cell_undervoltage";
  const [policy, setPolicy] = useState<UvPrechargePolicy | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshPrechargePolicy = useCallback(async () => {
    if (!canReadPrecharge) return;
    try {
      const next =
        transport === "devd"
          ? await getDevdUvPrechargePolicy(baseUrl, deviceId)
          : await getDirectUvPrechargePolicy(baseUrl);
      if (next) setPolicy(next);
    } catch {
      // The status stream remains authoritative; a diag read failure is non-fatal.
    }
  }, [baseUrl, canReadPrecharge, deviceId, transport]);

  useEffect(() => {
    void refreshPrechargePolicy();
  }, [refreshPrechargePolicy]);

  const prechargeActive =
    policy?.uv_precharge_state === "verifying" ||
    policy?.uv_precharge_state === "observing" ||
    policy?.uv_precharge_state === "resetting";

  useEffect(() => {
    if (!prechargeActive) return;
    const timer = window.setInterval(() => {
      void refreshPrechargePolicy();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [prechargeActive, refreshPrechargePolicy]);

  const start = async () => {
    if (!canRequestPrecharge) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response =
        transport === "devd"
          ? await requestDevdBmsLowVoltagePrecharge(baseUrl, deviceId)
          : await requestDirectBmsLowVoltagePrecharge(baseUrl);
      setPolicy(uvPrechargePolicyFromResponse(response));
      setMessage(uvPrechargeResponseText(response));
      setConfirming(false);
      void refreshPrechargePolicy();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Precharge request failed.");
    } finally {
      setBusy(false);
    }
  };

  return {
    policy,
    confirming,
    setConfirming,
    busy,
    message,
    error,
    canRead: canReadPrecharge,
    canRequest: canRequestPrecharge,
    start,
  };
}

function LowVoltagePrechargePanel({
  record,
  battery,
}: {
  record: DeviceRecord;
  battery: UpsStatus["battery"] | undefined;
}) {
  const precharge = useUvPrecharge(record, battery);
  return (
    <InfoPanel title="Low-voltage precharge" icon={BatteryCharging}>
      <MetricLine label="State" value={precharge.policy?.uv_precharge_state ?? "--"} />
      <MetricLine label="Result" value={precharge.policy?.uv_precharge_result ?? "--"} />
      <MetricLine label="Reason" value={precharge.policy?.uv_precharge_reason ?? "--"} />
      <MetricLine
        label="Target"
        value={formatCurrent(precharge.policy?.uv_precharge_target_ichg_ma)}
      />
      {precharge.canRequest ? (
        precharge.confirming ? (
          <div className="tps-enable-interlock-actions">
            <p className="field-help">
              This resets the BQ40 and bypasses the low-voltage charge block for up to 60 minutes.
              If protection retrips or recovery times out, automatic charging stays latched off
              until another explicit action or a reboot.
            </p>
            <button
              className="primary-button small"
              type="button"
              disabled={precharge.busy}
              onClick={() => void precharge.start()}
            >
              <ButtonLabel
                icon={BatteryCharging}
                busy={precharge.busy}
                busyText="Starting"
                text="Confirm precharge"
              />
            </button>
            <button
              className="secondary-button"
              type="button"
              disabled={precharge.busy}
              onClick={() => precharge.setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        ) : (
          <div className="tps-enable-interlock-actions">
            <button
              className="secondary-button danger-action"
              type="button"
              disabled={precharge.busy}
              onClick={() => precharge.setConfirming(true)}
            >
              <ButtonLabel
                icon={BatteryCharging}
                busy={false}
                busyText="Starting"
                text="Start low-voltage precharge"
              />
            </button>
          </div>
        )
      ) : (
        <p className="panel-note">
          {precharge.canRead
            ? "Available when the BMS reports cell undervoltage."
            : "Use the CLI or devd connection to start low-voltage precharge."}
        </p>
      )}
      {precharge.message ? <p className="panel-note">{precharge.message}</p> : null}
      {precharge.error ? <p className="field-help">{precharge.error}</p> : null}
    </InfoPanel>
  );
}

function uvPrechargePolicyFromResponse(response: UvPrechargeActionResponse): UvPrechargePolicy {
  return {
    uv_precharge_state: response.state ?? response.uv_precharge_state ?? null,
    uv_precharge_result: response.result ?? response.uv_precharge_result ?? null,
    uv_precharge_reason: response.reason ?? response.uv_precharge_reason ?? null,
    uv_precharge_source: response.source ?? response.uv_precharge_source ?? null,
    uv_suspect: response.uv_suspect ?? null,
    uv_precharge_blocked: response.blocked ?? response.uv_precharge_blocked ?? null,
    uv_precharge_baseline_unverified:
      response.baseline_unverified ?? response.uv_precharge_baseline_unverified ?? null,
    uv_precharge_reset_verified:
      response.reset_verified ?? response.uv_precharge_reset_verified ?? null,
    uv_precharge_target_ichg_ma:
      response.target_ichg_ma ?? response.uv_precharge_target_ichg_ma ?? null,
  };
}

function uvPrechargeResponseText(response: UvPrechargeActionResponse): string {
  if (response.accepted === false) {
    return response.reason
      ? `Precharge not started: ${response.reason}.`
      : "Precharge not started.";
  }
  const state = response.state ?? response.uv_precharge_state ?? "unknown";
  const result = response.result ?? response.uv_precharge_result;
  const reason = response.reason ?? response.uv_precharge_reason;
  return `Precharge ${state}${result ? `: ${result}` : ""}${reason ? ` (${reason})` : ""}.`;
}

function normalizeCellVoltages(
  cells: Array<number | null> | null | undefined,
): Array<number | null> {
  return [0, 1, 2, 3].map((index) => cells?.[index] ?? null);
}

type CellBalanceModel = {
  cells: Array<{
    value: number | null;
    offsetMv: number | null;
    severity: CellDeltaSeverity;
    isBalancing: boolean;
  }>;
  deltaMv: number | null;
  startDeltaMv: number | null;
  severity: CellDeltaSeverity;
  balanceLabel: string;
};

type CellDeltaSeverity = "unknown" | "ok" | "watch" | "warning" | "critical";

function buildCellBalanceModel(
  cells: Array<number | null>,
  battery: UpsStatus["battery"] | undefined,
): CellBalanceModel {
  const numericCells = cells.filter((cell): cell is number => typeof cell === "number");
  const minCell = numericCells.length > 0 ? Math.min(...numericCells) : null;
  const computedDelta =
    numericCells.length > 1 ? Math.max(...numericCells) - Math.min(...numericCells) : null;
  const deltaMv = battery?.cell_delta_mv ?? computedDelta;
  const startDeltaMv =
    battery?.balance_min_start_delta_mv ?? (battery?.balance_cfg_match === true ? 3 : null);
  const balanceMask = battery?.balance_mask ?? null;
  return {
    cells: cells.map((value, index) => {
      const offsetMv = value !== null && minCell !== null ? value - minCell : null;
      return {
        value,
        offsetMv,
        severity: cellDeltaSeverity(offsetMv, startDeltaMv),
        isBalancing: isBalanceCellActive(balanceMask, index),
      };
    }),
    deltaMv,
    startDeltaMv,
    severity: cellDeltaSeverity(deltaMv, startDeltaMv),
    balanceLabel: balanceStateLabel(battery),
  };
}

function cellDeltaSeverity(deltaMv: number | null, startDeltaMv: number | null): CellDeltaSeverity {
  if (deltaMv === null) return "unknown";
  const threshold = startDeltaMv ?? 3;
  if (deltaMv <= threshold) return "ok";
  if (deltaMv <= 25) return "watch";
  if (deltaMv <= 200) return "warning";
  return "critical";
}

function balanceStateLabel(battery: UpsStatus["battery"] | undefined): string {
  if (!battery) return "BAL --";
  if (battery.balance_enabled === false) return "BAL OFF";
  if (battery.balance_enabled === true && battery.balance_active === false) return "BAL IDLE";
  if (battery.balance_active === true) {
    if (typeof battery.balance_cell === "number") return `BAL C${battery.balance_cell}`;
    const mask = battery.balance_mask ?? 0;
    if (mask !== 0 && (mask & (mask - 1)) !== 0) return "BAL MULTI";
    return "BAL ACTIVE";
  }
  return "BAL --";
}

function isBalanceCellActive(mask: number | null, index: number): boolean {
  return mask !== null && (mask & (1 << index)) !== 0;
}

function formatMillivolts(value: number | null | undefined): string {
  return typeof value === "number" ? `${value} mV` : "--";
}

function formatCellOffset(value: number | null): string {
  if (value === null) return "--";
  return value === 0 ? "baseline" : `+${value} mV`;
}

function fetLabel(value: boolean | null | undefined): string {
  if (value === true) return "on";
  if (value === false) return "off";
  return "--";
}
