import {
  BatteryCharging,
  Cable,
  Cpu,
  FileDown,
  Gauge,
  PlugZap,
  Settings,
  ShieldCheck,
} from "lucide-react";
import type { MouseEvent } from "react";

import type { DeviceRecord } from "../../api/types";
import { applyDemoShareStateToSearchParams, DEMO_SCENES, getDemoScene } from "../../demo/registry";
import { demoShareState, isDemoSurface } from "../../demo/runtime";
import { activeRecordTransport, preferredRecordTransport } from "./channels";
import { connectionSummary } from "./summary";

export type Route = {
  path: string;
  deviceId: string | null;
  section:
    | "fleet"
    | "connect"
    | "overview"
    | "safety"
    | "power"
    | "battery"
    | "device"
    | "firmware"
    | "settings"
    | "api";
};

export const appBasePath = normalizeBasePath(import.meta.env.BASE_URL, runtimePathname());
export const docsHref = `${appBasePath}docs/`;

export const deviceSections = [
  { id: "overview", label: "Overview", icon: Gauge },
  { id: "safety", label: "Safety", icon: ShieldCheck },
  { id: "power", label: "Power", icon: PlugZap },
  { id: "battery", label: "Battery", icon: BatteryCharging },
  { id: "device", label: "Device", icon: Cpu },
  { id: "firmware", label: "Firmware", icon: FileDown },
  { id: "settings", label: "Settings", icon: Settings },
  { id: "api", label: "API", icon: Cable },
] as const;

function deviceSectionLabel(section: Route["section"]): string {
  return deviceSections.find((item) => item.id === section)?.label ?? "Overview";
}

export type PagePresentation = {
  scope: "fleet" | "connect" | "device";
  title: string;
  showFleetSummary: boolean;
  showDeviceOverview: boolean;
};

export function resolvePagePresentation(section: Route["section"]): PagePresentation {
  if (section === "fleet") {
    return {
      scope: "fleet",
      title: "UPS Fleet",
      showFleetSummary: true,
      showDeviceOverview: false,
    };
  }
  if (section === "connect") {
    return {
      scope: "connect",
      title: "Add device",
      showFleetSummary: false,
      showDeviceOverview: false,
    };
  }
  return {
    scope: "device",
    title: deviceSectionLabel(section),
    showFleetSummary: false,
    showDeviceOverview: section === "overview",
  };
}

export function resolveDeviceRouteSection(
  rawSection: string | undefined,
): Exclude<Route["section"], "fleet" | "connect"> {
  if (rawSection === "alerts" || rawSection === "thermal") return "safety";
  return deviceSections.find((item) => item.id === rawSection)?.id ?? "overview";
}

export function shouldShowDeviceDataContext(
  record: Pick<DeviceRecord, "connectionState" | "streamState" | "status" | "error">,
): boolean {
  return (
    record.connectionState !== "online" ||
    record.streamState === "error" ||
    Boolean(record.error) ||
    !record.status
  );
}

export function resolveMobileNavContext(
  section: Route["section"],
  selected: DeviceRecord | null,
): string {
  const presentation = resolvePagePresentation(section);
  if (presentation.scope === "connect") return presentation.title;
  if (presentation.scope === "fleet") return "Fleet";
  if (!selected) return `Device / ${presentation.title}`;
  return `${selected.target.alias} / ${connectionSummary(selected)} / ${presentation.title}`;
}

