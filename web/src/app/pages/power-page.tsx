import { ChevronRight } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { resolvePreTpsVinMv } from "../../api/runtimeModeProfiles";
import type { ChargeControlDetail, DeviceRecord, DeviceSettings, UpsStatus } from "../../api/types";
import { type DeviceChannelTransport, useDeviceRegistry } from "../../device-registry/context";
import { deviceControlScope } from "../../device-registry/registry-channels";
import { formatCurrent, formatPercent, formatVoltage } from "../../utils/format";
import type { Severity } from "../../utils/severity";
import { powerReasonLabel } from "../shared/battery-issues";
import { Chain, StateChip } from "../shared/chain";
import { activeRecordTransport } from "../shared/channels";
import { errorFeedback, FeedbackMessage, successFeedback } from "../shared/feedback";
import {
  boolLabel,
  formatPowerWatts,
  formatRemainingMinutes,
  outputPowerW10,
} from "../shared/format";
import { overviewInputSourceLabel } from "../shared/overview";
import { PageLayout } from "../shared/page-layout";
import { powerThresholdSummary, pressureSeverityForState } from "../shared/power-labels";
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
  const chargeControlRefreshKey = deviceControlScope(record);

  useEffect(() => {
    refreshChargeControlDetailRef.current = refreshChargeControlDetail;
  }, [refreshChargeControlDetail]);

  const lastSyncedManualCharge = useRef<string | null>(null);
  // Same guard as the settings drafts: a poll must not reset the control
  // while the charge dialog is open.
  useEffect(() => {
    if (!settings?.manual_charge) return;
    const next = {
      ...settings.manual_charge,
      power_path: settings.manual_charge.power_path ?? "auto",
    };
    const key = JSON.stringify(next);
    if (lastSyncedManualCharge.current === key) return;
    lastSyncedManualCharge.current = key;
    setManualPrefs(next);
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
  const [previewRevision, setPreviewRevision] = useState(0);
  const [preview, setPreview] = useState<{
    key: string;
    detail: ChargeControlDetail;
    transport: DeviceChannelTransport;
  } | null>(null);
  const scope = deviceControlScope(record);
  const selectedTransport = activeRecordTransport(record);
  const previewKey = JSON.stringify([
    scope,
    selectedTransport,
    manualPrefs.target,
    manualPrefs.speed,
    manualPrefs.timer_h,
    manualPrefs.power_path,
  ]);
  const previewDetail = preview?.key === previewKey ? preview.detail : null;
  const latestKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    latestKey.current = previewKey;
    return () => {
      latestKey.current = null;
    };
  }, [previewKey]);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!requestDialogOpen) {
      setPreviewBusy(false);
      setPreview(null);
      setDialogFeedback(null);
      return;
    }
    if (liveDetail?.summary.manual_active) {
      setPreviewBusy(false);
      setPreview(null);
      setDialogFeedback(null);
      return;
    }
    let cancelled = false;
    setPreviewBusy(true);
    setPreview(null);
    setDialogFeedback(null);
    void previewManualCharge(record.target.deviceId, manualPrefs).then((result) => {
      if (cancelled || latestKey.current !== previewKey) return;
      setPreviewBusy(false);
      if (result.ok && result.detail && result.previewTransport === selectedTransport) {
        setPreview({ key: previewKey, detail: result.detail, transport: result.previewTransport });
      } else if (result.ok) {
        setDialogFeedback({
          tone: "error",
          message: "The active device transport changed. Refresh the preview before starting.",
        });
      }
      if (!result.ok) {
        setDialogFeedback(errorFeedback(result.error));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [requestDialogOpen, previewKey, previewRevision, liveDetail?.summary.manual_active]);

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

  async function onRequestDialogStart() {
    const action = previewDetail?.readiness.action;
    const boundPath = previewDetail?.readiness.planned_path.bound;
    if (
      !preview ||
      busy ||
      previewBusy ||
      latestKey.current !== previewKey ||
      selectedTransport !== preview.transport ||
      (boundPath !== "dcin" && boundPath !== "usbc") ||
      liveDetail?.summary.manual_active ||
      (action !== "start" && action !== "confirm_loop")
    )
      return;
    const confirmLoop = action === "confirm_loop";
    const saved = await persistManualChargePrefs(confirmLoop ? "confirm" : "request-start");
    if (!saved) return;
    if (latestKey.current !== previewKey || selectedTransport !== preview.transport) {
      setBusy(null);
      setDialogFeedback({
        tone: "error",
        message: "Device session or preset changed. Review the new preview before starting.",
      });
      return;
    }
    const result = await controlManualCharge(record.target.deviceId, {
      ...manualPrefs,
      action: "start_reviewed",
      expected_bound_path: boundPath,
      confirm_loop: confirmLoop,
      scope,
      transport: preview.transport,
    });
    setBusy(null);
    if (latestKey.current !== previewKey) return;
    if (result.ok) {
      setRequestDialogOpen(false);
      setPreview(null);
      setDialogFeedback(null);
      setFeedback(successFeedback(result.message ?? "Manual charge started"));
      return;
    }
    if (result.error?.code === "manual_charge_preview_changed" || result.error?.retryable) {
      setPreview(null);
      setPreviewRevision((revision) => revision + 1);
    } else if (result.error) {
      setPreview(null);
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
      setPreview(null);
      setFeedback(successFeedback(result.message ?? "Manual charge stopped"));
      return;
    }
    if (result.error) {
      setDialogFeedback(manualChargeControlFeedback(result.error));
    }
  }

  function openRequestDialog() {
    setFeedback(null);
    setDialogFeedback(null);
    setPreview(null);
    setRequestDialogOpen(true);
  }

  return {
    requestDialogOpen,
    setRequestDialogOpen,
    previewBusy,
    previewDetail,
    triggerRef,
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
  const stopReason =
    liveDetail?.summary.last_stop_reason ?? status?.charge_control?.last_stop_reason;
  const stopSummary = stopReason == null ? "--" : powerReasonLabel(stopReason);
  const charger = chargerFlowState(status?.charger);
  const telemetryFresh =
    liveDetail?.telemetry.power_telemetry_fresh === true ||
    status?.charge_control?.power_telemetry_fresh === true;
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
      ...splitReading(formatCurrent(telemetryFresh ? status?.charger.ichg_ma : null)),
      sub: `limit ${formatCurrent(status?.charger.limit_threshold_ma)}`,
      ...charger,
    },
    {
      label: "Pack",
      ...splitReading(formatVoltage(status?.battery.pack_mv)),
      sub: formatPercent(status?.battery.soc_pct),
      state: !status ? "unknown" : status.charger.allow_charge ? "charging" : "idle",
      tone: offline ? "offline" : status ? "ok" : "neutral",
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
      value: formatCurrent(telemetryFresh ? status?.charger.ibat_ma : null),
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

function chargerFlowState(
  charger: UpsStatus["charger"] | undefined,
): Pick<PowerFlowStage, "state" | "tone"> {
  if (!charger) return { state: "unknown", tone: "neutral" };
  if (charger.state === "err" || charger.state === "fault")
    return { state: "fault", tone: "critical" };
  if (charger.state === "warn" || charger.state === "warning")
    return { state: "warning", tone: "warning" };
  if (charger.limit_active) return { state: "limited", tone: "warning" };
  return charger.allow_charge
    ? { state: "tracking", tone: "ok" }
    : { state: "not charging", tone: "neutral" };
}

function buildDischargingModel(
  status: UpsStatus | null | undefined,
  charging: ChargingModel,
): DischargingModel {
  const outputW10 = outputPowerW10(status);
  const batterySource = status?.mode === "backup" || status?.mode === "assist";
  const outputLive = Boolean(status?.output.active && status.output.active !== "none");
  const sourceConfirmed = Boolean(
    status &&
      status.mode !== "fault" &&
      status.mode !== "off" &&
      (batterySource || status.input.mains_present),
  );
  const dischargingStages: PowerFlowStage[] = [
    {
      label:
        status?.mode === "assist"
          ? "Battery assist"
          : batterySource
            ? "Battery"
            : overviewInputSourceLabel(status),
      ...splitReading(
        formatVoltage(batterySource ? status?.battery.pack_mv : resolvePreTpsVinMv(status?.input)),
      ),
      sub: batterySource
        ? formatCurrent(status?.battery.current_ma)
        : `TPS ${powerThresholdSummary(charging.tpsTotalIoutMa, charging.tpsLimitThresholdMa)}`,
      state: batterySource ? (status?.mode ?? "unknown") : charging.pressureState.toLowerCase(),
      tone: batterySource ? "info" : charging.pressureSeverity,
      meterPercent: batterySource ? undefined : charging.pressureScore,
      meterTone: batterySource ? undefined : charging.pressureSeverity,
    },
    {
      label: "Outputs",
      ...splitReading(
        status?.charge_control?.power_telemetry_fresh === true ? formatPowerWatts(outputW10) : "--",
      ),
      sub: `gate ${status?.output.gate_reason ?? "—"}`,
      state: !status ? "unknown" : outputLive ? "live" : "off",
      tone: !status ? "neutral" : outputLive ? "ok" : "offline",
    },
  ];
  const dischargingEdges = [
    {
      value: `recoverable ${status?.output.recoverable ?? "--"}`,
      broken: !sourceConfirmed || !outputLive,
    },
  ];
  const outputBranches = [
    outputBranch("OUT A", status?.output.out_a),
    outputBranch("OUT B", status?.output.out_b),
  ];
  return { dischargingStages, dischargingEdges, outputBranches };
}

function outputBranch(
  label: string,
  output: UpsStatus["output"]["out_a"] | undefined,
): PowerFlowStage {
  const state = output?.state?.toLowerCase();
  const tone: OverviewTone = !output
    ? "neutral"
    : state === "err" || state === "fault"
      ? "critical"
      : state === "warn" || state === "warning"
        ? "warning"
        : state === "unknown"
          ? "neutral"
          : output.enabled
            ? "ok"
            : "offline";
  return {
    label,
    ...splitReading(formatVoltage(output?.vbus_mv)),
    sub: formatCurrent(output?.iout_ma),
    state: !output ? "unknown" : output.enabled ? (output.state ?? "enabled") : "disabled",
    tone,
  };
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
    <PageLayout>
      <PowerChargingSection
        status={record.status}
        manual={manual}
        dialog={dialog}
        charging={charging}
        control={control}
      />
      <PowerDischargingSection status={record.status} discharging={discharging} />
      <ChargeRequestDialog manual={manual} dialog={dialog} />
    </PageLayout>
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
  const charger = chargerFlowState(status?.charger);
  return (
    <section className="power-cluster">
      <div className="power-cluster-head">
        <h3>Charger</h3>
        <StateChip word={charger.state} tone={charger.tone} />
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
            tone:
              charging.stopSummary === "--"
                ? "info"
                : charging.stopSummary === "none"
                  ? "ok"
                  : "warning",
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
            ref={dialog.triggerRef}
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
                word={status?.output.gate_reason ?? "--"}
                tone={
                  !status?.output.gate_reason
                    ? "info"
                    : status.output.gate_reason === "none"
                      ? "ok"
                      : "warning"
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
