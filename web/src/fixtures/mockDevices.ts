import {
  buildAdvancedPowerCapabilities,
  buildAdvancedPowerDefaults,
} from "../api/runtimeModeProfiles";
import type {
  DeviceRecord,
  DeviceSettings,
  DeviceTarget,
  Identity,
  NetworkSummary,
  SerialLogEntry,
  SerialTraceEntry,
  UpsStatus,
} from "../api/types";
import {
  type MockSerialTraceContext,
  usbSerialIgnoredConsoleTrace,
  usbSerialRawTelemetryTrace,
  usbSerialSettingsRequestTrace,
  usbSerialSettingsResponseTrace,
  usbSerialStatusPollRequestTrace,
  usbSerialStatusPollResponseTrace,
  usbSerialStatusSampleTrace,
  usbSerialTelemetryLogTrace,
} from "./mockUsbTraceSamples";

type MockDefinition = {
  target: DeviceTarget;
  identity: Identity;
  network: NetworkSummary;
  status: UpsStatus;
  connectionState: DeviceRecord["connectionState"];
};

export type DemoSeed =
  | "default"
  | "dual"
  | "empty"
  | "offline"
  | "large"
  | "usb"
  | "power-headroom"
  | "power-watch"
  | "power-limited"
  | "power-cooldown"
  | "balance-idle";
export type StoredTargetPreset = "lan-companion-confirmed" | "lan-companion-bind-target";

export const demoSeedIds: DemoSeed[] = [
  "default",
  "dual",
  "empty",
  "offline",
  "large",
  "usb",
  "power-headroom",
  "power-watch",
  "power-limited",
  "power-cooldown",
  "balance-idle",
];
const now = "2026-04-28T00:00:00.000Z";

function identity(
  deviceId: string,
  shortId: string,
  state: NetworkSummary["state"],
  ipv4: string | null,
): Identity {
  const network: NetworkSummary = {
    device_id: deviceId,
    hostname: deviceId,
    hostname_fqdn: `${deviceId}.local`,
    state,
    ipv4,
    gateway: ipv4 ? "192.168.31.1" : null,
    dns: ipv4 ? "1.1.1.1" : null,
    is_static: false,
    last_error: state === "error" ? "link_lost" : null,
    rssi_dbm: ipv4 ? -54 : null,
  };

  return {
    device_id: deviceId,
    hostname: deviceId,
    hostname_fqdn: `${deviceId}.local`,
    short_id: shortId,
    role: "ups",
    api_version: "v1",
    firmware: {
      package_version: "0.1.0",
      build_profile: "dev",
      build_id: `${shortId}-clean-demo`,
      git_sha: "fea0b19",
      src_hash: shortId,
      git_dirty: "clean",
      protocol: "mains-aegis.cdc.v1",
    },
    network,
    capabilities: {
      sse: true,
      mdns: true,
      dns_sd: true,
      write_controls: false,
    },
    hardware_capabilities: {
      output_profile: "19v",
      rated_vout_mv: 19000,
    },
  };
}

function status(
  mode: UpsStatus["mode"],
  soc: number | null,
  overrides: Partial<Omit<UpsStatus, "battery">> & { battery?: Partial<UpsStatus["battery"]> } = {},
): UpsStatus {
  return {
    mode,
    input: inputFixture(mode === "backup"),
    output: outputFixture(mode === "fault"),
    charger: chargerFixture(mode === "backup", mode === "fault"),
    charge_control: chargeControlFixture(mode === "backup"),
    thermal: {
      tmp_a_state: "ok",
      tmp_a_c: 39,
      tmp_b_state: "ok",
      tmp_b_c: 37,
    },
    network: {
      state: "connected",
      ipv4: "192.168.31.42",
      last_error: null,
    },
    ...overrides,
    battery: { ...batteryFixture(mode === "backup", mode === "fault", soc), ...overrides.battery },
  };
}

function inputFixture(backup: boolean): UpsStatus["input"] {
  const vbusMv = backup ? 0 : 19240;
  const ibusMa = backup ? 0 : 1180;
  return {
    source: "dcin",
    mains_present: !backup,
    input_vbus_mv: vbusMv,
    input_ibus_ma: ibusMa,
    pre_tps_vin_mv: vbusMv,
    vin_vbus_mv: vbusMv,
    vin_iin_ma: ibusMa,
    tps_total_iout_ma: backup ? 0 : 42,
    tps_limit_threshold_ma: 100,
    pressure_state: "headroom",
    pressure_score_pct: 8,
    pressure_reason: "none",
    vin_baseline_mv: backup ? 0 : 19400,
    vin_drop_mv: backup ? 0 : 120,
  };
}

function outputFixture(fault: boolean): UpsStatus["output"] {
  return {
    requested: "both",
    active: fault ? "none" : "both",
    recoverable: fault ? "none" : "both",
    gate_reason: fault ? "battery_protection" : "none",
    out_a: {
      state: fault ? "fault" : "ok",
      enabled: !fault,
      vbus_mv: fault ? 0 : 19020,
      iout_ma: fault ? 0 : 430,
    },
    out_b: {
      state: fault ? "hold" : "ok",
      enabled: !fault,
      vbus_mv: fault ? 0 : 19010,
      iout_ma: fault ? 0 : 220,
    },
  };
}

