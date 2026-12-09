export function thermalStateTone(state: string | null | undefined): string {
  switch (state) {
    case "ok":
      return "ok";
    case "warm":
      return "warning";
    case "hot":
    case "fault":
      return "critical";
    default:
      return "offline";
  }
}

export function overallThermalState(states: Array<string | null | undefined>): string {
  const known = states.filter(
    (state): state is string => typeof state === "string" && state !== "",
  );
  if (known.includes("fault")) return "fault";
  if (known.includes("hot")) return "hot";
  if (known.includes("warm")) return "warm";
  if (known.length > 0 && known.every((state) => state === "ok")) return "ok";
  return "unknown";
}

export function cellTempTone(c: number | null | undefined): string {
  if (c === null || c === undefined) return "offline";
  if (c >= 55) return "critical";
  if (c >= 45 || c < 0) return "warning";
  return "ok";
}
