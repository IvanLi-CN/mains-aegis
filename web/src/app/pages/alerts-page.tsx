import { AlertTriangle, BellRing, Loader2, RefreshCw, Volume2, VolumeX } from "lucide-react";
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  getDevdDeviceAlerts,
  getDeviceAlerts,
  getIdentity,
  muteDevdDeviceAlert,
  muteDeviceAlert,
  toErrorEnvelope,
} from "../../api/client";
import type {
  ActiveAlert,
  ActiveAlertsSnapshot,
  ConnectionState,
  DeviceRecord,
} from "../../api/types";
import { type DeviceChannelTransport, useDeviceRegistry } from "../../device-registry/context";
import { timeAgo } from "../../utils/format";
import { alertCopy } from "../shared/alert-copy";
import { activeRecordTransport, rememberedHttpBaseUrls } from "../shared/channels";
import type { ActiveAlertsViewState } from "../shared/types";

export const ACTIVE_ALERT_REFRESH_MS = 2_000;
export const ACTIVE_ALERT_REQUEST_TIMEOUT_MS = 1_500;

export function activeAlertSeverity(
  snapshot: ActiveAlertsSnapshot | null,
): "warning" | "critical" | null {
  if (!snapshot || snapshot.alerts.length === 0) return null;
  return snapshot.alerts.some((alert) => alert.severity === "critical") ? "critical" : "warning";
}

export function audibleAlertCount(snapshot: ActiveAlertsSnapshot | null): number {
  return snapshot?.alerts.filter((alert) => alert.sound_state === "audible").length ?? 0;
}