function chargerFixture(backup: boolean, fault: boolean): UpsStatus["charger"] {
  return {
    state: backup ? "idle" : "ok",
    allow_charge: !backup && !fault,
    ichg_ma: backup ? 0 : 520,
    ibat_ma: backup ? -260 : 510,
    vbat_present: true,
    policy_target_ichg_ma: backup ? 0 : 500,
    limit_active: false,
    limit_reason: "none",
    limit_detail: "none",
    limit_threshold_ma: 100,
    detail_status: backup ? "WAIT" : "CHG500",
  };
}

function chargeControlFixture(backup: boolean): UpsStatus["charge_control"] {
  return {
    mode: "auto",
    manual_active: false,
    takeover: false,
    stop_inhibit: false,
    last_stop_reason: null,
    requested_power_path: "auto",
    bound_power_path: backup ? null : "dcin",
    start_state: "idle",
    output_power_w10: backup ? 0 : 4,
    power_telemetry_fresh: true,
  };
}

function batteryFixture(backup: boolean, fault: boolean, soc: number | null): UpsStatus["battery"] {
  const hasBattery = soc !== null;
  const packMv = hasBattery ? 15260 : null;
  const fullCapacityMah = hasBattery ? 5000 : null;
  const remainingCapacityMah = soc !== null ? Math.round((soc / 100) * 5000) : null;
  const energyMwh =
    remainingCapacityMah !== null && packMv !== null
      ? Math.round((remainingCapacityMah * packMv) / 1000)
      : null;
  const fullCapacityMwh =
    fullCapacityMah !== null && packMv !== null
      ? Math.round((fullCapacityMah * packMv) / 1000)
      : null;
  return {
    state: hasBattery && soc < 25 ? "warning" : "ok",
    pack_mv: packMv,
    current_ma: backup ? -380 : 180,
    soc_pct: soc,
    cell_temp_c: hasBattery
      ? backup
        ? [34, 35, 34, 36]
        : [32, 33, 32, 34]
      : [null, null, null, null],
    remaining_capacity_mah: remainingCapacityMah,
    full_charge_capacity_mah: fullCapacityMah,
    energy_mwh: energyMwh,
    full_capacity_mwh: fullCapacityMwh,
    cell_mv: hasBattery ? [3812, 3817, 3809, 3822] : [null, null, null, null],
    cell_delta_mv: hasBattery ? 13 : null,
    balance_enabled: hasBattery,
    balance_cfg_match: true,
    balance_active: hasBattery,
    balance_mask: hasBattery ? 0b1010 : null,
    balance_cell: null,
    balance_min_start_delta_mv: 3,
    no_battery: false,
    discharge_ready: !fault,
    charge_fet_on: !backup && !fault,
    discharge_fet_on: !fault,
    precharge_fet_on: false,
    issue_detail: null,
    recovery_pending: false,
    last_result: null,
  };
}

function powerStatusVariant(
  pressureState: NonNullable<UpsStatus["input"]["pressure_state"]>,
  pressureScorePct: number,
  pressureReason: NonNullable<UpsStatus["input"]["pressure_reason"]>,
  detailStatus: NonNullable<UpsStatus["charger"]["detail_status"]>,
  limitReason: NonNullable<UpsStatus["charger"]["limit_reason"]>,
  policyTargetIchgMa: number,
  chargerIchgMa: number,
  vinVbusMv: number,
  vinBaselineMv: number,
  tpsTotalIoutMa: number,
): UpsStatus {
  const vinDropMv = Math.max(0, vinBaselineMv - vinVbusMv);
  const limitActive = limitReason !== "none";
  const inputMa = pressureInputCurrentMa(pressureState);
  return status("standby", 67, {
    input: {
      source: "dcin",
      mains_present: true,
      input_vbus_mv: vinVbusMv,
      input_ibus_ma: inputMa,
      pre_tps_vin_mv: vinVbusMv,
      vin_vbus_mv: vinVbusMv,
      vin_iin_ma: inputMa,
      tps_total_iout_ma: tpsTotalIoutMa,
      tps_limit_threshold_ma: 100,
      pressure_state: pressureState,
      pressure_score_pct: pressureScorePct,
      pressure_reason: pressureReason,
      vin_baseline_mv: vinBaselineMv,
      vin_drop_mv: vinDropMv,
    },
    charger: {
      state: policyTargetIchgMa > 0 ? "ok" : "idle",
      allow_charge: pressureState !== "cooldown",
      ichg_ma: chargerIchgMa,
      ibat_ma: policyTargetIchgMa > 0 ? chargerIchgMa : 0,
      vbat_present: true,
      policy_target_ichg_ma: policyTargetIchgMa,
      limit_active: limitActive,
      limit_reason: limitReason,
      limit_detail: limitDetailFor(limitReason, pressureReason),
      limit_threshold_ma: 100,
      detail_status: detailStatus,
    },
  });
}

function pressureInputCurrentMa(
  pressureState: NonNullable<UpsStatus["input"]["pressure_state"]>,
): number {
  if (pressureState === "limited") return 3280;
  if (pressureState === "cooldown") return 3020;
  return 1260;
}

function limitDetailFor(
  limitReason: NonNullable<UpsStatus["charger"]["limit_reason"]>,
  pressureReason: NonNullable<UpsStatus["input"]["pressure_reason"]>,
): string {
  if (limitReason === "pressure_tps_output_current") return "tps_output_current_over_limit";
  if (limitReason === "cooldown_retry_wait" && pressureReason === "tps_output_current")
    return "tps_output_current_cooldown";
  return "none";
}

