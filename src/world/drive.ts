// GTA round (2026-11-29): driving, as pure maths. No React, no three, no store. Only lazy chunks import this
// (WalkControls, PlayerCars, MapHud), never the main bundle.
//
// Arcade handling, not a simulation: a kinematic "bicycle" model (heading rate = v · tan(steer) / wheelbase),
// with the steering lock shrinking as speed grows (the trick almost every racing game uses, so the car is
// twitchy in a car park and calm on an avenue), throttle that fades towards top speed, hard brakes, reverse,
// rolling drag and a handbrake. Collisions: the car is three circles along its length, pushed out of every
// axis-aligned box (curbs, buildings, parked and moving cars), in sub-steps of ≤ 0.2 m so nothing tunnels at
// top speed (26 m/s × 0.05 s = 1.3 m a frame → 7 sub-steps).

import type { Box } from "./colliders";
import type { CityGrid } from "./cityGrid";

export const CAR = { L: 4.4, W: 1.85 } as const;
const WHEELBASE = 2.7;
export const TOP = 26; // m/s ≈ 94 km/h
const TOP_REVERSE = 7;
const ACCEL = 7.5;
const BRAKE = 16;
const ROLL = 1.4; // coasting
const HANDBRAKE = 11;
const STEER_LOCK = 0.62; // rad at a standstill
const STEER_FADE = 9; // m/s: the lock halves by here
const STEER_RATE = 3.2; // rad/s towards the wheel's target
const CIRCLE_R = 0.95;
const CIRCLES = [-1.3, 0, 1.3]; // along the car, + = forward
const SUB = 0.2;

export interface PlayerCar {
  x: number;
  z: number;
  yaw: number; // as the walk camera: 0 faces −z, forward = (−sin, −cos)
  v: number; // m/s along forward (negative = reversing)
  steer: number;
  color: string;
}
export interface DriveInput {
  throttle: boolean;
  brake: boolean;
  left: boolean;
  right: boolean;
  handbrake: boolean;
}

export interface Waypoint {
  x: number;
  z: number;
  label?: string; // a place picked by name; otherwise the street it's on
}

/** Shared between WalkControls (writes the pose, reads the waypoint), MapHud (draws, sets the waypoint) and
 * PlayerCars (draws the cars). Module state: it survives leaving walk mode, so a car stays where you left it. */
export const drive: {
  grid: CityGrid | null;
  cars: PlayerCar[];
  carsFor: CityGrid | null; // which grid the cars were spawned for
  active: number; // the car you're in, or −1
  player: { x: number; z: number; yaw: number };
  waypoint: Waypoint | null;
  route: [number, number][];
  mapOpen: boolean;
  arrived: number; // Date.now() of the last arrival (the HUD flashes "Arrived")
} = { grid: null, cars: [], carsFor: null, active: -1, player: { x: 0, z: 0, yaw: 0 }, waypoint: null, route: [], mapOpen: false, arrived: 0 };

const COLORS = ["#b3261e", "#1f5fa8", "#e3e3df"];

/** Spawn (or keep) the drivable cars for this grid. */
export function ensureCars(grid: CityGrid) {
  if (drive.carsFor === grid) return;
  drive.carsFor = grid;
  drive.active = -1;
  drive.cars = grid.spawns.map((s, i) => ({ x: s.x, z: s.z, yaw: s.yaw, v: 0, steer: 0, color: COLORS[i % COLORS.length] }));
}

export const forward = (yaw: number): [number, number] => [-Math.sin(yaw), -Math.cos(yaw)];

/** The car's axis-aligned bounds (for the walker and for the other cars). */
export function carBox(c: PlayerCar, pad = 0): Box {
  const s = Math.abs(Math.sin(c.yaw));
  const k = Math.abs(Math.cos(c.yaw));
  const hx = (k * CAR.W + s * CAR.L) / 2 + pad;
  const hz = (s * CAR.W + k * CAR.L) / 2 + pad;
  return { minX: c.x - hx, maxX: c.x + hx, minZ: c.z - hz, maxZ: c.z + hz };
}

