import { Color, IcosahedronGeometry, MeshStandardMaterial, PlaneGeometry, Vector3, type BufferGeometry } from "three";
import { Builder, type V3 } from "../scene/builder";

// The street's models: cars, lamps, signals, trees, hydrants, fire escapes, roof plant… Each is one merged geometry
// (scene/builder.ts) that carries its colours, roughness, metalness and glow per vertex, so thousands of them draw as
// a few instanced meshes in one material. Sizes match the colliders (colliders.ts, cityGrid.ts).

const HALF_PI = Math.PI / 2;
const IRON = "#3d4147";
const BLACK = "#17191c";
const STEEL = "#b9bfc6";
const CHROME = "#d3d8dd";

export type PropKind =
  | "car"
  | "cab"
  | "lamp"
  | "signal"
  | "tree"
  | "crown"
  | "hydrant"
  | "bin"
  | "newsstand"
  | "subway"
  | "barrier"
  | "fountain"
  | "tank"
  | "ac"
  | "vent"
  | "escape"
  | "awning"
  | "shadow";

/** How far away each kind is still drawn, in metres. */
export const PROP_REACH: Record<PropKind, number> = {
  car: 300,
  cab: 300,
  lamp: 320,
  signal: 260,
  tree: 320,
  crown: 600,
  hydrant: 110,
  bin: 130,
  newsstand: 260,
  subway: 260,
  barrier: 220,
  fountain: 400,
  tank: 700,
  ac: 380,
  vent: 320,
  escape: 300,
  awning: 280,
  shadow: 220,
};

/** One thing in the world: which model, where, which way it faces, and how big. */
export interface Prop {
  kind: PropKind;
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: V3;
  color: string; // tints the painted parts
}

