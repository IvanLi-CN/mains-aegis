import type { FirmwareArtifact } from "../../api/types";
import { Badge } from "../../components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import {
  firmwareArtifactHasWebFlashImages,
  type ResolvedFirmwareArtifact,
} from "../../firmware/catalog";
import { FirmwareVersionCard } from "./firmware-version-card";

export function FirmwareVersionList({
  catalog,
  currentArtifact,
  onOpen,
}: {
  catalog: ResolvedFirmwareArtifact[];
  currentArtifact: FirmwareArtifact | null;
  onOpen: (entry: ResolvedFirmwareArtifact) => void;
}) {
  return (
    <Card className="firmware-list-card">
      <CardHeader>
        <div className="firmware-list-header">
          <div>
            <CardTitle>Version list</CardTitle>
            <CardDescription>
              Each version can be opened in the drawer and flashed from there.
            </CardDescription>
          </div>
          <Badge className="ui-badge-muted">{catalog.length} versions</Badge>
        </div>
      </CardHeader>
      <CardContent className="firmware-version-list">
        {catalog.length > 0 ? (
          catalog.map((entry) => (
            <FirmwareVersionCard
              key={entry.artifact.artifact_id}
              entry={entry}
              currentEntry={currentArtifact?.artifact_id === entry.artifact.artifact_id}
              webSerialAvailable={firmwareArtifactHasWebFlashImages(entry.artifact)}
              onFlash={() => onOpen(entry)}
            />
          ))
        ) : (
          <div className="firmware-empty">
            <Badge className="ui-badge-muted">Empty</Badge>
            <p>No firmware artifacts available.</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
