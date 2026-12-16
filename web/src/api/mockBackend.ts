import { demoRuntimeActive, recordDemoMutation } from "../demo/runtime";
import { getMockIdentity, getMockNetwork, getMockStatus } from "../fixtures/mockDevices";
import type { ManualChargeControlRequest, ManualChargePreviewRequest } from "./client";
import { MainsAegisApiError } from "./client";
import {
  buildAdvancedPowerCapabilities,
  buildAdvancedPowerDefaults,
  resolvePreTpsVinMv,
} from "./runtimeModeProfiles";
import type {
  ActiveAlert,
  ActiveAlertsSnapshot,
  AdvancedPowerSettings,
  ChargeCapabilities,
  ChargeControlDetail,
  ChargeControlSummary,
  DevdDevice,
  DeviceSettings,
  Identity,
  NetworkSummary,
  UpsStatus,
} from "./types";

type MockMethod = "GET" | "POST" | "DELETE";

type MockBindTargetState = {
  boundLogicalDeviceId: string | null;
  dismissedCompanion: boolean;
};

const mockBindTargetStateByBaseUrl = new Map<string, MockBindTargetState>();
const mockSettingsByBaseUrl = new Map<string, DeviceSettings>();
const mockStatusByBaseUrl = new Map<string, UpsStatus>();
const mockAlertsByBaseUrl = new Map<string, ActiveAlertsSnapshot>();

export function requestMock<T>(
  baseUrl: string,
  path: string,
  method: MockMethod = "GET",
  body?: unknown,
): Promise<T> {
  if (method !== "GET" && demoRuntimeActive()) recordDemoMutation(`${method} ${path}`);
  if (
    baseUrl === "mock:usb" ||
    baseUrl === "mock:devd" ||
    baseUrl === "mock:devd-multi" ||
    baseUrl === "mock:devd-bind-target"
  ) {
    return requestMockDevd<T>(baseUrl, path, method, body);
  }
  if (path === "/api/v1/ping" || path === "/health") {
    return Promise.resolve({ ok: true } as T);
  }
  if (path === "/api/v1/identity") {
    return Promise.resolve(getMockIdentity(baseUrl) as T);
  }
  if (path === "/api/v1/network") {
    return Promise.resolve(getMockNetwork(baseUrl) as T);
  }
  if (path === "/api/v1/status") {
    return Promise.resolve(mockStatusForBaseUrl(baseUrl) as T);
  }
  if (path === "/api/v1/alerts") {
    return Promise.resolve(mockAlerts(baseUrl) as T);
  }
  if (path.match(/^\/api\/v1\/alerts\/[^/]+\/mute$/) && method === "POST") {
    return Promise.resolve(muteMockAlert(baseUrl, path, body) as T);
  }
  if (path === "/api/v1/charge-control") {
    return Promise.resolve(mockChargeControlDetailForBaseUrl(baseUrl) as T);
  }
  if (path === "/api/v1/settings") {
    return Promise.resolve(mockSettingsForBaseUrl(baseUrl) as T);
  }
  if (path === "/api/v1/charge-control/preview" && method === "POST") {
    return Promise.resolve(previewMockManualChargeControl(baseUrl, body) as T);
  }
  if (path === "/api/v1/settings/manual-charge" && method === "POST") {
    updateMockManualChargePrefs(baseUrl, body);
    return Promise.resolve({ manual_charge: "updated" } as T);
  }
  if (path === "/api/v1/control/manual-charge" && method === "POST") {
    return Promise.resolve(updateMockManualChargeControl(baseUrl, body) as T);
  }
  if (path === "/api/v1/settings/advanced-power" && method === "POST") {
    updateMockAdvancedPower(baseUrl, body);
    return Promise.resolve({ advanced_power: "updated" } as T);
  }
  if (path === "/api/v1/settings/advanced-power/reset" && method === "POST") {
    resetMockAdvancedPower(baseUrl);
    return Promise.resolve({ advanced_power: "reset" } as T);
  }
  throw new MainsAegisApiError({
    code: "not_found",
    message: "mock endpoint not found",
    retryable: false,
    details: { path },
  });
}

type MockDevdContext = {
  baseUrl: string;
  bindTargetMock: boolean;
  bindTargetState: MockBindTargetState | null;
  hostedDiscoveryMock: boolean;
  multiChannelMock: boolean;
  identity: Identity;
  network: NetworkSummary;
  status: UpsStatus;
  usbDevice: DevdDevice;
  devices: DevdDevice[];
};

type MockDevdRequest = {
  path: string;
  body: unknown;
};

type MockDevdHandler = (context: MockDevdContext, request: MockDevdRequest) => unknown;

type MockDevdRoute = {
  matches: (path: string, method: MockMethod) => boolean;
  handle: MockDevdHandler;
};