/** A car, 4.5 × 1.8 m on y = 0, facing −z. The bodywork takes the instance's colour. */
function car(b: Builder, cab: boolean) {
  const paint = { painted: true };
  const side: V3 = [0, HALF_PI, 0]; // outlines are drawn as seen from the side: +x is the front
  const arch = (x: number): [number, number][] =>
    [0, 1, 2, 3, 4, 5, 6].map((i) => {
      const t = Math.PI * (1 - i / 6);
      return [x + Math.cos(t) * 0.4, 0.3 + Math.sin(t) * 0.4];
    });
  b.extrude("paint", "#ffffff", [[-2.2, 0.3], ...arch(-1.35), ...arch(1.35), [2.18, 0.3], [2.24, 0.46], [2.2, 0.64], [2.02, 0.76], [1.0, 0.9], [-1.5, 0.93], [-2.12, 0.9], [-2.23, 0.72], [-2.25, 0.46]], 1.8, [0, 0, 0], { ...paint, rot: side, r: 0.07 });
  // Floor pan, sills and bumpers.
  b.box("plastic", BLACK, [1.62, 0.2, 4.1], [0, 0.27, 0], { r: 0.02, edge: 1 });
  for (const s of [-1, 1]) {
    b.box("plastic", "#24272b", [0.05, 0.09, 1.9], [s * 0.885, 0.3, 0], { r: 0, edge: 1 });
    b.box("plastic", "#24272b", [1.66, 0.14, 0.08], [0, 0.38, s * 2.235], { r: 0.02, edge: 1 });
  }
  // The glasshouse, then the roof and pillars over it.
  b.extrude("glass", "#1a222b", [[-1.62, 0.9], [-1.02, 1.37], [0.22, 1.4], [1.02, 0.88]], 1.5, [0, 0, 0], { rot: side, r: 0.05 });
  b.extrude("paint", "#ffffff", [[-1.1, 1.355], [-0.92, 1.425], [0.12, 1.445], [0.32, 1.385]], 1.42, [0, 0, 0], { ...paint, rot: side, r: 0.025 });
  for (const s of [-1, 1]) {
    b.box("paint", "#ffffff", [0.045, 0.04, 0.98], [s * 0.735, 1.145, -0.63], { ...paint, r: 0, rot: [-0.575, 0, 0] });
    b.box("paint", "#ffffff", [0.045, 0.09, 0.8], [s * 0.735, 1.14, 1.31], { ...paint, r: 0, rot: [0.665, 0, 0] });
    b.box("plastic", BLACK, [0.03, 0.5, 0.07], [s * 0.752, 1.14, 0.34], { r: 0 });
    // Shut lines, handles, mirror, a chrome waistline.
    for (const z of [-0.78, 0.34, 1.12]) b.box("plastic", "#0d0e10", [0.012, 0.48, 0.012], [s * 0.897, 0.65, z], { r: 0 });
    for (const z of [0.2, 0.98]) b.box("metal", CHROME, [0.024, 0.025, 0.14], [s * 0.905, 0.76, z], { r: 0 });
    b.box("metal", CHROME, [0.016, 0.018, 2.5], [s * 0.893, 0.895, 0.25], { r: 0 });
    b.box("paint", "#ffffff", [0.17, 0.11, 0.09], [s * 0.94, 0.97, -0.72], { ...paint, r: 0.025 });
    b.box("metal", "#aeb6be", [0.13, 0.08, 0.008], [s * 0.94, 0.97, -0.672], { r: 0 });
    // Lights: they glow after dark.
    b.box("ceramic", "#fff3d6", [0.4, 0.12, 0.07], [s * 0.62, 0.63, -2.19], { r: 0.02, edge: 1, glow: 3.4 });
    b.box("ceramic", "#ff2a1f", [0.34, 0.13, 0.05], [s * 0.66, 0.72, 2.225], { r: 0.015, edge: 1, glow: 1.6 });
    b.box("ceramic", "#ff9a2a", [0.1, 0.05, 0.05], [s * 0.76, 0.5, -2.23], { r: 0, glow: 0.5 });
    // Dark wheel wells, so the arches don't show through the car.
    if (b.coarse < 0.15) for (const z of [-1.35, 1.35]) b.cyl("plastic", "#0c0d0f", 0.43, 0.43, 0.1, [s * 0.61, 0.33, z], { rot: [0, 0, HALF_PI], seg: 14, r: 0 });
    // Wheels: tyre, rim, five spokes, hub.
    for (const z of [-1.35, 1.35])
      b.group([s * 0.79, 0.33, z], [0, 0, s * -HALF_PI], () => {
        if (b.coarse) {
          b.cyl("rubber", "#1b1c1e", 0.33, 0.33, 0.23, [0, 0, 0], { seg: 22 });
          if (b.coarse > 0.15) return;
          b.turn("metal", "#a9aeb3", [[0.225, 0.118], [0, 0.112]], [0, 0, 0], { seg: 16 });
          return;
        }
        b.cyl("rubber", "#1b1c1e", 0.33, 0.33, 0.23, [0, 0, 0], { r: 0.035, seg: 18 });
        b.turn("metal", CHROME, [[0.235, 0.112], [0.225, 0.12], [0.2, 0.09]], [0, 0, 0], { seg: 18 });
        b.turn("metal", "#54595f", [[0.2, 0.09], [0, 0.085]], [0, 0, 0], { seg: 14 });
        for (let i = 0; i < 5; i++) b.box("metal", CHROME, [0.05, 0.02, 0.19], [Math.sin(i * 1.257) * 0.11, 0.105, Math.cos(i * 1.257) * 0.11], { r: 0, rot: [0, i * 1.257, 0] });
        b.cyl("metal", STEEL, 0.045, 0.05, 0.03, [0, 0.112, 0], { seg: 8, r: 0 });
      });
  }
  // Grille, badge, plates, wipers, exhaust, aerial.
  b.box("plastic", BLACK, [0.78, 0.15, 0.03], [0, 0.62, -2.235], { r: 0 });
  for (let i = 0; i < 4; i++) b.box("metal", CHROME, [0.74, 0.01, 0.012], [0, 0.57 + i * 0.033, -2.255], { r: 0 });
  b.cyl("metal", CHROME, 0.035, 0.035, 0.014, [0, 0.63, -2.262], { rot: [HALF_PI, 0, 0], seg: 10, r: 0 });
  b.box("plastic", "#e9e4d2", [0.34, 0.11, 0.012], [0, 0.42, -2.283], { r: 0 });
  b.box("plastic", "#e9e4d2", [0.34, 0.11, 0.012], [0, 0.62, 2.268], { r: 0 });
  for (const x of [-0.34, 0.22]) b.box("plastic", BLACK, [0.46, 0.012, 0.014], [x, 0.93, -0.99], { r: 0, rot: [0, 0.1, 0] });
  b.cyl("metal", STEEL, 0.03, 0.03, 0.12, [-0.5, 0.24, 2.22], { rot: [HALF_PI, 0, 0], seg: 8, r: 0 });
  b.box("plastic", BLACK, [0.03, 0.05, 0.1], [0, 1.46, 0.72], { r: 0 });
  if (cab) {
    b.box("plastic", BLACK, [0.72, 0.03, 0.2], [0, 1.455, 0.15], { r: 0 });
    b.box("ceramic", "#ffe9a8", [0.66, 0.15, 0.17], [0, 1.54, 0.15], { r: 0.03, edge: 1, glow: 1.7 });
    for (const s of [-1, 1]) for (let i = 0; i < 12; i++) b.box("plastic", i % 2 ? "#f3efe2" : BLACK, [0.006, 0.055, 0.11], [s * 0.904, 0.5, -0.62 + i * 0.11], { r: 0 });
  }
}

