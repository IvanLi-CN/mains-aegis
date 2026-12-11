import { ChevronRight } from "lucide-react";

import type { OverviewTone } from "./types";

export function StateChip({ word, tone }: { word: string; tone: OverviewTone }) {
  return <span className={`severity-badge severity-${tone}`}>{word}</span>;
}

/* States that gate one another read as a chain. */
export function Chain({
  steps,
}: {
  steps: { label: string; value: string; tone: OverviewTone }[];
}) {
  return (
    <div className="power-chain">
      {steps.map((step, index) => (
        <span className="power-chain-step" key={step.label}>
          {index > 0 ? (
            <ChevronRight size={14} className="power-chain-arrow" aria-hidden="true" />
          ) : null}
          {step.label}
          <StateChip word={step.value} tone={step.tone} />
        </span>
      ))}
    </div>
  );
}
