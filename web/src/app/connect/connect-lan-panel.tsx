import { Globe2, Radio, Search, Server } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";

import { getIdentity, normalizeBaseUrl, toErrorEnvelope } from "../../api/client";
import type { DeviceRecord } from "../../api/types";
import { useDeviceRegistry } from "../../device-registry/context";
import {
  ButtonLabel,
  ConnectionCallout,
  errorFeedback,
  FeedbackMessage,
  ScanActionRow,
  successFeedback,
} from "../shared/feedback";
import { deviceDefaultHref, deviceHref, navigate } from "../shared/route";
import type { ScanProgress, UiFeedback } from "../shared/types";
import {
  type BrowserLanCapability,
  type ConnectDemoPreset,
  type ConnectRuntimeMode,
  credentiallessInputProps,
  expandIpv4Cidr,
  isLanIdentityCandidate,
  resolveManualHttpRememberedChannel,
  type ScanCandidate,
  type ScanState,
} from "./connect-runtime";

export type LanConnectModel = {
  target: string;
  setTarget: (value: string) => void;
  alias: string;
  setAlias: (value: string) => void;
  location: string;
  setLocation: (value: string) => void;
  cidr: string;
  setCidr: (value: string) => void;
  message: UiFeedback | null;
  scanState: ScanState;
  busy: boolean;
  onSubmit: (event: FormEvent) => Promise<void>;
  onScanSubmit: (event: FormEvent) => Promise<void>;
  onScanCandidateAdd: (candidate: ScanCandidate) => Promise<void>;
  dismissMessage: () => void;
  dismissScanMessage: () => void;
};

function browserLanCapabilityFeedback(
  capability: BrowserLanCapability,
  runtimeMode: ConnectRuntimeMode,
): UiFeedback {
  return errorFeedback({
    code: "browser_lan_capability_required",
    message: capability.reason ?? "Use Chrome 142+ in a secure context for LAN access.",
    retryable: false,
    details: { runtimeMode },
  });
}

function invalidCidrFeedback(cidr: string, error: unknown): UiFeedback {
  return errorFeedback({
    code: "invalid_cidr",
    message:
      error instanceof Error ? error.message : "Use a valid IPv4 CIDR that expands to 2-256 hosts.",
    retryable: false,
    details: { cidr },
  });
}

function scanResultFeedback(cidr: string, count: number): UiFeedback | null {
  // An empty scan is not a connection failure; the panel renders its own
  // "No LAN candidates" state for it.
  return count > 0
    ? successFeedback(`Found ${count} device${count === 1 ? "" : "s"} in ${cidr}`)
    : null;
}

async function scanLanHosts(
  hosts: string[],
  records: DeviceRecord[],
  onProgress?: (progress: ScanProgress) => void,
  hostDelayMs = 0,
): Promise<ScanCandidate[]> {
  const limit = 8;
  const timeoutMs = 800;
  const total = hosts.length;
  let completed = 0;
  const pendingHosts = [...hosts];
  const candidates = new Map<string, ScanCandidate>();
  const worker = async () => {
    while (pendingHosts.length > 0) {
      const nextHost = pendingHosts.shift();
      if (!nextHost) return;
      if (hostDelayMs > 0) await delay(hostDelayMs);
      const fallbackBaseUrl = normalizeBaseUrl(nextHost);
      try {
        const identity = await getIdentity(fallbackBaseUrl, undefined, {
          timeoutMs,
        });
        if (!isLanIdentityCandidate(identity)) {
          continue;
        }
        const mdnsHost = identity.hostname_fqdn?.trim() || identity.hostname?.trim() || null;
        const mdnsBaseUrl = mdnsHost ? normalizeBaseUrl(mdnsHost) : fallbackBaseUrl;
        const existingRecord =
          records.find((record) => record.target.deviceId === identity.device_id) ?? null;
        candidates.set(identity.device_id, {
          key: identity.device_id,
          deviceId: identity.device_id,
          alias: existingRecord?.target.alias ?? identity.hostname,
          endpoints: [mdnsBaseUrl, fallbackBaseUrl].filter(
            (value, index, array): value is string =>
              Boolean(value) && array.indexOf(value) === index,
          ),
          baseUrl: mdnsBaseUrl,
          mdnsBaseUrl,
          mdnsHost,
          fallbackBaseUrl: fallbackBaseUrl !== mdnsBaseUrl ? fallbackBaseUrl : null,
          identity,
          existingRecord,
        });
      } catch {
      } finally {
        completed += 1;
        onProgress?.({ completed, total, found: candidates.size });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, hosts.length) }, () => worker()));
  return Array.from(candidates.values()).sort((left, right) =>
    left.alias.localeCompare(right.alias),
  );
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

