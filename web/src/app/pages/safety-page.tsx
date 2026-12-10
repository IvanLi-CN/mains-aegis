import { ShieldCheck, Thermometer } from "lucide-react";

import type { DeviceRecord, UpsStatus } from "../../api/types";
import { formatTemp } from "../../utils/format";
import { Chain } from "../shared/chain";
import { InfoPanel } from "../shared/info-panel";
import { PageLayout } from "../shared/page-layout";
import { cellTempTone, overallThermalState, thermalStateTone } from "../shared/thermal";
import type { ActiveAlertsViewState, OverviewTone } from "../shared/types";
import { AlertsPanel } from "./alerts-page";
import { TpsEnableInterlockPanel } from "./device-info-page";

export function SafetyPage({
  record,
  alerts,
}: {
  record: DeviceRecord;
  alerts?: ActiveAlertsViewState;
}) {
  return (
    <PageLayout className="safety-page">
      {alerts ? <AlertsPanel record={record} state={alerts} /> : null}
      <div className="safety-grid">
        <ProtectionPanel record={record} />
        <ThermalPanel record={record} />
      </div>
      <TpsEnableInterlockPanel record={record} />
    </PageLayout>
  );
}

function ProtectionPanel({ record }: { record: DeviceRecord }) {
  const status = record.status;
  const battery = status?.battery;
  const gate = status?.output.gate_reason ?? "none";
  const charger = status?.charger.state ?? "unknown";
  const hasBattery = battery ? !battery.no_battery : null;
  const chargeFet = fetWord(battery?.charge_fet_on);
  const dischargeFet = fetWord(battery?.discharge_fet_on);
  const prechargeFet = fetWord(battery?.precharge_fet_on);
  const chargeAllowed =
    hasBattery === true &&
    battery?.charge_fet_on === true &&
    status?.charger.allow_charge === true &&
    charger !== "fault" &&
    charger !== "err";
  const dischargeAllowed =
    hasBattery === true &&
    battery?.discharge_fet_on === true &&
    gate === "none" &&
    battery?.discharge_ready === true;
  const verdict = protectionVerdict({
    battery,
    hasBattery,
    chargeAllowed,
    dischargeAllowed,
    chargeFet,
    charger,
    dischargeFet,
    gate,
  });
  const chargeOutcome = laneOutcome(chargeAllowed, hasBattery);
  const dischargeOutcome = laneOutcome(dischargeAllowed, hasBattery);
  const prechargeOutcome = prechargeLaneOutcome(prechargeFet);
  return (
    <InfoPanel title="Protection" icon={ShieldCheck} className="safety-panel safety-protection">
      <div className={`panel-verdict tone-${verdict.tone}`}>
        <b>{verdict.word}</b>
        <span>{verdict.caption}</span>
      </div>
      <div className="safety-protection-paths">
        <div className="safety-protection-path">
          <span className="safety-protection-path-label">Charge</span>
          <Chain
            steps={[
              { label: "Charger", value: charger, tone: chargerTone(charger) },
              { label: "CHG FET", value: chargeFet, tone: fetTone(battery?.charge_fet_on) },
            ]}
          />
          <span
            className={`severity-badge severity-${chargeOutcome.tone} safety-protection-outcome`}
          >
            {chargeOutcome.word}
          </span>
        </div>
        <div className="safety-protection-path">
          <span className="safety-protection-path-label">Discharge</span>
          <Chain
            steps={[
              { label: "DSG FET", value: dischargeFet, tone: fetTone(battery?.discharge_fet_on) },
              { label: "Output gate", value: gate, tone: gateTone(gate) },
            ]}
          />
          <span
            className={`severity-badge severity-${dischargeOutcome.tone} safety-protection-outcome`}
          >
            {dischargeOutcome.word}
          </span>
        </div>
        <div className="safety-protection-path">
          <span className="safety-protection-path-label">Precharge</span>
          <Chain
            steps={[
              { label: "PCHG FET", value: prechargeFet, tone: prechargeGateTone(prechargeFet) },
            ]}
          />
          <span
            className={`severity-badge severity-${prechargeOutcome.tone} safety-protection-outcome`}
          >
            {prechargeOutcome.word}
          </span>
        </div>
      </div>
    </InfoPanel>
  );
}

type ProtectionOutcome = { word: string; tone: OverviewTone };

type ProtectionVerdict = ProtectionOutcome & { caption: string };

