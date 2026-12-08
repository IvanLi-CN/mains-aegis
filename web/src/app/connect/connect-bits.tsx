import { ChevronDown } from "lucide-react";

import type { DeviceRecord } from "../../api/types";
import type { DeviceChannelTransport } from "../../device-registry/context";
import {
  activeRecordTransport,
  availableRecordChannels,
  channelBadgeLabel,
  transportBadgeClass,
} from "../shared/channels";

export function ConnectPageHeading({ description }: { description: string }) {
  return (
    <div className="section-heading">
      <h1>Add device</h1>
      <p>{description}</p>
    </div>
  );
}

export function ConnectionBadges({ record }: { record: DeviceRecord }) {
  const active = activeRecordTransport(record);
  const channels = availableRecordChannels(record);
  return (
    <span className="connection-badges">
      {channels.map((transport) => (
        <span className={`transport-badge ${transportBadgeClass(transport)}`} key={transport}>
          {transport === active ? channelBadgeLabel(transport) : channelBadgeLabel(transport)}
        </span>
      ))}
      {active === null ? <span className="transport-badge offline">Offline</span> : null}
    </span>
  );
}

export function DeviceOpenAction({
  navigateTo,
  menuLabel,
  options,
  onSelect,
}: {
  navigateTo: () => void;
  menuLabel: string;
  options: Array<{
    value: Extract<DeviceChannelTransport, "http" | "devd">;
    label: string;
    disabled: boolean;
  }>;
  onSelect: (transport: Extract<DeviceChannelTransport, "http" | "devd">) => void;
}) {
  const availableOptions = options.filter((option) => !option.disabled);
  return (
    <div className="split-action">
      <button className="primary-button small" type="button" onClick={navigateTo}>
        Open
      </button>
      {availableOptions.length > 0 ? (
        <details className="split-action-menu">
          <summary
            className="primary-button small split-action-trigger"
            aria-label={menuLabel}
            title={menuLabel}
          >
            <ChevronDown size={14} />
          </summary>
          <div className="split-action-popover" role="menu">
            {availableOptions.map((option) => (
              <button
                key={option.value}
                className="split-action-item"
                type="button"
                role="menuitem"
                onClick={() => onSelect(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

export function CompanionHelpBubble() {
  return (
    <span className="inline-companion-title-help">
      <button
        type="button"
        className="inline-companion-title-trigger"
        aria-label="Why is LAN binding suggested?"
      >
        Also bind LAN?
      </button>
      <span className="inline-companion-title-popover" aria-hidden="true">
        <strong>Why this is suggested</strong>
        <span>
          USB is already bound, and this device also answered on LAN with the same identity.
        </span>
        <span>You can add LAN now, or ignore this and keep using USB only.</span>
      </span>
    </span>
  );
}
