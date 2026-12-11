export function thermalStateTone(state: string | null | undefined, tempC?: number | null): string {
  if (typeof tempC === "number" && tempC >= 60) return "critical";
  if (typeof tempC === "number" && tempC >= 55) return "warning";
  switch (state) {
    case "ok":
      return "ok";
    case "warm":
    case "warn":
      return "warning";
    case "hot":
    case "fault":
    case "err":
      return "critical";
    default:
      return "offline";
  }
}

export function overallThermalState(
  states: Array<string | null | undefined>,
  temperatures: Array<number | null | undefined> = [],
): string {
  const known = states
    .filter((state): state is string => typeof state === "string" && state !== "")
    .map((state, index) => {
      const temperature = temperatures[index];
      if (typeof temperature === "number" && temperature >= 60) return "hot";
      if (typeof temperature === "number" && temperature >= 55) return "warm";
      return state;
    });
  if (known.includes("fault") || known.includes("err")) return "fault";
  if (known.includes("hot")) return "hot";
  if (known.includes("warm") || known.includes("warn")) return "warm";
  if (known.length > 0 && known.every((state) => state === "ok")) return "ok";
  return "unknown";
}

export function cellTempTone(c: number | null | undefined): string {
  if (c === null || c === undefined) return "offline";
  if (c >= 55) return "critical";
  if (c >= 45 || c < 0) return "warning";
  return "ok";
}
