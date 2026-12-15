import type { DemoSeed } from "../fixtures/mockDevices";

// Demo runtime contract.
//
// The demo build is a separate bundle (`vite build --mode demo`) published at
// its deployment root. It reuses the production App, routes and components and
// differs only in its runtime: mock interception is installed before React
// renders, and a failed install stops the app instead of falling back to real
// APIs.
//
// A share state carries two independent halves: the scene picks the interface
// surface (route and page), the preset picks the mock dataset behind it.

export const DEMO_QUERY_PARAM = "demo";
export const DEMO_PRESET_QUERY_PARAM = "d_preset";

export type DemoSceneId =
  | "fleet"
  | "connect"
  | "device-overview"
  | "device-power"
  | "device-battery"
  | "device-safety"
  | "device-details"
  | "device-settings"
  | "device-api"
  | "device-firmware";

// A preset is the mock layer's initial data, one per seed the fixtures expose.
export type DemoPresetId = DemoSeed;

export type DemoPersonaId = "owner" | "technician" | "read-only";

export type DemoSurfaceSection =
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

export type DemoNetworkMode = "normal" | "slow" | "offline";

export type DemoShareState = {
  sceneId: DemoSceneId;
  presetId: DemoPresetId;
  personaId: DemoPersonaId;
  networkMode: DemoNetworkMode;
  staleTelemetry: boolean;
};

export type DemoScene = {
  id: DemoSceneId;
  // The product surface this scene shows, so a route can resolve its scene
  // before a runtime exists (Storybook, first render).
  section: DemoSurfaceSection;
  label: string;
  path: string;
  defaultPresetId: DemoPresetId;
  defaultPersonaId: DemoPersonaId;
};

export type DemoPreset = {
  id: DemoPresetId;
  label: string;
};

export type DemoRuntimeState =
  | { status: "idle" }
  | { status: "starting"; sceneId: DemoSceneId }
  | { status: "ready"; shareState: DemoShareState }
  | { status: "failed"; error: string; sceneId: DemoSceneId };

export type DemoSimulatedMutation = {
  at: number;
  summary: string;
};
