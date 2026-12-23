import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { CanvasTexture, Color, PlaneGeometry, SRGBColorSpace, type Group } from "three";
import Label from "../scene/Label";
import { BUBBLE_Z, DOOR_HALF, FRAMING_LENGTH, framing, SIDEWALK, STOREY_H, STREET_Y, WALL_H, type OfficeLayout } from "../layout";
import type { Builder } from "../scene/builder";
import { ModelMesh, useModel } from "../scene/ModelMesh";
import { pbrMaterial } from "../scene/pbr";
import { air, pick } from "../look";
import { useStore } from "../store";
import type { Phase } from "../scene/OfficeScene";
import { Beacon } from "./Beacon";
import { Facade } from "./Facade";
import { ac, vent } from "./props";

// Roadmap 3c-i-a: lamps, signal pole, hydrant and bin. Lazy, so the city code (cityBlock.ts) stays out of main.
const StreetFurniture = lazy(() => import("./StreetFurniture"));
// City round (2026-11-21): the 5 × 5 blocks, towers, street furniture, skyline and sky. Lazy, same gate.
const City = lazy(() => import("./City"));

// Roadmap phase 1 (steps 1a + 1b): the office as a building. Office view stays the open dollhouse; the
// shell, roof, sign, entrance and sidewalk only show once the boss zooms out past 1.5× the framing
// distance (the "outside view"). The office-view camera already sits outside the room's front (z ≈ 20 vs
// bounds.maxZ ≈ 9.5), so a front wall shown at the normal distance would hide the front corridor.

const SHOW_AT = 1.5; // × the framing distance: the building appears
const HIDE_AT = 1.35; // … and goes again (hysteresis, so it doesn't flicker at the edge)
const AWAY = 12; // … or once the view has moved this many metres past the walls, however close it is
const LINTEL_Y = 2.57;
// DOOR_HALF (the DoorFrame posts are at ±0.75, 0.14 wide), SIDEWALK (a New York sidewalk is about 15 ft) and
// STREET_Y (just under the floor slab, bottom at -0.32) live in layout.ts: the colliders use them too.
const WALL = "#f1e9dc";
const BRICK = "#b5654a";
const STONE = "#a89f92";
const COPING = "#c4bbad";
const CONCRETE = "#cfc9bf";
const IRON = "#2b2f36";
const HALF_PI = Math.PI / 2;

/** Runs along the four outer walls. `draw` gets a frame where +x runs along the wall, +z points out and z = 0 is
 * `off` outside the room's edge, plus the wall's half length and, on the front, where the door is. */
function onWalls(b: Builder, { minX, maxX, minZ, maxZ }: OfficeLayout["bounds"], off: number, door: number, draw: (half: number, door: number | undefined) => void) {
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const halfX = (maxX - minX) / 2 + off;
  const halfZ = (maxZ - minZ) / 2 + off;
  b.group([cx, 0, maxZ + off], [0, 0, 0], () => draw(halfX, door - cx));
  b.group([cx, 0, minZ - off], [0, Math.PI, 0], () => draw(halfX, undefined));
  b.group([minX - off, 0, cz], [0, -HALF_PI, 0], () => draw(halfZ, undefined));
  b.group([maxX + off, 0, cz], [0, HALF_PI, 0], () => draw(halfZ, undefined));
}
/** The stretches of a wall from −half to half, without the door's gap. */
const spans = (half: number, door: number | undefined): [number, number][] =>
  (door === undefined ? [[-half, half] as [number, number]] : ([[-half, door - DOOR_HALF], [door + DOOR_HALF, half]] as [number, number][])).filter(([p, q]) => q - p > 0.01);

/** Stone at the four corners, long and short, from `y` up. */
function quoins(b: Builder, { minX, maxX, minZ, maxZ }: OfficeLayout["bounds"], y: number, count: number) {
  for (const [x, sx] of [[minX - 0.22, -1], [maxX + 0.22, 1]])
    for (const [z, sz] of [[minZ - 0.22, -1], [maxZ + 0.22, 1]])
      for (let i = 0; i < count; i++) {
        const [w, d] = i % 2 ? [0.46, 0.23] : [0.23, 0.46]; // no thicker than the wall, or they'd show in the room
        b.box("stone", i % 3 ? COPING : STONE, [w, 0.29, d], [x - sx * (w / 2 - 0.02), y + i * 0.3, z - sz * (d / 2 - 0.02)], { r: 0.016 });
      }
}