/** A street lamp whose arm reaches along +z; its lens is at (0, 4.36, 0.85). */
function lamp(b: Builder) {
  b.turn("metal", IRON, [[0.17, 0], [0.175, 0.05], [0.13, 0.12], [0.12, 0.42], [0.135, 0.46], [0.085, 0.56], [0.075, 0.62]], [0, 0, 0], { seg: 12, smooth: true });
  b.cyl("paint", IRON, 0.045, 0.07, 3.9, [0, 2.55, 0], { seg: 10, r: 0 });
  for (const y of [1.0, 3.2]) b.cyl("metal", "#50555c", 0.075, 0.075, 0.05, [0, y, 0], { seg: 10 });
  b.box("paint", "#33373c", [0.09, 0.22, 0.015], [0, 0.29, 0.125], { r: 0.004 });
  for (let i = 0; i < 4; i++) b.cyl("metal", STEEL, 0.014, 0.014, 0.025, [Math.sin(i * HALF_PI + 0.78) * 0.15, 0.06, Math.cos(i * HALF_PI + 0.78) * 0.15], { seg: 6, r: 0 });
  b.tube("paint", IRON, [[0, 4.45, 0], [0, 4.72, 0.1], [0, 4.76, 0.4], [0, 4.6, 0.7]], 0.032, { seg: 7, steps: 10 });
  b.tube("paint", IRON, [[0, 4.1, 0.03], [0, 4.4, 0.18], [0, 4.7, 0.3]], 0.014, { seg: 5, steps: 5 });
  b.ball("metal", "#50555c", 0.055, [0, 4.52, 0], { seg: 8 });
  // The head: a cast housing with cooling fins over the lens.
  b.turn("paint", "#43484f", [[0.27, -0.09], [0.28, -0.07], [0.22, 0.05], [0.08, 0.12], [0, 0.13]], [0, 4.47, 0.85], { seg: 14, smooth: true });
  for (let i = -1; i <= 1; i++) b.box("metal", "#50555c", [0.012, 0.07, 0.24], [i * 0.07, 4.57, 0.85], { r: 0 });
}

/** A signal post: a three-lamp housing with a visor over every lens, a push button, a cap. Lenses are drawn apart. */
function signal(b: Builder) {
  const dark = "#2b2f33";
  b.turn("metal", dark, [[0.16, 0], [0.165, 0.05], [0.11, 0.14], [0.08, 0.2]], [0, 0, 0], { seg: 12, smooth: true });
  b.cyl("paint", dark, 0.07, 0.08, 2.4, [0, 1.3, 0], { seg: 10, r: 0 });
  b.box("paint", "#d9a51e", [0.3, 0.92, 0.3], [0, 2.9, 0], { r: 0.03 });
  for (const y of [2.42, 3.38]) b.box("paint", dark, [0.34, 0.05, 0.34], [0, y, 0], { r: 0.012 });
  for (let f = 0; f < 4; f++)
    b.group([0, 0, 0], [0, f * HALF_PI, 0], () => {
      b.box("plastic", BLACK, [0.23, 0.84, 0.01], [0, 2.9, 0.152], { r: 0 });
      for (const y of [2.65, 2.9, 3.15]) b.turn("plastic", BLACK, [[0.1, 0], [0.1, 0.13]], [0, y, 0.155], { rot: [HALF_PI, 0, 0], seg: 7, arc: Math.PI * 1.1 });
    });
  b.box("metal", STEEL, [0.11, 0.18, 0.05], [0, 1.1, 0.09], { r: 0.01 });
  b.cyl("metal", "#d9a51e", 0.026, 0.03, 0.02, [0, 1.09, 0.122], { rot: [HALF_PI, 0, 0], seg: 10 });
  b.cyl("paint", dark, 0.035, 0.035, 0.6, [0, 3.68, 0], { seg: 8, r: 0 });
  b.ball("metal", dark, 0.05, [0, 4.0, 0], { seg: 8 });
}

/** A street tree up to its crown: an iron grate round the pit, a leaning trunk, forking limbs. */
function tree(b: Builder) {
  b.box("soil", "#4a3a2b", [1.1, 0.02, 1.1], [0, 0.004, 0], { r: 0 });
  for (const s of [-1, 1]) {
    b.box("metal", "#565149", [1.24, 0.03, 0.07], [0, 0.012, s * 0.585], { r: 0 });
    b.box("metal", "#565149", [0.07, 0.03, 1.1], [s * 0.585, 0.012, 0], { r: 0 });
    for (let i = 1; i < 4; i++) b.box("metal", "#4b463f", [1.1, 0.02, 0.03], [0, 0.012, s * (0.15 + i * 0.1)], { r: 0 });
  }
  const bark = "#6a5440";
  b.turn("wood", bark, [[0.2, 0], [0.14, 0.12], [0.115, 0.5], [0.1, 1.6], [0.085, 2.6]], [0, 0, 0], { seg: 9, smooth: true });
  for (const [yaw, out, up] of [[0.3, 0.7, 1.25], [2.2, 0.8, 1.05], [4.1, 0.65, 1.35], [5.3, 0.45, 1.5]])
    b.tube("wood", bark, [[0, 2.35, 0], [Math.sin(yaw) * out * 0.4, 2.35 + up * 0.5, Math.cos(yaw) * out * 0.4], [Math.sin(yaw) * out, 2.35 + up, Math.cos(yaw) * out]], 0.045, { seg: 5, steps: 4 });
}