const DEVICE_CHARGE_CONTROL_ROUTE = /^\/api\/v1\/devices\/[^/]+\/charge-control$/;
const DEVICE_CHARGE_CONTROL_PREVIEW_ROUTE = /^\/api\/v1\/devices\/[^/]+\/charge-control\/preview$/;
const DEVICE_MANUAL_CHARGE_CONTROL_ROUTE = /^\/api\/v1\/devices\/[^/]+\/control\/manual-charge$/;
const DEVICE_SETTINGS_ROUTE = /^\/api\/v1\/devices\/[^/]+\/settings$/;
const DEVICE_ALERTS_ROUTE = /^\/api\/v1\/devices\/[^/]+\/alerts$/;
const DEVICE_ALERT_MUTE_ROUTE = /^\/api\/v1\/devices\/[^/]+\/alerts\/[^/]+\/mute$/;
const DEVICE_DIAG_SNAPSHOT_ROUTE = /^\/api\/v1\/devices\/[^/]+\/diag-snapshot(?:\?.*)?$/;
const DEVICE_TRACE_ROUTE = /^\/api\/v1\/devices\/[^/]+\/trace(\?.*)?$/;

function handleMockChargeControl(context: MockDevdContext) {
  return mockChargeControlDetailForBaseUrl(context.baseUrl);
}

function handleMockChargeControlPreview(context: MockDevdContext, request: MockDevdRequest) {
  return previewMockManualChargeControl(context.baseUrl, request.body);
}

function handleMockManualChargeControl(context: MockDevdContext, request: MockDevdRequest) {
  return updateMockManualChargeControl(context.baseUrl, request.body);
}

function handleMockSettings(context: MockDevdContext) {
  return mockSettingsForBaseUrl(context.baseUrl);
}

function mockAlertScope(context: MockDevdContext, path: string): string {
  const id = /^\/api\/v1\/devices\/([^/]+)\/alerts/.exec(path)?.[1];
  return id ? `${context.baseUrl}/devices/${id}` : context.baseUrl;
}

function handleMockAlerts(context: MockDevdContext, request: MockDevdRequest) {
  return mockAlerts(mockAlertScope(context, request.path));
}

function handleMockAlertMute(context: MockDevdContext, request: MockDevdRequest) {
  return muteMockAlert(mockAlertScope(context, request.path), request.path, request.body);
}

const MOCK_DEVD_ROUTES: MockDevdRoute[] = [
  {
    matches: (path) => path === "/api/v1/ping" || path === "/health",
    handle: () => ({ ok: true }),
  },
  {
    matches: (path) => path === "/api/v1/identity",
    handle: (context) => context.identity,
  },
  {
    matches: (path) => path === "/api/v1/network",
    handle: (context) => context.network,
  },
  {
    matches: (path) => path === "/api/v1/status",
    handle: (context) => context.status,
  },
  {
    matches: (path) => path === "/api/v1/alerts",
    handle: handleMockAlerts,
  },
  {
    matches: (path) => path === "/api/v1/charge-control",
    handle: handleMockChargeControl,
  },
  {
    matches: (path) => path === "/api/v1/settings",
    handle: handleMockSettings,
  },
  {
    matches: (path, method) => path === "/api/v1/charge-control/preview" && method === "POST",
    handle: handleMockChargeControlPreview,
  },
  {
    matches: (path, method) => path === "/api/v1/settings/manual-charge" && method === "POST",
    handle: (context, { body }) => {
      updateMockManualChargePrefs(context.baseUrl, body);
      return { manual_charge: "updated" };
    },
  },
  {
    matches: (path, method) => path === "/api/v1/control/manual-charge" && method === "POST",
    handle: handleMockManualChargeControl,
  },
  {
    matches: (path) => DEVICE_CHARGE_CONTROL_ROUTE.test(path),
    handle: handleMockChargeControl,
  },
  {
    matches: (path, method) => DEVICE_CHARGE_CONTROL_PREVIEW_ROUTE.test(path) && method === "POST",
    handle: handleMockChargeControlPreview,
  },
  {
    matches: (path, method) => DEVICE_MANUAL_CHARGE_CONTROL_ROUTE.test(path) && method === "POST",
    handle: handleMockManualChargeControl,
  },
  {
    matches: (path) => DEVICE_SETTINGS_ROUTE.test(path),
    handle: handleMockSettings,
  },
  {
    matches: (path) => DEVICE_ALERTS_ROUTE.test(path),
    handle: handleMockAlerts,
  },
  {
    matches: (path, method) => DEVICE_ALERT_MUTE_ROUTE.test(path) && method === "POST",
    handle: handleMockAlertMute,
  },
  {
    matches: (path) => DEVICE_DIAG_SNAPSHOT_ROUTE.test(path),
    handle: () => mockDiagSnapshotPayload(),
  },
  {
    matches: (path) => path.split("?", 1)[0] === "/api/v1/serial/session",
    handle: (context) => mockSerialSession(context.baseUrl),
  },
  {
    matches: (path) => DEVICE_TRACE_ROUTE.test(path),
    handle: (context) => ({
      connected: true,
      protocol: "mains-aegis.cdc.v1",
      status: context.status,
      logs: [],
      trace: [],
      settings: mockSettingsForBaseUrl(context.baseUrl),
    }),
  },
  {
    matches: (path, method) => path === "/api/v1/settings/advanced-power" && method === "POST",
    handle: (context, { body }) => {
      updateMockAdvancedPower(context.baseUrl, body);
      return { advanced_power: "updated" };
    },
  },
  {
    matches: (path, method) =>
      path.startsWith("/api/v1/settings/advanced-power/reset") && method === "POST",
    handle: (context) => {
      resetMockAdvancedPower(context.baseUrl);
      return { advanced_power: "reset" };
    },
  },
  {
    matches: (path) => path === "/api/v1/devices",
    handle: (context) => ({ devices: context.devices }),
  },
  {
    matches: (path) => path === "/api/v1/devices/scan",
    handle: (context) => ({ devices: context.devices }),
  },
  {
    matches: (path) => path.endsWith("/bind"),
    handle: (context) => mockBindDevdUsb(context),
  },
  {
    matches: (path, method) => path.endsWith("/companion-lan") && method === "POST",
    handle: (context) => mockBindCompanionLan(context),
  },
  {
    matches: (path, method) => path.endsWith("/companion-lan") && method === "DELETE",
    handle: (context) => mockClearCompanionLan(context),
  },
  {
    matches: (path) => path.endsWith("/artifact"),
    handle: () => ({ ok: true, artifact: null }),
  },
  {
    matches: (path) => path.endsWith("/flash"),
    handle: (_context, { path }) => ({ ok: true, dry_run: path.includes("/flash") }),
  },
  {
    matches: (path) => path.endsWith("/disconnect"),
    handle: (context) => ({ ...context.usbDevice, connection: "disconnected" }),
  },
  {
    matches: (path) => path.endsWith("/connect"),
    handle: (context) => ({ ...context.usbDevice, connection: "connected" }),
  },
];

