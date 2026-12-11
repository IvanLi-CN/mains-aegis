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

export function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function powerEventSummary(payload: Record<string, unknown> | null): string {
  const pressureState =
    typeof payload?.pressure_state === "string" ? payload.pressure_state : "unknown";
  const limitReason = powerReasonLabel(
    typeof payload?.limit_reason === "string" ? payload.limit_reason : null,
  );
  const pressureReason = powerReasonLabel(
    typeof payload?.pressure_reason === "string" ? payload.pressure_reason : null,
  );
  const actualMa = asNullableNumber(payload?.tps_total_iout_ma);
  const thresholdMa = asNullableNumber(payload?.tps_limit_threshold_ma);
  if (
    payload?.pressure_reason === "tps_output_current" &&
    actualMa !== null &&
    thresholdMa !== null &&
    actualMa > thresholdMa
  ) {
    return `TPS output current ${actualMa} mA > ${thresholdMa} mA (${pressureState}, ${limitReason})`;
  }
  return `pressure ${pressureState} / reason ${pressureReason} / limit ${limitReason}`;
}
