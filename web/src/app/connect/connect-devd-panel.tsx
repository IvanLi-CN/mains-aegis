import { Globe2, Loader2, Radio, RefreshCw, Server } from "lucide-react";
import { type Dispatch, type SetStateAction, useMemo, useRef, useState } from "react";

import { bindDevdDevice, normalizeBaseUrl, toErrorEnvelope } from "../../api/client";
import type { DevdDevice, DeviceRecord } from "../../api/types";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import {
  type DeviceChannelTransport,
  type FirmwareMismatchConsent,
  useDeviceRegistry,
} from "../../device-registry/context";
import { mismatchConsentFromError } from "../../device-registry/registry-probes";
import {
  bindTargetLabel,
  buildDiscoveredLogicalDevices,
  type DiscoveredLogicalDevice,
  devdLanBaseUrl,
  devdLogicalDeviceId,
  isConnectableDevdDevice,
} from "../fleet/discovery";
import {
  activeRecordTransport,
  channelActionLabel,
  channelBadgeLabel,
  channelDiscoverActionText,
  channelDiscoverBusyText,
  channelOpenText,
  channelUseText,
  transportBadgeClass,
} from "../shared/channels";
import {
  ButtonLabel,
  ConnectionCallout,
  errorFeedback,
  FeedbackMessage,
  successFeedback,
} from "../shared/feedback";
import { deviceDefaultHref, deviceHref, navigate } from "../shared/route";
import type { FleetDiscoveryStatus, UiFeedback } from "../shared/types";
import { CompanionHelpBubble, DeviceOpenAction } from "./connect-bits";

export type DevdFirmwareOverride = {
  channelId: string;
  devdTarget: string;
  bindLogicalDeviceId?: string;
  consent: FirmwareMismatchConsent;
};

export type DevdMessaging = {
  devdMessage: UiFeedback | null;
  setDevdMessage: (message: UiFeedback | null) => void;
  devdFirmwareOverrideMessage: UiFeedback | null;
  setDevdFirmwareOverrideMessage: (message: UiFeedback | null) => void;
  devdFirmwareOverride: DevdFirmwareOverride | null;
  setDevdFirmwareOverride: (override: DevdFirmwareOverride | null) => void;
  visibleDevdMessage: UiFeedback | null;
  dismissDevdMessage: () => void;
  refreshDevdDiscovery: (options?: { clearMessage?: boolean }) => Promise<void>;
};

type BindTargetOption = {
  deviceId: string;
  label: string;
};

type DiscoveredDeviceContext = {
  devdBaseUrl: string;
  transport: Extract<DeviceChannelTransport, "http" | "devd">;
  discoveredRecord: DeviceRecord | null;
  bindTargetRecord: DeviceRecord | null;
  existingRecord: DeviceRecord | null;
};

type DiscoveredBindOutcome =
  | { kind: "error"; error: unknown }
  | { kind: "bound" }
  | { kind: "proceed" };

function resolveDiscoveredDeviceContext(
  device: DevdDevice,
  records: DeviceRecord[],
  devdTarget: string,
  bindLogicalDeviceId?: string,
): DiscoveredDeviceContext {
  const devdBaseUrl = normalizeBaseUrl(devdTarget);
  const transport: Extract<DeviceChannelTransport, "http" | "devd"> =
    device.transport === "lan" ? "http" : "devd";
  const discoveredRecord = devdLogicalDeviceId(device)
    ? (records.find((record) => record.target.deviceId === devdLogicalDeviceId(device)) ?? null)
    : null;
  const bindTargetRecord = bindLogicalDeviceId
    ? (records.find((record) => record.target.deviceId === bindLogicalDeviceId) ?? null)
    : null;
  const existingRecord = discoveredRecord ?? bindTargetRecord;
  return { devdBaseUrl, transport, discoveredRecord, bindTargetRecord, existingRecord };
}

async function bindDiscoveredDeviceIfNeeded(
  device: DevdDevice,
  context: DiscoveredDeviceContext,
  refreshDevdDiscovery: (options?: { clearMessage?: boolean }) => Promise<void>,
): Promise<DiscoveredBindOutcome> {
  // A persisted binding without a logical id still needs the chosen target.
  if (
    context.discoveredRecord ||
    context.transport !== "devd" ||
    device.binding?.logical_device_id
  ) {
    return { kind: "proceed" };
  }
  try {
    await bindDevdDevice(
      device.id,
      { logicalDeviceId: context.bindTargetRecord?.target.deviceId },
      context.devdBaseUrl,
    );
  } catch (error) {
    return { kind: "error", error };
  }
  await refreshDevdDiscovery({ clearMessage: true }).catch(() => undefined);
  return { kind: "bound" };
}