export function useLanConnect({
  publicStaticBuild,
  browserLanCapability,
  runtimeMode,
  demoPreset,
}: {
  publicStaticBuild: boolean;
  browserLanCapability: BrowserLanCapability;
  runtimeMode: ConnectRuntimeMode;
  demoPreset: ConnectDemoPreset | null;
}): LanConnectModel {
  const { records, addDevice } = useDeviceRegistry();
  const [target, setTarget] = useState("");
  const [alias, setAlias] = useState("");
  const [location, setLocation] = useState("");
  const [cidr, setCidr] = useState(demoPreset?.cidr ?? "");
  const [message, setMessage] = useState<UiFeedback | null>(null);
  const [busy, setBusy] = useState(false);
  const operation = useRef<"scan" | "add" | null>(null);
  const [scanState, setScanState] = useState<ScanState>({
    status: "idle",
    cidr: "",
    message: demoPreset?.scanMessage ?? null,
    candidates: [],
    progress: null,
  });

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (operation.current) return;
    if (publicStaticBuild && !browserLanCapability.supported) {
      setMessage(browserLanCapabilityFeedback(browserLanCapability, runtimeMode));
      return;
    }
    operation.current = "add";
    setBusy(true);
    setMessage(null);
    try {
      const result = await addDevice({
        target,
        alias,
        location,
        ...resolveManualHttpRememberedChannel(target),
      });
      if (!result.ok) {
        setMessage(errorFeedback(result.error));
        return;
      }
      setTarget("");
      setAlias("");
      setLocation("");
      setMessage(successFeedback(`Connected ${result.record.target.alias}`));
    } catch (error) {
      setMessage(errorFeedback(toErrorEnvelope(error)));
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }

  async function onScanSubmit(event: FormEvent) {
    event.preventDefault();
    if (operation.current) return;
    if (!browserLanCapability.supported) {
      const nextMessage = browserLanCapabilityFeedback(browserLanCapability, runtimeMode);
      setScanState((current) => ({
        ...current,
        message: nextMessage,
      }));
      return;
    }
    let expanded: { hosts: string[]; normalized: string };
    try {
      expanded = expandIpv4Cidr(cidr);
    } catch (error) {
      const nextMessage = invalidCidrFeedback(cidr, error);
      setScanState((current) => ({
        ...current,
        message: nextMessage,
      }));
      return;
    }
    operation.current = "scan";
    setScanState({
      status: "scanning",
      cidr: expanded.normalized,
      message: null,
      candidates: [],
      progress: { completed: 0, total: expanded.hosts.length, found: 0 },
    });
    try {
      const candidates = await scanLanHosts(
        expanded.hosts,
        records,
        (progress) =>
          setScanState((current) =>
            current.status === "scanning" ? { ...current, progress } : current,
          ),
        demoPreset?.scanHostDelayMs ?? 0,
      );
      setScanState({
        status: "done",
        cidr: expanded.normalized,
        message: scanResultFeedback(expanded.normalized, candidates.length),
        candidates,
        progress: null,
      });
    } catch (error) {
      setScanState({
        status: "done",
        cidr: expanded.normalized,
        candidates: [],
        message: errorFeedback(toErrorEnvelope(error)),
        progress: null,
      });
    } finally {
      operation.current = null;
    }
  }

  async function onScanCandidateAdd(candidate: ScanCandidate) {
    if (operation.current) return;
    operation.current = "add";
    setBusy(true);
    setScanState((current) => ({ ...current, message: null }));
    try {
      const result = await addDevice({
        target: candidate.fallbackBaseUrl ?? candidate.baseUrl,
        expectedDeviceId: candidate.deviceId,
        alias: candidate.existingRecord?.target.alias ?? candidate.alias,
        location: candidate.existingRecord?.target.location ?? location,
        rememberedHttpBaseUrl: candidate.mdnsBaseUrl,
        rememberedHttpMdnsHost: candidate.mdnsHost ?? undefined,
        rememberedHttpFallbackBaseUrl: candidate.fallbackBaseUrl ?? undefined,
      });
      if (result.ok) {
        navigate(deviceHref(result.record.target.deviceId, "settings"));
        return;
      }
      setScanState((current) => ({ ...current, message: errorFeedback(result.error) }));
    } catch (error) {
      setScanState((current) => ({ ...current, message: errorFeedback(toErrorEnvelope(error)) }));
    } finally {
      operation.current = null;
      setBusy(false);
    }
  }

  return {
    target,
    setTarget,
    alias,
    setAlias,
    location,
    setLocation,
    cidr,
    setCidr,
    message,
    scanState,
    busy,
    onSubmit,
    onScanSubmit,
    onScanCandidateAdd,
    dismissMessage: () => setMessage(null),
    dismissScanMessage: () => setScanState((current) => ({ ...current, message: null })),
  };
}

