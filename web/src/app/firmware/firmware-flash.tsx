import { BadgeInfo, FileDown, Maximize2, Minimize2, WifiOff } from "lucide-react";
import type { CSSProperties, KeyboardEvent } from "react";
import type {
  DevdDevice,
  DeviceRecord,
  FirmwareArtifact,
  FirmwareArtifactFile,
  Identity,
} from "../../api/types";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Checkbox } from "../../components/ui/checkbox";
import { Label } from "../../components/ui/label";
import { Progress } from "../../components/ui/progress";
import { Separator } from "../../components/ui/separator";
import { firmwareArtifactImageFiles, type ResolvedFirmwareArtifact } from "../../firmware/catalog";
import { timeAgo } from "../../utils/format";
import { deviceSeverity } from "../../utils/severity";
import {
  formatSourceLabel,
  IdentityRow,
  MetricRow,
  SourceBadge,
  StatusTile,
} from "./firmware-atoms";
import { type FlashLogEntry, type FlashMethod, formatByteCount } from "./flash-model";
import type { FirmwareFlashController } from "./use-firmware-flash";
import type { FlashLogPanelController } from "./use-flash-log-panel";

type FirmwareImageFile = FirmwareArtifactFile & { kind: "image"; flash_address: number };

export function FirmwareFlash({
  record,
  identity,
  method,
  selectedArtifact,
  selectedEntry,
  currentArtifact,
  currentDevdDevice,
  devdMessage,
  flash,
  logPanel,
  onChooseBuild,
}: {
  record: DeviceRecord;
  identity: Identity | null;
  method: FlashMethod;
  selectedArtifact: FirmwareArtifact | null;
  selectedEntry: ResolvedFirmwareArtifact | null;
  currentArtifact: FirmwareArtifact | null;
  currentDevdDevice: DevdDevice | null;
  devdMessage: string | null;
  flash: FirmwareFlashController;
  logPanel: FlashLogPanelController;
  onChooseBuild: () => void;
}) {
  const selectedImages = selectedArtifact ? firmwareArtifactImageFiles(selectedArtifact) : [];

  function onSectionKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Enter" || !flash.canFlash) return;
    const target = event.target as HTMLElement | null;
    // Never start a flash from an interactive control (build picker, log
    // expand, checkbox, links) that happens to receive Enter.
    if (target?.closest("button, a, input, textarea, select, label")) return;
    event.preventDefault();
    void flash.onFlash();
  }

  return (
    <section
      className="firmware-flash"
      id="firmware-flash"
      aria-label="Flash firmware"
      onKeyDown={onSectionKeyDown}
    >
      <header className="firmware-flash-intro">
        <div>
          <h2>Flash firmware</h2>
          <p>
            {selectedArtifact
              ? `${selectedArtifact.version} · ${selectedArtifact.profile} · ${formatSourceLabel(selectedEntry?.source ?? "github_release")}`
              : "Choose a firmware version to flash."}
          </p>
          {flash.flashLocked ? (
            <p className="field-help">
              Flashing in progress — page navigation is locked until it finishes.
            </p>
          ) : null}
        </div>
        <Button variant="outline" onClick={onChooseBuild}>
          Choose build
        </Button>
      </header>
      {selectedArtifact ? (
        <div className="firmware-flash-body">
          <div className="firmware-flash-context">
            <Card className="firmware-detail-section firmware-flash-context-card">
              <CardContent className="firmware-section-content">
                <FirmwareInfoSection
                  selectedArtifact={selectedArtifact}
                  selectedEntry={selectedEntry}
                  currentArtifact={currentArtifact}
                  selectedImages={selectedImages}
                />
                <HardwareInfoSection
                  record={record}
                  identity={identity}
                  method={method}
                  currentDevdDevice={currentDevdDevice}
                  devdMessage={devdMessage}
                  selectedImages={selectedImages}
                  webSerialAvailable={flash.webSerialAvailable}
                  devdArtifactLocal={flash.devdArtifactLocal}
                />
              </CardContent>
            </Card>
          </div>
          <div className="firmware-flash-operation">
            <FlashInfoCard method={method} flash={flash} />
            <FlashLogPanel flashLog={flash.flashLog} {...logPanel} />
          </div>
        </div>
      ) : null}
    </section>
  );
}

