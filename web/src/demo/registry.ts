import type {
  DemoNetworkMode,
  DemoPersonaId,
  DemoPreset,
  DemoPresetId,
  DemoScene,
  DemoSceneId,
  DemoShareState,
} from "./runtimeTypes";
import { DEMO_PRESET_QUERY_PARAM, DEMO_QUERY_PARAM } from "./runtimeTypes";

// Scenes are interface surfaces only: a route plus its default viewer. Which
// devices and telemetry the surface shows is the preset's job.
export const DEMO_SCENES: DemoScene[] = [
  {
    id: "fleet",
    section: "fleet",
    label: "Fleet",
    path: "/",
    defaultPresetId: "default",
    defaultPersonaId: "owner",
  },
  {
    id: "connect",
    section: "connect",
    label: "Add device",
    path: "/connect",
    defaultPresetId: "empty",
    defaultPersonaId: "owner",
  },
  {
    id: "device-overview",
    section: "overview",
    label: "Device overview",
    path: "/devices/mains-aegis-a1b2c3",
    defaultPresetId: "default",
    defaultPersonaId: "owner",
  },
  {
    id: "device-power",
    section: "power",
    label: "Power",
    path: "/devices/mains-aegis-a1b2c3/power",
    defaultPresetId: "power-headroom",
    defaultPersonaId: "owner",
  },
  {
    id: "device-battery",
    section: "battery",
    label: "Battery",
    path: "/devices/mains-aegis-a1b2c3/battery",
    defaultPresetId: "balance-idle",
    defaultPersonaId: "technician",
  },
  {
    id: "device-settings",
    section: "settings",
    label: "Settings",
    path: "/devices/mains-aegis-a1b2c3/settings",
    defaultPresetId: "default",
    defaultPersonaId: "technician",
  },
  {
    id: "device-safety",
    section: "safety",
    label: "Safety",
    path: "/devices/mains-aegis-a1b2c3/safety",
    defaultPresetId: "default",
    defaultPersonaId: "technician",
  },
  {
    id: "device-details",
    section: "device",
    label: "Device info",
    path: "/devices/mains-aegis-a1b2c3/device",
    defaultPresetId: "default",
    defaultPersonaId: "technician",
  },
  {
    id: "device-api",
    section: "api",
    label: "API debug",
    path: "/devices/mains-aegis-a1b2c3/api",
    defaultPresetId: "default",
    defaultPersonaId: "technician",
  },
  {
    id: "device-firmware",
    section: "firmware",
    label: "Firmware",
    path: "/devices/mains-aegis-a1b2c3/firmware",
    defaultPresetId: "default",
    defaultPersonaId: "technician",
  },
];

// Presets are the mock layer's initial data: every fixture seed is selectable,
// and the same preset can drive any scene.
export const DEMO_PRESETS: DemoPreset[] = [
  {
    id: "default",
    label: "Default fleet",
  },
  { id: "empty", label: "Empty fleet" },
  {
    id: "offline",
    label: "Offline fleet",
  },
  {
    id: "large",
    label: "Large fleet",
  },
  {
    id: "usb",
    label: "USB session",
  },
  {
    id: "dual",
    label: "Dual transport",
  },
  {
    id: "power-headroom",
    label: "Power headroom",
  },
  {
    id: "power-watch",
    label: "Power watch",
  },
  {
    id: "power-limited",
    label: "Power limited",
  },
  {
    id: "power-cooldown",
    label: "Power cooldown",
  },
  {
    id: "balance-idle",
    label: "Balance idle",
  },
];

const SCENE_BY_ID = new Map(DEMO_SCENES.map((scene) => [scene.id, scene]));
const PRESET_BY_ID = new Map(DEMO_PRESETS.map((preset) => [preset.id, preset]));

const PERSONA_IDS: DemoPersonaId[] = ["owner", "technician", "read-only"];
const NETWORK_MODES: DemoNetworkMode[] = ["normal", "slow", "offline"];