function requestMockDevd<T>(
  baseUrl: string,
  path: string,
  method: MockMethod = "GET",
  body?: unknown,
): Promise<T> {
  const context = buildMockDevdContext(baseUrl);
  const route = MOCK_DEVD_ROUTES.find((candidate) => candidate.matches(path, method));
  if (!route) {
    throw new MainsAegisApiError({
      code: "not_found",
      message: "mock devd endpoint not found",
      retryable: false,
      details: { path, baseUrl },
    });
  }
  return Promise.resolve(route.handle(context, { path, body }) as T);
}

function buildMockDevdContext(baseUrl: string): MockDevdContext {
  const bindTargetMock = baseUrl === "mock:devd-bind-target";
  const bindTargetState = mockBindTargetState(baseUrl, bindTargetMock);
  const multiChannelMock = baseUrl === "mock:devd-multi";
  const hostedDiscoveryMock = multiChannelMock || bindTargetMock || baseUrl === "mock:devd";
  const serviceIdentity = hostedDiscoveryMock ? mockDevdServiceIdentity() : null;
  const identity = multiChannelMock
    ? getMockIdentity("mock:lab-standby")
    : (serviceIdentity ?? getMockIdentity("mock:usb"));
  const usbDevice = buildMockUsbDevice({
    bindTargetMock,
    bindTargetState,
    hostedDiscoveryMock,
    multiChannelMock,
    identity: mockUsbIdentity(bindTargetMock, bindTargetState, identity),
  });
  const lanDevice = buildMockLanDevice(hostedDiscoveryMock);
  return {
    baseUrl,
    bindTargetMock,
    bindTargetState,
    hostedDiscoveryMock,
    multiChannelMock,
    identity,
    network: identity.network,
    status: getMockStatus(hostedDiscoveryMock ? "mock:lab-standby" : "mock:usb"),
    usbDevice,
    devices: lanDevice ? [usbDevice, lanDevice] : [usbDevice],
  };
}

function mockBindTargetState(baseUrl: string, bindTargetMock: boolean): MockBindTargetState | null {
  if (!bindTargetMock) return null;
  const state = mockBindTargetStateByBaseUrl.get(baseUrl) ?? {
    boundLogicalDeviceId: null,
    dismissedCompanion: false,
  };
  mockBindTargetStateByBaseUrl.set(baseUrl, state);
  return state;
}

function mockDevdServiceIdentity(): Identity {
  const standby = getMockIdentity("mock:lab-standby");
  return {
    ...standby,
    device_id: "mains-aegis-devd-service",
    hostname: "mains-aegis-devd-service",
    hostname_fqdn: "mains-aegis-devd-service.local",
    short_id: "devd01",
    network: {
      ...standby.network,
      device_id: "mains-aegis-devd-service",
      hostname: "mains-aegis-devd-service",
      hostname_fqdn: "mains-aegis-devd-service.local",
    },
  };
}

function mockUsbIdentity(
  bindTargetMock: boolean,
  bindTargetState: MockBindTargetState | null,
  identity: Identity,
): Identity | null {
  if (!bindTargetMock) return identity;
  return bindTargetState?.boundLogicalDeviceId ? getMockIdentity("mock:lab-standby") : null;
}