function FlashInfoCard({ method, flash }: { method: FlashMethod; flash: FirmwareFlashController }) {
  return (
    <Card className="firmware-detail-section firmware-flash-section">
      <CardHeader className="firmware-flash-header">
        <CardTitle>Flash information</CardTitle>
        <Badge
          className={
            flash.flashState === "success"
              ? "ui-badge-ok"
              : flash.flashState === "error"
                ? "ui-badge-warning"
                : "ui-badge-muted"
          }
        >
          {flash.flashState}
        </Badge>
      </CardHeader>
      <CardContent className="firmware-section-content">
        <div className="firmware-flash-primary">
          <div className="firmware-flash-topline">
            <div>
              <strong>{Math.round(flash.progress.percent)}%</strong>
              <span>{flash.progress.message}</span>
            </div>
          </div>
          <Progress value={flash.progress.percent} />
          <div className="firmware-flash-metrics">
            <MetricRow label="Stage" value={flash.progress.stage} />
            <MetricRow label="Task" value={flash.flashState} />
            <MetricRow label="Written" value={formatByteCount(flash.progress.written)} />
            <MetricRow label="Total" value={formatByteCount(flash.progress.total)} />
            <MetricRow label="Path" value={method === "devd" ? "devd adapter" : "Web Serial"} />
            <MetricRow label="Outcome" value={flash.message ?? "No run"} />
          </div>
          <FlashActionPanel flash={flash} />
        </div>
      </CardContent>
    </Card>
  );
}

function FlashActionPanel({ flash }: { flash: FirmwareFlashController }) {
  return (
    <div className="firmware-flash-action-panel">
      <div className="firmware-flash-action-body">
        <Label htmlFor="firmware-confirm" className="firmware-confirm-row">
          <Checkbox
            id="firmware-confirm"
            checked={flash.confirmed}
            disabled={flash.flashLocked}
            onCheckedChange={(checked) => flash.setConfirmed(checked === true)}
          />
          <span>I have selected the intended ESP32-S3 device and firmware version.</span>
        </Label>
        <Button
          type="button"
          size="sm"
          disabled={!flash.canFlash || flash.flashLocked}
          onClick={() => void flash.onFlash()}
        >
          <FileDown size={15} />
          {flash.flashState === "running"
            ? "Flashing"
            : flash.flashState === "success"
              ? "Flash again"
              : "Start flash"}
        </Button>
      </div>
      {flash.disableReason ? (
        <p className="firmware-help">{flash.disableReason}</p>
      ) : (
        <p className="firmware-help">Press Enter to start, or use the button.</p>
      )}
    </div>
  );
}

