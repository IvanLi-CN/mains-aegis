import { describe, expect, test } from "bun:test";
import type { DeviceRecord } from "../api/types";
import {
  canApplyDeviceRead,
  isDevdLeaseInvalidError,
  isDevdWriteAvailable,
  loadUsbProbeSettings,
  markClosedRuntimeUnavailableRecord,
  recoverReadRecord,
  rememberedHttpBaseUrls,
  resolveManualHttpChannelPersistence,
  sameDeviceRuntime,
  waitForPendingDevdLeaseRelease,
} from "./DeviceRegistry";
import { disconnectDevdSerialDevice } from "./registry-runtime";
import { wifiAssociationVerified } from "./registry-serial";
import { persistedTargetsForRecord } from "./registry-storage";

function defined<T>(value: T | null | undefined, what: string): T {
  if (value == null) throw new Error(`expected ${what}`);
  return value;
}

test("old and addressless WiFi snapshots cannot prove a new configuration was applied", () => {
  const network = { state: "connected", ipv4: "192.0.2.42" };
  expect(wifiAssociationVerified(network, 8)).toBe(false);
  expect(wifiAssociationVerified({ ...network, config_generation: 7 }, 8)).toBe(false);
  expect(wifiAssociationVerified({ ...network, config_generation: 8, ipv4: null }, 8)).toBe(false);
  expect(wifiAssociationVerified({ ...network, config_generation: 8 }, 8)).toBe(true);
});

test("a connected snapshot without a matching generation cannot verify a WiFi update", () => {
  expect(wifiAssociationVerified({ state: "connected", ipv4: "192.0.2.42" }, 8)).toBe(false);
  expect(
    wifiAssociationVerified({ state: "connected", ipv4: "192.0.2.42", config_generation: 7 }, 8),
  ).toBe(false);
});

describe("loadUsbProbeSettings", () => {
  test("skips get_settings for hello frames that do not advertise settings support", async () => {
    let called = false;
    const settings = await loadUsbProbeSettings(
      {
        capabilities: {
          status: true,
          structured_logs: true,
          settings: false,
          wifi_config: true,
          psk_echo: false,
        },
      },
      {
        async requestSettings() {
          called = true;
          throw new Error("should not be called");
        },
      },
    );

    expect(called).toBe(false);
    expect(settings).toBeNull();
  });
  test("falls back to defaults when an older firmware rejects get_settings", async () => {
    const settings = await loadUsbProbeSettings(
      {
        capabilities: {
          status: true,
          structured_logs: true,
          settings: true,
          wifi_config: true,
          psk_echo: false,
        },
      },
      {
        async requestSettings() {
          throw Object.assign(new Error("unsupported"), {
            envelope: {
              code: "unsupported_operation",
              message: "unsupported",
              retryable: false,
              details: null,
            },
          });
        },
      },
    );

    expect(settings).toBeNull();
  });
});

describe("resolveManualHttpChannelPersistence", () => {
  test("keeps a successfully probed IPv4 target as the saved base URL", () => {
    expect(
      resolveManualHttpChannelPersistence({
        baseUrl: "http://192.168.31.42",
        identityHostnameFqdn: "mains-aegis-a1b2c3.local",
        networkIpv4: "192.168.31.42",
      }),
    ).toEqual({
      savedBaseUrl: "http://192.168.31.42",
      rememberedHttpBaseUrl: "http://mains-aegis-a1b2c3.local",
      rememberedHttpMdnsHost: "mains-aegis-a1b2c3.local",
      rememberedHttpFallbackBaseUrl: "http://192.168.31.42",
    });
  });

  test("keeps a hostname target as both saved and remembered primary URL", () => {
    expect(
      resolveManualHttpChannelPersistence({
        baseUrl: "http://mains-aegis-a1b2c3.local",
        identityHostnameFqdn: "mains-aegis-a1b2c3.local",
        networkIpv4: "192.168.31.42",
      }),
    ).toEqual({
      savedBaseUrl: "http://mains-aegis-a1b2c3.local",
      rememberedHttpBaseUrl: "http://mains-aegis-a1b2c3.local",
      rememberedHttpMdnsHost: "mains-aegis-a1b2c3.local",
      rememberedHttpFallbackBaseUrl: "http://192.168.31.42",
    });
  });
});

