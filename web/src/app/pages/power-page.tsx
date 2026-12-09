import { ChevronRight, Thermometer } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { resolvePreTpsVinMv } from "../../api/runtimeModeProfiles";
import type { ChargeControlDetail, DeviceRecord, DeviceSettings, UpsStatus } from "../../api/types";
import { useDeviceRegistry } from "../../device-registry/context";
import { formatCurrent, formatPercent, formatTemp, formatVoltage } from "../../utils/format";
import type { Severity } from "../../utils/severity";
import { powerReasonLabel } from "../shared/battery-issues";
import { errorFeedback, FeedbackMessage, successFeedback } from "../shared/feedback";
import { boolLabel, formatPowerWatts, formatRemainingMinutes } from "../shared/format";
import {
  powerStopSummary,
  powerThresholdSummary,
  pressureSeverityForState,
} from "../shared/power-labels";
import { cellTempTone, overallThermalState, thermalStateTone } from "../shared/thermal";
import type { OverviewTone, UiFeedback } from "../shared/types";
import { ChargeRequestDialog } from "./power-charge-dialog";
import {
  type ChargeRequestDialogState,
  chargeControlEvidenceEntries,
  chargeControlEvidenceText,
  chargeControlEvidenceValue,
  chargeControlLoopLabel,
  chargeControlPathLabel,
  chargeControlReadinessHint,
  chargeControlSeverity,
  chargeModeLabel,
  chargePowerPathLabel,
  defaultManualChargePrefs,
  type ManualChargePrefsState,
  manualChargeControlFeedback,
} from "./power-helpers";

type PowerFlowStage = {
  label: string;
  value: string;
  unit: string;
  sub?: string;
  state: string;
  tone: OverviewTone;
  meterPercent?: number;
  meterTone?: OverviewTone;
};

/* "19.24 V" reads as a value and its unit, so a stage can size them apart. */
function splitReading(formatted: string): { value: string; unit: string } {
  const match = formatted.match(/^(-?[\d.,]+)\s*(.*)$/);
  return match
    ? { value: match[1] ?? formatted, unit: match[2] ?? "" }
    : { value: formatted, unit: "" };
}

function PowerFlowCell({
  stage,
  className = "power-flow-stage",
}: {
  stage: PowerFlowStage;
  className?: string;
}) {
  return (
    <div className={`${className} tone-${stage.tone}`}>
      <span className="power-flow-label">{stage.label}</span>
      <span className="power-flow-reading">
        {stage.value}
        {stage.unit ? <small>{stage.unit}</small> : null}
      </span>
      {stage.sub ? <span className="power-flow-sub">{stage.sub}</span> : null}
      {typeof stage.meterPercent === "number" ? (
        <span
          className="power-pressure-bar"
          role="img"
          aria-label={`${stage.label} ${stage.meterPercent}%`}
        >
          <span
            className={`power-pressure-fill power-pressure-fill-${stage.meterTone ?? stage.tone}`}
            style={{ width: `${stage.meterPercent}%` }}
          />
        </span>
      ) : null}
      <span className="power-flow-state">{stage.state}</span>
    </div>
  );
}

/* The page is this diagram. Stages read left to right; the connector between
 * two of them carries whatever crosses that boundary, so the row is the
 * argument rather than three numbers sitting near each other. */
function PowerFlow({
  variant,
  stages,
  edges,
  branches,
  footer,
}: {
  variant: "serial" | "pair";
  stages: PowerFlowStage[];
  edges: { value: string; broken: boolean }[];
  branches?: PowerFlowStage[];
  footer?: ReactNode;
}) {
  return (
    <>
      <section className={`power-flow is-${variant}`} aria-label="Power path">
        {stages.map((stage, index) => (
          <Fragment key={stage.label}>
            {index > 0 ? (
              <div className={`power-flow-edge${edges[index - 1]?.broken ? " is-broken" : ""}`}>
                <div className="power-flow-edge-body">
                  <ChevronRight size={16} aria-hidden="true" />
                  <span className="power-flow-sub">{edges[index - 1]?.value}</span>
                </div>
              </div>
            ) : null}
            <PowerFlowCell stage={stage} />
          </Fragment>
        ))}
      </section>
      {branches?.length ? (
        <section className="power-flow-branches" aria-label="Output branches">
          {branches.map((branch) => (
            <PowerFlowCell key={branch.label} stage={branch} className="power-flow-branch" />
          ))}
          {footer}
        </section>
      ) : null}
    </>
  );
}

function StateChip({ word, tone }: { word: string; tone: OverviewTone }) {
  return <span className={`severity-badge severity-${tone}`}>{word}</span>;
}

