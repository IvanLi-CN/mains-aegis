import type { SerialTraceEntry } from "../api/types";

export type MockSerialTraceContext = {
  index: number;
  sample: number;
  sequence: number;
  timestamp: string;
  requestId: string;
};

export function usbSerialStatusSampleTrace({
  index,
  sample,
  sequence,
  timestamp,
  requestId,
}: MockSerialTraceContext): SerialTraceEntry {
  return {
    id: `mock-usb-trace-generated-${sequence}`,
    timestamp,
    direction: "rx",
    kind: "frame",
    frameType: "status",
    requestId,
    target: null,
    summary: `status stream sample ${sample}`,
    payload: JSON.stringify({
      type: "status",
      request_id: requestId,
      mode: "standby",
      battery: { soc_pct: 67 - (index % 4) },
      output: {
        active: "both",
        out_a_mv: 12040 + (index % 18),
        out_a_ma: 18 + (index % 9),
      },
    }),
  };
}

export function usbSerialTelemetryLogTrace({
  index,
  sample,
  sequence,
  timestamp,
}: MockSerialTraceContext): SerialTraceEntry {
  return {
    id: `mock-usb-trace-generated-${sequence}`,
    timestamp,
    direction: "rx",
    kind: "frame",
    frameType: "log",
    requestId: null,
    target: "telemetry",
    summary: `telemetry log sample ${sample}`,
    payload: JSON.stringify({
      type: "log",
      level: index % 16 === 1 ? "warn" : "debug",
      target: "telemetry",
      message: `out_a=${12040 + (index % 18)}mV current=${18 + (index % 9)}mA`,
    }),
  };
}

export function usbSerialRawTelemetryTrace({
  index,
  sample,
  sequence,
  timestamp,
}: MockSerialTraceContext): SerialTraceEntry {
  return {
    id: `mock-usb-trace-generated-${sequence}`,
    timestamp,
    direction: "rx",
    kind: "raw",
    frameType: null,
    requestId: null,
    target: null,
    summary: "raw CDC telemetry line",
    payload: `[INFO ] telemetry sample=${sample} ch=out_a vbus_mv=${12040 + (index % 18)} current_ma=${18 + (index % 9)}`,
  };
}

export function usbSerialStatusPollRequestTrace({
  sample,
  sequence,
  timestamp,
  requestId,
}: MockSerialTraceContext): SerialTraceEntry {
  return {
    id: `mock-usb-trace-generated-${sequence}`,
    timestamp,
    direction: "tx",
    kind: "frame",
    frameType: "request",
    requestId,
    target: "status",
    summary: `poll status request ${sample}`,
    payload: JSON.stringify({
      type: "request",
      request_id: requestId,
      target: "status.get",
    }),
  };
}

export function usbSerialStatusPollResponseTrace({
  sample,
  sequence,
  timestamp,
  requestId,
}: MockSerialTraceContext): SerialTraceEntry {
  return {
    id: `mock-usb-trace-generated-${sequence}`,
    timestamp,
    direction: "rx",
    kind: "frame",
    frameType: "response",
    requestId,
    target: "status",
    summary: `poll status response ${sample}`,
    payload: JSON.stringify({
      type: "response",
      request_id: requestId,
      ok: true,
      target: "status.get",
    }),
  };
}

export function usbSerialIgnoredConsoleTrace({
  sample,
  sequence,
  timestamp,
}: MockSerialTraceContext): SerialTraceEntry {
  return {
    id: `mock-usb-trace-generated-${sequence}`,
    timestamp,
    direction: "rx",
    kind: "ignored",
    frameType: null,
    requestId: null,
    target: null,
    summary: "ignored legacy console line",
    payload: `rst:0x1 boot:0x13 legacy diagnostic sample=${sample}`,
  };
}

export function usbSerialSettingsRequestTrace({
  sample,
  sequence,
  timestamp,
  requestId,
}: MockSerialTraceContext): SerialTraceEntry {
  return {
    id: `mock-usb-trace-generated-${sequence}`,
    timestamp,
    direction: "tx",
    kind: "frame",
    frameType: "request",
    requestId,
    target: "settings",
    summary: `settings update request ${sample}`,
    payload: JSON.stringify({
      type: "request",
      request_id: requestId,
      op: "set_log_level",
      display: { log_level: sample % 3 === 0 ? "trace" : "debug" },
    }),
  };
}

export function usbSerialSettingsResponseTrace({
  index,
  sample,
  sequence,
  timestamp,
  requestId,
}: MockSerialTraceContext): SerialTraceEntry {
  return {
    id: `mock-usb-trace-generated-${sequence}`,
    timestamp,
    direction: "rx",
    kind: "frame",
    frameType: index % 24 === 7 ? "error" : "response",
    requestId,
    target: "settings",
    summary:
      index % 24 === 7
        ? `settings validation warning ${sample}`
        : `settings update accepted ${sample}`,
    payload: JSON.stringify(
      index % 24 === 7
        ? {
            type: "error",
            request_id: requestId,
            code: "demo_validation",
            message: "demo warning sample",
          }
        : {
            type: "response",
            request_id: requestId,
            ok: true,
            result: { log_level: sample % 3 === 0 ? "trace" : "debug" },
          },
    ),
  };
}
