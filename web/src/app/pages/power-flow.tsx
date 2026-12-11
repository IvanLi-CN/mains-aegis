import { ChevronRight } from "lucide-react";
import { Fragment, type ReactNode, useId } from "react";
import { formatCurrent } from "../../utils/format";
import type { OverviewTone } from "../shared/types";

export type PowerFlowStage = {
  label: string;
  value: string;
  unit: string;
  sub?: string;
  state: string;
  tone: OverviewTone;
  meterPercent?: number;
  meterTone?: OverviewTone;
};

export function splitReading(formatted: string): { value: string; unit: string } {
  const match = formatted.match(/^(-?[\d.,]+)\s*(.*)$/);
  return match
    ? { value: match[1] ?? formatted, unit: match[2] ?? "" }
    : { value: formatted, unit: "" };
}

function PowerFlowCell({
  stage,
  className = "power-flow-stage",
}: {
  stage: PowerFlowStage;
  className?: string;
}) {
  return (
    <div className={`${className} tone-${stage.tone}`}>
      <span className="power-flow-label">{stage.label}</span>
      <span className="power-flow-reading">
        {stage.value}
        {stage.unit ? <small>{stage.unit}</small> : null}
      </span>
      {stage.sub ? <span className="power-flow-sub">{stage.sub}</span> : null}
      {typeof stage.meterPercent === "number" ? (
        <span
          className="power-pressure-bar"
          role="img"
          aria-label={`${stage.label} ${stage.meterPercent}%`}
        >
          <span
            className={`power-pressure-fill power-pressure-fill-${stage.meterTone ?? stage.tone}`}
            style={{ width: `${stage.meterPercent}%` }}
          />
        </span>
      ) : null}
      <span className="power-flow-state">{stage.state}</span>
    </div>
  );
}

export function PowerFlow({
  variant,
  stages,
  edges,
  branches,
  footer,
}: {
  variant: "serial" | "pair";
  stages: PowerFlowStage[];
  edges: { value: string; broken: boolean }[];
  branches?: PowerFlowStage[];
  footer?: ReactNode;
}) {
  return (
    <>
      <section className={`power-flow is-${variant}`} aria-label="Power path">
        {stages.map((stage, index) => (
          <Fragment key={stage.label}>
            {index > 0 ? (
              <div className={`power-flow-edge${edges[index - 1]?.broken ? " is-broken" : ""}`}>
                <div className="power-flow-edge-body">
                  <ChevronRight size={16} aria-hidden="true" />
                  <span className="power-flow-sub">{edges[index - 1]?.value}</span>
                </div>
              </div>
            ) : null}
            <PowerFlowCell stage={stage} />
          </Fragment>
        ))}
      </section>
      {branches?.length ? (
        <section className="power-flow-branches" aria-label="Output branches">
          {branches.map((branch) => (
            <PowerFlowCell key={branch.label} stage={branch} className="power-flow-branch" />
          ))}
          {footer}
        </section>
      ) : null}
    </>
  );
}

export function Meter({
  label,
  value,
  percent,
  tone,
  thresholdPercent,
  caption,
}: {
  label: string;
  value: string;
  percent: number;
  tone: OverviewTone;
  thresholdPercent?: number;
  caption?: string;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className="power-meter">
      <div className="power-meter-head">
        <span className="power-meter-label">{label}</span>
        <span className="power-meter-value">{value}</span>
      </div>
      <div className="power-meter-track">
        <span className={`power-meter-fill tone-${tone}`} style={{ width: `${clamped}%` }} />
        {typeof thresholdPercent === "number" ? (
          <span
            className="power-meter-tick"
            style={{ insetInlineStart: `${Math.max(0, Math.min(100, thresholdPercent))}%` }}
          />
        ) : null}
      </div>
      {caption ? <span className="power-meter-caption">{caption}</span> : null}
    </div>
  );
}

export function ChargeScale({
  policyMa,
  actualMa,
}: {
  policyMa: number | null | undefined;
  actualMa: number | null | undefined;
}) {
  const policy = policyMa ?? 0;
  const actual = actualMa ?? 0;
  const max = Math.max(policy, actual, 1) * 1.12;
  const pct = (value: number) => Math.max(0, Math.min(100, (value / max) * 100));
  return (
    <div className="power-scale">
      <div className="power-scale-track">
        <span className="power-scale-fill" style={{ width: `${pct(actual)}%` }} />
        <span className="power-scale-marker" style={{ insetInlineStart: `${pct(policy)}%` }} />
      </div>
      <div className="power-scale-legend">
        <span>
          policy <b>{formatCurrent(policyMa)}</b>
        </span>
        <span>
          actual <b>{formatCurrent(actualMa)}</b>
        </span>
      </div>
    </div>
  );
}

export function ReadinessState({
  stateWord,
  tone,
  actionWord,
  guardWord,
  remaining,
}: {
  stateWord: string;
  tone: OverviewTone;
  actionWord: string;
  guardWord: string;
  remaining: string | null;
}) {
  const tipId = useId();
  const transition =
    actionWord === "start"
      ? "start available"
      : actionWord === "stop"
        ? "stop available"
        : actionWord === "confirm loop"
          ? "confirm loop needed"
          : "no action";
  return (
    <button type="button" className="power-state" aria-describedby={tipId}>
      <span className={`severity-badge severity-${tone}`}>{stateWord}</span>
      <span className="power-state-transition">{transition}</span>
      <span className="power-state-tip" role="tooltip" id={tipId}>
        <span>
          <b>state</b>
          {stateWord}
        </span>
        <span>
          <b>next action</b>
          {actionWord}
        </span>
        <span>
          <b>loop guard</b>
          {guardWord}
        </span>
        {remaining ? (
          <span>
            <b>remaining</b>
            {remaining}
          </span>
        ) : null}
      </span>
    </button>
  );
}

export function HealthRow({
  items,
}: {
  items: { label: string; value: string; tone: OverviewTone }[];
}) {
  return (
    <section className="power-health" aria-label="Direct evidence">
      {items.map((item) => (
        <span className="power-health-item" key={item.label}>
          <span className={`power-health-dot tone-${item.tone}`} aria-hidden="true" />
          {item.label} <strong>{item.value}</strong>
        </span>
      ))}
    </section>
  );
}