export const mockDefinitions: MockDefinition[] = [
  {
    target: {
      deviceId: "mains-aegis-a1b2c3",
      baseUrl: "mock:lab-standby",
      alias: "Lab rack A",
      location: "Bench 1",
      addedAt: now,
      mock: true,
    },
    identity: identity("mains-aegis-a1b2c3", "a1b2c3", "connected", "192.168.31.42"),
    network: identity("mains-aegis-a1b2c3", "a1b2c3", "connected", "192.168.31.42").network,
    status: status("standby", 67),
    connectionState: "online",
  },
  {
    target: {
      deviceId: "mains-aegis-b4c5d6",
      baseUrl: "mock:lab-assist",
      alias: "NAS shelf UPS",
      location: "Rack 2U",
      addedAt: now,
      mock: true,
    },
    identity: identity("mains-aegis-b4c5d6", "b4c5d6", "connected", "192.168.31.43"),
    network: identity("mains-aegis-b4c5d6", "b4c5d6", "connected", "192.168.31.43").network,
    status: status("assist", 54, {
      charger: { state: "ok", allow_charge: true, ichg_ma: 480, ibat_ma: 120, vbat_present: true },
    }),
    connectionState: "online",
  },
  {
    target: {
      deviceId: "mains-aegis-c7d8e9",
      baseUrl: "mock:backup",
      alias: "Router backup",
      location: "Network closet",
      addedAt: now,
      mock: true,
    },
    identity: identity("mains-aegis-c7d8e9", "c7d8e9", "connected", "192.168.31.44"),
    network: identity("mains-aegis-c7d8e9", "c7d8e9", "connected", "192.168.31.44").network,
    status: status("backup", 41),
    connectionState: "online",
  },
  {
    target: {
      deviceId: "mains-aegis-d1e2f3",
      baseUrl: "mock:warning",
      alias: "Printer shelf",
      location: "Studio",
      addedAt: now,
      mock: true,
    },
    identity: identity("mains-aegis-d1e2f3", "d1e2f3", "connected", "192.168.31.45"),
    network: identity("mains-aegis-d1e2f3", "d1e2f3", "connected", "192.168.31.45").network,
    status: status("standby", 18, {
      battery: {
        state: "warning",
        current_ma: 90,
        soc_pct: 18,
        cell_temp_c: [29, 30, 29, 31],
        no_battery: false,
        discharge_ready: true,
        issue_detail: "low_soc",
        recovery_pending: false,
        last_result: null,
      },
    }),
    connectionState: "online",
  },
  {
    target: {
      deviceId: "mains-aegis-e4f5a6",
      baseUrl: "mock:critical",
      alias: "Storage bay",
      location: "Bench 3",
      addedAt: now,
      mock: true,
    },
    identity: identity("mains-aegis-e4f5a6", "e4f5a6", "connected", "192.168.31.46"),
    network: identity("mains-aegis-e4f5a6", "e4f5a6", "connected", "192.168.31.46").network,
    status: status("fault", 33, {
      battery: {
        state: "fault",
        current_ma: 0,
        soc_pct: 33,
        cell_temp_c: [44, 45, 43, 46],
        no_battery: false,
        discharge_ready: false,
        issue_detail: "battery_protection",
        recovery_pending: true,
        last_result: "bms_discharge_blocked",
      },
      thermal: {
        tmp_a_state: "hot",
        tmp_a_c: 71,
        tmp_b_state: "warm",
        tmp_b_c: 58,
      },
    }),
    connectionState: "error",
  },
  {
    target: {
      deviceId: "mains-aegis-f7a8b9",
      baseUrl: "mock:offline",
      alias: "Spare pack",
      location: "Shelf",
      addedAt: now,
      mock: true,
    },
    identity: identity("mains-aegis-f7a8b9", "f7a8b9", "error", null),
    network: identity("mains-aegis-f7a8b9", "f7a8b9", "error", null).network,
    status: status("off", null, {
      network: { state: "error", ipv4: null, last_error: "link_lost" },
    }),
    connectionState: "offline",
  },
];

const powerMockDefinitions: MockDefinition[] = [
  {
    ...mockDefinitions[0],
    target: { ...mockDefinitions[0].target, baseUrl: "mock:power-headroom" },
    status: powerStatusVariant(
      "headroom",
      8,
      "none",
      "CHG500",
      "none",
      500,
      500,
      19_420,
      19_480,
      42,
    ),
  },
  {
    ...mockDefinitions[0],
    target: { ...mockDefinitions[0].target, baseUrl: "mock:power-watch" },
    status: powerStatusVariant(
      "watch",
      36,
      "vin_drop_watch",
      "HOLD10",
      "recovery_hold",
      300,
      300,
      18_880,
      19_480,
      68,
    ),
  },
  {
    ...mockDefinitions[0],
    target: { ...mockDefinitions[0].target, baseUrl: "mock:power-limited" },
    status: powerStatusVariant(
      "limited",
      84,
      "tps_output_current",
      "WAIT",
      "pressure_tps_output_current",
      0,
      0,
      19_160,
      19_480,
      128,
    ),
  },
  {
    ...mockDefinitions[0],
    target: { ...mockDefinitions[0].target, baseUrl: "mock:power-cooldown" },
    status: powerStatusVariant(
      "cooldown",
      100,
      "tps_output_current",
      "WAIT30",
      "cooldown_retry_wait",
      0,
      0,
      18_480,
      19_480,
      116,
    ),
  },
];

