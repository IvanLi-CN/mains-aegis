import { useCallback, useEffect, useRef, useState } from "react";

import { listDevdDevices, normalizeBaseUrl, subscribeDevdDeviceEvents } from "../../api/client";
import type { DevdDevice } from "../../api/types";
import type { FleetDiscoveryStatus } from "../shared/types";
import { isMainsAegisLanDevice } from "./discovery";

export function useFleetDevdDiscovery(
  devdTarget: string | null,
  rememberDiscoveredChannels: (devdBaseUrl: string, devices: DevdDevice[]) => void,
) {
  const [devdDevices, setDevdDevices] = useState<DevdDevice[]>([]);
  const [status, setStatus] = useState<FleetDiscoveryStatus>(devdTarget ? "checking" : "idle");
  const [isRefreshing, setIsRefreshing] = useState(Boolean(devdTarget));
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const hasDiscoverySnapshot = useRef(false);
  const discoveryRequestGeneration = useRef(0);

  const filterDevices = useCallback(
    (devices: DevdDevice[]) =>
      devices.filter((device) => device.transport !== "lan" || isMainsAegisLanDevice(device)),
    [],
  );

  const applyDiscoverySnapshot = useCallback(
    (devdBaseUrl: string, devices: DevdDevice[]) => {
      const filteredDevices = filterDevices(devices);
      setDevdDevices(filteredDevices);
      rememberDiscoveredChannels(devdBaseUrl, filteredDevices);
      hasDiscoverySnapshot.current = true;
      setStatus("available");
      setLastUpdated(new Date().toISOString());
    },
    [filterDevices, rememberDiscoveredChannels],
  );

  const refreshDiscovery = useCallback(async () => {
    const requestGeneration = discoveryRequestGeneration.current + 1;
    discoveryRequestGeneration.current = requestGeneration;
    if (!devdTarget) {
      hasDiscoverySnapshot.current = false;
      setDevdDevices([]);
      setStatus("idle");
      setIsRefreshing(false);
      setLastUpdated(null);
      return;
    }
    const devdBaseUrl = normalizeBaseUrl(devdTarget);
    setIsRefreshing(true);
    try {
      const devices = await listDevdDevices(devdBaseUrl);
      if (requestGeneration !== discoveryRequestGeneration.current) return;
      applyDiscoverySnapshot(devdBaseUrl, devices.devices);
    } catch {
      if (requestGeneration !== discoveryRequestGeneration.current) return;
      setStatus(hasDiscoverySnapshot.current ? "available" : "unavailable");
      if (!hasDiscoverySnapshot.current) {
        setDevdDevices([]);
        setLastUpdated(null);
      }
    } finally {
      if (requestGeneration === discoveryRequestGeneration.current) setIsRefreshing(false);
    }
  }, [applyDiscoverySnapshot, devdTarget]);

  useEffect(() => {
    hasDiscoverySnapshot.current = false;
    void refreshDiscovery();
  }, [refreshDiscovery]);

  useEffect(() => {
    if (!devdTarget) return undefined;
    const interval = window.setInterval(() => void refreshDiscovery(), 10000);
    return () => window.clearInterval(interval);
  }, [devdTarget, refreshDiscovery]);

  useEffect(() => {
    if (!devdTarget || status !== "available") return undefined;
    const devdBaseUrl = normalizeBaseUrl(devdTarget);
    const stream = subscribeDevdDeviceEvents(devdBaseUrl, {
      onEvent: () => void refreshDiscovery(),
      onError: () => undefined,
    });
    return () => stream.close();
  }, [devdTarget, refreshDiscovery, status]);

  return {
    devdTarget,
    devdDevices,
    status,
    isRefreshing,
    lastUpdated,
    refresh: refreshDiscovery,
  };
}
