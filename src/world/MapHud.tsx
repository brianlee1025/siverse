// GTA round (2026-11-29): the minimap (bottom-left, turning with you) and the full map (M), a lazy chunk
// (WalkHud). Everything is drawn on canvases from module state (drive.ts), in a requestAnimationFrame loop
// of its own: no store writes, no re-render per frame. Click the full map to set a waypoint (snapped to the
// nearest road; WalkControls draws its beam), click it again or right-click to clear it. The GPS route is
// re-planned a few times a second (nav.ts, well under 0.1 ms), and the waypoint clears itself on arrival.

import { useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { drive } from "./drive";
import { pathLength, routeTo, snapToRoad } from "./nav";
import { isTyping, requestLook } from "./WalkHud";
import type { BlockKind, CityGrid } from "./cityGrid";

const MINI_RANGE = 130; // metres from the centre to the minimap's edge
const ARRIVE_WALK = 6; // metres
const ARRIVE_DRIVE = 14;
const REPLAN_MS = 350;
const ARRIVED_MS = 2500;

const COL = {
  ground: "#2b2f36",
  water: "#1d3a52",
  road: "#4a505a",
  route: "#8fd0ff",
  waypoint: "#ffcf33",
  player: "#ffffff",
  car: "#e3e3df",
} as const;
const BLOCK: Record<BlockKind, string> = {
  office: "#c98b3a",
  block: "#6b7280",
  park: "#3f7a4a",
  ring: "#59606b",
  tower: "#7c8596",
};

/** The static layer (water, roads, blocks), pre-drawn once per grid at PX px per metre. */
interface Base {
  grid: CityGrid;
  canvas: HTMLCanvasElement;
  px: number;
  x0: number;
  z0: number;
}
let base: Base | null = null;

function baseFor(grid: CityGrid): Base {
  if (base?.grid === grid) return base;
  const e = grid.extent;
  const pad = 40;
  const x0 = e.x0 - pad;
  const z0 = e.z0 - pad;
  const w = e.x1 - e.x0 + pad * 2;
  const h = e.z1 - e.z0 + pad * 2;
  const px = Math.min(3, 2048 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(w * px);
  canvas.height = Math.ceil(h * px);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(px, px);
  ctx.translate(-x0, -z0);
  ctx.fillStyle = COL.ground;
  ctx.fillRect(x0, z0, w, h);
  if (grid.water && grid.water.x > x0) {
    ctx.fillStyle = COL.water;
    ctx.fillRect(x0, z0, grid.water.x - x0, h);
  }
  ctx.fillStyle = COL.road;
  for (const a of grid.roads.avenues) ctx.fillRect(a.x0, e.z0, a.x1 - a.x0, e.z1 - e.z0);
  for (const s of grid.roads.streets) ctx.fillRect(e.x0, s.z0, e.x1 - e.x0, s.z1 - s.z0);
  for (const b of grid.blocks) {
    ctx.fillStyle = BLOCK[b.kind] ?? BLOCK.block;
    ctx.fillRect(b.x0, b.z0, b.x1 - b.x0, b.z1 - b.z0);
  }
  base = { grid, canvas, px, x0, z0 };
  return base;
}

/** Draw the dynamic layer in world units (the caller has set the transform). `u` = metres per css px. */
function drawLive(ctx: CanvasRenderingContext2D, u: number, yawUp: number | null) {
  // The route.
  const r = drive.route;
  if (r.length > 1) {
    ctx.strokeStyle = COL.route;
    ctx.lineWidth = 4 * u;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(r[0][0], r[0][1]);
    for (let k = 1; k < r.length; k++) ctx.lineTo(r[k][0], r[k][1]);
    ctx.stroke();
  }
  // The other drivable cars (the one you're in is the player arrow).
  ctx.fillStyle = COL.car;
  drive.cars.forEach((c, i) => {
    if (i === drive.active) return;
    ctx.beginPath();
    ctx.arc(c.x, c.z, 3 * u, 0, Math.PI * 2);
    ctx.fill();
  });
  // The waypoint: a pin that stays upright on the turning minimap.
  const wp = drive.waypoint;
  if (wp) {
    ctx.save();
    ctx.translate(wp.x, wp.z);
    if (yawUp !== null) ctx.rotate(-yawUp);
    ctx.scale(u, u);
    ctx.fillStyle = COL.waypoint;
    ctx.strokeStyle = "rgba(0,0,0,0.6)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-6, -11);
    ctx.arc(0, -13, 6, Math.PI * 0.83, Math.PI * 0.17);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  // The player: an arrow along forward = (−sin yaw, −cos yaw), i.e. "up" rotated by −yaw.
  const p = drive.player;
  ctx.save();
  ctx.translate(p.x, p.z);
  ctx.rotate(-p.yaw);
  ctx.scale(u, u);
  ctx.fillStyle = COL.player;
  ctx.strokeStyle = "rgba(0,0,0,0.7)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, -9);
  ctx.lineTo(6.5, 7);
  ctx.lineTo(0, 3.5);
  ctx.lineTo(-6.5, 7);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** Size a canvas's backing store to its css box × devicePixelRatio; returns the css size. */
function fit(c: HTMLCanvasElement): [number, number] {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = c.clientWidth;
  const h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  return [w, h];
}

/** The full map's view: world point (x, z) ↔ css px. Fits the drawn city into the canvas. */
function fullView(grid: CityGrid, w: number, h: number) {
  const e = grid.extent;
  const pad = 30;
  const ww = e.x1 - e.x0 + pad * 2;
  const wh = e.z1 - e.z0 + pad * 2;
  const s = Math.min(w / ww, h / wh); // css px per metre
  const ox = (w - ww * s) / 2 - (e.x0 - pad) * s;
  const oz = (h - wh * s) / 2 - (e.z0 - pad) * s;
  return { s, ox, oz };
}

const fmt = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m / 10) * 10} m`);

export default function MapHud() {
  const mini = useRef<HTMLCanvasElement>(null);
  const full = useRef<HTMLCanvasElement>(null);
  const dist = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(drive.mapOpen);
  const [arrived, setArrived] = useState(false);
  const driving = useStore((s) => s.driving);

  // M toggles the full map, Escape closes it. Same guards as WalkHud's V.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      const s = useStore.getState();
      if (s.modal || s.selectedTaskId) return;
      if (e.code === "KeyM") {
        const next = !drive.mapOpen;
        drive.mapOpen = next;
        setOpen(next);
        if (next) document.exitPointerLock?.();
        else requestLook(); // the key press is the user gesture the lock needs
      } else if (e.code === "Escape" && drive.mapOpen) {
        // Escape already released the lock: no re-lock, the "Click to look around" layer takes over.
        drive.mapOpen = false;
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Leaving walk mode unmounts this; WalkControls also resets drive.mapOpen. Keep both in step.
  useEffect(() => () => void (drive.mapOpen = false), []);

  // The draw loop: the minimap every frame, the full map while open, the route a few times a second.
  useEffect(() => {
    let raf = 0;
    let lastPlan = 0;
    let arrivedShown = false;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const grid = drive.grid;
      if (!grid) return;
      const b = baseFor(grid);
      const p = drive.player;

      // GPS: re-plan, then check arrival.
      const wp = drive.waypoint;
      if (wp) {
        if (now - lastPlan > REPLAN_MS || !drive.route.length) {
          lastPlan = now;
          drive.route = routeTo(grid, [p.x, p.z], [wp.x, wp.z]);
        }
        const near = Math.hypot(p.x - wp.x, p.z - wp.z) < (drive.active >= 0 ? ARRIVE_DRIVE : ARRIVE_WALK);
        if (near) {
          drive.waypoint = null;
          drive.route = [];
          drive.arrived = Date.now();
        }
      } else if (drive.route.length) drive.route = [];
      const showArrived = Date.now() - drive.arrived < ARRIVED_MS;
      if (showArrived !== arrivedShown) {
        arrivedShown = showArrived;
        setArrived(showArrived);
      }
      // WalkControls' flash() notes on the speedometer carry an expiry; nothing else clears them.
      const note = document.getElementById("drive-note");
      if (note?.textContent && Date.now() > Number(note.dataset.until ?? 0)) note.textContent = "";
      if (dist.current) {
        const txt = drive.route.length > 1 ? fmt(pathLength(drive.route)) : "";
        if (dist.current.textContent !== txt) dist.current.textContent = txt;
      }

      // The minimap: centred on you, forward up (rotate by yaw: see drawLive's arrow).
      const mc = mini.current;
      if (mc) {
        const [w, h] = fit(mc);
        const ctx = mc.getContext("2d")!;
        const dpr = mc.width / w;
        const s = w / 2 / MINI_RANGE; // css px per metre
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, mc.width, mc.height);
        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, w / 2, 0, Math.PI * 2);
        ctx.clip();
        ctx.fillStyle = COL.ground;
        ctx.fillRect(0, 0, w, h);
        ctx.translate(w / 2, h / 2);
        ctx.rotate(p.yaw);
        ctx.scale(s, s);
        ctx.translate(-p.x, -p.z);
        ctx.drawImage(b.canvas, b.x0, b.z0, b.canvas.width / b.px, b.canvas.height / b.px);
        drawLive(ctx, 1 / s, p.yaw);
        ctx.restore();
        // North: where −z points after the turn.
        const nx = w / 2 + Math.sin(-p.yaw) * (w / 2 - 11) * -1;
        const nz = h / 2 - Math.cos(-p.yaw) * (h / 2 - 11);
        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.fillStyle = "rgba(35,38,45,0.9)";
        ctx.beginPath();
        ctx.arc(nx, nz, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.font = "600 10px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("N", nx, nz + 0.5);
        ctx.restore();
      }

      // The full map: north up, the whole city.
      const fc = full.current;
      if (fc && drive.mapOpen) {
        const [w, h] = fit(fc);
        const ctx = fc.getContext("2d")!;
        const dpr = fc.width / w;
        const v = fullView(grid, w, h);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.fillStyle = COL.ground;
        ctx.fillRect(0, 0, fc.width, fc.height);
        ctx.setTransform(dpr * v.s, 0, 0, dpr * v.s, dpr * v.ox, dpr * v.oz);
        ctx.drawImage(b.canvas, b.x0, b.z0, b.canvas.width / b.px, b.canvas.height / b.px);
        drawLive(ctx, 1.4 / v.s, null);
        // Avenue and street names along the edges.
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.font = "11px system-ui, sans-serif";
        ctx.fillStyle = "rgba(255,255,255,0.75)";
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        // Skip a name that would run into the last one drawn (a narrow window).
        let right = -Infinity;
        for (const a of grid.roads.avenues) {
          const x = v.ox + ((a.x0 + a.x1) / 2) * v.s;
          const half = ctx.measureText(a.name).width / 2;
          if (x - half < right + 6) continue;
          ctx.fillText(a.name, x, 6);
          right = x + half;
        }
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        let bottom = -Infinity;
        for (const st of grid.roads.streets) {
          const z = v.oz + ((st.z0 + st.z1) / 2) * v.s;
          if (z - 6 < bottom + 2) continue;
          ctx.fillText(st.name, 6, z);
          bottom = z + 6;
        }
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  /** A click on the full map: a waypoint on the nearest road, or clear the one under the pointer. */
  const onMapClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const grid = drive.grid;
    const c = full.current;
    if (!grid || !c) return;
    const r = c.getBoundingClientRect();
    const v = fullView(grid, r.width, r.height);
    const x = (e.clientX - r.left - v.ox) / v.s;
    const z = (e.clientY - r.top - v.oz) / v.s;
    const wp = drive.waypoint;
    if (wp && Math.hypot(wp.x - x, wp.z - z) * v.s < 14) {
      drive.waypoint = null;
      drive.route = [];
      return;
    }
    const [sx, sz] = snapToRoad(grid, x, z);
    drive.waypoint = { x: sx, z: sz };
    drive.route = [];
  };
  const onMapContext = (e: React.MouseEvent) => {
    e.preventDefault();
    drive.waypoint = null;
    drive.route = [];
  };

  const close = () => {
    drive.mapOpen = false;
    setOpen(false);
    requestLook();
  };

  return (
    <>
      <div className={driving ? "minimap minimap--driving" : "minimap"} aria-hidden>
        <canvas ref={mini} className="minimap__canvas" />
        <span ref={dist} className="minimap__dist" />
        <kbd className="minimap__key">M</kbd>
      </div>
      {arrived && (
        <div className="map-arrived" role="status">
          🏁 Arrived
        </div>
      )}
      {open && (
        <div className="map-full" role="dialog" aria-label="City map">
          <canvas ref={full} className="map-full__canvas" onClick={onMapClick} onContextMenu={onMapContext} />
          <div className="map-full__bar">
            <span>Click a street to set a waypoint · click it again or right-click to clear · M or Esc to close</span>
            <button className="btn btn--sm" onClick={close}>
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}
