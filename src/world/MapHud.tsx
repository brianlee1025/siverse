// The minimap (bottom-left, turning with you) with turn-by-turn directions, and the full map (M): a lazy chunk
// (WalkHud). Drag to move it, scroll to zoom, click a street or pick a place to set a waypoint (WalkControls draws
// its beam), click it again or right-click to clear it.
//
// What it costs: everything is drawn on canvases (mapDraw.ts) from module state (drive.ts). The full map has two:
// the still one (land, names) is redrawn only when the view moves, the live one (route, you) only when something on
// it changes, so an open map at rest draws nothing, and the 3D view behind it stops rendering (store `mapOpen`,
// Atmosphere.tsx). The minimap is one pre-drawn picture, turned, at most 60 times a second and only while you move.
// The route is re-planned only after you've moved (nav.ts, well under 0.1 ms).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "../motion";
import { useDayPhase } from "../scene/OfficeScene";
import { useStore } from "../store";
import { drive, type Waypoint } from "./drive";
import { DARK, drawLive, drawMini, drawPin, drawStill, LIGHT, toScreen, toWorld, type Poi, type View } from "./mapDraw";
import { nextTurn, pathLength, routeTo, snapToRoad, stickTo } from "./nav";
import { isTyping, requestLook } from "./WalkHud";
import type { CityGrid } from "./cityGrid";

