import { lazy, Suspense, useEffect, useState } from "react";
import { splitFloors } from "../layout";
import { useStore } from "../store";

// GTA round (2026-11-29): the minimap and the full map (M), a lazy chunk: loaded on the first walk, never in
// office view, so the main bundle only grows by this line and the speedometer's markup.
const MapHud = lazy(() => import("./MapHud"));

// Roadmap step 2a-ii: the walk-mode buttons and hints, over the scene (DOM, not 3D). Static, not lazy:
// it must catch V before the WalkControls chunk has loaded. The walking itself is in WalkControls.tsx.

/** The stop switch: false hides the 🚶 button and ignores ?view=walk (App.tsx). */
export const WALK_ENABLED = true;

/** Walk mode needs a mouse (touch waits for the mobile round); ?view=walk checks this too. */
export const canWalk = () => WALK_ENABLED && typeof matchMedia === "function" && matchMedia("(any-pointer: fine)").matches;

/** Keys typed into a field are the boss's text, never walking or V. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
}

/** Hovering or focusing 🚶 loads the walk chunk early (the same chunk as OfficeScene's lazy()), so the first
 * click shows no blank Suspense frame. V doesn't: it's instant intent. */
let walkChunk: Promise<unknown> | null = null;
const prefetchWalk = () => {
  walkChunk ??= import("./WalkControls").catch(() => (walkChunk = null)); // a failed fetch can try again
};

const sceneCanvas = () => document.querySelector<HTMLCanvasElement>(".scene-canvas canvas");

/** Pointer lock, raw mouse movement where supported (no OS acceleration), plain lock where not. */
export function requestLook() {
  const canvas = sceneCanvas();
  if (!canvas) return;
  try {
    const p = canvas.requestPointerLock({ unadjustedMovement: true } as never) as unknown as Promise<void> | undefined;
    p?.catch?.(() => canvas.requestPointerLock());
  } catch {
    canvas.requestPointerLock();
  }
}