/** The storeys above the first: brick between a belt course and the next one up. */
function storeys(b: Builder, layout: OfficeLayout, count: number) {
  for (let n = 1; n < count; n++) {
    const y = WALL_H + (n - 1) * STOREY_H;
    onWalls(b, layout.bounds, 0.22, 0, (half) => {
      b.box("brick", BRICK, [half * 2, STOREY_H, 0.22], [0, y + STOREY_H / 2, -0.11], { r: 0, level: true });
      b.box("stone", COPING, [half * 2 + 0.12, 0.16, 0.12], [0, y + 0.12, 0.02], { r: 0.02 });
      b.box("stone", STONE, [half * 2 + 0.06, 0.05, 0.08], [0, y + 0.02, 0.01], { r: 0.012 });
    });
    quoins(b, layout.bounds, y + 0.37, 10);
  }
}

/** The walls: plaster inside, brick outside on a stone base, stone corners, a cornice and a parapet. Casts shadows. */
function shell(b: Builder, layout: OfficeLayout, rise: number) {
  const B = layout.bounds;
  const { minX, maxX, minZ, maxZ } = B;
  const door = layout.door[0];
  const front = (x0: number, x1: number) => x1 - x0 > 0.01 && b.box("plaster", WALL, [x1 - x0, WALL_H, 0.2], [(x0 + x1) / 2, WALL_H / 2, maxZ + 0.1], { r: 0, level: true });
  // The two walls the dollhouse leaves open (the back and left ones are Room's, at minZ/minX − 0.1).
  front(minX - 0.2, door - DOOR_HALF);
  front(door + DOOR_HALF, maxX + 0.2);
  b.box("plaster", WALL, [DOOR_HALF * 2, WALL_H - LINTEL_Y, 0.2], [door, (LINTEL_Y + WALL_H) / 2, maxZ + 0.1], { r: 0, level: true });
  b.box("plaster", WALL, [0.2, WALL_H, maxZ - minZ + 0.4], [maxX + 0.1, WALL_H / 2, (minZ + maxZ) / 2], { r: 0, level: true });

  onWalls(b, B, 0.22, door, (half, gap) => {
    for (const [p, q] of spans(half, gap)) {
      b.box("brick", BRICK, [q - p, WALL_H, 0.02], [(p + q) / 2, WALL_H / 2, -0.01], { r: 0, level: true });
      // The base course: a stone plinth with a sloping cap.
      b.box("stone", STONE, [q - p, 0.38, 0.06], [(p + q) / 2, 0.19, 0.01], { r: 0.012 });
      b.box("stone", COPING, [q - p, 0.05, 0.085], [(p + q) / 2, 0.405, 0.015], { r: 0.014 });
    }
    if (gap !== undefined) b.box("brick", BRICK, [DOOR_HALF * 2, WALL_H - LINTEL_Y, 0.02], [gap, (LINTEL_Y + WALL_H) / 2, -0.01], { r: 0, level: true });
    // The cornice under the roof: a moulding, a shelf on small brackets.
    const top = WALL_H + 0.2 + rise;
    b.box("stone", COPING, [half * 2 + 0.1, 0.1, 0.1], [0, top - 0.14, 0.03], { r: 0.02 });
    b.box("stone", COPING, [half * 2 + 0.24, 0.07, 0.17], [0, top - 0.035, 0.06], { r: 0.016 });
    const n = Math.round((half * 2) / 0.42);
    for (let i = 0; i <= n; i++) b.box("stone", STONE, [0.09, 0.075, 0.07], [-half + 0.05 + ((half * 2 - 0.1) / n) * i, top - 0.105, 0.09], { r: 0.008 });
    // The parapet and its coping stones.
    b.box("brick", BRICK, [half * 2, 0.6, 0.2], [0, top + 0.3, -0.1], { r: 0, level: true });
    const stones = Math.max(1, Math.round((half * 2) / 1.2));
    const w = (half * 2 + 0.1) / stones;
    for (let i = 0; i < stones; i++) b.box("stone", COPING, [w - 0.008, 0.075, 0.3], [-half - 0.05 + w * (i + 0.5), top + 0.635, -0.1], { r: 0.014 });
  });
  quoins(b, B, 0.59, 8);
}

