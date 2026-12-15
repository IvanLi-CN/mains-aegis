import { afterEach, describe, expect, test } from "bun:test";
import type { DemoPanelLayout } from "../demo/panelLayout";
import { defaultDemoPanelLayout, dockDemoPanel, floatDemoPanel } from "../demo/panelLayout";
import {
  demoMutations,
  demoRuntimeActive,
  demoRuntimeStatus,
  demoSeedForActivePreset,
  demoShareState,
  patchDemoShareState,
  persistDemoPanelLayout,
  readDemoPanelLayout,
  recordDemoMutation,
  selectDemoPreset,
  startDemoRuntime,
  stopDemoRuntime,
  switchDemoScene,
  syncDemoRuntimeFromUrl,
} from "../demo/runtime";

type FakeWindow = {
  innerWidth: number;
  innerHeight: number;
  location: { href: string; search: string; origin: string; pathname: string; hash: string };
  history: { state: unknown; replaceState(state: unknown, title: string, href: string): void };
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
};

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
}
const globalWithWindow = globalThis as unknown as { window?: FakeWindow };

function installWindow(href: string): string[] {
  const replaced: string[] = [];
  const url = new URL(href);
  const fake: FakeWindow = {
    innerWidth: 1440,
    innerHeight: 900,
    localStorage: memoryStorage(),
    location: {
      href: url.href,
      search: url.search,
      origin: url.origin,
      pathname: url.pathname,
      hash: url.hash,
    },
    history: {
      state: null,
      replaceState(_state, _title, next) {
        replaced.push(next);
        const resolved = new URL(next, url.origin);
        fake.location.href = resolved.href;
        fake.location.search = resolved.search;
      },
    },
  };
  globalWithWindow.window = fake;
  return replaced;
}

afterEach(() => {
  stopDemoRuntime();
  delete globalWithWindow.window;
});

