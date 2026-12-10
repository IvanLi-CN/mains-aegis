import type { SerialTraceEntry } from "../api/types";

export function usbSerialGeneratedTrace(
  timestampAt: (seconds: number) => string,
): SerialTraceEntry[] {
  return Array.from({ length: 120 }, (_, index) => {
    const step = index % 8;
    const requestIndex = step === 4 || step === 7 ? index - 1 : index;
    const context = {
      index,
      sample: index + 1,
      sequence: index + 17,
      timestamp: timestampAt(90 + index),
      requestId: `web-stream-${String(requestIndex + 1).padStart(3, "0")}`,
    };
    switch (step) {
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
  });
}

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
}: MockSerialTraceContext): SerialTraceEntry {
  return {
    id: `mock-usb-trace-generated-${sequence}`,
    timestamp,
    direction: "rx",
    kind: "frame",
    frameType: "status",
    requestId: null,
    target: null,
    summary: `status stream sample ${sample}`,
    payload: JSON.stringify({
      type: "status",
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
