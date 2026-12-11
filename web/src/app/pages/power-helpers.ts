import type { Dispatch, RefObject, SetStateAction } from "react";
import type { ChargeControlDetail, DeviceRecord, DeviceSettings } from "../../api/types";
import { formatCurrent } from "../../utils/format";
import { powerReasonLabel } from "../shared/battery-issues";
import { errorFeedback } from "../shared/feedback";
import { formatPowerWatts, sentenceWithTerminator } from "../shared/format";
import type { UiFeedback } from "../shared/types";

export type ManualChargePrefsState = {
  manualPrefs: DeviceSettings["manual_charge"];
  setManualPrefs: Dispatch<SetStateAction<DeviceSettings["manual_charge"]>>;
  feedback: UiFeedback | null;
  setFeedback: Dispatch<SetStateAction<UiFeedback | null>>;
  settings: DeviceSettings | null;
  liveDetail: ChargeControlDetail | null | undefined;
};

export type ChargeRequestDialogState = {
  requestDialogOpen: boolean;
  setRequestDialogOpen: Dispatch<SetStateAction<boolean>>;
  previewBusy: boolean;
  previewDetail: ChargeControlDetail | null;
  triggerRef: RefObject<HTMLButtonElement | null>;
  dialogFeedback: UiFeedback | null;
  busy: "request-save" | "request-start" | "stop" | "confirm" | null;
  openRequestDialog: () => void;
  onRequestDialogSaveDefaults: () => Promise<void>;
  onRequestDialogStart: () => Promise<void>;
  onRequestDialogStop: () => Promise<void>;
};

export function defaultManualChargePrefs(): DeviceSettings["manual_charge"] {
  return {
    target: "full_100",
    speed: "ma_500",
    timer_h: 2,
    power_path: "auto",
  };
}

export function manualChargePresetLabel(prefs: DeviceSettings["manual_charge"]): string {
  return [
    manualChargeTargetLabel(prefs.target),
    manualChargeSpeedLabel(prefs.speed),
    manualChargeTimerLabel(prefs.timer_h),
  ].join(" / ");
}

export function manualChargeTargetLabel(target: string): string {
  if (target === "pack_3v7") return "3.7V";
  if (target === "rsoc_80") return "80%";
  if (target === "full_100") return "100%";
  return target;
}

export function manualChargeSpeedLabel(speed: string): string {
  if (speed === "ma_100") return "100mA";
  if (speed === "ma_500") return "500mA";
  return speed;
}

export function manualChargeTimerLabel(timer: number): string {
  return `${timer}h`;
}

export function chargeModeLabel(detail: ChargeControlDetail | null | undefined): string {
  if (!detail) return "SYNC";
  if (detail.summary.manual_active) return "MANUAL";
  if (detail.summary.stop_inhibit) return "HOLD";
  return "AUTO";
}

export function chargeControlSeverity(
  detail: ChargeControlDetail | null | undefined,
): "ok" | "info" | "warning" {
  if (!detail) return "info";
  if (detail.readiness.state === "blocked") return "warning";
  if (detail.readiness.state === "confirm_required") return "warning";
  if (detail.summary.manual_active && detail.summary.loop_override_active) return "warning";
  if (detail.summary.manual_active) return "info";
  if (detail.summary.stop_inhibit) return "warning";
  return "ok";
}

export function chargeControlSummaryText(detail: ChargeControlDetail | null | undefined): string {
  if (!detail) {
    return "The app is fetching direct readiness evidence from the device.";
  }
  const plannedPath = chargeControlPathLabel(detail);
  if (detail.summary.manual_active) {
    return `Following ${plannedPath} with ${formatCurrent(
      detail.telemetry.policy_target_ichg_ma,
    )} target and ${formatCurrent(detail.telemetry.ibat_actual_ma)} actual battery current.`;
  }
  if (detail.readiness.state === "blocked" && detail.readiness.block) {
    return `${sentenceWithTerminator(detail.readiness.block.message)} Planned path: ${plannedPath}.`;
  }
  if (detail.readiness.state === "confirm_required") {
    return `START would bind ${plannedPath}. Current output power is ${
      detail.telemetry.power_telemetry_fresh !== true || detail.telemetry.output_power_w10 === null
        ? "unknown"
        : formatPowerWatts(detail.telemetry.output_power_w10)
    }, so USB-C loop confirmation is required.`;
  }
  if (detail.summary.stop_inhibit) {
    return `Manual charge is held after ${powerReasonLabel(
      detail.summary.last_stop_reason,
    )}. A new request is required before it can resume.`;
  }
  return `Next START will bind ${plannedPath} and target ${formatCurrent(
    detail.telemetry.policy_target_ichg_ma,
  )}.`;
}

