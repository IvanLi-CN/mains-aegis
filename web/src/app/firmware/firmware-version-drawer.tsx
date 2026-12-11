import type { RefObject } from "react";
import type { FirmwareArtifact } from "../../api/types";
import { Badge } from "../../components/ui/badge";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../../components/ui/sheet";
import {
  firmwareArtifactHasWebFlashImages,
  type ResolvedFirmwareArtifact,
} from "../../firmware/catalog";
import { FirmwareVersionCard } from "./firmware-version-card";

export function FirmwareVersionDrawer({
  open,
  onOpenChange,
  catalog,
  currentArtifact,
  selectedArtifactId,
  buildTrigger,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalog: ResolvedFirmwareArtifact[];
  currentArtifact: FirmwareArtifact | null;
  selectedArtifactId: string;
  buildTrigger: RefObject<HTMLButtonElement | null>;
  onSelect: (entry: ResolvedFirmwareArtifact) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="firmware-version-drawer"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          buildTrigger.current?.focus({ preventScroll: true });
        }}
      >
        <SheetHeader>
          <SheetTitle>Available builds</SheetTitle>
          <SheetDescription>
            {catalog.length} {catalog.length === 1 ? "version" : "versions"} · select a build to
            flash.
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="firmware-version-drawer-body">
          {catalog.length > 0 ? (
            catalog.map((entry) => (
              <FirmwareVersionCard
                key={entry.artifact.artifact_id}
                entry={entry}
                currentEntry={currentArtifact?.artifact_id === entry.artifact.artifact_id}
                selected={selectedArtifactId === entry.artifact.artifact_id}
                webSerialAvailable={firmwareArtifactHasWebFlashImages(entry.artifact)}
                onSelect={() => onSelect(entry)}
              />
            ))
          ) : (
            <div className="firmware-empty">
              <Badge className="ui-badge-muted">Empty</Badge>
              <p>No firmware artifacts available.</p>
            </div>
          )}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
