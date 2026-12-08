import type { RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import type { FlashMethod } from "./flash-model";

export type FlashLogPanelController = {
  logExpanded: boolean;
  expandedLogMaxHeight: number | null;
  logPanelRef: RefObject<HTMLDivElement | null>;
  toggleLogExpanded: () => void;
};

export function useFlashLogPanel(
  selectedArtifactId: string,
  method: FlashMethod,
): FlashLogPanelController {
  const [logExpanded, setLogExpanded] = useState(false);
  const [expandedLogMaxHeight, setExpandedLogMaxHeight] = useState<number | null>(null);
  const logPanelRef = useRef<HTMLDivElement | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new selection collapses the log
  useEffect(() => {
    setLogExpanded(false);
  }, [selectedArtifactId, method]);

  useEffect(() => {
    if (!logExpanded) {
      setExpandedLogMaxHeight(null);
      return;
    }
    function updateExpandedLogHeight() {
      const panel = logPanelRef.current;
      if (!panel) return;
      const rect = panel.getBoundingClientRect();
      setExpandedLogMaxHeight(Math.max(180, window.innerHeight - rect.top - 28));
    }
    updateExpandedLogHeight();
    window.addEventListener("resize", updateExpandedLogHeight);
    return () => window.removeEventListener("resize", updateExpandedLogHeight);
  }, [logExpanded]);

  return {
    logExpanded,
    expandedLogMaxHeight,
    logPanelRef,
    toggleLogExpanded: () => setLogExpanded((expanded) => !expanded),
  };
}
