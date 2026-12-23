// Round 14 (roadmap 5a-i): the city's moving cars as a pure simulation. No React, no three, no store.
// Only lazy chunks import this (City, PlanDebug, WalkControls), never the main bundle.
//
// Each lane is one-way (cityGrid.traffic). Cars follow the Intelligent Driver Model (Treiber, Hennecke &
// Helbing 2000; parameters as in Treiber & Kesting, "Traffic Flow Dynamics", 2013): a red light is a stopped
// "leader" at the stop bar, and so is a walker standing in the lane. A car never enters a crossing it can't
// clear ("don't block the box"). Cars leave at the end of the drawn city and come back at its start.
//
// Everything is in "travel coordinates" u = dir · s, so every lane runs forwards.

import type { Box } from "./colliders";
import { CAR_L, CAR_W, type Lane } from "./cityGrid";
import { signalAt } from "./signals";

export interface Car {
  lane: number;
  s: number; // centre, along the lane's axis (world)
  v: number; // m/s, ≥ 0
  color: string;
  cab: boolean;
  hidden: boolean; // waiting at the lane's start for room
}
export interface Traffic {
  lanes: Lane[];
  cars: Car[];
  byLane: number[][]; // car indices per lane, front-most first
}

export const V0 = 11.2; // 25 mph, NYC's default limit
const A = 1.2;
const B = 2;
const T = 1.4;
const S0 = 2;
const L = CAR_L;
const SQRT_AB = 2 * Math.sqrt(A * B);
const CLAMP = 0.3; // the front never comes closer than this to what it follows
const WALKER_HALF = CAR_W / 2 + 1.2;
const WALKER_AHEAD = 40;
const ALL_RED_S = 2; // signals.ts: 55-59 s and 88-2 s are 4 s; 2 is the safe floor

/** Shared by City (writes `traffic`) and WalkControls (writes `walker`, reads the cars). */
export const live: { traffic: Traffic | null; walker: { x: number; z: number } | null } = { traffic: null, walker: null };

export function createTraffic(lanes: Lane[]): Traffic {
  const cars: Car[] = [];
  const byLane: number[][] = lanes.map((lane, li) => {
    const idx = lane.cars.map((c) => {
      cars.push({ lane: li, s: c.s, v: V0, color: c.color, cab: c.cab, hidden: false });
      return cars.length - 1;
    });
    return idx.sort((p, q) => lane.dir * (cars[q].s - cars[p].s));
  });
  return { lanes, cars, byLane };
}

const start = (lane: Lane) => (lane.dir > 0 ? lane.from : -lane.to);
const end = (lane: Lane) => (lane.dir > 0 ? lane.to : -lane.from);

/** IDM acceleration towards a leader `gap` m ahead (bumper to bumper) going at `vl`. */
function idm(v: number, gap: number, vl: number): number {
  const s = S0 + v * T + (v * (v - vl)) / SQRT_AB;
  const g = Math.max(gap, 0.01);
  return A * (1 - (v / V0) ** 4 - (Math.max(0, s) / g) ** 2);
}

/** One step. dt ≤ 0.1 s (the caller clamps it). `offsets` = grid.intersections' offsets. */
export function stepTraffic(t: Traffic, dt: number, nowMs: number, offsets: number[], walker: { x: number; z: number } | null): void {
  const lamps = offsets.map((o) => signalAt(nowMs - o));
  t.lanes.forEach((lane, li) => {
    const order = t.byLane[li];
    if (!order.length) return;
    const dir = lane.dir;
    const u0 = start(lane);
    const u1 = end(lane);
    // The walker, in this lane's travel coordinates (only when they stand in it).
    let wu: number | null = null;
    if (walker) {
      const lat = lane.axis === "x" ? walker.z : walker.x;
      if (Math.abs(lat - lane.fixed) < WALKER_HALF) wu = dir * (lane.axis === "x" ? walker.x : walker.z);
    }
    for (let k = 0; k < order.length; k++) {
      const car = t.cars[order[k]];
      const ahead = k > 0 ? t.cars[order[k - 1]] : null;
      if (car.hidden) {
        // Waiting at the start: go once the car ahead has left room (it's never hidden: hidden cars are a tail).
        if (!ahead || ahead.hidden) continue;
        if (dir * ahead.s - u0 >= L + S0 + 6) {
          car.hidden = false;
          car.s = dir * u0;
          car.v = ahead.v;
        }
        continue;
      }
      const u = dir * car.s;
      const front = u + L / 2;
      let acc = A * (1 - (car.v / V0) ** 4); // free road
      let limit = Infinity; // the hard clamp: the nearest point the front must stay behind
      const follow = (point: number, vl: number) => {
        acc = Math.min(acc, idm(car.v, point - front, vl));
        limit = Math.min(limit, point);
      };
      if (ahead && !ahead.hidden) follow(dir * ahead.s - L / 2, ahead.v);
      for (const stop of lane.stops) {
        const bar = dir * stop.bar;
        if (front > bar) continue; // already past this one
        if (bar - front > 120) break; // stops are in travel order: the rest are further still
        const sig = lamps[stop.at];
        const lamp = sig[lane.road];
        const gap = bar - front;
        const far = Math.max(dir * stop.box[0], dir * stop.box[1]);
        // Yellow: stop if you comfortably can, and also if you couldn't clear the whole box (rear past its far
        // edge) before the cross street's green (the rest of the yellow plus the all-red). A hard stop is allowed.
        const clears = (far + L - front) / Math.max(car.v, 0.1) < sig.changesIn / 1000 + ALL_RED_S;
        let hold = lamp === "red" || (lamp === "yellow" && (gap > (car.v * car.v) / (2 * B) || !clears));
        if (!hold) {
          // Don't block the box: is there room for a whole car past the far edge (where the car beyond will stop)?
          for (let j = k - 1; j >= 0; j--) {
            const o = t.cars[order[j]];
            if (o.hidden) continue;
            const rear = dir * o.s - L / 2;
            if (rear < far) continue;
            if (rear + (o.v * o.v) / (2 * B) - far < L + S0) hold = true;
            break;
          }
        }
        if (hold) follow(bar, 0);
        break; // only the next stop matters
      }
      if (wu !== null && wu > front && wu - front < WALKER_AHEAD) follow(wu - 0.5, 0);
      let v = Math.max(0, car.v + acc * dt);
      let next = front + v * dt;
      if (next > limit - CLAMP) {
        next = Math.max(front, limit - CLAMP);
        v = 0;
      }
      car.v = v;
      car.s = dir * (next - L / 2);
    }
    // Wrap: the front car past the end goes back to the start, behind everyone.
    const first = t.cars[order[0]];
    if (!first.hidden && dir * first.s > u1) {
      const id = order.shift()!;
      const last = order.length ? t.cars[order[order.length - 1]] : null;
      first.s = dir * u0;
      first.hidden = !!last && (last.hidden || dir * last.s - u0 < L + S0 + 6);
      first.v = last && !first.hidden ? Math.min(V0, last.v + 2) : V0;
      order.push(id);
    }
  });
}