export function useActiveAlertsSnapshot(record: DeviceRecord | null): ActiveAlertsViewState {
  const { getSerialAlerts } = useDeviceRegistry();
  const deviceId = record?.target.deviceId ?? null;
  const connectionState = record?.connectionState ?? "offline";
  const [snapshot, setSnapshot] = useState<ActiveAlertsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const refreshGeneration = useRef(0);
  const refreshScope = useRef(0);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const recordRef = useRef(record);
  recordRef.current = record;
  const targets = useMemo(
    () => (record ? alertControlTargets(record) : []),
    [
      deviceId,
      record?.runtimeId,
      record?.serial?.leaseId,
      record?.serial?.baseUrl,
      record?.serial?.source,
      record?.target.baseUrl,
      record?.target.rememberedChannels?.devd?.baseUrl,
      record?.target.rememberedChannels?.devd?.devdDeviceId,
      record?.target.rememberedChannels?.http?.baseUrl,
      record?.target.rememberedChannels?.http?.fallbackBaseUrl,
      record?.target.transport,
    ],
  );

  const refresh = useCallback(
    (options?: { background?: boolean; preserveError?: boolean }) => {
      if (refreshInFlight.current) return refreshInFlight.current;
      const request = (async () => {
        const generation = ++refreshGeneration.current;
        const scope = refreshScope.current;
        await runActiveAlertsRefresh(
          {
            record,
            deviceId,
            connectionState,
            targets,
            getSerialAlerts,
            recordRef,
            isCurrent: () =>
              generation === refreshGeneration.current && scope === refreshScope.current,
            setSnapshot,
            setLastUpdated,
            setError,
            setLoading,
          },
          options,
        );
      })();
      const trackedRequest = request.finally(() => {
        if (refreshInFlight.current === trackedRequest) refreshInFlight.current = null;
      });
      refreshInFlight.current = trackedRequest;
      return trackedRequest;
    },
    [connectionState, deviceId, getSerialAlerts, targets],
  );

  useEffect(() => {
    const scope = ++refreshScope.current;
    return () => {
      if (refreshScope.current === scope) refreshScope.current += 1;
      refreshInFlight.current = null;
    };
  }, [
    deviceId,
    record?.runtimeId,
    connectionState,
    record?.target.transport,
    record?.target.baseUrl,
    record?.serial?.source,
    record?.serial?.baseUrl,
    record?.serial?.leaseId,
    record?.target.rememberedChannels?.devd?.baseUrl,
    record?.target.rememberedChannels?.devd?.devdDeviceId,
    record?.target.rememberedChannels?.http?.baseUrl,
    record?.target.rememberedChannels?.http?.fallbackBaseUrl,
  ]);

  useEffect(() => {
    setSnapshot(null);
    setLastUpdated(null);
    setError(null);
    void refresh();
    return undefined;
  }, [deviceId, refresh]);

  useEffect(() => {
    if (!deviceId || connectionState === "offline" || targets.length === 0) return undefined;
    const interval = window.setInterval(
      () => void refresh({ background: true }),
      ACTIVE_ALERT_REFRESH_MS,
    );
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refresh({ background: true });
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [connectionState, deviceId, refresh, targets]);

  return { snapshot, loading, error, lastUpdated, refresh };
}

export function AlertsPanel({
  record,
  state,
}: {
  record: DeviceRecord;
  state: ActiveAlertsViewState;
}) {
  const { muteSerialAlert } = useDeviceRegistry();
  const { snapshot, loading, error, lastUpdated, refresh } = state;
  const [muting, setMuting] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const targets = useMemo(() => alertControlTargets(record), [record]);
  const recordRef = useRef(record);
  recordRef.current = record;
  const lifecycle = useRef(0);

  useEffect(() => {
    const token = ++lifecycle.current;
    return () => {
      if (lifecycle.current === token) lifecycle.current += 1;
    };
  }, [
    record.target.deviceId,
    record.runtimeId,
    record.target.transport,
    record.target.baseUrl,
    record.serial?.source,
    record.serial?.baseUrl,
    record.serial?.leaseId,
  ]);

  const mute = async (alert: ActiveAlert) => {
    const muteKey = `${alert.alert_id}:${alert.instance_id}`;
    if (targets.length === 0 || error || alert.sound_state === "muted" || muting.has(muteKey))
      return;
    const lifecycleToken = lifecycle.current;
    const runtimeIdentity = {
      deviceId: record.target.deviceId,
      runtimeId: record.runtimeId,
      transport: activeRecordTransport(record),
      serialSource: record.serial?.source,
      serialBaseUrl: record.serial?.baseUrl,
      serialLeaseId: record.serial?.leaseId,
    };
    setMuting((current) => new Set(current).add(muteKey));
    setActionError(null);
    try {
      await muteAlertFromTargets(targets, alert, muteSerialAlert, record, {
        beforeHttpOperation: (baseUrl) => {
          const current = recordRef.current;
          return Boolean(
            current &&
              current.target.deviceId === record.target.deviceId &&
              alertRuntimeStillCurrent(current, runtimeIdentity) &&
              activeRecordTransport(current) === "http" &&
              alertHttpTargetStillCurrent(current, baseUrl),
          );
        },
        beforeTargetOperation: (target) => {
          const current = recordRef.current;
          if (
            !current ||
            current.target.deviceId !== record.target.deviceId ||
            !alertRuntimeStillCurrent(current, runtimeIdentity)
          )
            return false;
          if (target.kind === "http") return activeRecordTransport(current) === "http";
          if (target.kind === "devd")
            return (
              activeRecordTransport(current) === "devd" &&
              current.serial?.baseUrl === target.baseUrl &&
              current.serial?.source === "devd"
            );
          return activeRecordTransport(current) === "serial";
        },
      });
      if (lifecycle.current !== lifecycleToken) return;
      await refresh();
    } catch (cause) {
      if (lifecycle.current !== lifecycleToken) return;
      setActionError(alertErrorMessage(cause));
      await refresh({ preserveError: true });
    } finally {
      if (lifecycle.current === lifecycleToken)
        setMuting((current) => {
          const next = new Set(current);
          next.delete(muteKey);
          return next;
        });
    }
  };

  const alerts = snapshot?.alerts ?? [];
  return (
    <section className="info-panel alerts-panel" data-evidence-target="device-alerts">
      <div className="alerts-heading">
        <div>
          <span className="eyebrow">Active alerts</span>
          <h2>{alerts.length === 0 ? "No active alerts" : `${alerts.length} active`}</h2>
          <span className="alerts-live-status">
            Auto-updates every 2 seconds
            {lastUpdated ? ` · updated ${timeAgo(lastUpdated)}` : ""}
          </span>
        </div>
        <button
          className="icon-button"
          type="button"
          onClick={() => void refresh()}
          title="Refresh alerts"
          aria-label="Refresh alerts"
        >
          <RefreshCw size={18} className={loading ? "spin-icon" : ""} />
        </button>
      </div>
      {error || actionError ? (
        <p className="form-message is-error" role="alert">
          {actionError ?? error}
        </p>
      ) : null}
      {!loading && alerts.length === 0 && !error ? (
        <div className="alerts-empty">
          <BellRing size={24} />
          <span>All monitored conditions are clear.</span>
        </div>
      ) : null}
      <div className="alerts-list">
        {alerts.map((alert) => {
          const copy = alertCopy[alert.alert_id] ?? {
            title: alert.alert_id,
            summary: alert.summary ?? "",
          };
          const busy = muting.has(`${alert.alert_id}:${alert.instance_id}`);
          return (
            <article
              className={`alert-row is-${alert.severity}`}
              key={`${alert.alert_id}:${alert.instance_id}`}
            >
              <AlertTriangle size={20} aria-hidden="true" />
              <div className="alert-row-copy">
                <div>
                  <strong>{copy.title}</strong>
                  <span className="alert-severity">{alert.severity}</span>
                </div>
                <p>{alert.summary ?? copy.summary}</p>
              </div>
              <div className="alert-sound">
                <span>{alertSoundLabel(alert.sound_state)}</span>
                <button
                  type="button"
                  className="icon-button"
                  disabled={Boolean(error) || alert.sound_state === "muted" || busy}
                  onClick={() => void mute(alert)}
                  title={
                    error
                      ? "Refresh alerts before muting"
                      : alert.sound_state === "audible"
                        ? "Mute this alert"
                        : alertSoundLabel(alert.sound_state)
                  }
                  aria-label={`Mute ${copy.title}`}
                >
                  {busy ? (
                    <Loader2 className="spin-icon" size={18} />
                  ) : alert.sound_state === "audible" ? (
                    <Volume2 size={18} />
                  ) : (
                    <VolumeX size={18} />
                  )}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

export type AlertControlTarget =
  | { kind: "devd"; baseUrl: string; deviceId: string }
  | { kind: "http"; baseUrls: string[] }
  | { kind: "serial"; deviceId: string };

export function alertControlTargets(record: DeviceRecord): AlertControlTarget[] {
  const targets: AlertControlTarget[] = [];
  const seen = new Set<string>();
  const add = (target: AlertControlTarget) => {
    const key =
      target.kind === "http"
        ? `${target.kind}:${target.baseUrls.join(",")}`
        : `${target.kind}:${target.deviceId}:${"baseUrl" in target ? target.baseUrl : ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      targets.push(target);
    }
  };
  const httpBaseUrls = rememberedHttpBaseUrls(record);
  const active = activeRecordTransport(record);
  const addTransport = (transport: DeviceChannelTransport) => {
    if (transport === "serial") {
      if (record.serial?.source === "web_serial") {
        add({ kind: "serial", deviceId: record.target.deviceId });
      } else if (record.target.mock && record.serial?.source === "mock") {
        add({ kind: "http", baseUrls: [`mock:usb-alerts:${record.target.deviceId}`] });
      }
      return;
    }
    if (transport === "devd") {
      const baseUrl =
        record.serial?.connected && record.serial.source === "devd"
          ? record.serial.baseUrl
          : record.target.transport === "devd"
            ? record.target.baseUrl
            : record.target.rememberedChannels?.devd?.baseUrl;
      if (baseUrl) {
        add({
          kind: "devd",
          baseUrl,
          deviceId: record.target.rememberedChannels?.devd?.devdDeviceId ?? record.target.deviceId,
        });
      }
      return;
    }
    if (httpBaseUrls.length > 0) add({ kind: "http", baseUrls: httpBaseUrls });
  };
  if (active) addTransport(active);
  for (const transport of ["devd", "http", "serial"] as DeviceChannelTransport[]) {
    if (transport !== active) addTransport(transport);
  }
  return targets;
}

async function withAlertTargetFallback<T>(
  targets: AlertControlTarget[],
  operation: (target: AlertControlTarget) => Promise<T>,
  beforeOperation?: (target: AlertControlTarget) => boolean,
): Promise<T> {
  let lastError: unknown = null;
  for (const target of targets) {
    try {
      if (beforeOperation && !beforeOperation(target)) throw staleAlertOperationError();
      return await operation(target);
    } catch (cause) {
      lastError = cause;
      if (!toErrorEnvelope(cause).retryable) throw cause;
    }
  }
  throw lastError ?? new Error("No alerts transport is available");
}

async function withAlertHttpFallback<T>(
  record: DeviceRecord,
  baseUrls: string[],
  operation: (baseUrl: string) => Promise<T>,
  options: {
    allowFallback?: boolean;
    beforeOperation?: (baseUrl: string) => boolean;
  } = {},
): Promise<T> {
  let lastError: unknown = null;
  const candidates = options.allowFallback === false ? baseUrls.slice(0, 1) : baseUrls;
  const expectedDeviceId = record.identity?.device_id ?? record.target.deviceId;
  const bridgeAuth = record.target.bridgeAuth ? { bridgeAuth: true } : undefined;
  for (const baseUrl of candidates) {
    try {
      if (options.beforeOperation && !options.beforeOperation(baseUrl))
        throw staleAlertOperationError();
      if (!baseUrl.startsWith("mock:")) {
        const identity = await getIdentity(baseUrl, undefined, {
          ...bridgeAuth,
          timeoutMs: ACTIVE_ALERT_REQUEST_TIMEOUT_MS,
        });
        if (identity.device_id !== expectedDeviceId)
          throw alertIdentityMismatchError(identity.device_id, expectedDeviceId);
      }
      if (options.beforeOperation && !options.beforeOperation(baseUrl))
        throw staleAlertOperationError();
      return await operation(baseUrl);
    } catch (cause) {
      lastError = cause;
      if (!toErrorEnvelope(cause).retryable) throw cause;
    }
  }
  throw lastError ?? new Error("No HTTP alerts transport is available");
}

export function alertHttpTargetStillCurrent(record: DeviceRecord, baseUrl: string): boolean {
  return baseUrl.startsWith("mock:") || rememberedHttpBaseUrls(record).includes(baseUrl);
}

export function alertTargetStillCurrent(record: DeviceRecord, target: AlertControlTarget): boolean {
  if (target.kind === "http")
    return target.baseUrls.some((baseUrl) => alertHttpTargetStillCurrent(record, baseUrl));
  if (target.kind === "devd") {
    const remembered = record.target.rememberedChannels?.devd;
    return Boolean(
      (record.serial?.source === "devd" &&
        record.serial.baseUrl === target.baseUrl &&
        record.serial.leaseId) ||
        (remembered?.baseUrl === target.baseUrl && remembered.devdDeviceId === target.deviceId),
    );
  }
  return Boolean(
    record.serial?.source === "web_serial" ||
      (record.target.mock && record.serial?.source === "mock"),
  );
}

export function alertRuntimeStillCurrent(
  record: DeviceRecord,
  expected: {
    deviceId: string;
    runtimeId?: string;
    transport: DeviceChannelTransport | null;
    serialSource?: NonNullable<DeviceRecord["serial"]>["source"];
    serialBaseUrl?: string;
    serialLeaseId?: string;
  },
): boolean {
  if (record.target.deviceId !== expected.deviceId) return false;
  if (record.runtimeId !== undefined || expected.runtimeId !== undefined)
    return record.runtimeId === expected.runtimeId;
  return (
    activeRecordTransport(record) === expected.transport &&
    record.serial?.source === expected.serialSource &&
    record.serial?.baseUrl === expected.serialBaseUrl &&
    record.serial?.leaseId === expected.serialLeaseId
  );
}

export async function readAlertsFromTargets(
  targets: AlertControlTarget[],
  getSerialAlerts: (deviceId: string) => Promise<ActiveAlertsSnapshot>,
  record: DeviceRecord,
  options: {
    beforeHttpOperation?: (baseUrl: string) => boolean;
    beforeTargetOperation?: (target: AlertControlTarget) => boolean;
  } = {},
): Promise<ActiveAlertsSnapshot> {
  return withAlertTargetFallback(
    targets,
    (target) =>
      target.kind === "devd"
        ? getDevdDeviceAlerts(target.baseUrl, target.deviceId, {
            timeoutMs: ACTIVE_ALERT_REQUEST_TIMEOUT_MS,
          })
        : target.kind === "serial"
          ? getSerialAlerts(target.deviceId)
          : withAlertHttpFallback(
              record,
              target.baseUrls,
              (baseUrl) =>
                getDeviceAlerts(baseUrl, {
                  timeoutMs: ACTIVE_ALERT_REQUEST_TIMEOUT_MS,
                }),
              {
                beforeOperation: (baseUrl) =>
                  (!options.beforeHttpOperation || options.beforeHttpOperation(baseUrl)) &&
                  (!options.beforeTargetOperation || options.beforeTargetOperation(target)),
              },
            ),
    options.beforeTargetOperation,
  );
}

async function muteAlertFromTargets(
  targets: AlertControlTarget[],
  alert: ActiveAlert,
  muteSerialAlert: (deviceId: string, alertId: string, instanceId: number) => Promise<unknown>,
  record: DeviceRecord,
  options: {
    beforeHttpOperation?: (baseUrl: string) => boolean;
    beforeTargetOperation?: (target: AlertControlTarget) => boolean;
  } = {},
): Promise<void> {
  await withAlertTargetFallback(
    targets,
    (target) =>
      target.kind === "devd"
        ? muteDevdDeviceAlert(target.baseUrl, target.deviceId, alert.alert_id, alert.instance_id)
        : target.kind === "serial"
          ? muteSerialAlert(target.deviceId, alert.alert_id, alert.instance_id)
          : withAlertHttpFallback(
              record,
              target.baseUrls,
              (baseUrl) => muteDeviceAlert(baseUrl, alert.alert_id, alert.instance_id),
              {
                allowFallback: false,
                beforeOperation: (baseUrl) =>
                  (!options.beforeHttpOperation || options.beforeHttpOperation(baseUrl)) &&
                  (!options.beforeTargetOperation || options.beforeTargetOperation(target)),
              },
            ),
    options.beforeTargetOperation,
  );
}

export function staleAlertOperationError(): Error & {
  envelope: ReturnType<typeof toErrorEnvelope>;
} {
  const error = new Error("The alert transport changed before the request started") as Error & {
    envelope: ReturnType<typeof toErrorEnvelope>;
  };
  error.envelope = {
    code: "stale_alert_operation",
    message: error.message,
    retryable: false,
    details: null,
  };
  return error;
}

export function alertIdentityMismatchError(
  actual: string,
  expected: string,
): Error & {
  envelope: ReturnType<typeof toErrorEnvelope>;
} {
  const error = new Error(
    `HTTP endpoint resolved to unexpected device ${actual}; expected ${expected}`,
  ) as Error & { envelope: ReturnType<typeof toErrorEnvelope> };
  error.envelope = {
    code: "device_identity_mismatch",
    message: error.message,
    retryable: false,
    details: { actual, expected },
  };
  return error;
}

export function alertErrorClearsSnapshot(cause: unknown): boolean {
  const code = toErrorEnvelope(cause).code;
  return code === "unsupported" || code === "unsupported_operation";
}

export function alertSoundLabel(sound: ActiveAlert["sound_state"]): string {
  if (sound === "audible") return "Sounding";
  if (sound === "muted") return "Muted";
  if (sound === "system_silent") return "System silent";
  return "Policy silent";
}

export function alertErrorMessage(cause: unknown): string {
  const envelope = toErrorEnvelope(cause);
  if (envelope.code === "unsupported_operation" || envelope.code === "unsupported") {
    return "Alerts are unavailable on this firmware. Upgrade the device to enable per-alert muting.";
  }
  if (envelope.code.includes("stale")) {
    return "The alert changed before it could be muted. The list has been refreshed.";
  }
  if (envelope.code.includes("inactive")) {
    return "The alert cleared before it could be muted. The list has been refreshed.";
  }
  return `${envelope.code}: ${envelope.message}`;
}

function unavailableAlertsMessage(
  deviceId: string | null,
  offline: boolean,
  hasTargets: boolean,
): string | null {
  if (!deviceId) return null;
  if (offline) return "Device offline. Reconnect to view or mute active alerts.";
  if (!hasTargets) return "This connected device does not expose the alerts contract yet.";
  return null;
}

function activeAlertsHttpGuard(
  recordRef: { current: DeviceRecord | null },
  deviceId: string,
): (baseUrl: string) => boolean {
  return (baseUrl) => {
    const current = recordRef.current;
    return Boolean(
      current &&
        current.target.deviceId === deviceId &&
        alertHttpTargetStillCurrent(current, baseUrl),
    );
  };
}

function activeAlertsTargetGuard(
  recordRef: { current: DeviceRecord | null },
  deviceId: string,
): (target: AlertControlTarget) => boolean {
  return (target) => {
    const current = recordRef.current;
    return Boolean(
      current && current.target.deviceId === deviceId && alertTargetStillCurrent(current, target),
    );
  };
}

type ActiveAlertsRefreshContext = {
  record: DeviceRecord | null;
  deviceId: string | null;
  connectionState: ConnectionState;
  targets: AlertControlTarget[];
  getSerialAlerts: (deviceId: string) => Promise<ActiveAlertsSnapshot>;
  recordRef: { current: DeviceRecord | null };
  isCurrent: () => boolean;
  setSnapshot: Dispatch<SetStateAction<ActiveAlertsSnapshot | null>>;
  setLastUpdated: Dispatch<SetStateAction<string | null>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
};

async function runActiveAlertsRefresh(
  ctx: ActiveAlertsRefreshContext,
  options?: { background?: boolean; preserveError?: boolean },
): Promise<void> {
  const { isCurrent } = ctx;
  if (
    !ctx.record ||
    !ctx.deviceId ||
    ctx.connectionState === "offline" ||
    ctx.targets.length === 0
  ) {
    if (!isCurrent()) return;
    ctx.setSnapshot(null);
    ctx.setLastUpdated(null);
    ctx.setLoading(false);
    ctx.setError(
      unavailableAlertsMessage(
        ctx.deviceId,
        ctx.connectionState === "offline",
        ctx.targets.length > 0,
      ),
    );
    return;
  }
  if (!options?.background && isCurrent()) ctx.setLoading(true);
  try {
    const nextSnapshot = await readAlertsFromTargets(ctx.targets, ctx.getSerialAlerts, ctx.record, {
      beforeHttpOperation: activeAlertsHttpGuard(ctx.recordRef, ctx.deviceId),
      beforeTargetOperation: activeAlertsTargetGuard(ctx.recordRef, ctx.deviceId),
    });
    if (!isCurrent()) return;
    ctx.setSnapshot(nextSnapshot);
    ctx.setLastUpdated(new Date().toISOString());
    if (!options?.preserveError) ctx.setError(null);
  } catch (cause) {
    if (!isCurrent()) return;
    if (alertErrorClearsSnapshot(cause)) {
      ctx.setSnapshot(null);
      ctx.setLastUpdated(null);
    }
    ctx.setError(alertErrorMessage(cause));
  } finally {
    if (isCurrent()) ctx.setLoading(false);
  }
}
