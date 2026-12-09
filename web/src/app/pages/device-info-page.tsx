import * as Dialog from "@radix-ui/react-dialog";
import { Cpu, Globe2, PlugZap, RefreshCw, Server, ShieldAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getDevdDeviceDiagSnapshot,
  releaseDevdTpsEnableInterlock,
  toErrorEnvelope,
} from "../../api/client";
import type { DeviceRecord, TpsEnableInterlock } from "../../api/types";
import { formatVoltage } from "../../utils/format";
import { Chain } from "../shared/chain";
import { ButtonLabel, errorFeedback, FeedbackMessage, successFeedback } from "../shared/feedback";
import {
  hardwareCapabilityOutputProfileLabel,
  hardwareCapabilitySourceLabel,
  ratedVoutMillivoltLabel,
  resolveUpsHardwareCapability,
} from "../shared/hardware";
import { InfoPanel, MetricLine } from "../shared/info-panel";
import type { UiFeedback } from "../shared/types";

export function DeviceInfoPage({ record }: { record: DeviceRecord }) {
  const identity = record.identity;
  const network = record.network;
  const hardwareCapability = resolveUpsHardwareCapability(record);
  return (
    <section className="page-flow">
      <div className="detail-grid">
        <InfoPanel title="Identity" icon={Server}>
          <MetricLine label="Device ID" value={identity?.device_id ?? record.target.deviceId} />
          <MetricLine label="Hostname" value={identity?.hostname ?? "--"} />
          <MetricLine label="FQDN" value={identity?.hostname_fqdn ?? "--"} />
          <MetricLine label="API" value={identity?.api_version ?? "--"} />
        </InfoPanel>
        <InfoPanel title="Network" icon={Globe2}>
          <MetricLine label="State" value={network?.state ?? "--"} />
          <MetricLine label="IPv4" value={network?.ipv4 ?? "--"} />
          <MetricLine label="Gateway" value={network?.gateway ?? "--"} />
          <MetricLine label="RSSI" value={network?.rssi_dbm ? `${network.rssi_dbm} dBm` : "--"} />
        </InfoPanel>
        <InfoPanel title="Firmware" icon={Cpu}>
          <MetricLine label="Version" value={identity?.firmware.package_version ?? "--"} />
          <MetricLine label="Profile" value={identity?.firmware.build_profile ?? "--"} />
          <MetricLine label="Build" value={identity?.firmware.build_id ?? "--"} />
          <MetricLine label="Git" value={identity?.firmware.git_sha ?? "--"} />
        </InfoPanel>
        <InfoPanel title="Hardware capabilities" icon={PlugZap}>
          <MetricLine
            label="output_profile"
            value={hardwareCapabilityOutputProfileLabel(hardwareCapability)}
          />
          <MetricLine
            label="rated_vout_mv"
            value={ratedVoutMillivoltLabel(hardwareCapability.ratedVoutMv)}
          />
          <MetricLine label="Rated output" value={formatVoltage(hardwareCapability.ratedVoutMv)} />
          <MetricLine
            label="Source"
            value={hardwareCapabilitySourceLabel(hardwareCapability.source)}
          />
        </InfoPanel>
      </div>
    </section>
  );
}

export function TpsEnableInterlockPanel({ record }: { record: DeviceRecord }) {
  const target = useMemo(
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
  const [interlock, setInterlock] = useState<TpsEnableInterlock | null>(null);
  const [feedback, setFeedback] = useState<UiFeedback | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const targetKey = target
    ? `${target.baseUrl}\u0000${target.deviceId}\u0000${target.leaseId ?? ""}`
    : null;
  const currentTargetKey = useRef(targetKey);
  currentTargetKey.current = targetKey;

  const refresh = useCallback(
    async (isActive: () => boolean = () => true) => {
      const refreshTarget = target;
      const refreshTargetKey = targetKey;
      const isCurrent = () => isActive() && currentTargetKey.current === refreshTargetKey;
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
        );
        if (!isCurrent()) return;
        const next = snapshot.packages["mcu.runtime"]?.payload?.tps_enable_interlock;
        if (next) {
          setInterlock(next);
          setFeedback(null);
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
    setDialogOpen(false);
    setBusy(false);
    void refresh(() => active);
    return () => {
      active = false;
    };
  }, [refresh]);

  async function release() {
    const releaseTarget = target;
    const releaseTargetKey = targetKey;
    if (!releaseTarget?.leaseId) return;
    setBusy(true);
    try {
      const result = await releaseDevdTpsEnableInterlock(
        releaseTarget.baseUrl,
        releaseTarget.deviceId,
        releaseTarget.leaseId,
      );
      if (currentTargetKey.current !== releaseTargetKey) return;
      setFeedback(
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
      await refresh();
    } catch (error) {
      if (currentTargetKey.current !== releaseTargetKey) return;
      setFeedback(errorFeedback(toErrorEnvelope(error)));
    } finally {
      if (currentTargetKey.current === releaseTargetKey) setBusy(false);
    }
  }

  const leaseReady = Boolean(target?.leaseId);
  const verdict = interlockVerdict(interlock);
  const releaseHint =
    interlock && !interlock.mcu_drive_low
      ? "No MCU hold to release."
      : !leaseReady
        ? "An active USB lease is required."
        : null;
  return (
    <InfoPanel title="TPS enable interlock" icon={ShieldAlert}>
      <div className={`panel-verdict tone-${verdict.tone}`}>
        <b>{verdict.word}</b>
        <span>{verdict.caption}</span>
      </div>
      <InterlockState interlock={interlock} />
      <div className="tps-enable-interlock-actions">
        <button
          className="secondary-button danger-action tps-enable-interlock-release"
          type="button"
          disabled={!leaseReady || busy || !interlock?.mcu_drive_low}
          onClick={() => setDialogOpen(true)}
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
      <Dialog.Root open={dialogOpen} onOpenChange={setDialogOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="pwa-update-dialog-overlay" />
          <Dialog.Content className="pwa-update-dialog">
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
                disabled={busy}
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
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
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
  return {
    baseUrl,
    deviceId: record.target.rememberedChannels?.devd?.devdDeviceId ?? record.target.deviceId,
    leaseId: record.serial?.source === "devd" ? (record.serial.leaseId ?? null) : null,
  };
}