describe("rememberedHttpBaseUrls", () => {
  test("keeps both the primary and fallback endpoints available to a read fence", () => {
    const record: DeviceRecord = {
      target: {
        deviceId: "mains-aegis-a1b2c3",
        baseUrl: "http://mains-aegis-a1b2c3.local",
        alias: "Bench A",
        location: "Lab",
        addedAt: "2026-06-07T00:00:00.000Z",
        transport: "http",
        preferredTransport: "http",
        rememberedChannels: {
          http: {
            baseUrl: "http://mains-aegis-a1b2c3.local",
            fallbackBaseUrl: "http://192.168.31.42",
            seenAt: "2026-06-07T00:00:00.000Z",
          },
        },
      },
      identity: null,
      network: null,
      settings: null,
      status: null,
      connectionState: "error",
      streamState: "error",
      error: null,
      errorSource: undefined,
      lastUpdated: "2026-06-07T00:00:00.000Z",
    };

    expect(rememberedHttpBaseUrls(record)).toEqual([
      "http://mains-aegis-a1b2c3.local",
      "http://192.168.31.42",
    ]);
  });
});

function devdRecoveryTarget(): DeviceRecord["target"] {
  return {
    deviceId: "mains-aegis-a1b2c3",
    baseUrl: "http://127.0.0.1:8765",
    alias: "Bench A",
    location: "Lab",
    addedAt: "2026-06-07T00:00:00.000Z",
    transport: "devd",
    preferredTransport: "devd",
  };
}

function httpRecoveryTarget(): DeviceRecord["target"] {
  return {
    deviceId: "mains-aegis-a1b2c3",
    baseUrl: "http://mains-aegis-a1b2c3.local",
    alias: "Bench A",
    location: "Lab",
    addedAt: "2026-06-07T00:00:00.000Z",
    transport: "http",
  };
}

function devdSerialState(
  overrides: Partial<NonNullable<DeviceRecord["serial"]>> = {},
): NonNullable<DeviceRecord["serial"]> {
  return {
    connected: false,
    source: "devd",
    baseUrl: "http://127.0.0.1:8765",
    protocol: "mains-aegis.cdc.v1",
    logs: [],
    trace: [],
    ...overrides,
  };
}

function readFailure(
  code: string,
  message: string,
  retryable: boolean,
): NonNullable<DeviceRecord["error"]> {
  return { code, message, retryable, details: null };
}

function recoveryRecord(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    target: devdRecoveryTarget(),
    identity: null,
    network: null,
    settings: null,
    status: null,
    connectionState: "error",
    streamState: "error",
    error: readFailure("http_503", "charge control unavailable", true),
    errorSource: "read",
    lastUpdated: "2026-06-07T00:00:00.000Z",
    ...overrides,
  };
}

describe("recoverReadRecord", () => {
  test("restores a devd record after a transient read failure", () => {
    const record = recoveryRecord({ serial: devdSerialState() });

    const recovered = recoverReadRecord(record, "devd");

    expect(recovered.connectionState).toBe("online");
    expect(recovered.streamState).toBe("polling");
    expect(recovered.error).toBeNull();
    expect(recovered.serial?.connected).toBe(false);
  });

  test("restores devd ownership when a live web lease remains attached", () => {
    const record = recoveryRecord({
      serial: devdSerialState({ leaseId: "lease-1" }),
    });

    const recovered = recoverReadRecord(record, "devd");

    expect(recovered.serial?.connected).toBe(true);
  });

  test("does not resurrect a devd record after its lease is invalidated", () => {
    const record = recoveryRecord({
      error: readFailure("web_session_expired", "lease expired", false),
      errorSource: "transport",
      serial: devdSerialState(),
    });

    expect(recoverReadRecord(record, "devd")).toBe(record);
  });

  test("keeps an active HTTP stream streaming after a read succeeds", () => {
    const record = recoveryRecord({
      target: httpRecoveryTarget(),
      error: readFailure("http_400", "invalid preview", false),
    });

    const recovered = recoverReadRecord(record, "http", true);

    expect(recovered.connectionState).toBe("online");
    expect(recovered.streamState).toBe("streaming");
    expect(recovered.error).toBeNull();
  });

  test("preserves an online command error while recovering transport state", () => {
    const record = recoveryRecord({
      target: httpRecoveryTarget(),
      connectionState: "online",
      streamState: "polling",
      error: readFailure("manual_charge_failed", "charge command rejected", false),
      errorSource: "command",
    });

    const recovered = recoverReadRecord(record, "http");

    expect(recovered.connectionState).toBe("online");
    expect(recovered.streamState).toBe("polling");
    expect(recovered.error).toEqual(record.error);
    expect(recovered.errorSource).toBe("command");
  });

  test("restores a preserved command error after a read error recovers", () => {
    const record = recoveryRecord({
      target: httpRecoveryTarget(),
      error: readFailure("http_503", "charge read unavailable", true),
      commandError: readFailure("manual_charge_failed", "charge command rejected", false),
    });

    const recovered = recoverReadRecord(record, "http");

    expect(recovered.error).toEqual(record.commandError);
    expect(recovered.errorSource).toBe("command");
  });
});

