import { useCallback } from "react";
import type { DeviceRecord } from "../../api/types";
import { DEFAULT_DEMO_SEED } from "../../demo/query";
import { type DemoSeed, makeMockRecords } from "../../fixtures/mockDevices";
import type { DeviceRegistryCore } from "../registry-core";
import { releaseDevdLeaseForRecord } from "../registry-runtime";
import type { DeviceReads } from "./use-device-reads";

type SeedRef = { current: DemoSeed | null };

export type DemoMode = {
  setDemoSeed: (seed: DemoSeed) => void;
  resetDemo: () => void;
};

function resetRegistryRuntime(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  invalidateDeviceReads: DeviceReads["invalidateDeviceReads"],
): void {
  for (const record of records) invalidateDeviceReads(record.target.deviceId);
  for (const stream of core.streams.current.values()) stream.close();
  core.streams.current.clear();
  core.streamBaseUrls.current.clear();
  for (const stream of core.devdStreams.current.values()) stream.close();
  core.devdStreams.current.clear();
  for (const heartbeat of core.devdLeaseHeartbeats.current.values())
    window.clearInterval(heartbeat);
  core.devdLeaseHeartbeats.current.clear();
  for (const record of records) releaseDevdLeaseForRecord(record, true);
  for (const session of core.serialSessions.current.values()) void session.close();
  core.serialSessions.current.clear();
}

export function useDemoMode(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  seedRef: SeedRef,
  setActiveDemoSeed: (seed: DemoSeed | null) => void,
  invalidateDeviceReads: DeviceReads["invalidateDeviceReads"],
): DemoMode {
  const setDemoSeed = useCallback(
    (seed: DemoSeed) => {
      if (!seedRef.current) return;
      resetRegistryRuntime(core, records, invalidateDeviceReads);
      seedRef.current = seed;
      setActiveDemoSeed(seed);
      core.setRecords(makeMockRecords(seed));
    },
    [core, invalidateDeviceReads, records, seedRef, setActiveDemoSeed],
  );

  const resetDemo = useCallback(() => {
    if (!seedRef.current) return;
    resetRegistryRuntime(core, records, invalidateDeviceReads);
    seedRef.current = DEFAULT_DEMO_SEED;
    setActiveDemoSeed(DEFAULT_DEMO_SEED);
    core.setRecords(makeMockRecords(DEFAULT_DEMO_SEED));
  }, [core, invalidateDeviceReads, records, seedRef, setActiveDemoSeed]);

  return { setDemoSeed, resetDemo };
}
