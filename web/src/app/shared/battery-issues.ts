import type { UpsStatus } from "../../api/types";
import { formatCurrent, formatPercent, formatVoltage } from "../../utils/format";

export function powerReasonLabel(reason: string | null | undefined): string {
  switch (reason) {
    case "user_stop":
      return "User stop";
    case "timer_expired":
      return "Timer expired";
    case "pack_reached":
      return "Pack target reached";
    case "rsoc_reached":
      return "RSOC target reached";
    case "full_reached":
      return "Full target reached";
    case "safety_blocked":
      return "Safety blocked";
    case "manual_charge_blocked_safety":
      return "Safety blocked";
    case "manual_charge_blocked_no_input":
      return "No usable input";
    case "manual_charge_blocked_temp":
      return "Temperature blocked";
    case "manual_charge_blocked_no_bms":
      return "Battery charge authorization unavailable";
    case "manual_charge_blocked_output_overload":
      return "Output overload";
    case "manual_charge_path_unavailable":
      return "Requested path unavailable";
    case "manual_charge_path_not_qualified":
      return "USB-C not charge-qualified";
    case "loop_confirmation_required":
      return "Loop confirmation required";
    case "auto_dcin_fallback":
      return "Auto selected DCIN";
    case "auto_high_power_usb_pd":
      return "Auto selected high-power USB-C PD";
    case "auto_usbc_fallback":
      return "Auto selected USB-C";
    case "explicit_dcin":
      return "Manual DCIN";
    case "explicit_usbc":
      return "Manual USB-C";
    case "tps_output_current":
      return "TPS output current";
    case "pressure_tps_output_current":
      return "TPS output current limit";
    case "cooldown_retry_wait":
      return "Cooldown retry wait";
    case "recovery_hold":
      return "Recovery hold";
    case "startup_ramp":
      return "Startup ramp";
    case "pressure_vindpm":
      return "VINDPM";
    case "pressure_iindpm":
      return "IINDPM";
    case "pressure_poorsrc":
      return "Poor source";
    case "xchg_blocked":
      return "BMS charge path blocked";
    case "chg_fet_off":
      return "Battery charge FET off";
    case "xdsg_blocked":
      return "BMS discharge path blocked";
    case "dsg_fet_off":
      return "Battery discharge FET off";
    case "cell_undervoltage":
      return "Cell undervoltage";
    case "remaining_capacity_alarm":
      return "Remaining-capacity alarm";
    case "permanent_failure":
      return "Permanent failure";
    case "sleep_mode":
      return "Sleep mode";
    case "pack_output_path_open":
      return "Pack output path open";
    case "physical_vbat_absent":
      return "Pack VBAT absent at charger";
    case "op_status_unavailable":
      return "BMS status unavailable";
    case "sbs_error_code":
      return "BMS SBS error";
    case "no_battery":
      return "Pack not detected";
    case "vin_drop_watch":
      return "VIN drop watch";
    case "vin_drop":
      return "VIN drop";
    case "none":
    case null:
    case undefined:
      return "none";
    default:
      return reason;
  }
}

export function batteryIssueDetailSummary(reason: string): string {
  const label = powerReasonLabel(reason);
  return label === reason ? reason : `${label} (${reason})`;
}

export function batteryIssueExplanation(reason: string): string {
  switch (reason) {
    case "xchg_blocked":
      return "The BMS has asserted XCHG (over-charge protection). Charging is disabled while the pack remains protected; external power can still supply the UPS load.";
    case "chg_fet_off":
      return "The battery charge FET is off, so the charger cannot deliver current into the pack.";
    case "permanent_failure":
      return "The BMS reports a permanent failure. Keep charging disabled until the pack is inspected.";
    case "battery_protection":
      return "The battery protection path is active. Charging or discharge is restricted until the BMS clears the protection state.";
    default:
      return batteryIssueDetailSummary(reason);
  }
}

export type BatteryIssueGuidance = {
  title: string;
  cause: string;
  impact: string;
  action: string;
};

