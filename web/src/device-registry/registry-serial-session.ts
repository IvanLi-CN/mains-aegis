import type { SerialLogEntry, SerialTraceEntry } from "../api/types";
import type {
  SerialFrame,
  SerialLogFrame,
  SerialStatusFrame,
  SerialTraceEvent,
  WebSerialTransport,
} from "../serial/transport";
import type { DeviceRegistryCore } from "./registry-core";
import { appendSerialLog, appendSerialTrace, liveStatusErrorState } from "./registry-records";
import { serialLogFromFrame, serialTraceFromEvent } from "./registry-serial";

export function handleSerialFrame(
  core: DeviceRegistryCore,
  frame: SerialFrame,
  deviceId: string | null,
): void {
  if (frame.type === "status") {
    updateSerialStatus(core, frame, deviceId);
    return;
  }
  if (frame.type === "log") {
    appendSerialLogToSession(core, frame, deviceId);
    return;
  }
  if (frame.type === "error") {
    const requestLog = serialLogFromFrame({
      type: "log",
      level: "error",
      target: "usb_cdc",
      message: `${frame.error.code}: ${frame.error.message}`,
    });
    appendSerialLogToSession(core, requestLog, deviceId);
  }
}

export function findSessionDeviceId(
  core: DeviceRegistryCore,
  session: WebSerialTransport,
): string | null {
  for (const [deviceId, candidate] of core.serialSessions.current.entries()) {
    if (candidate === session) return deviceId;
  }
  return null;
}

function updateSerialStatus(
  core: DeviceRegistryCore,
  frame: SerialStatusFrame,
  deviceId: string | null,
): void {
  if (!deviceId) return;
  core.setRecords((current) =>
    current.map((record) =>
      record.target.deviceId === deviceId && record.serial?.connected
        ? {
            ...record,
            status: frame.status,
            connectionState: "online",
            streamState: "streaming",
            ...liveStatusErrorState(record),
            lastUpdated: new Date().toISOString(),
          }
        : record,
    ),
  );
}

export function appendSerialLogToSession(
  core: DeviceRegistryCore,
  frame: SerialLogFrame | SerialLogEntry,
  deviceId: string | null,
): void {
  if (!deviceId) return;
  const entry = "timestamp" in frame ? frame : serialLogFromFrame(frame);
  core.setRecords((current) =>
    current.map((record) =>
      record.target.deviceId === deviceId && record.serial?.connected
        ? appendSerialLog(record, entry)
        : record,
    ),
  );
}

export function appendSerialTraceToSession(
  core: DeviceRegistryCore,
  entry: SerialTraceEvent | SerialTraceEntry,
  deviceId: string | null,
): void {
  if (!deviceId) return;
  const trace = "timestamp" in entry ? entry : serialTraceFromEvent(entry);
  core.setRecords((current) =>
    current.map((record) =>
      record.target.deviceId === deviceId && record.serial?.connected
        ? appendSerialTrace(record, trace)
        : record,
    ),
  );
}

export function appendSerialStatusToSession(
  core: DeviceRegistryCore,
  status: SerialStatusFrame["status"],
  deviceId: string | null,
): void {
  if (!deviceId) return;
  core.setRecords((current) =>
    current.map((record) =>
      record.target.deviceId === deviceId && record.serial?.connected
        ? {
            ...record,
            status,
            network: record.network
              ? {
                  ...record.network,
                  state: status.network.state,
                  ipv4: status.network.ipv4,
                  last_error: status.network.last_error,
                }
              : record.network,
            connectionState: "online",
            streamState: "streaming",
            ...liveStatusErrorState(record),
            lastUpdated: new Date().toISOString(),
          }
        : record,
    ),
  );
}
