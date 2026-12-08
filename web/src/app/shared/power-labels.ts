import type { Severity } from "../../utils/severity";
import { powerReasonLabel } from "./battery-issues";

export function pressureSeverityForState(state: string | null | undefined): Severity {
  switch (state) {
    case "limited":
    case "cooldown":
      return "critical";
    case "watch":
      return "warning";
    case "headroom":
      return "ok";
    default:
      return "info";
  }
}

export function powerThresholdSummary(
  actualMa: number | null | undefined,
  thresholdMa: number | null | undefined,
): string {
  if (typeof actualMa === "number" && typeof thresholdMa === "number") {
    return `${actualMa} mA / ${thresholdMa} mA`;
  }
  if (typeof actualMa === "number") return `${actualMa} mA`;
  if (typeof thresholdMa === "number") return `-- / ${thresholdMa} mA`;
  return "--";
}

export function powerStopSummary(
  reason: string | null | undefined,
  actualMa: number | null | undefined,
  thresholdMa: number | null | undefined,
): string {
  if (
    reason === "tps_output_current" &&
    typeof actualMa === "number" &&
    typeof thresholdMa === "number"
  ) {
    return `Stopped: TPS output current ${actualMa} mA > ${thresholdMa} mA`;
  }
  if (
    reason === "tps_output_current" ||
    reason === "pressure_tps_output_current" ||
    reason === "cooldown"
  ) {
    const summary = powerThresholdSummary(actualMa, thresholdMa);
    return summary === "--"
      ? "Stopped: TPS output current over limit"
      : `Stopped: TPS output current ${summary.replace(" / ", " > ")}`;
  }
  return powerReasonLabel(reason);
}

export function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

export function powerEventSummary(payload: Record<string, unknown> | null): string {
  const pressureState = String(payload?.pressure_state ?? "unknown");
  const limitReason = powerReasonLabel(
    typeof payload?.limit_reason === "string" ? payload.limit_reason : null,
  );
  const pressureReason = powerReasonLabel(
    typeof payload?.pressure_reason === "string" ? payload.pressure_reason : null,
  );
  const actualMa = asNullableNumber(payload?.tps_total_iout_ma);
  const thresholdMa = asNullableNumber(payload?.tps_limit_threshold_ma);
  if (
    typeof payload?.pressure_reason === "string" &&
    payload.pressure_reason === "tps_output_current" &&
    typeof actualMa === "number" &&
    typeof thresholdMa === "number"
  ) {
    return `Stopped: TPS output current ${actualMa} mA > ${thresholdMa} mA (${pressureState}, ${limitReason})`;
  }
  return `pressure ${pressureState} / reason ${pressureReason} / limit ${limitReason}`;
}
