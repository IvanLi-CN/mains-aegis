import { GripHorizontal, Loader2, Server, X } from "lucide-react";
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { isHostedHttpServiceApp } from "../api/client";
import type { ActiveAlertsSnapshot, DeviceRecord } from "../api/types";
import { Button } from "../components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { isDemoQueryEnabled } from "../demo/query";
import { useDeviceRegistry } from "../device-registry/context";
import { type DemoSeed, demoSeedIds } from "../fixtures/mockDevices";
import { PwaInstallPrompt, usePwaInstallRecommendation } from "../pwa/PwaInstallPrompt";
import { usePwaInstall } from "../pwa/PwaInstallRuntime";
import { usePwaUpdatePromptVisible } from "../pwa/PwaUpdateRuntime";
import { deviceSeverity, type Severity } from "../utils/severity";
import { ConnectPage } from "./connect/connect-page";
import { resolveStartupDevdTarget } from "./connect/connect-runtime";
import { FirmwarePage as FirmwarePageView } from "./firmware-page";
import { useFleetDevdDiscovery } from "./fleet/devd-discovery";
import { buildFleetEntries, resolveSelectedRecord } from "./fleet/discovery";
import { FleetPage } from "./fleet/fleet-page";
import {
  ACTIVE_ALERT_REFRESH_MS,
  alertControlTargets,
  alertErrorClearsSnapshot,
  alertErrorMessage,
  alertHttpTargetStillCurrent,
  alertTargetStillCurrent,
  readAlertsFromTargets,
  useActiveAlertsSnapshot,
} from "./pages/alerts-page";
import { ApiDebugPage } from "./pages/api-debug-page";
import { BatteryPage } from "./pages/battery-page";
import { DeviceInfoPage } from "./pages/device-info-page";
import { DeviceOverviewPage } from "./pages/overview-page";
import { PowerPage } from "./pages/power-page";
import { SafetyPage } from "./pages/safety-page";
import { SettingsPage } from "./pages/settings-page";
import { DeviceVerdictLine } from "./shared/overview";
import {
  appBasePath,
  deviceHref,
  deviceSections,
  docsHref,
  navigate,
  navigateAnchor,
  navigationHref,
  type PagePresentation,
  parseRoute,
  type Route,
  resolveMobileNavContext,
  resolvePagePresentation,
  shouldShowDeviceDataContext,
  stripBasePath,
} from "./shared/route";
import { resolveBrandLogoAsset, resolveDemoTheme, resolveDevdTarget } from "./shared/runtime";
import { streamPresentation } from "./shared/stream";
import type { ActiveAlertsViewState, FleetDeviceEntry, SharedDevdDiscovery } from "./shared/types";

type AppProps = {
  initialPath?: string;
  initialDevdTarget?: string;
  forceHostedHttpServiceApp?: boolean;
};

const demoSeedLabels: Record<DemoSeed, string> = {
  default: "Default fleet",
  dual: "Dual transport",
  empty: "Empty fleet",
  offline: "Offline device",
  large: "Large fleet",
  usb: "USB session",
  "power-headroom": "Power headroom",
  "power-watch": "Power watch",
  "power-limited": "Power limited",
  "power-cooldown": "Power cooldown",
  "balance-idle": "Balance idle",
};

