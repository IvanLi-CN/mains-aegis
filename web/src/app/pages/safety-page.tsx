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
  const gate = status?.output.gate_reason ?? "unknown";
  const charger = status?.charger.state ?? "unknown";
  const chargeFet = fetWord(battery?.charge_fet_on);
  const dischargeFet = fetWord(battery?.discharge_fet_on);
  const prechargeFet = fetWord(battery?.precharge_fet_on);
  const { verdict, chargeOutcome, dischargeOutcome } = protectionModel(status);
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

const unknownPath = { word: "unknown", tone: "offline" } as const;
const inactivePath = { word: "inactive", tone: "offline" } as const;
const blockedPath = { word: "blocked", tone: "critical" } as const;
const allowedPath = { word: "allowed", tone: "ok" } as const;

function chargeProtectionOutcome(status: UpsStatus | null): ProtectionOutcome {
  const charger = status?.charger;
  const fet = status?.battery.charge_fet_on;
  const noInput = status?.mode === "backup" && status.input.mains_present === false;
  if (
    charger?.state === "fault" ||
    charger?.state === "err" ||
    (fet === false && noInput === false)
  )
    return blockedPath;
  if (charger?.allow_charge === true && fet === true) return allowedPath;
  if (
    charger?.allow_charge === false &&
    charger.state !== undefined &&
    charger.state !== "unknown" &&
    (fet === true || (fet === false && noInput))
  )
    return { word: noInput ? "no input" : "idle", tone: "info" };
  return unknownPath;
}

function dischargeProtectionOutcome(status: UpsStatus | null): ProtectionOutcome {
  const battery = status?.battery;
  const gate = status?.output.gate_reason;
  if (
    battery?.discharge_fet_on === false ||
    battery?.discharge_ready === false ||
    (gate != null && gate !== "none")
  )
    return blockedPath;
  if (battery?.discharge_fet_on === true && battery.discharge_ready === true && gate === "none")
    return allowedPath;
  return unknownPath;
}

function protectionModel(status: DeviceRecord["status"]): {
  verdict: ProtectionVerdict;
  chargeOutcome: ProtectionOutcome;
  dischargeOutcome: ProtectionOutcome;
} {
  const battery = status?.battery;
  const packAbsent = battery?.no_battery === true || battery?.state === "missing";
  const chargeOutcome = packAbsent ? inactivePath : chargeProtectionOutcome(status);
  const dischargeOutcome = packAbsent ? inactivePath : dischargeProtectionOutcome(status);
  return {
    chargeOutcome,
    dischargeOutcome,
    verdict: protectionVerdict(battery, packAbsent, chargeOutcome, dischargeOutcome),
  };
}

function protectionVerdict(
  battery: UpsStatus["battery"] | undefined,
  packAbsent: boolean,
  charge: ProtectionOutcome,
  discharge: ProtectionOutcome,
): ProtectionVerdict {
  if (!battery)
    return {
      word: "No data",
      tone: "offline",
      caption: "No battery telemetry in the current snapshot.",
    };
  if (packAbsent) return { word: "No pack", tone: "offline", caption: "No battery pack detected." };
  if (battery.recovery_pending)
    return {
      word: "Recovering",
      tone: "warning",
      caption: "The BMS is re-enabling paths after a protection trip.",
    };
  if (battery.issue_detail)
    return { word: "Blocked", tone: "critical", caption: `BMS reports ${battery.issue_detail}.` };
  if (charge.word === "blocked" || discharge.word === "blocked")
    return {
      word: "Blocked",
      tone: "critical",
      caption: "A protection gate is blocking a power path.",
    };
  if (charge.word === "unknown" || discharge.word === "unknown")
    return {
      word: "Unverified",
      tone: "offline",
      caption: "Not enough telemetry to verify both paths.",
    };
  if (charge.word === "no input")
    return {
      word: "On battery",
      tone: "info",
      caption: "Discharge is ready. Charging is idle without input.",
    };
  return {
    word: "Clear",
    tone: "ok",
    caption: "No protection gate is blocking the available paths.",
  };
}

function fetWord(state: boolean | null | undefined): string {
  return state === true ? "closed" : state === false ? "open" : "unknown";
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
  if (gate === "none") return "ok";
  return gate === "unknown" ? "offline" : "warning";
}

function prechargeGateTone(prechargeFet: string): OverviewTone {
  return prechargeFet === "closed" ? "warning" : "offline";
}

function prechargeLaneOutcome(prechargeFet: string): ProtectionOutcome {
  if (prechargeFet === "closed") return { word: "active", tone: "warning" };
  if (prechargeFet === "open") return { word: "idle", tone: "info" };
  return { word: "unknown", tone: "offline" };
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
  const overall = overallThermalState(
    sensors.map((sensor) => sensor.state),
    sensors.map((sensor) => sensor.temp),
  );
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
            <b
              className={`thermal-sensor-value tone-${thermalStateTone(sensor.state, sensor.temp)}`}
            >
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