function buildMockUsbDevice(params: {
  bindTargetMock: boolean;
  bindTargetState: MockBindTargetState | null;
  hostedDiscoveryMock: boolean;
  multiChannelMock: boolean;
  identity: Identity | null;
}): DevdDevice {
  const { bindTargetMock, bindTargetState, hostedDiscoveryMock, multiChannelMock } = params;
  return {
    id: mockUsbDeviceId(bindTargetMock, multiChannelMock, hostedDiscoveryMock),
    display_name: mockUsbDeviceDisplayName(bindTargetMock, multiChannelMock, hostedDiscoveryMock),
    port_path: "/tmp/fixture-usb-demo",
    transport: bindTargetMock ? "native_serial" : "mock",
    binding: mockUsbBinding(bindTargetMock, bindTargetState, hostedDiscoveryMock, multiChannelMock),
    connection: "connected",
    identity: params.identity,
    companion_lan_candidate: mockCompanionLanCandidate(
      bindTargetMock,
      bindTargetState,
      hostedDiscoveryMock,
    ),
    selected_artifact_id: hostedDiscoveryMock
      ? "mains-aegis-esp32s3-release-web_serial-c805b6a"
      : null,
    log_decode:
      hostedDiscoveryMock && !bindTargetMock
        ? {
            status: "verified",
            reason: null,
            artifact_id: "mains-aegis-esp32s3-release-web_serial-c805b6a",
          }
        : { status: "unverified", reason: "Device is not bound yet.", artifact_id: null },
  };
}

function mockUsbDeviceId(
  bindTargetMock: boolean,
  multiChannelMock: boolean,
  hostedDiscoveryMock: boolean,
): string {
  if (!hostedDiscoveryMock) return "mock-devd-esp32s3-1";
  if (bindTargetMock) return "mock-devd-usb-pending";
  return multiChannelMock ? "mock-devd-usb-standby" : "mains-aegis-devd-service";
}

function mockUsbDeviceDisplayName(
  bindTargetMock: boolean,
  multiChannelMock: boolean,
  hostedDiscoveryMock: boolean,
): string {
  if (!hostedDiscoveryMock) return "USB demo CDC";
  if (bindTargetMock) return "Pending USB CDC";
  return multiChannelMock ? "USB standby UPS" : "Bound ESP32-S3";
}

function mockUsbBinding(
  bindTargetMock: boolean,
  bindTargetState: MockBindTargetState | null,
  hostedDiscoveryMock: boolean,
  multiChannelMock: boolean,
): DevdDevice["binding"] {
  if (bindTargetMock) {
    if (!bindTargetState?.boundLogicalDeviceId) return null;
    return {
      alias: "USB demo CDC",
      stable_id: "mock-devd-usb-pending",
      port_path: "/tmp/fixture-usb-demo",
      created_at: "2026-04-28T00:00:00.000Z",
      logical_device_id: bindTargetState.boundLogicalDeviceId,
    };
  }
  if (!hostedDiscoveryMock) return null;
  return {
    alias: "USB demo CDC",
    stable_id: multiChannelMock ? "mock-devd-usb-standby" : "mains-aegis-devd-service",
    port_path: "/tmp/fixture-usb-demo",
    created_at: "2026-04-28T00:00:00.000Z",
    logical_device_id: multiChannelMock ? "mains-aegis-a1b2c3" : null,
  };
}

function mockCompanionLanCandidate(
  bindTargetMock: boolean,
  bindTargetState: MockBindTargetState | null,
  hostedDiscoveryMock: boolean,
): DevdDevice["companion_lan_candidate"] {
  if (bindTargetMock) {
    if (!bindTargetState?.boundLogicalDeviceId || bindTargetState.dismissedCompanion) return null;
    return mockLanCandidatePayload();
  }
  return hostedDiscoveryMock ? mockLanCandidatePayload() : null;
}

function mockLanCandidatePayload() {
  return {
    mdns_host: "mains-aegis-a1b2c3.local",
    ip: "192.168.31.42",
    port: 80,
    detected_at: "2026-06-08T00:00:00.000Z",
    verified_at: "2026-06-08T00:00:00.000Z",
    source: "usb_bind_probe",
  };
}

function buildMockLanDevice(hostedDiscoveryMock: boolean): DevdDevice | null {
  if (!hostedDiscoveryMock) return null;
  return {
    id: "mock-devd-lan-standby",
    display_name: "LAN standby UPS",
    port_path: null,
    lan_address: "mock:lab-standby",
    lan_conflict_addresses: [],
    transport: "lan",
    binding: null,
    connection: "connected",
    identity: getMockIdentity("mock:lab-standby"),
    status: getMockStatus("mock:lab-standby"),
    selected_artifact_id: null,
    log_decode: { status: "unverified", reason: null, artifact_id: null },
  };
}

function mockBindDevdUsb(context: MockDevdContext) {
  if (context.bindTargetMock && context.bindTargetState) {
    context.bindTargetState.boundLogicalDeviceId = "mains-aegis-a1b2c3";
    context.bindTargetState.dismissedCompanion = false;
    mockBindTargetStateByBaseUrl.set(context.baseUrl, context.bindTargetState);
  }
  return {
    ...context.usbDevice,
    binding: {
      alias: "USB demo CDC",
      stable_id: context.usbDevice.id,
      port_path: context.usbDevice.port_path,
      created_at: "2026-04-28T00:00:00.000Z",
      logical_device_id:
        context.multiChannelMock || context.bindTargetMock ? "mains-aegis-a1b2c3" : null,
    },
    log_decode: { status: "unverified", reason: null, artifact_id: null },
  };
}

