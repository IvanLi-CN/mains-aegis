import { useMemo } from "react";
import type { DeviceRecord } from "../api/types";
import { useDeviceRegistry } from "../device-registry/context";
import {
  firmwareArtifactMatchesIdentity,
  type ResolvedFirmwareArtifact,
} from "../firmware/catalog";
import { FirmwareStatus } from "./firmware/firmware-status";
import { FirmwareVersionList } from "./firmware/firmware-version-list";
import { FlashDrawer } from "./firmware/flash-drawer";
import { resolveFlashMethod } from "./firmware/flash-model";
import { useDevdSession } from "./firmware/use-devd-session";
import { useFirmwareCatalog } from "./firmware/use-firmware-catalog";
import { useFirmwareFlash } from "./firmware/use-firmware-flash";
import { useFirmwareSelection } from "./firmware/use-firmware-selection";
import { useFlashLogPanel } from "./firmware/use-flash-log-panel";

export function FirmwarePage({ record }: { record: DeviceRecord }) {
  const registry = useDeviceRegistry();
  const { catalog, catalogMessage, sourceStatus } = useFirmwareCatalog();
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
    record,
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

  function openDrawer(entry: ResolvedFirmwareArtifact) {
    if (flash.flashLocked) return;
    selection.open(entry.artifact.artifact_id);
    flash.reset();
    if (method === "devd") {
      void resolveCurrentDevdDevice().catch(() => undefined);
    }
  }

  function onDrawerOpenChange(open: boolean) {
    if (flash.flashLocked && !open) return;
    selection.setDrawerOpen(open);
  }

  return (
    <section className="page-flow firmware-page" data-evidence-target="firmware-flash">
      <FirmwareStatus
        record={record}
        currentArtifact={currentArtifact}
        catalog={catalog}
        catalogMessage={catalogMessage}
        sourceStatus={sourceStatus}
      />
      <FirmwareVersionList
        catalog={catalog}
        currentArtifact={currentArtifact}
        onOpen={openDrawer}
      />
      <FlashDrawer
        open={selection.drawerOpen}
        onOpenChange={onDrawerOpenChange}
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
      />
    </section>
  );
}
