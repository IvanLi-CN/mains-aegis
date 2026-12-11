import * as Dialog from "@radix-ui/react-dialog";

import type { ChargeControlDetail, DeviceSettings } from "../../api/types";
import { SegmentedControl } from "../../components/ui/segmented-control";
import { formatCurrent, formatVoltage } from "../../utils/format";
import { ButtonLabel, FeedbackMessage } from "../shared/feedback";
import { formatPowerWatts } from "../shared/format";
import type { ChargeRequestDialogState, ManualChargePrefsState } from "./power-helpers";
import {
  chargeControlEvidenceText,
  chargeControlPathLabel,
  chargeControlSummaryText,
  chargePowerPathLabel,
  manualChargePresetLabel,
} from "./power-helpers";

export function ChargeRequestDialog({
  manual,
  dialog,
}: {
  manual: ManualChargePrefsState;
  dialog: ChargeRequestDialogState;
}) {
  const requestDetail = manual.liveDetail?.summary.manual_active
    ? manual.liveDetail
    : dialog.previewDetail;
  return (
    <Dialog.Root
      open={dialog.requestDialogOpen}
      onOpenChange={(open) => {
        if (dialog.busy !== null) return;
        dialog.setRequestDialogOpen(open);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="pwa-update-dialog-overlay" />
        <Dialog.Content
          className="pwa-update-dialog charge-request-dialog"
          onCloseAutoFocus={(event) => {
            const trigger = dialog.triggerRef.current;
            if (!trigger) return;
            event.preventDefault();
            trigger.focus();
          }}
        >
          <Dialog.Title className="pwa-update-dialog-title">Request manual charge</Dialog.Title>
          <Dialog.Description className="pwa-update-dialog-description">
            Choose the target, charge current, timer, and preferred power path. The preview and
            every explanation below come from the device's formal charge-control contract.
          </Dialog.Description>
          <div className="settings-form">
            <ChargeRequestFields manual={manual} disabled={dialog.busy !== null} />
            <ChargeRequestEvidence
              manual={manual}
              requestDetail={requestDetail}
              previewBusy={dialog.previewBusy}
            />
            <ChargeCapabilities settings={manual.settings} />
            {dialog.dialogFeedback ? <FeedbackMessage feedback={dialog.dialogFeedback} /> : null}
          </div>
          <ChargeRequestDialogActions
            manual={manual}
            dialog={dialog}
            requestDetail={requestDetail}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ChargeRequestFields({
  manual,
  disabled,
}: {
  manual: ManualChargePrefsState;
  disabled: boolean;
}) {
  const { manualPrefs, setManualPrefs } = manual;
  return (
    <>
      <SettingsSegmentedControl
        label="Charge target"
        disabled={disabled}
        value={manualPrefs.target}
        options={[
          ["pack_3v7", "3.7V"],
          ["rsoc_80", "80%"],
          ["full_100", "100%"],
        ]}
        onChange={(target) =>
          setManualPrefs((current) => ({
            ...current,
            target: target as DeviceSettings["manual_charge"]["target"],
          }))
        }
      />
      <SettingsSegmentedControl
        label="Charge speed"
        disabled={disabled}
        value={manualPrefs.speed}
        options={[
          ["ma_100", "100mA"],
          ["ma_500", "500mA"],
        ]}
        onChange={(speed) =>
          setManualPrefs((current) => ({
            ...current,
            speed: speed as DeviceSettings["manual_charge"]["speed"],
          }))
        }
      />
      <SettingsSegmentedControl
        label="Timer"
        disabled={disabled}
        value={String(manualPrefs.timer_h)}
        options={[
          ["1", "1h"],
          ["2", "2h"],
          ["6", "6h"],
        ]}
        onChange={(timer) =>
          setManualPrefs((current) => ({
            ...current,
            timer_h: Number(timer) as 1 | 2 | 6,
          }))
        }
      />
      <SettingsSegmentedControl
        label="Power path"
        disabled={disabled}
        value={manualPrefs.power_path ?? "auto"}
        options={[
          ["auto", "Auto"],
          ["dcin", "DCIN"],
          ["usbc", "USB-C"],
        ]}
        onChange={(powerPath) =>
          setManualPrefs((current) => ({
            ...current,
            power_path: powerPath,
          }))
        }
      />
    </>
  );
}

function ChargeRequestEvidence({
  manual,
  requestDetail,
  previewBusy,
}: {
  manual: ManualChargePrefsState;
  requestDetail: ChargeControlDetail | null | undefined;
  previewBusy: boolean;
}) {
  return (
    <div className="settings-copy">
      <p className="field-help">
        Next preset: {manualChargePresetLabel(manual.manualPrefs)} via{" "}
        {chargePowerPathLabel(manual.manualPrefs.power_path ?? "auto")}.
      </p>
      <p className="field-help">Planned path: {chargeControlPathLabel(requestDetail)}.</p>
      <p className="field-help">
        {previewBusy
          ? "Loading direct readiness evidence from the device..."
          : chargeControlSummaryText(requestDetail)}
      </p>
      {requestDetail?.readiness.state === "confirm_required" ? (
        <p className="field-help">
          Granting override only bypasses:{" "}
          {requestDetail.readiness.loop_override.allowed_guards.join(", ")}. Current output power is{" "}
          {requestDetail.telemetry.power_telemetry_fresh !== true ||
          requestDetail.telemetry.output_power_w10 === null
            ? "unknown"
            : formatPowerWatts(requestDetail.telemetry.output_power_w10)}
          .
        </p>
      ) : null}
      {chargeControlEvidenceText(requestDetail) ? (
        <p className="field-help">Direct evidence: {chargeControlEvidenceText(requestDetail)}</p>
      ) : null}
    </div>
  );
}

function ChargeCapabilities({ settings }: { settings: DeviceSettings | null }) {
  return (
    <details className="settings-copy">
      <summary>Charge capabilities and rules</summary>
      <p className="field-help">
        Target voltage: {formatVoltage(settings?.charge_capabilities?.target_voltage_mv)}. Normal /
        derated current: {formatCurrent(settings?.charge_capabilities?.normal_current_ma)} /{" "}
        {formatCurrent(settings?.charge_capabilities?.dc_derated_current_ma)}. DCIN limit:{" "}
        {formatCurrent(settings?.charge_capabilities?.dcin_input_limit_ma)}.
      </p>
      <p className="field-help">
        USB-C PD gate:{" "}
        {settings?.charge_capabilities
          ? `${(settings.charge_capabilities.usb_pd_high_power_min_voltage_mv / 1000).toFixed(2)} V-${(settings.charge_capabilities.usb_pd_high_power_max_voltage_mv / 1000).toFixed(2)} V / ${(settings.charge_capabilities.usb_pd_high_power_min_power_mw / 1000).toFixed(0)} W`
          : "--"}
        . Loop-free start:{" "}
        {settings?.charge_capabilities
          ? `< ${(settings.charge_capabilities.loop_start_max_power_without_confirm_w10 / 10).toFixed(1)} W`
          : "--"}
        . Loop stop latch:{" "}
        {settings?.charge_capabilities
          ? `> ${(settings.charge_capabilities.loop_stop_power_latched_w10 / 10).toFixed(1)} W`
          : "--"}
        .
      </p>
    </details>
  );
}

function ChargeRequestDialogActions({
  manual,
  dialog,
  requestDetail,
}: {
  manual: ManualChargePrefsState;
  dialog: ChargeRequestDialogState;
  requestDetail: ChargeControlDetail | null | undefined;
}) {
  const { busy } = dialog;
  const manualActive = requestDetail?.summary.manual_active === true;
  const boundPath = requestDetail?.readiness.planned_path.bound;
  return (
    <div className="pwa-update-dialog-actions">
      <Dialog.Close asChild>
        <button className="secondary-button" type="button" disabled={busy !== null}>
          Cancel
        </button>
      </Dialog.Close>
      {manualActive ? (
        <button
          className="secondary-button"
          type="button"
          disabled={busy !== null}
          onClick={() => void dialog.onRequestDialogStop()}
        >
          <ButtonLabel busy={busy === "stop"} busyText="Stopping" text="STOP" />
        </button>
      ) : null}
      <button
        className="secondary-button"
        type="button"
        disabled={busy !== null}
        onClick={() => void dialog.onRequestDialogSaveDefaults()}
      >
        <ButtonLabel busy={busy === "request-save"} busyText="Saving" text="Save defaults" />
      </button>
      <button
        className="primary-button"
        type="button"
        disabled={
          busy !== null ||
          dialog.previewBusy ||
          (boundPath !== "dcin" && boundPath !== "usbc") ||
          (requestDetail?.readiness.action !== "start" &&
            requestDetail?.readiness.action !== "confirm_loop") ||
          manual.liveDetail?.summary.manual_active === true
        }
        onClick={() => void dialog.onRequestDialogStart()}
      >
        <ButtonLabel
          busy={busy === "request-start" || busy === "confirm"}
          busyText={busy === "confirm" ? "Confirming" : "Requesting"}
          text={
            requestDetail?.readiness.state === "confirm_required"
              ? "Allow and START"
              : "Request START"
          }
        />
      </button>
    </div>
  );
}

function SettingsSegmentedControl<T extends string>({
  label,
  disabled,
  value,
  options,
  onChange,
}: {
  label: string;
  disabled: boolean;
  value: T;
  options: Array<[T, string]>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="control-row">
      <span>{label}</span>
      <SegmentedControl
        label={label}
        disabled={disabled}
        value={value}
        options={options}
        onChange={onChange}
        variant="compact"
      />
    </div>
  );
}
