import { ArrowRight } from "lucide-react";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardDescription, CardTitle } from "../../components/ui/card";
import { Separator } from "../../components/ui/separator";
import { firmwareArtifactImageFiles, type ResolvedFirmwareArtifact } from "../../firmware/catalog";
import { MetricRow, SourceBadge } from "./firmware-atoms";

export function FirmwareVersionCard({
  entry,
  currentEntry,
  webSerialAvailable,
  onFlash,
}: {
  entry: ResolvedFirmwareArtifact;
  currentEntry: boolean;
  webSerialAvailable: boolean;
  onFlash: () => void;
}) {
  const images = firmwareArtifactImageFiles(entry.artifact);
  return (
    <Card className={`firmware-version-card ${currentEntry ? "is-current" : ""}`}>
      <CardContent className="firmware-version-card-content">
        <div className="firmware-version-main">
          <div className="firmware-version-title-row">
            <div>
              <CardTitle>{entry.artifact.version}</CardTitle>
              <CardDescription>{entry.artifact.profile}</CardDescription>
              <code className="firmware-artifact-id">{entry.artifact.artifact_id}</code>
            </div>
            <div className="firmware-badge-row">
              <SourceBadge source={entry.source} />
              {currentEntry ? <Badge className="ui-badge-current">Current</Badge> : null}
            </div>
          </div>

          <div className="firmware-version-meta">
            <MetricRow label="Profile" value={entry.artifact.profile} />
            <MetricRow label="Build" value={entry.artifact.build_id} />
            <MetricRow label="Files" value={`${entry.artifact.files.length}`} />
            <MetricRow label="Web images" value={`${images.length}`} />
          </div>

          <Separator />

          <div className="firmware-version-footer">
            <div className="firmware-badge-row">
              <Badge className={webSerialAvailable ? "ui-badge-ok" : "ui-badge-muted"}>
                {webSerialAvailable ? "Web Serial ready" : "Web Serial unavailable"}
              </Badge>
              <Badge className="ui-badge-muted">Current path decides flashing</Badge>
            </div>
            <div className="firmware-version-actions">
              <Button variant="outline" onClick={onFlash}>
                Flash
                <ArrowRight size={15} />
              </Button>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
