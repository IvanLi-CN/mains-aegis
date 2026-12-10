import { CircleHelp, Maximize2, Minimize2, Search, Terminal } from "lucide-react";
import {
  type RefObject,
  type UIEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { SerialLogEntry, SerialTraceEntry } from "../../api/types";
import { SegmentedControl } from "../../components/ui/segmented-control";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import {
  captureTraceScrollAnchor,
  resolveAnchoredTraceScrollTop,
  type TraceScrollAnchor,
} from "../traceScrollAnchor";
import { MetricLine } from "./info-panel";
import { asNullableNumber, powerEventSummary, powerThresholdSummary } from "./power-labels";

type TraceLevelFilter = "all" | "error" | "warn" | "info" | "debug" | "trace";
type TraceDirectionFilter = "all" | SerialTraceEntry["direction"];

const traceLevelRank: Record<Exclude<TraceLevelFilter, "all">, number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
  trace: 4,
};

function traceEntryLevel(entry: SerialTraceEntry): Exclude<TraceLevelFilter, "all"> {
  if (entry.frameType === "error") return "error";
  if (entry.kind === "ignored" && entry.frameType === "defmt") return "warn";
  if (entry.kind === "ignored") return "trace";
  const bracketLevel = entry.payload
    .match(/^\[(ERROR|WARN|INFO|DEBUG|TRACE)\s*\]/i)?.[1]
    ?.toLowerCase();
  if (bracketLevel && bracketLevel in traceLevelRank)
    return bracketLevel as Exclude<TraceLevelFilter, "all">;
  try {
    const parsed = JSON.parse(entry.payload) as { level?: unknown };
    if (typeof parsed.level === "string" && parsed.level in traceLevelRank)
      return parsed.level as Exclude<TraceLevelFilter, "all">;
  } catch {
    // Payloads can be plain boot logs or legacy console text.
  }
  if (entry.kind === "raw") return "debug";
  return "info";
}