function mockBindCompanionLan(context: MockDevdContext) {
  const mockLanBaseUrl = context.bindTargetMock ? "mock:lab-standby" : null;
  return {
    ...context.usbDevice,
    binding: {
      alias: "USB demo CDC",
      stable_id: context.usbDevice.id,
      port_path: context.usbDevice.port_path,
      created_at: "2026-04-28T00:00:00.000Z",
      logical_device_id:
        context.multiChannelMock || context.bindTargetMock ? "mains-aegis-a1b2c3" : null,
      lan_companion: {
        mdns_host: mockLanBaseUrl ?? "mains-aegis-a1b2c3.local",
        ip: mockLanBaseUrl ?? "192.168.31.42",
        port: 80,
        confirmed_at: "2026-06-08T00:00:00.000Z",
        last_verified_at: "2026-06-08T00:00:00.000Z",
      },
    },
    companion_lan_candidate: null,
    lan_address: mockLanBaseUrl ?? "192.168.31.42",
    lan_conflict_addresses: [],
    log_decode: { status: "unverified", reason: null, artifact_id: null },
  };
}

function mockClearCompanionLan(context: MockDevdContext) {
  if (context.bindTargetMock && context.bindTargetState) {
    context.bindTargetState.dismissedCompanion = true;
    mockBindTargetStateByBaseUrl.set(context.baseUrl, context.bindTargetState);
  }
  return {
    ...context.usbDevice,
    binding: {
      alias: "USB demo CDC",
      stable_id: context.usbDevice.id,
      port_path: context.usbDevice.port_path,
      created_at: "2026-04-28T00:00:00.000Z",
      logical_device_id:
        context.multiChannelMock || context.bindTargetMock ? "mains-aegis-a1b2c3" : null,
    },
    companion_lan_candidate: null,
    lan_address: null,
    lan_conflict_addresses: [],
    log_decode: { status: "unverified", reason: null, artifact_id: null },
  };
}

function mockSerialSession(baseUrl: string) {
  return {
    connected: true,
    protocol: "mains-aegis.cdc.v1",
    status: mockStatusForBaseUrl(baseUrl),
    logs: [],
    trace: [],
    settings: mockSettingsForBaseUrl(baseUrl),
  };
}

function mockDiagSnapshotPayload() {
  return {
    schema_version: 2,
    packages: {
      "mcu.runtime": {
        ok: true,
        source: "runtime_latch",
        captured_at_ms: 0,
        age_ms: 0,
        duration_ms: 0,
        payload: {
          tps_enable_interlock: {
            therm_kill_n_low: false,
            mcu_drive_low: false,
            tps_en_effective_inhibit: false,
            source: "released",
            asserted_at_ms: null,
            last_release_at_ms: null,
            failure_channel: null,
            failure_stage: null,
            failure_code: null,
          },
        },
      },
    },
    errors: {},
  };
}

export function defaultMockSettings(ratedVoutMv = 12_000): DeviceSettings {
  const advancedPower = buildAdvancedPowerDefaults(ratedVoutMv);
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
    charge_capabilities: defaultMockChargeCapabilities(),
    advanced_power: advancedPower,
    advanced_power_capabilities: buildAdvancedPowerCapabilities(ratedVoutMv),
  };
}

function mockRatedVoutMv(baseUrl: string): number {
  return getMockIdentity(baseUrl).hardware_capabilities?.rated_vout_mv ?? 12_000;
}

function mockSettingsForBaseUrl(baseUrl: string): DeviceSettings {
  const existing = mockSettingsByBaseUrl.get(baseUrl);
  if (existing) return existing;
  const settings = defaultMockSettings(mockRatedVoutMv(baseUrl));
  mockSettingsByBaseUrl.set(baseUrl, settings);
  return settings;
}

function defaultMockChargeCapabilities(): ChargeCapabilities {
  return {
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
    auto_path_priority: ["usbc", "dcin", "usbc"],
  };
}

function defaultMockChargeControl(): ChargeControlSummary {
  return {
    mode: "auto",
    manual_active: false,
    takeover: false,
    stop_inhibit: false,
    last_stop_reason: null,
    requested_power_path: "auto",
    bound_power_path: null,
    start_state: "idle",
    output_power_w10: 0,
    power_telemetry_fresh: true,
  };
}

function mockStatusForBaseUrl(baseUrl: string): UpsStatus {
  const existing = mockStatusByBaseUrl.get(baseUrl);
  if (existing) return existing;
  const baseStatus = getMockStatus(baseUrl);
  const status = {
    ...baseStatus,
    charge_control: baseStatus.charge_control ?? defaultMockChargeControl(),
  };
  mockStatusByBaseUrl.set(baseUrl, status);
  return status;
}

function manualChargeCurrentMa(speed: DeviceSettings["manual_charge"]["speed"]): number {
  if (speed === "ma_100") return 100;
  return 500;
}

