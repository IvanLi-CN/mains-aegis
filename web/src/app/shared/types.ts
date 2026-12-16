import type { ActiveAlertsSnapshot, DevdDevice, DeviceRecord } from "../../api/types";

export type UiFeedback = {
  tone: "success" | "error";
  message: string;
};

export type ScanProgress = {
  completed: number;
  total: number;
  found: number;
};

export type FleetDeviceEntry = {
  key: string;
  record: DeviceRecord;
  saved: boolean;
  lanConflict?: boolean;
};

export type FleetDiscoveryStatus = "idle" | "checking" | "available" | "unavailable";
export type DiscoveryRefreshResult = { ok: true } | { ok: false; error: unknown };
export type SharedDevdDiscovery = {
  devdTarget: string | null;
  devdDevices: DevdDevice[];
  status: FleetDiscoveryStatus;
  isRefreshing: boolean;
  lastUpdated: string | null;
  refresh: () => Promise<DiscoveryRefreshResult>;
};

export type UpsHardwareCapability = {
  outputProfile: string | null;
  ratedVoutMv: number | null;
  outputProfileInferred: boolean;
  source: "identity" | "firmware" | "settings" | "unknown";
};

export type OverviewTone = "ok" | "warning" | "critical" | "info" | "offline" | "neutral";
export type VerifiedAlertsTarget =
  | { kind: "http"; baseUrl: string }
  | { kind: "devd"; baseUrl: string; deviceId: string }
  | { kind: "serial"; deviceId: string };

export type ActiveAlertsViewState = {
  snapshot: ActiveAlertsSnapshot | null;
  target?: VerifiedAlertsTarget | null;
  loading: boolean;
  error: string | null;
  lastUpdated: string | null;
  refresh: (options?: { background?: boolean; afterWrite?: boolean }) => Promise<void>;
};
