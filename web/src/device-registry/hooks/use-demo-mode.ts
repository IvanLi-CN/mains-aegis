import { useCallback } from "react";
import { selectDemoPreset } from "../../demo/runtime";
import type { DemoSeed } from "../../fixtures/mockDevices";

export type DemoMode = {
  setDemoSeed: (seed: DemoSeed) => void;
  resetDemo: () => void;
};

// The demo runtime owns share state; a registry write selects the mock dataset
// and the registry follows it, whether or not the dataset is also a scene.
export function useDemoMode(): DemoMode {
  const setDemoSeed = useCallback((seed: DemoSeed) => {
    selectDemoPreset(seed);
  }, []);
  const resetDemo = useCallback(() => selectDemoPreset("default"), []);
  return { setDemoSeed, resetDemo };
}