export function LanConnectPanel({
  model,
  showLanFallback,
  demoMode,
  publicStaticBuild,
  browserLanCapability,
  resetDemo,
}: {
  model: LanConnectModel;
  showLanFallback: boolean;
  demoMode: boolean;
  publicStaticBuild: boolean;
  browserLanCapability: BrowserLanCapability;
  resetDemo: () => void;
}) {
  const { target, setTarget, alias, setAlias, location, setLocation, message, busy, onSubmit } =
    model;
  return (
    <section className={`connect-panel lan-fallback-panel ${showLanFallback ? "is-active" : ""}`}>
      <header className="connect-panel-header">
        <div>
          <h2>
            <Globe2 size={18} /> LAN device API
          </h2>
          <span className="connect-panel-facts">
            {showLanFallback
              ? publicStaticBuild
                ? "browser-direct, primary path"
                : "direct HTTP/SSE fallback"
              : "handled by devd"}
          </span>
        </div>
        <span className={`transport-badge ${showLanFallback ? "http" : "offline"}`}>
          {showLanFallback ? "fallback" : "standby"}
        </span>
      </header>
      {showLanFallback && message?.tone === "error" ? (
        <ConnectionCallout
          id="lan-connect-message"
          message={message.message}
          onDismiss={model.dismissMessage}
        />
      ) : null}
      {showLanFallback && message?.tone === "success" ? (
        <FeedbackMessage feedback={message} />
      ) : null}
      {showLanFallback ? (
        <>
          <form className="connect-form compact" onSubmit={onSubmit} autoComplete="off">
            <label>
              Target
              <input
                {...credentiallessInputProps}
                name="lan-device-endpoint"
                value={target}
                onChange={(event) => setTarget(event.target.value)}
                placeholder="mains-aegis-a1b2c3.local or 192.168.31.42"
                inputMode="url"
                autoCapitalize="none"
                required
              />
            </label>
            {publicStaticBuild ? (
              <p className="field-help">
                Chrome 142+ only. Enter hostname, FQDN, IPv4, or IPv4:port. The app will prefer
                verified hostnames and keep the IP as fallback.
              </p>
            ) : null}
            <label>
              Alias
              <input
                {...credentiallessInputProps}
                name="lan-device-alias"
                value={alias}
                onChange={(event) => setAlias(event.target.value)}
                placeholder="Lab rack A"
              />
            </label>
            <label>
              Location
              <input
                {...credentiallessInputProps}
                name="lan-device-location"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
                placeholder="Bench 1"
              />
            </label>
            <div className="form-actions with-callout">
              <button
                className="primary-button"
                type="submit"
                disabled={
                  busy ||
                  model.scanState.status === "scanning" ||
                  (publicStaticBuild && !browserLanCapability.supported)
                }
              >
                <ButtonLabel busy={busy} busyText="Connecting" text="Add LAN" />
              </button>
              {demoMode ? (
                <button className="secondary-button" type="button" onClick={resetDemo}>
                  Reset demo fleet
                </button>
              ) : null}
            </div>
          </form>
          {!browserLanCapability.supported && publicStaticBuild ? (
            <ConnectionCallout
              id="lan-capability-message"
              message={`browser_lan_capability_required: ${browserLanCapability.reason ?? "Use Chrome 142+ in a secure context for LAN access."}`}
            />
          ) : null}
        </>
      ) : (
        <div className="lan-standby-note">
          <Server size={16} />
          <span>devd handles LAN discovery; manual entry stays disabled.</span>
        </div>
      )}
      {!showLanFallback && message ? <FeedbackMessage feedback={message} /> : null}
    </section>
  );
}

