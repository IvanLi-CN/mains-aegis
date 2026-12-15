import type { DemoSeed } from "../fixtures/mockDevices";
import { clampDemoPanelLayout, defaultDemoPanelLayout } from "./panelLayout";
import {
  applyDemoShareStateToSearchParams,
  buildDefaultDemoShareState,
  readDemoShareState,
} from "./registry";
import {
  DEMO_QUERY_PARAM,
  type DemoPresetId,
  type DemoRuntimeState,
  type DemoSceneId,
  type DemoShareState,
  type DemoSimulatedMutation,
} from "./runtimeTypes";

const DEMO_ACTIVE_MARKER = "__MAINS_AEGIS_DEMO__";
const PANEL_LAYOUT_STORAGE_KEY = "mains-aegis.demo.panel-layout.v1";

export type { DemoPanelEdge, DemoPanelLayout, DemoPanelMode } from "./panelLayout";

import type { DemoPanelLayout } from "./panelLayout";

type DemoGlobal = {
  status: DemoRuntimeState["status"];
  shareState: DemoShareState | null;
  mutations: DemoSimulatedMutation[];
};

const demoGlobal: DemoGlobal = { status: "idle", shareState: null, mutations: [] };

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeDemoRuntime(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function demoRuntimeStatus(): DemoRuntimeState["status"] {
  return demoGlobal.status;
}

export function demoShareState(): Readonly<DemoShareState> | null {
  return demoGlobal.shareState;
}

export function demoMutations(): readonly DemoSimulatedMutation[] {
  return demoGlobal.mutations;
}

function isDemoBuild(): boolean {
  return Boolean(import.meta.env.VITE_DEMO_BUILD);
}

// Every address-bar default reads through this, so a harness without a window
// (SSR, static render) gets an empty search instead of a ReferenceError.
function currentSearch(): string {
  return typeof window === "undefined" ? "" : window.location.search;
}

// Demo is a build mode, never a URL path: the demo bundle is the surface for
// every route it serves. The live console can opt in with `demo=` for local
// review, and the runtime normalizes that to a scene on start.
export function isDemoSurface(search: string = currentSearch()): boolean {
  if (isDemoBuild()) return true;
  return new URLSearchParams(search).has(DEMO_QUERY_PARAM);
}

// Demo bootstrap must complete before React renders: any failure stops the
// app with a safe error surface rather than falling back to real APIs.
export function startDemoRuntime(search: string = currentSearch()): DemoRuntimeState {
  const shareState = readDemoShareState(search);
  demoGlobal.status = "starting";
  demoGlobal.shareState = shareState;
  emit();
  try {
    (globalThis as unknown as Record<string, unknown>)[DEMO_ACTIVE_MARKER] = true;
    demoGlobal.status = "ready";
    // A legacy stored-target preset would win over the chosen scene on reload,
    // which is the same rule scene and preset switches already follow.
    syncDemoUrl(shareState, true);
    emit();
    return { status: "ready", shareState };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    demoGlobal.status = "failed";
    demoGlobal.shareState = null;
    emit();
    return { status: "failed", error: message, sceneId: shareState.sceneId };
  }
}

export function stopDemoRuntime(): void {
  demoGlobal.status = "idle";
  demoGlobal.shareState = null;
  demoGlobal.mutations = [];
  delete (globalThis as unknown as Record<string, unknown>)[DEMO_ACTIVE_MARKER];
  emit();
}

export function demoRuntimeActive(): boolean {
  return demoGlobal.status === "ready";
}

// Back/Forward replays a share URL without a reload, so the runtime re-reads
// it and lets subscribers reload the scene data that URL describes.
export function syncDemoRuntimeFromUrl(search: string = currentSearch()): void {
  if (demoGlobal.status !== "ready") return;
  const next = readDemoShareState(search);
  const previous = demoGlobal.shareState;
  demoGlobal.shareState = next;
  // Simulated writes belong to the dataset that produced them.
  if (!previous || previous.sceneId !== next.sceneId || previous.presetId !== next.presetId)
    demoGlobal.mutations = [];
  // Unknown scenes and presets are normalized in memory above, so the address
  // bar has to follow or a reload repeats the invalid state.
  syncDemoUrl(next, true);
  emit();
}

export function switchDemoScene(sceneId: DemoSceneId): DemoShareState {
  const next = buildDefaultDemoShareState(sceneId);
  demoGlobal.shareState = next;
  demoGlobal.mutations = [];
  syncDemoUrl(next, true);
  emit();
  return next;
}

// A preset is the mock layer's initial data, independent of the surface the
// scene selects: switching it reloads records in place and drops the legacy
// stored-target preset that would otherwise win on reload.
export function selectDemoPreset(
  presetId: DemoPresetId,
  fallbackSceneId: DemoSceneId = "fleet",
): DemoShareState {
  const current = demoGlobal.shareState ?? buildDefaultDemoShareState(fallbackSceneId);
  const next: DemoShareState = { ...current, presetId };
  demoGlobal.shareState = next;
  demoGlobal.mutations = [];
  syncDemoUrl(next, true);
  emit();
  return next;
}

export function patchDemoShareState(patch: Partial<DemoShareState>): DemoShareState {
  const current = demoGlobal.shareState ?? buildDefaultDemoShareState("fleet");
  const next: DemoShareState = { ...current, ...patch };
  demoGlobal.shareState = next;
  // Simulated writes describe the dataset that produced them, so a patch that
  // swaps the dataset drops the log exactly like the explicit switches do.
  if (next.sceneId !== current.sceneId || next.presetId !== current.presetId)
    demoGlobal.mutations = [];
  syncDemoUrl(next);
  emit();
  return next;
}

export function recordDemoMutation(summary: string): void {
  demoGlobal.mutations = [{ at: Date.now(), summary }, ...demoGlobal.mutations].slice(0, 8);
  emit();
}

// A stored-target preset outlives the scene it was opened with: leaving it in
// the URL makes a reload restore preset devices instead of the chosen scene.
function syncDemoUrl(shareState: DemoShareState, dropStoredTargetPreset = false): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const params = applyDemoShareStateToSearchParams(new URLSearchParams(url.search), shareState);
  if (dropStoredTargetPreset) params.delete("stored_target_preset");
  const query = params.toString();
  window.history.replaceState(
    window.history.state,
    "",
    `${url.pathname}${query ? `?${query}` : ""}${url.hash}`,
  );
}