export function App({ initialPath, initialDevdTarget, forceHostedHttpServiceApp }: AppProps = {}) {
  const registry = useDeviceRegistry();
  const route = useRoute(initialPath);
  const searchParams = new URLSearchParams(window.location.search);
  const demoMode = registry.demoSeed !== null || isDemoQueryEnabled();
  const pwaInstall = usePwaInstall();
  const updatePromptVisible = usePwaUpdatePromptVisible();
  const automaticInstallVisible = usePwaInstallRecommendation({
    routeSection: route.section,
    demoMode,
    updatePromptVisible,
    availability: pwaInstall.availability,
    isInstalled: pwaInstall.isInstalled,
    automaticSnoozed: pwaInstall.automaticSnoozed,
    sessionHidden: pwaInstall.sessionHidden,
  });
  const demoTheme = resolveDemoTheme(searchParams, demoMode);
  useEffect(() => {
    if (!demoTheme) return;
    const root = document.documentElement;
    const previousTheme = root.getAttribute("data-theme");
    root.setAttribute("data-theme", demoTheme);
    return () => {
      if (previousTheme === null) root.removeAttribute("data-theme");
      else root.setAttribute("data-theme", previousTheme);
    };
  }, [demoTheme]);
  const queryDevdTarget = resolveStartupDevdTarget(searchParams, demoMode);
  const queryHostedHttpServiceApp = demoMode && searchParams.get("mock_hosted") === "1";
  const brandLogoSrc = `${appBasePath}brand/mains-aegis/${resolveBrandLogoAsset(
    searchParams,
    demoMode,
    demoTheme,
  )}`;
  const resolvedInitialDevdTarget = initialDevdTarget ?? queryDevdTarget;
  const hostedHttpServiceApp =
    forceHostedHttpServiceApp ?? (queryHostedHttpServiceApp || isHostedHttpServiceApp());
  const devdTarget = resolveDevdTarget(resolvedInitialDevdTarget, hostedHttpServiceApp, demoMode);
  const devdDiscovery = useFleetDevdDiscovery(devdTarget, registry.rememberDiscoveredChannels);
  const fleetEntries = useMemo(
    () => buildFleetEntries(registry.records, devdDiscovery.devdDevices, devdDiscovery.devdTarget),
    [registry.records, devdDiscovery.devdDevices, devdDiscovery.devdTarget],
  );
  const fleetRecords = useMemo(() => fleetEntries.map((entry) => entry.record), [fleetEntries]);
  const fleetAlerts = useFleetActiveAlerts(fleetRecords);
  const registrySelected = route.deviceId
    ? (registry.records.find((record) => record.target.deviceId === route.deviceId) ?? null)
    : null;
  const selected = resolveSelectedRecord(
    route.deviceId,
    registry.records,
    fleetEntries,
    devdDiscovery.devdTarget === null,
  );
  const activeAlerts = useActiveAlertsSnapshot(selected);
  const hydratedTemporaryDeviceIds = useRef(new Set<string>());

  useEffect(() => {
    if (!route.deviceId || registrySelected) return;
    const fleetRecord =
      fleetEntries.find((entry) => entry.record.target.deviceId === route.deviceId)?.record ?? null;
    if (!fleetRecord) return;
    registry.stageDeviceRecord({
      ...fleetRecord,
      target: {
        ...fleetRecord.target,
        temporary: true,
      },
    });
  }, [fleetEntries, registry, registrySelected, route.deviceId]);

  useEffect(() => {
    if (!route.deviceId || !registrySelected?.target.temporary) return;
    if (hydratedTemporaryDeviceIds.current.has(route.deviceId)) return;
    hydratedTemporaryDeviceIds.current.add(route.deviceId);
    void registry.refreshDevice(route.deviceId);
  }, [registry, registrySelected, route.deviceId]);

  useEffect(() => {
    if (!route.deviceId || !selected) return;
    if (selected.status && selected.connectionState !== "connecting") return;
    if (hydratedTemporaryDeviceIds.current.has(`prime:${route.deviceId}`)) return;
    hydratedTemporaryDeviceIds.current.add(`prime:${route.deviceId}`);
    void registry.refreshDevice(route.deviceId);
  }, [registry, route.deviceId, selected]);

  const pagePresentation = resolvePagePresentation(route.section);
  const installAvailable =
    !demoMode && !pwaInstall.isInstalled && pwaInstall.availability !== "unavailable";
  const onInstallFromNavigation = () => {
    void pwaInstall.requestInstall();
  };

  return (
    <div className="app-shell">
      <header className="app-bar" data-evidence-target="app-bar">
        <div className={`app-brand${demoMode ? " is-demo" : ""}`}>
          {demoMode ? (
            <DemoControlPanel
              seed={registry.demoSeed ?? "default"}
              brandLogoSrc={brandLogoSrc}
              onSeedChange={registry.setDemoSeed}
              onReset={registry.resetDemo}
            />
          ) : (
            <span className="brand-mark" aria-hidden="true">
              <img src={brandLogoSrc} alt="" />
            </span>
          )}
          <span className="app-brand-name">Mains Aegis</span>
        </div>
        <nav className="app-nav" aria-label="Primary navigation">
          <AppNavLink href="/" active={route.section === "fleet"} label="Fleet" />
          <AppNavLink href="/connect" active={route.section === "connect"} label="Add device" />
          <a className="app-nav-link" href={docsHref} target="_blank" rel="noreferrer">
            Docs
          </a>
          {installAvailable ? (
            <button
              className="app-nav-link app-nav-command"
              type="button"
              onClick={onInstallFromNavigation}
            >
              Install app
            </button>
          ) : null}
        </nav>
      </header>

      <main
        className={`main-surface ${route.section === "connect" ? "connect-adapt-command" : ""}`}
      >
        {pagePresentation.showFleetSummary ? (
          <FleetHeader records={fleetRecords} activeAlertsByDevice={fleetAlerts.snapshots} />
        ) : null}
        {renderRoute(
          route,
          fleetEntries,
          selected,
          resolvedInitialDevdTarget || undefined,
          hostedHttpServiceApp,
          devdDiscovery,
          activeAlerts,
          fleetAlerts.snapshots,
        )}
      </main>
      <PwaInstallPrompt
        availability={pwaInstall.availability}
        visible={automaticInstallVisible}
        onInstall={() => void pwaInstall.requestInstall()}
        onDismiss={pwaInstall.dismissAutomaticRecommendation}
        iosGuideOpen={pwaInstall.iosGuideOpen}
        onIosGuideOpenChange={(open) => {
          if (!open) pwaInstall.closeIosGuide();
        }}
      />
    </div>
  );
}