/** What hangs on the walls: rain pipes, vents, a meter with its conduit, wall lamps by the door. */
function fittings(b: Builder, layout: OfficeLayout, rise: number) {
  const door = layout.door[0];
  const pipe = "#6d6358";
  onWalls(b, layout.bounds, 0.22, door, (half, gap) => {
    for (const s of gap === undefined ? [-1, 1] : [door > 0 ? -1 : 1]) {
      const x = s * (half - 0.62);
      b.box("metal", pipe, [0.22, 0.2, 0.15], [x, 2.88 + rise, 0.08], { r: 0.02 }); // the hopper
      b.cyl("metal", pipe, 0.045, 0.045, 2.6 + rise, [x, 1.5 + rise / 2, 0.075], { seg: 12 });
      b.tube("metal", pipe, [[x, 0.24, 0.075], [x, 0.12, 0.085], [x, 0.07, 0.2]], 0.045, { seg: 10 });
      for (let y = 0.75; y < 2.6 + rise; y += 0.88) {
        b.box("metal", "#4c453d", [0.15, 0.035, 0.03], [x, y, 0.015], { r: 0.006 });
        b.cyl("metal", "#4c453d", 0.053, 0.053, 0.035, [x, y, 0.075], { seg: 12 });
      }
    }
    if (gap === undefined) {
      // A louvred vent and a meter box fed by a conduit.
      const x = half * 0.86 - 1.6;
      b.box("metal", "#8a8d90", [0.44, 0.3, 0.03], [x, 0.72, 0.015], { r: 0.006 });
      for (let i = 0; i < 6; i++) b.box("metal", "#a8abae", [0.38, 0.012, 0.035], [x, 0.61 + i * 0.042, 0.032], { r: 0.003, rot: [0.6, 0, 0] });
    } else {
      // Lanterns either side of the door.
      for (const s of [-1, 1]) {
        const x = gap + s * (DOOR_HALF + 0.42);
        if (Math.abs(x) > half - 0.5) continue;
        b.box("metal", IRON, [0.1, 0.2, 0.025], [x, 1.98, 0.012], { r: 0.01 });
        b.tube("metal", IRON, [[x, 2.02, 0.02], [x, 2.1, 0.08], [x, 2.08, 0.14]], 0.01, { seg: 7 });
        b.cyl("metal", IRON, 0.03, 0.075, 0.05, [x, 2.05, 0.14], { seg: 6 });
        b.cyl("metal", IRON, 0.05, 0.045, 0.02, [x, 1.83, 0.14], { seg: 6 });
        for (let i = 0; i < 6; i++) b.box("metal", IRON, [0.006, 0.18, 0.006], [x + Math.sin(i * 1.047) * 0.058, 1.93, 0.14 + Math.cos(i * 1.047) * 0.058], { r: 0 });
      }
    }
  });
}

/** The roof: membrane and gravel inside the parapet, plant on sleepers, a hatch, skylights, cables. Throws no
 * shadow: in walk mode it would darken the whole floor. */
function roof(b: Builder, { minX, maxX, minZ, maxZ }: OfficeLayout["bounds"]) {
  const width = maxX - minX;
  const depth = maxZ - minZ;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const top = WALL_H + 0.2;
  b.box("concrete", "#8d8a86", [width + 0.44, 0.2, depth + 0.44], [cx, WALL_H + 0.1, cz], { r: 0 });
  b.geo("rubber", "#8b8781", new PlaneGeometry(width + 0.04, depth + 0.04), [cx, top + 0.006, cz], { rot: [-HALF_PI, 0, 0], metres: [width, depth] });
  // Lapped membrane seams, and a flashing strip round the edge.
  for (let x = minX + 1.5; x < maxX; x += 1.5) b.box("rubber", "#6a6763", [0.09, 0.008, depth], [x, top + 0.01, cz], { r: 0 });
  for (const s of [-1, 1]) {
    b.box("metal", "#7d8083", [width, 0.14, 0.02], [cx, top + 0.07, cz + s * (depth / 2 + 0.005)], { r: 0 });
    b.box("metal", "#7d8083", [0.02, 0.14, depth], [cx + s * (width / 2 + 0.005), top + 0.07, cz], { r: 0 });
  }
  const at = (fx: number, fz: number, turn: number, k: number, draw: (b: Builder) => void) => {
    b.plane("contact", "#000000", 3.2 * k, 2.6 * k, [cx + fx * width, top + 0.02, cz + fz * depth], { rot: [-HALF_PI, 0, 0] });
    b.group([cx + fx * width, top, cz + fz * depth], [0, turn, 0], () => draw(b), [k, k, k]);
  };
  at(-0.25, -0.2, 0, 1, ac);
  at(0.15, -0.25, HALF_PI, 0.8, ac);
  at(0.3, 0.15, 0, 1, vent);
  at(-0.1, 0.28, 1.2, 0.8, vent);
  at(-0.34, 0.16, 0, 0.8, (q) => {
    // The roof hatch, its lid ajar.
    q.box("metal", "#8f9296", [1.1, 0.34, 1.3], [0, 0.17, 0], { r: 0.02 });
    q.box("metal", "#a6a9ac", [1.2, 0.06, 1.4], [0, 0.5, -0.1], { r: 0.015, rot: [-0.25, 0, 0] });
  });
  for (const fx of [0.02, 0.4])
    at(fx, -0.02, 0, 0.9, (q) => {
      // A skylight: a kerb and a glazed ridge.
      q.box("metal", "#5c6066", [2, 0.24, 1.2], [0, 0.12, 0], { r: 0.015 });
      for (const s of [-1, 1]) q.box("ceramic", "#9fc4d8", [1.9, 0.02, 0.68], [0, 0.4, s * 0.29], { r: 0.004, rot: [s * 0.55, 0, 0] });
      for (let i = 0; i < 5; i++) for (const s of [-1, 1]) q.box("metal", "#3f4349", [0.035, 0.035, 0.7], [-0.93 + i * 0.465, 0.41, s * 0.29], { r: 0, rot: [s * 0.55, 0, 0] });
    });
  // Conduit from unit to unit on small blocks.
  const y = top + 0.09;
  b.tube("metal", "#a9adb2", [[cx - 0.25 * width + 1.2, y, cz - 0.2 * depth], [cx - 0.05 * width, y, cz - 0.2 * depth], [cx + 0.15 * width, y, cz - 0.25 * depth + 0.9]], 0.03, { seg: 7, steps: 20 });
  for (let i = 0; i < 5; i++) b.box("wood", "#7a6248", [0.12, 0.06, 0.2], [cx - 0.2 * width + i * width * 0.08, top + 0.03, cz - 0.2 * depth], { r: 0.006 });
}