// Panel geometry is a local reviewer preference, never share state.
export function readDemoPanelLayout(sceneId: DemoSceneId): DemoPanelLayout {
  const fallback = defaultDemoPanelLayout();
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(PANEL_LAYOUT_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Record<string, Partial<DemoPanelLayout> | undefined>;
    const stored = parsed[sceneId];
    if (!stored) return fallback;
    const edge = stored.edge === "left" || stored.edge === "bottom" ? stored.edge : fallback.edge;
    const mode = stored.mode === "docked" || stored.mode === "hidden" ? stored.mode : "floating";
    const bubble =
      stored.bubble && typeof stored.bubble.x === "number" && typeof stored.bubble.y === "number"
        ? { x: stored.bubble.x, y: stored.bubble.y }
        : null;
    return clampDemoPanelLayout(
      {
        mode,
        edge,
        x: typeof stored.x === "number" ? stored.x : fallback.x,
        y: typeof stored.y === "number" ? stored.y : fallback.y,
        width: typeof stored.width === "number" ? stored.width : fallback.width,
        collapsed: stored.collapsed === true,
        bubble,
      },
      { width: window.innerWidth, height: window.innerHeight },
    );
  } catch {
    return fallback;
  }
}

export function persistDemoPanelLayout(sceneId: DemoSceneId, layout: DemoPanelLayout): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(PANEL_LAYOUT_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, Partial<DemoPanelLayout>>) : {};
    parsed[sceneId] = layout;
    window.localStorage.setItem(PANEL_LAYOUT_STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // storage failures must never break the demo surface
  }
}

// Null until a runtime starts: a story or harness seed then stays the seed
// instead of being overridden by an implied default.
export function demoSeedForActivePreset(): DemoSeed | null {
  return demoGlobal.shareState?.presetId ?? null;
}
