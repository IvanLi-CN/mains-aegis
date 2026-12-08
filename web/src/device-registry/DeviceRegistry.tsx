import { type ReactNode, useMemo } from "react";
import type { DemoSeed } from "../fixtures/mockDevices";
import { DeviceRegistryContext } from "./context";
import { useDemoMode } from "./hooks/use-demo-mode";
import { useDeviceConnections } from "./hooks/use-device-connections";
import { useDeviceReads } from "./hooks/use-device-reads";
import { useDeviceRuntime } from "./hooks/use-device-runtime";
import { usePowerCommands } from "./hooks/use-power-commands";
import {
  useDevdStreamsEffect,
  useHttpStreamsEffect,
  usePollingEffect,
  useRegistryPersistenceEffect,
  useRegistryTeardownEffects,
  useSeedSyncEffect,
} from "./hooks/use-registry-effects";
import { useRegistryState } from "./hooks/use-registry-state";
import { useSerialAlerts } from "./hooks/use-serial-alerts";
import { useUsbSerialConnections } from "./hooks/use-usb-serial";
import { useWifiCommands } from "./hooks/use-wifi-commands";

export {
  isDevdLeaseInvalidError,
  isDevdWriteAvailable,
  rememberedHttpBaseUrls,
  resolveManualHttpChannelPersistence,
} from "./registry-channels";
export { waitForPendingDevdLeaseRelease } from "./registry-core";
export type { DeviceReadRequest } from "./registry-records";
export {
  canApplyDeviceRead,
  markClosedRuntimeUnavailableRecord,
  recoverReadRecord,
  sameDeviceRuntime,
} from "./registry-records";
export { loadUsbProbeSettings } from "./registry-serial";

export function DeviceRegistryProvider({
  children,
  initialDemoSeed,
}: {
  children: ReactNode;
  initialDemoSeed?: DemoSeed;
}) {
  const { seedRef, demoSeed, setActiveDemoSeed, records, core } = useRegistryState(initialDemoSeed);
  const reads = useDeviceReads(core, records);
  const runtime = useDeviceRuntime(core, records, reads);
  const usbSerial = useUsbSerialConnections(core, records, reads, runtime);
  const connections = useDeviceConnections(core, records, reads, runtime, usbSerial);
  const wifi = useWifiCommands(core, records, reads);
  const power = usePowerCommands(core, records, reads);
  const alerts = useSerialAlerts(core);
  const demo = useDemoMode(core, records, seedRef, setActiveDemoSeed, reads.invalidateDeviceReads);

  useRegistryPersistenceEffect(demoSeed, records);
  useSeedSyncEffect(seedRef, initialDemoSeed, setActiveDemoSeed, core);
  usePollingEffect(core, reads.refreshDevice);
  useDevdStreamsEffect(core, records, demoSeed, reads);
  useHttpStreamsEffect(core, records, reads);
  useRegistryTeardownEffects(core, records);

  const {
    addDevice,
    addDevdDevice,
    confirmDevdCompanionLan,
    dismissDevdCompanionLan,
    connectKnownDeviceChannel,
    rememberDiscoveredChannels,
    attachMockUsbSerialDevice,
    stageDeviceRecord,
  } = connections;
  const { connectUsbSerialDevice, disconnectUsbSerialDevice, prepareWebSerialFlashPort } =
    usbSerial;
  const { sendWifiConfig, clearWifiConfig, setSerialLogLevel } = wifi;
  const {
    setManualChargePrefs,
    refreshChargeControlDetail,
    previewManualCharge,
    controlManualCharge,
    setAdvancedPower,
    resetAdvancedPower,
  } = power;
  const { getSerialAlerts, muteSerialAlert } = alerts;
  const { removeDevice } = runtime;
  const { refreshDevice } = reads;
  const { setDemoSeed, resetDemo } = demo;

  const value = useMemo(
    () => ({
      records,
      demoSeed,
      stageDeviceRecord,
      addDevice,
      addDevdDevice,
      confirmDevdCompanionLan,
      dismissDevdCompanionLan,
      connectUsbSerialDevice,
      connectKnownDeviceChannel,
      rememberDiscoveredChannels,
      prepareWebSerialFlashPort,
      attachMockUsbSerialDevice,
      disconnectUsbSerialDevice,
      sendWifiConfig,
      clearWifiConfig,
      setSerialLogLevel,
      setManualChargePrefs,
      refreshChargeControlDetail,
      previewManualCharge,
      controlManualCharge,
      setAdvancedPower,
      resetAdvancedPower,
      getSerialAlerts,
      muteSerialAlert,
      removeDevice,
      refreshDevice,
      setDemoSeed,
      resetDemo,
    }),
    [
      records,
      demoSeed,
      stageDeviceRecord,
      addDevice,
      addDevdDevice,
      confirmDevdCompanionLan,
      dismissDevdCompanionLan,
      connectUsbSerialDevice,
      connectKnownDeviceChannel,
      rememberDiscoveredChannels,
      prepareWebSerialFlashPort,
      attachMockUsbSerialDevice,
      disconnectUsbSerialDevice,
      sendWifiConfig,
      clearWifiConfig,
      setSerialLogLevel,
      setManualChargePrefs,
      refreshChargeControlDetail,
      previewManualCharge,
      controlManualCharge,
      setAdvancedPower,
      resetAdvancedPower,
      getSerialAlerts,
      muteSerialAlert,
      removeDevice,
      refreshDevice,
      setDemoSeed,
      resetDemo,
    ],
  );

  return <DeviceRegistryContext.Provider value={value}>{children}</DeviceRegistryContext.Provider>;
}