function renderRoute(
  route: Route,
  fleetEntries: FleetDeviceEntry[],
  selected: DeviceRecord | null,
  initialDevdTarget?: string,
  hostedHttpServiceApp?: boolean,
  devdDiscovery?: SharedDevdDiscovery,
  activeAlerts?: ActiveAlertsViewState,
  activeAlertsByDevice: Record<string, ActiveAlertsSnapshot> = {},
) {
  const pagePresentation = resolvePagePresentation(route.section);
  if (route.section === "connect") {
    return (
      <ConnectPage
        initialDevdTarget={initialDevdTarget}
        hostedHttpServiceApp={hostedHttpServiceApp}
        sharedDevdDiscovery={devdDiscovery}
      />
    );
  }
  if (!route.deviceId && devdDiscovery) {
    return (
      <FleetPage
        entries={fleetEntries}
        discovery={devdDiscovery}
        activeAlertsByDevice={activeAlertsByDevice}
      />
    );
  }
  if (
    route.deviceId &&
    !selected &&
    devdDiscovery &&
    (devdDiscovery.status === "checking" || devdDiscovery.isRefreshing)
  ) {
    return <DeviceRoutePlaceholder title={pagePresentation.title} state="loading" />;
  }
  if (!selected) {
    return <DeviceRoutePlaceholder title={pagePresentation.title} state="missing" />;
  }

  let content: ReactNode;
  switch (route.section) {
    case "safety":
      content = <SafetyPage record={selected} alerts={activeAlerts} />;
      break;
    case "power":
      content = <PowerPage record={selected} />;
      break;
    case "battery":
      content = <BatteryPage record={selected} />;
      break;
    case "device":
      content = <DeviceInfoPage record={selected} />;
      break;
    case "firmware":
      content = <FirmwarePageView key={selected.target.deviceId} record={selected} />;
      break;
    case "settings":
      content = <SettingsPage key={selected.target.deviceId} record={selected} />;
      break;
    case "api":
      content = <ApiDebugPage record={selected} />;
      break;
    default:
      content = <DeviceOverviewPage record={selected} alerts={activeAlerts} />;
  }

  return (
    <DevicePageFrame
      presentation={pagePresentation}
      record={selected}
      section={route.section}
      alerts={activeAlerts}
      width={route.section === "settings" ? "form" : "wide"}
    >
      {content}
    </DevicePageFrame>
  );
}

