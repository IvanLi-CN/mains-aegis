import { useCallback } from "react";
import type { ActiveAlertsSnapshot } from "../../api/types";
import type { DeviceRegistryCore } from "../registry-core";

export type SerialAlerts = {
  getSerialAlerts: (deviceId: string) => Promise<ActiveAlertsSnapshot>;
  muteSerialAlert: (deviceId: string, alertId: string, instanceId: number) => Promise<void>;
};

export function useSerialAlerts(core: DeviceRegistryCore): SerialAlerts {
  const getSerialAlerts = useCallback(
    async (deviceId: string): Promise<ActiveAlertsSnapshot> => {
      const session = core.serialSessions.current.get(deviceId);
      if (!session) throw new Error("serial_session_unavailable: connect the USB device first");
      return session.requestAlerts();
    },
    [core],
  );

  const muteSerialAlert = useCallback(
    async (deviceId: string, alertId: string, instanceId: number): Promise<void> => {
      const session = core.serialSessions.current.get(deviceId);
      if (!session) throw new Error("serial_session_unavailable: connect the USB device first");
      await session.muteAlert(alertId, instanceId);
    },
    [core],
  );

  return { getSerialAlerts, muteSerialAlert };
}
