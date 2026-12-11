import * as Dialog from "@radix-ui/react-dialog";
import { Cpu, Globe2, PlugZap, RefreshCw, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  getDevdDeviceDiagSnapshot,
  releaseDevdTpsEnableInterlock,
  toErrorEnvelope,
} from "../../api/client";
import type { DeviceRecord, Identity, NetworkSummary, TpsEnableInterlock } from "../../api/types";
import { formatVoltage } from "../../utils/format";
import { Chain } from "../shared/chain";
import { activeRecordTransport } from "../shared/channels";
import { ButtonLabel, errorFeedback, FeedbackMessage, successFeedback } from "../shared/feedback";
import {
  hardwareCapabilityOutputProfileLabel,
  hardwareCapabilitySourceLabel,
  resolveUpsHardwareCapability,
} from "../shared/hardware";
import { InfoPanel } from "../shared/info-panel";
import { PageLayout } from "../shared/page-layout";
import type { UiFeedback, UpsHardwareCapability } from "../shared/types";
export function DeviceInfoPage({ record }: { record: DeviceRecord }) {
  const identity = record.identity;
  const network = record.network;
  const hardware = resolveUpsHardwareCapability(record);
  const alias = record.target.alias?.trim() || identity?.device_id || record.target.deviceId;
  return (
    <PageLayout className="device-info-page">
      <section className="device-hero" aria-label="Device identity">
        <div className="device-hero-identity">
          <h2>{alias}</h2>
          <p>
            <span>{identity?.device_id ?? record.target.deviceId}</span>
            <span aria-hidden="true">·</span>
            <span>{identity?.hostname_fqdn ?? "--"}</span>
          </p>
        </div>
        <span className="battery-chip tone-neutral">API {identity?.api_version ?? "--"}</span>
      </section>
      <div className="detail-grid three">
        <NetworkCard network={network} live={record.status?.network} />
        <FirmwareCard identity={identity} />
        <HardwareCard hardware={hardware} />
      </div>
    </PageLayout>
  );
}

function NetworkCard({
  network,
  live,
}: {
  network: NetworkSummary | null | undefined;
  live?: Pick<NetworkSummary, "state" | "ipv4">;
}) {
  const state = live?.state ?? network?.state ?? null;
  const ipv4 = live ? live.ipv4 : network?.ipv4;
  return (
    <InfoPanel title="Network" icon={Globe2}>
      <div className="device-primary-row">
        <b className="device-primary">{ipv4 ?? "No address"}</b>
        <span className={`severity-badge severity-${networkStateTone(state)}`}>
          {state ?? "unknown"}
        </span>
      </div>
      <p className="device-meta-line">
        gateway <b>{network?.gateway ?? "--"}</b>
      </p>
      <SignalMeter rssi={network?.rssi_dbm ?? null} />
    </InfoPanel>
  );
}

function FirmwareCard({ identity }: { identity: Identity | null | undefined }) {
  const firmware = identity?.firmware;
  return (
    <InfoPanel title="Firmware" icon={Cpu}>
      <div className="device-primary-row">
        <b className="device-primary">{firmware?.package_version ?? "--"}</b>
        <span className="battery-chip tone-neutral">{firmware?.build_profile ?? "--"}</span>
      </div>
      <p className="device-meta-line">
        build <b>{firmware?.build_id ?? "--"}</b>
      </p>
      <p className="device-meta-line">
        git <b>{firmware?.git_sha ?? "--"}</b>
      </p>
    </InfoPanel>
  );
}

function HardwareCard({ hardware }: { hardware: UpsHardwareCapability }) {
  return (
    <InfoPanel title="Hardware" icon={PlugZap}>
      <b className="device-primary">{formatVoltage(hardware.ratedVoutMv)}</b>
      <p className="device-caption">
        {hardwareCapabilityOutputProfileLabel(hardware)} profile ·{" "}
        {hardwareCapabilitySourceLabel(hardware.source)}
      </p>
    </InfoPanel>
  );
}

function SignalMeter({ rssi }: { rssi: number | null }) {
  const level = rssiLevel(rssi);
  const tone =
    level === null ? "offline" : level >= 3 ? "ok" : level === 2 ? "warning" : "critical";
  const word = level === null ? "unknown" : level >= 3 ? "good" : level === 2 ? "fair" : "weak";
  return (
    <div className="signal-meter">
      <span className="signal-bars" aria-hidden="true">
        {[1, 2, 3, 4].map((bar) => (
          <span
            key={bar}
            className={`signal-bar${level !== null && bar <= level ? ` is-on tone-${tone}` : ""}`}
          />
        ))}
      </span>
      <span className="signal-reading">{rssi === null ? "--" : `${rssi} dBm`}</span>
      <span className="signal-word">{word}</span>
    </div>
  );
}

