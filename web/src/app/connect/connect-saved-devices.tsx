import { Cable, RefreshCw, X } from "lucide-react";
import { useRef, useState } from "react";

import { toErrorEnvelope } from "../../api/client";
import type { DeviceRecord } from "../../api/types";
import {
  type DeviceChannelTransport,
  type FirmwareMismatchConsent,
  useDeviceRegistry,
} from "../../device-registry/context";
import { mismatchConsentFromError } from "../../device-registry/registry-probes";
import {
  activeRecordTransport,
  availableRecordChannels,
  channelBadgeLabel,
  channelUseText,
} from "../shared/channels";
import { ButtonLabel, errorFeedback, FeedbackMessage, successFeedback } from "../shared/feedback";
import { deviceDefaultHref, navigate } from "../shared/route";
import { companionChannelSummary, connectionEndpointLabel } from "../shared/summary";
import type { UiFeedback } from "../shared/types";
import { ConnectionBadges } from "./connect-bits";

type SavedDeviceSwitchTarget = {
  deviceId: string;
  transport: DeviceChannelTransport;
};

export function SavedDevicesPanel({
  onChannelSwitched,
}: {
  onChannelSwitched: (transport: DeviceChannelTransport) => void;
}) {
  const {
    records,
    connectKnownDeviceChannel,
    disconnectUsbSerialDevice,
    refreshDevice,
    removeDevice,
  } = useDeviceRegistry();
  const [savedDeviceMessage, setSavedDeviceMessage] = useState<UiFeedback | null>(null);
  const [savedDeviceSwitchTarget, setSavedDeviceSwitchTarget] =
    useState<SavedDeviceSwitchTarget | null>(null);
  const [override, setOverride] = useState<
    (SavedDeviceSwitchTarget & { consent: FirmwareMismatchConsent }) | null
  >(null);
  const overrideRecord = override
    ? records.find((record) => record.target.deviceId === override.deviceId)
    : null;
  const switching = useRef(false);

  async function onSavedDeviceChannelSwitch(
    record: DeviceRecord,
    transport: DeviceChannelTransport,
    ignoreFirmwareMismatch?: FirmwareMismatchConsent,
  ) {
    if (switching.current) return;
    switching.current = true;
    setSavedDeviceSwitchTarget({ deviceId: record.target.deviceId, transport });
    setSavedDeviceMessage(null);
    setOverride(null);
    try {
      const result = await connectKnownDeviceChannel(record.target.deviceId, transport, {
        ignoreFirmwareMismatch,
      });
      if (result.ok) {
        setSavedDeviceMessage(
          successFeedback(
            `Switched ${result.record.target.alias} to ${channelBadgeLabel(transport)}`,
          ),
        );
        navigate(deviceDefaultHref(result.record));
        onChannelSwitched(transport);
        return;
      }
      const consent = mismatchConsentFromError(result.error);
      if (consent && consent.deviceId === record.target.deviceId)
        setOverride({ deviceId: record.target.deviceId, transport, consent });
      setSavedDeviceMessage(errorFeedback(result.error));
    } catch (error) {
      setSavedDeviceMessage(errorFeedback(toErrorEnvelope(error)));
    } finally {
      switching.current = false;
      setSavedDeviceSwitchTarget(null);
    }
  }

  return (
    <>
      <header className="connect-panel-header">
        <div>
          <h2>Saved devices</h2>
          <span className="connect-panel-facts">
            {records.length} {records.length === 1 ? "device" : "devices"} in this browser
          </span>
        </div>
      </header>
      <div className="table-list">
        {records.map((record) => (
          <SavedDeviceRow
            key={record.target.deviceId}
            record={record}
            switchTarget={savedDeviceSwitchTarget}
            onChannelSwitch={onSavedDeviceChannelSwitch}
            onRefresh={(deviceId) => void refreshDevice(deviceId)}
            onDisconnect={(deviceId) => void disconnectUsbSerialDevice(deviceId)}
            onRemove={(deviceId) => removeDevice(deviceId)}
          />
        ))}
      </div>
      {savedDeviceMessage ? <FeedbackMessage feedback={savedDeviceMessage} /> : null}
      {override && overrideRecord ? (
        <button
          className="secondary-button small danger-action"
          type="button"
          disabled={savedDeviceSwitchTarget !== null}
          onClick={() =>
            void onSavedDeviceChannelSwitch(overrideRecord, override.transport, override.consent)
          }
        >
          Use {channelBadgeLabel(override.transport)} for {overrideRecord.target.alias} anyway
        </button>
      ) : null}
    </>
  );
}