/** The entrance: a steel and timber canopy on tie rods, its lamp, a stone step with a mat, the sign's board. */
function entrance(b: Builder, door: number, canopyX: number, signX: number, z: number) {
  b.group([canopyX, 2.5, z + 0.9], [0, 0, 0], () => {
    for (const s of [-1, 1]) {
      b.box("metal", IRON, [2.4, 0.12, 0.05], [0, 0, s * 0.675], { r: 0.008 });
      b.box("metal", IRON, [0.05, 0.12, 1.4], [s * 1.175, 0, 0], { r: 0.008 });
      b.tube("metal", IRON, [[s * 1.05, 0.05, 0.6], [s * 1.05, 0.62, -0.68]], 0.012, { seg: 7, steps: 2 });
      b.box("metal", IRON, [0.1, 0.12, 0.02], [s * 1.05, 0.62, -0.675], { r: 0.006 });
      for (const y of [0.59, 0.65]) b.cyl("metal", "#9aa0a6", 0.012, 0.012, 0.012, [s * 1.05 + 0.028, y, -0.66], { rot: [HALF_PI, 0, 0], seg: 6 });
    }
    for (let i = 0; i < 9; i++) b.box("wood", "#9a6b43", [0.245, 0.02, 1.3], [-1.03 + i * 0.2575, -0.03, 0], { r: 0.004 });
    b.box("metal", "#3a3f47", [2.36, 0.03, 1.36], [0, 0.045, 0], { r: 0.006 });
    b.box("metal", "#8d9297", [2.44, 0.03, 0.08], [0, -0.075, 0.7], { r: 0.01 }); // the drip edge
  });
  b.cyl("metal", IRON, 0.17, 0.17, 0.035, [door, 2.44, z + 0.7], { seg: 20 });
  b.box("stone", STONE, [2.0, 0.06, 0.6], [door, 0.03, z + 0.5], { r: 0.014 });
  b.box("carpet", "#4a4640", [1.1, 0.014, 0.42], [door, 0.067, z + 0.5], { r: 0.004 });
  b.box("rubber", "#26241f", [1.16, 0.008, 0.48], [door, 0.064, z + 0.5], { r: 0 });
  // The sign's board stands off the wall on pegs.
  b.box("metal", "#1f2227", [3.12, 0.55, 0.05], [signX, 2.8, z + 0.255], { r: 0.012 });
  for (const sx of [-1, 1])
    for (const sy of [-1, 1]) b.cyl("metal", "#c2a15a", 0.018, 0.018, 0.02, [signX + sx * 1.51, 2.8 + sy * 0.225, z + 0.29], { rot: [HALF_PI, 0, 0], seg: 10 });
}