describe("demo runtime", () => {
  test("starts from a shareable scene URL and becomes ready", () => {
    installWindow("https://mains-aegis.example/?demo=device-api&d_net=slow");
    const state = startDemoRuntime(window.location.search);
    expect(state.status).toBe("ready");
    expect(demoRuntimeActive()).toBe(true);
    expect(demoRuntimeStatus()).toBe("ready");
  });

  test("a bare demo entry lands on the default scene and writes it to the URL", () => {
    const replaced = installWindow("https://mains-aegis.example/");
    const state = startDemoRuntime("");
    expect(state.status).toBe("ready");
    expect(demoShareState()).toMatchObject({ sceneId: "fleet", presetId: "default" });
    expect(replaced.at(-1)).toBe("/?demo=fleet");
  });

  test("scene switches replace history and keep the share state in the URL", () => {
    const replaced = installWindow(
      "https://mains-aegis.example/?demo=fleet&stored_target_preset=lan-companion-confirmed",
    );
    startDemoRuntime(window.location.search);
    switchDemoScene("device-power");
    // A scene resets to its own preset, and the stored-target preset would
    // otherwise win over the chosen scene on reload.
    expect(demoShareState()?.presetId).toBe("power-headroom");
    expect(replaced.at(-1)).toBe("/?demo=device-power");
  });

  test("share state patches stay in the URL and drop defaults", () => {
    const replaced = installWindow("https://mains-aegis.example/?demo=fleet");
    startDemoRuntime(window.location.search);
    patchDemoShareState({ networkMode: "slow" });
    expect(replaced.at(-1)).toBe("/?demo=fleet&d_net=slow");
    patchDemoShareState({ networkMode: "normal" });
    expect(replaced.at(-1)).toBe("/?demo=fleet");
  });

  test("a patch that swaps the dataset drops the simulated action log", () => {
    installWindow("https://mains-aegis.example/?demo=fleet");
    startDemoRuntime(window.location.search);
    recordDemoMutation("Changed log level to info");
    patchDemoShareState({ networkMode: "slow" });
    expect(demoMutations()).toHaveLength(1);
    patchDemoShareState({ presetId: "large" });
    expect(demoMutations()).toEqual([]);
  });

  test("a preset swaps the mock dataset without changing the scene", () => {
    const replaced = installWindow("https://mains-aegis.example/?demo=fleet");
    startDemoRuntime(window.location.search);
    selectDemoPreset("large");
    expect(replaced.at(-1)).toBe("/?demo=fleet&d_preset=large");
    expect(demoShareState()?.sceneId).toBe("fleet");
    expect(demoSeedForActivePreset()).toBe("large");
    // Back to the scene default, which stays out of the URL.
    selectDemoPreset("default");
    expect(replaced.at(-1)).toBe("/?demo=fleet");
  });

  test("records simulated mutations without touching storage or network", () => {
    installWindow("https://mains-aegis.example/?demo=device-api");
    startDemoRuntime(window.location.search);
    recordDemoMutation("Changed log level to info");
    recordDemoMutation("Saved WiFi profile");
    expect(demoMutations().map((mutation) => mutation.summary)).toEqual([
      "Saved WiFi profile",
      "Changed log level to info",
    ]);
  });

  test("stops back to idle so a live console never inherits demo state", () => {
    installWindow("https://mains-aegis.example/?demo=fleet");
    startDemoRuntime(window.location.search);
    stopDemoRuntime();
    expect(demoRuntimeActive()).toBe(false);
    expect(demoRuntimeStatus()).toBe("idle");
    expect(demoMutations()).toEqual([]);
  });

  test("panel layout is per-scene local state, never share state", () => {
    installWindow("https://mains-aegis.example/?demo=fleet");
    const dockedLeft: DemoPanelLayout = {
      mode: "docked",
      edge: "left",
      x: 8,
      y: 40,
      width: 320,
      collapsed: false,
      bubble: null,
    };
    persistDemoPanelLayout("fleet", dockedLeft);
    expect(readDemoPanelLayout("fleet")).toEqual(dockedLeft);
    expect(readDemoPanelLayout("device-power").edge).toBe("right");
    expect(globalWithWindow.window?.location.search).toBe("?demo=fleet");
  });

  test("docking and floating are explicit mode transitions", () => {
    installWindow("https://mains-aegis.example/?demo=fleet");
    const floating = defaultDemoPanelLayout();
    expect(dockDemoPanel(floating, "bottom")).toMatchObject({ mode: "docked", edge: "bottom" });
    expect(floatDemoPanel(dockDemoPanel(floating, "left"))).toMatchObject({
      mode: "floating",
      edge: "left",
    });
  });

  test("startup drops a stored-target preset the runtime does not honor", () => {
    const replaced = installWindow(
      "https://mains-aegis.example/?demo=fleet&stored_target_preset=lan-companion-confirmed",
    );
    startDemoRuntime(window.location.search);
    expect(demoShareState()?.presetId).toBe("default");
    expect(replaced.at(-1)).toBe("/?demo=fleet");
  });

  test("back/forward re-reads the share URL and drops the previous action log", () => {
    const replaced = installWindow("https://mains-aegis.example/?demo=fleet");
    startDemoRuntime(window.location.search);
    recordDemoMutation("Saved WiFi profile");
    syncDemoRuntimeFromUrl("?demo=device-power");
    expect(demoShareState()?.sceneId).toBe("device-power");
    expect(demoMutations()).toEqual([]);
    // The normalized scene is written back, so a reload repeats it.
    expect(replaced.at(-1)).toBe("/?demo=device-power");
    // Re-reading the same scene keeps the log.
    recordDemoMutation("Changed log level to info");
    syncDemoRuntimeFromUrl("?demo=device-power");
    expect(demoMutations().map((mutation) => mutation.summary)).toEqual([
      "Changed log level to info",
    ]);
  });

  test("defaults to an empty search when no window exists", () => {
    delete globalWithWindow.window;
    expect(startDemoRuntime().status).toBe("ready");
    expect(demoShareState()?.sceneId).toBe("fleet");
    expect(() => syncDemoRuntimeFromUrl()).not.toThrow();
  });
});
