// The city map's look: palettes, the still layer (land, roads, buildings, names) and the live one (route, pins,
// cars, you). No React. The city's shapes are gathered into a few Path2D objects once per grid, so redrawing the
// still layer is about a dozen fills however many buildings there are, sharp at every zoom.

import { CAR, drive } from "./drive";
import type { CityGrid } from "./cityGrid";

export interface Palette {
  ground: string;
  water: string;
  shore: string;
  road: string;
  casing: string;
  block: string;
  ring: string;
  park: string;
  tree: string;
  buildings: [string, string, string, string]; // low to tall
  shadow: string;
  office: string;
  officeEdge: string;
  text: string;
  halo: string;
  waterText: string;
  parkText: string;
  route: string;
  routeEdge: string;
  you: string;
  pin: string;
  chip: string;
}
export const LIGHT: Palette = {
  ground: "#ece5d8",
  water: "#a7cfe6",
  shore: "#8dbcd8",
  road: "#ffffff",
  casing: "#d8cebd",
  block: "#ebe4d7",
  ring: "#e6dfd2",
  park: "#c3dfae",
  tree: "#9cc584",
  buildings: ["#dcd2c1", "#d0c4b0", "#c3b59e", "#b5a58c"],
  shadow: "rgba(84, 62, 30, 0.16)",
  office: "#f4a259",
  officeEdge: "#d9771f",
  text: "#525866",
  halo: "rgba(255, 255, 255, 0.92)",
  waterText: "#3f7fa3",
  parkText: "#437a34",
  route: "#3b5bdb",
  routeEdge: "#ffffff",
  you: "#3b5bdb",
  pin: "#e03131",
  chip: "#fffdf9",
};
export const DARK: Palette = {
  ground: "#1c212c",
  water: "#17364d",
  shore: "#22506e",
  road: "#475064",
  casing: "#141821",
  block: "#272d3a",
  ring: "#222733",
  park: "#264a33",
  tree: "#34653f",
  buildings: ["#353d4e", "#3f485b", "#4a556a", "#58647b"],
  shadow: "rgba(0, 0, 0, 0.35)",
  office: "#e8964a",
  officeEdge: "#ffc68a",
  text: "#d3d9e6",
  halo: "rgba(22, 26, 35, 0.9)",
  waterText: "#79b7da",
  parkText: "#93cf97",
  route: "#84a7ff",
  routeEdge: "#10141d",
  you: "#4c6ef5",
  pin: "#ff6b6b",
  chip: "#fffdf9",
};

// ---- The city as paths ------------------------------------------------------------------------------------------

interface Shapes {
  water: Path2D | null;
  roads: Path2D;
  blocks: Path2D;
  ring: Path2D;
  parks: Path2D;
  trees: Path2D;
  buildings: Path2D[]; // by the height of each part, so a tower's upper tiers land on its base
  office: Path2D;
}
let cache: { grid: CityGrid; shapes: Shapes } | null = null;

function shapesFor(grid: CityGrid): Shapes {
  if (cache?.grid === grid) return cache.shapes;
  const e = grid.extent;
  const roads = new Path2D();
  for (const a of grid.roads.avenues) roads.rect(a.x0, e.z0, a.x1 - a.x0, e.z1 - e.z0);
  for (const s of grid.roads.streets) roads.rect(e.x0, s.z0, e.x1 - e.x0, s.z1 - s.z0);
  const [blocks, ring, parks, trees, office] = [new Path2D(), new Path2D(), new Path2D(), new Path2D(), new Path2D()];
  for (const b of grid.blocks) (b.kind === "park" ? parks : b.kind === "ring" ? ring : blocks).roundRect(b.x0, b.z0, b.x1 - b.x0, b.z1 - b.z0, 3);
  for (const p of grid.props) {
    if (p.kind !== "crown") continue;
    trees.moveTo(p.x + 2, p.z);
    trees.arc(p.x, p.z, 2, 0, Math.PI * 2);
  }
  const buildings = [new Path2D(), new Path2D(), new Path2D(), new Path2D()];
  for (const s of grid.solids) {
    if (s.style === "pave" || s.style === "plain" || s.style === "grass" || s.style === "roof") continue;
    const top = s.y + s.h;
    buildings[top < 24 ? 0 : top < 55 ? 1 : top < 110 ? 2 : 3].rect(s.x - s.w / 2, s.z - s.d / 2, s.w, s.d);
  }
  const o = grid.office;
  office.roundRect(o.x0, o.z0, o.x1 - o.x0, o.z1 - o.z0, 1.5);
  let water: Path2D | null = null;
  if (grid.water.x > e.x0 - 600) {
    water = new Path2D();
    water.rect(e.x0 - 4000, e.z0 - 4000, grid.water.x - (e.x0 - 4000), e.z1 - e.z0 + 8000);
  }
  const shapes = { water, roads, blocks, ring, parks, trees, buildings, office };
  cache = { grid, shapes };
  return shapes;
}