function protectionVerdict({
  battery,
  hasBattery,
  chargeAllowed,
  dischargeAllowed,
  chargeFet,
  charger,
  dischargeFet,
  gate,
}: {
  battery: UpsStatus["battery"] | undefined;
  hasBattery: boolean | null;
  chargeAllowed: boolean;
  dischargeAllowed: boolean;
  chargeFet: string;
  charger: string;
  dischargeFet: string;
  gate: string;
}): ProtectionVerdict {
  if (!battery) {
    return {
      word: "No data",
      tone: "offline",
      caption: "No battery telemetry in the current snapshot.",
    };
  }
  if (hasBattery === false) {
    return {
      word: "No pack",
      tone: "offline",
      caption: "No battery pack installed; charge and discharge paths are inactive.",
    };
  }
  if (battery.issue_detail) {
    return {
      word: "Blocked",
      tone: "critical",
      caption: `BMS reports ${battery.issue_detail}.`,
    };
  }
  if (!chargeAllowed || !dischargeAllowed) {
    return {
      word: "Blocked",
      tone: "critical",
      caption: blockedCaption({
        chargeAllowed,
        dischargeAllowed,
        chargeFet,
        charger,
        dischargeFet,
        gate,
      }),
    };
  }
  if (battery.recovery_pending) {
    return {
      word: "Recovering",
      tone: "warning",
      caption: "The BMS is re-enabling paths after a protection trip.",
    };
  }
  return {
    word: "Clear",
    tone: "ok",
    caption: "Charge and discharge paths open; no gate is blocking output.",
  };
}

function blockedCaption({
  chargeAllowed,
  dischargeAllowed,
  chargeFet,
  charger,
  dischargeFet,
  gate,
}: {
  chargeAllowed: boolean;
  dischargeAllowed: boolean;
  chargeFet: string;
  charger: string;
  dischargeFet: string;
  gate: string;
}): string {
  if (!chargeAllowed && !dischargeAllowed) return "Charging and discharging are gated.";
  if (!chargeAllowed) {
    if (chargeFet === "open") return "Charging is gated by the charge FET.";
    if (charger === "err" || charger === "fault") return "Charging is gated by a charger error.";
    return "Charging is gated.";
  }
  if (dischargeFet === "open") return "Discharging is gated by the discharge FET.";
  if (gate !== "none") return `Discharging is gated by output gate ${gate}.`;
  return "Discharging is gated by discharge readiness.";
}

function fetWord(state: boolean | null | undefined): string {
  return state === true ? "closed" : state === false ? "open" : "--";
}

function fetTone(state: boolean | null | undefined): OverviewTone {
  return state === true ? "ok" : state === false ? "critical" : "offline";
}

function chargerTone(charger: string): OverviewTone {
  if (charger === "ok") return "ok";
  if (charger === "fault" || charger === "err") return "critical";
  if (charger === "unknown") return "offline";
  return "warning";
}

function gateTone(gate: string): OverviewTone {
  return gate === "none" ? "ok" : "warning";
}

function prechargeGateTone(prechargeFet: string): OverviewTone {
  return prechargeFet === "closed" ? "warning" : "offline";
}

function prechargeLaneOutcome(prechargeFet: string): ProtectionOutcome {
  if (prechargeFet === "closed") return { word: "active", tone: "warning" };
  if (prechargeFet === "open") return { word: "idle", tone: "info" };
  return { word: "unknown", tone: "offline" };
}

function laneOutcome(allowed: boolean, hasBattery: boolean | null): ProtectionOutcome {
  if (hasBattery === null) return { word: "unknown", tone: "offline" };
  if (hasBattery === false) return { word: "inactive", tone: "offline" };
  return allowed ? { word: "allowed", tone: "ok" } : { word: "blocked", tone: "critical" };
}

function ThermalPanel({ record }: { record: DeviceRecord }) {
  const thermal = record.status?.thermal;
  const cells = record.status?.battery?.cell_temp_c ?? [];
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
  return (
    <InfoPanel title="Thermal" icon={Thermometer} className="safety-panel">
      <div className="safety-thermal-head">
        <span className={`battery-state-chip tone-${thermalStateTone(overall)}`}>{overall}</span>
        <span className="safety-thermal-caption">
          {hottest
            ? `hottest ${formatTemp(hottest.temp)} · ${hottest.label}`
            : "no thermal telemetry"}
        </span>
      </div>
      <div className="safety-thermal-sensors">
        {sensors.map((sensor) => (
          <span className="safety-thermal-sensor" key={sensor.key}>
            <small>{sensor.label}</small>
            <b className={`thermal-sensor-value tone-${thermalStateTone(sensor.state)}`}>
              {formatTemp(sensor.temp)}
            </b>
            <span className="safety-thermal-state">{sensor.state}</span>
          </span>
        ))}
      </div>
      {cells.length > 0 ? (
        <div className="safety-thermal-cells">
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
      ) : null}
    </InfoPanel>
  );
}