export function chargeControlReadinessHint(detail: ChargeControlDetail | null | undefined): string {
  if (!detail) {
    return "Waiting for the device to return the current charge-control detail.";
  }
  if (detail.summary.manual_active) {
    return "Manual charge is already running on the bound path. Use the action area to inspect or stop the current session.";
  }
  if (detail.readiness.state === "confirm_required") {
    return "This request needs an explicit USB-C loopback override before the device will allow manual charge to start.";
  }
  if (detail.readiness.state === "blocked") {
    return "The selected preset is blocked right now. Clear the live block below, then request a new manual session.";
  }
  if (detail.summary.stop_inhibit) {
    return "A previous manual session is still held. Wait for the hold condition to clear, then request a fresh session.";
  }
  return "The current preset is startable now and the device is ready to accept a manual charge request.";
}

export function chargeControlLoopLabel(detail: ChargeControlDetail | null | undefined): string {
  if (!detail) return "--";
  if (detail.readiness.loop_override.required) {
    return detail.readiness.loop_override.active ? "override active" : "confirmation required";
  }
  if (detail.readiness.state === "confirm_required") return "confirmation required";
  if (detail.summary.loop_override_active) return "override active";
  if (detail.summary.manual_active && detail.readiness.planned_path.bound === "usbc") {
    return detail.telemetry.power_telemetry_fresh ? "USB-C guarded" : "USB-C telemetry stale";
  }
  if (detail.readiness.planned_path.bound === "dcin") return "not applicable on DCIN";
  return "inactive";
}

export function chargeControlPathLabel(detail: ChargeControlDetail | null | undefined): string {
  if (!detail) return "--";
  return chargePowerPathLabel(
    detail.readiness.planned_path.bound ?? detail.readiness.planned_path.requested,
  );
}

export function chargePowerPathLabel(path: string | null | undefined): string {
  if (!path) return "--";
  if (path === "dcin") return "DCIN";
  if (path === "usbc") return "USB-C";
  if (path === "auto") return "Auto";
  if (path === "usbc_pd_high_power") return "USB-C high-power PD";
  return path.replaceAll("_", " ");
}

export function chargeControlDetailFromPayload(details: unknown): ChargeControlDetail | null {
  if (!details || typeof details !== "object") return null;
  if (
    "summary" in details &&
    "readiness" in details &&
    "telemetry" in details &&
    "evidence" in details
  ) {
    return details as ChargeControlDetail;
  }
  return null;
}

export function chargeControlEvidenceText(
  detail: ChargeControlDetail | null | undefined,
): string | null {
  if (!detail || detail.evidence.length === 0) return null;
  return chargeControlEvidenceEntries(detail)
    .slice(0, 3)
    .map((entry) => `${entry.label}: ${chargeControlEvidenceValue(entry.value)}`)
    .join(" · ");
}

export function chargeControlEvidenceEntries(
  detail: ChargeControlDetail | null | undefined,
): ChargeControlDetail["evidence"] {
  if (!detail) return [];
  return detail.evidence;
}

export function chargeControlEvidenceValue(
  value: ChargeControlDetail["evidence"][number]["value"],
): string {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value;
  return "--";
}

export function manualChargeControlFeedback(error: DeviceRecord["error"]): UiFeedback {
  if (
    error?.code === "invalid_manual_charge_control" ||
    error?.code === "manual_charge_control_invalid"
  ) {
    return {
      tone: "error",
      message:
        "This firmware or devd does not support reviewed START. Update it before starting from Web.",
    };
  }
  const detail = chargeControlDetailFromPayload(error?.details);
  if (detail?.readiness.block?.message) {
    return {
      tone: "error",
      message: `${sentenceWithTerminator(detail.readiness.block.message)} Planned path: ${chargeControlPathLabel(detail)}.`,
    };
  }
  if (detail?.readiness.state === "confirm_required") {
    return {
      tone: "error",
      message: chargeControlSummaryText(detail),
    };
  }
  return errorFeedback(error);
}
