import { disconnectDevdDevice, listDevdDevices, releaseDevdWebLease } from "../api/client";
import type { DeviceRecord } from "../api/types";
import { devdLogicalDeviceId } from "./registry-channels";

export async function disconnectDevdSerialDevice(record: DeviceRecord): Promise<void> {
  const baseUrl =
    record.serial?.baseUrl ??
    record.target.rememberedChannels?.devd?.baseUrl ??
    record.target.baseUrl;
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
  const matches = devices.devices.filter(
    (device) =>
      device.transport !== "lan" && devdLogicalDeviceId(device) === record.target.deviceId,
  );
  if (matches.length > 1) throw new Error("No unique USB binding identifies the devd connection.");
  if (matches.length === 1) await disconnectDevdDevice(matches[0].id, baseUrl);
}

export function releaseDevdLeaseForRecord(record: DeviceRecord, keepalive = false): void {
  if (record.serial?.source !== "devd" || !record.serial.leaseId) return;
  void releaseDevdWebLease(record.serial.baseUrl ?? "", record.serial.leaseId, keepalive).catch(
    () => undefined,
  );
}
