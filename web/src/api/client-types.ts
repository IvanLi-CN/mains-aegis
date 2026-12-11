import type { SerialLogEntry, SerialTraceEntry, UpsStatus } from "./types";

export type RequestOptions = {
  bridgeAuth?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  expectedDeviceId?: string;
};

export type DevdSerialEvent = {
  id: string;
  timestamp: string;
  device_id: string | null;
  kind: "serial_trace" | "serial_log" | "monitor" | string;
  message: string;
  payload: {
    trace?: SerialTraceEntry;
    log?: SerialLogEntry;
    status?: UpsStatus;
    [key: string]: unknown;
  };
};

export type DevdSerialEventStream = {
  close: () => void;
};

export type DevdDeviceEvent = {
  id: string;
  timestamp: string;
  device_id: string | null;
  kind: string;
  message: string;
  payload: unknown;
};
