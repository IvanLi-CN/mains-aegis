import { useCallback } from "react";
import { scanDevdDevices, toErrorEnvelope } from "../../api/client";
import type { DeviceRecord } from "../../api/types";
import type { AddDeviceInput, AddDeviceResult, DeviceChannelTransport } from "../context";
import {
  devdLogicalDeviceId,
  isManageableDevdDevice,
  rememberedDevdChannel,
  rememberedHttpBaseUrls,
  unavailableChannelError,
} from "../registry-channels";
import type { DeviceOperationContext } from "../registry-core";
import type { ConnectionContext, DeviceConnections } from "./use-device-connections";
import type { UsbSerialConnections } from "./use-usb-serial";

async function connectKnownHttpChannel(
  addDevice: DeviceConnections["addDevice"],
  record: DeviceRecord,
  options: Pick<AddDeviceInput, "ignoreFirmwareMismatch">,
  operationContext: DeviceOperationContext,
): Promise<AddDeviceResult> {
  const baseUrls = rememberedHttpBaseUrls(record);
  if (baseUrls.length === 0) return unavailableChannelError("http");
  const rememberedHttp = record.target.rememberedChannels?.http;
  let lastResult: AddDeviceResult | null = null;
  for (const baseUrl of baseUrls) {
    const result = await addDevice(
      {
        target: baseUrl,
        alias: record.target.alias,
        location: record.target.location,
        ignoreFirmwareMismatch: options.ignoreFirmwareMismatch,
        rememberedHttpBaseUrl: baseUrl,
        rememberedHttpMdnsHost: rememberedHttp?.mdnsHost,
        rememberedHttpFallbackBaseUrl:
          baseUrl === rememberedHttp?.baseUrl
            ? rememberedHttp?.fallbackBaseUrl
            : rememberedHttp?.baseUrl,
      },
      operationContext,
    );
    if (result.ok) return result;
    lastResult = result;
  }
  return lastResult ?? unavailableChannelError("http");
}

async function connectKnownDevdChannel(
  addDevdDevice: DeviceConnections["addDevdDevice"],
  record: DeviceRecord,
  options: Pick<AddDeviceInput, "ignoreFirmwareMismatch">,
  operationContext: DeviceOperationContext,
): Promise<AddDeviceResult> {
  const devdChannel = rememberedDevdChannel(record);
  if (!devdChannel || devdChannel.baseUrl === undefined) return unavailableChannelError("devd");
  let devdDeviceId: string;
  try {
    const scan = await scanDevdDevices(devdChannel.baseUrl);
    const matches = scan.devices.filter(
      (device) =>
        isManageableDevdDevice(device) && devdLogicalDeviceId(device) === record.target.deviceId,
    );
    if (matches.length !== 1) return unavailableChannelError("devd");
    devdDeviceId = matches[0].id;
  } catch (error) {
    return { ok: false, error: toErrorEnvelope(error) };
  }
  return addDevdDevice(
    {
      target: devdChannel.baseUrl,
      devdDeviceId,
      alias: record.target.alias,
      location: record.target.location,
      ignoreFirmwareMismatch: options.ignoreFirmwareMismatch,
    },
    operationContext,
  );
}

type KnownChannelAdders = {
  addDevice: DeviceConnections["addDevice"];
  addDevdDevice: DeviceConnections["addDevdDevice"];
  connectUsbSerialDevice: UsbSerialConnections["connectUsbSerialDevice"];
};

export function useKnownChannelConnection(
  deps: ConnectionContext,
  adders: KnownChannelAdders,
): Pick<DeviceConnections, "connectKnownDeviceChannel"> {
  const { invalidateDeviceReads, records } = deps;
  const { addDevice, addDevdDevice, connectUsbSerialDevice } = adders;

  const connectKnownDeviceChannel = useCallback(
    async (
      deviceId: string,
      transport: DeviceChannelTransport,
      options: Pick<AddDeviceInput, "ignoreFirmwareMismatch"> = {},
    ): Promise<AddDeviceResult> => {
      const operationToken = invalidateDeviceReads(deviceId);
      const operationContext = { deviceId, token: operationToken };
      const record = records.find((candidate) => candidate.target.deviceId === deviceId);
      if (!record) {
        return {
          ok: false,
          error: {
            code: "device_not_found",
            message: "The selected device is no longer in the local registry",
            retryable: false,
            details: { deviceId },
          },
        };
      }
      if (transport === "http")
        return connectKnownHttpChannel(addDevice, record, options, operationContext);
      if (transport === "devd")
        return connectKnownDevdChannel(addDevdDevice, record, options, operationContext);
      return connectUsbSerialDevice(
        {
          alias: record.target.alias,
          location: record.target.location,
          ignoreFirmwareMismatch: options.ignoreFirmwareMismatch,
        },
        operationContext,
      );
    },
    [addDevice, addDevdDevice, connectUsbSerialDevice, invalidateDeviceReads, records],
  );

  return { connectKnownDeviceChannel };
}
