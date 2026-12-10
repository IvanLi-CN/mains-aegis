import { getIdentity, normalizeBaseUrl } from "../api/client";
import type { DevdDevice, DeviceRecord, DeviceTarget, Identity } from "../api/types";
import type { WebSerialTransport } from "../serial/transport";
import type { AddDeviceResult, CommandResult, DeviceChannelTransport } from "./context";

export function resolveManualHttpChannelPersistence(input: {
  baseUrl: string;
  rememberedHttpBaseUrl?: string;
  rememberedHttpMdnsHost?: string;
  rememberedHttpFallbackBaseUrl?: string;
  identityHostnameFqdn?: string | null;
  networkIpv4?: string | null;
}) {
  const savedBaseUrl = normalizeBaseUrl(input.baseUrl);
  const rememberedHttpBaseUrl =
    normalizeBaseUrl(input.rememberedHttpBaseUrl?.trim() || input.identityHostnameFqdn || "") ||
    savedBaseUrl;
  const rememberedHttpFallbackBaseUrl =
    normalizeBaseUrl(
      input.rememberedHttpFallbackBaseUrl?.trim() || input.networkIpv4?.trim() || savedBaseUrl,
    ) || undefined;

  return {
    savedBaseUrl,
    rememberedHttpBaseUrl,
    rememberedHttpMdnsHost:
      input.rememberedHttpMdnsHost?.trim() || input.identityHostnameFqdn || "",
    rememberedHttpFallbackBaseUrl:
      rememberedHttpFallbackBaseUrl !== rememberedHttpBaseUrl
        ? rememberedHttpFallbackBaseUrl
        : undefined,
  };
}

export function isDevdLeaseInvalidError(error: DeviceRecord["error"]): boolean {
  return error?.code === "web_session_expired" || error?.code === "web_session_required";
}

export function isManageableDevdDevice(device: DevdDevice): boolean {
  if (device.transport === "native_serial") return Boolean(device.port_path);
  if (device.transport !== "lan") return false;
  return isMainsAegisLanDevice(device) && (device.lan_conflict_addresses?.length ?? 0) === 0;
}

export function devdLogicalDeviceId(device: DevdDevice): string | null {
  return device.binding?.logical_device_id ?? device.identity?.device_id ?? null;
}

function isMainsAegisLanDevice(device: DevdDevice): boolean {
  return device.transport === "lan" && device.identity?.firmware.protocol === "mains-aegis.cdc.v1";
}

export function devdLanBaseUrl(device: DevdDevice, identity: Identity | null): string | null {
  if (device.lan_conflict_addresses?.length) return null;
  const candidate =
    device.lan_address?.trim() ||
    identity?.network.ipv4?.trim() ||
    identity?.hostname_fqdn?.trim() ||
    identity?.hostname?.trim() ||
    "";
  return candidate ? normalizeBaseUrl(candidate) : null;
}

export function devdBaseUrlForRecord(record: DeviceRecord): string | null {
  if (record.serial?.source === "devd") return record.serial.baseUrl ?? "";
  if (record.target.transport === "devd") return record.target.baseUrl ?? "";
  if (record.target.rememberedChannels?.devd) return record.target.rememberedChannels.devd.baseUrl;
  return null;
}

export function devdDeviceIdForRecord(record: DeviceRecord): string | null {
  return record.target.rememberedChannels?.devd?.devdDeviceId ?? null;
}

export function devdLeaseIdForRecord(record: DeviceRecord): string | null {
  return record.serial?.source === "devd" ? (record.serial.leaseId ?? null) : null;
}

export function isDevdWriteAvailable(record: DeviceRecord): boolean {
  const devdChannel = record.target.rememberedChannels?.devd;
  if (devdChannel?.transport === "lan") return devdBaseUrlForRecord(record) !== null;
  return Boolean(
    record.serial?.source === "devd" && record.serial.connected && record.serial.leaseId,
  );
}

