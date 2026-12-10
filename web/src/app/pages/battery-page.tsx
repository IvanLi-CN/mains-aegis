import {
  Activity,
  AlertTriangle,
  BatteryCharging,
  ChevronRight,
  PlugZap,
  Thermometer,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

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
import {
  devdBaseUrlForRecord,
  devdDeviceIdForRecord,
  devdLeaseIdForRecord,
  deviceControlScope,
  isDevdWriteAvailable,
  rememberedHttpBaseUrl,
  withRememberedHttpFallback,
} from "../../device-registry/registry-channels";
import { formatCurrent, formatPercent, formatTemp, formatVoltage } from "../../utils/format";
import { type BatteryIssueGuidance, batteryIssueGuidance } from "../shared/battery-issues";
import { activeRecordTransport } from "../shared/channels";
import { ButtonLabel } from "../shared/feedback";
import { PageLayout } from "../shared/page-layout";
import { cellTempTone } from "../shared/thermal";

export function BatteryPage({ record }: { record: DeviceRecord }) {
  const battery = record.status?.battery;
  const guidance = battery?.issue_detail
    ? batteryIssueGuidance(battery.issue_detail, record.status)
    : null;
  const cells = normalizeCellVoltages(battery?.cell_mv);
  const cellModel = buildCellBalanceModel(cells, battery);
  const precharge = useUvPrecharge(record, battery);
  return (
    <PageLayout className="battery-page">
      {guidance ? <BatteryIssueBanner guidance={guidance} code={battery?.issue_detail} /> : null}
      <BatteryHero battery={battery} />
      <div className="battery-panels">
        <CellBalancePanel battery={battery} cells={cells} model={cellModel} />
        <BatteryPathPanel battery={battery} />
      </div>
      <PrechargeSection precharge={precharge} />
    </PageLayout>
  );
}

function BatteryIssueBanner({
  guidance,
  code,
}: {
  guidance: BatteryIssueGuidance;
  code: string | null | undefined;
}) {
  return (
    <section className="battery-issue-banner" aria-label="Battery issue">
      <AlertTriangle size={20} aria-hidden="true" />
      <div className="battery-issue-banner-body">
        <div className="battery-issue-banner-head">
          <strong>{guidance.title}</strong>
          {code ? <code>{code}</code> : null}
        </div>
        <p>{guidance.cause}</p>
        <p>
          <b>Impact</b> {guidance.impact}
        </p>
        <p>
          <b>Next step</b> {guidance.action}
        </p>
      </div>
    </section>
  );
}

function BatteryHero({ battery }: { battery: UpsStatus["battery"] | undefined }) {
  const tone = batteryStateTone(battery?.state);
  const soc =
    typeof battery?.soc_pct === "number" ? Math.min(100, Math.max(0, battery.soc_pct)) : null;
  return (
    <section className="battery-hero" aria-label="Battery state">
      <div className="battery-hero-soc">
        <span className="battery-eyebrow">State of charge</span>
        <div className="battery-hero-number">
          <strong>{formatPercent(battery?.soc_pct)}</strong>
          <span className={`battery-state-chip tone-${tone}`}>{battery?.state ?? "unknown"}</span>
        </div>
        <div
          className="battery-soc-track"
          role="img"
          aria-label={`State of charge ${formatPercent(battery?.soc_pct)}`}
        >
          <span className={`battery-soc-fill tone-${tone}`} style={{ width: `${soc ?? 0}%` }} />
        </div>
        <div className="battery-hero-facts">
          <span>
            <b>{formatVoltage(battery?.pack_mv)}</b>
            <small>Pack voltage</small>
          </span>
          <span>
            <b>{formatCurrent(battery?.current_ma)}</b>
            <small>Pack current</small>
          </span>
          <span>
            <b>
              {formatCapacity(battery?.remaining_capacity_mah, battery?.full_charge_capacity_mah)}
            </b>
            <small>Capacity left / full</small>
          </span>
          <span>
            <b>{formatEnergy(battery?.energy_mwh, battery?.full_capacity_mwh)}</b>
            <small>Energy left / full</small>
          </span>
        </div>
      </div>
      <div className="battery-readiness">
        <span className="battery-eyebrow">Readiness</span>
        <div className="battery-chip-row">
          <BatteryReadiness battery={battery} />
        </div>
        <p className="battery-last-result">
          Last BMS result <b>{battery ? (battery.last_result ?? "none") : "—"}</b>
        </p>
      </div>
    </section>
  );
}

function BatteryReadiness({ battery }: { battery: UpsStatus["battery"] | undefined }) {
  if (!battery) return <span className="battery-chip tone-neutral">No battery telemetry</span>;
  const blocked = battery.no_battery || battery.discharge_ready === false;
  const ready = !blocked && battery.discharge_ready === true;
  return (
    <>
      <span className={`battery-chip tone-${battery.no_battery ? "critical" : "ok"}`}>
        {battery.no_battery ? "No pack detected" : "Pack detected"}
      </span>
      <span className={`battery-chip tone-${blocked ? "warning" : ready ? "ok" : "neutral"}`}>
        {blocked ? "Discharge blocked" : ready ? "Discharge ready" : "Readiness unknown"}
      </span>
      <span className={`battery-chip tone-${battery.recovery_pending ? "warning" : "neutral"}`}>
        {battery.recovery_pending ? "Recovery pending" : "No recovery pending"}
      </span>
    </>
  );
}

function CellBalancePanel({
  battery,
  cells,
  model,
}: {
  battery: UpsStatus["battery"] | undefined;
  cells: Array<number | null>;
  model: CellBalanceModel;
}) {
  const numeric = cells.filter((cell): cell is number => typeof cell === "number");
  const min = numeric.length > 0 ? Math.min(...numeric) : null;
  const max = numeric.length > 0 ? Math.max(...numeric) : null;
  const scaleLow = min !== null ? Math.max(0, min - 50) : 0;
  const scaleHigh = max !== null ? max + 50 : 1;
  const scaleSpan = scaleHigh - scaleLow;
  const baselinePct = min !== null ? Math.max(4, ((min - scaleLow) / scaleSpan) * 100) : 0;
  const balancingActive = battery?.balance_active === true;
  const hasTemperatures = battery?.cell_temp_c?.some(
    (temperature) => typeof temperature === "number",
  );
  const overPctFor = (value: number | null) =>
    value === null || min === null ? 0 : Math.max(0, ((value - min) / scaleSpan) * 100);
  return (
    <section className="battery-panel battery-panel--cells" aria-label="Cell detail">
      <header className="battery-panel-head">
        <h2>
          <Activity size={18} aria-hidden="true" />
          Cell detail
        </h2>
        <span className={`battery-delta tone-${model.severity}`}>
          Δ {formatMillivolts(model.deltaMv)}
        </span>
      </header>
      {numeric.length > 0 || hasTemperatures ? (
        <>
          <div className="battery-cell-chart">
            {model.cells.map((cell, index) => (
              <div
                className="battery-cell-row"
                // biome-ignore lint/suspicious/noArrayIndexKey: BMS cells are positional
                key={index}
              >
                <span className="battery-cell-name">C{index + 1}</span>
                <span
                  className="battery-cell-track-wrap"
                  role="img"
                  aria-label={
                    cell.isBalancing && balancingActive
                      ? `C${index + 1} balancing`
                      : `C${index + 1} not balancing`
                  }
                >
                  <span className="battery-cell-track">
                    {cell.value !== null ? (
                      <span className="battery-cell-base" style={{ width: `${baselinePct}%` }} />
                    ) : null}
                    <span
                      className={`battery-cell-over tone-${cellOverTone(cell.isBalancing)}`}
                      style={{ width: `${overPctFor(cell.value)}%` }}
                    />
                  </span>
                  {cell.value !== null && cell.isBalancing && balancingActive ? (
                    <span
                      className={`battery-cell-spark phase-${index % 4}`}
                      style={{ left: `${baselinePct + overPctFor(cell.value)}%` }}
                      aria-hidden="true"
                    >
                      {[0, 1, 2, 3, 4, 5].map((spark) => (
                        <i key={spark} className={`spark-${spark}`} />
                      ))}
                    </span>
                  ) : null}
                </span>
                <span className="battery-cell-value">{formatVoltage(cell.value)}</span>
                <span
                  className={`battery-cell-temp tone-${cellTempTone(battery?.cell_temp_c?.[index])}`}
                >
                  <Thermometer size={12} aria-hidden="true" />
                  {formatTemp(battery?.cell_temp_c?.[index])}
                </span>
                <span className="battery-cell-offset">{formatCellOffset(cell.offsetMv)}</span>
              </div>
            ))}
          </div>
          <ul className="battery-cell-legend" aria-label="Cell bar legend">
            <li>
              <i className="battery-cell-swatch" aria-hidden="true" />
              Baseline
            </li>
            <li>
              <i className="battery-cell-swatch tone-steady" aria-hidden="true" />
              Steady
            </li>
            <li>
              <i className="battery-cell-swatch tone-balancing" aria-hidden="true" />
              Balancing
            </li>
            <li>
              <i className="battery-cell-swatch tone-idle" aria-hidden="true" />
              Idle
            </li>
          </ul>
          <footer className="battery-cell-facts">
            <span>{model.balanceLabel}</span>
            <span>Start Δ {formatMillivolts(model.startDeltaMv)}</span>
            <span className={battery?.balance_cfg_match === false ? "is-warning" : ""}>
              {battery?.balance_cfg_match === false
                ? "Config mismatch"
                : battery?.balance_cfg_match === true
                  ? "Config matches"
                  : "Config unverified"}
            </span>
            {typeof battery?.balance_cell === "number" ? (
              <span>Bleeding C{battery.balance_cell}</span>
            ) : null}
          </footer>
        </>
      ) : (
        <div className="battery-empty">
          <Activity size={18} aria-hidden="true" />
          <div>
            <strong>No cell telemetry</strong>
            <span>
              This snapshot carries pack totals only. Per-cell voltages and balance state appear
              when the BMS reports them.
            </span>
          </div>
        </div>
      )}
    </section>
  );
}

function BatteryPathPanel({ battery }: { battery: UpsStatus["battery"] | undefined }) {
  return (
    <section className="battery-panel" aria-label="Charge and discharge path">
      <header className="battery-panel-head">
        <h2>
          <PlugZap size={18} aria-hidden="true" />
          Charge &amp; discharge
        </h2>
      </header>
      <div className="battery-path">
        <PathRow
          label="Charge"
          from="Charger"
          gate="CHG MOS"
          gateState={battery?.charge_fet_on}
          to="Pack"
        />
        <PathRow
          label="Discharge"
          from="Pack"
          gate="DSG MOS"
          gateState={battery?.discharge_fet_on}
          to="Outputs"
        />
        <PathRow
          label="Recovery"
          from="Charger"
          gate="PCHG MOS"
          gateState={battery?.precharge_fet_on}
          to="Pack"
        />
      </div>
      <p className="battery-path-note">
        A closed gate carries current; an open gate isolates that direction until the BMS re-enables
        it.
      </p>
    </section>
  );
}

function PathRow({
  label,
  from,
  gate,
  gateState,
  to,
}: {
  label: string;
  from: string;
  gate: string;
  gateState: boolean | null | undefined;
  to: string;
}) {
  const tone = gateState === true ? "ok" : gateState === false ? "open" : "unknown";
  return (
    <div className="battery-path-row">
      <span className="battery-path-label">{label}</span>
      <span className="battery-path-node">{from}</span>
      <ChevronRight size={14} aria-hidden="true" />
      <span className={`battery-gate tone-${tone}`}>
        <small>{gate}</small>
        <b>{fetLabel(gateState)}</b>
      </span>
      <ChevronRight size={14} aria-hidden="true" />
      <span className="battery-path-node">{to}</span>
    </div>
  );
}

function PrechargeSection({ precharge }: { precharge: UvPrechargeState }) {
  const policy = precharge.policy;
  const flags = [
    policy?.uv_suspect ? "UV suspected" : null,
    policy?.uv_precharge_blocked ? "Blocked" : null,
    policy?.uv_precharge_baseline_unverified ? "Baseline unverified" : null,
    policy?.uv_precharge_reset_verified ? "Reset verified" : null,
    policy?.uv_precharge_source ? `Source ${policy.uv_precharge_source}` : null,
  ].filter((flag): flag is string => Boolean(flag));
  return (
    <section className="battery-panel battery-precharge" aria-label="Low-voltage precharge">
      <header className="battery-panel-head">
        <h2>
          <BatteryCharging size={18} aria-hidden="true" />
          Low-voltage precharge
        </h2>
        {policy ? (
          <span className="battery-chip tone-neutral">
            {policy.uv_precharge_state ?? "unknown"}
          </span>
        ) : null}
      </header>
      {policy ? (
        <>
          <div className="battery-precharge-facts">
            <span>
              <small>Target current</small>
              <b>{formatCurrent(policy.uv_precharge_target_ichg_ma)}</b>
            </span>
            <span>
              <small>Result</small>
              <b>{policy.uv_precharge_result ?? "--"}</b>
            </span>
            <span>
              <small>Reason</small>
              <b>{policy.uv_precharge_reason ?? "--"}</b>
            </span>
          </div>
          {flags.length > 0 ? (
            <div className="battery-chip-row">
              {flags.map((flag) => (
                <span className="battery-chip tone-neutral" key={flag}>
                  {flag}
                </span>
              ))}
            </div>
          ) : null}
        </>
      ) : (
        <p className="battery-precharge-idle">
          {precharge.canRead
            ? "Precharge policy unavailable. Request status could not be verified."
            : "Connect to a device with precharge diagnostics to inspect the policy."}
        </p>
      )}
      {precharge.canRequest ? (
        precharge.confirming ? (
          <div className="battery-precharge-actions">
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
          <div className="battery-precharge-actions">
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
      ) : null}
      {precharge.message ? <p className="battery-precharge-note">{precharge.message}</p> : null}
      {precharge.error ? (
        <p className="battery-precharge-note is-error">{precharge.error}</p>
      ) : null}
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
  const transport = activeRecordTransport(record) ?? record.target.transport ?? "http";
  const baseUrl =
    transport === "devd"
      ? devdBaseUrlForRecord(record)
      : transport === "http"
        ? rememberedHttpBaseUrl(record)
        : null;
  const leaseId = transport === "devd" ? devdLeaseIdForRecord(record) : null;
  const deviceId = transport === "devd" ? devdDeviceIdForRecord(record) : null;
  const canReadPrecharge =
    baseUrl !== null && (transport === "http" || (transport === "devd" && deviceId !== null));
  const policyKey = JSON.stringify([
    deviceControlScope(record),
    transport,
    baseUrl,
    deviceId,
    leaseId,
    battery?.issue_detail,
  ]);
  const [loadedPolicy, setLoadedPolicy] = useState<{
    key: string;
    policy: UvPrechargePolicy | null;
  } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latestPolicyKey = useRef<string | null>(null);
  const requestRecordRef = useRef(record);
  requestRecordRef.current = record;
  useLayoutEffect(() => {
    latestPolicyKey.current = policyKey;
    return () => {
      latestPolicyKey.current = null;
    };
  }, [policyKey]);
  const policy = loadedPolicy?.key === policyKey ? loadedPolicy.policy : null;
  const policyLoaded = loadedPolicy?.key === policyKey && loadedPolicy.policy !== null;
  const devdUsbLeaseActive =
    transport === "devd" &&
    record.serial?.source === "devd" &&
    record.serial.connected &&
    Boolean(leaseId) &&
    Number.isFinite(Date.parse(record.serial.leaseExpiresAt ?? "")) &&
    Date.parse(record.serial.leaseExpiresAt ?? "") > Date.now();
  const canRequestPrecharge =
    policyLoaded &&
    canReadPrecharge &&
    record.connectionState === "online" &&
    (transport !== "devd" || (devdUsbLeaseActive && isDevdWriteAvailable(record))) &&
    battery?.issue_detail === "cell_undervoltage";

  const refreshPrechargePolicy = useCallback(async () => {
    if (!canReadPrecharge || baseUrl === null || latestPolicyKey.current !== policyKey) return;
    try {
      const next =
        transport === "devd"
          ? await getDevdUvPrechargePolicy(baseUrl, deviceId as string)
          : (
              await withRememberedHttpFallback(
                requestRecordRef.current,
                getDirectUvPrechargePolicy,
                {
                  allowFallback: false,
                  beforeOperation: () => latestPolicyKey.current === policyKey,
                },
              )
            ).value;
      if (latestPolicyKey.current === policyKey) setLoadedPolicy({ key: policyKey, policy: next });
    } catch {
      if (latestPolicyKey.current === policyKey) setLoadedPolicy({ key: policyKey, policy: null });
    }
  }, [baseUrl, canReadPrecharge, deviceId, policyKey, transport]);

  useEffect(() => {
    void refreshPrechargePolicy();
  }, [refreshPrechargePolicy]);

  useEffect(() => {
    setConfirming(false);
    setMessage(null);
    setError(null);
  }, [policyKey]);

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
    const currentRecord = requestRecordRef.current;
    const currentLeaseExpiry = Date.parse(currentRecord.serial?.leaseExpiresAt ?? "");
    const devdLeaseStillActive =
      transport !== "devd" ||
      (currentRecord.serial?.source === "devd" &&
        currentRecord.serial.connected &&
        currentRecord.serial.leaseId === leaseId &&
        Boolean(leaseId) &&
        Number.isFinite(currentLeaseExpiry) &&
        currentLeaseExpiry > Date.now() &&
        isDevdWriteAvailable(currentRecord));
    if (
      !canRequestPrecharge ||
      baseUrl === null ||
      !policy ||
      latestPolicyKey.current !== policyKey ||
      activeRecordTransport(currentRecord) !== transport ||
      deviceControlScope(currentRecord) !== deviceControlScope(record) ||
      currentRecord.status?.battery.issue_detail !== "cell_undervoltage" ||
      !devdLeaseStillActive
    )
      return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      let response: UvPrechargeActionResponse;
      if (transport === "devd") {
        if (deviceId === null || leaseId === null) return;
        response = await requestDevdBmsLowVoltagePrecharge(baseUrl, deviceId, leaseId);
      } else {
        response = (
          await withRememberedHttpFallback(
            requestRecordRef.current,
            requestDirectBmsLowVoltagePrecharge,
            {
              allowFallback: false,
              beforeOperation: () => latestPolicyKey.current === policyKey,
            },
          )
        ).value;
      }
      if (latestPolicyKey.current !== policyKey) return;
      setLoadedPolicy({ key: policyKey, policy: null });
      setMessage(uvPrechargeResponseText(response));
      setConfirming(false);
      void refreshPrechargePolicy();
    } catch (error) {
      if (latestPolicyKey.current === policyKey)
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
        isBalancing: battery?.balance_active === true && isBalanceCellActive(balanceMask, index),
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
    const bleeding = [0, 1, 2, 3]
      .filter((index) => (mask & (1 << index)) !== 0)
      .map((index) => `C${index + 1}`);
    if (bleeding.length > 1) return `BAL ${bleeding.join(", ")}`;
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
  if (value === true) return "closed";
  if (value === false) return "open";
  return "--";
}

function cellOverTone(isBalancing: boolean): string {
  if (isBalancing) return "balancing";
  return "steady";
}

function formatCapacity(
  remainingMah: number | null | undefined,
  fullMah: number | null | undefined,
): string {
  return formatRemainingPair(remainingMah, fullMah, "mAh");
}

function formatEnergy(
  remainingMwh: number | null | undefined,
  fullMwh: number | null | undefined,
): string {
  return formatRemainingPair(remainingMwh, fullMwh, "mWh");
}

function formatRemainingPair(
  remaining: number | null | undefined,
  full: number | null | undefined,
  unit: string,
) {
  return remaining == null && full == null ? "--" : `${remaining ?? "—"} / ${full ?? "—"} ${unit}`;
}

function batteryStateTone(state: string | undefined): string {
  switch (state) {
    case "ok":
      return "ok";
    case "warning":
      return "warning";
    case "fault":
      return "critical";
    case "missing":
      return "offline";
    default:
      return "neutral";
  }
}
