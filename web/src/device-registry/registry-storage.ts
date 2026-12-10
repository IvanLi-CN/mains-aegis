import type { DeviceRecord, DeviceTarget } from "../api/types";
import { demoQuerySeed } from "../demo/query";
import {
  type DemoSeed,
  isDemoSeed,
  isStoredTargetPreset,
  makeMockRecords,
  makeStoredTargetPreset,
} from "../fixtures/mockDevices";
import { recordFromStoredTarget, upsertRecord } from "./registry-records";

const STORAGE_KEY = "mains-aegis-web.devices.v1";
const LEGACY_DEVD_TRANSPORT = "ad" + "apter";

export function getDemoSeed(initialDemoSeed?: DemoSeed): DemoSeed | null {
  const querySeed = demoQuerySeed();
  if (!querySeed) return null;
  return isDemoSeed(initialDemoSeed) ? initialDemoSeed : querySeed;
}

export function loadInitialRecords(seed: DemoSeed | null): DeviceRecord[] {
  if (seed) {
    const preset = new URLSearchParams(window.location.search).get("stored_target_preset");
    return isStoredTargetPreset(preset)
      ? makeStoredTargetPreset(preset).map(recordFromStoredTarget)
      : makeMockRecords(seed);
  }

  const stored = localStorage.getItem(STORAGE_KEY);
  if (!stored) return [];

  try {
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

  const devd = target.rememberedChannels?.devd;
  const http = target.rememberedChannels?.http;
  if (devd)
    return [{ ...target, transport: "devd", preferredTransport: "devd", baseUrl: devd.baseUrl }];
  if (http)
    return [{ ...target, transport: "http", preferredTransport: "http", baseUrl: http.baseUrl }];
  return [];
}

export function persistRecords(records: DeviceRecord[]): void {
  const targets = records.flatMap(persistedTargetsForRecord);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(targets));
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
