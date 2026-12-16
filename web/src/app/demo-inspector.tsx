import {
  Copy,
  GripVertical,
  Inspect,
  Minimize2,
  PanelRight,
  RotateCcw,
  Square,
} from "lucide-react";
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { Button } from "../components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import {
  bubbleFromPanel,
  clampDemoBubble,
  clampDemoPanelLayout,
  type DemoBubblePoint,
  type DemoPanelEdge,
  type DemoPanelLayout,
  dockDemoPanel,
  floatDemoPanel,
  panelFromBubble,
} from "../demo/panelLayout";
import {
  buildDemoHref,
  DEMO_NETWORK_OPTIONS,
  DEMO_PERSONA_OPTIONS,
  getDemoPreset,
  getDemoScene,
} from "../demo/registry";
import {
  patchDemoShareState,
  persistDemoPanelLayout,
  readDemoPanelLayout,
  recordDemoMutation,
  selectDemoPreset,
  switchDemoScene,
} from "../demo/runtime";
import type {
  DemoNetworkMode,
  DemoPersonaId,
  DemoPresetId,
  DemoSceneId,
} from "../demo/runtimeTypes";
import { useDemoMutations, useDemoShareState } from "../demo/useDemoRuntime";
import { navigate } from "./shared/route";

function InspectorField({
  label,
  children,
}: {
  label: string;
  children: (controlId: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="demo-inspector-row">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

// The scene picks the surface, the preset picks the data behind it. Both are
// share state, so selecting either rewrites the URL through the runtime.
function DemoSurfaceFields({
  sceneId,
  sceneIds,
  presetId,
  presetIds,
}: {
  sceneId: DemoSceneId;
  sceneIds: DemoSceneId[];
  presetId: DemoPresetId;
  presetIds: DemoPresetId[];
}) {
  const sceneFieldId = useId();

  return (
    <>
      <div className="demo-inspector-row">
        <label htmlFor={sceneFieldId}>Scene</label>
        <Select
          value={sceneId}
          onValueChange={(value) => {
            const nextScene = value as DemoSceneId;
            switchDemoScene(nextScene);
            navigate(getDemoScene(nextScene).path);
          }}
        >
          <SelectTrigger id={sceneFieldId} aria-label="Scenario">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sceneIds.map((id) => (
              <SelectItem key={id} value={id}>
                {getDemoScene(id).label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <InspectorField label="Preset">
        {(controlId) => (
          <Select
            value={presetId}
            onValueChange={(value) => selectDemoPreset(value as DemoPresetId, sceneId)}
          >
            <SelectTrigger id={controlId} aria-label="Data preset">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {presetIds.map((id) => (
                <SelectItem key={id} value={id}>
                  {getDemoPreset(id).label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </InspectorField>
    </>
  );
}

/**
 * Panel body. Everything here is a reviewer control; none of it may mutate
 * real hardware or persist outside the demo build.
 */
function DemoInspectorBody({
  sceneId,
  sceneIds,
  presetId,
  presetIds,
}: {
  sceneId: DemoSceneId;
  sceneIds: DemoSceneId[];
  presetId: DemoPresetId;
  presetIds: DemoPresetId[];
}) {
  const shareState = useDemoShareState();
  const mutations = useDemoMutations();
  const shareFieldRef = useRef<HTMLInputElement>(null);

  const shareHref = shareState
    ? new URL(buildDemoHref(shareState), window.location.origin).toString()
    : "";

  // Clipboard permission is denied on many demo hosts, so selecting the field
  // is the dependable path and the clipboard write stays best effort.
  const copyShareLink = () => {
    if (!shareHref) return;
    shareFieldRef.current?.select();
    recordDemoMutation("Share link selected");
    void navigator.clipboard?.writeText(shareHref).catch(() => undefined);
  };

  return (
    <div className="demo-inspector-body">
      <DemoSurfaceFields
        sceneId={sceneId}
        sceneIds={sceneIds}
        presetId={presetId}
        presetIds={presetIds}
      />

      <InspectorField label="Viewer">
        {(controlId) => (
          <Select
            value={shareState?.personaId ?? "owner"}
            onValueChange={(value) => patchDemoShareState({ personaId: value as DemoPersonaId })}
          >
            <SelectTrigger id={controlId} aria-label="Viewer persona">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DEMO_PERSONA_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </InspectorField>

      <InspectorField label="Network">
        {(controlId) => (
          <Select
            value={shareState?.networkMode ?? "normal"}
            onValueChange={(value) =>
              patchDemoShareState({ networkMode: value as DemoNetworkMode })
            }
          >
            <SelectTrigger id={controlId} aria-label="Network mode">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DEMO_NETWORK_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </InspectorField>

      <label className="demo-inspector-toggle">
        <input
          type="checkbox"
          checked={shareState?.staleTelemetry ?? false}
          onChange={(event) => patchDemoShareState({ staleTelemetry: event.target.checked })}
        />
        Show stale telemetry
      </label>

      {mutations.length > 0 ? (
        <section className="demo-inspector-section" aria-live="polite">
          <strong>Simulated actions</strong>
          <ul className="demo-inspector-mutations">
            {mutations.map((mutation) => (
              <li key={mutation.at}>{mutation.summary}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="demo-inspector-section">
        <strong>Share link</strong>
        <input
          className="demo-inspector-share"
          type="text"
          readOnly
          ref={shareFieldRef}
          value={shareHref}
          aria-label="Share link"
          onFocus={(event) => event.currentTarget.select()}
        />
      </section>

      <div className="demo-inspector-actions">
        <Button
          variant="secondary"
          size="sm"
          type="button"
          onClick={() => {
            if (shareState) switchDemoScene(shareState.sceneId);
          }}
        >
          <RotateCcw size={14} aria-hidden="true" />
          Reset scene
        </Button>
        <Button variant="ghost" size="sm" type="button" onClick={copyShareLink}>
          <Copy size={14} aria-hidden="true" />
          Select link
        </Button>
      </div>
    </div>
  );
}

// Panel geometry is per-scene local state, so the storage key has to follow the
// scene and an in-flight drag must not survive the switch.
function useDemoPanelLayout(sceneId: DemoSceneId) {
  const [layout, setLayout] = useState<DemoPanelLayout>(() => readDemoPanelLayout(sceneId));
  const layoutRef = useRef(layout);
  const dragOrigin = useRef<{ x: number; y: number; layout: DemoPanelLayout } | null>(null);
  const bubbleOrigin = useRef<{ x: number; y: number; bubble: DemoBubblePoint } | null>(null);
  // A pointerup at the end of a drag must not also count as a click that expands.
  const bubbleDragged = useRef(false);

  useEffect(() => {
    const next = readDemoPanelLayout(sceneId);
    layoutRef.current = next;
    setLayout(next);
    dragOrigin.current = null;
    bubbleOrigin.current = null;
    bubbleDragged.current = false;
  }, [sceneId]);

  // Inline geometry beats the CSS fallbacks, so a stored position has to be
  // re-clamped when the window shrinks under it instead of stranding the
  // panel off-screen. The storage read already clamps, so nothing persists.
  useEffect(() => {
    const reflow = () => {
      const current = layoutRef.current;
      const clamped = clampDemoPanelLayout(current, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      if (
        clamped.x === current.x &&
        clamped.y === current.y &&
        clamped.width === current.width &&
        clamped.bubble?.x === current.bubble?.x &&
        clamped.bubble?.y === current.bubble?.y
      )
        return;
      layoutRef.current = clamped;
      setLayout(clamped);
    };
    window.addEventListener("resize", reflow);
    return () => window.removeEventListener("resize", reflow);
  }, []);

  // Dragging rewrites the view on every pointer move; only the final position
  // needs to reach localStorage.
  const commit = (next: DemoPanelLayout, persist = true) => {
    const clamped = clampDemoPanelLayout(next, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    layoutRef.current = clamped;
    setLayout(clamped);
    if (persist) persistDemoPanelLayout(sceneId, clamped);
  };

  return { layout, layoutRef, dragOrigin, bubbleOrigin, bubbleDragged, commit };
}

/**
 * Docked aside on wide screens, a floating card that can be dragged anywhere,
 * or a bottom drawer on narrow screens. Collapsing keeps a one-line bubble.
 */
export function DemoInspector({
  sceneId,
  sceneIds,
  presetId,
  presetIds,
}: {
  sceneId: DemoSceneId;
  sceneIds: DemoSceneId[];
  presetId: DemoPresetId;
  presetIds: DemoPresetId[];
}) {
  const { layout, layoutRef, dragOrigin, bubbleOrigin, bubbleDragged, commit } =
    useDemoPanelLayout(sceneId);

  const startDrag = (event: PointerEvent<HTMLElement>) => {
    dragOrigin.current = { x: event.clientX, y: event.clientY, layout };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const drag = (event: PointerEvent<HTMLElement>) => {
    const origin = dragOrigin.current;
    if (!origin) return;
    const deltaX = event.clientX - origin.x;
    const deltaY = event.clientY - origin.y;
    const startLeft =
      origin.layout.edge === "left"
        ? origin.layout.x
        : window.innerWidth - origin.layout.width - origin.layout.x;
    const nextLeft = Math.min(
      Math.max(8, startLeft + deltaX),
      Math.max(8, window.innerWidth - origin.layout.width),
    );
    const snapped = nextLeft + origin.layout.width / 2 < window.innerWidth / 2 ? "left" : "right";
    commit(
      {
        ...origin.layout,
        mode: "floating",
        edge: snapped,
        x:
          snapped === "left"
            ? nextLeft
            : Math.max(8, window.innerWidth - origin.layout.width - nextLeft),
        y: Math.max(8, origin.layout.y + deltaY),
      },
      false,
    );
  };

  const stopDrag = (event: PointerEvent<HTMLElement>) => {
    if (!dragOrigin.current) return;
    dragOrigin.current = null;
    persistDemoPanelLayout(sceneId, layoutRef.current);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const dockTo = (edge: DemoPanelEdge) => commit(dockDemoPanel(layoutRef.current, edge));

  const collapseToBubble = () => {
    const current = layoutRef.current;
    commit({
      ...current,
      collapsed: true,
      bubble: bubbleFromPanel(current, { width: window.innerWidth, height: window.innerHeight }),
    });
  };

  const expandFromBubble = () => {
    const current = layoutRef.current;
    const anchor =
      current.bubble ??
      bubbleFromPanel(current, { width: window.innerWidth, height: window.innerHeight });
    commit(
      panelFromBubble(current, anchor, { width: window.innerWidth, height: window.innerHeight }),
    );
  };

  const startBubbleDrag = (event: PointerEvent<HTMLElement>) => {
    bubbleDragged.current = false;
    const current = layoutRef.current;
    bubbleOrigin.current = {
      x: event.clientX,
      y: event.clientY,
      bubble:
        current.bubble ??
        bubbleFromPanel(current, { width: window.innerWidth, height: window.innerHeight }),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const dragBubble = (event: PointerEvent<HTMLElement>) => {
    const origin = bubbleOrigin.current;
    if (!origin) return;
    const deltaX = event.clientX - origin.x;
    const deltaY = event.clientY - origin.y;
    if (!bubbleDragged.current && Math.hypot(deltaX, deltaY) < 4) return;
    bubbleDragged.current = true;
    commit(
      {
        ...layoutRef.current,
        bubble: clampDemoBubble(
          { x: origin.bubble.x + deltaX, y: origin.bubble.y + deltaY },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      },
      false,
    );
  };

  const stopBubbleDrag = (event: PointerEvent<HTMLElement>) => {
    bubbleOrigin.current = null;
    if (bubbleDragged.current) persistDemoPanelLayout(sceneId, layoutRef.current);
    // A cancelled pointer never fires the trailing click, so the flag would
    // swallow the next intentional expansion.
    if (event.type === "pointercancel") bubbleDragged.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const onBubbleClick = () => {
    if (bubbleDragged.current) {
      bubbleDragged.current = false;
      return;
    }
    expandFromBubble();
  };

  const panelStyle: CSSProperties =
    layout.mode === "docked"
      ? // A bottom drawer is sized and pinned by CSS; inline geometry would
        // leave it a floating card anchored to a stale top coordinate.
        layout.edge === "bottom"
        ? {}
        : { width: layout.width, top: layout.y }
      : layout.edge === "left"
        ? { left: layout.x, top: layout.y, width: layout.width }
        : { right: layout.x, top: layout.y, width: layout.width };

  if (layout.collapsed) {
    const bubble =
      layout.bubble ??
      bubbleFromPanel(layout, { width: window.innerWidth, height: window.innerHeight });
    return (
      <button
        className="demo-inspector-bubble"
        type="button"
        aria-expanded={false}
        aria-label="Open demo inspector"
        data-demo-inspector-bubble=""
        style={{ left: bubble.x, top: bubble.y, right: "auto", bottom: "auto" }}
        onPointerDown={startBubbleDrag}
        onPointerMove={dragBubble}
        onPointerUp={stopBubbleDrag}
        onPointerCancel={stopBubbleDrag}
        onClick={onBubbleClick}
      >
        <Inspect size={16} aria-hidden="true" />
        Demo inspector
      </button>
    );
  }

  return (
    <div className="demo-inspector is-open" data-mode={layout.mode} data-edge={layout.edge}>
      <section
        className="demo-control-panel demo-inspector-panel"
        style={panelStyle}
        data-mode={layout.mode}
        aria-label="Demo inspector"
      >
        <DemoPanelHeader
          onPointerDown={startDrag}
          onPointerMove={drag}
          onPointerUp={stopDrag}
          onPointerCancel={stopDrag}
          onDock={() => dockTo("right")}
          onFloat={() => commit(floatDemoPanel(layoutRef.current))}
          onCollapse={collapseToBubble}
        />
        <DemoInspectorBody
          sceneId={sceneId}
          sceneIds={sceneIds}
          presetId={presetId}
          presetIds={presetIds}
        />
      </section>
    </div>
  );
}

function DemoPanelHeader({
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onDock,
  onFloat,
  onCollapse,
}: {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  onDock: () => void;
  onFloat: () => void;
  onCollapse: () => void;
}) {
  return (
    <header
      className="demo-control-header"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
    >
      <GripVertical className="demo-control-grip" size={16} aria-hidden="true" />
      <div>
        <strong>Demo inspector</strong>
        <span>Simulated data only</span>
      </div>
      <div className="demo-control-header-actions">
        <Button
          className="demo-control-close"
          variant="ghost"
          size="icon"
          type="button"
          aria-label="Dock panel right"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={onDock}
        >
          <PanelRight size={15} />
        </Button>
        <Button
          className="demo-control-close"
          variant="ghost"
          size="icon"
          type="button"
          aria-label="Float panel"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={onFloat}
        >
          <Square size={14} />
        </Button>
        <Button
          className="demo-control-close"
          variant="ghost"
          size="icon"
          type="button"
          aria-label="Collapse demo inspector"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={onCollapse}
        >
          <Minimize2 size={15} />
        </Button>
      </div>
    </header>
  );
}