function traceSearchText(entry: SerialTraceEntry, level: string) {
  return [
    entry.direction,
    level,
    entry.kind,
    entry.frameType,
    entry.requestId,
    entry.target,
    entry.summary,
    entry.payload,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

type DefmtDecodeStatus = {
  label: string;
  tone: "ok" | "warn" | "muted";
  detail: string;
};

function isDefmtAwaitingDecoder(entry: SerialTraceEntry): boolean {
  if (entry.frameType !== "defmt") return false;
  return `${entry.summary} ${entry.payload}`.toLowerCase().includes("awaiting decoder");
}

function defmtDecodeStatus(trace: SerialTraceEntry[]): DefmtDecodeStatus {
  const defmtEntries = trace.filter((entry) => entry.frameType === "defmt");
  const decoded = defmtEntries.filter(
    (entry) =>
      !isDefmtAwaitingDecoder(entry) && entry.kind !== "ignored" && entry.summary.trim().length > 0,
  );
  if (decoded.length > 0) {
    return {
      label: "defmt decoded",
      tone: "ok",
      detail: "defmt frames are being decoded with the current firmware metadata.",
    };
  }
  if (defmtEntries.length > 0) {
    return {
      label: "defmt awaiting decoder",
      tone: "warn",
      detail:
        "Binary defmt frames are present, but they could not be decoded. Check the matching firmware metadata.",
    };
  }
  return {
    label: "defmt idle",
    tone: "muted",
    detail: "No binary defmt frames are present in the current trace window.",
  };
}

function TraceHelpBubble({ status }: { status: DefmtDecodeStatus }) {
  return (
    <span className={`trace-help-bubble decode-${status.tone}`}>
      <button
        type="button"
        className="trace-help-trigger"
        aria-label={`USB console help: ${status.label}`}
      >
        <CircleHelp size={15} strokeWidth={1.9} />
      </button>
      <span className="trace-help-popover" aria-hidden="true">
        <strong>{status.label}</strong>
        <span>{status.detail}</span>
        <span>
          Raw shows decoded defmt text when possible. Parsed hides original payloads. Compare shows
          both.
        </span>
      </span>
    </span>
  );
}

type ParsedTraceMessage = {
  lead: string;
  fields: Array<{ key: string; value: string }>;
};

function parseTraceMessage(message: string): ParsedTraceMessage {
  const fields: Array<{ key: string; value: string }> = [];
  const fieldPattern = /(?:^|\s)([A-Za-z][A-Za-z0-9_./-]*)=("[^"]*"|\S+)/g;
  let leadEnd = message.length;
  for (let match = fieldPattern.exec(message); match !== null; match = fieldPattern.exec(message)) {
    if (fields.length === 0) leadEnd = match.index;
    fields.push({ key: match[1], value: match[2] });
  }
  const lead = message.slice(0, leadEnd).trim() || message.split(/\s+/).slice(0, 2).join(" ");
  return { lead, fields };
}

function traceSummaryLabel(entry: SerialTraceEntry): string {
  if (entry.kind === "event" && entry.target === "power") return "power event";
  if (entry.kind !== "frame" && entry.frameType === "defmt")
    return parseTraceMessage(entry.summary).lead;
  return entry.summary;
}

function TraceMessage({
  entry,
  query,
  mode,
}: {
  entry: SerialTraceEntry;
  query: string;
  mode: "summary" | "raw";
}) {
  if (mode !== "raw" && entry.kind === "event" && entry.target === "power") {
    const payload = safeParseTracePayload(entry.payload);
    const actualMa = asNullableNumber(payload?.tps_total_iout_ma);
    const thresholdMa = asNullableNumber(payload?.tps_limit_threshold_ma);
    return (
      <div className="trace-message-readable">
        <p className="trace-message-lead">
          <HighlightText value={powerEventSummary(payload)} query={query} />
        </p>
        <dl className="trace-field-list">
          <div className="trace-field">
            <dt>source</dt>
            <dd>{typeof payload?.input_source === "string" ? payload.input_source : "--"}</dd>
          </div>
          <div className="trace-field">
            <dt>score</dt>
            <dd>{asNullableNumber(payload?.pressure_score_pct) ?? "--"}</dd>
          </div>
          <div className="trace-field">
            <dt>target</dt>
            <dd>{asNullableNumber(payload?.policy_target_ichg_ma) ?? "--"}</dd>
          </div>
          <div className="trace-field">
            <dt>tps</dt>
            <dd>{powerThresholdSummary(actualMa, thresholdMa)}</dd>
          </div>
        </dl>
      </div>
    );
  }
  if (mode === "raw" || entry.kind === "frame" || entry.frameType !== "defmt") {
    return <HighlightText value={mode === "raw" ? entry.payload : entry.summary} query={query} />;
  }
  const parsed = parseTraceMessage(entry.summary);
  return (
    <div className="trace-message-readable">
      <p className="trace-message-lead">
        <HighlightText value={parsed.lead} query={query} />
      </p>
      {parsed.fields.length > 0 ? (
        <dl className="trace-field-list">
          {parsed.fields.map((field, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: repeated field keys need the position
            <div className="trace-field" key={`${entry.id}-${field.key}-${index}`}>
              <dt>
                <HighlightText value={field.key} query={query} />
              </dt>
              <dd>
                <HighlightText value={field.value} query={query} />
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </div>
  );
}

function safeParseTracePayload(payload: string): Record<string, unknown> | null {
  try {
    return JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function HighlightText({ value, query }: { value: string; query: string }) {
  const needle = query.trim();
  if (!needle) return <>{value}</>;
  const lowerValue = value.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let matchIndex = lowerValue.indexOf(lowerNeedle);
  while (matchIndex >= 0) {
    if (matchIndex > cursor) parts.push(value.slice(cursor, matchIndex));
    parts.push(
      <mark key={`${matchIndex}-${cursor}`}>
        {value.slice(matchIndex, matchIndex + needle.length)}
      </mark>,
    );
    cursor = matchIndex + needle.length;
    matchIndex = lowerValue.indexOf(lowerNeedle, cursor);
  }
  if (cursor < value.length) parts.push(value.slice(cursor));
  return <>{parts}</>;
}

function TraceFilterTabs<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  title?: string;
  value: T;
  options: Array<[T, string]>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="trace-filter-group">
      <span className="trace-filter-label">{label}</span>
      <SegmentedControl
        label={label}
        value={value}
        options={options}
        onChange={onChange}
        variant="quiet"
      />
      <TraceSelectControl label={label} value={value} options={options} onChange={onChange} />
    </div>
  );
}

function TraceSelectControl<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  title?: string;
  value: T;
  options: Array<[T, string]>;
  onChange: (value: T) => void;
  className?: string;
}) {
  const labelId = useId();
  return (
    <div className={`trace-select-control${className ? ` ${className}` : ""}`}>
      <span id={labelId}>{label}</span>
      <Select value={value} onValueChange={(nextValue) => onChange(nextValue as T)}>
        <SelectTrigger aria-labelledby={labelId}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map(([optionValue, optionLabel]) => (
              <SelectItem key={optionValue} value={optionValue}>
                {optionLabel}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}

type TraceMode = "raw" | "parsed" | "compare";

function traceEstimatedHeight(traceMode: TraceMode, wrapLines: boolean): number {
  return traceMode === "compare" ? (wrapLines ? 128 : 112) : wrapLines ? 72 : 64;
}

function traceHeightKey(traceMode: TraceMode, wrapLines: boolean, entry: SerialTraceEntry): string {
  return `${traceMode}:${wrapLines ? "wrap" : "nowrap"}:${entry.id}`;
}

function buildTraceLayout(
  filteredTrace: SerialTraceEntry[],
  traceMode: TraceMode,
  wrapLines: boolean,
  measuredTraceHeights: Record<string, number>,
): { offsets: number[]; totalHeight: number; estimatedHeight: number } {
  const estimatedHeight = traceEstimatedHeight(traceMode, wrapLines);
  const offsets: number[] = [];
  let totalHeight = 0;
  for (const entry of filteredTrace) {
    offsets.push(totalHeight);
    totalHeight +=
      measuredTraceHeights[traceHeightKey(traceMode, wrapLines, entry)] ?? estimatedHeight;
  }
  return { offsets, totalHeight, estimatedHeight };
}

function resolveVirtualRange(
  filteredTrace: SerialTraceEntry[],
  layout: { offsets: number[]; estimatedHeight: number },
  measuredTraceHeights: Record<string, number>,
  traceMode: TraceMode,
  wrapLines: boolean,
  scrollTop: number,
  viewportHeight: number,
): { start: number; end: number } {
  const overscanPx = layout.estimatedHeight * 8;
  const virtualTop = Math.max(0, scrollTop - overscanPx);
  const virtualBottom = scrollTop + viewportHeight + overscanPx;
  let start = 0;
  while (
    start < filteredTrace.length &&
    layout.offsets[start] +
      (measuredTraceHeights[traceHeightKey(traceMode, wrapLines, filteredTrace[start])] ??
        layout.estimatedHeight) <
      virtualTop
  ) {
    start += 1;
  }
  let end = start;
  while (end < filteredTrace.length && layout.offsets[end] < virtualBottom) {
    end += 1;
  }
  return { start, end };
}

type TraceVirtualizer = {
  traceMode: TraceMode;
  tracePanelRef: RefObject<HTMLDivElement | null>;
  traceLayout: { offsets: number[]; totalHeight: number };
  virtualTrace: SerialTraceEntry[];
  virtualStart: number;
  tracePinnedToBottom: boolean;
  scrollTraceToBottom: () => void;
  onScroll: (event: UIEvent<HTMLDivElement>) => void;
};

function useVirtualTrace({
  filteredTrace,
  traceMode,
  wrapLines,
  expanded,
  levelFilter,
  directionFilter,
  normalizedQuery,
}: {
  filteredTrace: SerialTraceEntry[];
  traceMode: TraceMode;
  wrapLines: boolean;
  expanded: boolean;
  levelFilter: TraceLevelFilter;
  directionFilter: TraceDirectionFilter;
  normalizedQuery: string;
}): TraceVirtualizer {
  const [traceScrollTop, setTraceScrollTop] = useState(0);
  const [viewport, setViewport] = useState({ width: 0, height: 720 });
  const traceViewportHeight = viewport.height;
  const measured = useTraceRowHeights(filteredTrace, traceMode, wrapLines, viewport.width);
  const measuredTraceHeights = measured.heights;
  const [tracePinnedToBottom, setTracePinnedToBottom] = useState(true);
  const tracePanelRef = useRef<HTMLDivElement | null>(null);
  const traceAnchorRef = useRef<TraceScrollAnchor | null>(null);
  const traceLayout = useMemo(
    () => buildTraceLayout(filteredTrace, traceMode, wrapLines, measuredTraceHeights),
    [filteredTrace, measuredTraceHeights, traceMode, wrapLines],
  );
  const range = resolveVirtualRange(
    filteredTrace,
    traceLayout,
    measuredTraceHeights,
    traceMode,
    wrapLines,
    traceScrollTop,
    traceViewportHeight,
  );
  const virtualTrace = filteredTrace.slice(range.start, range.end);

  function captureTraceAnchor(scrollTop: number) {
    traceAnchorRef.current = captureTraceScrollAnchor(
      filteredTrace,
      traceLayout.offsets,
      scrollTop,
    );
  }

  function scrollTraceToBottom() {
    const panel = tracePanelRef.current;
    const maxScrollTop = panel
      ? Math.max(0, panel.scrollHeight - panel.clientHeight)
      : Math.max(0, traceLayout.totalHeight - traceViewportHeight);
    traceAnchorRef.current = null;
    setTracePinnedToBottom(true);
    setTraceScrollTop(maxScrollTop);
    if (panel) panel.scrollTop = maxScrollTop;
  }

  useLayoutEffect(() => {
    setTracePinnedToBottom(true);
    traceAnchorRef.current = null;
  }, [directionFilter, levelFilter, normalizedQuery, traceMode, wrapLines]);

  useLayoutEffect(() => {
    const panel = tracePanelRef.current;
    if (!panel) return;
    const maxScrollTop = Math.max(0, traceLayout.totalHeight - traceViewportHeight);
    const nextScrollTop = resolveAnchoredTraceScrollTop({
      anchor: traceAnchorRef.current,
      entries: filteredTrace,
      offsets: traceLayout.offsets,
      currentScrollTop: panel.scrollTop,
      maxScrollTop,
      pinnedToBottom: tracePinnedToBottom,
    });
    if (panel.scrollTop !== nextScrollTop) panel.scrollTop = nextScrollTop;
    if (traceScrollTop !== nextScrollTop) setTraceScrollTop(nextScrollTop);
    if (tracePinnedToBottom) {
      traceAnchorRef.current = null;
    } else {
      captureTraceAnchor(nextScrollTop);
    }
  }, [filteredTrace, traceLayout, tracePinnedToBottom, traceScrollTop, traceViewportHeight]);

  useEffect(() => {
    const panel = tracePanelRef.current;
    if (!panel) return;
    const updateViewport = () => {
      const width = panel.clientWidth;
      const height = panel.clientHeight || 720;
      setViewport((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    };
    updateViewport();
    const observer = new ResizeObserver(updateViewport);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [expanded]);

  useLayoutEffect(() => {
    const panel = tracePanelRef.current;
    if (panel) measured.measure(panel, virtualTrace);
  });

  function onScroll(event: UIEvent<HTMLDivElement>) {
    const panel = event.currentTarget;
    const maxScrollTop = Math.max(0, panel.scrollHeight - panel.clientHeight);
    const pinned = maxScrollTop - panel.scrollTop < 24;
    setTracePinnedToBottom(pinned);
    setTraceScrollTop(panel.scrollTop);
    if (pinned) {
      traceAnchorRef.current = null;
    } else {
      captureTraceAnchor(panel.scrollTop);
    }
  }

  return {
    traceMode,
    tracePanelRef,
    traceLayout,
    virtualTrace,
    virtualStart: range.start,
    tracePinnedToBottom,
    scrollTraceToBottom,
    onScroll,
  };
}

const emptyTraceHeights: Record<string, number> = {};

function useTraceRowHeights(
  entries: SerialTraceEntry[],
  mode: TraceMode,
  wrapLines: boolean,
  width: number,
) {
  const [cache, setCache] = useState<{ width: number; heights: Record<string, number> }>({
    width,
    heights: emptyTraceHeights,
  });
  const heights = cache.width === width ? cache.heights : emptyTraceHeights;
  const retained = useMemo(
    () => new Set(entries.map((entry) => traceHeightKey(mode, wrapLines, entry))),
    [entries, mode, wrapLines],
  );

  function measure(panel: HTMLDivElement, visible: SerialTraceEntry[]) {
    const nodes = panel.querySelectorAll(".trace-virtual-item");
    let next = heights;
    for (const key of Object.keys(heights)) {
      if (retained.has(key)) continue;
      if (next === heights) next = { ...heights };
      delete next[key];
    }
    for (const [index, entry] of visible.entries()) {
      const height = Math.ceil(nodes[index].getBoundingClientRect().height);
      const key = traceHeightKey(mode, wrapLines, entry);
      if (!height || height === next[key]) continue;
      if (next === heights) next = { ...heights };
      next[key] = height;
    }
    if (next !== cache.heights || cache.width !== width) setCache({ width, heights: next });
  }

  return { heights, measure };
}

function TraceRawRow({
  entry,
  query,
  className,
}: {
  entry: SerialTraceEntry;
  query: string;
  className?: string;
}) {
  const hasDistinctPayload = entry.kind === "frame" || entry.payload !== entry.summary;
  return (
    <div className={className ?? `trace-row kind-${entry.kind}`}>
      <span>{new Date(entry.timestamp).toLocaleTimeString()}</span>
      <strong>{entry.direction}</strong>
      <code>raw</code>
      <em>{entry.requestId ?? entry.target ?? "--"}</em>
      <p className={hasDistinctPayload ? "" : "trace-message-inline"}>
        <HighlightText
          value={hasDistinctPayload && entry.kind === "frame" ? "raw JSONL frame" : entry.summary}
          query={query}
        />
      </p>
      {hasDistinctPayload ? (
        <pre>
          <TraceMessage entry={entry} query={query} mode="raw" />
        </pre>
      ) : null}
    </div>
  );
}

function TraceParsedRow({ entry, query }: { entry: SerialTraceEntry; query: string }) {
  return (
    <div className={`trace-row kind-${entry.kind}`}>
      <span>{new Date(entry.timestamp).toLocaleTimeString()}</span>
      <strong>{entry.direction}</strong>
      <code>{entry.frameType ?? entry.kind}</code>
      <em>{entry.requestId ?? entry.target ?? "--"}</em>
      <p>
        <HighlightText value={traceSummaryLabel(entry)} query={query} />
      </p>
      <div className="trace-row-body">
        {entry.kind === "frame" ? (
          <HighlightText
            value={`${entry.frameType ?? "frame"} ${entry.requestId ?? entry.target ?? ""}`.trim()}
            query={query}
          />
        ) : (
          <TraceMessage entry={entry} query={query} mode="summary" />
        )}
      </div>
    </div>
  );
}

function TraceEntryRow({
  entry,
  query,
  traceMode,
}: {
  entry: SerialTraceEntry;
  query: string;
  traceMode: TraceMode;
}) {
  if (traceMode === "raw") return <TraceRawRow entry={entry} query={query} />;
  if (traceMode === "parsed") return <TraceParsedRow entry={entry} query={query} />;
  return (
    <div className={`trace-compare-group kind-${entry.kind}`}>
      <TraceParsedRow entry={entry} query={query} />
      <TraceRawRow entry={entry} query={query} className="trace-row trace-row-original kind-raw" />
    </div>
  );
}

function UsbConsoleHeader({
  traceMode,
  setTraceMode,
  traceModeOptions,
  levelFilter,
  setLevelFilter,
  directionFilter,
  setDirectionFilter,
  searchQuery,
  setSearchQuery,
  filteredCount,
  tracePinnedToBottom,
  scrollTraceToBottom,
  wrapLines,
  setWrapLines,
  expanded,
  onToggleExpanded,
  decodeStatus,
}: {
  traceMode: TraceMode;
  setTraceMode: (mode: TraceMode) => void;
  traceModeOptions: Array<[TraceMode, string]>;
  levelFilter: TraceLevelFilter;
  setLevelFilter: (filter: TraceLevelFilter) => void;
  directionFilter: TraceDirectionFilter;
  setDirectionFilter: (filter: TraceDirectionFilter) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  filteredCount: number;
  tracePinnedToBottom: boolean;
  scrollTraceToBottom: () => void;
  wrapLines: boolean;
  setWrapLines: (value: boolean) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
  decodeStatus: DefmtDecodeStatus;
}) {
  return (
    <header className="developer-console-header">
      <div className="developer-console-title">
        <Terminal size={18} />
        <h2>USB Console</h2>
        <TraceHelpBubble status={decodeStatus} />
      </div>
      <div className="developer-console-actions">
        <TraceSelectControl
          label="View"
          value={traceMode}
          options={traceModeOptions}
          onChange={setTraceMode}
          className="trace-mode-select"
        />
        <SegmentedControl
          label="Trace view mode"
          value={traceMode}
          options={traceModeOptions}
          onChange={setTraceMode}
          variant="compact"
          className="trace-mode-tabs"
          getOptionTitle={(mode) =>
            ({
              raw: "Show the decoded defmt line when available, otherwise show the captured CDC payload.",
              parsed: "Show human-readable defmt fields and hide the original payload.",
              compare: "Show the parsed view together with the original payload for debugging.",
            })[mode]
          }
        />
        <TraceFilterTabs<TraceLevelFilter>
          label="Level"
          value={levelFilter}
          options={[
            ["all", "All"],
            ["error", "Error"],
            ["warn", "Warn+"],
            ["info", "Info+"],
            ["debug", "Debug+"],
            ["trace", "Trace+"],
          ]}
          onChange={setLevelFilter}
        />
        <TraceFilterTabs<TraceDirectionFilter>
          label="Direction"
          value={directionFilter}
          options={[
            ["all", "All"],
            ["rx", "RX"],
            ["tx", "TX"],
          ]}
          onChange={setDirectionFilter}
        />
        <label className="trace-search">
          <Search size={14} />
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search logs"
            aria-label="Search USB console logs"
          />
        </label>
        <span className="trace-filter-count">{filteredCount} shown</span>
        <div className="developer-console-ops">
          <button
            className={`trace-live-button ${tracePinnedToBottom ? "is-following" : ""}`}
            type="button"
            onClick={scrollTraceToBottom}
            aria-pressed={tracePinnedToBottom}
            title={
              tracePinnedToBottom
                ? "The console is following new records."
                : "Jump back to the newest record and follow live updates."
            }
          >
            {tracePinnedToBottom ? "Following latest" : "Resume live"}
          </button>
          <label className="switch-control">
            <input
              type="checkbox"
              checked={wrapLines}
              onChange={(event) => setWrapLines(event.target.checked)}
            />
            <span>Wrap lines</span>
          </label>
          <button
            className="icon-button"
            type="button"
            onClick={onToggleExpanded}
            aria-label={expanded ? "Exit fullscreen console" : "Open fullscreen console"}
            title={expanded ? "Exit fullscreen" : "Fullscreen"}
          >
            {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
        </div>
      </div>
    </header>
  );
}

function UsbConsoleMetrics({
  traceCount,
  protocolFrames,
  logCount,
  rawLines,
}: {
  traceCount: number;
  protocolFrames: number;
  logCount: number;
  rawLines: number;
}) {
  return (
    <div className="developer-console-metrics">
      <MetricLine
        label="CDC records"
        value={String(traceCount)}
        title="All USB CDC records captured in the current in-memory trace window."
      />
      <MetricLine
        label="Protocol frames"
        value={String(protocolFrames)}
        title="Structured command or response frames recognized by the app protocol parser."
      />
      <MetricLine
        label="Structured logs"
        value={String(logCount)}
        title="Application log entries that were parsed into structured state."
      />
      <MetricLine
        label="Raw / ignored"
        value={String(rawLines)}
        title="Records that are not app protocol frames. This can include decoded defmt lines, plain text, or ignored binary payloads."
      />
    </div>
  );
}

function UsbConsoleTracePanel({
  virtualizer,
  filteredTrace,
  query,
}: {
  virtualizer: TraceVirtualizer;
  filteredTrace: SerialTraceEntry[];
  query: string;
}) {
  return (
    <div
      className="trace-panel is-virtualized"
      ref={virtualizer.tracePanelRef}
      role="log"
      aria-label="USB CDC trace records"
      aria-live="off"
      onScroll={virtualizer.onScroll}
    >
      {filteredTrace.length > 0 ? (
        <div
          className="trace-virtual-spacer"
          style={{ height: virtualizer.traceLayout.totalHeight }}
        >
          {virtualizer.virtualTrace.map((entry, index) => (
            <div
              className="trace-virtual-item"
              key={entry.id}
              style={{
                transform: `translateY(${virtualizer.traceLayout.offsets[virtualizer.virtualStart + index]}px)`,
              }}
            >
              <TraceEntryRow entry={entry} query={query} traceMode={virtualizer.traceMode} />
            </div>
          ))}
        </div>
      ) : (
        <p className="panel-note">No CDC records match the current filters.</p>
      )}
    </div>
  );
}

export function UsbDeveloperConsole({
  logs,
  trace,
}: {
  logs: SerialLogEntry[];
  trace: SerialTraceEntry[];
}) {
  const [expanded, setExpanded] = useState(false);
  const [wrapLines, setWrapLines] = useState(true);
  const [traceMode, setTraceMode] = useState<TraceMode>("compare");
  const [levelFilter, setLevelFilter] = useState<TraceLevelFilter>("all");
  const [directionFilter, setDirectionFilter] = useState<TraceDirectionFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const protocolFrames = trace.filter((entry) => entry.kind === "frame").length;
  const rawLines = trace.filter((entry) => entry.kind !== "frame").length;
  const decodeStatus = useMemo(() => defmtDecodeStatus(trace), [trace]);
  const traceModeOptions: Array<[TraceMode, string]> = [
    ["raw", "Raw"],
    ["parsed", "Parsed"],
    ["compare", "Compare"],
  ];
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredTrace = useMemo(
    () =>
      trace.filter((entry) => {
        const level = traceEntryLevel(entry);
        const matchesLevel =
          levelFilter === "all" || traceLevelRank[level] <= traceLevelRank[levelFilter];
        const matchesDirection = directionFilter === "all" || entry.direction === directionFilter;
        const matchesSearch =
          !normalizedQuery || traceSearchText(entry, level).includes(normalizedQuery);
        return matchesLevel && matchesDirection && matchesSearch;
      }),
    [directionFilter, levelFilter, normalizedQuery, trace],
  );
  const virtualizer = useVirtualTrace({
    filteredTrace,
    traceMode,
    wrapLines,
    expanded,
    levelFilter,
    directionFilter,
    normalizedQuery,
  });

  return (
    <section
      className={`info-panel developer-console ${expanded ? "is-expanded" : ""} ${wrapLines ? "wrap-lines" : "no-wrap-lines"}`}
      data-evidence-target="usb-developer-console"
    >
      <UsbConsoleHeader
        traceMode={traceMode}
        setTraceMode={setTraceMode}
        traceModeOptions={traceModeOptions}
        levelFilter={levelFilter}
        setLevelFilter={setLevelFilter}
        directionFilter={directionFilter}
        setDirectionFilter={setDirectionFilter}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        filteredCount={filteredTrace.length}
        tracePinnedToBottom={virtualizer.tracePinnedToBottom}
        scrollTraceToBottom={virtualizer.scrollTraceToBottom}
        wrapLines={wrapLines}
        setWrapLines={setWrapLines}
        expanded={expanded}
        onToggleExpanded={() => setExpanded((current) => !current)}
        decodeStatus={decodeStatus}
      />
      <UsbConsoleMetrics
        traceCount={trace.length}
        protocolFrames={protocolFrames}
        logCount={logs.length}
        rawLines={rawLines}
      />
      <UsbConsoleTracePanel
        virtualizer={virtualizer}
        filteredTrace={filteredTrace}
        query={searchQuery}
      />
    </section>
  );
}
