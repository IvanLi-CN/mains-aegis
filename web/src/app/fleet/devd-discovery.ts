import { useCallback, useEffect, useRef, useState } from "react";
import {
  type DevdSerialEventStream,
  listDevdDevices,
  normalizeBaseUrl,
  subscribeDevdDeviceEvents,
} from "../../api/client";
import type { DevdDevice } from "../../api/types";
import type { DiscoveryRefreshResult, SharedDevdDiscovery } from "../shared/types";
import { isMainsAegisLanDevice } from "./discovery";

type Refresh = SharedDevdDiscovery["refresh"];
type DiscoverySnapshot = Omit<SharedDevdDiscovery, "refresh">;

function initialSnapshot(devdTarget: string | null): DiscoverySnapshot {
  return {
    devdTarget,
    devdDevices: [],
    status: devdTarget ? "checking" : "idle",
    isRefreshing: devdTarget !== null,
    lastUpdated: null,
  };
}

export function useFleetDevdDiscovery(
  devdTarget: string | null,
  rememberDiscoveredChannels: (devdBaseUrl: string, devices: DevdDevice[]) => void,
): SharedDevdDiscovery {
  const [snapshot, setSnapshot] = useState(() => initialSnapshot(devdTarget));
  const refreshRef = useRef<Refresh | null>(null);
  const refresh = useCallback<Refresh>(
    () => refreshRef.current?.() ?? Promise.resolve({ ok: true }),
    [],
  );

  useEffect(() => {
    setSnapshot(initialSnapshot(devdTarget));
    if (!devdTarget) return;
    const baseUrl = normalizeBaseUrl(devdTarget);
    let active = true;
    let failureCount = 0;
    let timer: number | undefined;
    let stream: DevdSerialEventStream | undefined;
    let inFlight: Promise<DiscoveryRefreshResult> | undefined;
    let queued: Promise<DiscoveryRefreshResult> | undefined;

    const read: Refresh = () => {
      if (!active)
        return Promise.resolve({ ok: false, error: new Error("Discovery target changed") });
      if (inFlight) return inFlight;
      window.clearTimeout(timer);
      setSnapshot((current) => ({ ...current, isRefreshing: true }));
      inFlight = listDevdDevices(baseUrl, { timeoutMs: 4000 })
        .then(({ devices }) => {
          if (!active) return { ok: false as const, error: new Error("Discovery target changed") };
          failureCount = 0;
          const filtered = devices.filter(
            (device) => device.transport !== "lan" || isMainsAegisLanDevice(device),
          );
          rememberDiscoveredChannels(baseUrl, filtered);
          setSnapshot({
            devdTarget,
            devdDevices: filtered,
            status: "available",
            isRefreshing: false,
            lastUpdated: new Date().toISOString(),
          });
          stream ??= subscribeDevdDeviceEvents(baseUrl, {
            onEvent: () => void requestRefresh(),
            onError: () => void read(),
          });
          return { ok: true as const };
        })
        .catch((error: unknown) => {
          if (active) {
            failureCount++;
            stream?.close();
            stream = undefined;
            setSnapshot((current) => ({
              ...current,
              devdDevices: current.devdDevices,
              status: "unavailable",
              isRefreshing: false,
            }));
          }
          return { ok: false as const, error };
        })
        .finally(() => {
          inFlight = undefined;
          if (active && !queued) {
            const delay = Math.min(60_000, 10_000 * 2 ** Math.max(0, failureCount - 1));
            timer = window.setTimeout(() => void read(), delay);
          }
        });
      return inFlight;
    };

    const requestRefresh: Refresh = () => {
      if (!inFlight) return read();
      queued ??= inFlight.then(() => {
        queued = undefined;
        return read();
      });
      return queued;
    };
    refreshRef.current = requestRefresh;
    void read();
    return () => {
      active = false;
      refreshRef.current = null;
      window.clearTimeout(timer);
      stream?.close();
    };
  }, [devdTarget, rememberDiscoveredChannels]);

  return {
    ...(snapshot.devdTarget === devdTarget ? snapshot : initialSnapshot(devdTarget)),
    refresh,
  };
}