/** A tree crown of radius 1 round the origin: lumpy masses with loose leaves standing off them. */
function crown(b: Builder) {
  const lump = (r: number, at: V3, seed: number, shade: string) => {
    const g = new IcosahedronGeometry(r, !b.coarse ? 2 : b.coarse < 0.15 || r > 0.6 ? 1 : 0);
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const v = new Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const u = v.clone().multiplyScalar(5 / r);
      const k = 1 + 0.13 * Math.sin(u.x + seed) * Math.sin(u.y * 1.3 + seed * 2) + 0.08 * Math.sin(u.z * 1.7 + u.x * 0.6 + seed);
      v.multiplyScalar(k);
      p.setXYZ(i, v.x, v.y, v.z);
      v.normalize();
      n.setXYZ(i, v.x, v.y, v.z);
    }
    b.geo("leaf", shade, g, at, { painted: true });
  };
  lump(0.72, [0, 0.12, 0], 1, "#ffffff");
  for (let i = 0; i < 4; i++) lump(0.46, [Math.sin(i * 1.7) * 0.55, -0.12 + (i % 2) * 0.22, Math.cos(i * 1.7) * 0.55], i + 2, i % 2 ? "#d5e0c4" : "#b9c8a4");
  if (b.coarse) return;
  for (let i = 0; i < 130; i++) {
    const y = 1 - (i / 129) * 1.7;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.4;
    const out = 0.88 + ((i * 7) % 5) * 0.035;
    b.plane("leaf", i % 3 ? "#e3edd0" : "#f6ffe0", 0.17, 0.13, [Math.sin(a) * r * out, y * out * 0.92, Math.cos(a) * r * out], { painted: true, rot: [-y * 1.2 + ((i * 3) % 7) * 0.1, a, ((i * 5) % 9) * 0.3] });
  }
}

function hydrant(b: Builder) {
  const red = "#b8261f";
  b.turn("paint", "#7d7a74", [[0.17, 0], [0.17, 0.04], [0.12, 0.05]], [0, 0, 0], { seg: 12 });
  b.turn("paint", red, [[0.115, 0.04], [0.115, 0.42], [0.145, 0.44], [0.145, 0.48], [0.12, 0.5], [0.1, 0.57], [0.05, 0.62], [0, 0.63]], [0, 0, 0], { seg: 14, smooth: true });
  b.cyl("metal", "#d9d2c2", 0.025, 0.03, 0.05, [0, 0.65, 0], { seg: 5, r: 0 });
  for (const s of [-1, 1]) {
    b.cyl("paint", red, 0.05, 0.055, 0.1, [s * 0.14, 0.34, 0], { rot: [0, 0, s * -HALF_PI], seg: 10 });
    b.cyl("metal", "#d9d2c2", 0.055, 0.055, 0.03, [s * 0.2, 0.34, 0], { rot: [0, 0, s * -HALF_PI], seg: 8 });
  }
  b.cyl("paint", red, 0.065, 0.075, 0.1, [0, 0.3, 0.14], { rot: [HALF_PI, 0, 0], seg: 10 });
  b.cyl("metal", "#d9d2c2", 0.07, 0.07, 0.03, [0, 0.3, 0.2], { rot: [HALF_PI, 0, 0], seg: 8 });
  for (let i = 0; i < 6; i++) b.cyl("metal", STEEL, 0.012, 0.012, 0.02, [Math.sin(i * 1.047) * 0.148, 0.055, Math.cos(i * 1.047) * 0.148], { seg: 6, r: 0 });
}

function bin(b: Builder) {
  const green = "#2f4f3a";
  b.cyl("plastic", BLACK, 0.2, 0.19, 0.78, [0, 0.43, 0], { seg: 14 });
  for (let i = 0; i < 18; i++) b.box("paint", green, [0.03, 0.74, 0.012], [Math.sin((i / 18) * 6.283) * 0.245, 0.44, Math.cos((i / 18) * 6.283) * 0.245], { r: 0, rot: [0, (i / 18) * 6.283, 0] });
  for (const y of [0.08, 0.45, 0.8]) b.turn("paint", green, [[0.25, y], [0.262, y + 0.005], [0.262, y + 0.035], [0.25, y + 0.04]], [0, 0, 0], { seg: 18 });
  b.turn("paint", "#27432f", [[0.27, 0.82], [0.28, 0.84], [0.2, 0.9], [0.13, 0.915], [0.12, 0.88]], [0, 0, 0], { seg: 18, smooth: true });
  b.box("plastic", "#e9e6df", [0.12, 0.12, 0.006], [0, 0.6, 0.256], { r: 0 });
}