export const DEMO_PERSONA_OPTIONS = [
  { value: "owner", label: "Owner" },
  { value: "technician", label: "Technician" },
  { value: "read-only", label: "Read-only" },
] as const;

export const DEMO_NETWORK_OPTIONS = [
  { value: "normal", label: "Normal" },
  { value: "slow", label: "Slow" },
  { value: "offline", label: "Offline" },
] as const;

export function isDemoSceneId(value: string | null | undefined): value is DemoSceneId {
  return value !== null && value !== undefined && SCENE_BY_ID.has(value as DemoSceneId);
}

export function isDemoPresetId(value: string | null | undefined): value is DemoPresetId {
  return value !== null && value !== undefined && PRESET_BY_ID.has(value as DemoPresetId);
}

export function getDemoScene(sceneId: DemoSceneId): DemoScene {
  const scene = SCENE_BY_ID.get(sceneId);
  if (!scene) throw new Error(`Unknown demo scene: ${sceneId}`);
  return scene;
}

export function getDemoPreset(presetId: DemoPresetId): DemoPreset {
  const preset = PRESET_BY_ID.get(presetId);
  if (!preset) throw new Error(`Unknown demo preset: ${presetId}`);
  return preset;
}

export function buildDefaultDemoShareState(sceneId: DemoSceneId): DemoShareState {
  const scene = getDemoScene(sceneId);
  return {
    sceneId,
    presetId: scene.defaultPresetId,
    personaId: scene.defaultPersonaId,
    networkMode: "normal",
    staleTelemetry: false,
  };
}

// `demo=<scene-id>` selects the surface, `d_*` carries the shareable state that
// steers it. The prefix keeps demo state from colliding with product params.
export function readDemoShareState(search: string): DemoShareState {
  const params = new URLSearchParams(search);
  const requestedScene = params.get(DEMO_QUERY_PARAM);
  const sceneId = isDemoSceneId(requestedScene) ? requestedScene : "fleet";
  const defaults = buildDefaultDemoShareState(sceneId);
  const requestedPreset = params.get(DEMO_PRESET_QUERY_PARAM);
  const persona = params.get("d_persona") as DemoPersonaId | null;
  const network = params.get("d_net") as DemoNetworkMode | null;
  return {
    sceneId,
    presetId: isDemoPresetId(requestedPreset) ? requestedPreset : defaults.presetId,
    personaId: persona && PERSONA_IDS.includes(persona) ? persona : defaults.personaId,
    networkMode: network && NETWORK_MODES.includes(network) ? network : defaults.networkMode,
    staleTelemetry: params.get("d_stale") === "1",
  };
}

export function applyDemoShareStateToSearchParams(
  target: URLSearchParams,
  state: DemoShareState,
): URLSearchParams {
  target.delete(DEMO_QUERY_PARAM);
  for (const key of Array.from(target.keys())) {
    if (key.startsWith("d_")) target.delete(key);
  }
  target.set(DEMO_QUERY_PARAM, state.sceneId);
  const scene = getDemoScene(state.sceneId);
  if (state.presetId !== scene.defaultPresetId) target.set(DEMO_PRESET_QUERY_PARAM, state.presetId);
  if (state.personaId !== scene.defaultPersonaId) target.set("d_persona", state.personaId);
  if (state.networkMode !== "normal") target.set("d_net", state.networkMode);
  if (state.staleTelemetry) target.set("d_stale", "1");
  return target;
}

// The demo bundle owns its deployment root, so shared links carry no path
// prefix of their own: the same build works at any base.
function demoBasePath(): string {
  const base = import.meta.env.BASE_URL;
  return base && base !== "./" ? base : "/";
}

export function buildDemoHref(state: DemoShareState, basePath = demoBasePath()): string {
  const scene = getDemoScene(state.sceneId);
  const [scenePath, sceneSearch = ""] = scene.path.split("?", 2);
  const params = applyDemoShareStateToSearchParams(new URLSearchParams(sceneSearch), state);
  const path = `${basePath.replace(/\/$/, "")}${scenePath === "/" ? "/" : scenePath}`;
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