/** The sidewalk's body down to the street, the curb stones, a drain, and the shade along the wall's foot. */
function curbs(b: Builder, { minX, maxX, minZ, maxZ }: OfficeLayout["bounds"]) {
  const sx0 = minX - SIDEWALK;
  const sx1 = maxX + SIDEWALK;
  const sz1 = maxZ + 0.2 + SIDEWALK;
  const h = -STREET_Y - 0.01;
  const body = (x0: number, x1: number, z0: number, z1: number) => b.box("concrete", CONCRETE, [x1 - x0, h, z1 - z0], [(x0 + x1) / 2, (STREET_Y - 0.01) / 2, (z0 + z1) / 2], { r: 0 });
  body(sx0, sx1, maxZ + 0.2, sz1);
  body(sx0, minX - 0.2, minZ - 0.2, maxZ + 0.2);
  body(maxX + 0.2, sx1, minZ - 0.2, maxZ + 0.2);
  // Curb stones about 1.8 m long, down to the street.
  const curbH = 0.03 - STREET_Y;
  const run = (from: number, to: number, place: (at: number, len: number) => void) => {
    const n = Math.max(1, Math.round((to - from) / 1.8));
    const len = (to - from) / n;
    for (let i = 0; i < n; i++) place(from + len * (i + 0.5), len - 0.012);
  };
  const y = STREET_Y + curbH / 2;
  run(sx0 - 0.1, sx1 + 0.1, (x, len) => b.box("stone", "#bdb6aa", [len, curbH, 0.2], [x, y, sz1], { r: 0.025 }));
  for (const x of [sx0, sx1]) run(minZ - 0.2, sz1 - 0.1, (z, len) => b.box("stone", "#bdb6aa", [0.2, curbH, len], [x, y, z], { r: 0.025 }));
  const wall = (w: number, d: number, x: number, z: number) => b.plane("contact", "#000000", w, d, [x, 0.02, z], { rot: [-HALF_PI, 0, 0] });
  wall(maxX - minX + 2.4, 2.4, (minX + maxX) / 2, maxZ + 0.3);
  wall(2.4, maxZ - minZ + 2.4, minX - 0.3, (minZ + maxZ) / 2);
  wall(2.4, maxZ - minZ + 2.4, maxX + 0.3, (minZ + maxZ) / 2);
}

/** Walk mode's ceiling: tiles in a metal grid, with a light panel in every sixth. Lamps are a second model. */
function ceilingGrid(b: Builder, { minX, maxX, minZ, maxZ }: OfficeLayout["bounds"], lamps: boolean) {
  const y = WALL_H - 0.012;
  const nx = Math.max(1, Math.round((maxX - minX) / 1.2));
  const nz = Math.max(1, Math.round((maxZ - minZ) / 1.2));
  const [w, d] = [(maxX - minX) / nx, (maxZ - minZ) / nz];
  if (!lamps) {
    for (let i = 1; i < nx; i++) b.box("paint", "#e9e4da", [0.03, 0.014, maxZ - minZ], [minX + i * w, y, (minZ + maxZ) / 2], { r: 0 });
    for (let j = 1; j < nz; j++) b.box("paint", "#e9e4da", [maxX - minX, 0.014, 0.03], [(minX + maxX) / 2, y, minZ + j * d], { r: 0 });
  }
  for (let i = 1; i < nx; i += 3)
    for (let j = 1; j < nz; j += 3) {
      const at = [minX + (i + 0.5) * w, y - 0.004, minZ + (j + 0.5) * d] as const;
      if (lamps) b.box("paper", "#fff6e6", [w - 0.14, 0.012, d - 0.14], at, { r: 0 });
      else b.box("metal", "#c9ccd0", [w - 0.05, 0.016, d - 0.05], [at[0], at[1] + 0.004, at[2]], { r: 0.004 });
    }
}

/** Opaque in the middle, transparent at the edge, so the street fades into the CSS backdrop. */
let fadeTexture: CanvasTexture | null = null;
function groundFade(): CanvasTexture {
  if (fadeTexture) return fadeTexture;
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d")!;
  const grad = g.createRadialGradient(size / 2, size / 2, size * 0.2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(1, "#000000");
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  fadeTexture = new CanvasTexture(canvas);
  fadeTexture.repeat.setScalar(1 / 90); // the street plane's coordinates are in metres
  return fadeTexture;
}

/** The company name in white on dark, sized to fit. System font only. `glow` draws the emissive map:
 * black background, white text, so only the letters light up after dark. */
function signTexture(name: string, glow = false): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 96;
  const g = canvas.getContext("2d")!;
  g.fillStyle = glow ? "#000000" : IRON;
  g.fillRect(0, 0, 512, 96);
  g.fillStyle = "#ffffff";
  g.textAlign = "center";
  g.textBaseline = "middle";
  let px = 56;
  const font = (p: number) => `600 ${p}px system-ui, "Segoe UI", sans-serif`;
  g.font = font(px);
  while (px > 18 && g.measureText(name).width > 470) g.font = font((px -= 2));
  g.fillText(name, 256, 50);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** A flat rectangle on the ground with its texture coordinates in metres of the world, so pieces line up. */
function groundPlane(x0: number, x1: number, z0: number, z1: number): PlaneGeometry {
  const g = new PlaneGeometry(x1 - x0, z1 - z0).rotateX(-HALF_PI).translate((x0 + x1) / 2, 0, (z0 + z1) / 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) g.attributes.uv.setXY(i, p.getX(i), -p.getZ(i));
  return g;
}

/** Step 1c-ii: the entrance lamp and the sign light up after dark (emissive only, no light objects). */
const LAMP: Record<Phase, number> = { morning: 0.5, day: 0.4, evening: 2.6, night: 4 };
// Round 10: only the letters glow now (signGlow below), so they can be brighter.
const SIGN_GLOW: Record<Phase, number> = { morning: 0, day: 0, evening: 1.2, night: 1.9 };
/** Round 10 (M8): the street and the sidewalk tops darken after dark. The sidewalk tint multiplies its joint map. */
const STREET: Record<Phase, string> = { morning: "#807f82", day: "#858588", evening: "#67676e", night: "#484a55" }; // City's ASPHALT
const SIDEWALK_TINT: Record<Phase, string> = { morning: "#ffffff", day: "#ffffff", evening: "#d8d4d0", night: "#9a98a6" };
const CEILING_LAMP: Record<Phase, number> = { morning: 1, day: 0.9, evening: 1.35, night: 1.6 };

function StreetPlane() {
  const geometry = useMemo(() => {
    const g = new PlaneGeometry(90, 90).rotateX(-HALF_PI);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 90, uv.getY(i) * 90);
    return g;
  }, []);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return <primitive object={geometry} attach="geometry" />;
}