/** A news kiosk, 3.2 × 1.6 m, open to +z. */
function newsstand(b: Builder) {
  const green = "#33513f";
  b.box("concrete", "#8f8a80", [3.3, 0.08, 1.7], [0, 0.04, 0], { r: 0.01 });
  b.box("paint", green, [3.2, 2.2, 0.08], [0, 1.2, -0.76], { r: 0.01 });
  for (const s of [-1, 1]) {
    b.box("paint", green, [0.08, 2.2, 1.6], [s * 1.56, 1.2, 0], { r: 0.01 });
    b.box("paint", "#28402f", [0.03, 1.5, 1.2], [s * 1.605, 1.25, 0], { r: 0.008 });
  }
  b.box("paint", "#28402f", [3.05, 0.9, 0.06], [0, 0.53, 0.72], { r: 0.01 });
  b.box("metal", STEEL, [3.1, 0.03, 0.4], [0, 1.0, 0.6], { r: 0.006 });
  b.box("plastic", "#1d2420", [3.0, 1.1, 0.05], [0, 1.6, -0.68], { r: 0 });
  const covers = ["#c8442f", "#e7c35a", "#3f7fb5", "#f0ece0", "#6a9a5b", "#a35aa0", "#2c3a50"];
  for (let r = 0; r < 3; r++) for (let i = 0; i < 12; i++) b.box("paper", covers[(i * 3 + r * 2) % 7], [0.2, 0.27, 0.012], [-1.34 + i * 0.243, 1.24 + r * 0.33, -0.64], { r: 0, rot: [-0.12, 0, 0] });
  for (let i = 0; i < 7; i++) b.box("paper", covers[(i * 2) % 7], [0.32, 0.05 + (i % 3) * 0.03, 0.26], [-1.3 + i * 0.42, 1.04 + (i % 3) * 0.015, 0.6], { r: 0 });
  b.box("paint", "#2b2f33", [3.6, 0.1, 2.0], [0, 2.38, 0.05], { r: 0.02 });
  b.box("paint", green, [3.4, 0.26, 0.05], [0, 2.22, 0.95], { r: 0.008 });
  b.box("plastic", "#f2ead4", [1.5, 0.16, 0.012], [0, 2.22, 0.982], { r: 0, glow: 0.7 });
  b.box("ceramic", "#fff0cf", [2.6, 0.03, 0.09], [0, 2.31, 0.3], { r: 0, glow: 2.4 });
}

/** A subway stair, 1.7 × 3.8 m, open towards +z: steps going down between railings, with two lamp posts. */
function subway(b: Builder) {
  const green = "#2e5a3c";
  const L = 3.8;
  const W = 1.7;
  b.box("plastic", "#0b0c0e", [W, 0.012, L], [0, 0.002, 0], { r: 0 });
  for (let i = 0; i < 7; i++) b.box("concrete", ["#9b958a", "#8b857b", "#78736a", "#625e57", "#4b4843", "#353330", "#24221f"][i], [W - 0.1, 0.012, 0.25], [0, 0.012, L / 2 - 0.17 - i * 0.34], { r: 0 });
  for (const s of [-1, 1]) b.box("stone", "#a39c8f", [0.16, 0.2, L], [(s * W) / 2, 0.1, 0], { r: 0.015 });
  b.box("stone", "#a39c8f", [W, 0.2, 0.16], [0, 0.1, -L / 2], { r: 0.015 });
  const rail = (at: V3, len: number, turn: number) =>
    b.group(at, [0, turn, 0], () => {
      for (const y of [0.34, 0.98]) b.box("paint", green, [len, 0.045, 0.045], [0, y, 0], { r: 0.008 });
      const n = Math.round(len / 0.14);
      for (let i = 0; i <= n; i++) b.box("paint", green, [0.018, 0.64, 0.018], [-len / 2 + (len / n) * i, 0.66, 0], { r: 0 });
      for (const s of [-1, 1]) b.box("paint", green, [0.08, 0.95, 0.08], [(s * len) / 2, 0.6, 0], { r: 0.01 });
    });
  rail([-W / 2, 0, 0], L, HALF_PI);
  rail([W / 2, 0, 0], L, HALF_PI);
  rail([0, 0, -L / 2], W, 0);
  for (const s of [-1, 1]) {
    b.turn("paint", green, [[0.1, 0], [0.1, 0.12], [0.05, 0.22], [0.045, 1.75], [0.09, 1.82], [0.1, 1.88]], [(s * W) / 2, 0, L / 2], { seg: 10, smooth: true });
    b.ball("metal", green, 0.05, [(s * W) / 2, 2.26, L / 2], { seg: 8 });
  }
  b.box("paint", "#16181b", [W - 0.1, 0.24, 0.05], [0, 1.18, -L / 2], { r: 0.01 });
  b.box("plastic", "#f3f1ea", [W - 0.5, 0.09, 0.012], [0, 1.18, -L / 2 + 0.03], { r: 0, glow: 0.8 });
}

/** A police barrier, 2.3 m along x. */
function barrier(b: Builder) {
  b.box("wood", "#2f5fb3", [2.3, 0.24, 0.05], [0, 0.88, 0], { r: 0.008 });
  b.box("paint", "#e9e6df", [1.2, 0.09, 0.056], [0, 0.88, 0], { r: 0 });
  for (const x of [-0.9, 0.9]) {
    for (const s of [-1, 1]) b.box("wood", "#d9d4c8", [0.07, 0.98, 0.04], [x, 0.46, s * 0.15], { r: 0.006, rot: [s * -0.31, 0, 0] });
    b.box("wood", "#d9d4c8", [0.05, 0.05, 0.36], [x, 0.3, 0], { r: 0 });
  }
}