export function DevicePageFrame({
  presentation,
  record,
  section,
  alerts,
  width = "wide",
  children,
}: {
  presentation: PagePresentation;
  record: DeviceRecord;
  section?: Route["section"];
  alerts?: ActiveAlertsViewState;
  width?: "wide" | "form";
  children: ReactNode;
}) {
  const resolvedSection =
    section ?? deviceSections.find((item) => item.label === presentation.title)?.id ?? "overview";
  return (
    <div
      className={`device-page-frame${width === "form" ? " page-frame-form" : ""}`}
      data-evidence-target="device-page"
    >
      <header className="page-header" data-evidence-target="device-page-header">
        <div className="device-heading">
          <DeviceBreadcrumb record={record} section={resolvedSection} />
          <h1>{presentation.title}</h1>
        </div>
      </header>
      {presentation.showDeviceOverview ? (
        <DeviceVerdictLine record={record} alerts={alerts} />
      ) : shouldShowDeviceDataContext(record) ? (
        <DeviceDataContext record={record} />
      ) : null}
      {children}
    </div>
  );
}

export function DeviceDataContext({ record }: { record: DeviceRecord }) {
  const stream = streamPresentation(record);
  return (
    <div className={`device-data-context tone-${stream.tone}`} role="status">
      <span className="eyebrow">Data state</span>
      <strong>{stream.label}</strong>
      <span>{stream.detail}</span>
    </div>
  );
}

function useRoute(initialPath?: string): Route {
  const readPath = () => stripBasePath(initialPath ?? window.location.pathname);
  const [path, setPath] = useState(readPath);

  useEffect(() => {
    if (initialPath) setPath(stripBasePath(initialPath));
  }, [initialPath]);

  useEffect(() => {
    const listener = () => setPath(stripBasePath(window.location.pathname));
    window.addEventListener("popstate", listener);
    return () => window.removeEventListener("popstate", listener);
  }, []);

  return parseRoute(path);
}

