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
import {
  devdBaseUrlForRecord,
  devdDeviceIdForRecord,
  isDevdWriteAvailable,
} from "../../device-registry/registry-channels";
import { timeAgo } from "../../utils/format";
import { getAlertCopy } from "../shared/alert-copy";
import { activeRecordTransport, rememberedHttpBaseUrls } from "../shared/channels";
import type { ActiveAlertsViewState, VerifiedAlertsTarget } from "../shared/types";

export const ACTIVE_ALERT_REFRESH_MS = 2_000;
export const ACTIVE_ALERT_REQUEST_TIMEOUT_MS = 1_500;

export function audibleAlertCount(snapshot: ActiveAlertsSnapshot | null): number {
  return snapshot?.alerts.filter((alert) => alert.sound_state === "audible").length ?? 0;
}

export function useActiveAlertsSnapshot(record: DeviceRecord | null): ActiveAlertsViewState {
  const { getSerialAlerts } = useDeviceRegistry();
  const deviceId = record?.target.deviceId ?? null;
  const connectionState = record?.connectionState ?? "offline";
  const [read, setRead] = useState<VerifiedAlertsRead | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const refreshGeneration = useRef(0);
  const refreshScope = useRef(0);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const queuedRefresh = useRef<Promise<void> | null>(null);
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
      record?.serial?.connected,
      record?.target.baseUrl,
      record?.target.rememberedChannels?.devd?.baseUrl,
      record?.target.rememberedChannels?.devd?.devdDeviceId,
      record?.target.rememberedChannels?.http?.baseUrl,
      record?.target.rememberedChannels?.http?.fallbackBaseUrl,
      record?.target.transport,
    ],
  );

  const refresh = useCallback(
    function refreshAlerts(
      options?: Parameters<ActiveAlertsViewState["refresh"]>[0],
    ): Promise<void> {
      const inFlight = refreshInFlight.current;
      if (inFlight) {
        if (!options?.afterWrite) return inFlight;
        const scope = refreshScope.current;
        queuedRefresh.current ??= inFlight.then(() => {
          if (scope !== refreshScope.current) return;
          queuedRefresh.current = null;
          return refreshAlerts();
        });
        return queuedRefresh.current;
      }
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
            setRead,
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
      queuedRefresh.current = null;
    };
  }, [
    deviceId,
    record?.runtimeId,
    connectionState,
    record?.target.transport,
    record?.target.baseUrl,
    record?.serial?.source,
    record?.serial?.connected,
    record?.serial?.baseUrl,
    record?.serial?.leaseId,
    record?.target.rememberedChannels?.devd?.baseUrl,
    record?.target.rememberedChannels?.devd?.devdDeviceId,
    record?.target.rememberedChannels?.http?.baseUrl,
    record?.target.rememberedChannels?.http?.fallbackBaseUrl,
  ]);

  useEffect(() => {
    setRead(null);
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

  return {
    snapshot: read?.snapshot ?? null,
    target: read?.target,
    loading,
    error,
    lastUpdated,
    refresh,
  };
}

export function AlertsPanel({
  record,
  state,
}: {
  record: DeviceRecord;
  state: ActiveAlertsViewState;
}) {
  const { muteSerialAlert } = useDeviceRegistry();
  const { snapshot, target, loading, error, lastUpdated, refresh } = state;
  const [muting, setMuting] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const recordRef = useRef(record);
  recordRef.current = record;
  const lifecycle = useRef(0);

  useEffect(() => {
    const token = ++lifecycle.current;
    setMuting(new Set());
    setActionError(null);
    return () => {
      if (lifecycle.current === token) lifecycle.current += 1;
    };
  }, [
    record.target.deviceId,
    record.runtimeId,
    record.connectionState,
    record.target.transport,
    record.target.baseUrl,
    record.serial?.source,
    record.serial?.baseUrl,
    record.serial?.leaseId,
    record.serial?.connected,
  ]);

  const mute = async (alert: ActiveAlert) => {
    const muteKey = `${alert.alert_id}:${alert.instance_id}`;
    if (
      !target ||
      !alertCanMute(record, target) ||
      error ||
      alert.sound_state === "muted" ||
      muting.has(muteKey)
    )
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
      await muteAlertAtTarget(
        target,
        alert,
        muteSerialAlert,
        record,
        () =>
          lifecycle.current === lifecycleToken &&
          alertRuntimeStillCurrent(recordRef.current, runtimeIdentity) &&
          alertCanMute(recordRef.current, target),
      );
      if (lifecycle.current !== lifecycleToken) return;
      await refresh({ afterWrite: true });
    } catch (cause) {
      if (lifecycle.current !== lifecycleToken) return;
      setActionError(alertErrorMessage(cause));
      await refresh({ afterWrite: true });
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
  const canMute = target && alertCanMute(record, target) && !error;
  return (
    <section className="info-panel alerts-panel" data-evidence-target="device-alerts">
      <div className="alerts-heading">
        <div>
          <span className="eyebrow">Active alerts</span>
          <h2>
            {error
              ? "Alerts unavailable"
              : !snapshot
                ? "Waiting for alerts"
                : alerts.length === 0
                  ? "No active alerts"
                  : `${alerts.length} active`}
          </h2>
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
      {snapshot && !loading && alerts.length === 0 && !error ? (
        <div className="alerts-empty">
          <BellRing size={24} />
          <span>All monitored conditions are clear.</span>
        </div>
      ) : null}
      <div className="alerts-list">
        {alerts.map((alert) => {
          const copy = getAlertCopy(alert);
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
                  disabled={!canMute || alert.sound_state === "muted" || busy}
                  onClick={() => void mute(alert)}
                  title={
                    !canMute
                      ? "A current alert snapshot and writable connection are required"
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
  const active = activeRecordTransport(record);
  for (const transport of new Set<DeviceChannelTransport | null>([
    active,
    "devd",
    "http",
    "serial",
  ])) {
    if (transport === null) continue;
    const target = alertTargetForTransport(record, transport);
    if (target) targets.push(target);
  }
  return targets;
}

function alertTargetForTransport(
  record: DeviceRecord,
  transport: DeviceChannelTransport,
): AlertControlTarget | null {
  const deviceId = record.target.deviceId;
  if (transport === "serial") {
    if (record.serial?.source === "web_serial") return { kind: "serial", deviceId };
    if (record.target.mock && record.serial?.source === "mock")
      return { kind: "http", baseUrls: [`mock:usb-alerts:${deviceId}`] };
    return null;
  }
  if (transport === "devd") {
    const baseUrl = devdBaseUrlForRecord(record);
    return baseUrl === null
      ? null
      : { kind: "devd", baseUrl, deviceId: devdDeviceIdForRecord(record) ?? deviceId };
  }
  const baseUrls = rememberedHttpBaseUrls(record);
  return baseUrls.length > 0 ? { kind: "http", baseUrls } : null;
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
        (record.serial.baseUrl ?? "") === target.baseUrl &&
        record.serial.connected &&
        record.serial.leaseId &&
        (devdDeviceIdForRecord(record) ?? record.target.deviceId) === target.deviceId) ||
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

type AlertReadOptions = {
  beforeHttpOperation?: (baseUrl: string) => boolean;
  beforeTargetOperation?: (target: AlertControlTarget) => boolean;
};

export async function readAlertsFromTargets(
  targets: AlertControlTarget[],
  getSerialAlerts: (deviceId: string) => Promise<ActiveAlertsSnapshot>,
  record: DeviceRecord,
  options?: AlertReadOptions,
): Promise<ActiveAlertsSnapshot> {
  return (await readVerifiedAlerts(targets, getSerialAlerts, record, options)).snapshot;
}

type VerifiedAlertsRead = { snapshot: ActiveAlertsSnapshot; target: VerifiedAlertsTarget };

async function readVerifiedAlerts(
  targets: AlertControlTarget[],
  getSerialAlerts: (deviceId: string) => Promise<ActiveAlertsSnapshot>,
  record: DeviceRecord,
  options: AlertReadOptions = {},
): Promise<VerifiedAlertsRead> {
  return withAlertTargetFallback(
    targets,
    async (target): Promise<VerifiedAlertsRead> => {
      const timeoutMs = ACTIVE_ALERT_REQUEST_TIMEOUT_MS;
      if (target.kind === "devd")
        return {
          target,
          snapshot: await getDevdDeviceAlerts(target.baseUrl, target.deviceId, { timeoutMs }),
        };
      if (target.kind === "serial")
        return { target, snapshot: await getSerialAlerts(target.deviceId) };
      return withAlertHttpFallback(
        record,
        target.baseUrls,
        async (baseUrl) => ({
          snapshot: await getDeviceAlerts(baseUrl, {
            timeoutMs,
            bridgeAuth: record.target.bridgeAuth,
          }),
          target: { kind: "http", baseUrl },
        }),
        {
          beforeOperation: (baseUrl) =>
            (!options.beforeHttpOperation || options.beforeHttpOperation(baseUrl)) &&
            (!options.beforeTargetOperation || options.beforeTargetOperation(target)),
        },
      );
    },
    options.beforeTargetOperation,
  );
}

function alertCanMute(record: DeviceRecord, target: VerifiedAlertsTarget): boolean {
  if (record.connectionState !== "online") return false;
  if (target.kind === "http") return alertHttpTargetStillCurrent(record, target.baseUrl);
  if (target.kind === "devd")
    return (
      isDevdWriteAvailable(record) &&
      devdBaseUrlForRecord(record) === target.baseUrl &&
      alertTargetStillCurrent(record, target)
    );
  return record.serial?.source === "web_serial" && record.serial.connected;
}

async function muteAlertAtTarget(
  target: VerifiedAlertsTarget,
  alert: ActiveAlert,
  muteSerialAlert: (deviceId: string, alertId: string, instanceId: number) => Promise<unknown>,
  record: DeviceRecord,
  beforeOperation: () => boolean,
): Promise<void> {
  if (!beforeOperation()) throw staleAlertOperationError();
  if (target.kind === "devd") {
    await muteDevdDeviceAlert(target.baseUrl, target.deviceId, alert.alert_id, alert.instance_id);
  } else if (target.kind === "serial") {
    await muteSerialAlert(target.deviceId, alert.alert_id, alert.instance_id);
  } else {
    await withAlertHttpFallback(
      record,
      [target.baseUrl],
      (baseUrl) =>
        muteDeviceAlert(baseUrl, alert.alert_id, alert.instance_id, {
          bridgeAuth: record.target.bridgeAuth,
        }),
      { beforeOperation },
    );
  }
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
  setRead: Dispatch<SetStateAction<VerifiedAlertsRead | null>>;
  setLastUpdated: Dispatch<SetStateAction<string | null>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setLoading: Dispatch<SetStateAction<boolean>>;
};

async function runActiveAlertsRefresh(
  ctx: ActiveAlertsRefreshContext,
  options?: { background?: boolean },
): Promise<void> {
  const { isCurrent } = ctx;
  if (
    !ctx.record ||
    !ctx.deviceId ||
    ctx.connectionState === "offline" ||
    ctx.targets.length === 0
  ) {
    if (!isCurrent()) return;
    ctx.setRead(null);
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
    const read = await readVerifiedAlerts(ctx.targets, ctx.getSerialAlerts, ctx.record, {
      beforeHttpOperation: activeAlertsHttpGuard(ctx.recordRef, ctx.deviceId),
      beforeTargetOperation: activeAlertsTargetGuard(ctx.recordRef, ctx.deviceId),
    });
    if (!isCurrent()) return;
    ctx.setRead(read);
    ctx.setLastUpdated(new Date().toISOString());
    ctx.setError(null);
  } catch (cause) {
    if (!isCurrent()) return;
    if (alertErrorClearsSnapshot(cause)) {
      ctx.setRead(null);
      ctx.setLastUpdated(null);
    }
    ctx.setError(alertErrorMessage(cause));
  } finally {
    if (isCurrent()) ctx.setLoading(false);
  }
}