function clearDevdBindTarget(
  setDevdBindTargets: Dispatch<SetStateAction<Record<string, string>>>,
  deviceId: string,
) {
  setDevdBindTargets((current) => {
    const next = { ...current };
    delete next[deviceId];
    return next;
  });
}

function connectDiscoveredDevice(
  registry: Pick<
    ReturnType<typeof useDeviceRegistry>,
    "addDevice" | "addDevdDevice" | "connectKnownDeviceChannel"
  >,
  device: DevdDevice,
  context: DiscoveredDeviceContext,
  devdTarget: string,
  ignoreFirmwareMismatch?: FirmwareMismatchConsent,
) {
  if (context.transport === "http") {
    const expectedDeviceId = devdLogicalDeviceId(device);
    const target = devdLanBaseUrl(device, device.identity);
    if (!expectedDeviceId || !target) return null;
    return registry.addDevice({
      target,
      expectedDeviceId,
      alias: context.existingRecord?.target.alias,
      location: context.existingRecord?.target.location ?? "LAN",
    });
  }
  return context.existingRecord
    ? registry.connectKnownDeviceChannel(context.existingRecord.target.deviceId, "devd", {
        ignoreFirmwareMismatch,
      })
    : registry.addDevdDevice({
        target: devdTarget,
        devdDeviceId: device.id,
        ignoreFirmwareMismatch,
      });
}

