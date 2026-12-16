import { describe, expect, test } from "bun:test";

import {
  bubbleFromPanel,
  clampDemoPanelLayout,
  DEMO_BUBBLE_HEIGHT,
  DEMO_BUBBLE_WIDTH,
  type DemoPanelLayout,
  defaultDemoPanelLayout,
  dockDemoPanel,
  panelFromBubble,
} from "./panelLayout";

const viewport = { width: 1000, height: 800 };

function floatingRight(overrides: Partial<DemoPanelLayout> = {}): DemoPanelLayout {
  return { ...defaultDemoPanelLayout(), ...overrides };
}

describe("demo bubble geometry", () => {
  test("collapsing keeps the widget where the panel stood", () => {
    const layout = floatingRight({ edge: "right", x: 20, y: 88, bubble: null });
    expect(bubbleFromPanel(layout, viewport)).toEqual({ x: 660, y: 88 });
  });

  test("expanding from the bubble puts the panel back on the same side", () => {
    const layout = floatingRight({ edge: "right", x: 20, y: 88, bubble: null });
    const expanded = panelFromBubble(layout, { x: 660, y: 88 }, viewport);
    expect(expanded).toMatchObject({
      mode: "floating",
      edge: "right",
      x: 20,
      y: 88,
      collapsed: false,
    });
  });

  test("a bubble dragged to the left half reopens the panel docked left", () => {
    const layout = floatingRight();
    const expanded = panelFromBubble(layout, { x: 120, y: 300 }, viewport);
    expect(expanded.edge).toBe("left");
    expect(expanded.x).toBe(120);
    expect(expanded.y).toBe(300);
  });

  test("a docked panel collapses to the matching bottom corner", () => {
    const docked = dockDemoPanel(floatingRight(), "left");
    expect(bubbleFromPanel(docked, viewport)).toEqual({ x: 16, y: 800 - DEMO_BUBBLE_HEIGHT - 16 });
  });

  test("the bubble cannot be dragged outside the viewport", () => {
    expect(bubbleFromPanel(floatingRight({ edge: "left", x: 0, y: 0 }), viewport)).toEqual({
      x: 8,
      y: 8,
    });
    const farRight = panelFromBubble(floatingRight(), { x: 5000, y: 5000 }, viewport);
    expect(farRight.y).toBe(640);
    const corner = bubbleFromPanel(floatingRight({ edge: "left", x: 5000 }), viewport);
    expect(corner.x).toBe(1000 - DEMO_BUBBLE_WIDTH - 8);
  });
});

describe("demo panel clamping", () => {
  // No window stub here on purpose: clamping must read the given viewport.
  test("clamps a restored layout into the supplied viewport", () => {
    const narrow = { width: 390, height: 700 };
    const clamped = clampDemoPanelLayout(floatingRight({ x: 900, y: 690, width: 900 }), narrow);
    expect(clamped.width).toBe(narrow.width - 16);
    expect(clamped.x).toBe(Math.max(8, narrow.width - clamped.width));
    expect(clamped.y).toBe(narrow.height - 120);
  });

  test("a viewport narrower than the panel floor still contains the panel", () => {
    const narrow = { width: 300, height: 700 };
    const clamped = clampDemoPanelLayout(floatingRight({ x: 8, width: 900 }), narrow);
    expect(clamped.width).toBe(narrow.width - 16);
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(narrow.width - 8);
  });

  test("clamps the bubble into the same viewport", () => {
    const narrow = { width: 390, height: 700 };
    const clamped = clampDemoPanelLayout(floatingRight({ bubble: { x: 5000, y: -40 } }), narrow);
    expect(clamped.bubble).toEqual({ x: narrow.width - DEMO_BUBBLE_WIDTH - 8, y: 8 });
  });
});
