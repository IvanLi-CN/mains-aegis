export type DemoPanelEdge = "left" | "right" | "bottom";
export type DemoPanelMode = "docked" | "floating" | "hidden";
export type DemoViewport = { width: number; height: number };
export type DemoBubblePoint = { x: number; y: number };

export type DemoPanelLayout = {
  mode: DemoPanelMode;
  edge: DemoPanelEdge;
  /** Distance from the docked edge, in px. */
  x: number;
  /** Distance from the top of the viewport, in px. */
  y: number;
  /** Panel width in px while floating or docked to a side. */
  width: number;
  collapsed: boolean;
  /** Viewport coords of the collapsed bubble; null falls back to the corner anchor. */
  bubble: DemoBubblePoint | null;
};

export const DEMO_PANEL_WIDTH = 320;
export const DEMO_PANEL_MIN_WIDTH = 260;
export const DEMO_PANEL_MAX_WIDTH = 460;
export const DEMO_DRAWER_HEIGHT = 320;
/** Rendered pill size, so the bubble can be clamped before it is measured. */
export const DEMO_BUBBLE_WIDTH = 152;
export const DEMO_BUBBLE_HEIGHT = 40;

const EDGE_GAP = 8;
const CORNER_INSET = 16;

const DEFAULT_LAYOUT: DemoPanelLayout = {
  mode: "floating",
  edge: "right",
  x: 20,
  y: 88,
  width: DEMO_PANEL_WIDTH,
  collapsed: false,
  bubble: null,
};

export function defaultDemoPanelLayout(): DemoPanelLayout {
  return { ...DEFAULT_LAYOUT };
}

export function clampDemoBubble(bubble: DemoBubblePoint, viewport: DemoViewport): DemoBubblePoint {
  return {
    x: Math.min(
      Math.max(EDGE_GAP, bubble.x),
      Math.max(EDGE_GAP, viewport.width - DEMO_BUBBLE_WIDTH - EDGE_GAP),
    ),
    y: Math.min(
      Math.max(EDGE_GAP, bubble.y),
      Math.max(EDGE_GAP, viewport.height - DEMO_BUBBLE_HEIGHT - EDGE_GAP),
    ),
  };
}

export function clampDemoPanelLayout(layout: DemoPanelLayout): DemoPanelLayout {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const width = Math.min(Math.max(DEMO_PANEL_MIN_WIDTH, layout.width), DEMO_PANEL_MAX_WIDTH);
  return {
    ...layout,
    width,
    x: Math.min(Math.max(EDGE_GAP, layout.x), Math.max(EDGE_GAP, viewport.width - width)),
    y: Math.min(Math.max(EDGE_GAP, layout.y), Math.max(EDGE_GAP, viewport.height - 120)),
    bubble: layout.bubble ? clampDemoBubble(layout.bubble, viewport) : null,
  };
}

/** Collapsing leaves the bubble where the panel stood, so the widget never jumps. */
export function bubbleFromPanel(layout: DemoPanelLayout, viewport: DemoViewport): DemoBubblePoint {
  if (layout.mode === "docked") {
    return clampDemoBubble(
      {
        x:
          layout.edge === "left" ? CORNER_INSET : viewport.width - DEMO_BUBBLE_WIDTH - CORNER_INSET,
        y: viewport.height - DEMO_BUBBLE_HEIGHT - CORNER_INSET,
      },
      viewport,
    );
  }
  const panelLeft = layout.edge === "left" ? layout.x : viewport.width - layout.width - layout.x;
  return clampDemoBubble({ x: panelLeft, y: layout.y }, viewport);
}

/** Expanding returns the panel to the bubble and picks the nearer edge. */
export function panelFromBubble(
  layout: DemoPanelLayout,
  bubble: DemoBubblePoint,
  viewport: DemoViewport,
): DemoPanelLayout {
  const width = Math.min(Math.max(DEMO_PANEL_MIN_WIDTH, layout.width), DEMO_PANEL_MAX_WIDTH);
  const left = Math.min(
    Math.max(EDGE_GAP, bubble.x),
    Math.max(EDGE_GAP, viewport.width - width - EDGE_GAP),
  );
  const edge: DemoPanelEdge = left + width / 2 < viewport.width / 2 ? "left" : "right";
  return {
    ...layout,
    mode: "floating",
    collapsed: false,
    width,
    edge,
    x: edge === "left" ? left : Math.max(EDGE_GAP, viewport.width - width - left),
    y: Math.min(Math.max(EDGE_GAP, bubble.y), Math.max(EDGE_GAP, viewport.height - 160)),
  };
}

/** Docking to a side or the bottom is a mode change, not a coordinate change. */
export function dockDemoPanel(layout: DemoPanelLayout, edge: DemoPanelEdge): DemoPanelLayout {
  return { ...layout, mode: "docked", edge, collapsed: false };
}

export function floatDemoPanel(layout: DemoPanelLayout): DemoPanelLayout {
  return { ...layout, mode: "floating" };
}