function useDevdDeviceActions({
  devdTarget,
  records,
  messaging,
}: {
  devdTarget: string;
  records: DeviceRecord[];
  messaging: DevdMessaging;
}): DevdDeviceActions {
  const registry = useDeviceRegistry();
  const { confirmDevdCompanionLan, dismissDevdCompanionLan } = registry;
  const [queryBindLogicalDeviceId] = useState(
    () =>
      new URLSearchParams(window.location.search).get("mock_bind_logical_device_id")?.trim() || "",
  );
  const [devdConnectingDeviceId, setDevdConnectingDeviceId] = useState<string | null>(null);
  const [devdBusy, setDevdBusy] = useState(false);
  const actionPending = useRef(false);
  const [companionConfirmingDeviceId, setCompanionConfirmingDeviceId] = useState<string | null>(
    null,
  );
  const [companionDismissingDeviceId, setCompanionDismissingDeviceId] = useState<string | null>(
    null,
  );
  const [devdBindTargets, setDevdBindTargets] = useState<Record<string, string>>(() => {
    const initialTargets: Record<string, string> = {};
    if (queryBindLogicalDeviceId) {
      initialTargets["mock-devd-usb-pending"] = queryBindLogicalDeviceId;
    }
    return initialTargets;
  });
  const {
    setDevdMessage,
    setDevdFirmwareOverrideMessage,
    setDevdFirmwareOverride,
    refreshDevdDiscovery,
  } = messaging;

  async function onDiscoveredDeviceAction(
    device: DevdDevice,
    ignoreFirmwareMismatch?: FirmwareMismatchConsent,
    bindLogicalDeviceId?: string,
  ) {
    if (actionPending.current) return;
    if (!isConnectableDevdDevice(device)) {
      setDevdMessage(
        errorFeedback({
          code: "device_not_connectable",
          message: "This devd device is not ready for Web connection yet",
          retryable: true,
          details: { device },
        }),
      );
      return;
    }
    const context = resolveDiscoveredDeviceContext(
      device,
      records,
      devdTarget,
      bindLogicalDeviceId,
    );
    if (
      bindLogicalDeviceId &&
      (!context.bindTargetRecord || context.bindTargetRecord.target.temporary)
    ) {
      setDevdMessage({
        tone: "error",
        message: "The selected bind target is no longer saved. Choose a device again.",
      });
      return;
    }
    actionPending.current = true;
    setDevdConnectingDeviceId(device.id);
    setDevdBusy(true);
    setDevdMessage(null);
    setDevdFirmwareOverrideMessage(null);
    setDevdFirmwareOverride(null);
    try {
      await runDiscoveredDeviceAction(device, context, ignoreFirmwareMismatch, bindLogicalDeviceId);
    } catch (error) {
      setDevdMessage(errorFeedback(toErrorEnvelope(error)));
    } finally {
      actionPending.current = false;
      setDevdBusy(false);
      setDevdConnectingDeviceId(null);
    }
  }

  async function runDiscoveredDeviceAction(
    device: DevdDevice,
    context: DiscoveredDeviceContext,
    ignoreFirmwareMismatch?: FirmwareMismatchConsent,
    bindLogicalDeviceId?: string,
  ) {
    const outcome = await bindDiscoveredDeviceIfNeeded(device, context, refreshDevdDiscovery);
    if (outcome.kind === "error") {
      setDevdMessage(errorFeedback(toErrorEnvelope(outcome.error)));
      return;
    }
    if (outcome.kind === "bound") {
      clearDevdBindTarget(setDevdBindTargets, device.id);
      setDevdMessage(
        successFeedback(
          `Bound USB for ${context.bindTargetRecord?.target.alias ?? context.bindTargetRecord?.target.deviceId ?? "saved device"}`,
        ),
      );
      return;
    }
    const result = await connectDiscoveredDevice(
      registry,
      device,
      context,
      devdTarget,
      ignoreFirmwareMismatch,
    );
    if (!result) {
      setDevdMessage({
        tone: "error",
        message: "Discovery did not identify a direct WiFi endpoint for this device.",
      });
      return;
    }
    if (result.ok) {
      setDevdFirmwareOverride(null);
      setDevdFirmwareOverrideMessage(null);
      clearDevdBindTarget(setDevdBindTargets, device.id);
      const actionLabel = context.existingRecord
        ? `Using ${channelActionLabel(context.transport)}`
        : context.transport === "devd"
          ? "Bound USB"
          : "Added WiFi";
      setDevdMessage(successFeedback(`${actionLabel} for ${result.record.target.alias}`));
      navigate(deviceHref(result.record.target.deviceId, "settings"));
      void refreshDevdDiscovery();
    } else {
      const feedback = errorFeedback(result.error);
      const consent = mismatchConsentFromError(result.error);
      setDevdFirmwareOverride(
        consent ? { channelId: device.id, devdTarget, bindLogicalDeviceId, consent } : null,
      );
      setDevdFirmwareOverrideMessage(consent ? feedback : null);
      setDevdMessage(feedback);
    }
  }

  async function onConfirmCompanionLan(device: DevdDevice) {
    setCompanionConfirmingDeviceId(device.id);
    setDevdMessage(null);
    const result = await confirmDevdCompanionLan(device.id, normalizeBaseUrl(devdTarget));
    setCompanionConfirmingDeviceId(null);
    if (result.ok) {
      setDevdMessage(successFeedback(`Added LAN companion for ${result.record.target.alias}`));
      void refreshDevdDiscovery({ clearMessage: false });
      return;
    }
    setDevdMessage(errorFeedback(result.error));
  }

  async function onDismissCompanionLan(device: DevdDevice) {
    setCompanionDismissingDeviceId(device.id);
    setDevdMessage(null);
    const result = await dismissDevdCompanionLan(device.id, normalizeBaseUrl(devdTarget));
    setCompanionDismissingDeviceId(null);
    if (result.ok) {
      setDevdMessage(successFeedback(`Ignored LAN companion prompt for ${device.display_name}`));
      void refreshDevdDiscovery({ clearMessage: false });
      return;
    }
    setDevdMessage(errorFeedback(result.error));
  }

  return {
    devdConnectingDeviceId,
    devdBusy,
    companionConfirmingDeviceId,
    companionDismissingDeviceId,
    devdBindTargets,
    setDevdBindTargets,
    queryBindLogicalDeviceId,
    onDiscoveredDeviceAction,
    onConfirmCompanionLan,
    onDismissCompanionLan,
  };
}

export type DevdDeviceActions = {
  devdConnectingDeviceId: string | null;
  devdBusy: boolean;
  companionConfirmingDeviceId: string | null;
  companionDismissingDeviceId: string | null;
  devdBindTargets: Record<string, string>;
  setDevdBindTargets: Dispatch<SetStateAction<Record<string, string>>>;
  queryBindLogicalDeviceId: string;
  onDiscoveredDeviceAction: (
    device: DevdDevice,
    ignoreFirmwareMismatch?: FirmwareMismatchConsent,
    bindLogicalDeviceId?: string,
  ) => Promise<void>;
  onConfirmCompanionLan: (device: DevdDevice) => Promise<void>;
  onDismissCompanionLan: (device: DevdDevice) => Promise<void>;
};