function manualChargePreviewFromSettings(settings: DeviceSettings): ManualChargePreviewRequest {
  return {
    target: settings.manual_charge.target,
    current_ma: manualChargeCurrentMa(settings.manual_charge.speed),
    timer_minutes: settings.manual_charge.timer_h * 60,
    power_path: settings.manual_charge.power_path ?? "auto",
  };
}

function mockChargeTelemetry(
  baseUrl: string,
  status = mockStatusForBaseUrl(baseUrl),
  settings = mockSettingsForBaseUrl(baseUrl),
) {
  const inputSource = status.input.source ?? "unknown";
  return {
    input_source: inputSource,
    policy_target_ichg_ma: status.charger.policy_target_ichg_ma ?? null,
    ibat_actual_ma: status.charger.ibat_ma ?? null,
    target_voltage_mv: settings.charge_capabilities?.target_voltage_mv ?? 16_800,
    iindpm_ma: status.charger.limit_active ? (status.charger.limit_threshold_ma ?? null) : null,
    vindpm_mv: resolvePreTpsVinMv(status.input) ?? null,
    output_power_w10: status.charge_control?.output_power_w10 ?? 0,
    power_telemetry_fresh: status.charge_control?.power_telemetry_fresh ?? true,
    input_limit_summary:
      inputSource === "dcin"
        ? `${settings.charge_capabilities?.dcin_input_limit_ma ?? 1_000} mA DCIN`
        : "PD-qualified USB-C input",
    output_limit_summary: `${settings.charge_capabilities?.max_output_current_ma ?? 3_500} mA max output`,
  };
}

function mockChargeControlDetailForBaseUrl(baseUrl: string): ChargeControlDetail {
  const status = mockStatusForBaseUrl(baseUrl);
  const settings = mockSettingsForBaseUrl(baseUrl);
  const summary = status.charge_control ?? defaultMockChargeControl();
  const currentPath = summary.bound_power_path ?? summary.requested_power_path ?? "auto";
  return {
    summary: {
      mode: summary.mode,
      manual_active: summary.manual_active,
      takeover: summary.takeover,
      stop_inhibit: summary.stop_inhibit,
      last_stop_reason: summary.last_stop_reason,
      remaining_minutes:
        summary.manual_active && settings.manual_charge.timer_h
          ? settings.manual_charge.timer_h * 60
          : null,
      loop_override_active:
        summary.manual_active && currentPath === "usbc" && summary.mode === "manual",
    },
    readiness: {
      state: summary.manual_active ? "running" : summary.start_state,
      action: summary.manual_active
        ? "stop"
        : summary.start_state === "confirm_required"
          ? "confirm_loop"
          : summary.start_state === "blocked"
            ? "none"
            : "start",
      planned_path: {
        requested: summary.requested_power_path,
        bound: summary.bound_power_path,
        binding_reason:
          currentPath === "dcin"
            ? "auto_dcin_fallback"
            : currentPath === "usbc"
              ? "explicit_usbc"
              : null,
      },
      block:
        summary.start_state === "blocked"
          ? {
              code: "blocked_unknown",
              message: "Manual charge is currently blocked.",
            }
          : null,
      loop_override: {
        required: summary.start_state === "confirm_required",
        active: summary.manual_active && currentPath === "usbc" && summary.mode === "manual",
        allowed_guards: ["low_power_start_gate", "telemetry_miss_latch", "high_output_stop_latch"],
      },
    },
    telemetry: mockChargeTelemetry(baseUrl, status, settings),
    evidence: [
      {
        source: "policy.state",
        code: "charger_state",
        label: "Charger state",
        value: status.charger.state ?? null,
      },
      {
        source: "charger.vbat_present",
        code: "vbat_present",
        label: "VBAT present",
        value: status.charger.vbat_present,
      },
      {
        source: "battery.charge_fet_on",
        code: "charge_fet",
        label: "Charge FET",
        value: status.battery.charge_fet_on ?? null,
      },
      {
        source: "output_power_w10",
        code: "output_power",
        label: "Output power",
        value: summary.output_power_w10,
      },
    ],
  };
}

function updateMockManualChargePrefs(baseUrl: string, body: unknown) {
  if (!body || typeof body !== "object") return;
  const current = mockSettingsForBaseUrl(baseUrl);
  const next = body as Partial<DeviceSettings["manual_charge"]>;
  mockSettingsByBaseUrl.set(baseUrl, {
    ...current,
    manual_charge: {
      ...current.manual_charge,
      ...next,
      power_path: next.power_path ?? current.manual_charge.power_path ?? "auto",
    },
  });
  const currentStatus = mockStatusForBaseUrl(baseUrl);
  mockStatusByBaseUrl.set(baseUrl, {
    ...currentStatus,
    charge_control: {
      ...(currentStatus.charge_control ?? defaultMockChargeControl()),
      requested_power_path:
        next.power_path ??
        current.manual_charge.power_path ??
        currentStatus.charge_control?.requested_power_path ??
        "auto",
    },
  });
}

function mockPreviewLoopConfirmRequired(
  bound: string,
  powerFresh: boolean,
  outputPowerW10: number,
): boolean {
  return bound === "usbc" && (!powerFresh || outputPowerW10 === null || outputPowerW10 >= 20);
}

