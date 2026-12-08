import {
  AlertTriangle,
  CircleHelp,
  KeyRound,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Wifi,
} from "lucide-react";
import { type Dispatch, type FormEvent, type SetStateAction, useEffect, useState } from "react";

import { buildAdvancedPowerDefaults } from "../../api/runtimeModeProfiles";
import type {
  AdvancedPowerSettings,
  DeviceRecord,
  DeviceSettings,
  UpsStatus,
} from "../../api/types";
import type { WifiProvisioningProgress } from "../../device-registry/context";
import { useDeviceRegistry } from "../../device-registry/context";
import { activeRecordTransport, deviceSettingsAvailable } from "../shared/channels";
import {
  ButtonLabel,
  ConnectionCallout,
  errorFeedback,
  FeedbackMessage,
  successFeedback,
  WifiProvisioningCallout,
} from "../shared/feedback";
import {
  hardwareCapabilityDetail,
  hardwareCapabilityHeadline,
  resolveUpsHardwareCapability,
} from "../shared/hardware";
import { deviceHref, navigate } from "../shared/route";
import type { UiFeedback, UpsHardwareCapability } from "../shared/types";
import { UsbDeveloperConsole } from "../shared/usb-console";

type SettingsBusy = "wifi-save" | "wifi-clear" | "advanced-power" | "advanced-power-reset" | null;

type SettingsPageModel = {
  ssid: string;
  setSsid: (value: string) => void;
  psk: string;
  setPsk: (value: string) => void;
  advancedPower: AdvancedPowerSettings;
  setAdvancedPowerDraft: Dispatch<SetStateAction<AdvancedPowerSettings>>;
  message: UiFeedback | null;
  wifiMessage: UiFeedback | null;
  wifiProgress: WifiProvisioningProgress | null;
  busy: SettingsBusy;
  transportLabel: string;
  wifiValidationMessage: string | null;
  wifiDescribedBy: string;
  settings: DeviceSettings | null;
  hardwareCapability: UpsHardwareCapability;
  settingsReady: boolean;
  onWifiSubmit: (event: FormEvent) => Promise<void>;
  onWifiClear: () => Promise<void>;
  onAdvancedPowerSubmit: (event: FormEvent) => Promise<void>;
  onAdvancedPowerReset: () => Promise<void>;
};

function useSettingsPage(record: DeviceRecord): SettingsPageModel {
  const { sendWifiConfig, clearWifiConfig, setAdvancedPower, resetAdvancedPower } =
    useDeviceRegistry();
  const settings = record.settings;
  const [ssid, setSsid] = useState(settings?.wifi.ssid ?? "");
  const [psk, setPsk] = useState("");
  const [advancedPower, setAdvancedPowerDraft] = useState<AdvancedPowerSettings>(
    settings?.advanced_power ?? defaultAdvancedPowerSettings(),
  );
  const [message, setMessage] = useState<UiFeedback | null>(null);
  const [wifiMessage, setWifiMessage] = useState<UiFeedback | null>(null);
  const [wifiProgress, setWifiProgress] = useState<WifiProvisioningProgress | null>(null);
  const [busy, setBusy] = useState<SettingsBusy>(null);
  const activeTransport = activeRecordTransport(record);
  const hardwareCapability = resolveUpsHardwareCapability(record);
  const settingsReady = deviceSettingsAvailable(record);
  const transportLabel =
    activeTransport === "http" ? "LAN" : activeTransport === "devd" ? "devd" : "hardware";
  const wifiValidationMessage = !ssid.trim()
    ? "Save requires an SSID."
    : psk.length < 8
      ? "Save requires an 8-63 character PSK."
      : null;
  const wifiDescribedBy = [
    "wifi-form-help",
    wifiValidationMessage ? "wifi-validation-help" : null,
    wifiProgress || wifiMessage ? "wifi-provisioning-message" : null,
  ]
    .filter(Boolean)
    .join(" ");

  useEffect(() => {
    if (!settings) return;
    setAdvancedPowerDraft(settings.advanced_power);
    if (settings.wifi.ssid) setSsid(settings.wifi.ssid);
  }, [settings]);

  useEffect(() => {
    if ((busy !== "wifi-save" && busy !== "wifi-clear") || !record.status?.network) return;
    setWifiProgress(wifiProgressFromStatusNetwork(record.status.network, busy, ssid));
  }, [busy, record.status?.network, ssid]);

  async function onWifiSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy("wifi-save");
    setMessage(null);
    setWifiMessage(null);
    setWifiProgress({
      phase: "saving",
      message: "Writing WiFi credentials to hardware",
    });
    const result = await sendWifiConfig(record.target.deviceId, { ssid, psk }, setWifiProgress);
    setBusy(null);
    setPsk("");
    setWifiProgress(null);
    setWifiMessage(
      result.ok
        ? successFeedback(result.message ?? `WiFi connected to ${ssid}`)
        : errorFeedback(result.error),
    );
  }

  async function onWifiClear() {
    setBusy("wifi-clear");
    setMessage(null);
    setWifiMessage(null);
    setWifiProgress({
      phase: "clearing",
      message: "Clearing WiFi credentials from hardware",
    });
    const result = await clearWifiConfig(record.target.deviceId, setWifiProgress);
    setBusy(null);
    setWifiProgress(null);
    if (result.ok) {
      setSsid("");
      setPsk("");
      setWifiMessage(
        successFeedback(result.message ?? "WiFi credentials cleared and WiFi disconnected"),
      );
    } else {
      setWifiMessage(errorFeedback(result.error));
    }
  }

  async function onAdvancedPowerSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy("advanced-power");
    setMessage(null);
    const result = await setAdvancedPower(record.target.deviceId, advancedPower);
    setBusy(null);
    setMessage(
      result.ok ? successFeedback("Advanced power settings updated") : errorFeedback(result.error),
    );
  }

  async function onAdvancedPowerReset() {
    setBusy("advanced-power-reset");
    setMessage(null);
    const result = await resetAdvancedPower(record.target.deviceId);
    setBusy(null);
    setMessage(
      result.ok ? successFeedback("Advanced power settings reset") : errorFeedback(result.error),
    );
  }

  return {
    ssid,
    setSsid,
    psk,
    setPsk,
    advancedPower,
    setAdvancedPowerDraft,
    message,
    wifiMessage,
    wifiProgress,
    busy,
    transportLabel,
    wifiValidationMessage,
    wifiDescribedBy,
    settings,
    hardwareCapability,
    settingsReady,
    onWifiSubmit,
    onWifiClear,
    onAdvancedPowerSubmit,
    onAdvancedPowerReset,
  };
}

