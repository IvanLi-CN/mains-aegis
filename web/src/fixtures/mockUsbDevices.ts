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

export type MockUsbBase = {
  identity: Identity;
  network: NetworkSummary;
  status: UpsStatus;
};
type MockSerialTimestamp = (seconds: number) => string;

function usbSerialIdentity(base: MockUsbBase, targetOverride?: Partial<DeviceTarget>): Identity {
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

function usbSerialTarget(
  identity: Identity,
  targetOverride: Partial<DeviceTarget> | undefined,
  now: string,
): DeviceTarget {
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

export function createMockUsbSerialRecord(
  targetOverride: Partial<DeviceTarget> | undefined,
  base: MockUsbBase,
  now: string,
  makeSettings: () => DeviceSettings,
  generatedTrace: (timestampAt: (seconds: number) => string) => SerialTraceEntry[],
): DeviceRecord {
  const identity = usbSerialIdentity(base, targetOverride);
  const target = usbSerialTarget(identity, targetOverride, now);
  const serialBase = Date.now() - 240_000;
  const serialTimestamp: MockSerialTimestamp = (seconds) =>
    new Date(serialBase + seconds * 1000).toISOString();
  return {
    target,
    identity,
    network: identity.network,
    settings: makeSettings(),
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
        ...generatedTrace(serialTimestamp),
      ],
    },
  };
}