/** Push a circle out of a box; returns the push (or null). */
function pushOut(x: number, z: number, r: number, b: Box): [number, number] | null {
  const cx = Math.max(b.minX, Math.min(x, b.maxX));
  const cz = Math.max(b.minZ, Math.min(z, b.maxZ));
  const dx = x - cx;
  const dz = z - cz;
  const d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return null;
  if (d2 > 1e-8) {
    const d = Math.sqrt(d2);
    return [(dx / d) * (r - d), (dz / d) * (r - d)];
  }
  // The centre is inside the box: out along the shortest axis.
  const left = x - b.minX;
  const right = b.maxX - x;
  const up = z - b.minZ;
  const down = b.maxZ - z;
  const m = Math.min(left, right, up, down);
  if (m === left) return [-(left + r), 0];
  if (m === right) return [right + r, 0];
  if (m === up) return [0, -(up + r)];
  return [0, down + r];
}

/** One frame of driving. `boxes`: everything solid near the car. Returns the hardest impact (m/s), for a bump. */
export function stepCar(c: PlayerCar, input: DriveInput, dt: number, boxes: Box[]): number {
  // Speed.
  if (input.throttle && !input.brake) {
    if (c.v < -0.3) c.v = Math.min(0, c.v + BRAKE * dt);
    else c.v += ACCEL * Math.max(0, 1 - c.v / TOP) * dt;
  } else if (input.brake && !input.throttle) {
    if (c.v > 0.3) c.v = Math.max(0, c.v - BRAKE * dt);
    else c.v -= ACCEL * 0.6 * Math.max(0, 1 + c.v / TOP_REVERSE) * dt;
  } else {
    const drop = (ROLL + 0.02 * c.v * c.v) * dt;
    c.v = Math.abs(c.v) <= drop ? 0 : c.v - Math.sign(c.v) * drop;
  }
  if (input.handbrake) {
    const drop = HANDBRAKE * dt;
    c.v = Math.abs(c.v) <= drop ? 0 : c.v - Math.sign(c.v) * drop;
  }
  // Steering: a lock that shrinks with speed, eased towards the wheel's target (and back to centre).
  const lock = STEER_LOCK / (1 + Math.abs(c.v) / STEER_FADE);
  const want = ((input.left ? 1 : 0) - (input.right ? 1 : 0)) * lock;
  const step = STEER_RATE * dt;
  c.steer += Math.max(-step, Math.min(step, want - c.steer));
  // The handbrake swings the tail a little (arcade).
  const yawRate = (c.v * Math.tan(c.steer)) / WHEELBASE * (input.handbrake && Math.abs(c.v) > 4 ? 1.5 : 1);

  // Move in sub-steps, resolving collisions after each.
  const dist = Math.abs(c.v * dt);
  const n = Math.max(1, Math.ceil(dist / SUB));
  let impact = 0;
  for (let i = 0; i < n; i++) {
    c.yaw += (yawRate * dt) / n;
    const [fx, fz] = forward(c.yaw);
    c.x += (fx * c.v * dt) / n;
    c.z += (fz * c.v * dt) / n;
    for (let pass = 0; pass < 2; pass++) {
      let hit = false;
      for (const off of CIRCLES) {
        const px = c.x + fx * off;
        const pz = c.z + fz * off;
        for (const b of boxes) {
          const p = pushOut(px, pz, CIRCLE_R, b);
          if (!p) continue;
          hit = true;
          c.x += p[0];
          c.z += p[1];
          // How hard we drove into it: the speed along the push's normal.
          const len = Math.hypot(p[0], p[1]) || 1;
          const into = -(fx * c.v * p[0] + fz * c.v * p[1]) / len;
          if (into > 0) {
            impact = Math.max(impact, into);
            const head = into / Math.max(Math.abs(c.v), 0.01); // 1 = head-on, 0 = a scrape
            c.v = head > 0.7 ? -c.v * 0.15 : c.v * (1 - 0.6 * head);
          }
        }
      }
      if (!hit) break;
    }
  }
  return impact;
}

/** Where the driver gets out: the left door first (US cars), then the right, behind, in front. */
export function exitSpots(c: PlayerCar): [number, number][] {
  const [fx, fz] = forward(c.yaw);
  const rx = -fz; // right = forward rotated −90° on the ground: (cos, −sin)
  const rz = fx;
  const side = CAR.W / 2 + 0.55;
  const end = CAR.L / 2 + 0.6;
  return [
    [c.x - rx * side, c.z - rz * side],
    [c.x + rx * side, c.z + rz * side],
    [c.x - fx * end, c.z - fz * end],
    [c.x + fx * end, c.z + fz * end],
  ];
}