const largeLocations = [
  "Bench 1",
  "Bench 2",
  "Rack 2U",
  "Network closet",
  "Storage bay",
  "Studio",
  "Shelf",
  "Lab cart",
];
const largeAliases = [
  "Lab rack A",
  "NAS shelf UPS",
  "Router backup",
  "Printer shelf",
  "Storage bay",
  "Spare pack",
  "Camera bridge",
  "Switch stack",
  "Build bench",
  "Instrument rail",
  "Server shelf",
  "Door controller",
  "Fiber closet",
  "Studio lights",
  "QA cart",
  "Reception AP",
  "Cold aisle",
  "Long hostname UPS for wrapping validation",
];

const largeModes: Array<UpsStatus["mode"]> = [
  "standby",
  "assist",
  "backup",
  "standby",
  "fault",
  "off",
];

const largeMockDefinitions: MockDefinition[] = largeAliases.map(largeMockDefinition);

function largeMockDefinition(alias: string, index: number): MockDefinition {
  const n = index + 1;
  const shortId = `l${String(n).padStart(5, "0")}`;
  const deviceId = `mains-aegis-${shortId}`;
  const mode = largeModes[index % largeModes.length];
  const isOffline = mode === "off" || index % 11 === 8;
  const isFault = mode === "fault";
  const soc = isOffline ? null : Math.max(9, 82 - index * 4);
  const network = identity(
    deviceId,
    shortId,
    isOffline ? "error" : "connected",
    isOffline ? null : `192.168.31.${60 + n}`,
  ).network;
  return {
    target: {
      deviceId,
      baseUrl: `mock:large-${String(n).padStart(2, "0")}`,
      alias,
      location: largeLocations[index % largeLocations.length],
      addedAt: now,
      mock: true,
    },
    identity: identity(
      deviceId,
      shortId,
      isOffline ? "error" : "connected",
      isOffline ? null : `192.168.31.${60 + n}`,
    ),
    network,
    status: status(mode, soc, {
      network: {
        state: isOffline ? "error" : "connected",
        ipv4: network.ipv4,
        last_error: isOffline ? "link_lost" : null,
      },
      battery: {
        state: largeBatteryState(isFault, isOffline, soc),
        pack_mv: soc === null ? null : 15100 - index * 32,
        current_ma: mode === "backup" ? -320 : isOffline ? null : 160,
        soc_pct: soc,
        cell_temp_c: soc === null || isOffline ? [null, null, null, null] : [30, 31, 30, 32],
        no_battery: isOffline,
        discharge_ready: !isFault && !isOffline,
        issue_detail: isFault ? "battery_protection" : soc !== null && soc < 25 ? "low_soc" : null,
        recovery_pending: isFault,
        last_result: isFault ? "bms_discharge_blocked" : null,
      },
    }),
    connectionState: isOffline ? "offline" : isFault ? "error" : "online",
  };
}

function largeBatteryState(
  isFault: boolean,
  isOffline: boolean,
  soc: number | null,
): UpsStatus["battery"]["state"] {
  if (isFault) return "fault";
  if (soc !== null && soc < 25) return "warning";
  if (isOffline) return "missing";
  return "ok";
}

export const mockTargets = mockDefinitions.map((definition) => definition.target);

export function isDemoSeed(value: string | null | undefined): value is DemoSeed {
  return demoSeedIds.includes(value as DemoSeed);
}

export function makeMockRecords(seed: DemoSeed = "default"): DeviceRecord[] {
  if (seed === "empty") return [];
  if (seed === "usb") {
    return [
      makeMockUsbSerialRecord(),
      makeMockDevdRecord({ baseUrl: "mock:usb", bound: false }),
      makeMockDevdRecord({ baseUrl: "mock:devd", bound: true }),
    ];
  }
  if (seed === "dual") {
    const records = mockDefinitions.map((definition) => recordFromDefinition(definition));
    const first = records[0];
    const usb = makeMockUsbSerialRecord({ deviceId: first.target.deviceId });
    return [
      {
        ...first,
        target: {
          ...first.target,
          serialProtocol: usb.target.serialProtocol,
        },
        streamState: "streaming",
        serial: usb.serial,
      },
      ...records.slice(1),
    ];
  }
  if (seed === "large")
    return largeMockDefinitions.map((definition) => recordFromDefinition(definition));
  if (seed === "power-headroom") {
    return [
      recordFromDefinition(powerMockDefinitions[0]),
      ...mockDefinitions.slice(1).map((definition) => recordFromDefinition(definition)),
    ];
  }
  if (seed === "power-watch") {
    return [
      recordFromDefinition(powerMockDefinitions[1]),
      ...mockDefinitions.slice(1).map((definition) => recordFromDefinition(definition)),
    ];
  }
  if (seed === "power-limited") {
    return [
      recordFromDefinition(powerMockDefinitions[2]),
      ...mockDefinitions.slice(1).map((definition) => recordFromDefinition(definition)),
    ];
  }
  if (seed === "power-cooldown") {
    return [
      recordFromDefinition(powerMockDefinitions[3]),
      ...mockDefinitions.slice(1).map((definition) => recordFromDefinition(definition)),
    ];
  }
  if (seed === "offline") {
    return mockDefinitions.map((definition) => ({
      ...recordFromDefinition(definition),
      connectionState: "offline",
      streamState: "polling",
      error: { code: "link_lost", message: "device is offline", retryable: true, details: null },
      status: definition.status
        ? {
            ...definition.status,
            network: { state: "error", ipv4: null, last_error: "link_lost" },
          }
        : null,
    }));
  }
  if (seed === "balance-idle") {
    const [first, ...rest] = mockDefinitions.map(recordFromDefinition);
    return [
      {
        ...first,
        status: first.status
          ? {
              ...first.status,
              battery: {
                ...first.status.battery,
                balance_active: false,
                balance_mask: null,
                balance_cell: null,
              },
            }
          : first.status,
      },
      ...rest,
    ];
  }
  return mockDefinitions.map((definition) => recordFromDefinition(definition));
}