export function deviceControlScope(record: DeviceRecord): string {
  const { target, serial } = record;
  const { http, devd } = target.rememberedChannels ?? {};
  return JSON.stringify([
    target.deviceId,
    target.transport,
    target.preferredTransport,
    target.baseUrl,
    http?.baseUrl,
    http?.fallbackBaseUrl,
    devd?.baseUrl,
    devd?.devdDeviceId,
    devd?.transport,
    serial?.source,
    serial?.baseUrl,
    serial?.leaseId,
    serial?.connected,
    record.runtimeId,
    record.connectionState,
    record.identity?.firmware.build_id,
  ]);
}

export function rememberedHttpBaseUrl(record: DeviceRecord): string | null {
  return rememberedHttpBaseUrls(record)[0] ?? null;
}

export function rememberedHttpBaseUrls(record: DeviceRecord): string[] {
  const candidates = [
    record.target.rememberedChannels?.http?.baseUrl,
    record.target.rememberedChannels?.http?.fallbackBaseUrl,
    (record.target.transport ?? "http") === "http" ? record.target.baseUrl : null,
  ];
  const normalized: string[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const baseUrl = normalizeBaseUrl(candidate);
    if (!baseUrl || normalized.includes(baseUrl)) continue;
    normalized.push(baseUrl);
  }
  return normalized;
}

export function promoteRememberedHttpEndpoint(target: DeviceTarget, baseUrl: string): DeviceTarget {
  const http = target.rememberedChannels?.http;
  if (!http || http.baseUrl === baseUrl) return target;
  return {
    ...target,
    baseUrl,
    rememberedChannels: {
      ...target.rememberedChannels,
      http: {
        ...http,
        baseUrl,
        fallbackBaseUrl: http.baseUrl,
      },
    },
  };
}

