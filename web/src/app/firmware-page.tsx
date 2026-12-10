import { useMemo, useRef, useState } from "react";
import type { DeviceRecord } from "../api/types";
import { useDeviceRegistry } from "../device-registry/context";
import {
  firmwareArtifactMatchesIdentity,
  type ResolvedFirmwareArtifact,
} from "../firmware/catalog";
import { FirmwareFlash } from "./firmware/firmware-flash";
import { FirmwareStatus } from "./firmware/firmware-status";
import { FirmwareVersionDrawer } from "./firmware/firmware-version-drawer";
import { resolveFlashMethod } from "./firmware/flash-model";
import { useDevdSession } from "./firmware/use-devd-session";
import { useFirmwareCatalog } from "./firmware/use-firmware-catalog";
import { useFirmwareFlash } from "./firmware/use-firmware-flash";
import { useFirmwareSelection } from "./firmware/use-firmware-selection";
import { useFlashLogPanel } from "./firmware/use-flash-log-panel";
import { PageLayout } from "./shared/page-layout";

export function FirmwarePage({ record }: { record: DeviceRecord }) {
  const registry = useDeviceRegistry();
  const { catalog, catalogMessage, sourceStatus } = useFirmwareCatalog();
  const [versionDrawerOpen, setVersionDrawerOpen] = useState(false);
  const buildTrigger = useRef<HTMLButtonElement>(null);
  const identity = record.identity;
  const method = resolveFlashMethod(record);
  const matchingArtifacts = useMemo(
    () =>
      identity
        ? catalog.filter((entry) => firmwareArtifactMatchesIdentity(entry.artifact, identity))
        : [],
    [catalog, identity],
  );
  const currentEntry = matchingArtifacts.at(0) ?? null;
  const currentArtifact = currentEntry?.artifact ?? null;
  const { currentDevdDevice, devdMessage, resolveCurrentDevdDevice } = useDevdSession(record);
  const selection = useFirmwareSelection({
    catalog,
    currentEntry,
    method,
    resolveCurrentDevdDevice,
  });
  const flash = useFirmwareFlash({
    record,
    registry,
    method,
    selectedArtifact: selection.selectedArtifact,
    selectedEntry: selection.selectedEntry,
    selectedArtifactId: selection.selectedArtifactId,
    currentDevdDevice,
    resolveCurrentDevdDevice,
  });
  const logPanel = useFlashLogPanel(selection.selectedArtifactId, method);

  function selectArtifact(entry: ResolvedFirmwareArtifact) {
    if (flash.flashLocked) return;
    selection.select(entry.artifact.artifact_id);
    flash.reset();
    setVersionDrawerOpen(false);
    document
      .getElementById("firmware-flash")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <PageLayout className="firmware-page" data-evidence-target="firmware-flash">
      <FirmwareStatus
        record={record}
        currentArtifact={currentArtifact}
        catalog={catalog}
        catalogMessage={catalogMessage}
        sourceStatus={sourceStatus}
      />
      <FirmwareFlash
        record={record}
        identity={identity}
        method={method}
        selectedArtifact={selection.selectedArtifact}
        selectedEntry={selection.selectedEntry}
        currentArtifact={currentArtifact}
        currentDevdDevice={currentDevdDevice}
        devdMessage={devdMessage}
        flash={flash}
        logPanel={logPanel}
        buildTrigger={buildTrigger}
        onChooseBuild={() => setVersionDrawerOpen(true)}
      />
      <FirmwareVersionDrawer
        open={versionDrawerOpen}
        onOpenChange={setVersionDrawerOpen}
        catalog={catalog}
        currentArtifact={currentArtifact}
        selectedArtifactId={selection.selectedArtifactId}
        buildTrigger={buildTrigger}
        onSelect={selectArtifact}
      />
    </PageLayout>
  );
}