export function DevdDiscoveryPanel({
  devdTarget,
  devdDevices,
  devdStatus,
  devdLastUpdatedLabel,
  devdSummary,
  messaging,
}: {
  devdTarget: string;
  devdDevices: DevdDevice[];
  devdStatus: FleetDiscoveryStatus;
  devdLastUpdatedLabel: string;
  devdSummary: string;
  messaging: DevdMessaging;
}) {
  const { records } = useDeviceRegistry();
  const actions = useDevdDeviceActions({ devdTarget, records, messaging });
  const { visibleDevdMessage, refreshDevdDiscovery } = messaging;
  const bindTargetOptions = useMemo<BindTargetOption[]>(
    () =>
      [...records]
        .filter((record) => !record.target.temporary)
        .sort((left, right) => left.target.alias.localeCompare(right.target.alias))
        .map((record) => ({
          deviceId: record.target.deviceId,
          label: bindTargetLabel(record),
        })),
    [records],
  );
  const discoveredLogicalDevices = useMemo(
    () => buildDiscoveredLogicalDevices(devdDevices, records),
    [devdDevices, records],
  );

  return (
    <section className="devd-discovery-panel" data-evidence-target="devd-discovery">
      <header className="devd-discovery-header">
        <div>
          <h2>
            <Server size={18} /> mains-aegis-devd device records
          </h2>
          <span className="devd-discovery-facts">
            {discoveredLogicalDevices.length}{" "}
            {discoveredLogicalDevices.length === 1 ? "device" : "devices"} · last refresh{" "}
            {devdLastUpdatedLabel}
          </span>
        </div>
        <div className="devd-discovery-status">
          <span
            className={`transport-badge ${devdStatus === "available" ? "devd" : devdStatus === "unavailable" ? "offline" : "adapter"}`}
          >
            {devdSummary}
          </span>
          <button
            className="icon-button"
            type="button"
            aria-label="Refresh devd device list"
            title="Refresh devd device list"
            onClick={() => void refreshDevdDiscovery({ clearMessage: true })}
            disabled={actions.devdBusy}
          >
            <RefreshCw size={16} />
          </button>
        </div>
      </header>

      <div className="devd-device-list" aria-live="polite">
        {devdStatus === "checking" && devdDevices.length === 0 ? (
          <div className="devd-empty-state">
            <Loader2 size={18} className="spin-icon" />
            <strong>Loading devd device records</strong>
            <span>Reading current USB and LAN records from mains-aegis-devd.</span>
          </div>
        ) : null}
        {devdStatus === "available" && devdDevices.length === 0 ? (
          <div className="devd-empty-state">
            <Radio size={18} />
            <strong>No device records yet</strong>
            <span>
              devd is reachable, but it is not reporting any USB or LAN device records right now.
            </span>
          </div>
        ) : null}
        {devdStatus === "unavailable" && devdDevices.length === 0 ? (
          <div className="devd-empty-state">
            <Server size={18} />
            <strong>Couldn’t reach mains-aegis-devd</strong>
            <span>Check that devd is running and reachable, then retry device discovery.</span>
            <button
              className="icon-button"
              type="button"
              onClick={() => void refreshDevdDiscovery({ clearMessage: true })}
              disabled={actions.devdBusy}
            >
              <RefreshCw size={16} /> Retry
            </button>
          </div>
        ) : null}
        {discoveredLogicalDevices.map((device) => (
          <DevdDeviceCard
            key={device.key}
            device={device}
            actions={actions}
            bindTargetOptions={bindTargetOptions}
            firmwareOverride={
              messaging.devdFirmwareOverride?.devdTarget === devdTarget
                ? messaging.devdFirmwareOverride
                : null
            }
          />
        ))}
      </div>
      {visibleDevdMessage?.tone === "error" ? (
        <ConnectionCallout
          id="devd-connect-message"
          message={visibleDevdMessage.message}
          onDismiss={messaging.dismissDevdMessage}
        />
      ) : null}
      {visibleDevdMessage?.tone === "success" ? (
        <FeedbackMessage feedback={visibleDevdMessage} />
      ) : null}
    </section>
  );
}

