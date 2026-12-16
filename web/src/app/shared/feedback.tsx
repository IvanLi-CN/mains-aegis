import { AlertTriangle, Loader2, type LucideIcon, Wifi, X } from "lucide-react";
import type { DeviceRecord } from "../../api/types";
import { Progress } from "../../components/ui/progress";
import type { WifiProvisioningProgress } from "../../device-registry/context";
import type { ScanProgress, UiFeedback } from "./types";

export function ConnectionCallout({
  id,
  message,
  onDismiss,
}: {
  id: string;
  message: string;
  onDismiss?: () => void;
}) {
  const [code, body] = splitErrorMessage(message);
  const title =
    code === "serial_port_unavailable"
      ? "USB port is in use"
      : code === "firmware_artifact_mismatch"
        ? "Firmware mismatch"
        : code === "devd_http_service_requires_devd_panel"
          ? "Use the devd panel"
          : code === "browser_lan_capability_required"
            ? "Use Chrome or local devd UI"
            : "Connection failed";
  const guidance =
    code === "serial_port_unavailable"
      ? "Disconnect the devd session or close the app using this CDC port, then retry."
      : code === "firmware_artifact_mismatch"
        ? "Select matching firmware, flash the current build, or explicitly ignore this warning to continue."
        : code === "devd_http_service_requires_devd_panel"
          ? "LAN status connects directly to hardware over the device HTTP API. Use the devd panel only for mains-aegis-devd HTTP service endpoints."
          : code === "browser_lan_capability_required"
            ? "GitHub Pages browser-direct LAN access is only supported on Chrome 142+ in a secure context. Otherwise use the hosted or local devd UI."
            : "Check the selected device and try again.";

  return (
    <aside
      id={id}
      className={`connection-callout${onDismiss ? " is-dismissible" : ""}`}
      role="alert"
      aria-live="assertive"
    >
      <span className="connection-callout-anchor" aria-hidden="true" />
      <AlertTriangle size={15} />
      <span>
        <strong>{title}</strong>
        <span>{body || guidance}</span>
        {body ? <em>{guidance}</em> : null}
        {code ? <code>{code}</code> : null}
      </span>
      {onDismiss ? (
        <button
          className="connection-callout-dismiss"
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss message"
          title="Dismiss message"
        >
          <X size={13} aria-hidden="true" />
        </button>
      ) : null}
    </aside>
  );
}

export function WifiProvisioningCallout({
  id,
  progress,
  feedback,
  outcome,
}: {
  id: string;
  progress?: WifiProvisioningProgress | null;
  feedback?: UiFeedback | null;
  outcome?: "connected" | "disabled" | "saved" | "accepted" | "cleared" | null;
}) {
  const isError = feedback?.tone === "error";
  const message = feedback?.message ?? progress?.message ?? "Waiting for hardware WiFi status";
  const [code, body] = isError ? splitErrorMessage(message) : ["", message];
  const title = wifiProvisioningTitle(isError, progress, outcome);

  return (
    <aside
      id={id}
      className={`wifi-progress-callout ${isError ? "is-error" : ""}`}
      role={isError ? "alert" : "status"}
      aria-live={isError ? "assertive" : "polite"}
    >
      <span className="connection-callout-anchor" aria-hidden="true" />
      {progress && !feedback ? (
        <Loader2 className="spin-icon" size={15} aria-hidden="true" />
      ) : isError ? (
        <AlertTriangle size={15} aria-hidden="true" />
      ) : (
        <Wifi size={15} aria-hidden="true" />
      )}
      <span>
        <strong>{title}</strong>
        <span>{body || message}</span>
        {progress?.network?.state ? (
          <em>
            Network state: {progress.network.state}
            {progress.network.ipv4 ? `, IP ${progress.network.ipv4}` : ""}
          </em>
        ) : null}
        {isError && code ? <code>{code}</code> : null}
      </span>
    </aside>
  );
}

function wifiProvisioningTitle(
  isError: boolean,
  progress: WifiProvisioningProgress | null | undefined,
  outcome: "connected" | "disabled" | "saved" | "accepted" | "cleared" | null | undefined,
): string {
  if (isError) return "WiFi failed";
  if (outcome === "saved") return "WiFi credentials saved";
  if (outcome === "accepted") return "WiFi configuration accepted";
  if (outcome === "cleared") return "WiFi clear acknowledged";
  if (outcome === "connected" || progress?.phase === "connected") return "WiFi connected";
  if (outcome === "disabled" || progress?.phase === "disabled") return "WiFi disabled";
  if (progress?.phase === "ip") return "Getting IP address";
  if (progress?.phase === "clearing") return "Clearing WiFi";
  return "Connecting WiFi";
}

export function FeedbackMessage({ feedback }: { feedback: UiFeedback }) {
  return (
    <p
      className={`form-message ${feedback.tone === "error" ? "is-error" : "is-success"}`}
      role={feedback.tone === "error" ? "alert" : "status"}
    >
      {feedback.message}
    </p>
  );
}

export function ScanActionRow({
  busy,
  disabled,
  buttonText,
  busyText,
  successFeedback,
  errorMessage,
  progress = null,
  onDismissError,
}: {
  busy: boolean;
  disabled: boolean;
  buttonText: string;
  busyText: string;
  successFeedback: UiFeedback | null;
  errorMessage: string | null;
  progress?: ScanProgress | null;
  onDismissError?: () => void;
}) {
  return (
    <div className="form-actions with-callout scan-inline-actions">
      <button className="primary-button" type="submit" disabled={disabled}>
        <ButtonLabel busy={busy} busyText={busyText} text={buttonText} />
      </button>
      <div
        className="scan-inline-status"
        data-slot="scan-inline-status"
        role="status"
        aria-live="polite"
      >
        {progress ? (
          <div className="scan-inline-progress">
            <span className="scan-inline-progress-text">
              {progress.completed} / {progress.total} hosts
              {progress.found > 0 ? ` · ${progress.found} found` : ""}
            </span>
            <Progress
              value={progress.total > 0 ? (progress.completed / progress.total) * 100 : 0}
            />
          </div>
        ) : (
          (successFeedback?.message ?? "")
        )}
      </div>
      {errorMessage ? (
        <ConnectionCallout
          id="scan-connect-message"
          message={errorMessage}
          onDismiss={onDismissError}
        />
      ) : null}
    </div>
  );
}

export function ButtonLabel({
  icon: Icon,
  busy,
  busyText,
  text,
}: {
  icon?: LucideIcon;
  busy: boolean;
  busyText: string;
  text: string;
}) {
  const LabelIcon = busy ? Loader2 : Icon;
  return (
    <>
      {LabelIcon ? (
        <LabelIcon className={busy ? "spin-icon" : undefined} size={16} aria-hidden="true" />
      ) : null}
      {busy ? busyText : text}
    </>
  );
}

export function successFeedback(message: string): UiFeedback {
  return { tone: "success", message };
}

export function errorFeedback(error: DeviceRecord["error"]): UiFeedback {
  return {
    tone: "error",
    message: `${error?.code ?? "error"}: ${error?.message ?? "Operation failed"}`,
  };
}

function splitErrorMessage(message: string): [string | null, string] {
  const separator = message.indexOf(":");
  if (separator === -1) return [null, message];
  return [message.slice(0, separator).trim(), message.slice(separator + 1).trim()];
}