function DemoControlPanel({
  seed,
  brandLogoSrc,
  onSeedChange,
  onReset,
}: {
  seed: DemoSeed;
  brandLogoSrc: string;
  onSeedChange: (seed: DemoSeed) => void;
  onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ x: 276, y: 76 });
  const dragOffset = useRef<{ x: number; y: number } | null>(null);
  const scenarioId = useId();
  const panelStyle: CSSProperties = {
    left: position.x,
    top: position.y,
  };

  const startDrag = (event: PointerEvent<HTMLElement>) => {
    dragOffset.current = {
      x: event.clientX - position.x,
      y: event.clientY - position.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const drag = (event: PointerEvent<HTMLElement>) => {
    const offset = dragOffset.current;
    if (!offset) return;
    const maxX = Math.max(16, window.innerWidth - 336);
    const maxY = Math.max(16, window.innerHeight - 260);
    setPosition({
      x: Math.min(Math.max(16, event.clientX - offset.x), maxX),
      y: Math.min(Math.max(16, event.clientY - offset.y), maxY),
    });
  };

  const stopDrag = (event: PointerEvent<HTMLElement>) => {
    dragOffset.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return (
    <div className="demo-brand-control">
      <button
        className="brand-mark demo-logo"
        type="button"
        aria-expanded={open}
        aria-label="Open demo control panel"
        onClick={() => setOpen((current) => !current)}
      >
        <img src={brandLogoSrc} alt="" aria-hidden="true" />
      </button>
      {open ? (
        <section className="demo-control-panel" style={panelStyle} aria-label="Demo control panel">
          <header className="demo-control-header">
            <button
              className="demo-control-drag-handle"
              type="button"
              aria-label="Move demo control panel"
              onPointerDown={startDrag}
              onPointerMove={drag}
              onPointerUp={stopDrag}
              onPointerCancel={stopDrag}
            >
              <GripHorizontal size={16} aria-hidden="true" />
            </button>
            <div>
              <strong>Demo Control</strong>
              <span>{demoSeedLabels[seed]}</span>
            </div>
            <Button
              className="demo-control-close"
              variant="ghost"
              size="icon"
              type="button"
              aria-label="Close demo control panel"
              onClick={() => setOpen(false)}
            >
              <X size={15} />
            </Button>
          </header>
          <div className="demo-control-field">
            <span id={scenarioId}>Scenario</span>
            <Select value={seed} onValueChange={(value) => onSeedChange(value as DemoSeed)}>
              <SelectTrigger aria-labelledby={scenarioId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {demoSeedIds.map((value) => (
                    <SelectItem key={value} value={value}>
                      {demoSeedLabels[value]}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          <div className="demo-control-actions">
            <Button variant="secondary" size="sm" type="button" onClick={onReset}>
              Reset default
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function AppNavLink({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <a
      className={`app-nav-link${active ? " is-active" : ""}`}
      href={navigationHref(href)}
      aria-current={active ? "page" : undefined}
      onClick={(event) => navigateAnchor(event, href)}
    >
      {label}
    </a>
  );
}

function DeviceBreadcrumb({
  record,
  section,
}: {
  record: DeviceRecord;
  section: Route["section"];
}) {
  const context = resolveMobileNavContext(section, record);
  const overviewHref = deviceHref(record.target.deviceId, "overview");
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <a
        className="crumb-link"
        href={navigationHref("/")}
        onClick={(event) => navigateAnchor(event, "/")}
      >
        Fleet
      </a>
      <span className="crumb-separator" aria-hidden="true">
        /
      </span>
      {section === "overview" ? (
        <span className="crumb-current">{record.target.alias}</span>
      ) : (
        <a
          className="crumb-link crumb-current"
          href={navigationHref(overviewHref)}
          onClick={(event) => navigateAnchor(event, overviewHref)}
        >
          {record.target.alias}
        </a>
      )}
      <span className="crumb-context" title={context}>
        {context}
      </span>
    </nav>
  );
}

function DeviceRoutePlaceholder({ title, state }: { title: string; state: "loading" | "missing" }) {
  const loading = state === "loading";
  return (
    <section className="device-route-placeholder">
      <header className="page-header">
        <div>
          <div className="eyebrow">Device</div>
          <h1>{title}</h1>
        </div>
      </header>
      <div className="device-data-context tone-warning" role="status">
        <span className="eyebrow">Device state</span>
        <strong>{loading ? "Connecting" : "Offline"}</strong>
        <span>
          {loading
            ? "Waiting for the device connection to resolve."
            : "The device is not currently available to this page."}
        </span>
      </div>
      <div className="empty-state">
        {loading ? <Loader2 size={28} className="spin-icon" /> : <Server size={28} />}
        <h2>{loading ? "Loading device" : "Device not found"}</h2>
        <p>
          {loading
            ? "Loading the selected device before this page renders."
            : "The selected device is no longer available in the fleet or local registry."}
        </p>
        {!loading ? (
          <button type="button" className="primary-button" onClick={() => navigate("/")}>
            Back to fleet
          </button>
        ) : null}
      </div>
    </section>
  );
}

type FleetActiveAlertEntry = {
  record: DeviceRecord;
  snapshot: ActiveAlertsSnapshot;
  lastUpdated: string | null;
  refreshError: string | null;
};

type FleetActiveAlertsState = {
  snapshots: Record<string, ActiveAlertsSnapshot>;
  active: FleetActiveAlertEntry[];
};

export function useFleetActiveAlerts(records: DeviceRecord[]): FleetActiveAlertsState {
  const { getSerialAlerts } = useDeviceRegistry();
  const recordsRef = useRef(records);
  recordsRef.current = records;
  const [snapshots, setSnapshots] = useState<Record<string, ActiveAlertsSnapshot>>({});
  const [lastUpdated, setLastUpdated] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const refreshGeneration = useRef(0);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const recordKey = records
    .map((record) =>
      [
        record.target.deviceId,
        record.connectionState,
        record.target.transport,
        record.target.baseUrl,
        record.target.rememberedChannels?.devd?.baseUrl ?? "",
        record.target.rememberedChannels?.http?.baseUrl ?? "",
        record.target.rememberedChannels?.http?.fallbackBaseUrl ?? "",
        record.serial?.source ?? "",
        record.serial?.leaseId ?? "",
        record.runtimeId ?? "",
      ].join(":"),
    )
    .sort()
    .join("|");

  const refresh = useCallback(() => {
    if (refreshInFlight.current) return refreshInFlight.current;
    const request = (async () => {
      const generation = ++refreshGeneration.current;
      const currentRecords = recordsRef.current;
      const results = await Promise.all(
        currentRecords.map(async (record) => {
          const targets = alertControlTargets(record);
          if (record.connectionState === "offline" || targets.length === 0)
            return { record, snapshot: null, error: null };
          try {
            const snapshot = await readAlertsFromTargets(targets, getSerialAlerts, record, {
              beforeHttpOperation: (baseUrl) => {
                const current = recordsRef.current.find(
                  (candidate) => candidate.target.deviceId === record.target.deviceId,
                );
                return Boolean(current && alertHttpTargetStillCurrent(current, baseUrl));
              },
              beforeTargetOperation: (target) => {
                const current = recordsRef.current.find(
                  (candidate) => candidate.target.deviceId === record.target.deviceId,
                );
                return Boolean(current && alertTargetStillCurrent(current, target));
              },
            });
            return { record, snapshot, error: null };
          } catch (cause) {
            return {
              record,
              snapshot: null,
              error: alertErrorMessage(cause),
              clearSnapshot: alertErrorClearsSnapshot(cause),
            };
          }
        }),
      );
      if (generation !== refreshGeneration.current) return;
      const liveIds = new Set(currentRecords.map((record) => record.target.deviceId));
      setSnapshots((current) => {
        const next = Object.fromEntries(
          Object.entries(current).filter(([deviceId]) => liveIds.has(deviceId)),
        );
        for (const result of results) {
          const deviceId = result.record.target.deviceId;
          if (result.snapshot) next[deviceId] = result.snapshot;
          else if (!result.error || result.clearSnapshot) delete next[deviceId];
        }
        return next;
      });
      setLastUpdated((current) => {
        const next = { ...current };
        const now = new Date().toISOString();
        for (const result of results) {
          const deviceId = result.record.target.deviceId;
          if (result.snapshot) next[deviceId] = now;
          if (!liveIds.has(deviceId)) delete next[deviceId];
        }
        return next;
      });
      setErrors((current) => {
        const next = { ...current };
        for (const result of results) {
          const deviceId = result.record.target.deviceId;
          if (result.error) next[deviceId] = result.error;
          else delete next[deviceId];
        }
        for (const deviceId of Object.keys(next)) {
          if (!liveIds.has(deviceId)) delete next[deviceId];
        }
        return next;
      });
    })();
    const trackedRequest = request.finally(() => {
      if (refreshInFlight.current === trackedRequest) refreshInFlight.current = null;
    });
    refreshInFlight.current = trackedRequest;
    return trackedRequest;
  }, [getSerialAlerts]);

  useEffect(() => {
    refreshGeneration.current += 1;
    refreshInFlight.current = null;
    void refresh();
    return () => {
      // Drop results from the previous fleet/transport set before it can repopulate stale badges.
      refreshGeneration.current += 1;
      refreshInFlight.current = null;
    };
  }, [recordKey, refresh]);

  useEffect(() => {
    const interval = window.setInterval(() => void refresh(), ACTIVE_ALERT_REFRESH_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh]);

  const active = records.flatMap((record) => {
    const snapshot = snapshots[record.target.deviceId];
    if (!snapshot || snapshot.alerts.length === 0) return [];
    return [
      {
        record,
        snapshot,
        lastUpdated: lastUpdated[record.target.deviceId] ?? null,
        refreshError: errors[record.target.deviceId] ?? null,
      },
    ];
  });
  return { snapshots, active };
}

export function FleetHeader({
  records,
  activeAlertsByDevice,
}: {
  records: DeviceRecord[];
  activeAlertsByDevice: Record<string, ActiveAlertsSnapshot>;
}) {
  const counts = useMemo(() => {
    const severities = records.map((record) =>
      deviceSeverity(record, activeAlertsByDevice[record.target.deviceId]),
    );
    return {
      total: records.length,
      online: records.filter((record) => record.connectionState === "online").length,
      critical: severities.filter((severity) => severity === "critical").length,
      warning: severities.filter((severity) => severity === "warning").length,
      offline: severities.filter((severity) => severity === "offline").length,
    };
  }, [activeAlertsByDevice, records]);

  const alertTargetDeviceId = (severity: "critical" | "warning") =>
    records.find(
      (record) => deviceSeverity(record, activeAlertsByDevice[record.target.deviceId]) === severity,
    )?.target.deviceId ?? null;
  const criticalTarget = alertTargetDeviceId("critical");
  const warningTarget = alertTargetDeviceId("warning");

  const worst: Severity = counts.critical
    ? "critical"
    : counts.warning
      ? "warning"
      : counts.offline
        ? "offline"
        : "ok";
  const attention = counts.critical + counts.warning + counts.offline;
  const fleetWord =
    counts.total === 0
      ? "No devices yet"
      : counts.offline === counts.total
        ? "Every device offline"
        : attention === counts.total
          ? "Every device needs attention"
          : attention > 0
            ? `${attention} of ${counts.total} devices need attention`
            : "Fleet clear";

  return (
    <header className="topbar fleet-header" data-evidence-target="fleet-summary">
      <div>
        <div className="eyebrow">Fleet</div>
        <h1>UPS Fleet</h1>
      </div>
      <div className={`fleet-verdict severity-${worst}`}>
        <strong className="fleet-verdict-word">{fleetWord}</strong>
        {counts.total > 0 ? (
          <span className={`severity-chip severity-${worst}`}>{worst}</span>
        ) : null}
        <span className="fleet-verdict-facts">
          {counts.critical > 0 && criticalTarget ? (
            <button
              type="button"
              className="fleet-count tone-critical"
              onClick={() => navigate(deviceHref(criticalTarget, "safety"))}
            >
              {counts.critical} critical
            </button>
          ) : null}
          {counts.warning > 0 && warningTarget ? (
            <button
              type="button"
              className="fleet-count tone-warning"
              onClick={() => navigate(deviceHref(warningTarget, "safety"))}
            >
              {counts.warning} warning
            </button>
          ) : null}
          <span>
            {counts.total} {counts.total === 1 ? "device" : "devices"} · {counts.online} online ·{" "}
            {counts.offline} offline
          </span>
        </span>
      </div>
    </header>
  );
}

export { activeAlertSeverity } from "../utils/severity";
export { ConnectPageHeading } from "./connect/connect-bits";
export {
  detectBrowserLanCapability,
  expandIpv4Cidr,
  isLanIdentityCandidate,
  resolveConnectRuntimeMode,
  resolveManualHttpRememberedChannel,
  resolveOwnerFacingDevdTarget,
  resolveStartupDevdTarget,
} from "./connect/connect-runtime";
export {
  buildDiscoveredLogicalDevices,
  buildFleetEntries,
  resolveSelectedRecord,
} from "./fleet/discovery";
export {
  ACTIVE_ALERT_REFRESH_MS,
  ACTIVE_ALERT_REQUEST_TIMEOUT_MS,
  audibleAlertCount,
} from "./pages/alerts-page";
export { deviceSettingsAvailable } from "./shared/channels";
export {
  ButtonLabel,
  ConnectionCallout,
  FeedbackMessage,
  ScanActionRow,
  WifiProvisioningCallout,
} from "./shared/feedback";
export { resolveUpsHardwareCapability } from "./shared/hardware";
export {
  normalizeBasePath,
  resolveDeviceRouteSection,
  resolveMobileNavContext,
  resolvePagePresentation,
  shouldShowDeviceDataContext,
} from "./shared/route";
export { resolveBrandLogoAsset, resolveDemoTheme, resolveDevdTarget } from "./shared/runtime";
export { connectionSummary } from "./shared/summary";
export type { UiFeedback } from "./shared/types";
