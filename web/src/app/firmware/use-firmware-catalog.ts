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
    const controller = new AbortController();
    loadResolvedFirmwareCatalog(controller.signal)
      .then((resolution) => {
        if (controller.signal.aborted) return;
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
        if (controller.signal.aborted) return;
        setSourceStatus({ bundled: "error", github_release: "error" });
        setCatalogMessage(error instanceof Error ? error.message : "Firmware catalog unavailable");
      });
    return () => {
      controller.abort();
    };
  }, []);

  return { catalog, catalogMessage, sourceStatus };
}