export function SettingsPage({ record }: { record: DeviceRecord }) {
  const model = useSettingsPage(record);
  if (!model.settingsReady) {
    return <SettingsUnavailableState />;
  }
  return (
    <section className="page-flow" data-evidence-target="wifi-settings">
      <div className="settings-layout settings-layout-advanced">
        <WifiProvisioningPanel model={model} />
        <ChargeControlMovedPanel record={record} />
        <AdvancedPowerPanel model={model} />
      </div>
      <UsbDeveloperConsole logs={record.serial?.logs ?? []} trace={record.serial?.trace ?? []} />
      {model.message ? (
        <div className="command-feedback">
          {model.message.tone === "error" ? (
            <ConnectionCallout id="settings-command-message" message={model.message.message} />
          ) : (
            <FeedbackMessage feedback={model.message} />
          )}
        </div>
      ) : null}
    </section>
  );
}

function SettingsUnavailableState() {
  return (
    <section className="page-flow">
      <section className="empty-state">
        <SlidersHorizontal size={28} />
        <h2>Settings unavailable</h2>
        <p>
          This connected device does not expose the settings contract yet. Refresh it after
          upgrading firmware or use a settings-capable transport before changing settings.
        </p>
        <button className="primary-button" type="button" onClick={() => navigate("/connect")}>
          Add device
        </button>
      </section>
    </section>
  );
}