const storeyTint = () => pick({ color: "#ffd27a", emissive: "#ffb640" }, { color: "#7debd8", emissive: "#1fcfb4" });

/** From the city view: point at a storey to see who works there, click it to go in. */
function StoreyPicker({ floors }: { floors: OfficeLayout[] }) {
  const outside = useStore((s) => s.cityView);
  const departments = useStore((s) => s.snapshot?.departments);
  const [over, setOver] = useState<number | null>(null);
  useEffect(() => {
    if (outside) return;
    setOver(null);
    document.body.style.cursor = "";
  }, [outside]);
  if (!outside) return null;
  const { minX, maxX, minZ, maxZ } = floors[0].bounds;
  const hovered = over === null ? undefined : floors[over];
  const names = hovered && [...(hovered.boss ? ["Your desk"] : []), ...(departments ?? []).filter((d) => hovered.departments.has(d.id)).map((d) => d.name)];
  return (
    <>
      {floors.map(({ floor }) => (
        <mesh
          key={floor}
          position={[(minX + maxX) / 2, floor * STOREY_H + (floor === floors.length - 1 ? 1.95 : STOREY_H / 2), (minZ + maxZ) / 2]}
          onClick={(e) => {
            if (e.delta > 4) return; // the end of a drag
            e.stopPropagation();
            useStore.getState().focusFloor(floor);
          }}
          onPointerOver={(e) => {
            e.stopPropagation();
            setOver(floor);
            document.body.style.cursor = "pointer";
          }}
          onPointerOut={() => {
            setOver((now) => (now === floor ? null : now));
            document.body.style.cursor = "";
          }}
          renderOrder={7}
        >
          <boxGeometry args={[maxX - minX + 0.9, floor === floors.length - 1 ? 3.9 : STOREY_H, maxZ - minZ + 0.9]} />
          <meshStandardMaterial {...storeyTint()} emissiveIntensity={0.5} transparent opacity={over === floor ? 0.34 : 0} depthWrite={false} colorWrite={over === floor} />
        </mesh>
      ))}
      {hovered && names && (
        <Label position={[(minX + maxX) / 2, hovered.floor * STOREY_H + WALL_H, maxZ + 0.6]} center zIndexRange={BUBBLE_Z} style={{ pointerEvents: "none" }}>
          <div className="storey-tag">
            <strong>{floors.length > 1 ? `Floor ${hovered.floor + 1}` : "Your office"}</strong>
            {names.slice(0, 4).join(", ")}
            {names.length > 4 ? ` +${names.length - 4}` : ""}
          </div>
        </Label>
      )}
    </>
  );
}