function fountain(b: Builder) {
  const stone = "#aaa396";
  b.turn("stone", stone, [[3.25, 0], [3.25, 0.12], [3.05, 0.18], [3.05, 0.42], [3.25, 0.48], [3.25, 0.58], [2.85, 0.6], [2.8, 0.3]], [0, 0, 0], { seg: 36 });
  b.turn("bottle", "#5f93ab", [[2.85, 0.42], [0, 0.44]], [0, 0, 0], { seg: 36 });
  b.turn("stone", stone, [[0.55, 0.2], [0.5, 0.55], [0.22, 0.75], [0.2, 1.15], [0.35, 1.25], [1.15, 1.42], [1.2, 1.5], [1.05, 1.5], [0.3, 1.38], [0.14, 1.6], [0.12, 1.95], [0.4, 2.1], [0.42, 2.16], [0, 2.12]], [0, 0, 0], { seg: 24, smooth: true });
  for (let i = 0; i < 10; i++) b.tube("glass", "#d6eef6", [[Math.sin(i * 0.628) * 0.38, 2.14, Math.cos(i * 0.628) * 0.38], [Math.sin(i * 0.628) * 0.75, 2.0, Math.cos(i * 0.628) * 0.75], [Math.sin(i * 0.628) * 0.95, 1.5, Math.cos(i * 0.628) * 0.95]], 0.018, { seg: 4, steps: 4 });
}

/** A roof water tank of radius 1 on legs, standing on y = 0: staves, iron hoops, a shingled cone, a ladder. */
function tank(b: Builder) {
  for (const x of [-0.62, 0.62]) for (const z of [-0.62, 0.62]) b.box("metal", "#4a4038", [0.09, 1.8, 0.09], [x, 0.9, z], { r: 0 });
  for (const s of [-1, 1]) {
    b.box("metal", "#4a4038", [1.7, 0.05, 0.04], [0, 0.9, s * 0.62], { r: 0, rot: [0, 0, 0.85] });
    b.box("metal", "#4a4038", [0.04, 0.05, 1.7], [s * 0.62, 0.9, 0], { r: 0, rot: [0.85, 0, 0] });
  }
  b.box("wood", "#5b4636", [1.7, 0.1, 1.7], [0, 1.82, 0], { r: 0.01 });
  for (let i = 0; i < 22; i++) {
    const a = (i / 22) * Math.PI * 2;
    b.box("wood", i % 3 ? "#84623f" : "#75553a", [0.29, 2.6, 0.06], [Math.sin(a) * 0.96, 3.16, Math.cos(a) * 0.96], { r: 0, rot: [0, a, 0] });
  }
  for (let i = 0; i < 6; i++) b.turn("metal", "#3b3631", [[1.005, 0], [1.015, 0.03], [1.005, 0.06]], [0, 2.0 + i * 0.44, 0], { seg: 22 });
  b.turn("wood", "#5b4636", [[0.95, 4.44], [1.13, 4.42], [0.75, 4.8], [0.38, 5.18], [0, 5.52]], [0, 0, 0], { seg: 18 });
  b.cyl("metal", "#3b3631", 0.03, 0.05, 0.2, [0, 5.56, 0], { seg: 6, r: 0 });
  for (const x of [-0.13, 0.13]) b.box("metal", "#4a4038", [0.03, 4.2, 0.03], [x, 2.3, 1.08], { r: 0 });
  for (let i = 0; i < 14; i++) b.box("metal", "#4a4038", [0.24, 0.02, 0.02], [0, 0.4 + i * 0.29, 1.08], { r: 0 });
}

/** A rooftop cooling unit, 2 × 1.4 m. */
export function ac(b: Builder) {
  for (const x of [-0.75, 0.75]) b.box("metal", "#5c6066", [0.1, 0.16, 1.4], [x, 0.08, 0], { r: 0 });
  b.box("paint", "#b3b1ab", [2, 1.05, 1.4], [0, 0.68, 0], { r: 0.03 });
  for (let i = 0; i < 9; i++) for (const s of [-1, 1]) b.box("metal", "#7d7f80", [1.7, 0.03, 0.03], [0, 0.32 + i * 0.09, s * 0.71], { r: 0 });
  for (const x of [-0.5, 0.5]) {
    b.turn("metal", "#6a6d70", [[0.4, 1.2], [0.42, 1.3], [0.38, 1.3], [0.36, 1.22], [0, 1.22]], [x, 0, 0], { seg: 16 });
    for (let i = 0; i < 3; i++) b.box("metal", "#3f4245", [0.72, 0.012, 0.1], [x, 1.25, 0], { r: 0, rot: [0.25, i * 1.05, 0] });
  }
  b.tube("metal", STEEL, [[1, 0.4, 0.3], [1.3, 0.38, 0.3], [1.36, 0.02, 0.3]], 0.05, { seg: 6 });
}
/** A roof vent: a ducted cowl beside a pipe stack. */
export function vent(b: Builder) {
  b.box("metal", "#8f9296", [0.6, 0.5, 0.6], [0, 0.25, 0], { r: 0.02 });
  b.turn("metal", "#a6a9ac", [[0.2, 0.5], [0.2, 0.85], [0.3, 0.9], [0.32, 1.0], [0.2, 1.15], [0, 1.2]], [0, 0, 0], { seg: 14, smooth: true });
  for (const [x, h] of [[0.6, 1.1], [0.8, 0.8]]) {
    b.cyl("metal", "#77797c", 0.06, 0.06, h, [x, h / 2, 0.1], { seg: 8, r: 0 });
    b.cyl("metal", "#5c5e61", 0.1, 0.07, 0.07, [x, h + 0.04, 0.1], { seg: 8, r: 0 });
  }
}