export function isStoredTargetPreset(
  value: string | null | undefined,
): value is StoredTargetPreset {
  return value === "lan-companion-confirmed" || value === "lan-companion-bind-target";
}

export function makeStoredTargetPreset(preset: StoredTargetPreset): DeviceTarget[] {
  if (preset === "lan-companion-bind-target") {
    return [
      {
        deviceId: "mains-aegis-a1b2c3",
        baseUrl: "mock:lab-standby",
        alias: "Lab rack A",
        location: "Bench 1",
        addedAt: "2026-06-08T00:00:00.000Z",
        transport: "http",
        preferredTransport: "http",
        rememberedChannels: {
          http: {
            baseUrl: "mock:lab-standby",
            seenAt: "2026-06-08T00:00:00.000Z",
            source: "devd_discovery",
          },
        },
      },
    ];
  }
  if (preset === "lan-companion-confirmed") {
    return [
      {
        deviceId: "mains-aegis-a1b2c3",
        baseUrl: "mock:lab-standby",
        alias: "Lab rack A",
        location: "Bench 1",
        addedAt: "2026-06-08T00:00:00.000Z",
        transport: "http",
        preferredTransport: "http",
        rememberedChannels: {
          http: {
            baseUrl: "mock:lab-standby",
            seenAt: "2026-06-08T00:00:00.000Z",
            source: "devd_discovery",
            mdnsHost: "mains-aegis-a1b2c3.local",
            fallbackBaseUrl: "http://192.168.31.42:80",
          },
          devd: {
            baseUrl: "mock:devd-multi",
            devdDeviceId: "mock-devd-usb-1",
            seenAt: "2026-06-08T00:00:00.000Z",
            transport: "usb",
          },
        },
      },
    ];
  }
  return [];
}

export function getMockIdentity(baseUrl: string): Identity {
  return findMock(resolveMockBaseUrl(baseUrl)).identity;
}

export function getMockNetwork(baseUrl: string): NetworkSummary {
  return findMock(resolveMockBaseUrl(baseUrl)).network;
}

export function getMockStatus(baseUrl: string): UpsStatus {
  return findMock(resolveMockBaseUrl(baseUrl)).status;
}

export function makeMockRecord(target: DeviceTarget): DeviceRecord {
  if (target.transport === "serial") return makeMockUsbSerialRecord(target);
  const mock = findMock(target.baseUrl);
  return recordFromDefinition({ ...mock, target });
}

type MockSerialTimestamp = (seconds: number) => string;

function usbSerialIdentity(base: MockDefinition, targetOverride?: Partial<DeviceTarget>): Identity {
  const deviceId = targetOverride?.deviceId ?? base.identity.device_id;
  const hostname = targetOverride?.deviceId ?? base.identity.hostname;
  return {
    ...base.identity,
    device_id: deviceId,
    hostname,
    hostname_fqdn: `${hostname}.local`,
    short_id: targetOverride?.deviceId ? "usb001" : base.identity.short_id,
    network: {
      ...base.network,
      device_id: deviceId,
      hostname,
      hostname_fqdn: `${hostname}.local`,
      state: "idle",
      ipv4: null,
      gateway: null,
      dns: null,
      rssi_dbm: null,
    },
    capabilities: {
      sse: false,
      mdns: false,
      dns_sd: false,
      write_controls: true,
    },
  };
}

function usbSerialTarget(identity: Identity, targetOverride?: Partial<DeviceTarget>): DeviceTarget {
  return {
    deviceId: identity.device_id,
    baseUrl: "serial:mock-usb-cdc",
    alias: "USB demo CDC",
    location: "Bench USB",
    addedAt: now,
    transport: "serial",
    serialProtocol: "mains-aegis.cdc.v1",
    mock: true,
    ...targetOverride,
  };
}

function usbSerialLogs(serialTimestamp: MockSerialTimestamp): SerialLogEntry[] {
  const logs: SerialLogEntry[] = [
    {
      id: "mock-usb-log-1",
      timestamp: serialTimestamp(3),
      level: "info",
      target: "usb_cdc",
      message: "mock USB CDC session ready",
    },
    {
      id: "mock-usb-log-2",
      timestamp: serialTimestamp(8),
      level: "debug",
      target: "protocol",
      message: "hello capabilities negotiated",
    },
    {
      id: "mock-usb-log-3",
      timestamp: serialTimestamp(14),
      level: "trace",
      target: "status",
      message: "status snapshot published over serial",
    },
    {
      id: "mock-usb-log-4",
      timestamp: serialTimestamp(22),
      level: "debug",
      target: "telemetry",
      message: "output A sample vbus=12064mV current=20mA",
    },
    {
      id: "mock-usb-log-5",
      timestamp: serialTimestamp(29),
      level: "info",
      target: "settings",
      message: "safe setting manual_charge target=rsoc_80 queued",
    },
    {
      id: "mock-usb-log-6",
      timestamp: serialTimestamp(36),
      level: "warn",
      target: "wifi",
      message: "wifi credentials pending reboot to apply",
    },
    {
      id: "mock-usb-log-7",
      timestamp: serialTimestamp(45),
      level: "debug",
      target: "eeprom",
      message: "wifi config crc updated",
    },
    {
      id: "mock-usb-log-8",
      timestamp: serialTimestamp(52),
      level: "info",
      target: "network",
      message: "station state idle until reboot",
    },
    {
      id: "mock-usb-log-9",
      timestamp: serialTimestamp(63),
      level: "error",
      target: "protocol",
      message: "rejected unsafe output_control request in demo session",
    },
    {
      id: "mock-usb-log-10",
      timestamp: serialTimestamp(76),
      level: "trace",
      target: "serial_rx",
      message: "ignored legacy console line",
    },
  ];
  logs.push(
    ...Array.from({ length: 72 }, (_, index): SerialLogEntry => {
      const level = (["trace", "debug", "info", "debug", "warn", "trace"] as const)[index % 6];
      const target = (["status", "telemetry", "charger", "network", "wifi", "serial_rx"] as const)[
        index % 6
      ];
      const sample = index + 1;
      return {
        id: `mock-usb-log-generated-${sample}`,
        timestamp: serialTimestamp(90 + index * 2),
        level,
        target,
        message:
          target === "telemetry"
            ? `stream sample ${sample} out_a=${12040 + (index % 18)}mV current=${18 + (index % 9)}mA`
            : target === "wifi"
              ? `wifi station check ${sample} state=idle`
              : target === "serial_rx"
                ? `legacy console line ${sample} ignored`
                : `${target} loop sample ${sample} ok`,
      };
    }),
  );
  return logs;
}