/* A measured quantity is drawn against its threshold, not printed as a pair. */
function Meter({
  label,
  value,
  percent,
  tone,
  thresholdPercent,
  caption,
}: {
  label: string;
  value: string;
  percent: number;
  tone: OverviewTone;
  thresholdPercent?: number;
  caption?: string;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className="power-meter">
      <div className="power-meter-head">
        <span className="power-meter-label">{label}</span>
        <span className="power-meter-value">{value}</span>
      </div>
      <div className="power-meter-track">
        <span className={`power-meter-fill tone-${tone}`} style={{ width: `${clamped}%` }} />
        {typeof thresholdPercent === "number" ? (
          <span
            className="power-meter-tick"
            style={{ insetInlineStart: `${Math.max(0, Math.min(100, thresholdPercent))}%` }}
          />
        ) : null}
      </div>
      {caption ? <span className="power-meter-caption">{caption}</span> : null}
    </div>
  );
}

/* Policy, actual and hard limit share one axis, so the gap is visible. */
function ChargeScale({
  policyMa,
  actualMa,
}: {
  policyMa: number | null | undefined;
  actualMa: number | null | undefined;
}) {
  const policy = policyMa ?? 0;
  const actual = actualMa ?? 0;
  const max = Math.max(policy, actual, 1) * 1.12;
  const pct = (value: number) => Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div className="power-scale">
      <div className="power-scale-track">
        <span className="power-scale-fill" style={{ width: `${pct(actual)}%` }} />
        <span className="power-scale-marker" style={{ insetInlineStart: `${pct(policy)}%` }} />
      </div>
      <div className="power-scale-legend">
        <span>
          policy <b>{formatCurrent(policyMa)}</b>
        </span>
        <span>
          actual <b>{formatCurrent(actualMa)}</b>
        </span>
      </div>
    </div>
  );
}

/* States that gate one another read as a chain. */
function Chain({ steps }: { steps: { label: string; value: string; tone: OverviewTone }[] }) {
  return (
    <div className="power-chain">
      {steps.map((step, index) => (
        <span className="power-chain-step" key={step.label}>
          {index > 0 ? (
            <ChevronRight size={14} className="power-chain-arrow" aria-hidden="true" />
          ) : null}
          {step.label}
          <StateChip word={step.value} tone={step.tone} />
        </span>
      ))}
    </div>
  );
}

/* Readiness is one node of the manual-charge machine: its state plus the
 * transition that is available now. The parts it is built from (state, next
 * action, loop guard, remaining) are decomposed in the tooltip. */
function ReadinessState({
  stateWord,
  tone,
  actionWord,
  guardWord,
  remaining,
}: {
  stateWord: string;
  tone: OverviewTone;
  actionWord: string;
  guardWord: string;
  remaining: string | null;
}) {
  const tipId = useId();
  const transition =
    actionWord === "start"
      ? "start available"
      : actionWord === "stop"
        ? "stop available"
        : actionWord === "confirm loop"
          ? "confirm loop needed"
          : "no action";
  return (
    <button type="button" className="power-state" aria-describedby={tipId}>
      <span className={`severity-badge severity-${tone}`}>{stateWord}</span>
      <span className="power-state-transition">{transition}</span>
      <span className="power-state-tip" role="tooltip" id={tipId}>
        <span>
          <b>state</b>
          {stateWord}
        </span>
        <span>
          <b>next action</b>
          {actionWord}
        </span>
        <span>
          <b>loop guard</b>
          {guardWord}
        </span>
        {remaining ? (
          <span>
            <b>remaining</b>
            {remaining}
          </span>
        ) : null}
      </span>
    </button>
  );
}

/* Evidence is a health row: a dot and the fact it proves. */
function HealthRow({ items }: { items: { label: string; value: string; tone: OverviewTone }[] }) {
  return (
    <section className="power-health" aria-label="Direct evidence">
      {items.map((item) => (
        <span className="power-health-item" key={item.label}>
          <span className={`power-health-dot tone-${item.tone}`} aria-hidden="true" />
          {item.label} <strong>{item.value}</strong>
        </span>
      ))}
    </section>
  );
}