export function WalkHud() {
  const walking = useStore((s) => s.viewMode === "walk");
  const setViewMode = useStore((s) => s.setViewMode);
  const note = useStore((s) => s.walkNote);
  const place = useStore((s) => s.walkPlace); // round 13: the street you stand on (WalkControls)
  // The raw snapshot: what the sticky toast and the manager count. Round 15 (R4): one string naming the other floors
  // the asks are on, so zustand compares by value. An ask from outside the floors (a Claude Code project) adds no floor.
  const askLine = useStore((s) => {
    const tasks = s.snapshot?.tasks.filter((t) => t.approval) ?? [];
    if (!tasks.length) return "";
    const floorOf = new Map<string, number>();
    splitFloors(s.snapshot?.departments ?? []).forEach((ds, f) => ds.forEach((d) => floorOf.set(d.id, f)));
    const away = new Set<number>();
    for (const t of tasks) {
      const f = floorOf.get(t.departmentId);
      if (f !== undefined && f !== s.floor) away.add(f);
    }
    const where = away.size ? ` · floor ${[...away].sort((a, b) => a - b).map((f) => f + 1).join(", ")} · take the lift` : " · click the toast";
    return `✋ ${tasks.length} need${tasks.length === 1 ? "s" : ""} your OK${where}`;
  });
  const inLift = useStore((s) => s.walkTarget?.kind === "lift");
  // R6: what E would use where you stand (WalkControls writes it on a change). A gone department shows nothing.
  // Round 10: no prompt while a window or task card is open (E is ignored then, WalkControls).
  const use = useStore((s) => {
    if (s.modal || s.selectedTaskId) return null;
    const t = s.walkTarget;
    if (!t) return null;
    if (t.kind === "desk") return "Sit down · office view";
    if (t.kind === "car") return "Get in"; // GTA round
    if (t.kind === "lift") return null; // the lift has its own panel (Floors.tsx)
    const name = s.snapshot?.departments.find((d) => d.id === t.id)?.name;
    if (!name) return null;
    // Round 14 (R8): the team's state, from the same snapshot as the ✋ line. Still one string, so zustand
    // only re-renders when it changes.
    let working = 0;
    let asks = 0;
    for (const task of s.snapshot?.tasks ?? []) {
      if (task.departmentId !== t.id) continue;
      if (task.status === "working") working++;
      if (task.approval) asks++;
    }
    return `Open ${name}${working ? ` · ${working} working` : ""}${asks ? ` · ✋ ${asks}` : ""}`;
  });
  const driving = useStore((s) => s.driving);
  const outside = useStore((s) => s.walkOutside); // round 15 (R6): "🏢 Back inside" while walking out of the building
  const cityView = useStore((s) => s.cityView);
  const goHome = useStore((s) => s.goHome);
  const home = cityView && !walking && (
    <button className="btn btn--sm home-btn" onClick={goHome} title="Bring the camera back to your office">
      🏢 Back to the office
    </button>
  );
  const [locked, setLocked] = useState(false);
  const [allowed] = useState(canWalk);

  // V toggles the view. Never while typing, with a modifier (Ctrl+V pastes), on a held key or with a window open.
  useEffect(() => {
    if (!allowed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyV" || e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const { modal, viewMode } = useStore.getState();
      if (modal) return;
      if (viewMode === "walk") document.exitPointerLock?.();
      setViewMode(viewMode === "walk" ? "office" : "walk");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allowed, setViewMode]);

  useEffect(() => {
    const onChange = () => {
      const now = document.pointerLockElement === sceneCanvas();
      setLocked(now);
      // A refused raw-mouse lock can fire an error before the plain fallback works: the lock wins.
      if (now && useStore.getState().walkNote) useStore.setState({ walkNote: null });
    };
    const onError = () => useStore.setState({ walkNote: "Mouse look isn't available here · drag to look, or ← → to turn" });
    document.addEventListener("pointerlockchange", onChange);
    document.addEventListener("pointerlockerror", onError);
    return () => {
      document.removeEventListener("pointerlockchange", onChange);
      document.removeEventListener("pointerlockerror", onError);
    };
  }, []);

  if (!allowed) return home || null; // touch has no walk mode, but it can zoom out
  if (!walking)
    return (
      <>
        <button
          className="btn btn--sm walk-btn"
          onClick={() => setViewMode("walk")}
          onPointerEnter={prefetchWalk}
          onFocus={prefetchWalk}
          title="Walk around (V)"
        >
          🚶 Walk <kbd className="walk-btn__key">V</kbd>
        </button>
        {home}
      </>
    );
  return (
    <>
      {/* With the lock refused (note set), there's no layer: the canvas takes drags instead (WalkControls). */}
      {!locked && !note && (
        <button className="walk-lock" onClick={requestLook}>
          <span>Click to look around</span>
          <small>V or ⬅ Office view to leave</small>
        </button>
      )}
      {locked && <div className="walk-dot" aria-hidden />}
      {/* In a car, E gets out first, so the button waits until you're on foot. */}
      {outside && !driving && (
        <button
          className="btn btn--sm home-btn"
          onClick={() => {
            useStore.setState({ walkTo: { door: true } });
            requestLook(); // still inside the click: pointer lock needs this user gesture
          }}
          title="Back inside, just in from the front door"
        >
          🏢 Back inside
        </button>
      )}
      <button
        className="btn btn--sm walk-btn"
        onClick={() => {
          document.exitPointerLock?.();
          setViewMode("office");
        }}
        title="Back to the office view (V)"
      >
        ⬅ Office view
      </button>
      {/* Fades 6 s into each lock (the key restarts the animation); shown in full while unlocked. */}
      <div key={`${locked ? "l" : "u"}${driving ? "d" : ""}${inLift ? "l" : ""}`} className={locked ? "walk-hint walk-hint--fade" : "walk-hint"}>
        {driving
          ? "W/↑ gas · S/↓ brake, reverse · A D steer · Space handbrake · C camera · E get out · M map · V back"
          : inLift
            ? "1–9 floor · E mouse · WASD step out · V back"
            : "WASD move · Shift run · mouse look · ← → turn · E use · M map · R desk · V back"}
      </div>
      {/* Just under the centre dot: the toasts (fixed, bottom-centre) would cover it lower down. */}
      {use && !driving && (
        <div className="walk-use" role="status">
          <kbd>E</kbd> {use}
        </div>
      )}
      {/* GTA round: the speedometer. WalkControls writes the number and gear straight into these (no re-render). */}
      {driving && (
        <div className="drive-hud" aria-hidden>
          <span id="drive-speed" className="drive-hud__speed">
            0
          </span>
          <small>km/h</small>
          <span id="drive-gear" className="drive-hud__gear">
            N
          </span>
          <span id="drive-note" className="drive-hud__note" />
        </div>
      )}
      <Suspense fallback={null}>
        <MapHud />
      </Suspense>
      {note && <div className="walk-note">{note}</div>}
      {place && (
        <div className="walk-place" role="status">
          📍 {place}
        </div>
      )}
      {/* Not a button: the toast stays the one place to answer. */}
      {askLine && (
        <div className="walk-ask" role="status">
          {askLine}
        </div>
      )}
    </>
  );
}
