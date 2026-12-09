import { ShieldCheck, Thermometer } from "lucide-react";

import type { DeviceRecord } from "../../api/types";
import { formatTemp } from "../../utils/format";
import { InfoPanel } from "../shared/info-panel";
import { cellTempTone, overallThermalState, thermalStateTone } from "../shared/thermal";
import type { ActiveAlertsViewState } from "../shared/types";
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
    <section className="page-flow safety-page">
      {alerts ? <AlertsPanel record={record} state={alerts} /> : null}
      <div className="safety-grid">
        <ProtectionPanel record={record} />
        <ThermalPanel record={record} />
      </div>
      <TpsEnableInterlockPanel record={record} />
    </section>
  );
}

function ProtectionPanel({ record }: { record: DeviceRecord }) {
  const status = record.status;
  const battery = status?.battery;
  const gate = status?.output.gate_reason ?? "none";
  const charger = status?.charger.state ?? "unknown";
  const fets = [
    { label: "CHG FET", state: battery?.charge_fet_on },
    { label: "DSG FET", state: battery?.discharge_fet_on },
    { label: "PCHG FET", state: battery?.precharge_fet_on },
  ];
  return (
    <InfoPanel title="Protection" icon={ShieldCheck} className="safety-panel">
      <div className="safety-fact-grid">
        <span className="safety-fact">
          <small>Output gate</small>
          <b className={`tone-${gate === "none" ? "ok" : "warning"}`}>{gate}</b>
        </span>
        <span className="safety-fact">
          <small>Charger</small>
          <b
            className={`tone-${charger === "ok" ? "ok" : charger === "fault" ? "critical" : "warning"}`}
          >
            {charger}
          </b>
        </span>
        {fets.map((fet) => (
          <span className="safety-fact" key={fet.label}>
            <small>{fet.label}</small>
            <b>{fet.state === true ? "closed" : fet.state === false ? "open" : "--"}</b>
          </span>
        ))}
        <span className="safety-fact">
          <small>Pack</small>
          <b>{battery?.no_battery ? "missing" : "detected"}</b>
        </span>
        <span className="safety-fact">
          <small>Discharge</small>
          <b className={`tone-${battery?.discharge_ready === false ? "warning" : "ok"}`}>
            {battery?.discharge_ready === false ? "blocked" : "ready"}
          </b>
        </span>
        {battery?.issue_detail ? (
          <span className="safety-fact">
            <small>BMS issue</small>
            <b className="tone-critical">{battery.issue_detail}</b>
          </span>
        ) : null}
        {battery?.recovery_pending ? (
          <span className="safety-fact">
            <small>Recovery</small>
            <b className="tone-warning">pending</b>
          </span>
        ) : null}
      </div>
    </InfoPanel>
  );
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
