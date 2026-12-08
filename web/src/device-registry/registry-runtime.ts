import { disconnectDevdDevice, listDevdDevices, releaseDevdWebLease } from "../api/client";
import type { DeviceRecord } from "../api/types";
import { devdLogicalDeviceId } from "./registry-channels";

export async function disconnectDevdSerialDevice(record: DeviceRecord): Promise<void> {
  const baseUrl = record.serial?.baseUrl ?? "";
  if (record.serial?.leaseId) {
    await releaseDevdWebLease(baseUrl, record.serial.leaseId);
    return;
  }
  const rememberedDeviceId = record.target.rememberedChannels?.devd?.devdDeviceId;
  if (rememberedDeviceId) {
    await disconnectDevdDevice(rememberedDeviceId, baseUrl);
    return;
  }
  const devices = await listDevdDevices(baseUrl);
  const devdDevice = devices.devices.find(
    (device) => devdLogicalDeviceId(device) === record.target.deviceId,
  );
  if (!devdDevice) return;
  await disconnectDevdDevice(devdDevice.id, baseUrl);
}

export function releaseDevdLeaseForRecord(record: DeviceRecord, keepalive = false): void {
  if (record.serial?.source !== "devd" || !record.serial.leaseId) return;
  void releaseDevdWebLease(record.serial.baseUrl ?? "", record.serial.leaseId, keepalive).catch(
    () => undefined,
  );
}