const RANGE_WALK = 95; // metres from the centre to the minimap's edge
const RANGE_DRIVE = 170;
const FRAME_MS = 15; // the minimap's frame limit
const ARRIVE_WALK = 6; // metres
const ARRIVE_DRIVE = 14;
const REPLAN_MS = 300;
const REPLAN_M = 1.5;
const ARRIVED_MS = 2500;
const ZOOM_MAX = 4; // css px per metre
const PANEL_W = 256; // the places card (styles.css .map-panel), kept clear when centring
const PANEL_FROM = 640; // narrower maps show it as a strip along the top
const WALK_SPEED = 2.2; // m/s, WalkControls' WALK
const DRIVE_SPEED = 12; // m/s, a relaxed average

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const fmt = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`);
const mins = (m: number, speed: number) => `${Math.max(1, Math.round(m / speed / 60))} min`;

function setWaypoint(wp: Waypoint | null) {
  drive.waypoint = wp;
  drive.route = [];
}

/** Size a canvas's backing store to its css box × devicePixelRatio; returns the css size and the ratio. */
function fit(c: HTMLCanvasElement): [number, number, number] {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = c.clientWidth;
  const h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  return [w, h, dpr];
}

interface Trip {
  label: string;
  metres: number;
  turn: { icon: string; metres: number; onto: string } | null;
}

export default function MapHud() {
  const mini = useRef<HTMLCanvasElement>(null);
  const [open, setOpen] = useState(drive.mapOpen);
  const [arrived, setArrived] = useState(false);
  const [trip, setTrip] = useState<Trip | null>(null);
  const driving = useStore((s) => s.driving);
  const pal = useDayPhase() === "night" ? DARK : LIGHT;

  const show = useCallback((next: boolean) => {
    drive.mapOpen = next;
    useStore.setState({ mapOpen: next });
    setOpen(next);
  }, []);

  // M toggles the full map, Escape closes it. Same guards as WalkHud's V.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const s = useStore.getState();
      if (s.modal || s.selectedTaskId) return;
      if (e.code === "KeyM") {
        if (!drive.grid) return; // the city is still loading
        const next = !drive.mapOpen;
        show(next);
        if (next) document.exitPointerLock?.();
        else requestLook(); // the key press is the user gesture the lock needs
      } else if (e.code === "Escape" && drive.mapOpen) show(false); // Escape released the lock: "Click to look around" takes over
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [show]);

  // Leaving walk mode unmounts this; WalkControls also resets drive.mapOpen. Keep all three in step.
  useEffect(
    () => () => {
      drive.mapOpen = false;
      useStore.setState({ mapOpen: false });
    },
    [],
  );

  // The loop: directions and arrival, and the minimap while the full map is closed.
  useEffect(() => {
    let raf = 0;
    let last = 0;
    let lastPlan = 0;
    let planned: { wp: Waypoint; x: number; z: number } | null = null;
    let shownTrip = "";
    let arrivedShown = false;
    let drawn = "";
    let range = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const grid = drive.grid;
      if (!grid || now - last < FRAME_MS) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const p = drive.player;
      const inCar = drive.active >= 0;

      const wp = drive.waypoint;
      if (wp && Math.hypot(p.x - wp.x, p.z - wp.z) < (inCar ? ARRIVE_DRIVE : ARRIVE_WALK)) {
        setWaypoint(null);
        drive.arrived = Date.now();
      } else if (wp) {
        const moved = planned?.wp !== wp || Math.hypot(p.x - planned.x, p.z - planned.z) > REPLAN_M;
        if (!drive.route.length || (moved && now - lastPlan > REPLAN_MS)) {
          lastPlan = now;
          planned = { wp, x: p.x, z: p.z };
          drive.route = stickTo(drive.route, routeTo(grid, [p.x, p.z], [wp.x, wp.z])); // empty after a new waypoint
          const metres = pathLength(drive.route);
          const t = nextTurn(drive.route);
          const next: Trip = {
            label: wp.label ?? grid.placeAt(wp.x, wp.z) ?? "Waypoint",
            metres,
            turn: t && { icon: t.right ? "↱" : "↰", metres: t.metres, onto: grid.placeAt(t.onto[0], t.onto[1]) ?? "" },
          };
          const key = `${next.label}|${fmt(metres)}|${next.turn ? next.turn.icon + fmt(next.turn.metres) + next.turn.onto : ""}`;
          if (key !== shownTrip) {
            shownTrip = key;
            setTrip(next);
          }
        }
      }
      if (!drive.waypoint && shownTrip) {
        shownTrip = "";
        setTrip(null);
      }
      const showArrived = Date.now() - drive.arrived < ARRIVED_MS;
      if (showArrived !== arrivedShown) {
        arrivedShown = showArrived;
        setArrived(showArrived);
      }
      // WalkControls' flash() notes on the speedometer carry an expiry; nothing else clears them.
      const note = inCar ? document.getElementById("drive-note") : null;
      if (note?.textContent && Date.now() > Number(note.dataset.until ?? 0)) note.textContent = "";

      const mc = mini.current;
      if (!mc || drive.mapOpen) return;
      // In a car you see further ahead.
      const want = inCar ? RANGE_DRIVE : RANGE_WALK;
      range = !range || motion.reduced || Math.abs(want - range) < 0.2 ? want : range + (want - range) * Math.min(1, dt * 4);
      const [w, , dpr] = fit(mc);
      const key = `${p.x.toFixed(2)}|${p.z.toFixed(2)}|${p.yaw.toFixed(3)}|${range.toFixed(1)}|${w}|${dpr}|${wp?.x}|${wp?.z}|${drive.route.length}|${drive.active}`;
      if (key === drawn) return;
      drawn = key;
      drawMini(mc.getContext("2d")!, grid, pal, w, dpr, range);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [pal]);

  return (
    <>
      <div className={driving ? "minimap minimap--driving" : "minimap"} aria-hidden>
        {trip && (
          <div className="minimap__nav">
            <span className="minimap__turn">{trip.turn?.icon ?? "↑"}</span>
            <span className="minimap__way">
              <b>{trip.turn ? fmt(trip.turn.metres) : fmt(trip.metres)}</b>
              <small>{trip.turn ? trip.turn.onto : trip.label}</small>
            </span>
          </div>
        )}
        <canvas ref={mini} className="minimap__canvas" />
        <kbd className="minimap__key">M</kbd>
      </div>
      {arrived && (
        <div className="map-arrived" role="status">
          🏁 Arrived
        </div>
      )}
      {open && drive.grid && (
        <FullMap
          grid={drive.grid}
          dark={pal === DARK}
          trip={trip}
          onClose={() => {
            show(false);
            requestLook();
          }}
        />
      )}
    </>
  );
}

type Motion = { cx: number; cz: number; s: number } | { s: number; px: number; py: number; x: number; z: number };

function FullMap({ grid, dark, trip, onClose }: { grid: CityGrid; dark: boolean; trip: Trip | null; onClose: () => void }) {
  const pal = dark ? DARK : LIGHT;
  const company = useStore((s) => s.snapshot?.settings.companyName) || "Your office";
  const box = useRef<HTMLDivElement>(null);
  const still = useRef<HTMLCanvasElement>(null);
  const live = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const scale = useRef<HTMLDivElement>(null);
  const view = useRef<View | null>(null);
  const target = useRef<Motion | null>(null); // where the view is easing to
  const hover = useRef<[number, number] | null>(null); // the road point under the pointer
  const dirty = useRef({ still: true, live: true });
  const [here] = useState(() => grid.placeAt(drive.player.x, drive.player.z) ?? company);

  const { places, pois } = useMemo(() => {
    const { x: px, z: pz } = drive.player;
    const far = (x: number, z: number) => Math.hypot(x - px, z - pz);
    const o = grid.office;
    const parks = grid.blocks
      .filter((b) => b.kind === "park" && b.z1 - b.z0 < 400) // not the promenade
      .map((b) => ({ x: (b.x0 + b.x1) / 2, z: (b.z0 + b.z1) / 2 }))
      .sort((a, b) => far(a.x, a.z) - far(b.x, b.z));
    const car = drive.cars.filter((_, i) => i !== drive.active).sort((a, b) => far(a.x, a.z) - far(b.x, b.z))[0];
    const dock = { x: grid.water.x + 8, z: clamp(pz, grid.walk.z0, grid.walk.z1) };
    const all = [
      { id: "office", icon: "🏢", name: company, x: o.door[0], z: o.door[1] },
      ...(car ? [{ id: "car", icon: "🚗", name: "Nearest car", x: car.x, z: car.z }] : []),
      ...(parks[0] ? [{ id: "park", icon: "🌳", name: "Nearest park", ...parks[0] }] : []),
      { id: "tower", icon: "🏙️", name: "Landmark tower", x: grid.landmark.x, z: grid.landmark.z },
      { id: "water", icon: "🌊", name: "Waterfront", ...dock },
    ];
    const pois: Poi[] = [
      { icon: "🏢", name: company, above: true, x: (o.x0 + o.x1) / 2, z: (o.z0 + o.z1) / 2 },
      { icon: "🏙️", name: "Landmark tower", ...grid.landmark },
      ...parks.map((p) => ({ icon: "🌳", name: "Park", tone: "park" as const, ...p })),
      { icon: "🌊", name: "Waterfront", tone: "water" as const, x: grid.water.x, z: (grid.extent.z0 + grid.extent.z1) / 2 },
    ];
    return { places: all.map((p) => ({ ...p, metres: far(p.x, p.z) })), pois };
  }, [grid, company]);

  /** Where the free part of the map is centred, and the smallest zoom (the whole city). */
  const frame = useCallback(() => {
    const w = box.current?.clientWidth ?? 800;
    const h = box.current?.clientHeight ?? 600;
    const wide = w >= PANEL_FROM;
    const left = wide ? PANEL_W + 24 : 0;
    const top = wide ? 0 : 140;
    const e = grid.extent;
    const min = Math.min((w - left - 32) / (e.x1 - e.x0), (h - top - 32) / (e.z1 - e.z0));
    return { w, h, ox: (left + w) / 2, oy: (top + h) / 2, freeW: w - left, freeH: h - top, min };
  }, [grid]);

  const hold = useCallback(
    (v: View) => {
      // The city can't be dragged out of sight.
      const e = grid.extent;
      v.s = clamp(v.s, frame().min, ZOOM_MAX);
      v.cx = clamp(v.cx, e.x0, e.x1);
      v.cz = clamp(v.cz, e.z0, e.z1);
    },
    [grid, frame],
  );

  const moveTo = useCallback((m: Motion) => void (target.current = m), []);
  const zoomBy = useCallback(
    (f: number, px?: number, py?: number) => {
      const v = view.current;
      if (!v) return;
      const [ax, ay] = [px ?? v.ox, py ?? v.oy];
      const [x, z] = toWorld(v, ax, ay);
      const from = target.current ? target.current.s : v.s; // quick notches add up
      moveTo({ s: clamp(from * f, frame().min, ZOOM_MAX), px: ax, py: ay, x, z });
    },
    [frame, moveTo],
  );
  const centre = useCallback(() => moveTo({ cx: drive.player.x, cz: drive.player.z, s: Math.max(view.current?.s ?? 0, 1.2) }), [moveTo]);
  const whole = useCallback(() => {
    const e = grid.extent;
    moveTo({ cx: (e.x0 + e.x1) / 2, cz: (e.z0 + e.z1) / 2, s: frame().min });
  }, [grid, frame, moveTo]);
  /** You and the waypoint, both in sight. */
  const showTrip = useCallback(
    (wp: Waypoint) => {
      const f = frame();
      const p = drive.player;
      const s = Math.min((f.freeW - 140) / Math.max(1, Math.abs(p.x - wp.x)), (f.freeH - 220) / Math.max(1, Math.abs(p.z - wp.z)), 1.6);
      moveTo({ cx: (p.x + wp.x) / 2, cz: (p.z + wp.z) / 2, s: Math.max(s, f.min) });
    },
    [frame, moveTo],
  );

  // First view: you, close enough to read the streets; or the trip, if there is one.
  useEffect(() => {
    const f = frame();
    view.current = { cx: drive.player.x, cz: drive.player.z, s: Math.max(f.min, 0.95), ox: f.ox, oy: f.oy };
    hold(view.current);
    if (drive.waypoint) {
      showTrip(drive.waypoint);
      const t = target.current;
      if (t && "cx" in t) Object.assign(view.current, t);
      target.current = null;
    }
    const seen = new ResizeObserver(() => {
      const v = view.current;
      if (!v) return;
      const g = frame();
      v.ox = g.ox;
      v.oy = g.oy;
      hold(v);
      dirty.current = { still: true, live: true };
    });
    seen.observe(box.current!);
    return () => seen.disconnect();
  }, [frame, hold, showTrip]);

  // The loop: ease the view, then redraw only the layer that changed.
  useEffect(() => {
    dirty.current = { still: true, live: true };
    let raf = 0;
    let last = performance.now();
    let drawn = "";
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const v = view.current;
      if (!v || !still.current || !live.current) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t = target.current;
      if (t) {
        const k = motion.reduced ? 1 : 1 - Math.exp(-dt * 14);
        const end = Math.abs(Math.log(t.s / v.s)) < 0.002 && (!("cx" in t) || Math.hypot(t.cx - v.cx, t.cz - v.cz) * v.s < 0.3);
        v.s = end ? t.s : v.s * (t.s / v.s) ** k;
        if ("cx" in t) {
          v.cx = end ? t.cx : v.cx + (t.cx - v.cx) * k;
          v.cz = end ? t.cz : v.cz + (t.cz - v.cz) * k;
        } else {
          // Keep the point under the pointer where it is.
          v.cx = t.x - (t.px - v.ox) / v.s;
          v.cz = t.z - (t.py - v.oy) / v.s;
        }
        hold(v);
        if (end) target.current = null;
        dirty.current.still = true;
      }
      if (dirty.current.still) {
        dirty.current.still = false;
        dirty.current.live = true;
        const [w, h, dpr] = fit(still.current);
        drawStill(still.current.getContext("2d")!, grid, pal, v, w, h, dpr, pois);
        if (scale.current) {
          const metres = [20, 50, 100, 200, 500, 1000].find((m) => m * v.s >= 60) ?? 1000;
          scale.current.style.width = `${metres * v.s}px`;
          scale.current.textContent = metres >= 1000 ? "1 km" : `${metres} m`;
        }
      }
      const p = drive.player;
      const wp = drive.waypoint;
      const key = `${p.x.toFixed(1)}|${p.z.toFixed(1)}|${p.yaw.toFixed(2)}|${wp?.x}|${wp?.z}|${drive.route.length}|${drive.route[1]}`;
      if (!dirty.current.live && key === drawn) return;
      dirty.current.live = false;
      drawn = key;
      const [w, h, dpr] = fit(live.current);
      const ctx = live.current.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.setTransform(dpr * v.s, 0, 0, dpr * v.s, dpr * (v.ox - v.cx * v.s), dpr * (v.oy - v.cz * v.s));
      drawLive(ctx, 1 / v.s, pal);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (hover.current) {
        const [x, y] = toScreen(v, ...hover.current);
        ctx.beginPath();
        ctx.arc(x, y, 6, 0, Math.PI * 2);
        ctx.fillStyle = `${pal.pin}40`;
        ctx.fill();
        ctx.strokeStyle = pal.pin;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      if (wp) {
        ctx.translate(...toScreen(v, wp.x, wp.z));
        ctx.scale(1.15, 1.15);
        drawPin(ctx, pal.pin);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [grid, pal, pois, hold]);

  // Wheel (a native listener: React's can't stop the page from scrolling) and keys.
  useEffect(() => {
    const c = live.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      const lines = e.deltaMode === 1 ? 32 : 1;
      zoomBy(Math.exp(clamp(-e.deltaY * lines, -240, 240) * 0.0022), e.clientX - r.left, e.clientY - r.top);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const v = view.current;
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (step && v) {
        const t = target.current;
        const from = t && "cx" in t ? t : v;
        moveTo({ cx: from.cx + (step[0] * 120) / v.s, cz: from.cz + (step[1] * 120) / v.s, s: v.s });
      } else if (e.key === "+" || e.key === "=") zoomBy(1.5);
      else if (e.key === "-") zoomBy(1 / 1.5);
      else if (e.key === "0") whole();
      else return;
      e.preventDefault();
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKey);
    return () => {
      c.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey);
    };
  }, [zoomBy, moveTo, whole]);

  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const at = (e: React.PointerEvent | React.MouseEvent): [number, number] => {
    const r = live.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const setHover = (p: [number, number] | null, px = 0, py = 0) => {
    hover.current = p;
    dirty.current.live = true;
    const el = tip.current;
    if (!el) return;
    el.hidden = !p;
    if (!p) return;
    el.textContent = grid.placeAt(...p) ?? "";
    el.style.transform = `translate(${px}px, ${py}px) translate(-50%, calc(-100% - 14px))`;
  };
  const onMove = (e: React.PointerEvent) => {
    const v = view.current;
    if (!v) return;
    const [px, py] = at(e);
    const d = drag.current;
    if (d) {
      if (!d.moved && Math.hypot(px - d.x, py - d.y) < 4) return;
      if (!d.moved) setHover(null);
      target.current = null;
      v.cx -= (px - d.x) / v.s;
      v.cz -= (py - d.y) / v.s;
      hold(v);
      drag.current = { x: px, y: py, moved: true };
      dirty.current.still = true;
      return;
    }
    const road = snapToRoad(grid, ...toWorld(v, px, py));
    setHover(road, ...toScreen(v, ...road));
  };
  /** A click: a waypoint on the nearest road, or clear the one under the pointer. */
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    const v = view.current;
    if (!d || d.moved || !v || e.button !== 0) return;
    const [px, py] = at(e);
    const wp = drive.waypoint;
    if (wp) {
      const [x, y] = toScreen(v, wp.x, wp.z);
      if (Math.abs(px - x) < 13 && py > y - 36 && py < y + 8) return setWaypoint(null);
    }
    const [x, z] = snapToRoad(grid, ...toWorld(v, px, py));
    setWaypoint({ x, z });
  };
  const go = (p: (typeof places)[number]) => {
    const [x, z] = snapToRoad(grid, p.x, p.z);
    const wp = { x, z, label: p.name };
    setWaypoint(wp);
    showTrip(wp);
  };

  return (
    <div ref={box} className={dark ? "map-full map-full--dark" : "map-full"} role="dialog" aria-label="City map">
      <canvas ref={still} className="map-full__canvas" />
      <canvas
        ref={live}
        className="map-full__canvas map-full__canvas--live"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const [x, y] = at(e);
          drag.current = { x, y, moved: false };
        }}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => (drag.current = null)}
        onPointerLeave={() => setHover(null)}
        onContextMenu={(e) => {
          e.preventDefault();
          setWaypoint(null);
        }}
      />
      <div ref={tip} className="map-tip" hidden />

      <section className="map-panel">
        <header className="map-panel__head">
          <strong>City map</strong>
          <span>📍 {here}</span>
        </header>
        <div className="map-places">
          {places.map((p) => (
            <button key={p.id} className="map-place" aria-pressed={trip?.label === p.name} onClick={() => go(p)}>
              <span className="map-place__icon" aria-hidden>
                {p.icon}
              </span>
              <span className="map-place__name">{p.name}</span>
              <span className="map-place__far">{fmt(p.metres)}</span>
            </button>
          ))}
        </div>
      </section>

      <button className="map-round map-close" onClick={onClose} aria-label="Close the map" title="Close (M or Esc)">
        ✕
      </button>
      <div className="map-zoom">
        <button className="map-round" onClick={centre} aria-label="Show where I am" title="Show where I am">
          ➤
        </button>
        <div className="map-zoom__pair">
          <button onClick={() => zoomBy(1.6)} aria-label="Zoom in" title="Zoom in (+)">
            +
          </button>
          <button onClick={() => zoomBy(1 / 1.6)} aria-label="Zoom out" title="Zoom out (−)">
            −
          </button>
        </div>
        <button className="map-round" onClick={whole} aria-label="Show the whole city" title="Whole city (0)">
          ⛶
        </button>
      </div>
      <div ref={scale} className="map-scale" aria-hidden />

      {trip ? (
        <div className="map-trip" role="status">
          <span className="map-trip__pin" aria-hidden />
          <span className="map-trip__to">
            <strong>{trip.label}</strong>
            <span>
              {fmt(trip.metres)} · 🚶 {mins(trip.metres, WALK_SPEED)} · 🚗 {mins(trip.metres, DRIVE_SPEED)}
            </span>
          </span>
          <button className="btn btn--sm" onClick={() => setWaypoint(null)}>
            Clear
          </button>
          <button className="btn btn--sm btn--primary" onClick={onClose}>
            Go
          </button>
        </div>
      ) : (
        <div className="map-hint">Click a street to go there · drag to move · scroll to zoom</div>
      )}
    </div>
  );
}