function mockPreviewBindingReason(
  requested: DeviceSettings["manual_charge"]["power_path"],
): string {
  if (requested === "auto") return "auto_dcin_fallback";
  if (requested === "dcin") return "explicit_dcin";
  return "explicit_usbc";
}

function mockPreviewReadinessState(blockedFull: boolean, confirmRequired: boolean): string {
  if (blockedFull) return "blocked";
  return confirmRequired ? "confirm_required" : "ready";
}

function mockPreviewReadinessAction(blockedFull: boolean, confirmRequired: boolean): string {
  if (blockedFull) return "none";
  return confirmRequired ? "confirm_loop" : "start";
}

function mockPreviewEvidence(
  blockedFull: boolean,
  outputPowerW10: number,
  powerFresh: boolean,
): ChargeControlDetail["evidence"] {
  if (blockedFull) {
    return [
      {
        source: "policy.full_reason",
        code: "battery_full",
        label: "Policy full reason",
        value: "full_reached",
      },
    ];
  }
  return [
    {
      source: "output_power_w10",
      code: "output_power",
      label: "Output power",
      value: outputPowerW10,
    },
    {
      source: "power_telemetry_fresh",
      code: "power_telemetry_fresh",
      label: "Power telemetry fresh",
      value: powerFresh,
    },
  ];
}

function previewMockManualChargeControl(baseUrl: string, body: unknown): ChargeControlDetail {
  const settings = mockSettingsForBaseUrl(baseUrl);
  const status = mockStatusForBaseUrl(baseUrl);
  const input = (body ?? {}) as Partial<ManualChargePreviewRequest>;
  const requested = input.power_path ?? settings.manual_charge.power_path ?? "auto";
  const bound = requested === "auto" ? "dcin" : requested;
  const outputPowerW10 = status.charge_control?.output_power_w10 ?? 0;
  const powerFresh = status.charge_control?.power_telemetry_fresh ?? true;
  const confirmRequired = mockPreviewLoopConfirmRequired(bound, powerFresh, outputPowerW10);
  const blockedFull = status.battery.soc_pct === 100;
  return {
    summary: {
      mode: status.charge_control?.mode ?? "auto",
      manual_active: status.charge_control?.manual_active ?? false,
      takeover: status.charge_control?.takeover ?? false,
      stop_inhibit: status.charge_control?.stop_inhibit ?? false,
      last_stop_reason: status.charge_control?.last_stop_reason ?? null,
      remaining_minutes: status.charge_control?.manual_active
        ? (input.timer_minutes ?? settings.manual_charge.timer_h * 60)
        : null,
      loop_override_active: false,
    },
    readiness: {
      state: mockPreviewReadinessState(blockedFull, confirmRequired),
      action: mockPreviewReadinessAction(blockedFull, confirmRequired),
      planned_path: {
        requested,
        bound,
        binding_reason: mockPreviewBindingReason(requested),
      },
      block: blockedFull
        ? {
            code: "battery_full",
            message: "Battery is already full.",
          }
        : null,
      loop_override: {
        required: confirmRequired,
        active: false,
        allowed_guards: ["low_power_start_gate", "telemetry_miss_latch", "high_output_stop_latch"],
      },
    },
    telemetry: {
      ...mockChargeTelemetry(baseUrl, status, settings),
      policy_target_ichg_ma:
        input.current_ma ?? manualChargeCurrentMa(settings.manual_charge.speed),
    },
    evidence: mockPreviewEvidence(blockedFull, outputPowerW10, powerFresh),
  };
}

function updateMockManualChargeControl(baseUrl: string, body: unknown): ChargeControlDetail {
  const currentStatus = mockStatusForBaseUrl(baseUrl);
  const currentSettings = mockSettingsForBaseUrl(baseUrl);
  const input = body as ManualChargeControlRequest | undefined;
  const currentChargeControl = currentStatus.charge_control ?? defaultMockChargeControl();
  const action = input?.action === "stop" ? "stop" : "start";
  const requestedPowerPath =
    currentSettings.manual_charge.power_path ?? currentChargeControl.requested_power_path ?? "auto";
  if (action === "start") {
    const detail = previewMockManualChargeControl(
      baseUrl,
      manualChargePreviewFromSettings(currentSettings),
    );
    if (input?.action === "start_reviewed") {
      const prefs = currentSettings.manual_charge;
      if (
        detail.summary.manual_active ||
        input.target !== prefs.target ||
        input.speed !== prefs.speed ||
        input.timer_h !== prefs.timer_h ||
        (input.power_path ?? "auto") !== (prefs.power_path ?? "auto") ||
        input.expected_bound_path !== detail.readiness.planned_path.bound ||
        input.confirm_loop !== detail.readiness.loop_override.required
      )
        throw new MainsAegisApiError({
          code: "manual_charge_preview_changed",
          message: "Manual charge preferences or readiness changed; review a new preview.",
          retryable: false,
          details: detail,
        });
      if (detail.readiness.block) {
        throw new MainsAegisApiError({
          ...detail.readiness.block,
          retryable: false,
          details: detail,
        });
      }
    }
    const needsConfirm = detail.readiness.loop_override.required && !input?.confirm_loop;
    if (needsConfirm) {
      throw new MainsAegisApiError({
        code: "loop_confirmation_required",
        message: "USB-C path requires loopback confirmation before manual charge can start",
        retryable: false,
        details: detail,
      });
    }
  }
  const nextChargeControl: ChargeControlSummary =
    action === "stop"
      ? {
          ...currentChargeControl,
          mode: "auto",
          manual_active: false,
          takeover: false,
          stop_inhibit: false,
          bound_power_path: null,
          start_state: "stopped",
        }
      : {
          ...currentChargeControl,
          mode: "manual",
          manual_active: true,
          takeover: true,
          stop_inhibit: false,
          requested_power_path: requestedPowerPath,
          bound_power_path: requestedPowerPath === "auto" ? "dcin" : requestedPowerPath,
          start_state: "running",
          output_power_w10: requestedPowerPath === "usbc" ? 24 : 0,
          power_telemetry_fresh: true,
          last_stop_reason: null,
        };
  mockStatusByBaseUrl.set(baseUrl, {
    ...currentStatus,
    charge_control: nextChargeControl,
  });
  return mockChargeControlDetailForBaseUrl(baseUrl);
}