export async function withRememberedHttpFallback<T>(
  record: DeviceRecord,
  operation: (baseUrl: string) => Promise<T>,
  options: {
    allowFallback?: boolean;
    beforeOperation?: () => boolean;
  } = {},
): Promise<{ value: T; baseUrl: string }> {
  const rememberedBaseUrls = rememberedHttpBaseUrls(record);
  const baseUrls =
    options.allowFallback === false ? rememberedBaseUrls.slice(0, 1) : rememberedBaseUrls;
  let lastError: unknown = null;
  const expectedDeviceId = record.identity?.device_id ?? record.target.deviceId;
  for (const baseUrl of baseUrls) {
    try {
      if (options.beforeOperation && !options.beforeOperation())
        throw new Error("HTTP operation was superseded before identity validation");
      const identity = await getIdentity(
        baseUrl,
        undefined,
        record.target.bridgeAuth ? { bridgeAuth: true } : undefined,
      );
      if (identity.device_id !== expectedDeviceId)
        throw new Error(`HTTP endpoint resolved to unexpected device ${identity.device_id}`);
      if (options.beforeOperation && !options.beforeOperation())
        throw new Error("HTTP operation was superseded after identity validation");
      return { value: await operation(baseUrl), baseUrl };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("No remembered HTTP channel is available");
}

export function rememberedDevdChannel(
  record: DeviceRecord,
): NonNullable<DeviceTarget["rememberedChannels"]>["devd"] | null {
  if (record.target.rememberedChannels?.devd) return record.target.rememberedChannels.devd;
  if (record.target.transport === "devd") {
    return {
      baseUrl: record.target.baseUrl,
      seenAt: record.target.addedAt,
    };
  }
  if (
    record.serial?.source === "devd" &&
    record.serial.baseUrl !== undefined &&
    record.serial.baseUrl !== null
  ) {
    return {
      baseUrl: record.serial.baseUrl,
      seenAt: record.lastUpdated ?? record.target.addedAt,
    };
  }
  return null;
}

function isTransportAvailable(
  record: DeviceRecord,
  transport: DeviceChannelTransport,
  sessions: Map<string, WebSerialTransport>,
): boolean {
  if (transport === "http") return Boolean(rememberedHttpBaseUrl(record));
  if (transport === "devd") return devdBaseUrlForRecord(record) !== null;
  if (record.serial?.source === "devd") return false;
  return record.serial?.connected === true || sessions.has(record.target.deviceId);
}

export function resolvePreferredTransport(
  record: DeviceRecord,
  sessions: Map<string, WebSerialTransport>,
): DeviceChannelTransport {
  const preferred = record.target.preferredTransport;
  if (preferred && isTransportAvailable(record, preferred, sessions)) return preferred;
  if (isTransportAvailable(record, "devd", sessions)) return "devd";
  if (isTransportAvailable(record, "http", sessions)) return "http";
  return "serial";
}

export function mergeRememberedChannels(
  existing: DeviceTarget["rememberedChannels"],
  incoming:
    | DeviceTarget["rememberedChannels"]
    | Partial<NonNullable<DeviceTarget["rememberedChannels"]>>
    | undefined,
): DeviceTarget["rememberedChannels"] {
  if (!existing && !incoming) return undefined;
  return {
    http: mergeRememberedHttpChannel(existing?.http, incoming?.http),
    devd: incoming?.devd ?? existing?.devd,
    serial: incoming?.serial ?? existing?.serial,
  };
}

function mergeRememberedHttpChannel(
  existing: NonNullable<NonNullable<DeviceTarget["rememberedChannels"]>["http"]> | undefined,
  incoming: NonNullable<NonNullable<DeviceTarget["rememberedChannels"]>["http"]> | undefined,
) {
  if (!existing) return incoming;
  if (!incoming) return existing;
  const preserveConfirmedBaseUrl = Boolean(existing.mdnsHost) && !incoming.mdnsHost;
  return {
    baseUrl: preserveConfirmedBaseUrl ? existing.baseUrl : (incoming.baseUrl ?? existing.baseUrl),
    fallbackBaseUrl: incoming.fallbackBaseUrl ?? existing.fallbackBaseUrl,
    seenAt: incoming.seenAt ?? existing.seenAt,
    source: incoming.source ?? existing.source,
    mdnsHost: incoming.mdnsHost ?? existing.mdnsHost,
  };
}

export function hydrateRememberedChannels(target: DeviceTarget): DeviceTarget {
  const rememberedChannels = mergeRememberedChannels(
    target.rememberedChannels,
    target.transport === "devd"
      ? target.rememberedChannels?.devd
        ? undefined
        : {
            devd: {
              baseUrl: target.baseUrl,
              seenAt: target.addedAt,
            },
          }
      : target.transport === "http" || target.transport === undefined
        ? {
            http: {
              baseUrl: target.baseUrl,
              seenAt: target.addedAt,
              mdnsHost: target.rememberedChannels?.http?.mdnsHost,
            },
          }
        : {
            serial: {
              seenAt: target.addedAt,
            },
          },
  );
  return {
    ...target,
    rememberedChannels,
  };
}

export function unavailableChannelError(transport: DeviceChannelTransport): AddDeviceResult {
  return {
    ok: false,
    error: {
      code: `${transport}_channel_unavailable`,
      message: unavailableChannelMessage(transport),
      retryable: true,
      details: { transport },
    },
  };
}

export function unavailableCommandChannel(transport: DeviceChannelTransport): CommandResult {
  return {
    ok: false,
    error: {
      code: `${transport}_channel_unavailable`,
      message: unavailableChannelMessage(transport),
      retryable: true,
      details: { transport },
    },
  };
}

function unavailableChannelMessage(transport: DeviceChannelTransport): string {
  if (transport === "devd")
    return "No remembered mains-aegis-devd USB channel is available for this device";
  if (transport === "http") return "No remembered LAN HTTP channel is available for this device";
  return "No remembered Web Serial channel is available for this device";
}
