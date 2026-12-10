import { releaseDevdWebLease } from "../api/client";
import type { DeviceRecord } from "../api/types";

export async function disconnectDevdSerialDevice(record: DeviceRecord): Promise<void> {
  const baseUrl =
    record.serial?.baseUrl ??
    record.target.rememberedChannels?.devd?.baseUrl ??
    record.target.baseUrl;
  await releaseDevdWebLease(baseUrl, leaseId);
}

export function releaseDevdLeaseForRecord(record: DeviceRecord, keepalive = false): void {
  if (record.serial?.source !== "devd" || !record.serial.leaseId) return;
  void releaseDevdWebLease(record.serial.baseUrl ?? "", record.serial.leaseId, keepalive).catch(
    () => undefined,
  );
}
