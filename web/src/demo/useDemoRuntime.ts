import { useSyncExternalStore } from "react";
import { demoMutations, demoShareState, subscribeDemoRuntime } from "./runtime";
import type { DemoShareState, DemoSimulatedMutation } from "./runtimeTypes";

// The runtime is an external store: React must track scene changes instead of
// reading a snapshot once per render.
export function useDemoShareState(): Readonly<DemoShareState> | null {
  return useSyncExternalStore(subscribeDemoRuntime, demoShareState, demoShareState);
}

export function useDemoMutations(): readonly DemoSimulatedMutation[] {
  return useSyncExternalStore(subscribeDemoRuntime, demoMutations, demoMutations);
}
