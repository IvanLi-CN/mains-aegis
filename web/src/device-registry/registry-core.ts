import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { DevdSerialEventStream } from "../api/client";
import type { StatusStream } from "../api/statusStream";
import type { DeviceRecord } from "../api/types";
import type { WebSerialTransport } from "../serial/transport";

export const DEVD_SERIAL_SESSION_LIMITS = {
  logsLimit: 200,
  traceLimit: 600,
};

export const LEGACY_CLOSED_RUNTIME = "legacy-runtime-closed";

export type DeviceOperationContext = {
  deviceId: string;
  token: number;
};

export type DeviceRuntimeSnapshot = {
  serialSession?: WebSerialTransport;
  stream?: StatusStream;
  devdStream?: DevdSerialEventStream;
  heartbeat?: number;
};

export type DevdLeaseHeartbeatControl = {
  markCommitted: () => void;
  release: () => Promise<void>;
  releaseIfOwned: () => void;
  stopIfOwned: () => void;
};

export type PendingDevdLease = {
  release: () => Promise<void>;
};

let pendingDevdLeaseSequence = 0;

export function nextPendingDevdLeaseKey(): number {
  pendingDevdLeaseSequence += 1;
  return pendingDevdLeaseSequence;
}

export async function waitForPendingDevdLeaseRelease(
  pendingLeases: Map<string, PendingDevdLease>,
  deviceId: string,
): Promise<void> {
  const pendingLease = pendingLeases.get(deviceId);
  if (!pendingLease) return;
  await pendingLease.release();
  if (pendingLeases.get(deviceId) === pendingLease) pendingLeases.delete(deviceId);
}

export type DeviceRegistryCore = {
  lifecycleGeneration: MutableRefObject<number>;
  recordsRef: MutableRefObject<DeviceRecord[]>;
  setRecords: Dispatch<SetStateAction<DeviceRecord[]>>;
  streams: MutableRefObject<Map<string, StatusStream>>;
  streamBaseUrls: MutableRefObject<Map<string, string>>;
  devdStreams: MutableRefObject<Map<string, DevdSerialEventStream>>;
  devdLeaseHeartbeats: MutableRefObject<Map<string, number>>;
  serialSessions: MutableRefObject<Map<string, WebSerialTransport>>;
  deviceReadGenerations: MutableRefObject<Map<string, number>>;
  deviceOperationGenerations: MutableRefObject<Map<string, number>>;
  closingDeviceRuntimes: MutableRefObject<Map<string, Promise<DeviceRuntimeSnapshot>>>;
  closedRuntimeIds: MutableRefObject<Map<string, string>>;
  pendingDevdLeases: MutableRefObject<Map<string, PendingDevdLease>>;
  unscopedDevdAdds: MutableRefObject<Map<string, Promise<void>>>;
};