function usbSerialHandshakeTrace(serialTimestamp: MockSerialTimestamp): SerialTraceEntry[] {
  return [
    {
      id: "mock-usb-trace-1",
      timestamp: serialTimestamp(1),
      direction: "tx",
      kind: "frame",
      frameType: "hello",
      requestId: "web-demo-hello",
      target: null,
      summary: "protocol handshake",
      payload: '{"type":"hello","request_id":"web-demo-hello"}',
    },
    {
      id: "mock-usb-trace-2",
      timestamp: serialTimestamp(3),
      direction: "rx",
      kind: "frame",
      frameType: "hello",
      requestId: "web-demo-hello",
      target: null,
      summary: "capabilities negotiated",
      payload:
        '{"type":"hello","request_id":"web-demo-hello","protocol":"mains-aegis.cdc.v1","capabilities":{"status_stream":true,"structured_logs":true,"wifi_config":true}}',
    },
    {
      id: "mock-usb-trace-3",
      timestamp: serialTimestamp(8),
      direction: "rx",
      kind: "frame",
      frameType: "log",
      requestId: null,
      target: "protocol",
      summary: "hello capabilities negotiated",
      payload:
        '{"type":"log","level":"debug","target":"protocol","message":"hello capabilities negotiated"}',
    },
    {
      id: "mock-usb-trace-4",
      timestamp: serialTimestamp(12),
      direction: "tx",
      kind: "frame",
      frameType: "request",
      requestId: "web-status-001",
      target: "status",
      summary: "request current status",
      payload: '{"type":"request","request_id":"web-status-001","target":"status.get"}',
    },
    {
      id: "mock-usb-trace-5",
      timestamp: serialTimestamp(14),
      direction: "rx",
      kind: "frame",
      frameType: "status",
      requestId: "web-status-001",
      target: null,
      summary: "status snapshot standby battery 67%",
      payload:
        '{"type":"status","request_id":"web-status-001","mode":"standby","battery":{"soc_pct":67},"output":{"active":"both"}}',
    },
  ];
}

function usbSerialControlTrace(serialTimestamp: MockSerialTimestamp): SerialTraceEntry[] {
  return [
    {
      id: "mock-usb-trace-6",
      timestamp: serialTimestamp(22),
      direction: "rx",
      kind: "raw",
      frameType: "defmt",
      requestId: null,
      target: "defmt",
      summary:
        "telemetry ch=out_a addr=0x74 vset_mv=12000 vbus_mv=12064 current_ma=20 dv_mv=64 vbus_reg=0x2f20 shunt_uv=200 oe=true fpwm=false status=0x1 scp=false ocp=false ovp=false vout_sr=0x30 cdc=0x0 iout_limit=0xc6 tmp_addr=0x48 temp_c_x16=499 therm_kill_n=1 temp_c=31.1875",
      payload:
        "telemetry ch=out_a addr=0x74 vset_mv=12000 vbus_mv=12064 current_ma=20 dv_mv=64 vbus_reg=0x2f20 shunt_uv=200 oe=true fpwm=false status=0x1 scp=false ocp=false ovp=false vout_sr=0x30 cdc=0x0 iout_limit=0xc6 tmp_addr=0x48 temp_c_x16=499 therm_kill_n=1 temp_c=31.1875",
    },
    {
      id: "mock-usb-trace-7",
      timestamp: serialTimestamp(29),
      direction: "tx",
      kind: "frame",
      frameType: "request",
      requestId: "web-settings-002",
      target: "settings",
      summary: "apply manual charge preference",
      payload:
        '{"type":"request","request_id":"web-settings-002","op":"set_manual_charge_prefs","target":"rsoc_80","speed":"ma_500","timer_h":2}',
    },
    {
      id: "mock-usb-trace-8",
      timestamp: serialTimestamp(31),
      direction: "rx",
      kind: "frame",
      frameType: "response",
      requestId: "web-settings-002",
      target: "settings",
      summary: "manual charge preference accepted",
      payload:
        '{"type":"response","request_id":"web-settings-002","ok":true,"result":{"manual_charge_prefs":"updated"}}',
    },
    {
      id: "mock-usb-trace-9",
      timestamp: serialTimestamp(36),
      direction: "tx",
      kind: "frame",
      frameType: "wifi_config",
      requestId: "web-wifi-003",
      target: "wifi",
      summary: "write WiFi credentials",
      payload:
        '{"type":"wifi_config","request_id":"web-wifi-003","ssid":"Lab-UPS","psk":"***redacted***"}',
    },
    {
      id: "mock-usb-trace-10",
      timestamp: serialTimestamp(39),
      direction: "rx",
      kind: "frame",
      frameType: "response",
      requestId: "web-wifi-003",
      target: "wifi",
      summary: "wifi config stored without PSK echo",
      payload:
        '{"type":"response","request_id":"web-wifi-003","ok":true,"target":"wifi_config","ssid":"Lab-UPS"}',
    },
  ];
}

