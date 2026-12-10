import { AlertTriangle, Loader2, Search, Server } from "lucide-react";
import { Fragment, useState } from "react";
import type { ActiveAlertsSnapshot } from "../../api/types";
import { SegmentedControl } from "../../components/ui/segmented-control";
import { formatPercent, timeAgo } from "../../utils/format";
import { deviceSeverity, modeLabel, type Severity, severityRank } from "../../utils/severity";
import { activeRecordTransport, channelBadgeLabel } from "../shared/channels";
import { PageLayout } from "../shared/page-layout";
import { deviceHref, navigate, navigateAnchor, navigationHref } from "../shared/route";
import { streamPresentation } from "../shared/stream";
import {
  attentionSummary,
  batterySummary,
  connectionSummary,
  loadSummary,
  powerSourceLabel,
} from "../shared/summary";
import type { FleetDeviceEntry, SharedDevdDiscovery } from "../shared/types";

export function FleetPage({
  entries,
  discovery,
  activeAlertsByDevice,
}: {
  entries: FleetDeviceEntry[];
  discovery: SharedDevdDiscovery;
  activeAlertsByDevice: Record<string, ActiveAlertsSnapshot>;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Severity | "all">("all");
  const initialLoading =
    discovery.status === "checking" && discovery.isRefreshing && entries.length === 0;
  const showRefreshingHint =
    discovery.isRefreshing && entries.length > 0 && discovery.devdTarget !== null;
  const devdUnavailable = discovery.status === "unavailable";
  const entrySeverity = (entry: FleetDeviceEntry) =>
    deviceSeverity(entry.record, activeAlertsByDevice[entry.record.target.deviceId]);
  const filtered = entries
    .filter((entry) => {
      const record = entry.record;
      const haystack =
        `${record.target.alias} ${record.target.location} ${record.identity?.hostname ?? record.target.deviceId}`.toLowerCase();
      const matchesQuery = haystack.includes(query.toLowerCase());
      const matchesFilter = filter === "all" || entrySeverity(entry) === filter;
      return matchesQuery && matchesFilter;
    })
    .sort(
      (left, right) =>
        severityRank(entrySeverity(left)) - severityRank(entrySeverity(right)) ||
        left.record.target.alias.localeCompare(right.record.target.alias),
    );

  return (
    <PageLayout>
      <div className="toolbar">
        <label className="search-box">
          <Search size={16} />
          <input
            name="fleet-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search device, hostname, location"
          />
        </label>
        <SegmentedControl
          label="Fleet filter"
          value={filter}
          options={[
            ["all", "all"],
            ["critical", "critical"],
            ["warning", "warning"],
            ["offline", "offline"],
          ]}
          onChange={setFilter}
        />
      </div>

      {showRefreshingHint ? (
        <div className="fleet-loading-hint" role="status" aria-live="polite">
          <Loader2 size={16} className="spin-icon" />
          <span>Refreshing device records from mains-aegis-devd</span>
        </div>
      ) : null}

      {devdUnavailable && !showRefreshingHint ? (
        <div className="fleet-loading-hint" role="status" aria-live="polite">
          <AlertTriangle size={16} />
          <span>mains-aegis-devd is unreachable — device records may be missing.</span>
          <button
            className="secondary-button small"
            type="button"
            onClick={() => void discovery.refresh()}
          >
            Retry
          </button>
        </div>
      ) : null}

      <div className="fleet-list" data-evidence-target="fleet-grid">
        {initialLoading ? (
          <FleetLoadingState />
        ) : filtered.length > 0 ? (
          <ul className="fleet-grid">
            {filtered.map((entry) => (
              <FleetCard
                key={entry.key}
                entry={entry}
                alerts={activeAlertsByDevice[entry.record.target.deviceId]}
              />
            ))}
          </ul>
        ) : (
          <FleetEmptyState
            hasDevices={entries.length > 0}
            devdUnavailable={devdUnavailable}
            onRetry={() => void discovery.refresh()}
          />
        )}
      </div>
    </PageLayout>
  );
}

export function FleetLoadingState() {
  return (
    <section className="empty-state fleet-empty fleet-loading-state">
      <Loader2 size={28} className="spin-icon" />
      <h2>Loading UPS fleet</h2>
      <p>
        Loading saved devices and current mains-aegis-devd device records before the fleet view
        renders.
      </p>
    </section>
  );
}

export function FleetEmptyState({
  hasDevices,
  devdUnavailable = false,
  onRetry,
}: {
  hasDevices: boolean;
  devdUnavailable?: boolean;
  onRetry?: () => void;
}) {
  if (!hasDevices && devdUnavailable) {
    return (
      <section className="empty-state fleet-empty">
        <Server size={28} />
        <h2>mains-aegis-devd unreachable</h2>
        <p>
          No device is saved in this browser, and the devd daemon cannot be reached, so live device
          records may be missing. Start mains-aegis-devd and retry, or add a device over the
          network.
        </p>
        {onRetry ? (
          <button className="secondary-button" type="button" onClick={onRetry}>
            Retry discovery
          </button>
        ) : null}
        <button className="primary-button" type="button" onClick={() => navigate("/connect")}>
          Add device
        </button>
      </section>
    );
  }
  return (
    <section className="empty-state fleet-empty">
      <Server size={28} />
      <h2>{hasDevices ? "No matching devices" : "No UPS devices available"}</h2>
      <p>
        {hasDevices
          ? "Adjust the search or status filter to bring devices back into view."
          : "No device is saved in this browser, and mains-aegis-devd is not reporting any current device records. Open the add-device page to review devd records or save a device."}
      </p>
      <button className="primary-button" type="button" onClick={() => navigate("/connect")}>
        Add device
      </button>
    </section>
  );
}

export function FleetCard({
  entry,
  alerts,
}: {
  entry: FleetDeviceEntry;
  alerts?: ActiveAlertsSnapshot;
}) {
  const { record, saved } = entry;
  const severity = deviceSeverity(record, alerts);
  const status = record.status;
  const stream = streamPresentation(record);
  const channel = activeRecordTransport(record);
  const href = deviceHref(record.target.deviceId, "overview");
  const offline = record.connectionState === "offline";
  const freshness = offline
    ? record.lastUpdated
      ? `last seen ${timeAgo(record.lastUpdated)}`
      : "stale"
    : stream.label === "Live"
      ? record.lastUpdated
        ? `updated ${timeAgo(record.lastUpdated)}`
        : "freshness unknown"
      : stream.label;

  return (
    <li className={`fleet-card severity-${severity}`}>
      <article className="fleet-card-body">
        <header className="fleet-card-head">
          <span className={`status-dot ${record.connectionState}`} aria-hidden="true" />
          <div className="fleet-card-identity">
            <h2 className="fleet-card-alias">
              <a href={navigationHref(href)} onClick={(event) => navigateAnchor(event, href)}>
                {record.target.alias}
              </a>
            </h2>
            <p className="fleet-card-where">
              {[record.target.location, record.identity?.hostname ?? record.target.deviceId]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
        </header>

        <div className="fleet-card-state">
          <span
            className={`mode-pill ${offline ? "mode-offline" : `mode-${status?.mode ?? "unknown"}`}`}
          >
            {offline ? "OFFLINE" : modeLabel(status?.mode)}
          </span>
          <span className={`severity-badge severity-${severity}`}>{severity}</span>
          {saved ? null : <span className="transport-badge devd">devd record</span>}
        </div>

        <dl className="fleet-card-summary">
          {(
            [
              ["SOC", formatPercent(status?.battery.soc_pct)],
              ["Source", powerSourceLabel(record)],
              ["Load", loadSummary(record)],
              ["Battery", batterySummary(record)],
              ["Attention", attentionSummary(record, alerts)],
              ["Connection", connectionSummary(record)],
            ] as const
          ).map(([label, value]) => (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </Fragment>
          ))}
        </dl>

        <footer className="fleet-card-foot">
          <span>
            {channel ? `${channelBadgeLabel(channel)} · ` : ""}
            {freshness}
          </span>
          <button
            className="secondary-button small"
            type="button"
            onClick={() => navigate(href)}
            aria-label={`Details for ${record.target.alias}`}
          >
            Details
          </button>
        </footer>
      </article>
    </li>
  );
}
