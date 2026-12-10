import type { DeviceRecord, FirmwareArtifact } from "../../api/types";
import {
  type FirmwareCatalogResolution,
  firmwareArtifactHasWebFlashImages,
  type ResolvedFirmwareArtifact,
} from "../../firmware/catalog";

export function FirmwareStatus({
  record,
  currentArtifact,
  catalog,
  catalogMessage,
  sourceStatus,
}: {
  record: DeviceRecord;
  currentArtifact: FirmwareArtifact | null;
  catalog: ResolvedFirmwareArtifact[];
  catalogMessage: string;
  sourceStatus: FirmwareCatalogResolution["source_status"] | null;
}) {
  const identity = record.identity;
  const webSerialReady = catalog.filter((entry) =>
    firmwareArtifactHasWebFlashImages(entry.artifact),
  ).length;
  const catalogSummary =
    catalog.length === 0
      ? catalogMessage
      : `${catalog.length} ${catalog.length === 1 ? "artifact" : "artifacts"} · ${webSerialReady} Web Serial ready`;
  const releaseUnavailable = sourceStatus?.github_release === "error";
  const catalogUnavailable = releaseUnavailable && sourceStatus?.bundled === "error";
  const catalogChecking =
    catalog.length === 0 &&
    sourceStatus === null &&
    catalogMessage.toLowerCase().startsWith("loading");
  return (
    <section className="firmware-status" aria-label="Running firmware">
      <div className="firmware-status-main">
        <span className="firmware-status-label">Running firmware</span>
        <div className="firmware-status-row">
          <b className="device-primary">{identity?.firmware.package_version ?? "--"}</b>
          <span className="battery-chip tone-neutral">
            {identity?.firmware.build_profile ?? "--"}
          </span>
          <span
            className={`severity-badge severity-${catalogChecking ? "info" : currentArtifact ? "ok" : "warning"}`}
          >
            {catalogChecking
              ? "Checking catalog"
              : catalogUnavailable
                ? "Catalog unavailable"
                : currentArtifact
                  ? "In catalog"
                  : "Not in catalog"}
          </span>
        </div>
        <p className="device-meta-line">
          build <b>{identity?.firmware.build_id ?? "--"}</b> · git{" "}
          <b>{identity?.firmware.git_sha ?? "--"}</b>
        </p>
      </div>
      <div className="firmware-status-catalog">
        <span className="firmware-status-label">Catalog</span>
        <p className="device-caption">{catalogSummary}</p>
        {releaseUnavailable && !catalogUnavailable ? (
          <p className="firmware-status-warning">
            GitHub release catalog unavailable; bundled artifacts only.
          </p>
        ) : null}
      </div>
    </section>
  );
}