function usbSerialTailTrace(serialTimestamp: MockSerialTimestamp): SerialTraceEntry[] {
  return [
    {
      id: "mock-usb-trace-11",
      timestamp: serialTimestamp(45),
      direction: "rx",
      kind: "frame",
      frameType: "log",
      requestId: null,
      target: "eeprom",
      summary: "wifi config crc updated",
      payload:
        '{"type":"log","level":"debug","target":"eeprom","message":"wifi config crc updated"}',
    },
    {
      id: "mock-usb-trace-12",
      timestamp: serialTimestamp(52),
      direction: "rx",
      kind: "frame",
      frameType: "log",
      requestId: null,
      target: "network",
      summary: "station state idle until reboot",
      payload:
        '{"type":"log","level":"info","target":"network","message":"station state idle until reboot"}',
    },
    {
      id: "mock-usb-trace-13",
      timestamp: serialTimestamp(63),
      direction: "tx",
      kind: "frame",
      frameType: "request",
      requestId: "web-unsafe-004",
      target: "output",
      summary: "unsafe output control blocked",
      payload:
        '{"type":"request","request_id":"web-unsafe-004","target":"output_control","action":"enable"}',
    },
    {
      id: "mock-usb-trace-14",
      timestamp: serialTimestamp(64),
      direction: "rx",
      kind: "frame",
      frameType: "error",
      requestId: "web-unsafe-004",
      target: "output",
      summary: "unsafe request rejected",
      payload:
        '{"type":"error","request_id":"web-unsafe-004","code":"unsafe_operation","message":"output control is not available over Web Serial"}',
    },
    {
      id: "mock-usb-trace-15",
      timestamp: serialTimestamp(76),
      direction: "rx",
      kind: "ignored",
      frameType: null,
      requestId: null,
      target: null,
      summary: "ignored legacy console line",
      payload: "ets Jul 29 2019 12:21:46 rst:0x1 boot:0x13",
    },
    {
      id: "mock-usb-trace-16",
      timestamp: serialTimestamp(84),
      direction: "rx",
      kind: "raw",
      frameType: null,
      requestId: null,
      target: null,
      summary: "raw CDC line",
      payload: "[DEBUG] heap_free=183224 loop_ms=4 serial_rx=ok",
    },
    {
      id: "mock-usb-trace-17",
      timestamp: serialTimestamp(88),
      direction: "info",
      kind: "event",
      frameType: null,
      requestId: null,
      target: "power",
      summary: "power state changed",
      payload: JSON.stringify({
        event: "power_state_changed",
        input_source: "dcin",
        pressure_state: "limited",
        pressure_reason: "tps_output_current",
        pressure_score_pct: 84,
        pre_tps_vin_mv: 19160,
        vin_vbus_mv: 19160,
        vin_baseline_mv: 19480,
        tps_total_iout_ma: 128,
        tps_limit_threshold_ma: 100,
        policy_target_ichg_ma: 0,
        limit_reason: "pressure_tps_output_current",
        limit_detail: "tps_output_current_over_limit",
      }),
    },
  ];
}

function usbSerialGeneratedTrace(serialTimestamp: MockSerialTimestamp): SerialTraceEntry[] {
  return Array.from(
    { length: 120 },
    (_, index): SerialTraceEntry =>
      usbSerialGeneratedTraceEntry({
        index,
        sample: index + 1,
        sequence: index + 17,
        timestamp: serialTimestamp(90 + index),
        requestId: `web-stream-${String(index + 1).padStart(3, "0")}`,
      }),
  );
}

function usbSerialGeneratedTraceEntry(context: MockSerialTraceContext): SerialTraceEntry {
  switch (context.index % 8) {
    case 0:
      return usbSerialStatusSampleTrace(context);
    case 1:
      return usbSerialTelemetryLogTrace(context);
    case 2:
      return usbSerialRawTelemetryTrace(context);
    case 3:
      return usbSerialStatusPollRequestTrace(context);
    case 4:
      return usbSerialStatusPollResponseTrace(context);
    case 5:
      return usbSerialIgnoredConsoleTrace(context);
    case 6:
      return usbSerialSettingsRequestTrace(context);
    default:
      return usbSerialSettingsResponseTrace(context);
  }
}

export function makeMockUsbSerialRecord(targetOverride?: Partial<DeviceTarget>): DeviceRecord {
  const base = mockDefinitions[0];
  const identity = usbSerialIdentity(base, targetOverride);
  const target = usbSerialTarget(identity, targetOverride);
  const serialBase = Date.now() - 240_000;
  const serialTimestamp: MockSerialTimestamp = (seconds) =>
    new Date(serialBase + seconds * 1000).toISOString();
  return {
    target,
    identity,
    network: identity.network,
    settings: defaultMockDeviceSettings(),
    status: {
      ...base.status,
      network: {
        state: "idle",
        ipv4: null,
        last_error: null,
      },
    },
    connectionState: "online",
    streamState: "streaming",
    error: null,
    lastUpdated: new Date().toISOString(),
    serial: {
      connected: true,
      source: "mock",
      protocol: "mains-aegis.cdc.v1",
      logs: usbSerialLogs(serialTimestamp),
      trace: [
        ...usbSerialHandshakeTrace(serialTimestamp),
        ...usbSerialControlTrace(serialTimestamp),
        ...usbSerialTailTrace(serialTimestamp),
        ...usbSerialGeneratedTrace(serialTimestamp),
      ],
    },
  };
}

