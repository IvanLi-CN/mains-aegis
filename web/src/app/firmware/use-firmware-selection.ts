import { useEffect, useState } from "react";
import type { DevdDevice } from "../../api/types";
import type { ResolvedFirmwareArtifact } from "../../firmware/catalog";
import type { FlashMethod } from "./flash-model";

export function useFirmwareSelection(input: {
  catalog: ResolvedFirmwareArtifact[];
  currentEntry: ResolvedFirmwareArtifact | null;
  method: FlashMethod;
  resolveCurrentDevdDevice: () => Promise<DevdDevice | null>;
}) {
  const [requestedId, setSelectedArtifactId] = useState("");

  const selectedEntry =
    input.catalog.find((entry) => entry.artifact.artifact_id === requestedId) ?? input.currentEntry;
  const selectedArtifact = selectedEntry?.artifact ?? null;
  const selectedArtifactId = selectedArtifact?.artifact_id ?? "";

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