export function batteryIssueGuidance(
  reason: string,
  status: UpsStatus | null | undefined,
): BatteryIssueGuidance {
  const batteryCurrent = formatCurrent(status?.battery.current_ma);
  const input = inputSourceSummary(status);
  const inputReady =
    status?.input.mains_present === true &&
    status.mode !== "backup" &&
    status.mode !== "fault" &&
    status.mode !== "off";
  const inputNote = input.detail.replace(/\.\s*$/, "");
  const inputClaim = inputReady ? `${input.title} is available` : `${input.title}: ${inputNote}`;
  const inputRunClaim = inputReady
    ? `${input.title} is still available to run the system`
    : `${input.title}: ${inputNote}`;
  switch (reason) {
    case "low_soc":
      return {
        title: "Battery state of charge is low",
        cause:
          "The pack is at or below the low-SOC threshold. Charging may still be allowed, but backup runtime is limited.",
        impact: `${inputClaim}, and the battery reports ${formatPercent(
          status?.battery.soc_pct,
        )} remaining (battery current: ${batteryCurrent}).`,
        action:
          "Keep mains connected and let the pack charge; avoid relying on this device for long backup runs.",
      };
    case "xchg_blocked":
      return {
        title: "Battery charging is blocked by the BMS",
        cause:
          "The BMS asserted XCHG, its over-charge protection flag. This is a battery protection decision, not an indication that external power is missing.",
        impact: `${inputRunClaim}, but the battery is not being charged (battery current: ${batteryCurrent}).`,
        action:
          "Check pack and cell voltages, then clear the BMS protection state only after the battery is confirmed safe.",
      };
    case "chg_fet_off":
      return {
        title: "Battery charging is disabled",
        cause:
          "The battery charge FET is off, so the charger has no electrical path into the pack.",
        impact: `${inputRunClaim}, but charge current cannot reach the battery (battery current: ${batteryCurrent}).`,
        action: "Check the BMS protection flags and charge FET state before retrying charge.",
      };
    case "no_battery":
      return {
        title: "Battery pack is not detected",
        cause: "The charger and BMS do not report a connected battery pack.",
        impact: `${inputRunClaim}, but there is no battery available for charging or backup.`,
        action: "Check the battery connector, pack wiring, and VBAT measurement.",
      };
    case "permanent_failure":
      return {
        title: "Battery reports a permanent failure",
        cause:
          "The BMS has latched a permanent-failure condition and is refusing normal battery operation.",
        impact: "Charging and backup operation may be unavailable until the pack is inspected.",
        action: "Stop repeated charge attempts and inspect or replace the battery pack.",
      };
    case "cell_undervoltage":
      return {
        title: "Battery is below its recovery voltage",
        cause: "At least one cell is below the BMS undervoltage recovery threshold.",
        impact: "The BMS is holding the charge path until the pack reaches a safe recovery state.",
        action:
          "Inspect individual cell voltages and follow the pack recovery procedure; do not force charge blindly.",
      };
    case "battery_protection":
      return {
        title: "Battery protection is active",
        cause:
          "The BMS has restricted the battery path because a protection condition is still present.",
        impact: `${input.title} is reported; charging or discharge may be restricted (battery current: ${batteryCurrent}).`,
        action: "Open battery diagnostics and inspect cell voltage, BMS readiness, and MOS states.",
      };
    default:
      return {
        title: batteryIssueDetailSummary(reason),
        cause: batteryIssueExplanation(reason),
        impact: `${input.title} is reported; battery current is ${batteryCurrent}.`,
        action: "Open the battery diagnostics and check the BMS readiness and MOS states.",
      };
  }
}

export function inputSourceSummary(status: UpsStatus | null | undefined): {
  title: string;
  detail: string;
} {
  if (!status) return { title: "Unknown", detail: "Waiting for live status." };
  const source =
    status.input.source === "usbc"
      ? "USB-C input"
      : status.input.source === "dcin"
        ? "DCIN input"
        : status.input.source === "auto"
          ? "Automatic input"
          : "No confirmed input";
  const vbus = formatVoltage(status.input.input_vbus_mv);
  if (
    status.input.mains_present &&
    status.mode !== "backup" &&
    status.mode !== "fault" &&
    status.mode !== "off"
  ) {
    return {
      title: `${source} active`,
      detail: `${vbus} is feeding the system; battery current is ${formatCurrent(status.battery.current_ma)}.`,
    };
  }
  return { title: source, detail: "Input is not confirmed to be feeding the system." };
}
