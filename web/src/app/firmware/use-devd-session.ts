import { useCallback, useState } from "react";
import { listDevdDevices } from "../../api/client";
import type { DevdDevice, DeviceRecord } from "../../api/types";

const NO_MATCH_MESSAGE =
  "No devd device identity matches the selected Firmware record. Reconnect the intended device from Connect.";
const SESSION_ERROR_MESSAGE = "Unable to read the current devd adapter session.";

export function useDevdSession(record: DeviceRecord) {
  const [currentDevdDevice, setCurrentDevdDevice] = useState<DevdDevice | null>(null);
  const [devdMessage, setDevdMessage] = useState<string | null>(null);
  const { transport, baseUrl, deviceId } = record.target;
  const bridgeDeviceId = record.target.rememberedChannels?.devd?.devdDeviceId;

  const resolveCurrentDevdDevice = useCallback(async (): Promise<DevdDevice | null> => {
    if (transport !== "devd") return null;
    try {
      const result = await listDevdDevices(baseUrl);
      const matches = result.devices.filter(
        (device) =>
          device.identity?.device_id === deviceId &&
          device.transport !== "lan" &&
          (!bridgeDeviceId || device.id === bridgeDeviceId),
      );
      const match = matches.length === 1 ? matches[0] : null;
      setCurrentDevdDevice(match);
      setDevdMessage(match ? null : NO_MATCH_MESSAGE);
      return match;
    } catch (error) {
      setCurrentDevdDevice(null);
      setDevdMessage(error instanceof Error ? error.message : SESSION_ERROR_MESSAGE);
      return null;
    }
  }, [transport, baseUrl, deviceId, bridgeDeviceId]);

  return { currentDevdDevice, devdMessage, resolveCurrentDevdDevice };
}