export const Exterior = memo(function Exterior({
  floors,
  name,
  walking,
  phase,
  innerGlass,
  busy,
  asking,
  askId,
}: {
  floors: OfficeLayout[];
  name: string;
  walking: boolean;
  phase: Phase;
  innerGlass: string; // Room's pane colour for the phase, for the inner front/right windows (Facade)
  busy: string; // zones with someone working, comma-joined ("boss" for the manager): lit windows at night
  asking: number; // approvals waiting: a ✋ pin over the roof in the outside view (round 11, roadmap 1c-vi)
  askId: string | undefined; // the first one, opened by the pin
}) {
  // The building stands on the ground floor's plan, whichever floor is shown inside.
  const layout = floors[0];
  const rise = (floors.length - 1) * STOREY_H;
  const group = useRef<Group>(null);
  const outside = useRef(false);
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null; // makeDefault sets it
  const aspect = useThree((s) => s.size.width / Math.max(1, s.size.height));
  const gl = useThree((s) => s.gl);
  // The camera-to-target distance at the normal framing (with the narrow-screen fit), kept current.
  const framed = useRef(0);
  framed.current = framing(layout, aspect).distance * FRAMING_LENGTH;

  // Walk mode has no orbit controls: the shell is always there (the boss walks out through the door), and
  // the labels stay (WalkControls hides them on the street itself). Back in office view, the distance
  // rule below takes over on the next frame.
  // Roadmap 3c-i-a: the sidewalk furniture loads the first time the building is seen from outside (or walked),
  // never in a session that stays in office view. One re-render, once.
  const [seen, setSeen] = useState(false);
  const seenRef = useRef(false);
  const markSeen = () => {
    if (seenRef.current) return;
    seenRef.current = true;
    setSeen(true);
  };
  // ?view=outside: start the furniture chunk with the first frames, not after the first outside frame (headless
  // ?fps lines were stale in round 12). App sets startOutside after our first render and CameraRig clears it,
  // so subscribe (synchronous) instead of reading it once. Office view is unaffected: only that link sets it.
  useEffect(() => {
    if (useStore.getState().startOutside) markSeen();
    return useStore.subscribe((s) => {
      if (s.startOutside) markSeen();
    });
  }, []);

  useEffect(() => {
    outside.current = false;
    if (group.current) group.current.visible = walking;
    if (walking) markSeen();
    gl.domElement.closest(".scene-canvas")?.classList.remove("scene--outside");
    useStore.setState({ cityView: false });
  }, [walking, gl]);

  useFrame(({ camera }) => {
    if (walking) return;
    const target = controls?.target;
    if (!target || !group.current) return;
    const d = camera.position.distanceTo(target);
    const b = layout.bounds;
    const past = Math.max(b.minX - target.x, target.x - b.maxX, b.minZ - target.z, target.z - b.maxZ);
    const next = past > AWAY || d > (outside.current ? HIDE_AT : SHOW_AT) * framed.current;
    if (next === outside.current) return;
    if (next) markSeen();
    outside.current = next;
    group.current.visible = next;
    // drei <Html> isn't hidden by meshes, so bubbles and signs would float over the roof: hide them too.
    gl.domElement.closest(".scene-canvas")?.classList.toggle("scene--outside", next);
    useStore.setState({ cityView: next });
  });
  useEffect(() => () => void gl.domElement.closest(".scene-canvas")?.classList.remove("scene--outside"), [gl]);

  const { minX, maxX, minZ, maxZ } = layout.bounds;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const door = layout.door[0];

  // The sign and canopy stay on the front wall even when the door is near the corner.
  const signX = Math.min(door, maxX + 0.22 - 1.5);
  const canopyX = Math.min(door, maxX + 0.22 - 1.2);

  // The building, part by part (rebuilt when a hire changes the floor plan).
  const size = [minX, maxX, minZ, maxZ, door];
  const walls = useModel((b) => shell(b, layout, rise), [...size, rise], 0.8);
  const upper = useModel((b) => storeys(b, layout, floors.length), [...size, rise], 1);
  const fitted = useModel((b) => fittings(b, layout, rise), [...size, rise], 0.8);
  const top = useModel((b) => roof(b, layout.bounds), size, 1);
  const entry = useModel((b) => entrance(b, door, canopyX, signX, maxZ), [...size, canopyX, signX], 0.85);
  const ground = useModel((b) => curbs(b, layout.bounds), size, 1);
  const grid = useModel((b) => ceilingGrid(b, layout.bounds, false), size, 1);
  const panels = useModel((b) => ceilingGrid(b, layout.bounds, true), size, 1);

  const flats = useMemo(() => {
    const out = maxZ + 0.2;
    return {
      paving: [
        groundPlane(minX - SIDEWALK, maxX + SIDEWALK, out, out + SIDEWALK), // an apron in front…
        groundPlane(minX - SIDEWALK, minX - 0.2, minZ - 0.2, out), // … and strips down both sides
        groundPlane(maxX + 0.2, maxX + SIDEWALK, minZ - 0.2, out),
      ],
      ceiling: groundPlane(minX, maxX, minZ, maxZ),
    };
  }, [minX, maxX, minZ, maxZ]);
  useEffect(() => () => [...flats.paving, flats.ceiling].forEach((g) => g.dispose()), [flats]);
  const mats = useMemo(() => {
    const street = pbrMaterial("asphalt");
    Object.assign(street, { alphaMap: groundFade(), transparent: true, depthWrite: false });
    const ceiling = pbrMaterial("plaster", air("#f7f2ea"));
    ceiling.emissive.set(air("#f7f2ea"));
    ceiling.emissiveIntensity = 0.3;
    const lamp = pbrMaterial("paper", "#fff3df");
    lamp.emissive.set(air("#ffd9a0"));
    const panel = pbrMaterial("paper");
    panel.emissive.set(air("#fff0d8"));
    return { paving: pbrMaterial("pavers"), street, ceiling, lamp, panel };
  }, []);
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);
  useEffect(() => {
    mats.paving.color.set(CONCRETE).multiply(new Color(SIDEWALK_TINT[phase]));
    mats.street.color.set(STREET[phase]);
    mats.lamp.emissiveIntensity = LAMP[phase];
    mats.panel.emissiveIntensity = CEILING_LAMP[phase];
  }, [mats, phase]);

  const sign = useMemo(() => signTexture(name.trim() || "Office"), [name]);
  useEffect(() => () => sign.dispose(), [sign]);
  const signGlow = useMemo(() => signTexture(name.trim() || "Office", true), [name]);
  useEffect(() => () => signGlow.dispose(), [signGlow]);

  return (
    <>
    {asking > 0 && (
      // Outside view only: CSS shows it under .scene--outside (drei <Html> ignores the group's `visible`).
      // No distanceFactor: it keeps one size at 45–86 m.
      <Label position={[cx, WALL_H + 2.6 + rise, cz]} center zIndexRange={BUBBLE_Z}>
        <button className="roof-ask" onClick={() => askId && useStore.getState().selectTask(askId)}>
          ✋ {asking} need{asking === 1 ? "s" : ""} your OK
        </button>
      </Label>
    )}
    <group ref={group} visible={false}>
      <ModelMesh model={walls} />
      {/* On foot the upper storeys throw no shadow: it would darken the room, which has no roof for the sun. */}
      <ModelMesh model={upper} cast={!walking} />
      <ModelMesh model={fitted} />
      <ModelMesh model={top} cast={false} position-y={rise} />
      {!walking && <StoreyPicker floors={floors} />}
      <ModelMesh model={entry} />
      <ModelMesh model={ground} cast={false} />
      {/* Step 1c-iii: a ceiling for walk mode, under the roof slab (y 3.0–3.2). Facing down, it's lit by the
          hemisphere's ground colour (tan by day, mauve at night), hence the emissive lift. No shadows: it would
          darken the whole floor. */}
      <mesh geometry={flats.ceiling} material={mats.ceiling} position-y={WALL_H - 0.01} scale-y={-1} />
      <ModelMesh model={grid} cast={false} />
      {panels.map((p) => (
        <mesh key={p.surface} geometry={p.geometry} material={mats.panel} />
      ))}
      <Facade floors={floors} phase={phase} innerGlass={innerGlass} busy={busy} />
      {/* The company name over the door, above the canopy; its letters glow after dark. */}
      <mesh position={[signX, 2.8, maxZ + 0.283]}>
        <planeGeometry args={[3, 0.45]} />
        <meshStandardMaterial
          map={sign}
          emissiveMap={signGlow}
          emissive="#ffffff"
          emissiveIntensity={SIGN_GLOW[phase]}
          roughness={0.35}
          metalness={0.3}
        />
      </mesh>
      {/* The lamp under the canopy, and the lanterns by the door (emissive; Atmosphere's spotlight does the lighting). */}
      <mesh position={[door, 2.42, maxZ + 0.7]} scale={[1, 0.3, 1]} material={mats.lamp}>
        <sphereGeometry args={[0.13, 18, 10]} />
      </mesh>
      {[-1, 1].map((s) => {
        const x = door + s * (DOOR_HALF + 0.42);
        return (
          Math.abs(x - cx) < (maxX - minX) / 2 - 0.28 && (
            <mesh key={s} position={[x, 1.93, maxZ + 0.36]} material={mats.lamp}>
              <cylinderGeometry args={[0.05, 0.045, 0.16, 6]} />
            </mesh>
          )
        );
      })}
      {flats.paving.map((g) => (
        <mesh key={g.uuid} geometry={g} material={mats.paving} position-y={0.012} receiveShadow />
      ))}
      {/* The street: one plane that fades out at the edge into the backdrop. */}
      <mesh position={[cx, STREET_Y, cz]} material={mats.street} receiveShadow>
        <StreetPlane />
      </mesh>
      <Beacon layout={layout} phase={phase} rise={rise} asking={asking > 0} />
      {/* Meshes only (no <Html>), so the group's `visible` hides them in office view. */}
      {seen && (
        <Suspense fallback={null}>
          <StreetFurniture layout={layout} phase={phase} name={name} />
        </Suspense>
      )}
      {seen && (
        <Suspense fallback={null}>
          <City layout={layout} phase={phase} name={name} />
        </Suspense>
      )}
    </group>
    </>
  );
});