export function makeMockDevdRecord(
  options: { baseUrl?: string; bound?: boolean } = {},
): DeviceRecord {
  const baseUrl = options.baseUrl ?? "mock:devd";
  const bound = options.bound ?? true;
  const target: DeviceTarget = {
    deviceId: bound ? "mains-aegis-devd-service" : "mains-aegis-devd-unbound",
    baseUrl,
    alias: bound ? "USB devd service" : "USB devd pending bind",
    location: "Bench USB",
    addedAt: now,
    transport: "devd",
    mock: false,
  };
  const identity = {
    ...mockDefinitions[0].identity,
    device_id: target.deviceId,
    hostname: bound ? "mains-aegis-devd-service" : "mains-aegis-devd-unbound",
    hostname_fqdn: `${bound ? "mains-aegis-devd-service" : "mains-aegis-devd-unbound"}.local`,
    short_id: bound ? "devd01" : "devd00",
    firmware: {
      ...mockDefinitions[0].identity.firmware,
      package_version: "0.1.0",
      build_profile: "release",
      build_id: `${bound ? "devd01" : "devd00"}-clean-demo`,
      git_sha: "fea0b19",
      src_hash: bound ? "devd01" : "devd00",
      git_dirty: "clean",
      features: ["web_serial", "devd"],
    },
    capabilities: {
      sse: true,
      mdns: true,
      dns_sd: true,
      write_controls: true,
    },
  } satisfies Identity;
  const network: NetworkSummary = {
    ...identity.network,
    device_id: target.deviceId,
    hostname: bound ? "mains-aegis-devd-service" : "mains-aegis-devd-unbound",
    hostname_fqdn: `${bound ? "mains-aegis-devd-service" : "mains-aegis-devd-unbound"}.local`,
    state: "connected",
    ipv4: "192.168.31.63",
    gateway: "192.168.31.1",
    dns: "1.1.1.1",
    is_static: false,
    last_error: null,
    rssi_dbm: -48,
  };
  const deviceStatus: UpsStatus = {
    ...status("standby", 74),
    network: {
      state: "connected",
      ipv4: "192.168.31.63",
      last_error: null,
    },
  };

  return {
    target,
    identity,
    network,
    settings: defaultMockDeviceSettings(),
    status: deviceStatus,
    connectionState: "online",
    streamState: "polling",
    error: null,
    lastUpdated: new Date().toISOString(),
  };
}

function recordFromDefinition(mock: MockDefinition): DeviceRecord {
  return {
    target: mock.target,
    identity: mock.identity,
    network: mock.network,
    settings: defaultMockDeviceSettings(),
    status: mock.status,
    connectionState: mock.connectionState,
    streamState: mock.connectionState === "online" ? "streaming" : "polling",
    error:
      mock.connectionState === "offline"
        ? { code: "link_lost", message: "device is offline", retryable: true, details: null }
        : null,
    lastUpdated: new Date().toISOString(),
  };
}

function defaultMockDeviceSettings(): DeviceSettings {
  return {
    wifi: {
      configured: false,
      ssid: null,
    },
    log_level: "info",
    manual_charge: {
      target: "full_100",
      speed: "ma_500",
      timer_h: 2,
      power_path: "auto",
    },
    charge_capabilities: {
      target_voltage_mv: 16_800,
      normal_current_ma: 500,
      dc_derated_current_ma: 100,
      dcin_input_limit_ma: 1_000,
      max_output_current_ma: 3_500,
      usb_pd_high_power_min_voltage_mv: 9_000,
      usb_pd_high_power_max_voltage_mv: 20_000,
      usb_pd_high_power_min_power_mw: 20_000,
      loop_start_max_power_without_confirm_w10: 20,
      loop_stop_power_latched_w10: 30,
      loop_telemetry_miss_limit: 2,
      supported_power_paths: ["auto", "dcin", "usbc"],
      auto_path_priority: ["usbc_pd_high_power", "dcin", "usbc"],
    },
    advanced_power: buildAdvancedPowerDefaults(12_000),
    advanced_power_capabilities: buildAdvancedPowerCapabilities(12_000),
  };
}

function findMock(baseUrl: string): MockDefinition {
  const match = [...mockDefinitions, ...powerMockDefinitions, ...largeMockDefinitions].find(
    (definition) => definition.target.baseUrl === baseUrl,
  );
  if (!match) throw new Error(`unknown mock device: ${baseUrl}`);
  return match;
}

function resolveMockBaseUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().toLowerCase();
  if (normalized === "http://mains-aegis-a1b2c3.local") return "mock:lab-standby";
  if (normalized === "http://192.168.31.42") return "mock:lab-standby";
  if (normalized === "http://192.168.31.42:80") return "mock:lab-standby";
  if (normalized === "http://mains-aegis-c7d8e9.local") return "mock:backup";
  if (normalized === "http://192.168.31.44") return "mock:backup";
  if (normalized === "http://192.168.31.44:80") return "mock:backup";
  return baseUrl;
}
