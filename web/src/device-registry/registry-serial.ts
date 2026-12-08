import { assertStatusDeviceIdentity, getStatus } from "../api/client";
import type {
  DeviceRecord,
  DeviceSettings,
  SerialLogEntry,
  SerialTraceEntry,
  UpsStatus,
} from "../api/types";
import {
  errorFromSerialFailure,
  type SerialHelloFrame,
  type SerialLogFrame,
  type SerialTraceEvent,
  type WebSerialTransport,
} from "../serial/transport";
import type { WifiProvisioningProgress } from "./context";

export function assertStatusIdentity(status: UpsStatus, expectedDeviceId: string): void {
  if (status.device_id && status.device_id !== expectedDeviceId) {
    const error = new Error(
      `HTTP status resolved to unexpected device ${status.device_id}; expected ${expectedDeviceId}`,
    ) as Error & { envelope: NonNullable<DeviceRecord["error"]> };
    error.envelope = {
      code: "device_identity_mismatch",
      message: error.message,
      retryable: false,
      details: { actual: status.device_id, expected: expectedDeviceId },
    };
    throw error;
  }
}

export function serialLogFromFrame(frame: SerialLogFrame): SerialLogEntry {
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    level: frame.level,
    target: frame.target ?? "usb_cdc",
    message: frame.message,
  };
}

export function serialTraceFromEvent(entry: SerialTraceEvent): SerialTraceEntry {
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
}

export async function loadUsbProbeSettings(
  hello: Pick<SerialHelloFrame, "capabilities">,
  transport: Pick<WebSerialTransport, "requestSettings">,
): Promise<DeviceSettings | null> {
  if (hello.capabilities?.settings !== true) {
    return null;
  }
  try {
    return await transport.requestSettings();
  } catch (error) {
    if (errorFromSerialFailure(error).code === "unsupported_operation") {
      return null;
    }
    throw error;
  }
}

export async function waitForSerialWifiConnected(
  session: { requestStatus: () => Promise<UpsStatus> },
  ssid: string,
  onProgress?: (progress: WifiProvisioningProgress) => void,
): Promise<UpsStatus> {
  return waitForSerialWifiState(session, "connected", ssid, onProgress);
}

export async function waitForSerialWifiDisabled(
  session: { requestStatus: () => Promise<UpsStatus> },
  onProgress?: (progress: WifiProvisioningProgress) => void,
): Promise<UpsStatus> {
  return waitForSerialWifiState(session, "disabled", undefined, onProgress);
}

export async function waitForHttpWifiConnected(
  baseUrl: string,
  ssid: string,
  expectedDeviceId: string,
  onProgress?: (progress: WifiProvisioningProgress) => void,
): Promise<UpsStatus> {
  return waitForSerialWifiState(
    {
      requestStatus: async () => {
        const status = await getStatus(baseUrl);
        assertStatusDeviceIdentity(status, expectedDeviceId);
        return status;
      },
    },
    "connected",
    ssid,
    onProgress,
  );
}

export async function waitForHttpWifiDisabled(
  baseUrl: string,
  expectedDeviceId: string,
  onProgress?: (progress: WifiProvisioningProgress) => void,
): Promise<UpsStatus> {
  return waitForSerialWifiState(
    {
      requestStatus: async () => {
        const status = await getStatus(baseUrl);
        assertStatusDeviceIdentity(status, expectedDeviceId);
        return status;
      },
    },
    "disabled",
    undefined,
    onProgress,
  );
}

async function waitForSerialWifiState(
  session: { requestStatus: () => Promise<UpsStatus> },
  expectedState: UpsStatus["network"]["state"],
  ssid?: string,
  onProgress?: (progress: WifiProvisioningProgress) => void,
): Promise<UpsStatus> {
  const deadline = Date.now() + 45_000;
  let lastNetwork: UpsStatus["network"] | null = null;
  while (Date.now() < deadline) {
    const status = await session.requestStatus();
    lastNetwork = status.network;
    onProgress?.(wifiProgressFromNetwork(status.network, expectedState, ssid));
    if (status.network.state === expectedState) return status;
    if (expectedState !== "disabled" && status.network.state === "error") {
      throw new Error(`wifi_connect_failed: ${status.network.last_error ?? "unknown"}`);
    }
    await new Promise((resolve) => window.setTimeout(resolve, 750));
  }
  throw new Error(
    `wifi_${expectedState}_timeout: last network state ${JSON.stringify(lastNetwork)}`,
  );
}

function wifiProgressFromNetwork(
  network: UpsStatus["network"],
  expectedState: UpsStatus["network"]["state"],
  ssid?: string,
): WifiProvisioningProgress {
  if (expectedState === "disabled") {
    return network.state === "disabled"
      ? {
          phase: "disabled",
          message: "WiFi credentials cleared and WiFi disconnected",
          network,
        }
      : {
          phase: "clearing",
          message: "Disconnecting WiFi and clearing runtime credentials",
          network,
        };
  }
  if (network.state === "connected") {
    return network.ipv4
      ? {
          phase: "connected",
          message: wifiConnectedMessage(ssid ?? "network", network),
          network,
        }
      : {
          phase: "ip",
          message: "WiFi link is up. Waiting for an IP address",
          network,
        };
  }
  if (network.state === "connecting") {
    return {
      phase: "connecting",
      message: ssid
        ? `Connecting to ${ssid} and waiting for an IP address`
        : "Connecting to WiFi and waiting for an IP address",
      network,
    };
  }
  return {
    phase: "starting",
    message: "Starting WiFi with the saved credentials",
    network,
  };
}

export function wifiConnectedMessage(
  ssid: string,
  network: { state: string; ipv4: string | null },
): string {
  return network.ipv4
    ? `WiFi connected to ${ssid} at ${network.ipv4}`
    : `WiFi connected to ${ssid}`;
}

export function wifiDisabledMessage(network: { state: string }): string {
  return network.state === "disabled"
    ? "WiFi credentials cleared and WiFi disconnected"
    : "WiFi credentials cleared";
}