function WifiProvisioningPanel({ model }: { model: SettingsPageModel }) {
  const {
    ssid,
    setSsid,
    psk,
    setPsk,
    busy,
    wifiMessage,
    wifiProgress,
    transportLabel,
    wifiValidationMessage,
    wifiDescribedBy,
    onWifiSubmit,
    onWifiClear,
  } = model;
  return (
    <section className="info-panel settings-panel">
      <header>
        <Wifi size={18} />
        <h2>WiFi provisioning</h2>
      </header>
      <form className="settings-form" onSubmit={onWifiSubmit}>
        <label>
          SSID
          <input
            name="wifi-ssid"
            value={ssid}
            onChange={(event) => setSsid(event.target.value)}
            maxLength={32}
            aria-describedby={wifiDescribedBy}
            aria-invalid={!ssid.trim()}
            required
          />
        </label>
        <label>
          PSK
          <input
            name="wifi-psk"
            value={psk}
            onChange={(event) => setPsk(event.target.value)}
            type="password"
            minLength={8}
            maxLength={63}
            autoComplete="new-password"
            aria-describedby={wifiDescribedBy}
            aria-invalid={psk.length < 8}
            required
          />
        </label>
        <div id="wifi-form-help" className="secret-note">
          <KeyRound size={15} /> PSK is written over {transportLabel} and cleared from the form
          after submit.
        </div>
        {wifiValidationMessage ? (
          <p id="wifi-validation-help" className="field-help">
            {wifiValidationMessage}
          </p>
        ) : null}
        <div className="form-actions wifi-actions">
          <span className="wifi-save-anchor">
            <button
              className="primary-button"
              type="submit"
              disabled={busy !== null || wifiValidationMessage !== null}
              aria-describedby={wifiDescribedBy}
              aria-busy={busy === "wifi-save"}
            >
              <ButtonLabel busy={busy === "wifi-save"} busyText="Saving" text="Save WiFi" />
            </button>
            {wifiProgress || wifiMessage ? (
              <WifiProvisioningCallout
                id="wifi-provisioning-message"
                progress={wifiProgress}
                feedback={wifiMessage}
              />
            ) : null}
          </span>
          <button
            className="secondary-button"
            type="button"
            onClick={() => void onWifiClear()}
            disabled={busy !== null}
            aria-describedby={wifiProgress || wifiMessage ? "wifi-provisioning-message" : undefined}
            aria-busy={busy === "wifi-clear"}
          >
            <ButtonLabel
              icon={Trash2}
              busy={busy === "wifi-clear"}
              busyText="Clearing"
              text="Clear"
            />
          </button>
        </div>
      </form>
    </section>
  );
}

function ChargeControlMovedPanel({ record }: { record: DeviceRecord }) {
  return (
    <section className="info-panel settings-panel">
      <header>
        <SlidersHorizontal size={18} />
        <h2>Charge control moved</h2>
      </header>
      <div className="settings-copy">
        <p className="field-help">
          Manual and automatic charging controls now live on the Power page so the operator can see
          runtime path binding, limits, loop confirmation, and live charger telemetry before opening
          the manual-charge request dialog.
        </p>
        <div className="secret-note capability-note">
          <CircleHelp size={15} />
          <div>
            <strong>Use Power for charge control</strong>
            <span>
              Settings only keeps WiFi and advanced power thresholds. Power now keeps the live
              charge contract visible while the manual charge request itself runs inside a popup
              flow.
            </span>
          </div>
        </div>
        <div className="form-actions">
          <button
            className="primary-button"
            type="button"
            onClick={() => navigate(deviceHref(record.target.deviceId, "power"))}
          >
            Open Power page
          </button>
        </div>
      </div>
    </section>
  );
}