/** One floor of a fire escape on a wall facing +z: a balcony 2.6 m wide with a stair down to the next, 3.2 m. */
function escape(b: Builder) {
  const iron = "#2c2a29";
  for (let i = 0; i < 6; i++) b.box("metal", iron, [2.6, 0.025, 0.09], [0, 0, 0.12 + i * 0.16], { r: 0 });
  for (const y of [0.45, 0.92]) {
    b.box("metal", iron, [2.6, 0.035, 0.03], [0, y, 1.0], { r: 0 });
    for (const s of [-1, 1]) b.box("metal", iron, [0.03, 0.035, 1.0], [s * 1.3, y, 0.5], { r: 0 });
  }
  for (let i = 0; i <= 10; i++) b.box("metal", iron, [0.016, 0.92, 0.016], [-1.3 + i * 0.26, 0.46, 1.0], { r: 0 });
  for (const s of [-1, 1]) b.box("metal", iron, [0.05, 0.05, 1.25], [s * 1.2, -0.3, 0.5], { r: 0, rot: [-0.6, 0, 0] });
  for (const z of [0.5, 0.86]) b.box("metal", iron, [0.03, 3.75, 0.08], [0, -1.6, z], { r: 0, rot: [0, 0, 0.55] });
  for (let i = 0; i < 9; i++) b.box("metal", iron, [0.22, 0.02, 0.36], [0.88 - i * 0.215, -0.2 - i * 0.35, 0.68], { r: 0 });
}

/** A shop awning 3.4 m wide on a wall facing +z, its valance scalloped and its cloth in the instance's colour. */
function awning(b: Builder) {
  for (let i = 0; i < 8; i++) {
    const x = -1.4875 + i * 0.425;
    const cloth = i % 2 ? "#ffffff" : "#f3ead6";
    const o = { painted: i % 2 === 1 };
    b.box("fabric", cloth, [0.425, 0.03, 1.35], [x, 3.02, 0.62], { r: 0, rot: [0.5, 0, 0], ...o });
    b.box("fabric", cloth, [0.425, 0.2, 0.015], [x, 2.6, 1.215], { r: 0, ...o });
    if (!b.coarse) b.cyl("fabric", cloth, 0.2125, 0.2125, 0.015, [x, 2.5, 1.215], { rot: [HALF_PI, 0, 0], seg: 10, r: 0, ...o });
  }
  for (const s of [-1, 1]) b.box("metal", IRON, [0.025, 0.025, 1.2], [s * 1.66, 2.72, 0.6], { r: 0 });
}

const DRAW: Record<Exclude<PropKind, "shadow">, (b: Builder) => void> = {
  car: (b) => car(b, false),
  cab: (b) => car(b, true),
  lamp,
  signal,
  tree,
  crown,
  hydrant,
  bin,
  newsstand,
  subway,
  barrier,
  fountain,
  tank,
  ac,
  vent,
  escape,
  awning,
};
/** Where the floor's shade fades out: low for things on the ground, none for things up on walls and roofs. */
const SHADE: Partial<Record<PropKind, number>> = { car: 0.55, cab: 0.55, crown: 1, escape: 1, awning: 1, tank: 1 };

/** 0: every bolt. 1: past NEAR. 2: past MIDDLE, little more than the silhouette. */
export type Detail = 0 | 1 | 2;
/** Past this many metres from a tile of the city, its models are the simplest ones. */
export const MIDDLE = 110;
/** What levels 1 and 2 leave out: parts thinner than this many metres. */
const COARSE: Partial<Record<PropKind, [number, number]>> = { escape: [0.02, 0.06], barrier: [0.03, 0.16], car: [0.1, 0.3], cab: [0.1, 0.17], awning: [0.03, 0.16], lamp: [0.05, 0.16], signal: [0.05, 0.2], tree: [0.05, 0.16] };

