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

  const selectedEntry =
    input.catalog.find((entry) => entry.artifact.artifact_id === selectedArtifactId) ??
    input.catalog.at(0) ??
    null;
  const selectedArtifact = selectedEntry?.artifact ?? null;

  useEffect(() => {
    if (input.method !== "devd") return;
    void input.resolveCurrentDevdDevice().catch(() => undefined);
  }, [input.method, input.resolveCurrentDevdDevice, selectedArtifactId]);

  function select(artifactId: string) {
    setSelectedArtifactId(artifactId);
  }

  return {
    selectedArtifactId,
    selectedEntry,
    selectedArtifact,
    select,
  };
}