type DevdDeviceCardModel = {
  existingRecord: DeviceRecord | null;
  activeTransport: DeviceChannelTransport | null;
  defaultTransport: Extract<DeviceChannelTransport, "http" | "devd">;
  primaryChannel: DevdDevice | undefined;
  overrideChannel: ({ channel: DevdDevice } & DevdFirmwareOverride) | undefined;
  pendingCompanion: DevdDevice["companion_lan_candidate"] | null;
  devdChannel: DevdDevice | null;
  showPendingCompanion: boolean;
  isConnectingDevice: boolean;
  needsBindTargetSelection: boolean;
  selectedBindTargetId: string;
  alternateTransportOptions: Array<{
    value: Extract<DeviceChannelTransport, "http" | "devd">;
    label: string;
    disabled: boolean;
  }>;
  openTransportOptions: Array<{
    value: Extract<DeviceChannelTransport, "http" | "devd">;
    label: string;
    disabled: boolean;
  }>;
};

function resolveNeedsBindTargetSelection(
  device: DiscoveredLogicalDevice,
  existingRecord: DeviceRecord | null,
  primaryChannel: DevdDevice | undefined,
  bindTargetOptions: BindTargetOption[],
): boolean {
  return Boolean(
    !existingRecord &&
      primaryChannel?.transport === "native_serial" &&
      !primaryChannel.binding?.logical_device_id &&
      device.deviceId === null &&
      bindTargetOptions.length > 0,
  );
}

function resolveSelectedBindTargetId(
  primaryChannel: DevdDevice | undefined,
  needsBindTargetSelection: boolean,
  devdBindTargets: Record<string, string>,
  queryBindLogicalDeviceId: string,
  bindTargetOptions: BindTargetOption[],
): string {
  if (!primaryChannel || !needsBindTargetSelection) return "";
  const chosen = devdBindTargets[primaryChannel.id] ?? queryBindLogicalDeviceId;
  if (chosen) return bindTargetOptions.some((option) => option.deviceId === chosen) ? chosen : "";
  return bindTargetOptions.length === 1 ? bindTargetOptions[0].deviceId : "";
}

function resolveAlternateTransportOptions(
  device: DiscoveredLogicalDevice,
  defaultTransport: Extract<DeviceChannelTransport, "http" | "devd">,
  activeTransport: DeviceChannelTransport | null,
  existingRecord: DeviceRecord | null,
  devdBusy: boolean,
): DevdDeviceCardModel["alternateTransportOptions"] {
  return device.availableTransports
    .filter((transport) => transport !== defaultTransport)
    .map((transport) => {
      const channel = device.channels[transport];
      const isCurrent =
        activeTransport === transport && existingRecord?.connectionState === "online";
      return {
        value: transport,
        label: existingRecord
          ? channelUseText(transport, isCurrent)
          : channelDiscoverActionText(transport),
        disabled: !channel || !isConnectableDevdDevice(channel) || devdBusy || isCurrent,
      };
    });
}

function resolveDevdDeviceCardModel(
  device: DiscoveredLogicalDevice,
  options: {
    devdFirmwareOverride: DevdFirmwareOverride | null;
    devdConnectingDeviceId: string | null;
    devdBusy: boolean;
    devdBindTargets: Record<string, string>;
    queryBindLogicalDeviceId: string;
    bindTargetOptions: BindTargetOption[];
  },
): DevdDeviceCardModel {
  const existingRecord = device.existingRecord;
  const activeTransport = existingRecord ? activeRecordTransport(existingRecord) : null;
  const defaultTransport = device.availableTransports[0];
  const primaryChannel = device.channels[defaultTransport];
  const override = options.devdFirmwareOverride;
  const channel = device.channels.devd;
  const overrideChannel =
    override && channel?.id === override.channelId ? { channel, ...override } : undefined;
  const pendingCompanion = device.pendingCompanionCandidate;
  const devdChannel = device.channels.devd ?? null;
  const showPendingCompanion =
    Boolean(devdChannel) && Boolean(pendingCompanion) && !devdChannel?.binding?.lan_companion;
  const isConnectingDevice = primaryChannel
    ? options.devdConnectingDeviceId === primaryChannel.id
    : false;
  const needsBindTargetSelection = resolveNeedsBindTargetSelection(
    device,
    existingRecord,
    primaryChannel,
    options.bindTargetOptions,
  );
  const selectedBindTargetId = resolveSelectedBindTargetId(
    primaryChannel,
    needsBindTargetSelection,
    options.devdBindTargets,
    options.queryBindLogicalDeviceId,
    options.bindTargetOptions,
  );
  const alternateTransportOptions = resolveAlternateTransportOptions(
    device,
    defaultTransport,
    activeTransport,
    existingRecord,
    options.devdBusy,
  );
  const openTransportOptions = [
    {
      value: defaultTransport as Extract<DeviceChannelTransport, "http" | "devd">,
      label: channelOpenText(defaultTransport),
      disabled: !primaryChannel || !isConnectableDevdDevice(primaryChannel) || options.devdBusy,
    },
    ...alternateTransportOptions.map((option) => ({
      ...option,
      label: channelOpenText(option.value as Extract<DeviceChannelTransport, "http" | "devd">),
    })),
  ];
  return {
    existingRecord,
    activeTransport,
    defaultTransport,
    primaryChannel,
    overrideChannel,
    pendingCompanion,
    devdChannel,
    showPendingCompanion,
    isConnectingDevice,
    needsBindTargetSelection,
    selectedBindTargetId,
    alternateTransportOptions,
    openTransportOptions,
  };
}