function FlashLogPanel({
  flashLog,
  logExpanded,
  expandedLogMaxHeight,
  logPanelRef,
  toggleLogExpanded,
}: FlashLogPanelController & { flashLog: FlashLogEntry[] }) {
  return (
    <div
      ref={logPanelRef}
      className={`firmware-log-panel ${logExpanded ? "is-expanded" : ""}`}
      style={
        expandedLogMaxHeight
          ? ({
              "--firmware-log-expanded-max-height": `${expandedLogMaxHeight}px`,
            } as CSSProperties)
          : undefined
      }
    >
      <div className="firmware-log-header">
        <span className="eyebrow">Stage log</span>
        <div className="firmware-log-actions">
          <Badge className="ui-badge-muted">
            {flashLog.length} {flashLog.length === 1 ? "entry" : "entries"}
          </Badge>
          <Button type="button" variant="ghost" size="sm" onClick={toggleLogExpanded}>
            {logExpanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            {logExpanded ? "Collapse" : "Expand"}
          </Button>
        </div>
      </div>
      <div className="firmware-log-lines" role="log" aria-live="polite">
        {flashLog.map((entry) => (
          <div key={entry.id} className={`firmware-log-line is-${entry.level}`}>
            <span>{entry.level}</span>
            <p>{entry.message}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function FirmwareInfoSection({
  selectedArtifact,
  selectedEntry,
  currentArtifact,
  selectedImages,
}: {
  selectedArtifact: FirmwareArtifact;
  selectedEntry: ResolvedFirmwareArtifact | null;
  currentArtifact: FirmwareArtifact | null;
  selectedImages: FirmwareImageFile[];
}) {
  return (
    <section className="firmware-context-section" aria-labelledby="firmware-info-title">
      <header>
        <h3 id="firmware-info-title">Firmware information</h3>
        <p>Selected artifact and flashable image metadata.</p>
      </header>
      <div className="firmware-section-content">
        <div className="firmware-dashboard-head">
          <div>
            <span>Version</span>
            <strong>{selectedArtifact.version}</strong>
          </div>
          <div className="firmware-badge-row">
            <SourceBadge source={selectedEntry?.source ?? "github_release"} />
            {currentArtifact?.artifact_id === selectedArtifact.artifact_id ? (
              <Badge className="ui-badge-current">Current</Badge>
            ) : null}
            <Badge className={selectedImages.length > 0 ? "ui-badge-ok" : "ui-badge-muted"}>
              {selectedImages.length > 0 ? "Web Serial ready" : "Web Serial unavailable"}
            </Badge>
          </div>
        </div>
        <div className="firmware-stat-strip">
          <StatusTile label="Profile" value={selectedArtifact.profile} />
          <StatusTile label="Files" value={`${selectedArtifact.files.length}`} />
          <StatusTile label="Web images" value={`${selectedImages.length}`} />
        </div>
        <div className="firmware-identity-list">
          <IdentityRow label="Artifact" value={selectedArtifact.artifact_id} />
          <IdentityRow label="Build" value={selectedArtifact.build_id} />
        </div>
        {selectedImages.length > 0 ? (
          <>
            <Separator />
            <div className="firmware-image-list">
              {selectedImages.map((file) => (
                <div key={file.path} className="firmware-image-row">
                  <div>
                    <strong>{file.path}</strong>
                    <span>{formatByteCount(file.size)}</span>
                  </div>
                  <Badge className="ui-badge-muted">0x{file.flash_address.toString(16)}</Badge>
                </div>
              ))}
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}

function HardwareInfoSection({
  record,
  identity,
  method,
  currentDevdDevice,
  devdMessage,
  selectedImages,
  webSerialAvailable,
  devdArtifactLocal,
}: {
  record: DeviceRecord;
  identity: Identity | null;
  method: FlashMethod;
  currentDevdDevice: DevdDevice | null;
  devdMessage: string | null;
  selectedImages: FirmwareImageFile[];
  webSerialAvailable: boolean;
  devdArtifactLocal: boolean;
}) {
  return (
    <section className="firmware-context-section" aria-labelledby="hardware-info-title">
      <header>
        <h3 id="hardware-info-title">Hardware information</h3>
        <p>Current device context; the flash path is inherited from this connection.</p>
      </header>
      <div className="firmware-section-content">
        <div className="firmware-dashboard-head">
          <div>
            <span>Path</span>
            <strong>{method === "devd" ? "devd adapter" : "Web Serial"}</strong>
          </div>
          <HardwarePathBadge
            method={method}
            currentDevdDevice={currentDevdDevice}
            webSerialAvailable={webSerialAvailable}
          />
        </div>
        <div className="firmware-stat-strip">
          <StatusTile
            label="State"
            value={record.status ? `${record.status.mode} · ${deviceSeverity(record)}` : "--"}
          />
          <StatusTile label="Location" value={record.target.location} />
          <StatusTile label="Updated" value={timeAgo(record.lastUpdated)} />
          {method === "devd" ? (
            <DevdStatusTiles
              currentDevdDevice={currentDevdDevice}
              devdArtifactLocal={devdArtifactLocal}
            />
          ) : (
            <WebSerialStatusTiles
              selectedImages={selectedImages}
              webSerialAvailable={webSerialAvailable}
            />
          )}
        </div>
        <div className="firmware-identity-list">
          <IdentityRow label="Hostname" value={identity?.hostname ?? record.target.deviceId} />
          {method === "devd" ? (
            <IdentityRow label="Adapter" value={record.target.baseUrl || "same-origin"} />
          ) : null}
        </div>
        {devdMessage ? (
          <div className="firmware-empty-note">
            <BadgeInfo size={16} />
            <p>{devdMessage}</p>
          </div>
        ) : null}
        {method === "web_serial" && selectedImages.length === 0 ? (
          <div className="firmware-empty-note">
            <WifiOff size={16} />
            <p>Choose a Web-flash image artifact, or connect through devd to flash an ELF.</p>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function HardwarePathBadge({
  method,
  currentDevdDevice,
  webSerialAvailable,
}: {
  method: FlashMethod;
  currentDevdDevice: DevdDevice | null;
  webSerialAvailable: boolean;
}) {
  return (
    <Badge
      className={
        currentDevdDevice?.binding || method === "web_serial" ? "ui-badge-ok" : "ui-badge-muted"
      }
    >
      {method === "devd"
        ? currentDevdDevice?.binding
          ? "bound"
          : "not bound"
        : webSerialAvailable
          ? "browser ready"
          : "unsupported"}
    </Badge>
  );
}

function DevdStatusTiles({
  currentDevdDevice,
  devdArtifactLocal,
}: {
  currentDevdDevice: DevdDevice | null;
  devdArtifactLocal: boolean;
}) {
  return (
    <>
      <StatusTile
        label="Session"
        value={currentDevdDevice?.connection === "connected" ? "connected" : "not connected"}
      />
      <StatusTile label="Binding" value={currentDevdDevice?.binding ? "bound" : "resolved"} />
      <StatusTile label="Artifact files" value={devdArtifactLocal ? "local" : "release only"} />
    </>
  );
}

function WebSerialStatusTiles({
  selectedImages,
  webSerialAvailable,
}: {
  selectedImages: FirmwareImageFile[];
  webSerialAvailable: boolean;
}) {
  return (
    <>
      <StatusTile
        label="Browser support"
        value={webSerialAvailable ? "available" : "unsupported"}
      />
      <StatusTile
        label="Images"
        value={selectedImages.length > 0 ? `${selectedImages.length}` : "none"}
      />
    </>
  );
}