function useManualChargePrefs(record: DeviceRecord): ManualChargePrefsState {
  const { refreshChargeControlDetail } = useDeviceRegistry();
  const settings = record.settings;
  const [manualPrefs, setManualPrefs] = useState<DeviceSettings["manual_charge"]>(
    settings?.manual_charge ?? defaultManualChargePrefs(),
  );
  const [feedback, setFeedback] = useState<UiFeedback | null>(null);
  const refreshChargeControlDetailRef = useRef(refreshChargeControlDetail);
  const chargeControlRefreshKey = [
    record.target.deviceId,
    record.target.transport ?? "",
    record.target.preferredTransport ?? "",
    record.target.baseUrl,
    record.target.rememberedChannels?.devd?.baseUrl ?? "",
    record.target.rememberedChannels?.devd?.devdDeviceId ?? "",
    record.serial?.source ?? "",
    record.serial?.baseUrl ?? "",
    record.serial?.leaseId ?? "",
    record.runtimeId ?? "",
    record.serial?.connected ? "connected" : "disconnected",
  ].join("|");

  useEffect(() => {
    refreshChargeControlDetailRef.current = refreshChargeControlDetail;
  }, [refreshChargeControlDetail]);

  useEffect(() => {
    if (!settings?.manual_charge) return;
    setManualPrefs({
      ...settings.manual_charge,
      power_path: settings.manual_charge.power_path ?? "auto",
    });
  }, [settings]);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | null = null;
    let retriedBootstrap = false;
    const runRefresh = () => {
      void refreshChargeControlDetailRef.current(record.target.deviceId).then((result) => {
        if (cancelled) return;
        if (result.ok || result.detail) {
          setFeedback(null);
          return;
        }
        const bootstrapRetry =
          !retriedBootstrap &&
          (record.target.temporary ||
            record.target.transport === "devd" ||
            record.target.preferredTransport === "devd") &&
          (result.error?.code === "serial_session_required" ||
            result.error?.code === "devd_channel_unavailable");
        if (bootstrapRetry) {
          retriedBootstrap = true;
          retryTimer = window.setTimeout(() => {
            retryTimer = null;
            runRefresh();
          }, 500);
          return;
        }
        setFeedback(errorFeedback(result.error));
      });
    };
    runRefresh();
    return () => {
      cancelled = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [chargeControlRefreshKey, record.target.deviceId]);

  return {
    manualPrefs,
    setManualPrefs,
    feedback,
    setFeedback,
    settings,
    liveDetail: record.chargeControlDetail,
  };
}