/** The land, in world units: the caller has set the transform. `s` = css px per metre. */
export function drawLand(ctx: CanvasRenderingContext2D, grid: CityGrid, pal: Palette, s: number) {
  const g = shapesFor(grid);
  const fill = (p: Path2D, color: string) => {
    ctx.fillStyle = color;
    ctx.fill(p);
  };
  if (g.water) {
    fill(g.water, pal.water);
    ctx.strokeStyle = pal.shore;
    ctx.lineWidth = 2 / s;
    ctx.stroke(g.water);
  }
  ctx.strokeStyle = pal.casing;
  ctx.lineWidth = 2 / s;
  fill(g.roads, pal.road);
  for (const [path, color] of [[g.ring, pal.ring], [g.blocks, pal.block], [g.parks, pal.park]] as const) {
    ctx.stroke(path);
    fill(path, color);
  }
  if (s > 0.55) {
    // One soft shadow to the south-east under everything built.
    ctx.save();
    ctx.translate(2.2, 2.2);
    for (const b of g.buildings) fill(b, pal.shadow);
    fill(g.office, pal.shadow);
    ctx.restore();
  }
  g.buildings.forEach((b, i) => fill(b, pal.buildings[i]));
  if (s > 0.9) fill(g.trees, pal.tree);
  fill(g.office, pal.office);
  ctx.strokeStyle = pal.officeEdge;
  ctx.lineWidth = 1.5 / s;
  ctx.stroke(g.office);
}

// ---- Views ------------------------------------------------------------------------------------------------------

/** World point (cx, cz) at css px (ox, oy), `s` css px per metre. */
export interface View {
  cx: number;
  cz: number;
  s: number;
  ox: number;
  oy: number;
}
export const toScreen = (v: View, x: number, z: number): [number, number] => [v.ox + (x - v.cx) * v.s, v.oy + (z - v.cz) * v.s];
export const toWorld = (v: View, px: number, py: number): [number, number] => [v.cx + (px - v.ox) / v.s, v.cz + (py - v.oy) / v.s];

const FONT = "ui-sans-serif, system-ui, 'Segoe UI', sans-serif";

export interface Poi {
  icon: string;
  name: string;
  x: number;
  z: number;
  tone?: "park" | "water";
  above?: boolean; // the name over the marker (you usually stand just below the office)
}

