import { useEffect, useState } from "react";
import type { DevdDevice, DeviceRecord } from "../../api/types";
import type { ResolvedFirmwareArtifact } from "../../firmware/catalog";
import type { FlashMethod } from "./flash-model";

export function useFirmwareSelection(input: {
  catalog: ResolvedFirmwareArtifact[];
  currentEntry: ResolvedFirmwareArtifact | null;
  method: FlashMethod;
  record: DeviceRecord;
  resolveCurrentDevdDevice: () => Promise<DevdDevice | null>;
}) {
  const [selectedArtifactId, setSelectedArtifactId] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    const next =
      input.currentEntry?.artifact.artifact_id ?? input.catalog.at(0)?.artifact.artifact_id ?? "";
    if (
      !selectedArtifactId ||
      !input.catalog.some((entry) => entry.artifact.artifact_id === selectedArtifactId)
    ) {
      setSelectedArtifactId(next);
    }
  }, [input.catalog, input.currentEntry, selectedArtifactId]);

  useEffect(() => {
    if (input.method !== "devd" || !drawerOpen) return;
    void input.resolveCurrentDevdDevice().catch(() => undefined);
  }, [drawerOpen, input.method, input.resolveCurrentDevdDevice]);

  const selectedEntry =
    input.catalog.find((entry) => entry.artifact.artifact_id === selectedArtifactId) ??
    input.catalog.at(0) ??
    null;
  const selectedArtifact = selectedEntry?.artifact ?? null;

  function open(artifactId: string) {
    setSelectedArtifactId(artifactId);
    setDrawerOpen(true);
  }

  return {
    selectedArtifactId,
    selectedEntry,
    selectedArtifact,
    drawerOpen,
    setDrawerOpen,
    open,
  };
}