const geometries = new Map<string, BufferGeometry>();
/** A model's geometry, made once and shared by every instanced mesh of it (never disposed with a mesh). */
export function propGeometry(kind: PropKind, detail: Detail = 0): BufferGeometry {
  const key = `${kind}|${detail}`;
  let g = geometries.get(key);
  if (!g) {
    if (kind === "shadow") {
      g = new PlaneGeometry(1, 1).rotateX(-HALF_PI);
    } else {
      const b = new Builder(SHADE[kind] ?? 0.7, 0.5, detail ? (COARSE[kind] ?? [0.05, 0.25])[detail - 1] : 0);
      DRAW[kind](b);
      g = b.merged();
      if (kind === "crown") {
        // Darker inside and underneath, as leaves shade each other.
        const p = g.attributes.position;
        const c = g.attributes.color;
        for (let i = 0; i < p.count; i++) {
          const k = 0.5 + 0.5 * Math.min(1, Math.max(0, (p.getY(i) + 0.75) / 1.5));
          c.setXYZ(i, c.getX(i) * k, c.getY(i) * k, c.getZ(i) * k);
        }
      }
    }
    geometries.set(key, g);
  }
  return g;
}

/** Any other small model as one instanceable geometry (Facade's windows). The caller owns it. */
export function mergedModel(draw: (b: Builder) => void): BufferGeometry {
  const b = new Builder(1);
  draw(b);
  return b.merged();
}

/** Within this many metres a model is drawn in full. */
export const NEAR = 45;

export interface PropUniforms {
  uEye: { value: Vector3 }; // the camera, for choosing between the full and the simple model
  uGlow: { value: number }; // how brightly the lit parts glow (0 by day)
  uCutOn: { value: number }; // 1: dissolve what is right in front of the camera (City's outside view)
  uCutCam: { value: Vector3 };
  uCutR: { value: number };
}
export const propUniforms = (glow = 0): PropUniforms => ({ uEye: { value: new Vector3() }, uGlow: { value: glow }, uCutOn: { value: 0 }, uCutCam: { value: new Vector3() }, uCutR: { value: 1 } });

/** Shader noise in world metres, shared by the props and the plain surfaces of the city. */
export const NOISE_GLSL = /* glsl */ `
float gHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float gNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(gHash(i), gHash(i + vec3(1, 0, 0)), f.x), mix(gHash(i + vec3(0, 1, 0)), gHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(gHash(i + vec3(0, 0, 1)), gHash(i + vec3(1, 0, 1)), f.x), mix(gHash(i + vec3(0, 1, 1)), gHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`;

/** The props' material: roughness, metalness, glow and "takes the instance's colour" come from each vertex.
 * `only`: draw just the instances nearer (or farther) than NEAR; the other ones are another mesh's job. */
export function propMaterial(U: PropUniforms, only?: "near" | "far"): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: new Color("#ffffff"), vertexColors: true, roughness: 1, metalness: 1 });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nuniform vec3 uEye;\nattribute vec4 aPbr;\nvarying vec3 vPbr;\nvarying vec3 vOwn;\nvarying vec3 vAt;`)
      .replace(
        "#include <color_vertex>",
        /* glsl */ `
        vPbr = aPbr.xyz;
        vOwn = position;
        vColor = vec4(1.0);
        vColor.rgb *= color;
        #ifdef USE_INSTANCING_COLOR
          vColor.rgb *= mix(vec3(1.0), instanceColor.rgb, aPbr.w);
        #endif`,
      )
      .replace(
        "#include <project_vertex>",
        /* glsl */ `#include <project_vertex>
        vec4 atW = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          atW = instanceMatrix * atW;
        #endif
        vAt = (modelMatrix * atW).xyz;
        ${only ? `if (distance(instanceMatrix[3].xyz, uEye) ${only === "near" ? ">=" : "<"} ${NEAR.toFixed(1)}) gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // every corner in one point: nothing drawn` : ""}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform float uGlow;\nuniform float uCutOn;\nuniform vec3 uCutCam;\nuniform float uCutR;\nvarying vec3 vPbr;\nvarying vec3 vOwn;\nvarying vec3 vAt;\n${NOISE_GLSL}`)
      .replace(
        "#include <clipping_planes_fragment>",
        /* glsl */ `#include <clipping_planes_fragment>
        if (uCutOn > 0.5 && clamp((length(vAt - uCutCam) - uCutR) / 2.5, 0.0, 1.0) < gHash(vec3(floor(gl_FragCoord.xy), 1.0))) discard;`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        /* glsl */ `
        // Wear: broad stains and a fine grain that fades out with distance.
        float gFar = clamp(1.0 - length(fwidth(vOwn)) * 25.0, 0.0, 1.0);
        float gWear = gNoise(vAt * 2.3);
        float gFine = mix(0.5, gNoise(vOwn * 70.0), gFar);
        diffuseColor.rgb *= 0.86 + 0.14 * gWear + 0.16 * (gFine - 0.5);
        float roughnessFactor = clamp(vPbr.x + 0.22 * (gWear - 0.5) + 0.12 * (gFine - 0.5), 0.05, 1.0);`,
      )
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vPbr.y;")
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance += vColor.rgb * vPbr.z * uGlow;");
  };
  m.customProgramCacheKey = () => `siverse-prop-${only ?? "all"}`;
  return m;
}