function rssiLevel(rssi: number | null): number | null {
  if (rssi === null || !Number.isFinite(rssi)) return null;
  if (rssi >= -55) return 4;
  if (rssi >= -65) return 3;
  if (rssi >= -75) return 2;
  return 1;
}

function networkStateTone(
  state: NetworkSummary["state"] | null,
): "ok" | "warning" | "critical" | "info" | "offline" {
  switch (state) {
    case "connected":
      return "ok";
    case "connecting":
      return "info";
    case "error":
      return "critical";
    case "idle":
      return "warning";
    default:
      return "offline";
  }
}

function useInterlockTarget(record: DeviceRecord) {
  return useMemo(
    () => devdTpsEnableTarget(record),
    [
      record.serial?.baseUrl,
      record.serial?.leaseId,
      record.serial?.source,
      record.target.baseUrl,
      record.target.deviceId,
      record.target.mock,
      record.target.rememberedChannels?.devd?.baseUrl,
      record.target.rememberedChannels?.devd?.devdDeviceId,
      record.target.transport,
    ],
  );
}

function useInterlockControl(record: DeviceRecord) {
  const target = useInterlockTarget(record);
  const [interlock, setInterlock] = useState<TpsEnableInterlock | null>(null);
  const [feedback, setFeedback] = useState<UiFeedback | null>(null);
  const [releaseFeedback, setReleaseFeedback] = useState<UiFeedback | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const leaseReady = hasInterlockWriteLease(record);
  const targetKey = target
    ? JSON.stringify([
        target.baseUrl,
        target.deviceId,
        target.leaseId,
        activeRecordTransport(record),
        record.target.transport,
        record.serial?.source,
        record.serial?.baseUrl,
        record.serial?.leaseId,
        record.runtimeId,
        record.serial?.connected,
        record.connectionState,
      ])
    : null;
  const currentTargetKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    currentTargetKey.current = targetKey;
    return () => {
      currentTargetKey.current = null;
    };
  }, [targetKey]);
  const readSequence = useRef(0);
  const confirmedHold = useRef<TpsEnableInterlock | null>(null);
  const canConfirm = leaseReady && sameHold(interlock, confirmedHold.current);
  const releaseTrigger = useRef<HTMLButtonElement>(null);
  const verdictRef = useRef<HTMLDivElement>(null);
  const releasing = useRef(false);

  const refresh = useCallback(
    async (isActive: () => boolean = () => true, fresh = false) => {
      if (!fresh && releasing.current) return;
      const refreshTarget = target;
      const refreshTargetKey = targetKey;
      const sequence = ++readSequence.current;
      const isCurrent = () =>
        isActive() &&
        currentTargetKey.current === refreshTargetKey &&
        readSequence.current === sequence;
      if (!refreshTarget || record.target.mock) {
        if (isCurrent()) {
          setInterlock(null);
          setFeedback(null);
        }
        return;
      }
      try {
        const snapshot = await getDevdDeviceDiagSnapshot(
          refreshTarget.baseUrl,
          refreshTarget.deviceId,
          fresh,
        );
        if (!isCurrent()) return;
        const next = snapshot.packages["mcu.runtime"]?.payload?.tps_enable_interlock;
        if (next) {
          setInterlock(next);
          setFeedback(null);
          return next;
        } else {
          setInterlock(null);
          setFeedback({
            tone: "error",
            message: "TPS enable interlock diagnostics are unavailable on this firmware.",
          });
        }
      } catch (error) {
        if (!isCurrent()) return;
        setInterlock(null);
        setFeedback(errorFeedback(toErrorEnvelope(error)));
      }
    },
    [record.target.mock, target, targetKey],
  );

  useEffect(() => {
    let active = true;
    setInterlock(null);
    setFeedback(null);
    setReleaseFeedback(null);
    setDialogOpen(false);
    setBusy(false);
    releasing.current = false;
    void refresh(() => active);
    // A hold asserted after the page loads must still surface; poll while
    // the panel is mounted.
    const interval = window.setInterval(() => void refresh(() => active), 5000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [refresh]);

  async function release() {
    const releaseTarget = target;
    const releaseTargetKey = targetKey;
    if (!canConfirm || releasing.current || !releaseTarget?.leaseId) return;
    releasing.current = true;
    setBusy(true);
    try {
      const currentHold = await refresh(undefined, true);
      if (currentTargetKey.current !== releaseTargetKey) return;
      if (!sameHold(currentHold, confirmedHold.current)) {
        setDialogOpen(false);
        setReleaseFeedback({
          tone: "error",
          message:
            "The MCU hold changed or could not be verified. Review current diagnostics before releasing it.",
        });
        return;
      }
      if (
        activeRecordTransport(record) !== "devd" ||
        !hasInterlockWriteLease(record) ||
        releaseTarget.leaseId !== record.serial?.leaseId
      ) {
        setDialogOpen(false);
        setReleaseFeedback({
          tone: "error",
          message:
            "The active devd transport or write lease changed. Review current diagnostics before releasing it.",
        });
        return;
      }
      readSequence.current++;
      const result = await releaseDevdTpsEnableInterlock(
        releaseTarget.baseUrl,
        releaseTarget.deviceId,
        releaseTarget.leaseId,
      );
      if (currentTargetKey.current !== releaseTargetKey) return;
      setReleaseFeedback(
        result.warning
          ? {
              tone: "error",
              message:
                "MCU release completed, but THERM_KILL_N remains low from an external or unknown source.",
            }
          : successFeedback(
              result.result === "already_released"
                ? "TPS_EN was already released by the MCU"
                : "MCU TPS_EN hard inhibit released",
            ),
      );
      setDialogOpen(false);
      await refresh(undefined, true);
    } catch (error) {
      if (currentTargetKey.current !== releaseTargetKey) return;
      setDialogOpen(false);
      setReleaseFeedback(errorFeedback(toErrorEnvelope(error)));
    } finally {
      if (currentTargetKey.current === releaseTargetKey) {
        releasing.current = false;
        setBusy(false);
      }
    }
  }

  function openConfirmation() {
    confirmedHold.current = interlock;
    void refresh();
    setDialogOpen(true);
  }

  return {
    interlock,
    feedback,
    releaseFeedback,
    dialogOpen,
    setDialogOpen,
    busy,
    leaseReady,
    canConfirm,
    releaseTrigger,
    verdictRef,
    release,
    openConfirmation,
  };
}

function hasInterlockWriteLease(record: DeviceRecord): boolean {
  return Boolean(
    record.target.rememberedChannels?.devd?.devdDeviceId &&
      record.target.transport === "devd" &&
      activeRecordTransport(record) === "devd" &&
      record.connectionState === "online" &&
      record.serial?.source === "devd" &&
      record.serial.connected &&
      record.serial.leaseId,
  );
}

export function TpsEnableInterlockPanel({ record }: { record: DeviceRecord }) {
  const {
    interlock,
    feedback,
    releaseFeedback,
    dialogOpen,
    setDialogOpen,
    busy,
    leaseReady,
    canConfirm,
    releaseTrigger,
    verdictRef,
    release,
    openConfirmation,
  } = useInterlockControl(record);
  const verdict = interlockVerdict(interlock);
  const releaseHint =
    interlock && !interlock.mcu_drive_low
      ? "No MCU hold to release."
      : !leaseReady
        ? "An active USB lease is required."
        : null;
  return (
    <InfoPanel title="TPS enable interlock" icon={ShieldAlert}>
      <div className={`panel-verdict tone-${verdict.tone}`} ref={verdictRef} tabIndex={-1}>
        <b>{verdict.word}</b>
        <span>{verdict.caption}</span>
      </div>
      <InterlockState interlock={interlock} />
      <div className="tps-enable-interlock-actions">
        <button
          ref={releaseTrigger}
          className="secondary-button danger-action tps-enable-interlock-release"
          type="button"
          disabled={!leaseReady || busy || !interlock?.mcu_drive_low}
          onClick={openConfirmation}
        >
          <ButtonLabel
            icon={RefreshCw}
            busy={false}
            busyText="Releasing"
            text="Release MCU TPS_EN"
          />
        </button>
        {releaseHint ? <p className="field-help">{releaseHint}</p> : null}
      </div>
      {feedback ? <FeedbackMessage feedback={feedback} /> : null}
      {releaseFeedback ? <FeedbackMessage feedback={releaseFeedback} /> : null}
      <Dialog.Root
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!busy) setDialogOpen(open);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="pwa-update-dialog-overlay" />
          <Dialog.Content
            className="pwa-update-dialog"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (releaseTrigger.current?.disabled
                ? verdictRef.current
                : releaseTrigger.current
              )?.focus();
            }}
          >
            <Dialog.Title className="pwa-update-dialog-title">
              Release MCU TPS_EN inhibit
            </Dialog.Title>
            <Dialog.Description className="pwa-update-dialog-description">
              This only releases the MCU open-drain hold. It does not clear the TPS fault latch or
              restore output.
            </Dialog.Description>
            <div className="dialog-actions">
              <Dialog.Close asChild>
                <button className="secondary-button" type="button" disabled={busy}>
                  Cancel
                </button>
              </Dialog.Close>
              <button
                className="primary-button"
                type="button"
                disabled={busy || !canConfirm}
                onClick={() => void release()}
              >
                <ButtonLabel
                  icon={RefreshCw}
                  busy={busy}
                  busyText="Releasing"
                  text="Release TPS_EN"
                />
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </InfoPanel>
  );
}

