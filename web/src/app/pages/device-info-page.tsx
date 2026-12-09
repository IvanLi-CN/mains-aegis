import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, Cpu, Globe2, PlugZap, RefreshCw, Server, Thermometer } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getDevdDeviceDiagSnapshot,
  releaseDevdTpsEnableInterlock,
  toErrorEnvelope,
} from "../../api/client";
import type { DeviceRecord, TpsEnableInterlock } from "../../api/types";
import { formatTemp, formatVoltage } from "../../utils/format";
import { ButtonLabel, errorFeedback, FeedbackMessage, successFeedback } from "../shared/feedback";
import {
  hardwareCapabilityOutputProfileLabel,
  hardwareCapabilitySourceLabel,
  ratedVoutMillivoltLabel,
  resolveUpsHardwareCapability,
} from "../shared/hardware";
import { InfoPanel, MetricLine } from "../shared/info-panel";
import { cellTempTone, overallThermalState, thermalStateTone } from "../shared/thermal";
import type { UiFeedback } from "../shared/types";

export function ThermalPage({ record }: { record: DeviceRecord }) {
  const thermal = record.status?.thermal;
  const battery = record.status?.battery;
  const sensors = [
    { key: "a", label: "TMP A", temp: thermal?.tmp_a_c, state: thermal?.tmp_a_state ?? "unknown" },
    { key: "b", label: "TMP B", temp: thermal?.tmp_b_c, state: thermal?.tmp_b_state ?? "unknown" },
  ];
  const hottest = sensors.reduce<(typeof sensors)[number] | null>((best, sensor) => {
    if (typeof sensor.temp !== "number") return best;
    if (best === null || typeof best.temp !== "number" || sensor.temp > best.temp) return sensor;
    return best;
  }, null);
  const overall = overallThermalState(sensors.map((sensor) => sensor.state));
  const cells = battery?.cell_temp_c ?? [];
  const gate = record.status?.output.gate_reason ?? "none";
  const charger = record.status?.charger.state ?? "unknown";
  return (
    <section className="page-flow thermal-page">
      <section className="battery-hero thermal-hero" aria-label="Thermal status">
        <div className="battery-hero-soc">
          <span className="battery-eyebrow">Thermal status</span>
          <div className="battery-hero-number">
            <strong>{formatTemp(hottest?.temp)}</strong>
            <span className={`battery-state-chip tone-${thermalStateTone(overall)}`}>
              {overall}
            </span>
          </div>
          <p className="thermal-hero-caption">
            {hottest ? `${hottest.label} · hottest sensor` : "No thermal telemetry"}
          </p>
          <div className="battery-hero-facts">
            {sensors.map((sensor) => (
              <span key={sensor.key}>
                <b className={`thermal-sensor-value tone-${thermalStateTone(sensor.state)}`}>
                  {formatTemp(sensor.temp)}
                </b>
                <small>{sensor.label}</small>
              </span>
            ))}
          </div>
        </div>
        <div className="battery-readiness">
          <span className="battery-eyebrow">Protection context</span>
          <div className="battery-chip-row">
            <span className={`battery-chip tone-${gate === "none" ? "ok" : "warning"}`}>
              Output gate {gate}
            </span>
            <span
              className={`battery-chip tone-${charger === "ok" ? "ok" : charger === "fault" ? "critical" : "neutral"}`}
            >
              Charger {charger}
            </span>
          </div>
          <p className="battery-last-result">Thermal limits gate charging and output.</p>
        </div>
      </section>
      <section className="battery-panel thermal-cells" aria-label="Cell temperatures">
        <header className="battery-panel-head">
          <h2>
            <Thermometer size={18} aria-hidden="true" />
            Cell temperatures
          </h2>
        </header>
        {cells.length > 0 ? (
          <>
            <div className="thermal-cell-strip">
              {cells.map((temp, index) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: BMS cells are positional
                  key={index}
                  className={`battery-cell-temp tone-${cellTempTone(temp)}`}
                >
                  <Thermometer size={12} aria-hidden="true" />C{index + 1} {formatTemp(temp)}
                </span>
              ))}
            </div>
            <ul className="battery-cell-legend" aria-label="Cell temperature thresholds">
              <li>
                <i className="thermal-threshold-dot tone-ok" aria-hidden="true" />
                Normal 0–45 ℃
              </li>
              <li>
                <i className="thermal-threshold-dot tone-warning" aria-hidden="true" />
                Warm 45–55 ℃
              </li>
              <li>
                <i className="thermal-threshold-dot tone-critical" aria-hidden="true" />
                Hot ≥ 55 ℃
              </li>
              <li>
                <i className="thermal-threshold-dot tone-warning" aria-hidden="true" />
                Cold &lt; 0 ℃
              </li>
            </ul>
          </>
        ) : (
          <p className="battery-precharge-idle">No per-cell temperature telemetry.</p>
        )}
      </section>
    </section>
  );
}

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
        <TpsEnableInterlockPanel record={record} />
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
  const source = interlock?.source ?? "unavailable";
  return (
    <InfoPanel title="TPS enable interlock" icon={AlertTriangle}>
      <MetricLine
        label="THERM_KILL_N"
        value={interlock ? (interlock.therm_kill_n_low ? "low" : "high") : "--"}
      />
      <MetricLine
        label="MCU drive"
        value={interlock ? (interlock.mcu_drive_low ? "low" : "released") : "--"}
      />
      <MetricLine
        label="TPS_EN inhibit"
        value={interlock ? (interlock.tps_en_effective_inhibit ? "active" : "released") : "--"}
      />
      <MetricLine label="Source" value={source} />
      <MetricLine
        label="Asserted uptime"
        value={
          interlock?.asserted_at_ms === null || interlock?.asserted_at_ms === undefined
            ? "--"
            : `${interlock.asserted_at_ms} ms`
        }
      />
      <MetricLine
        label="Last release uptime"
        value={
          interlock?.last_release_at_ms === null || interlock?.last_release_at_ms === undefined
            ? "--"
            : `${interlock.last_release_at_ms} ms`
        }
      />
      {interlock?.failure_channel ? (
        <MetricLine
          label="Last TPS failure"
          value={`${interlock.failure_channel} ${interlock.failure_stage ?? "--"} ${interlock.failure_code ?? "--"}`}
        />
      ) : null}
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
        {!leaseReady ? <p className="field-help">An active USB lease is required.</p> : null}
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
