import type { DeviceRecord, DeviceTarget } from "../api/types";
import { demoSeedForActivePreset, isDemoSurface } from "../demo/runtime";
import {
  type DemoSeed,
  isDemoSeed,
  isStoredTargetPreset,
  makeMockRecords,
  makeStoredTargetPreset,
} from "../fixtures/mockDevices";
import { mergeRememberedChannels } from "./registry-channels";
import { recordFromStoredTarget, upsertRecord } from "./registry-records";

const STORAGE_KEY = "mains-aegis-web.devices.v1";
const LEGACY_DEVD_TRANSPORT = "ad" + "apter";

export function getDemoSeed(initialDemoSeed?: DemoSeed): DemoSeed | null {
  if (typeof window === "undefined" || !isDemoSurface()) return null;
  // A started demo runtime owns the dataset, since the inspector can change it.
  // A harness seed (Storybook) is the fallback until that state exists.
  return demoSeedForActivePreset() ?? (isDemoSeed(initialDemoSeed) ? initialDemoSeed : "default");
}

export function loadInitialRecords(seed: DemoSeed | null): DeviceRecord[] {
  if (seed) {
    const preset = new URLSearchParams(window.location.search).get("stored_target_preset");
    return isStoredTargetPreset(preset)
      ? makeStoredTargetPreset(preset).map(recordFromStoredTarget)
      : makeMockRecords(seed);
  }

  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return [];

    type StoredDeviceTarget = Omit<DeviceTarget, "transport"> & {
      transport?: DeviceTarget["transport"] | string;
    };
    const targets = JSON.parse(stored) as StoredDeviceTarget[];
    if (!Array.isArray(targets)) return [];
    return targets
      .filter((target) => !target.mock)
      .flatMap((target) => {
        const normalizedTarget = normalizeStoredTarget(target);
        return normalizedTarget ? [recordFromStoredTarget(normalizedTarget)] : [];
      })
      .reduce((merged, record) => upsertRecord(merged, record), [] as DeviceRecord[]);
  } catch {
    return [];
  }
}

export function persistedTargetsForRecord(record: DeviceRecord): DeviceTarget[] {
  const { target } = record;
  if (target.mock || target.temporary) return [];
  if (target.transport !== "serial") return [target];

  const channels = target.rememberedChannels;
  const persisted: DeviceTarget[] = [];
  if (channels?.devd)
    persisted.push({
      ...target,
      transport: "devd",
      preferredTransport: "devd",
      baseUrl: channels.devd.baseUrl,
    });
  if (channels?.http)
    persisted.push({
      ...target,
      transport: "http",
      preferredTransport: "http",
      baseUrl: channels.http.baseUrl,
    });
  return persisted;
}

export function persistRecords(records: DeviceRecord[]): void {
  let previouslyStoredTargets: DeviceTarget[] = [];
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as Array<
        Omit<DeviceTarget, "transport"> & { transport?: DeviceTarget["transport"] | string }
      > | null;
      if (Array.isArray(parsed))
        previouslyStoredTargets = parsed.flatMap((target) => {
          if (!target || typeof target !== "object") return [];
          if (target.mock) return [];
          const normalized = normalizeStoredTarget(target);
          return normalized ? [normalized] : [];
        });
    }
  } catch {
    // Continue with live records when browser storage cannot be read.
  }
  const targets = records.flatMap((record) => {
    if (record.target.transport !== "serial") return persistedTargetsForRecord(record);
    const rememberedChannels = previouslyStoredTargets
      .filter((target) => target.deviceId === record.target.deviceId)
      .reduce(
        (channels, target) => mergeRememberedChannels(channels, target.rememberedChannels),
        record.target.rememberedChannels,
      );
    const persistedRecord = {
      ...record,
      target: { ...record.target, rememberedChannels },
    };
    const persisted = persistedTargetsForRecord(persistedRecord);
    const prior = previouslyStoredTargets.filter(
      (target) => target.deviceId === record.target.deviceId,
    );
    const merged = new Map<string, DeviceTarget>();
    for (const target of prior)
      merged.set(`${target.transport ?? "http"}:${target.baseUrl}`, target);
    for (const target of persisted)
      merged.set(`${target.transport ?? "http"}:${target.baseUrl}`, target);
    return [...merged.values()];
  });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(targets));
  } catch {
    // Browser storage can be unavailable or full; persistence is best effort.
  }
}

function normalizeStoredTarget(
  target: Omit<DeviceTarget, "transport"> & {
    transport?: DeviceTarget["transport"] | string;
  },
): DeviceTarget | null {
  if (target.transport === LEGACY_DEVD_TRANSPORT) {
    return {
      ...target,
      transport: "devd",
      location: target.location || "devd",
    };
  }
  if (
    target.transport === undefined ||
    target.transport === "http" ||
    target.transport === "serial" ||
    target.transport === "devd"
  ) {
    return target as DeviceTarget;
  }
  return null;
}
