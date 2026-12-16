import { Terminal, Usb } from "lucide-react";
import { useState } from "react";

import { type FirmwareMismatchConsent, useDeviceRegistry } from "../../device-registry/context";
import { mismatchConsentFromError } from "../../device-registry/registry-probes";
import { isWebSerialSupported } from "../../serial/transport";
import {
  ButtonLabel,
  ConnectionCallout,
  errorFeedback,
  FeedbackMessage,
  successFeedback,
} from "../shared/feedback";
import { deviceHref, navigate } from "../shared/route";
import type { UiFeedback } from "../shared/types";

export function UsbConnectPanel({ demoMode }: { demoMode: boolean }) {
  const { connectUsbSerialDevice, attachMockUsbSerialDevice } = useDeviceRegistry();
  const serialSupported = isWebSerialSupported();
  const [usbAlias, setUsbAlias] = useState("");
  const [usbLocation, setUsbLocation] = useState("");
  const [usbMessage, setUsbMessage] = useState<UiFeedback | null>(null);
  const [usbBusy, setUsbBusy] = useState(false);
  const [usbFirmwareOverridePending, setUsbFirmwareOverridePending] =
    useState<FirmwareMismatchConsent>();

  async function onUsbConnect(ignoreFirmwareMismatch?: FirmwareMismatchConsent) {
    setUsbBusy(true);
    setUsbMessage(null);
    const result = await connectUsbSerialDevice({
      alias: usbAlias,
      location: usbLocation,
      ignoreFirmwareMismatch,
    });
    setUsbBusy(false);
    if (result.ok) {
      setUsbFirmwareOverridePending(undefined);
      setUsbAlias("");
      setUsbLocation("");
      setUsbMessage(successFeedback(`USB connected ${result.record.target.alias}`));
      navigate(deviceHref(result.record.target.deviceId, "settings"));
    } else {
      setUsbFirmwareOverridePending(mismatchConsentFromError(result.error ?? null));
      setUsbMessage(errorFeedback(result.error));
    }
  }

  function onMockUsbConnect() {
    const result = attachMockUsbSerialDevice();
    if (result.ok) {
      setUsbMessage(successFeedback(`USB demo attached ${result.record.target.alias}`));
      navigate(deviceHref(result.record.target.deviceId, "settings"));
    }
  }

  return (
    <section className="connect-panel usb-panel">
      <header className="connect-panel-header">
        <div>
          <h2>
            <Usb size={18} /> Web Serial
          </h2>
          <span className="connect-panel-facts">
            {serialSupported ? "USB CDC in this browser" : "not available in this browser"}
          </span>
        </div>
        <span className={`transport-badge ${serialSupported ? "serial" : "offline"}`}>
          {serialSupported ? "ready" : "unsupported"}
        </span>
      </header>
      <div className="connect-form compact">
        <label>
          Alias
          <input
            name="usb-alias"
            value={usbAlias}
            onChange={(event) => setUsbAlias(event.target.value)}
            placeholder="Lab bench USB"
          />
        </label>
        <label>
          Location
          <input
            name="usb-location"
            value={usbLocation}
            onChange={(event) => setUsbLocation(event.target.value)}
            placeholder="Bench 1"
          />
        </label>
        <div className="form-actions with-callout">
          <button
            className="primary-button"
            type="button"
            disabled={usbBusy || !serialSupported}
            onClick={() => void onUsbConnect()}
            aria-describedby={usbMessage?.tone === "error" ? "usb-connect-message" : undefined}
          >
            <ButtonLabel
              icon={Usb}
              busy={usbBusy}
              busyText="Connecting"
              text="Connect Web Serial"
            />
          </button>
          {usbMessage?.tone === "error" ? (
            <ConnectionCallout
              id="usb-connect-message"
              message={usbMessage.message}
              onDismiss={() => setUsbMessage(null)}
            />
          ) : null}
          {demoMode ? (
            <button className="secondary-button" type="button" onClick={onMockUsbConnect}>
              <Terminal size={16} /> Mock USB
            </button>
          ) : null}
          {usbFirmwareOverridePending ? (
            <button
              className="secondary-button danger-action"
              type="button"
              onClick={() => void onUsbConnect(usbFirmwareOverridePending)}
              disabled={usbBusy}
            >
              Ignore warning and connect
            </button>
          ) : null}
        </div>
        {usbMessage?.tone === "success" ? <FeedbackMessage feedback={usbMessage} /> : null}
      </div>
    </section>
  );
}