describe("canApplyDeviceRead", () => {
  const record: DeviceRecord = {
    target: {
      deviceId: "mains-aegis-a1b2c3",
      baseUrl: "http://mains-aegis-a1b2c3.local",
      alias: "Bench A",
      location: "Lab",
      addedAt: "2026-06-07T00:00:00.000Z",
      transport: "http",
    },
    identity: null,
    network: null,
    settings: null,
    status: null,
    connectionState: "online",
    streamState: "idle",
    error: null,
    lastUpdated: "2026-06-07T00:00:00.000Z",
  };

  test("rejects an older generation or a response from another channel", () => {
    const request = {
      deviceId: record.target.deviceId,
      transport: "http" as const,
      generation: 2,
    };

    expect(canApplyDeviceRead(record, request, 2)).toBe(true);
    expect(canApplyDeviceRead(record, { ...request, baseUrl: record.target.baseUrl }, 2)).toBe(
      true,
    );
    expect(canApplyDeviceRead(record, { ...request, baseUrl: "http://192.168.31.42" }, 2)).toBe(
      false,
    );
    expect(canApplyDeviceRead(record, request, 3)).toBe(false);
    expect(canApplyDeviceRead(record, { ...request, transport: "devd" }, 2)).toBe(false);
  });

  test("rejects a Web Serial response while the saved channel is devd", () => {
    const devdTarget = {
      ...record.target,
      transport: "devd" as const,
      rememberedChannels: {
        devd: { baseUrl: "", devdDeviceId: "usb-record", seenAt: "" },
      },
    };
    const devdRecord = {
      ...record,
      target: devdTarget,
      serial: {
        connected: true,
        source: "devd" as const,
        baseUrl: "",
        leaseId: "lease-current",
        protocol: "mains-aegis.cdc.v1",
        logs: [],
        trace: [],
      },
    };
    expect(
      canApplyDeviceRead(
        devdRecord,
        { deviceId: record.target.deviceId, transport: "serial", generation: 2 },
        2,
      ),
    ).toBe(false);
    expect(
      canApplyDeviceRead(
        devdRecord,
        { deviceId: record.target.deviceId, transport: "devd", generation: 2 },
        2,
      ),
    ).toBe(true);
  });

  test("accepts a response from a remembered fallback endpoint", () => {
    const recordWithFallback = {
      ...record,
      target: {
        ...record.target,
        rememberedChannels: {
          http: {
            baseUrl: record.target.baseUrl,
            fallbackBaseUrl: "http://192.168.31.42",
            seenAt: record.target.addedAt,
          },
        },
      },
    };
    expect(
      canApplyDeviceRead(
        recordWithFallback,
        {
          deviceId: record.target.deviceId,
          transport: "http",
          generation: 2,
          baseUrl: "http://192.168.31.42",
        },
        2,
      ),
    ).toBe(true);
  });
});

describe("isDevdWriteAvailable", () => {
  const baseRecord: DeviceRecord = {
    target: {
      deviceId: "mains-aegis-a1b2c3",
      baseUrl: "http://127.0.0.1:8765",
      alias: "Bench A",
      location: "Lab",
      addedAt: "2026-06-07T00:00:00.000Z",
      transport: "devd",
      preferredTransport: "devd",
      rememberedChannels: {
        devd: {
          baseUrl: "http://127.0.0.1:8765",
          seenAt: "2026-06-07T00:00:00.000Z",
          transport: "usb",
        },
      },
    },
    identity: null,
    network: null,
    settings: null,
    status: null,
    connectionState: "online",
    streamState: "polling",
    error: null,
    lastUpdated: "2026-06-07T00:00:00.000Z",
  };

  test("requires an active lease for USB-backed devd writes", () => {
    expect(
      isDevdWriteAvailable({
        ...baseRecord,
        serial: {
          source: "devd",
          baseUrl: "http://127.0.0.1:8765",
          connected: false,
          logs: [],
          trace: [],
        },
      }),
    ).toBe(false);
    expect(
      isDevdWriteAvailable({
        ...baseRecord,
        serial: {
          source: "devd",
          baseUrl: "http://127.0.0.1:8765",
          connected: true,
          leaseId: "lease-1",
          logs: [],
          trace: [],
        },
      }),
    ).toBe(true);
  });

  test("allows lease-less writes for devd LAN channels", () => {
    const rememberedChannels = defined(baseRecord.target.rememberedChannels, "remembered channels");
    const devdChannel = defined(rememberedChannels.devd, "remembered devd channel");
    expect(
      isDevdWriteAvailable({
        ...baseRecord,
        target: {
          ...baseRecord.target,
          rememberedChannels: {
            devd: {
              ...devdChannel,
              transport: "lan",
            },
          },
        },
      }),
    ).toBe(true);
  });
});

