import type { ActiveAlertsSnapshot, DevdDevice, DeviceRecord } from "../../api/types";

export type UiFeedback = {
  tone: "success" | "error";
  message: string;
};

export type FleetDeviceEntry = {
  key: string;
  record: DeviceRecord;
  saved: boolean;
};

export type FleetDiscoveryStatus = "idle" | "checking" | "available" | "unavailable";
export type SharedDevdDiscovery = {
  devdTarget: string | null;
  devdDevices: DevdDevice[];
  status: FleetDiscoveryStatus;
  isRefreshing: boolean;
  lastUpdated: string | null;
  refresh: () => Promise<void>;
};

export type UpsHardwareCapability = {
  outputProfile: string | null;
  ratedVoutMv: number | null;
  source: "identity" | "firmware" | "settings" | "unknown";
};

export type OverviewTone = "ok" | "warning" | "critical" | "info" | "offline" | "neutral";
export type ActiveAlertsViewState = {
  snapshot: ActiveAlertsSnapshot | null;
  loading: boolean;
  error: string | null;
  lastUpdated: string | null;
  refresh: (options?: { background?: boolean; preserveError?: boolean }) => Promise<void>;
};