function sameHold(
  current: TpsEnableInterlock | null | undefined,
  confirmed: TpsEnableInterlock | null,
): boolean {
  return (
    current?.mcu_drive_low === true &&
    confirmed?.mcu_drive_low === true &&
    current.asserted_at_ms === confirmed.asserted_at_ms &&
    current.last_release_at_ms === confirmed.last_release_at_ms
  );
}

function InterlockState({ interlock }: { interlock: TpsEnableInterlock | null }) {
  if (!interlock) return null;
  const timing = interlockTiming(interlock);
  return (
    <>
      <Chain
        steps={[
          {
            label: "THERM_KILL_N",
            value: interlock.therm_kill_n_low ? "low" : "high",
            tone: interlock.therm_kill_n_low ? "critical" : "ok",
          },
          {
            label: "MCU drive",
            value: interlock.mcu_drive_low ? "low" : "released",
            tone: interlock.mcu_drive_low ? "critical" : "ok",
          },
          {
            label: "TPS_EN",
            value: interlock.tps_en_effective_inhibit ? "inhibited" : "released",
            tone: interlock.tps_en_effective_inhibit ? "critical" : "ok",
          },
        ]}
      />
      <p className="tps-enable-interlock-meta">
        {timing.length > 0 ? timing.join(" · ") : "No assertion or release recorded."}
      </p>
      {interlock.failure_channel ? (
        <p className="tps-enable-interlock-meta is-warning">
          Last TPS failure · {interlock.failure_channel} {interlock.failure_stage ?? "--"}{" "}
          {interlock.failure_code ?? "--"}
        </p>
      ) : null}
    </>
  );
}