export function normalizeBasePath(base: string | undefined, runtimePathname = "/"): string {
  const raw = (base ?? "").trim();
  if (!raw || raw === "/") return "/";
  if (raw === "." || raw === "./") return normalizeRuntimeBasePath(runtimePathname);
  if (!raw.startsWith("/") && /^[a-z][a-z0-9+.-]*:/i.test(raw)) return "/";
  if (raw.startsWith("./") || raw.startsWith("../"))
    return normalizeRuntimeBasePath(runtimePathname);
  const withLeading = raw.startsWith("/") ? raw : `/${raw}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

function normalizeRuntimeBasePath(pathname: string): string {
  const pathnameOnly = pathname.split("?", 1)[0]?.split("#", 1)[0] || "/";
  const withLeading = pathnameOnly.startsWith("/") ? pathnameOnly : `/${pathnameOnly}`;
  const rawSegments = withLeading.split("/").filter(Boolean);
  const lastSegment = rawSegments.at(-1);
  const hasIndexLikeEntry = lastSegment ? ["index.html", "404.html"].includes(lastSegment) : false;
  const segments = hasIndexLikeEntry ? rawSegments.slice(0, -1) : rawSegments;
  if (segments.length === 0) return "/";
  const routeIndex = segments.findIndex((segment) =>
    ["connect", "devices", "docs"].includes(segment),
  );
  if (routeIndex === 0) return "/";
  if (routeIndex > 0) return `/${segments.slice(0, routeIndex).join("/")}/`;
  if (hasIndexLikeEntry) return `/${segments.join("/")}/`;
  if (withLeading.endsWith("/")) return `/${segments.join("/")}/`;
  if (segments.length === 2) return `/${segments.join("/")}/`;
  if (segments.length === 1) return withLeading.endsWith("/") ? `/${segments[0]}/` : "/";
  return "/";
}

function runtimePathname(): string {
  return typeof window === "undefined" ? "/" : window.location.pathname;
}

export function stripBasePath(path: string): string {
  const pathname = path.startsWith("/") ? path : `/${path}`;
  if (appBasePath === "/") return pathname;
  const baseWithoutTrailingSlash = appBasePath.slice(0, -1);
  if (pathname === baseWithoutTrailingSlash) return "/";
  if (pathname.startsWith(appBasePath))
    return pathname.slice(baseWithoutTrailingSlash.length) || "/";
  return pathname;
}

export function withBasePath(path: string): string {
  if (appBasePath === "/") return path;
  const pathname = path.startsWith("/") ? path : `/${path}`;
  return `${appBasePath.slice(0, -1)}${pathname}`;
}

export function parseRoute(path: string): Route {
  path = path.replace(/\/+$/, "") || "/";
  if (path === "/connect") return { path, deviceId: null, section: "connect" };
  const match = path.match(/^\/devices\/([^/]+)(?:\/([^/]+))?$/);
  if (match) {
    const section = resolveDeviceRouteSection(match[2]);
    return { path, deviceId: safeDecodeUriComponent(match[1]) ?? match[1], section };
  }
  return { path, deviceId: null, section: "fleet" };
}

function safeDecodeUriComponent(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

let lockedLocation: { href: string; state: unknown } | null = null;

function keepLockedLocation(event: PopStateEvent) {
  if (!lockedLocation || window.location.href === lockedLocation.href) return;
  window.history.pushState(lockedLocation.state, "", lockedLocation.href);
  event.stopImmediatePropagation();
}

export function setNavigationLock(locked: boolean) {
  if (locked && !lockedLocation) {
    lockedLocation = { href: window.location.href, state: window.history.state };
    window.addEventListener("popstate", keepLockedLocation, true);
  } else if (!locked && lockedLocation) {
    lockedLocation = null;
    window.removeEventListener("popstate", keepLockedLocation, true);
  }
}

export function navigate(path: string) {
  // A running firmware write owns the device; route changes must not
  // unmount the page mid-flash.
  if (lockedLocation) return;
  window.history.pushState(null, "", navigationHref(path));
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function navigationHref(path: string): string {
  if (typeof window === "undefined") return withBasePath(path);
  const next = new URL(withBasePath(path), window.location.origin);
  const currentSearch = new URLSearchParams(window.location.search);
  const shareState = demoShareState();
  if (shareState && isDemoSurface()) {
    // The scene names the surface, so it must describe the destination: reusing
    // the current one makes the URL and the rendered page disagree, and a
    // reload restores the wrong scene.
    const destination = DEMO_SCENES.find((scene) => scene.section === parseRoute(path).section);
    // An untouched preset is the surface's own default, so the destination
    // picks its default; an explicit choice survives the move.
    const chosenPreset = shareState.presetId !== getDemoScene(shareState.sceneId).defaultPresetId;
    const chosenPersona =
      shareState.personaId !== getDemoScene(shareState.sceneId).defaultPersonaId;
    applyDemoShareStateToSearchParams(
      next.searchParams,
      destination
        ? {
            ...shareState,
            sceneId: destination.id,
            presetId: chosenPreset ? shareState.presetId : destination.defaultPresetId,
            personaId: chosenPersona ? shareState.personaId : destination.defaultPersonaId,
          }
        : shareState,
    );
  }
  const theme = currentSearch.get("theme");
  if (theme && !next.searchParams.has("theme")) next.searchParams.set("theme", theme);
  return `${next.pathname}${next.search}${next.hash}`;
}

export function navigateAnchor(event: MouseEvent<HTMLAnchorElement>, path: string): void {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  event.preventDefault();
  navigate(path);
}

export function deviceHref(deviceId: string, section: string) {
  return section === "overview"
    ? `/devices/${encodeURIComponent(deviceId)}`
    : `/devices/${encodeURIComponent(deviceId)}/${section}`;
}

export function deviceDefaultHref(record: DeviceRecord) {
  const preferred = activeRecordTransport(record) ?? preferredRecordTransport(record);
  return deviceHref(
    record.target.deviceId,
    preferred === "serial" || preferred === "devd" ? "firmware" : "overview",
  );
}

export function deviceSectionHref(
  record: DeviceRecord,
  section: Exclude<Route["section"], "fleet" | "connect">,
): string {
  return deviceHref(record.target.deviceId, section);
}
