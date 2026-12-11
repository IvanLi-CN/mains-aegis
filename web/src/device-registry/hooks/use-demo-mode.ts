import { useCallback } from "react";
import { DEFAULT_DEMO_SEED } from "../../demo/query";
import { type DemoSeed, makeMockRecords } from "../../fixtures/mockDevices";
import type { DeviceRegistryCore } from "../registry-core";
import { resetRegistryRuntime } from "./use-registry-effects";

type SeedRef = { current: DemoSeed | null };

export type DemoMode = {
  setDemoSeed: (seed: DemoSeed) => void;
  resetDemo: () => void;
};

export function useDemoMode(
  core: DeviceRegistryCore,
  seedRef: SeedRef,
  setActiveDemoSeed: (seed: DemoSeed | null) => void,
): DemoMode {
  const setDemoSeed = useCallback(
    (seed: DemoSeed) => {
      if (!seedRef.current) return;
      resetRegistryRuntime(core);
      seedRef.current = seed;
      setActiveDemoSeed(seed);
      core.setRecords(makeMockRecords(seed));
    },
    [core, seedRef, setActiveDemoSeed],
  );
  const resetDemo = useCallback(() => setDemoSeed(DEFAULT_DEMO_SEED), [setDemoSeed]);
  return { setDemoSeed, resetDemo };
}