export interface TrafficCheck {
  cars: number;
  overlaps: number;
  redRuns: number;
  conflicts: number;
  stalls: number;
  seconds: number;
}

/** Round 14 (R3, ?plan): run a fresh simulation headless, `seconds` long in 0.1 s steps, no walker, on a fixed
 * clock (no Date.now()), and count what must never happen. Each count is "steps × cars" (or crossings). */
export function checkTraffic(lanes: Lane[], offsets: number[], seconds: number): TrafficCheck {
  const t = createTraffic(lanes);
  const dt = 0.1;
  const moved = t.cars.map(() => 0);
  const out: TrafficCheck = { cars: t.cars.length, overlaps: 0, redRuns: 0, conflicts: 0, stalls: 0, seconds };
  const inBox = offsets.map(() => ({ avenue: false, street: false }));
  for (let step = 0; step < seconds / dt; step++) {
    const nowMs = step * dt * 1000;
    const before = t.cars.map((c) => t.lanes[c.lane].dir * c.s + CAR_L / 2);
    stepTraffic(t, dt, nowMs, offsets, null);
    const lamps = offsets.map((o) => signalAt(nowMs - o));
    for (const b of inBox) b.avenue = b.street = false;
    t.lanes.forEach((lane, li) => {
      const order = t.byLane[li];
      for (let k = 0; k < order.length; k++) {
        const id = order[k];
        const car = t.cars[id];
        if (car.hidden) continue;
        const u = lane.dir * car.s;
        const front = u + CAR_L / 2;
        const was = before[id];
        if (front >= was) {
          moved[id] += front - was;
          for (const stop of lane.stops) {
            const bar = lane.dir * stop.bar;
            if (was <= bar && front > bar && lamps[stop.at][lane.road] === "red") out.redRuns++;
          }
        } // else it wrapped back to the start this step
        const ahead = k > 0 ? t.cars[order[k - 1]] : null;
        if (ahead && !ahead.hidden && lane.dir * ahead.s - CAR_L / 2 - front < 0) out.overlaps++;
        for (const stop of lane.stops) {
          const b0 = Math.min(lane.dir * stop.box[0], lane.dir * stop.box[1]);
          const b1 = Math.max(lane.dir * stop.box[0], lane.dir * stop.box[1]);
          if (front > b0 && u - CAR_L / 2 < b1) inBox[stop.at][lane.road] = true;
        }
      }
    });
    for (const b of inBox) if (b.avenue && b.street) out.conflicts++;
  }
  out.stalls = moved.filter((m) => m < 100).length;
  return out;
}

/** Draw scale: cars grow in over their first 10 m and shrink over their last, so nothing pops. */
export function carScale(t: Traffic, car: Car): number {
  if (car.hidden) return 0;
  const lane = t.lanes[car.lane];
  const u = lane.dir * car.s;
  return Math.max(0, Math.min(1, (end(lane) - u) / 10, (u - start(lane)) / 10));
}

/** Boxes for every visible car within r of (x, z), into a reused array. */
export function carBoxesNear(t: Traffic, x: number, z: number, r: number, out: Box[]): Box[] {
  out.length = 0;
  for (const car of t.cars) {
    if (car.hidden) continue;
    const lane = t.lanes[car.lane];
    const cx = lane.axis === "x" ? car.s : lane.fixed;
    const cz = lane.axis === "x" ? lane.fixed : car.s;
    if (Math.abs(cx - x) > r || Math.abs(cz - z) > r) continue;
    const hx = lane.axis === "x" ? L / 2 : CAR_W / 2;
    const hz = lane.axis === "x" ? CAR_W / 2 : L / 2;
    out.push({ minX: cx - hx, maxX: cx + hx, minZ: cz - hz, maxZ: cz + hz });
  }
  return out;
}