/** A round marker with an emoji (screen px). */
function badge(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, icon: string, pal: Palette, ring = "rgba(35, 38, 45, 0.25)") {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = pal.chip;
  ctx.fill();
  ctx.strokeStyle = ring;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.font = `${Math.round(r * 1.15)}px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#23262d";
  ctx.fillText(icon, x, y + 1);
}

/** The still layer of the full map: the land, then street names and places at a constant size. */
export function drawStill(ctx: CanvasRenderingContext2D, grid: CityGrid, pal: Palette, v: View, w: number, h: number, dpr: number, pois: Poi[]) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = pal.ground;
  ctx.fillRect(0, 0, w, h);
  ctx.setTransform(dpr * v.s, 0, 0, dpr * v.s, dpr * (v.ox - v.cx * v.s), dpr * (v.oy - v.cz * v.s));
  drawLand(ctx, grid, pal, v.s);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.strokeStyle = pal.halo;
  ctx.lineWidth = 3;
  const name = (text: string, x: number, y: number, turn = false) => {
    if (x < -80 || y < -80 || x > w + 80 || y > h + 80) return;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(-Math.PI / 2);
    ctx.strokeText(text, 0, 0.5);
    ctx.fillStyle = pal.text;
    ctx.fillText(text, 0, 0.5);
    ctx.restore();
  };
  // Names sit on their road between two crossings, repeated so that one is always in sight.
  const { avenues, streets } = grid.roads;
  const mid = (r: { x0: number; x1: number } | { z0: number; z1: number }) => ("x0" in r ? (r.x0 + r.x1) / 2 : (r.z0 + r.z1) / 2);
  const along = (list: number[], gap: number): number[] => {
    const every = Math.max(1, Math.ceil(gap / ((list[1] - list[0]) * v.s)));
    return list.slice(1).flatMap((c, i) => (i % every === Math.floor(every / 2) % every ? [(c + list[i]) / 2] : []));
  };
  const size = Math.max(9.5, Math.min(13, 11 * Math.sqrt(v.s)));
  ctx.font = `600 ${size}px ${FONT}`;
  const xs = along(avenues.map(mid).sort((a, b) => a - b), 230);
  const zs = along(streets.map(mid).sort((a, b) => a - b), 210);
  for (const s of streets) for (const x of xs) name(s.name, ...toScreen(v, x, mid(s)));
  for (const a of avenues) for (const z of zs) name(a.name, ...toScreen(v, mid(a), z), true);

  for (const p of pois) {
    const [x, y] = toScreen(v, p.x, p.z);
    if (x < -80 || y < -40 || x > w + 80 || y > h + 40) continue;
    badge(ctx, x, y, 12, p.icon, pal);
    if (v.s < 0.5) continue;
    ctx.font = `650 12px ${FONT}`;
    ctx.strokeStyle = pal.halo;
    ctx.lineWidth = 3.5;
    const ty = p.above ? y - 22 : y + 22;
    ctx.strokeText(p.name, x, ty);
    ctx.fillStyle = p.tone === "park" ? pal.parkText : p.tone === "water" ? pal.waterText : pal.text;
    ctx.fillText(p.name, x, ty);
  }
}

// ---- The live layer ---------------------------------------------------------------------------------------------

export function drawPin(ctx: CanvasRenderingContext2D, color: string) {
  ctx.beginPath();
  ctx.ellipse(0, 0, 5, 2.2, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-3, -8, -10, -11, -10, -19);
  ctx.arc(0, -19, 10, Math.PI, 0);
  ctx.bezierCurveTo(10, -11, 3, -8, 0, 0);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, -19, 3.6, 0, Math.PI * 2);
  ctx.fillStyle = "#fff";
  ctx.fill();
}

/** The route, the drivable cars and you, in world units (the caller has set the transform); `u` = metres per css px. */
export function drawLive(ctx: CanvasRenderingContext2D, u: number, pal: Palette) {
  const r = drive.route;
  if (r.length > 1) {
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(r[0][0], r[0][1]);
    for (let k = 1; k < r.length; k++) ctx.lineTo(r[k][0], r[k][1]);
    ctx.strokeStyle = pal.routeEdge;
    ctx.lineWidth = 9 * u;
    ctx.stroke();
    ctx.strokeStyle = pal.route;
    ctx.lineWidth = 5.5 * u;
    ctx.stroke();
  }
  // Cars at their real size, but never too small to find.
  const k = Math.max(1, (11 * u) / CAR.L);
  drive.cars.forEach((c, i) => {
    if (i === drive.active) return;
    ctx.save();
    ctx.translate(c.x, c.z);
    ctx.rotate(-c.yaw);
    ctx.scale(k, k);
    ctx.beginPath();
    ctx.roundRect(-CAR.W / 2, -CAR.L / 2, CAR.W, CAR.L, 0.5);
    ctx.fillStyle = c.color;
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = Math.min(0.5, (1.5 * u) / k);
    ctx.stroke();
    ctx.restore();
  });
  // You: which way you look (a soft cone), then the arrow. Forward = (−sin yaw, −cos yaw), "up" turned by −yaw.
  const p = drive.player;
  ctx.save();
  ctx.translate(p.x, p.z);
  ctx.rotate(-p.yaw);
  ctx.scale(u, u);
  const cone = ctx.createRadialGradient(0, 0, 6, 0, 0, 42);
  cone.addColorStop(0, `${pal.you}66`);
  cone.addColorStop(1, `${pal.you}00`);
  ctx.fillStyle = cone;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, 42, -Math.PI / 2 - 0.55, -Math.PI / 2 + 0.55);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, 11, 0, Math.PI * 2);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.strokeStyle = "rgba(35, 38, 45, 0.3)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0, -7.5);
  ctx.lineTo(5.6, 5.5);
  ctx.lineTo(0, 2.6);
  ctx.lineTo(-5.6, 5.5);
  ctx.closePath();
  ctx.fillStyle = pal.you;
  ctx.fill();
  ctx.restore();
}

// ---- The minimap ------------------------------------------------------------------------------------------------

/** The land as one picture, so that the turning minimap costs a single drawImage a frame. */
let picture: { grid: CityGrid; pal: Palette; canvas: HTMLCanvasElement; px: number; x0: number; z0: number } | null = null;
function pictureFor(grid: CityGrid, pal: Palette) {
  if (picture?.grid === grid && picture.pal === pal) return picture;
  const e = grid.extent;
  const pad = 60;
  const [x0, z0, w, h] = [e.x0 - pad, e.z0 - pad, e.x1 - e.x0 + pad * 2, e.z1 - e.z0 + pad * 2];
  const px = Math.min(2, 2800 / Math.max(w, h));
  const canvas = picture?.canvas ?? document.createElement("canvas");
  canvas.width = Math.ceil(w * px);
  canvas.height = Math.ceil(h * px);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = pal.ground;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(px, 0, 0, px, -x0 * px, -z0 * px);
  drawLand(ctx, grid, pal, px);
  picture = { grid, pal, canvas, px, x0, z0 };
  return picture;
}

/** Centred on you, forward up, in a w × w circle showing `range` metres each way. */
export function drawMini(ctx: CanvasRenderingContext2D, grid: CityGrid, pal: Palette, w: number, dpr: number, range: number) {
  const b = pictureFor(grid, pal);
  const p = drive.player;
  const c = w / 2;
  const s = c / range;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, w);
  ctx.save();
  ctx.beginPath();
  ctx.arc(c, c, c, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = pal.ground;
  ctx.fillRect(0, 0, w, w);
  ctx.translate(c, c);
  ctx.rotate(p.yaw);
  ctx.scale(s, s);
  ctx.translate(-p.x, -p.z);
  if (p.x - range * 1.5 < b.x0) {
    ctx.fillStyle = pal.water;
    ctx.fillRect(b.x0 - 500, p.z - 500, 501, 1000);
  }
  ctx.drawImage(b.canvas, b.x0, b.z0, b.canvas.width / b.px, b.canvas.height / b.px);
  drawLive(ctx, 1 / s, pal);
  ctx.restore();

  // Markers stay upright, and wait at the rim while they're out of range.
  const [sin, cos] = [Math.sin(p.yaw), Math.cos(p.yaw)];
  const place = (x: number, z: number, rim: number): [number, number, boolean] => {
    const dx = (x - p.x) * s;
    const dz = (z - p.z) * s;
    const rx = dx * cos - dz * sin;
    const ry = dx * sin + dz * cos;
    const d = Math.hypot(rx, ry);
    const f = d > rim ? rim / d : 1;
    return [c + rx * f, c + ry * f, f < 1];
  };
  // North.
  const [nx, ny] = [c + sin * (c - 11), c - cos * (c - 11)];
  ctx.beginPath();
  ctx.arc(nx, ny, 8, 0, Math.PI * 2);
  ctx.fillStyle = "#23262d";
  ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.font = `700 10px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("N", nx, ny + 0.5);
  const o = grid.office;
  const [ox, oy, away] = place((o.x0 + o.x1) / 2, (o.z0 + o.z1) / 2, c - 14);
  if (away) badge(ctx, ox, oy, 9, "🏢", pal);
  const wp = drive.waypoint;
  if (wp) {
    const [x, y, far] = place(wp.x, wp.z, c - 13);
    ctx.save();
    ctx.translate(x, y);
    if (far) {
      ctx.beginPath();
      ctx.arc(0, 0, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = pal.pin;
      ctx.fill();
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2.5;
      ctx.stroke();
    } else {
      ctx.scale(0.8, 0.8);
      drawPin(ctx, pal.pin);
    }
    ctx.restore();
  }
}