export function LanScanPanel({
  model,
  browserLanCapability,
}: {
  model: LanConnectModel;
  browserLanCapability: BrowserLanCapability;
}) {
  const { cidr, setCidr, scanState, busy, onScanSubmit, onScanCandidateAdd, dismissScanMessage } =
    model;
  return (
    <section className="connect-panel lan-scan-panel">
      <header className="connect-panel-header">
        <div>
          <h2>
            <Search size={18} /> CIDR scan
          </h2>
          <span className="connect-panel-facts">2-256 hosts · results stay in this session</span>
        </div>
        <span className="transport-badge adapter">manual</span>
      </header>
      <form className="connect-form compact" onSubmit={onScanSubmit}>
        <label className="connect-field-full">
          IPv4 CIDR
          <input
            {...credentiallessInputProps}
            name="lan-cidr-scan"
            value={cidr}
            onChange={(event) => setCidr(event.target.value)}
            placeholder="192.168.31.0/24"
            autoCapitalize="none"
            required
          />
        </label>
        <ScanActionRow
          busy={scanState.status === "scanning"}
          disabled={busy || scanState.status === "scanning" || !browserLanCapability.supported}
          buttonText="Scan LAN"
          busyText="Scanning"
          successFeedback={scanState.message?.tone === "success" ? scanState.message : null}
          errorMessage={scanState.message?.tone === "error" ? scanState.message.message : null}
          progress={scanState.progress}
          onDismissError={dismissScanMessage}
        />
      </form>
      <div className="devd-device-list" aria-live="polite">
        {scanState.status === "done" &&
        scanState.candidates.length === 0 &&
        scanState.message?.tone !== "error" ? (
          <div className="devd-empty-state">
            <Radio size={18} />
            <strong>No LAN candidates</strong>
            <span>Try a different subnet or use a direct target.</span>
          </div>
        ) : null}
        {scanState.candidates.map((candidate) => (
          <ScanCandidateCard
            key={candidate.key}
            candidate={candidate}
            busy={busy}
            onAdd={onScanCandidateAdd}
          />
        ))}
      </div>
    </section>
  );
}

function ScanCandidateCard({
  candidate,
  busy,
  onAdd,
}: {
  candidate: ScanCandidate;
  busy: boolean;
  onAdd: (candidate: ScanCandidate) => Promise<void>;
}) {
  const existingRecord = candidate.existingRecord;
  return (
    <article className="devd-device-card scan-candidate-card">
      <div className="devd-device-main">
        <span className="transport-badge http">LAN</span>
        <div>
          <h3>{candidate.alias}</h3>
          <div className="devd-device-endpoints">
            {candidate.endpoints.map((endpoint) => (
              <p key={endpoint} title={endpoint}>
                {endpoint}
              </p>
            ))}
          </div>
        </div>
      </div>
      <dl className="devd-device-meta scan-candidate-meta">
        <div>
          <dt>Device ID</dt>
          <dd>{candidate.deviceId}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>{existingRecord ? "saved" : "new"}</dd>
        </div>
      </dl>
      <div className="scan-candidate-footer">
        <p className="scan-candidate-hint">Select Add WiFi to save this LAN device.</p>
        <div className="devd-device-actions scan-candidate-actions">
          {existingRecord ? (
            <>
              <button
                className="primary-button small"
                type="button"
                onClick={() => navigate(deviceDefaultHref(existingRecord))}
              >
                Open
              </button>
              <button
                className="secondary-button small"
                type="button"
                disabled={busy}
                onClick={() => void onAdd(candidate)}
              >
                Add WiFi
              </button>
            </>
          ) : (
            <button
              className="secondary-button small"
              type="button"
              disabled={busy}
              onClick={() => void onAdd(candidate)}
            >
              Add WiFi
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
