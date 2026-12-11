import { ArrowRight } from "lucide-react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardContent } from "../../components/ui/card";
import { firmwareArtifactImageFiles, type ResolvedFirmwareArtifact } from "../../firmware/catalog";
import { SourceBadge } from "./firmware-atoms";

export function FirmwareVersionCard({
  entry,
  currentEntry,
  selected,
  webSerialAvailable,
  onSelect,
}: {
  entry: ResolvedFirmwareArtifact;
  currentEntry: boolean;
  selected: boolean;
  webSerialAvailable: boolean;
  onSelect: () => void;
}) {
  const images = firmwareArtifactImageFiles(entry.artifact);
  return (
    <Card
      className={`firmware-version-card ${currentEntry ? "is-current" : ""} ${selected ? "is-selected" : ""}`}
    >
      <CardContent className="firmware-version-card-content">
        <div className="firmware-version-title-row">
          <div className="firmware-version-heading">
            <b className="firmware-version-number">{entry.artifact.version}</b>
            <span className="battery-chip tone-neutral">{entry.artifact.profile}</span>
            <SourceBadge source={entry.source} />
            {currentEntry ? <Badge className="ui-badge-current">Current</Badge> : null}
          </div>
          <div className="firmware-version-actions">
            <Badge className={webSerialAvailable ? "ui-badge-ok" : "ui-badge-muted"}>
              {webSerialAvailable ? "Web Serial ready" : "Web Serial unavailable"}
            </Badge>
            <Button variant="outline" onClick={onSelect}>
              Select
              <ArrowRight size={15} />
            </Button>
          </div>
        </div>
        <p className="device-meta-line">
          build <b>{entry.artifact.build_id}</b>
        </p>
        <code className="firmware-artifact-id" title={entry.artifact.artifact_id}>
          {entry.artifact.artifact_id}
        </code>
        <p className="device-caption">
          {entry.artifact.files.length} files · {images.length} web image
          {images.length === 1 ? "" : "s"}
        </p>
      </CardContent>
    </Card>
  );
}