function AdvancedPowerPanel({ model }: { model: SettingsPageModel }) {
  const {
    advancedPower,
    setAdvancedPowerDraft,
    busy,
    hardwareCapability,
    settings,
    onAdvancedPowerSubmit,
    onAdvancedPowerReset,
  } = model;
  return (
    <section className="info-panel settings-panel advanced-power-panel">
      <header>
        <AlertTriangle size={18} />
        <h2>Advanced Power</h2>
      </header>
      <form className="settings-form" onSubmit={onAdvancedPowerSubmit}>
        <div className="settings-copy">
          <p className="field-help">
            Tune the persisted thresholds that materially affect standby output, input UVLO, and
            source-limited backup takeover.
          </p>
          <div className="secret-note capability-note">
            <CircleHelp size={15} />
            <div>
              <strong>{hardwareCapabilityHeadline(hardwareCapability)}</strong>
              <span>{hardwareCapabilityDetail(hardwareCapability)}</span>
            </div>
          </div>
          {hardwareCapability.source === "settings" ? (
            <p className="field-help">
              Hardware identity did not report capability fields yet, so this profile is inferred
              from the current advanced-power schema.
            </p>
          ) : null}
          {hardwareCapability.source === "unknown" ? (
            <p className="field-help">
              Hardware capability fields are not available yet. Refresh the device before making
              12V/19V-sensitive changes.
            </p>
          ) : null}
        </div>
        <AdvancedPowerField
          label="Standby drop"
          hint="How far below rated output the standby hot-standby target stays. Larger drop means less normal sharing."
          suffix="mV"
          value={advancedPower.standby_drop_mv}
          capability={settings?.advanced_power_capabilities.standby_drop_mv}
          onChange={(value) =>
            setAdvancedPowerDraft((current) => ({
              ...current,
              standby_drop_mv: value,
            }))
          }
        />
        <AdvancedPowerField
          label="Input UVLO cutoff"
          hint="Pre-TPS VIN below this level for the required sample count is treated as input absent, and MCU forces backup."
          suffix="mV"
          value={advancedPower.input_uvlo_cutoff_mv}
          capability={settings?.advanced_power_capabilities.input_uvlo_cutoff_mv}
          onChange={(value) =>
            setAdvancedPowerDraft((current) => ({
              ...current,
              input_uvlo_cutoff_mv: value,
            }))
          }
        />
        <AdvancedPowerField
          label="Input UVLO recover"
          hint="Pre-TPS VIN must recover above this level for the required sample count before MCU re-enables the input gate."
          suffix="mV"
          value={advancedPower.input_uvlo_recover_mv}
          capability={settings?.advanced_power_capabilities.input_uvlo_recover_mv}
          onChange={(value) =>
            setAdvancedPowerDraft((current) => ({
              ...current,
              input_uvlo_recover_mv: value,
            }))
          }
        />
        <AdvancedPowerField
          label="Input UVLO samples"
          hint="How many consecutive fresh samples the UVLO cutoff and recover decisions require."
          suffix="samples"
          value={advancedPower.input_uvlo_required_samples}
          capability={settings?.advanced_power_capabilities.input_uvlo_required_samples}
          onChange={(value) =>
            setAdvancedPowerDraft((current) => ({
              ...current,
              input_uvlo_required_samples: value,
            }))
          }
        />
        <AdvancedPowerField
          label="Source-limited enter delta"
          hint="How much extra TPS current must appear before MCU treats an online source as overloaded and takes over in backup mode."
          suffix="mA"
          value={advancedPower.source_limited_enter_delta_ma}
          capability={settings?.advanced_power_capabilities.source_limited_enter_delta_ma}
          onChange={(value) =>
            setAdvancedPowerDraft((current) => ({
              ...current,
              source_limited_enter_delta_ma: value,
            }))
          }
        />
        <div className="form-actions advanced-power-actions">
          <button className="primary-button" type="submit" disabled={busy !== null}>
            <ButtonLabel
              busy={busy === "advanced-power"}
              busyText="Applying"
              text="Apply advanced power"
            />
          </button>
          <button
            className="secondary-button danger-action"
            type="button"
            disabled={busy !== null}
            onClick={() => void onAdvancedPowerReset()}
          >
            <ButtonLabel
              icon={RefreshCw}
              busy={busy === "advanced-power-reset"}
              busyText="Resetting"
              text="Reset to device default"
            />
          </button>
        </div>
      </form>
    </section>
  );
}

function defaultAdvancedPowerSettings(): AdvancedPowerSettings {
  return buildAdvancedPowerDefaults(12_000);
}

function AdvancedPowerField({
  label,
  hint,
  suffix,
  value,
  capability,
  onChange,
}: {
  label: string;
  hint: string;
  suffix: string;
  value: number;
  capability:
    | {
        default: number;
        min: number;
        max: number;
        step: number;
      }
    | undefined;
  onChange: (value: number) => void;
}) {
  return (
    <label className="advanced-power-field">
      <span className="advanced-power-header">
        <strong>{label}</strong>
        <span>{suffix}</span>
      </span>
      <input
        type="number"
        inputMode="numeric"
        value={value}
        min={capability?.min}
        max={capability?.max}
        step={capability?.step}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="field-help">{hint}</span>
      <span className="advanced-power-meta">
        Default {capability?.default ?? value} {suffix} · Range {capability?.min ?? value}..
        {capability?.max ?? value} · Step {capability?.step ?? 1}
      </span>
    </label>
  );
}

function wifiProgressFromStatusNetwork(
  network: UpsStatus["network"],
  busy: "wifi-save" | "wifi-clear",
  ssid: string,
): WifiProvisioningProgress {
  if (busy === "wifi-clear") {
    return network.state === "disabled"
      ? {
          phase: "disabled",
          message: "WiFi credentials cleared and WiFi disconnected",
          network,
        }
      : {
          phase: "clearing",
          message: "Disconnecting WiFi and clearing runtime credentials",
          network,
        };
  }
  if (network.state === "connected") {
    return network.ipv4
      ? {
          phase: "connected",
          message: `WiFi connected to ${ssid} at ${network.ipv4}`,
          network,
        }
      : {
          phase: "ip",
          message: "WiFi link is up. Waiting for an IP address",
          network,
        };
  }
  if (network.state === "connecting") {
    return {
      phase: "connecting",
      message: `Connecting to ${ssid} and waiting for an IP address`,
      network,
    };
  }
  return {
    phase: "starting",
    message: "Starting WiFi with the saved credentials",
    network,
  };
}
