import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DevdSerialEventStream } from "../../api/client";
import type { StatusStream } from "../../api/statusStream";
import type { DeviceRecord } from "../../api/types";
import type { DemoSeed } from "../../fixtures/mockDevices";
import type { WebSerialTransport } from "../../serial/transport";
import type { DeviceRegistryCore, DeviceRuntimeSnapshot, PendingDevdLease } from "../registry-core";
import { getDemoSeed, loadInitialRecords } from "../registry-storage";

export type RegistryState = {
  seedRef: MutableRefObject<DemoSeed | null>;
  demoSeed: DemoSeed | null;
  setActiveDemoSeed: Dispatch<SetStateAction<DemoSeed | null>>;
  records: DeviceRecord[];
  core: DeviceRegistryCore;
};

export function useRegistryState(initialDemoSeed?: DemoSeed): RegistryState {
  const seedRef = useRef<DemoSeed | null>(getDemoSeed(initialDemoSeed));
  const [demoSeed, setActiveDemoSeed] = useState<DemoSeed | null>(seedRef.current);
  const [records, setRecords] = useState<DeviceRecord[]>(() => loadInitialRecords(seedRef.current));
  const recordsRef = useRef(records);
  recordsRef.current = records;
  const lifecycleGeneration = useRef(0);
  const streams = useRef(new Map<string, StatusStream>());
  const streamBaseUrls = useRef(new Map<string, string>());
  const devdStreams = useRef(new Map<string, DevdSerialEventStream>());
  const devdLeaseHeartbeats = useRef(new Map<string, number>());
  const serialSessions = useRef(new Map<string, WebSerialTransport>());
  const deviceReadGenerations = useRef(new Map<string, number>());
  const deviceOperationGenerations = useRef(new Map<string, number>());
  const closingDeviceRuntimes = useRef(new Map<string, Promise<DeviceRuntimeSnapshot>>());
  const closedRuntimeIds = useRef(new Map<string, string>());
  const pendingDevdLeases = useRef(new Map<string, PendingDevdLease>());
  const unscopedDevdAdds = useRef(new Map<string, Promise<void>>());

  const core = useMemo<DeviceRegistryCore>(
    () => ({
      lifecycleGeneration,
      recordsRef,
      setRecords,
      streams,
      streamBaseUrls,
      devdStreams,
      devdLeaseHeartbeats,
      serialSessions,
      deviceReadGenerations,
      deviceOperationGenerations,
      closingDeviceRuntimes,
      closedRuntimeIds,
      pendingDevdLeases,
      unscopedDevdAdds,
    }),
    [],
  );

  return { seedRef, demoSeed, setActiveDemoSeed, records, core };
}
