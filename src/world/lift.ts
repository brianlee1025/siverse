import { LIFT_D, LIFT_W, type Lift } from "../layout";
import { motion } from "../motion";
import type { Box } from "./colliders";

// The lift's mechanics: module state that WalkControls steps once a frame and Lift.tsx draws, like drive.ts for the
// cars. Every floor has the same room, so a ride is: doors shut, the floor behind them changes, doors open.

export const DOORWAY = 1.1; // m wide
export const DOOR_H = 2.15;
/** The front wall's thickness: the doors run inside it. */
export const FRONT = 0.16;
const DOOR_TIME = 0.95; // s to open or shut
const REACH = 1.5; // m from the doorway: the doors open for you
const RADIUS = 0.25; // you

interface Ride {
  from: number;
  to: number;
  /** Seconds since the doors shut. */
  t: number;
  /** Seconds the trip takes, by how many floors it is. */
  length: number;
  moved: boolean;
}

export const lift = {
  /** 0 shut, 1 open. */
  open: 0,
  ride: null as Ride | null,
  /** The floor on the displays. */
  shown: 0,
  /** Which way it's going: 1 up, −1 down, 0 standing. */
  way: 0,
  /** How far the cab trembles, in metres. */
  shake: 0,
  /** Seconds the doors stay open for one of the team (passLift). */
  passing: 0,
};

/** Standing in the cab, clear of the doors. */
export const inCab = ({ x, front }: Lift, px: number, pz: number) => Math.abs(px - x) < LIFT_W / 2 && pz < front - FRONT - RADIUS && pz > front - LIFT_D;

/** The doorway, while the doors aren't open enough to walk through. */
export const liftDoor = ({ x, front }: Lift): Box | null =>
  lift.open > 0.8 && !lift.ride ? null : { minX: x - DOORWAY / 2, maxX: x + DOORWAY / 2, minZ: front - FRONT, maxZ: front };

/** One of the team walking at the lift: calls the doors, and says whether they may walk on (or have to wait for them). */
export function passLift({ x, front }: Lift, px: number, pz: number): boolean {
  if (Math.abs(px - x) > LIFT_W / 2 || pz > front + 1.4) return true;
  lift.passing = 0.5;
  return lift.open > 0.7 || pz > front + 0.45; // room to stand in front of them
}

/** The doors, one frame on: open for you (`near`) or for the team, shut for a ride. */
export function stepDoors(near: boolean, delta: number) {
  lift.passing = Math.max(0, lift.passing - delta);
  const target = !lift.ride && (near || lift.passing > 0) ? 1 : 0;
  const step = delta / DOOR_TIME;
  lift.open = target > lift.open ? Math.min(target, lift.open + step) : Math.max(target, lift.open - step);
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * One frame. `to` is the floor that was picked. Calls `move` halfway there, when the floor behind the doors should
 * change, and `arrive` when the ride is over.
 */
export function stepLift(at: Lift, px: number, pz: number, floor: number, to: number | null, delta: number, move: (floor: number) => void, arrive: () => void) {
  const inside = inCab(at, px, pz);
  if (to !== null && !lift.ride) {
    if (to === floor || !inside) arrive();
    else lift.ride = { from: floor, to, t: 0, length: motion.reduced ? 0.4 : Math.min(4.2, 1.5 + 0.6 * Math.abs(to - floor)), moved: false };
  }
  const ride = lift.ride;
  stepDoors(Math.hypot(px - at.x, pz - at.front) < REACH || inside, delta);
  lift.shake = 0;
  if (!ride) {
    lift.shown = floor;
    lift.way = 0;
    return;
  }
  lift.way = Math.sign(ride.to - ride.from);
  if (lift.open > 0) return;
  ride.t += delta;
  const k = Math.min(1, ride.t / ride.length);
  lift.shown = Math.round(ride.from + (ride.to - ride.from) * smooth(k));
  // It sinks or lifts a touch as it sets off and stops, and hums in between.
  if (!motion.reduced) lift.shake = lift.way * -0.02 * Math.sin(k * Math.PI * 2) + 0.0012 * Math.sin(ride.t * 55) * Math.sin(k * Math.PI);
  if (!ride.moved && k >= 0.5) {
    ride.moved = true;
    move(ride.to);
  }
  if (k >= 1) {
    lift.ride = null;
    arrive();
  }
}

/** Leaving walk mode: shut, and standing where it is. */
export function resetLift() {
  lift.open = 0;
  lift.ride = null;
  lift.shake = 0;
  lift.way = 0;
  lift.passing = 0;
}