test("does not recover an unleased legacy devd record", () => {
  const record: DeviceRecord = {
    target: {
      deviceId: "mains-aegis-a1b2c3",
      baseUrl: "http://127.0.0.1:8765",
      alias: "Bench A",
      location: "Lab",
      addedAt: "2026-06-07T00:00:00.000Z",
      transport: "devd",
      rememberedChannels: {
        devd: {
          baseUrl: "http://127.0.0.1:8765",
          seenAt: "2026-06-07T00:00:00.000Z",
        },
      },
    },
    identity: null,
    network: null,
    settings: null,
    status: null,
    connectionState: "error",
    streamState: "error",
    error: null,
    errorSource: "read",
    lastUpdated: "2026-06-07T00:00:00.000Z",
    serial: {
      connected: false,
      source: "devd",
      baseUrl: "http://127.0.0.1:8765",
      protocol: "mains-aegis.cdc.v1",
      logs: [],
      trace: [],
    },
  };

  expect(recoverReadRecord(record, "devd")).toBe(record);
});

describe("sameDeviceRuntime", () => {
  const baseRecord: DeviceRecord = {
    target: {
      deviceId: "mains-aegis-a1b2c3",
      baseUrl: "http://mains-aegis-a1b2c3.local",
      alias: "Bench A",
      location: "Lab",
      addedAt: "2026-06-07T00:00:00.000Z",
      transport: "http",
    },
    identity: null,
    network: null,
    settings: null,
    status: null,
    connectionState: "online",
    streamState: "idle",
    error: null,
    lastUpdated: "2026-06-07T00:00:00.000Z",
  };

  test("retains a saved HTTP endpoint when the device is using Web Serial", () => {
    const http = "http://mains-aegis-a1b2c3.local";
    const record: DeviceRecord = {
      ...baseRecord,
      target: {
        ...baseRecord.target,
        baseUrl: "serial:mains-aegis-a1b2c3",
        transport: "serial",
        preferredTransport: "serial",
        rememberedChannels: {
          http: { baseUrl: http, seenAt: baseRecord.target.addedAt },
        },
      },
    };
    expect(persistedTargetsForRecord(record)).toEqual([
      { ...record.target, transport: "http", preferredTransport: "http", baseUrl: http },
    ]);
  });

  test("rejects a successor record before its stream effect installs", () => {
    expect(
      sameDeviceRuntime(
        { ...baseRecord, runtimeId: "successor" },
        { ...baseRecord, runtimeId: "previous" },
      ),
    ).toBe(false);
  });

  test("does not disconnect a new devd lease through an expired record's remembered binding", async () => {
    const serial: NonNullable<DeviceRecord["serial"]> = {
      connected: false,
      source: "devd",
      baseUrl: "http://fixture.invalid",
      protocol: "mains-aegis.cdc.v1",
      logs: [],
      trace: [],
    };
    const record: DeviceRecord = {
      ...baseRecord,
      serial,
      target: {
        ...baseRecord.target,
        transport: "devd",
        rememberedChannels: {
          devd: { baseUrl: "http://fixture.invalid", devdDeviceId: "physical-binding", seenAt: "" },
        },
      },
    };
    const requests: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request) => {
        requests.push(String(input));
        return Response.json({ released: true });
      },
      { preconnect: originalFetch.preconnect },
    );
    try {
      await disconnectDevdSerialDevice(record);
      expect(requests).toEqual([]);
      await disconnectDevdSerialDevice({ ...record, serial: { ...serial, leaseId: "old-lease" } });
      expect(requests).toHaveLength(1);
      expect(requests[0]).toContain("/old-lease");
      expect(requests[0]).not.toContain("/physical-binding");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("accepts the same runtime after state-only updates", () => {
    expect(
      sameDeviceRuntime(
        { ...baseRecord, runtimeId: "runtime-1", connectionState: "offline" },
        { ...baseRecord, runtimeId: "runtime-1" },
      ),
    ).toBe(true);
  });

  test("matches legacy devd records by lease identity", () => {
    const previous: DeviceRecord = {
      ...baseRecord,
      target: { ...baseRecord.target, transport: "devd" },
      serial: {
        connected: true,
        source: "devd",
        baseUrl: "http://127.0.0.1:8765",
        leaseId: "lease-1",
        protocol: "mains-aegis.cdc.v1",
        logs: [],
        trace: [],
      },
    };
    expect(
      sameDeviceRuntime(
        {
          ...previous,
          serial: { ...defined(previous.serial, "previous serial"), leaseId: "lease-2" },
        },
        previous,
      ),
    ).toBe(false);
  });
});

describe("markClosedRuntimeUnavailableRecord", () => {
  const previous: DeviceRecord = {
    target: {
      deviceId: "mains-aegis-a1b2c3",
      baseUrl: "http://mains-aegis-a1b2c3.local",
      alias: "Bench A",
      location: "Lab",
      addedAt: "2026-06-07T00:00:00.000Z",
      transport: "http",
    },
    runtimeId: "previous-runtime",
    identity: null,
    network: null,
    settings: null,
    status: null,
    connectionState: "online",
    streamState: "streaming",
    error: null,
    lastUpdated: "2026-06-07T00:00:00.000Z",
  };

  test("keeps a successor runtime untouched", () => {
    const successor = {
      ...previous,
      runtimeId: "successor-runtime",
      connectionState: "online" as const,
      streamState: "streaming" as const,
    };
    expect(markClosedRuntimeUnavailableRecord(successor, previous)).toBe(successor);
  });

  test("marks the closed runtime offline and disconnects devd leases", () => {
    const closed = {
      ...previous,
      runtimeId: "previous-runtime",
      target: { ...previous.target, transport: "devd" as const },
      serial: {
        connected: true,
        source: "devd" as const,
        baseUrl: "http://127.0.0.1:8765",
        leaseId: "lease-1",
        leaseExpiresAt: "2026-06-07T00:00:10.000Z",
        protocol: "mains-aegis.cdc.v1",
        logs: [],
        trace: [],
      },
    };
    const unavailable = markClosedRuntimeUnavailableRecord(closed, previous);
    expect(unavailable.connectionState).toBe("offline");
    expect(unavailable.streamState).toBe("error");
    expect(unavailable.error).toBeNull();
    expect(unavailable.serial?.connected).toBe(false);
    expect(unavailable.serial?.leaseId).toBeUndefined();
    expect(unavailable.serial?.leaseExpiresAt).toBeUndefined();
  });
});

describe("isDevdLeaseInvalidError", () => {
  test("identifies server responses that invalidate a cached web lease", () => {
    expect(
      isDevdLeaseInvalidError({
        code: "web_session_expired",
        message: "expired",
        retryable: false,
        details: null,
      }),
    ).toBe(true);
    expect(
      isDevdLeaseInvalidError({
        code: "web_session_required",
        message: "required",
        retryable: false,
        details: null,
      }),
    ).toBe(true);
    expect(
      isDevdLeaseInvalidError({
        code: "transport_error",
        message: "temporary failure",
        retryable: true,
        details: null,
      }),
    ).toBe(false);
  });
});

describe("waitForPendingDevdLeaseRelease", () => {
  test("waits for release before clearing the pending lease", async () => {
    let resolveRelease!: () => void;
    let releaseCalls = 0;
    const pendingLeases = new Map([
      [
        "mains-aegis-a1b2c3",
        {
          release: () => {
            releaseCalls += 1;
            return new Promise<void>((resolve) => {
              resolveRelease = resolve;
            });
          },
        },
      ],
    ]);

    const waiting = waitForPendingDevdLeaseRelease(pendingLeases, "mains-aegis-a1b2c3");
    await Promise.resolve();

    expect(releaseCalls).toBe(1);
    expect(pendingLeases.has("mains-aegis-a1b2c3")).toBe(true);

    resolveRelease();
    await waiting;

    expect(pendingLeases.has("mains-aegis-a1b2c3")).toBe(false);
  });

  test("keeps the pending lease when release fails", async () => {
    const pendingLeases = new Map([
      [
        "mains-aegis-a1b2c3",
        {
          release: () => Promise.reject(new Error("release failed")),
        },
      ],
    ]);

    await expect(
      waitForPendingDevdLeaseRelease(pendingLeases, "mains-aegis-a1b2c3"),
    ).rejects.toThrow("release failed");
    expect(pendingLeases.has("mains-aegis-a1b2c3")).toBe(true);
  });
});