function useChargeRequestDialog(
  record: DeviceRecord,
  manual: ManualChargePrefsState,
): ChargeRequestDialogState {
  const {
    setManualChargePrefs,
    previewManualCharge,
    controlManualCharge,
    refreshChargeControlDetail,
  } = useDeviceRegistry();
  const { manualPrefs, liveDetail, setFeedback } = manual;
  const [dialogFeedback, setDialogFeedback] = useState<UiFeedback | null>(null);
  const [busy, setBusy] = useState<"request-save" | "request-start" | "stop" | "confirm" | null>(
    null,
  );
  const [previewBusy, setPreviewBusy] = useState(false);
  const [requestDialogOpen, setRequestDialogOpen] = useState(false);
  const [previewDetail, setPreviewDetail] = useState<ChargeControlDetail | null>(null);

  useEffect(() => {
    if (!requestDialogOpen) {
      setPreviewBusy(false);
      setPreviewDetail(null);
      setDialogFeedback(null);
      return;
    }
    if (liveDetail?.summary.manual_active) {
      setPreviewBusy(false);
      setPreviewDetail(liveDetail);
      setDialogFeedback(null);
      return;
    }
    let cancelled = false;
    setPreviewBusy(true);
    setDialogFeedback(null);
    void previewManualCharge(record.target.deviceId, manualPrefs).then((result) => {
      if (cancelled) return;
      setPreviewBusy(false);
      setPreviewDetail(result.detail ?? null);
      if (!result.ok && !result.detail) {
        setDialogFeedback(errorFeedback(result.error));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    requestDialogOpen,
    record.target.deviceId,
    record.runtimeId,
    record.serial?.leaseId,
    manualPrefs.target,
    manualPrefs.speed,
    manualPrefs.timer_h,
    manualPrefs.power_path,
    liveDetail?.summary.manual_active,
  ]);

  async function persistManualChargePrefs(
    busyState: "request-save" | "request-start" | "confirm",
  ): Promise<boolean> {
    setBusy(busyState);
    setDialogFeedback(null);
    const result = await setManualChargePrefs(record.target.deviceId, manualPrefs);
    if (!result.ok) {
      setBusy(null);
      setDialogFeedback(errorFeedback(result.error));
      return false;
    }
    return true;
  }

  async function onRequestDialogSaveDefaults() {
    const saved = await persistManualChargePrefs("request-save");
    const refreshed = saved ? await refreshChargeControlDetail(record.target.deviceId) : null;
    setBusy(null);
    if (!saved) return;
    if (refreshed && !refreshed.ok && !refreshed.detail) {
      setFeedback(errorFeedback(refreshed.error));
      return;
    }
    setRequestDialogOpen(false);
    setFeedback(successFeedback("Manual charge defaults saved"));
  }

  async function onRequestDialogStart(confirmLoop = false) {
    const saved = await persistManualChargePrefs(confirmLoop ? "confirm" : "request-start");
    if (!saved) return;
    const result = await controlManualCharge(record.target.deviceId, {
      action: "start",
      confirm_loop: confirmLoop || undefined,
    });
    setBusy(null);
    if (result.ok) {
      setRequestDialogOpen(false);
      setPreviewDetail(null);
      setDialogFeedback(null);
      setFeedback(successFeedback(result.message ?? "Manual charge started"));
      return;
    }
    if (result.detail) {
      setPreviewDetail(result.detail);
      if (result.detail.readiness.state === "confirm_required") {
        return;
      }
    }
    if (result.error) {
      setDialogFeedback(manualChargeControlFeedback(result.error));
    }
  }

  async function onRequestDialogStop() {
    setBusy("stop");
    setDialogFeedback(null);
    const result = await controlManualCharge(record.target.deviceId, {
      action: "stop",
    });
    setBusy(null);
    if (result.ok) {
      setRequestDialogOpen(false);
      setPreviewDetail(null);
      setFeedback(successFeedback(result.message ?? "Manual charge stopped"));
      return;
    }
    if (result.detail) setPreviewDetail(result.detail);
    if (result.error) {
      setDialogFeedback(manualChargeControlFeedback(result.error));
    }
  }

  function openRequestDialog() {
    setFeedback(null);
    setDialogFeedback(null);
    setPreviewDetail(null);
    setRequestDialogOpen(true);
  }

  return {
    requestDialogOpen,
    setRequestDialogOpen,
    previewBusy,
    previewDetail,
    dialogFeedback,
    busy,
    openRequestDialog,
    onRequestDialogSaveDefaults,
    onRequestDialogStart,
    onRequestDialogStop,
  };
}

type ChargingModel = {
  pressureScore: number;
  pressureState: string;
  pressureSeverity: Severity;
  tpsTotalIoutMa: number | null;
  tpsLimitThresholdMa: number | null;
  pressureReasonLabel: string;
  limitReasonLabel: string;
  stopSummary: string;
  telemetryFresh: boolean | null;
  chargingStages: PowerFlowStage[];
  chargingEdges: { value: string; broken: boolean }[];
};

function buildChargingModel(
  status: UpsStatus | null | undefined,
  liveDetail: ChargeControlDetail | null | undefined,
  offline: boolean,
): ChargingModel {
  const pressureScore = Math.max(0, Math.min(100, status?.input.pressure_score_pct ?? 0));
  const pressureState = status?.input.pressure_state ?? "--";
  const limitReason = status?.charger.limit_reason ?? "none";
  const pressureSeverity = pressureSeverityForState(status?.input.pressure_state);
  const tpsTotalIoutMa = status?.input.tps_total_iout_ma ?? null;
  const tpsLimitThresholdMa =
    status?.input.tps_limit_threshold_ma ?? status?.charger.limit_threshold_ma ?? null;
  const pressureReasonLabel = powerReasonLabel(status?.input.pressure_reason);
  const limitReasonLabel = powerReasonLabel(limitReason);
  const stopSummary = powerStopSummary(
    status?.input.pressure_reason,
    tpsTotalIoutMa,
    tpsLimitThresholdMa,
  );
  const telemetryFresh =
    liveDetail?.telemetry.power_telemetry_fresh ??
    status?.charge_control?.power_telemetry_fresh ??
    null;
  const chargingStages: PowerFlowStage[] = [
    {
      label: "Mains input",
      ...splitReading(formatVoltage(resolvePreTpsVinMv(status?.input))),
      state: pressureState.toLowerCase(),
      tone: pressureSeverity,
      meterPercent: pressureScore,
      meterTone: pressureSeverity,
    },
    {
      label: "Charger",
      ...splitReading(formatCurrent(status?.charger.ichg_ma)),
      sub: `limit ${formatCurrent(status?.charger.limit_threshold_ma)}`,
      state: status?.charger.limit_active ? "limited" : "tracking",
      tone: status?.charger.limit_active ? "warning" : "ok",
    },
    {
      label: "Pack",
      ...splitReading(formatVoltage(status?.battery.pack_mv)),
      sub: formatPercent(status?.battery.soc_pct),
      state: status?.charger.allow_charge ? "charging" : "idle",
      tone: offline ? "offline" : "ok",
    },
  ];
  const chargingEdges = [
    {
      value: formatCurrent(status?.input.vin_iin_ma),
      broken: pressureSeverity === "warning" || pressureSeverity === "critical",
    },
    {
      /* The boundary carries what enters the next stage (pack current), not
       * the charger's own output reading printed a second time. */
      value: formatCurrent(status?.charger.ibat_ma),
      broken: Boolean(status?.charger.limit_active),
    },
  ];
  return {
    pressureScore,
    pressureState,
    pressureSeverity,
    tpsTotalIoutMa,
    tpsLimitThresholdMa,
    pressureReasonLabel,
    limitReasonLabel,
    stopSummary,
    telemetryFresh,
    chargingStages,
    chargingEdges,
  };
}

type DischargingModel = {
  dischargingStages: PowerFlowStage[];
  dischargingEdges: { value: string; broken: boolean }[];
  outputBranches: PowerFlowStage[];
};

function buildDischargingModel(
  status: UpsStatus | null | undefined,
  charging: ChargingModel,
): DischargingModel {
  const outputWatts =
    ((status?.output.out_a.iout_ma ?? 0) * (status?.output.out_a.vbus_mv ?? 0) +
      (status?.output.out_b.iout_ma ?? 0) * (status?.output.out_b.vbus_mv ?? 0)) /
    1_000_000;
  const dischargingStages: PowerFlowStage[] = [
    {
      label: "DC IN",
      ...splitReading(formatVoltage(resolvePreTpsVinMv(status?.input))),
      sub: `TPS ${powerThresholdSummary(charging.tpsTotalIoutMa, charging.tpsLimitThresholdMa)}`,
      state: charging.pressureState.toLowerCase(),
      tone: charging.pressureSeverity,
      meterPercent: charging.pressureScore,
      meterTone: charging.pressureSeverity,
    },
    {
      label: "Outputs",
      ...splitReading(formatPowerWatts(outputWatts)),
      sub: `gate ${status?.output.gate_reason ?? "none"}`,
      state: status?.output.active === "none" ? "off" : "live",
      tone: status?.output.active === "none" ? "offline" : "ok",
    },
  ];
  const dischargingEdges = [
    { value: `recoverable ${status?.output.recoverable ?? "--"}`, broken: false },
  ];
  const outputBranches: PowerFlowStage[] = [
    {
      label: "OUT A",
      ...splitReading(formatVoltage(status?.output.out_a.vbus_mv)),
      sub: formatCurrent(status?.output.out_a.iout_ma),
      state: status?.output.out_a.enabled ? (status?.output.out_a.state ?? "enabled") : "disabled",
      tone: status?.output.out_a.enabled ? "ok" : "offline",
    },
    {
      label: "OUT B",
      ...splitReading(formatVoltage(status?.output.out_b.vbus_mv)),
      sub: formatCurrent(status?.output.out_b.iout_ma),
      state: status?.output.out_b.enabled ? (status?.output.out_b.state ?? "enabled") : "disabled",
      tone: status?.output.out_b.enabled ? "ok" : "offline",
    },
  ];
  return { dischargingStages, dischargingEdges, outputBranches };
}

type ChargeControlModel = {
  chargeControlTone: "ok" | "info" | "warning";
  directEvidence: string | null;
  directEvidenceItems: Array<{ label: string; value: string; tone: OverviewTone }>;
  chargeCurrentSource: string;
  chargeBoundPath: string;
  readinessWord: string;
  readinessTone: OverviewTone;
  readinessNote: string | null;
  readinessActionWord: string;
  pathDiffers: boolean;
  requestedPathLabel: string;
  presetHeadline: { value: string; role: string };
  presetGroups: Array<{ label: string; items: Array<{ role: string; value: string }> }>;
};

function buildEvidenceModel(liveDetail: ChargeControlDetail | null | undefined): {
  directEvidence: string | null;
  directEvidenceItems: Array<{ label: string; value: string; tone: OverviewTone }>;
} {
  const directEvidence = chargeControlEvidenceText(liveDetail);
  const directEvidenceEntries = chargeControlEvidenceEntries(liveDetail);
  /* A bare number in the evidence array is a raw register code, not a health
   * fact; the same quantity is shown decoded in the preset line. */
  const directEvidenceItems = directEvidenceEntries
    .filter((entry) => !/^-?\d+$/.test(String(entry.value ?? "").trim()))
    .map((entry) => ({
      label: entry.label,
      value: chargeControlEvidenceValue(entry.value),
      tone: "ok" as OverviewTone,
    }));
  return { directEvidence, directEvidenceItems };
}

function buildPresetModel(
  liveDetail: ChargeControlDetail | null | undefined,
  status: UpsStatus | null | undefined,
): Pick<ChargeControlModel, "presetHeadline" | "presetGroups"> {
  /* The collapsed trigger states the limit that is binding now: the input cap
   * while input pressure is limiting, otherwise the output cap. */
  const inputCurrentLimited = status?.input.pressure_state === "limited";
  const presetHeadline = inputCurrentLimited
    ? {
        value: liveDetail?.telemetry.input_limit_summary ?? "--",
        role: "input limit",
      }
    : {
        value: liveDetail?.telemetry.output_limit_summary ?? "--",
        role: "output limit",
      };
  /* Setpoints grouped by the domain they constrain; each entry is a reading
   * with its role underneath, not a label/value row. */
  const presetGroups = [
    {
      label: "Voltage",
      items: [
        { role: "target", value: formatVoltage(liveDetail?.telemetry.target_voltage_mv) },
        { role: "VINDPM", value: formatVoltage(liveDetail?.telemetry.vindpm_mv) },
      ],
    },
    {
      label: "Input",
      items: [
        { role: "limit", value: liveDetail?.telemetry.input_limit_summary ?? "--" },
        { role: "IINDPM", value: formatCurrent(liveDetail?.telemetry.iindpm_ma) },
      ],
    },
    {
      label: "Output",
      items: [{ role: "limit", value: liveDetail?.telemetry.output_limit_summary ?? "--" }],
    },
  ];
  return { presetHeadline, presetGroups };
}

function buildReadinessModel(
  liveDetail: ChargeControlDetail | null | undefined,
  status: UpsStatus | null | undefined,
): Pick<
  ChargeControlModel,
  | "chargeControlTone"
  | "chargeCurrentSource"
  | "chargeBoundPath"
  | "readinessWord"
  | "readinessTone"
  | "readinessNote"
  | "readinessActionWord"
  | "pathDiffers"
  | "requestedPathLabel"
> {
  const chargeControlTone = chargeControlSeverity(liveDetail);
  const chargeCurrentSource = chargePowerPathLabel(
    liveDetail?.telemetry.input_source ?? status?.input.source,
  );
  const chargeBoundPath = chargeControlPathLabel(liveDetail);
  const readinessState = liveDetail?.readiness.state ?? "unknown";
  const readinessWord =
    readinessState === "ready"
      ? "startable now"
      : readinessState === "blocked"
        ? "blocked"
        : readinessState === "running"
          ? "session active"
          : readinessState === "confirm_required"
            ? "needs confirm"
            : readinessState;
  const readinessTone: OverviewTone =
    readinessState === "blocked"
      ? "critical"
      : readinessState === "confirm_required"
        ? "warning"
        : readinessState === "ready" || readinessState === "running" || readinessState === "idle"
          ? "ok"
          : "info";
  /* The band states a blocker or a held session; the generic "ready"
   * reassurance is carried by the chain's own state word. */
  const readinessNote =
    liveDetail?.readiness.block?.message ??
    (readinessState === "blocked" ||
    readinessState === "confirm_required" ||
    readinessState === "running"
      ? chargeControlReadinessHint(liveDetail)
      : null);
  const plannedPath = liveDetail?.readiness.planned_path;
  const requestedPathLabel = chargePowerPathLabel(plannedPath?.requested);
  const pathDiffers = requestedPathLabel !== chargeBoundPath;
  const readinessActionWord =
    liveDetail?.readiness.action === "confirm_loop"
      ? "confirm loop"
      : (liveDetail?.readiness.action ?? "--");
  return {
    chargeControlTone,
    chargeCurrentSource,
    chargeBoundPath,
    readinessWord,
    readinessTone,
    readinessNote,
    readinessActionWord,
    pathDiffers,
    requestedPathLabel,
  };
}

function buildChargeControlModel(
  liveDetail: ChargeControlDetail | null | undefined,
  status: UpsStatus | null | undefined,
): ChargeControlModel {
  return {
    ...buildEvidenceModel(liveDetail),
    ...buildReadinessModel(liveDetail, status),
    ...buildPresetModel(liveDetail, status),
  };
}

export function PowerPage({ record }: { record: DeviceRecord }) {
  const manual = useManualChargePrefs(record);
  const dialog = useChargeRequestDialog(record, manual);
  const charging = buildChargingModel(
    record.status,
    manual.liveDetail,
    record.connectionState === "offline",
  );
  const discharging = buildDischargingModel(record.status, charging);
  const control = buildChargeControlModel(manual.liveDetail, record.status);
  return (
    <section className="page-flow">
      <PowerChargingSection
        status={record.status}
        manual={manual}
        dialog={dialog}
        charging={charging}
        control={control}
      />
      <PowerDischargingSection status={record.status} discharging={discharging} />
      <PowerThermalSection status={record.status} />
      <ChargeRequestDialog manual={manual} dialog={dialog} />
    </section>
  );
}

function PowerThermalSection({ status }: { status: UpsStatus | null }) {
  const thermal = status?.thermal;
  const cells = status?.battery?.cell_temp_c ?? [];
  const sensors = [
    { key: "a", label: "TMP A", temp: thermal?.tmp_a_c, state: thermal?.tmp_a_state ?? "unknown" },
    { key: "b", label: "TMP B", temp: thermal?.tmp_b_c, state: thermal?.tmp_b_state ?? "unknown" },
  ];
  const hottest = sensors.reduce<(typeof sensors)[number] | null>((best, sensor) => {
    if (typeof sensor.temp !== "number") return best;
    if (best === null || typeof best.temp !== "number" || sensor.temp > best.temp) return sensor;
    return best;
  }, null);
  const overall = overallThermalState(sensors.map((sensor) => sensor.state));
  return (
    <section className="power-domain-section" data-evidence-target="power-thermal">
      <header className="power-section-head">
        <h2>Thermal</h2>
        <span className={`battery-state-chip tone-${thermalStateTone(overall)}`}>{overall}</span>
        <span className="power-thermal-caption">
          {hottest
            ? `hottest ${formatTemp(hottest.temp)} · ${hottest.label}`
            : "no thermal telemetry"}
        </span>
      </header>
      <div className="power-thermal-panel">
        <div className="power-thermal-sensors">
          {sensors.map((sensor) => (
            <span className="power-thermal-sensor" key={sensor.key}>
              <small>{sensor.label}</small>
              <b className={`thermal-sensor-value tone-${thermalStateTone(sensor.state)}`}>
                {formatTemp(sensor.temp)}
              </b>
              <span className="power-thermal-state">{sensor.state}</span>
            </span>
          ))}
        </div>
        <div className="power-thermal-cells">
          {cells.length > 0 ? (
            cells.map((temp, index) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: BMS cells are positional
                key={index}
                className={`battery-cell-temp tone-${cellTempTone(temp)}`}
              >
                <Thermometer size={12} aria-hidden="true" />C{index + 1} {formatTemp(temp)}
              </span>
            ))
          ) : (
            <span className="power-thermal-state">No per-cell temperature telemetry.</span>
          )}
        </div>
      </div>
    </section>
  );
}

function PowerChargingSection({
  status,
  manual,
  dialog,
  charging,
  control,
}: {
  status: UpsStatus | null;
  manual: ManualChargePrefsState;
  dialog: ChargeRequestDialogState;
  charging: ChargingModel;
  control: ChargeControlModel;
}) {
  return (
    <section className="power-domain-section" data-evidence-target="power-charging">
      <header className="power-section-head">
        <h2>Charging</h2>
      </header>

      <PowerFlow variant="serial" stages={charging.chargingStages} edges={charging.chargingEdges} />

      <div className="power-cluster-grid">
        <InputCluster status={status} charging={charging} />
        <ChargerCluster status={status} charging={charging} />
        <ChargeControlCluster
          liveDetail={manual.liveDetail}
          control={control}
          manual={manual}
          dialog={dialog}
        />
        <PowerEvidence control={control} />
      </div>
    </section>
  );
}

function InputCluster({ status, charging }: { status: UpsStatus | null; charging: ChargingModel }) {
  return (
    <section className="power-cluster" data-evidence-target="charge-control">
      <div className="power-cluster-head">
        <h3>Input</h3>
        <StateChip word={charging.pressureState.toLowerCase()} tone={charging.pressureSeverity} />
        <span className="power-cluster-caption">
          {status?.input.source ? status.input.source.toUpperCase() : "--"} · mains{" "}
          {boolLabel(status?.input.mains_present, "present", "absent")}
        </span>
      </div>
      <Meter
        label="DC IN pressure"
        value={`${charging.pressureScore}%`}
        percent={charging.pressureScore}
        tone={charging.pressureSeverity}
        caption={`reason ${charging.pressureReasonLabel} · TPS ${powerThresholdSummary(
          charging.tpsTotalIoutMa,
          charging.tpsLimitThresholdMa,
        )}`}
      />
      <p className="power-cluster-caption">
        VIN baseline <b>{formatVoltage(status?.input.vin_baseline_mv)}</b> → now{" "}
        <b>{formatVoltage(resolvePreTpsVinMv(status?.input))}</b> · drop{" "}
        <b>{formatVoltage(status?.input.vin_drop_mv)}</b> at{" "}
        <b>{formatCurrent(status?.input.vin_iin_ma)}</b> in
      </p>
    </section>
  );
}

function ChargerCluster({
  status,
  charging,
}: {
  status: UpsStatus | null;
  charging: ChargingModel;
}) {
  return (
    <section className="power-cluster">
      <div className="power-cluster-head">
        <h3>Charger</h3>
        <StateChip
          word={status?.charger.limit_active ? "limited" : "tracking"}
          tone={status?.charger.limit_active ? "warning" : "ok"}
        />
        <span className="power-cluster-caption">
          {status?.charger.state ?? "--"} · {status?.charger.detail_status ?? "--"}
        </span>
        {charging.telemetryFresh == null ? null : (
          <StateChip
            word={charging.telemetryFresh ? "fresh" : "stale"}
            tone={charging.telemetryFresh ? "ok" : "warning"}
          />
        )}
      </div>
      <ChargeScale
        policyMa={status?.charger.policy_target_ichg_ma}
        actualMa={status?.charger.ichg_ma}
      />
      <Chain
        steps={[
          {
            label: "allow charge",
            value: boolLabel(status?.charger.allow_charge, "yes", "no"),
            tone: status?.charger.allow_charge ? "ok" : "warning",
          },
          {
            label: "limit",
            value: boolLabel(status?.charger.limit_active, "yes", "no"),
            tone: status?.charger.limit_active ? "warning" : "ok",
          },
          {
            label: "stop cause",
            value: charging.stopSummary,
            tone: charging.stopSummary === "none" ? "ok" : "warning",
          },
        ]}
      />
      <p className="power-cluster-caption">
        limit threshold <b>{formatCurrent(status?.charger.limit_threshold_ma)}</b> · limit reason{" "}
        <b>{charging.limitReasonLabel}</b> · IBAT <b>{formatCurrent(status?.charger.ibat_ma)}</b>
      </p>
    </section>
  );
}

function ChargeControlCluster({
  liveDetail,
  control,
  manual,
  dialog,
}: {
  liveDetail: ChargeControlDetail | null | undefined;
  control: ChargeControlModel;
  manual: ManualChargePrefsState;
  dialog: ChargeRequestDialogState;
}) {
  return (
    <section className="power-cluster power-cluster--control">
      <div className="power-cluster-head">
        <div className="power-cluster-title">
          <h3>Control</h3>
          <span className="charge-control-status">
            <StateChip word={chargeModeLabel(liveDetail)} tone={control.chargeControlTone} />
          </span>
          {liveDetail?.summary.takeover ? <StateChip word="takeover" tone="info" /> : null}
          {liveDetail?.summary.stop_inhibit ? <StateChip word="stop held" tone="warning" /> : null}
        </div>
        <span className="power-cluster-action">
          <button
            className="secondary-button small"
            data-importance="critical"
            type="button"
            disabled={dialog.busy !== null}
            onClick={dialog.openRequestDialog}
          >
            {liveDetail?.summary.manual_active ? "Manage manual charge" : "Request manual charge"}
          </button>
          {manual.feedback ? <FeedbackMessage feedback={manual.feedback} /> : null}
        </span>
      </div>
      <div className="power-cluster-body">
        <div className="power-cluster-main">
          <span className="power-cluster-caption">
            current <b>{control.chargeCurrentSource}</b> ·{" "}
            {control.pathDiffers ? (
              <>
                requested <b>{control.requestedPathLabel}</b> → bound{" "}
                <b>{control.chargeBoundPath}</b>
              </>
            ) : (
              <>
                path <b>{control.chargeBoundPath}</b>
              </>
            )}
          </span>
          <ReadinessState
            stateWord={control.readinessWord}
            tone={control.readinessTone}
            actionWord={control.readinessActionWord}
            guardWord={chargeControlLoopLabel(liveDetail)}
            remaining={
              liveDetail?.summary.remaining_minutes != null
                ? formatRemainingMinutes(liveDetail.summary.remaining_minutes)
                : null
            }
          />
          {control.readinessNote ? (
            <p className="power-cluster-caption">{control.readinessNote}</p>
          ) : null}
        </div>
        <div className="power-cluster-aside">
          <details className="power-preset-fold">
            <summary>
              <span className="power-preset-headline">
                <b>{control.presetHeadline.value}</b>
                <span>{control.presetHeadline.role}</span>
              </span>
              <ChevronRight size={16} className="power-preset-chevron" aria-hidden="true" />
            </summary>
            <div className="power-preset">
              {control.presetGroups.map((group) => (
                <div className="power-preset-group" key={group.label}>
                  <span className="power-preset-label">{group.label}</span>
                  {group.items.map((item) => (
                    <span className="power-preset-item" key={item.role}>
                      <b>{item.value}</b>
                      <span>{item.role}</span>
                    </span>
                  ))}
                </div>
              ))}
            </div>
          </details>
        </div>
      </div>
    </section>
  );
}

function PowerEvidence({ control }: { control: ChargeControlModel }) {
  if (control.directEvidenceItems.length) {
    return <HealthRow items={control.directEvidenceItems} />;
  }
  if (!control.directEvidence) return null;
  return <p className="power-cluster-caption power-evidence-fallback">{control.directEvidence}</p>;
}

function PowerDischargingSection({
  status,
  discharging,
}: {
  status: UpsStatus | null;
  discharging: DischargingModel;
}) {
  return (
    <section className="power-domain-section" data-evidence-target="power-discharging">
      <header className="power-section-head">
        <h2>Discharging</h2>
      </header>

      <PowerFlow
        variant="pair"
        stages={discharging.dischargingStages}
        edges={discharging.dischargingEdges}
        branches={discharging.outputBranches}
        footer={
          <div className="power-gate-row">
            <div className="power-gate-label">
              <h3>Gate</h3>
              <StateChip
                word={status?.output.gate_reason ?? "none"}
                tone={
                  status?.output.gate_reason && status.output.gate_reason !== "none"
                    ? "warning"
                    : "ok"
                }
              />
            </div>
            <Chain
              steps={[
                {
                  label: "requested",
                  value: status?.output.requested ?? "--",
                  tone: "info",
                },
                {
                  label: "active",
                  value: status?.output.active ?? "--",
                  tone: status?.output.active === "none" ? "offline" : "ok",
                },
                {
                  label: "recoverable",
                  value: status?.output.recoverable ?? "--",
                  tone: "ok",
                },
              ]}
            />
          </div>
        }
      />
    </section>
  );
}