function DevdDeviceCard({
  device,
  actions,
  bindTargetOptions,
  firmwareOverride,
}: {
  device: DiscoveredLogicalDevice;
  actions: DevdDeviceActions;
  bindTargetOptions: BindTargetOption[];
  firmwareOverride: DevdFirmwareOverride | null;
}) {
  const model = resolveDevdDeviceCardModel(device, {
    devdFirmwareOverride: firmwareOverride,
    devdConnectingDeviceId: actions.devdConnectingDeviceId,
    devdBusy: actions.devdBusy,
    devdBindTargets: actions.devdBindTargets,
    queryBindLogicalDeviceId: actions.queryBindLogicalDeviceId,
    bindTargetOptions,
  });
  return (
    <article
      className={`devd-device-card ${model.primaryChannel && isConnectableDevdDevice(model.primaryChannel) ? "" : "is-muted"}`}
    >
      <DevdDeviceCardMain device={device} defaultTransport={model.defaultTransport} />
      <DevdDeviceCardActions
        device={device}
        model={model}
        actions={actions}
        bindTargetOptions={bindTargetOptions}
      />
      {model.showPendingCompanion && model.devdChannel ? (
        <PendingCompanionCallout
          channel={model.devdChannel}
          pendingCompanion={model.pendingCompanion}
          actions={actions}
        />
      ) : null}
    </article>
  );
}

function DevdDeviceCardMain({
  device,
  defaultTransport,
}: {
  device: DiscoveredLogicalDevice;
  defaultTransport: Extract<DeviceChannelTransport, "http" | "devd">;
}) {
  return (
    <>
      <div className="devd-device-main">
        <span className={`transport-badge ${transportBadgeClass(defaultTransport)}`}>
          {channelBadgeLabel(defaultTransport)}
        </span>
        <div>
          <h3>{device.displayName}</h3>
          <p>{device.endpoint}</p>
        </div>
      </div>
      <dl className="devd-device-meta">
        <div>
          <dt>Connection</dt>
          <dd>{device.connectionLabel}</dd>
        </div>
        <div>
          <dt>Firmware</dt>
          <dd>{device.firmwareLabel}</dd>
        </div>
        <div>
          <dt>Logs</dt>
          <dd>{device.logLabel}</dd>
        </div>
      </dl>
    </>
  );
}

