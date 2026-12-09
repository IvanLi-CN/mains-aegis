import { useEffect, useState } from "react";
import {
  type FirmwareCatalogResolution,
  loadResolvedFirmwareCatalog,
  type ResolvedFirmwareArtifact,
} from "../../firmware/catalog";

export function useFirmwareCatalog() {
  const [catalog, setCatalog] = useState<ResolvedFirmwareArtifact[]>([]);
  const [catalogMessage, setCatalogMessage] = useState("Loading firmware catalog");
  const [sourceStatus, setSourceStatus] = useState<
    FirmwareCatalogResolution["source_status"] | null
  >(null);

  useEffect(() => {
    let cancelled = false;
    loadResolvedFirmwareCatalog()
      .then((resolution) => {
        if (cancelled) return;
        setCatalog(resolution.artifacts);
        setSourceStatus(resolution.source_status);
        const sourceParts = [
          `bundled ${resolution.source_status.bundled}`,
          `release ${resolution.source_status.github_release}`,
          `${resolution.overridden_release_count} release duplicate${resolution.overridden_release_count === 1 ? "" : "s"} overridden`,
        ];
        setCatalogMessage(sourceParts.join(", "));
      })
      .catch((error) => {
        if (!cancelled)
          setCatalogMessage(
            error instanceof Error ? error.message : "Firmware catalog unavailable",
          );
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { catalog, catalogMessage, sourceStatus };
}