function interlockVerdict(interlock: TpsEnableInterlock | null): {
  word: string;
  tone: "ok" | "critical" | "offline";
  caption: string;
} {
  if (!interlock) {
    return {
      word: "Unavailable",
      tone: "offline",
      caption:
        "The interlock is read over the devd USB channel; no telemetry in the current session.",
    };
  }
  return {
    word: interlock.tps_en_effective_inhibit ? "Inhibited" : "Released",
    tone: interlock.tps_en_effective_inhibit ? "critical" : "ok",
    caption: interlockSourceCaption(interlock.source),
  };
}

function interlockSourceCaption(source: TpsEnableInterlock["source"]): string {
  switch (source) {
    case "released":
      return "No interlock input is holding TPS_EN low.";
    case "mcu_i2c_retry_exhausted":
      return "The MCU holds TPS_EN low after I2C retries were exhausted.";
    case "external_or_unknown":
      return "An external signal holds TPS_EN low.";
    default:
      return `Source: ${source}.`;
  }
}

function interlockTiming(interlock: TpsEnableInterlock | null): string[] {
  if (!interlock) return [];
  return [
    interlock.asserted_at_ms !== null
      ? `asserted at ${formatUptime(interlock.asserted_at_ms)} uptime`
      : null,
    interlock.last_release_at_ms !== null
      ? `last release at ${formatUptime(interlock.last_release_at_ms)} uptime`
      : null,
  ].filter((entry): entry is string => entry !== null);
}

function formatUptime(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes} min ${rest} s`;
}

export function devdTpsEnableTarget(record: DeviceRecord): {
  baseUrl: string;
  deviceId: string;
  leaseId: string | null;
} | null {
  const baseUrl =
    record.serial?.source === "devd"
      ? (record.serial.baseUrl ?? record.target.baseUrl)
      : record.target.transport === "devd"
        ? record.target.baseUrl
        : record.target.rememberedChannels?.devd?.baseUrl;
  if (baseUrl === undefined) return null;
  const deviceId = record.target.rememberedChannels?.devd?.devdDeviceId;
  if (!deviceId) return null;
  return {
    baseUrl,
    deviceId,
    leaseId: record.serial?.source === "devd" ? (record.serial.leaseId ?? null) : null,
  };
}
