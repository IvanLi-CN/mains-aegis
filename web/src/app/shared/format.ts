export function formatRemainingMinutes(value: number | null | undefined): string {
  if (typeof value !== "number") return "--";
  if (value <= 0) return "0m";
  const hours = Math.floor(value / 60);
  const minutes = value % 60;
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

export function formatPowerWatts(valueW10: number | null | undefined): string {
  if (typeof valueW10 !== "number") return "--";
  return `${(valueW10 / 10).toFixed(1)} W`;
}

export function sentenceWithTerminator(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

export function boolLabel(
  value: boolean | null | undefined,
  trueLabel: string,
  falseLabel: string,
): string {
  if (value === true) return trueLabel;
  if (value === false) return falseLabel;
  return "--";
}