function SavedDeviceRow({
  record,
  switchTarget,
  onChannelSwitch,
  onRefresh,
  onDisconnect,
  onRemove,
}: {
  record: DeviceRecord;
  switchTarget: SavedDeviceSwitchTarget | null;
  onChannelSwitch: (record: DeviceRecord, transport: DeviceChannelTransport) => Promise<void>;
  onRefresh: (deviceId: string) => void;
  onDisconnect: (deviceId: string) => void;
  onRemove: (deviceId: string) => void;
}) {
  return (
    <div className="table-row">
      <button
        className="table-row-main"
        type="button"
        onClick={() => navigate(deviceDefaultHref(record))}
        aria-label={`Open ${record.target.alias}`}
      >
        <strong>{record.target.alias}</strong>
        <span>{connectionEndpointLabel(record)}</span>
        {companionChannelSummary(record) ? (
          <span className="table-row-detail">{companionChannelSummary(record)}</span>
        ) : null}
      </button>
      <div className="row-actions">
        <button
          className="secondary-button small"
          type="button"
          onClick={() => navigate(deviceDefaultHref(record))}
          aria-label={`Open ${record.target.alias} page`}
        >
          Open
        </button>
        <ConnectionBadges record={record} />
        <SavedDeviceChannelActions
          record={record}
          switchTarget={switchTarget}
          onChannelSwitch={onChannelSwitch}
        />
        <button
          className="icon-button"
          type="button"
          aria-label={`Refresh ${record.target.alias}`}
          title={`Refresh ${record.target.alias}`}
          onClick={() => onRefresh(record.target.deviceId)}
        >
          <RefreshCw size={16} />
        </button>
        {record.serial?.connected && record.serial.source !== "devd" ? (
          <button
            className="icon-button"
            type="button"
            aria-label={`Disconnect ${record.target.alias}`}
            title={`Disconnect ${record.target.alias}`}
            onClick={() => onDisconnect(record.target.deviceId)}
          >
            <Cable size={16} />
          </button>
        ) : null}
        <button
          className="icon-button"
          type="button"
          aria-label={`Remove ${record.target.alias}`}
          title={`Remove ${record.target.alias}`}
          onClick={() => onRemove(record.target.deviceId)}
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
}

function SavedDeviceChannelActions({
  record,
  switchTarget,
  onChannelSwitch,
}: {
  record: DeviceRecord;
  switchTarget: SavedDeviceSwitchTarget | null;
  onChannelSwitch: (record: DeviceRecord, transport: DeviceChannelTransport) => Promise<void>;
}) {
  const channels = availableRecordChannels(record);
  if (channels.length <= 1) return null;
  const recommendedTransport = channels[0];
  const recommendedBusy =
    switchTarget?.deviceId === record.target.deviceId &&
    switchTarget.transport === recommendedTransport;
  const recommendedActive =
    activeRecordTransport(record) === recommendedTransport && record.connectionState === "online";
  const switchBusy = switchTarget !== null;
  const otherOptions = channels.slice(1).map((transport) => {
    const isBusy =
      switchTarget?.deviceId === record.target.deviceId && switchTarget.transport === transport;
    const isActive =
      activeRecordTransport(record) === transport && record.connectionState === "online";
    return {
      value: transport,
      label: channelUseText(transport, isActive, record),
      disabled: switchBusy || isBusy || isActive,
    };
  });
  return (
    <div className="channel-switch-actions">
      <button
        className="secondary-button small"
        type="button"
        disabled={recommendedActive || switchBusy}
        onClick={() => void onChannelSwitch(record, recommendedTransport)}
      >
        <ButtonLabel
          busy={Boolean(recommendedBusy)}
          busyText="Switching"
          text={channelUseText(recommendedTransport, recommendedActive, record)}
        />
      </button>
      {otherOptions.map((option) => (
        <button
          key={option.value}
          className="secondary-button small"
          type="button"
          disabled={option.disabled}
          onClick={() => void onChannelSwitch(record, option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
