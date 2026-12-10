import {
  assertStatusDeviceIdentity,
  getStatus,
  isTransportErrorEnvelope,
  toErrorEnvelope,
} from "../api/client";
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
  if (hello.capabilities?.settings !== true) return null;
  try {
    return await transport.requestSettings();
  } catch (error) {
    if (errorFromSerialFailure(error).code === "unsupported_operation") return null;
    throw error;
  }
}

export async function waitForSerialWifiConnected(
  session: Pick<WebSerialTransport, "requestStatus">,
  ssid: string,
  isCurrent: () => boolean,
  onProgress?: (progress: WifiProvisioningProgress) => void,
  configGeneration?: number,
): Promise<UpsStatus> {
  return waitForSerialWifiState(
    session,
    "connected",
    isCurrent,
    ssid,
    onProgress,
    configGeneration,
  );
}

export async function waitForSerialWifiDisabled(
  session: Pick<WebSerialTransport, "requestStatus">,
  isCurrent: () => boolean,
  onProgress?: (progress: WifiProvisioningProgress) => void,
): Promise<UpsStatus> {
  return waitForSerialWifiState(session, "disabled", isCurrent, undefined, onProgress);
}

export async function waitForHttpWifiConnected(
  baseUrl: string,
  ssid: string,
  expectedDeviceId: string,
  isCurrent: () => boolean,
  onProgress?: (progress: WifiProvisioningProgress) => void,
  configGeneration?: number,
): Promise<UpsStatus> {
  return waitForSerialWifiState(
    {
      requestStatus: async (timeoutMs) => {
        const status = await getStatus(baseUrl, undefined, { timeoutMs });
        assertStatusDeviceIdentity(status, expectedDeviceId);
        return status;
      },
    },
    "connected",
    isCurrent,
    ssid,
    onProgress,
    configGeneration,
  );
}

export function wifiAssociationVerified(
  network: { state: string; ipv4: string | null; config_generation?: number | null },
  generation: number,
): boolean {
  return (
    network.state === "connected" && !!network.ipv4 && network.config_generation === generation
  );
}

function checkWifiState(
  network: UpsStatus["network"],
  expectedState: UpsStatus["network"]["state"],
  configGeneration: number | undefined,
  ssid: string | undefined,
  onProgress: ((progress: WifiProvisioningProgress) => void) | undefined,
): boolean {
  const sameConfig =
    configGeneration !== undefined && configGeneration === network.config_generation;
  if (sameConfig) onProgress?.(wifiProgressFromNetwork(network, expectedState, ssid));
  if (expectedState === "disabled") return sameConfig && network.state === "disabled";
  if (sameConfig && network.state === "error")
    throw new Error(`wifi_connect_failed: ${network.last_error ?? "unknown"}`);
  return configGeneration !== undefined && wifiAssociationVerified(network, configGeneration);
}

async function waitForSerialWifiState(
  session: Pick<WebSerialTransport, "requestStatus">,
  expectedState: UpsStatus["network"]["state"],
  isCurrent: () => boolean,
  ssid?: string,
  onProgress?: (progress: WifiProvisioningProgress) => void,
  configGeneration?: number,
): Promise<UpsStatus> {
  const deadline = Date.now() + 45_000;
  let lastNetwork: UpsStatus["network"] | null = null;
  for (let remaining = deadline - Date.now(); remaining > 0; remaining = deadline - Date.now()) {
    if (!isCurrent()) throw new Error("WiFi verification was superseded");
    const status = await session.requestStatus(Math.min(remaining, 2_000)).catch((error) => {
      const envelope = toErrorEnvelope(error);
      if (!envelope.retryable || !isTransportErrorEnvelope(envelope)) throw error;
      return null;
    });
    if (!isCurrent()) throw new Error("WiFi verification was superseded");
    if (status) {
      lastNetwork = status.network;
      if (checkWifiState(status.network, expectedState, configGeneration, ssid, onProgress))
        return status;
    }
    const pause = Math.min(750, deadline - Date.now());
    if (pause > 0) await new Promise((resolve) => window.setTimeout(resolve, pause));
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
