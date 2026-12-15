import { describe, expect, test } from "bun:test";
import { parseRoute } from "../app/shared/route";
import {
  buildDefaultDemoShareState,
  buildDemoHref,
  DEMO_PRESETS,
  DEMO_SCENES,
  isDemoPresetId,
  isDemoSceneId,
  readDemoShareState,
} from "../demo/registry";
import { demoSeedIds } from "../fixtures/mockDevices";

describe("demo scene registry", () => {
  test("scenes are interface surfaces and presets cover every mock seed", () => {
    expect(new Set(DEMO_SCENES.map((scene) => scene.id)).size).toBe(DEMO_SCENES.length);
    expect(new Set(DEMO_SCENES.map((scene) => scene.path)).size).toBe(DEMO_SCENES.length);
    expect(new Set(DEMO_SCENES.map((scene) => scene.section)).size).toBe(DEMO_SCENES.length);
    expect(DEMO_PRESETS.map((preset) => preset.id).sort()).toEqual([...demoSeedIds].sort());
    for (const scene of DEMO_SCENES) {
      expect(scene.path.startsWith("/")).toBe(true);
      expect(isDemoPresetId(scene.defaultPresetId)).toBe(true);
      // The scene must open the surface it claims, per the real route parser.
      expect(parseRoute(scene.path).section).toBe(scene.section);
    }
  });

  test("rejects unknown scenes and presets instead of guessing", () => {
    expect(isDemoSceneId("fleet")).toBe(true);
    expect(isDemoSceneId("large")).toBe(false);
    expect(isDemoSceneId(null)).toBe(false);
    expect(isDemoPresetId("large")).toBe(true);
    expect(isDemoPresetId("fleet")).toBe(false);
    expect(isDemoPresetId(null)).toBe(false);
  });

  test("reads scene and preset independently and falls back to their defaults", () => {
    expect(readDemoShareState("?demo=device-power")).toEqual({
      sceneId: "device-power",
      presetId: "power-headroom",
      personaId: "owner",
      networkMode: "normal",
      staleTelemetry: false,
    });
    expect(
      readDemoShareState("?demo=fleet&d_preset=large&d_persona=read-only&d_net=slow&d_stale=1"),
    ).toEqual({
      sceneId: "fleet",
      presetId: "large",
      personaId: "read-only",
      networkMode: "slow",
      staleTelemetry: true,
    });
    expect(readDemoShareState("?demo=nope&d_preset=nope")).toMatchObject({
      sceneId: "fleet",
      presetId: "default",
    });
  });

  test("builds a reproducible href on the demo deployment root", () => {
    expect(buildDemoHref(buildDefaultDemoShareState("connect"))).toBe("/connect?demo=connect");
    expect(
      buildDemoHref({
        ...buildDefaultDemoShareState("fleet"),
        presetId: "large",
        personaId: "technician",
        networkMode: "slow",
        staleTelemetry: true,
      }),
    ).toBe("/?demo=fleet&d_preset=large&d_persona=technician&d_net=slow&d_stale=1");
  });
});