function updateMockAdvancedPower(baseUrl: string, body: unknown) {
  if (!body || typeof body !== "object") return;
  const current = mockSettingsForBaseUrl(baseUrl);
  const next = body as Partial<AdvancedPowerSettings>;
  mockSettingsByBaseUrl.set(baseUrl, {
    ...current,
    advanced_power: {
      standby_drop_mv:
        typeof next.standby_drop_mv === "number"
          ? next.standby_drop_mv
          : current.advanced_power.standby_drop_mv,
      input_uvlo_cutoff_mv:
        typeof next.input_uvlo_cutoff_mv === "number"
          ? next.input_uvlo_cutoff_mv
          : current.advanced_power.input_uvlo_cutoff_mv,
      input_uvlo_recover_mv:
        typeof next.input_uvlo_recover_mv === "number"
          ? next.input_uvlo_recover_mv
          : current.advanced_power.input_uvlo_recover_mv,
      input_uvlo_required_samples:
        typeof next.input_uvlo_required_samples === "number"
          ? next.input_uvlo_required_samples
          : current.advanced_power.input_uvlo_required_samples,
      source_limited_enter_delta_ma:
        typeof next.source_limited_enter_delta_ma === "number"
          ? next.source_limited_enter_delta_ma
          : current.advanced_power.source_limited_enter_delta_ma,
    },
  });
}

function resetMockAdvancedPower(baseUrl: string) {
  const current = mockSettingsForBaseUrl(baseUrl);
  const defaults = defaultMockSettings(current.advanced_power_capabilities.rated_vout_mv);
  mockSettingsByBaseUrl.set(baseUrl, {
    ...current,
    advanced_power: defaults.advanced_power,
  });
}

function mockAlerts(baseUrl: string): ActiveAlertsSnapshot {
  const current = mockAlertsByBaseUrl.get(baseUrl);
  if (current) return structuredClone(current);
  const initial = { alerts: initialMockAlerts(baseUrl) };
  mockAlertsByBaseUrl.set(baseUrl, initial);
  return structuredClone(initial);
}

function initialMockAlerts(baseUrl: string): ActiveAlert[] {
  const mains: ActiveAlert = {
    alert_id: "mains_absent_dc",
    instance_id: 1,
    severity: "warning",
    sound_state: "audible",
  };
  const fault: ActiveAlert = {
    alert_id: "module_fault",
    instance_id: 2,
    severity: "critical",
    sound_state: "system_silent",
  };
  // The NAS and bridge fixtures exercise active/silenced alerts independently
  // of the status endpoint. Normal demo devices derive alerts from their mode.
  if (
    baseUrl === "mock:lab-assist" ||
    baseUrl === "mock:alerts-test" ||
    baseUrl.startsWith("mock:usb") ||
    baseUrl.startsWith("mock:devd")
  )
    return [mains, fault];
  const status = getMockStatus(baseUrl);
  if (status.mode === "fault") return [fault];
  if (!status.input.mains_present) return [mains];
  return [];
}

function muteMockAlert(baseUrl: string, path: string, body: unknown): unknown {
  const alertId = decodeURIComponent(path.split("/").at(-2) ?? "");
  const instanceId = Number((body as { instance_id?: unknown } | undefined)?.instance_id);
  const snapshot = mockAlerts(baseUrl);
  const alert = snapshot.alerts.find((item) => item.alert_id === alertId);
  if (!alert || alert.instance_id !== instanceId) {
    throw new MainsAegisApiError({
      code: "stale_alert_instance",
      message: "The alert instance changed before it could be muted.",
      retryable: false,
      details: null,
    });
  }
  const result = alert.sound_state === "muted" ? "already_muted" : "muted";
  alert.sound_state = "muted";
  mockAlertsByBaseUrl.set(baseUrl, snapshot);
  return { ok: true, ...alert, result };
}