function DevdDeviceCardActions({
  device,
  model,
  actions,
  bindTargetOptions,
}: {
  device: DiscoveredLogicalDevice;
  model: DevdDeviceCardModel;
  actions: DevdDeviceActions;
  bindTargetOptions: BindTargetOption[];
}) {
  const {
    existingRecord,
    defaultTransport,
    primaryChannel,
    overrideChannel,
    isConnectingDevice,
    needsBindTargetSelection,
    selectedBindTargetId,
    alternateTransportOptions,
    openTransportOptions,
  } = model;
  return (
    <div className="devd-device-actions">
      {existingRecord && primaryChannel ? (
        <DeviceOpenAction
          navigateTo={() => navigate(deviceDefaultHref(existingRecord))}
          menuLabel={`Choose connection for ${device.displayName}`}
          options={openTransportOptions}
          onSelect={(transport) => {
            const channel = device.channels[transport];
            if (!channel) return;
            void actions.onDiscoveredDeviceAction(channel);
          }}
        />
      ) : primaryChannel ? (
        <>
          {needsBindTargetSelection ? (
            <BindTargetSelect
              device={device}
              selectedBindTargetId={selectedBindTargetId}
              bindTargetOptions={bindTargetOptions}
              onSelect={(value) =>
                actions.setDevdBindTargets((current) => ({
                  ...current,
                  [primaryChannel.id]: value,
                }))
              }
            />
          ) : null}
          <button
            className="secondary-button small"
            type="button"
            disabled={
              actions.devdBusy ||
              !isConnectableDevdDevice(primaryChannel) ||
              (needsBindTargetSelection && selectedBindTargetId === "")
            }
            onClick={() =>
              void actions.onDiscoveredDeviceAction(
                primaryChannel,
                undefined,
                selectedBindTargetId || undefined,
              )
            }
          >
            <ButtonLabel
              busy={isConnectingDevice}
              busyText={channelDiscoverBusyText(defaultTransport)}
              text={channelDiscoverActionText(defaultTransport)}
            />
          </button>
          {alternateTransportOptions.map((option) => {
            const channel = device.channels[option.value];
            if (!channel) return null;
            return (
              <button
                key={option.value}
                className="secondary-button small"
                type="button"
                disabled={option.disabled}
                onClick={() => void actions.onDiscoveredDeviceAction(channel)}
              >
                {option.label}
              </button>
            );
          })}
        </>
      ) : null}
      {overrideChannel ? (
        <button
          className="secondary-button danger-action"
          type="button"
          disabled={actions.devdBusy}
          onClick={() =>
            void actions.onDiscoveredDeviceAction(
              overrideChannel.channel,
              overrideChannel.consent,
              overrideChannel.bindLogicalDeviceId,
            )
          }
        >
          Ignore warning
        </button>
      ) : null}
    </div>
  );
}

function BindTargetSelect({
  device,
  selectedBindTargetId,
  bindTargetOptions,
  onSelect,
}: {
  device: DiscoveredLogicalDevice;
  selectedBindTargetId: string;
  bindTargetOptions: BindTargetOption[];
  onSelect: (value: string) => void;
}) {
  return (
    <div className="devd-bind-target-select">
      <span>Bind to</span>
      <Select value={selectedBindTargetId || undefined} onValueChange={onSelect}>
        <SelectTrigger aria-label={`Bind USB target for ${device.displayName}`}>
          <SelectValue placeholder="Choose saved device" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {bindTargetOptions.map((option) => (
              <SelectItem key={option.deviceId} value={option.deviceId}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}

function PendingCompanionCallout({
  channel,
  pendingCompanion,
  actions,
}: {
  channel: DevdDevice;
  pendingCompanion: DevdDevice["companion_lan_candidate"] | null;
  actions: DevdDeviceActions;
}) {
  return (
    <div className="inline-companion-callout">
      <div className="inline-companion-signal" aria-hidden="true">
        <Globe2 size={18} />
      </div>
      <div className="inline-companion-copy">
        <div className="inline-companion-row">
          <CompanionHelpBubble />
          <span className="inline-companion-target">
            <span className="inline-companion-target-label">devd</span>
            <code>{pendingCompanion?.mdns_host}</code>
          </span>
          <span className="inline-companion-target">
            <span className="inline-companion-target-label">Web</span>
            <code>
              http://{pendingCompanion?.ip}:{pendingCompanion?.port}
            </code>
          </span>
        </div>
      </div>
      <div className="inline-companion-actions">
        <button
          className="secondary-button small"
          type="button"
          disabled={
            actions.devdBusy ||
            actions.companionDismissingDeviceId === channel.id ||
            actions.companionConfirmingDeviceId === channel.id
          }
          onClick={() => void actions.onDismissCompanionLan(channel)}
        >
          <ButtonLabel
            busy={actions.companionDismissingDeviceId === channel.id}
            busyText="Ignoring"
            text="Not now"
          />
        </button>
        <button
          className="primary-button small"
          type="button"
          disabled={
            actions.devdBusy ||
            actions.companionConfirmingDeviceId === channel.id ||
            actions.companionDismissingDeviceId === channel.id
          }
          onClick={() => void actions.onConfirmCompanionLan(channel)}
        >
          <ButtonLabel
            busy={actions.companionConfirmingDeviceId === channel.id}
            busyText="Saving"
            text="Bind LAN now"
          />
        </button>
      </div>
    </div>
  );
}
