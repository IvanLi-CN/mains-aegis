import { useMemo } from "react";
import type { DeviceRecord, FirmwareArtifact } from "../../api/types";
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
import { MetricRow } from "./firmware-atoms";

export function FirmwareHero({
  record,
  currentArtifact,
  catalog,
  catalogMessage,
}: {
  record: DeviceRecord;
  currentArtifact: FirmwareArtifact | null;
  catalog: ResolvedFirmwareArtifact[];
  catalogMessage: string;
}) {
  const identity = record.identity;
  return (
    <div className="firmware-hero">
      <div className="firmware-hero-copy">
        <span className="eyebrow">Firmware</span>
        <h2>Version library and flash drawer</h2>
        <p>
          Current build, source-aware version list, and a drawer-based flash workflow that follows
          the active connection.
        </p>
      </div>

      <div className="firmware-hero-summary-grid">
        <Card className="firmware-summary-card">
          <CardHeader>
            <CardTitle>Current version</CardTitle>
            <CardDescription>{identity?.hostname ?? record.target.deviceId}</CardDescription>
          </CardHeader>
          <CardContent className="firmware-summary-body">
            <MetricRow label="Package" value={identity?.firmware.package_version ?? "--"} />
            <MetricRow label="Build" value={identity?.firmware.build_id ?? "--"} />
            <MetricRow label="Profile" value={identity?.firmware.build_profile ?? "--"} />
            <MetricRow label="Git" value={identity?.firmware.git_sha ?? "--"} />
            <MetricRow
              label="Matched artifact"
              value={currentArtifact?.artifact_id ?? "No catalog match"}
            />
          </CardContent>
        </Card>

        <CatalogHealthCard catalog={catalog} catalogMessage={catalogMessage} />
      </div>
    </div>
  );
}

function CatalogHealthCard({
  catalog,
  catalogMessage,
}: {
  catalog: ResolvedFirmwareArtifact[];
  catalogMessage: string;
}) {
  const catalogStats = useMemo(
    () => ({
      total: catalog.length,
      bundled: catalog.filter((entry) => entry.source !== "github_release").length,
      release: catalog.filter((entry) => entry.source === "github_release").length,
      readyForWebSerial: catalog.filter((entry) =>
        firmwareArtifactHasWebFlashImages(entry.artifact),
      ).length,
      overridden: catalog.filter((entry) => entry.source === "bundled_overrides_release").length,
    }),
    [catalog],
  );

  return (
    <Card className="firmware-summary-card">
      <CardHeader>
        <CardTitle>Catalog health</CardTitle>
        <CardDescription>{catalogMessage}</CardDescription>
      </CardHeader>
      <CardContent className="firmware-summary-body">
        <MetricRow label="Artifacts" value={String(catalogStats.total)} />
        <MetricRow label="Bundled" value={String(catalogStats.bundled)} />
        <MetricRow label="Releases" value={String(catalogStats.release)} />
        <MetricRow label="Web Serial ready" value={String(catalogStats.readyForWebSerial)} />
        <MetricRow label="Overridden" value={String(catalogStats.overridden)} />
      </CardContent>
    </Card>
  );
}
