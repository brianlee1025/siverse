// Roadmap 3c-i-b: the corner's traffic signal as a pure clock. No React, no three.
// Only lazy chunks import this (StreetFurniture, PlanDebug, traffic), never the main bundle.
// One 90 s cycle, inside NYC DOT's usual 45-120 s (nyc.gov/html/dot/html/infrastructure/signals.shtml).
// Date.now() drives it, so every browser shows the same light (within its clock skew).
// Round 15 (5a-iii-a): pedestrian phases with a 4 s leading interval (LPI), so both all-reds are now 4 s.

export type Lamp = "green" | "yellow" | "red";
export const CYCLE_MS = 90_000;

// [end of phase in s, avenue, street]. The avenue gets the longer green (wider road), and every hand-over
// passes through a 4 s all-red (55-59 s, 88-2 s): the walkers' head start on the next green.
const PHASES: [number, Lamp, Lamp][] = [
  [2, "red", "red"], // with 88-90: 4 s all-red, the avenue walkers' lead
  [52, "green", "red"], // avenue green 50 s
  [55, "yellow", "red"],
  [59, "red", "red"], // 4 s all-red, the street walkers' lead
  [85, "red", "green"], // street green 26 s
  [88, "red", "yellow"],
  [90, "red", "red"],
];

const secondsOf = (ms: number) => (((ms % CYCLE_MS) + CYCLE_MS) % CYCLE_MS) / 1000; // safe for negative ms

export function signalAt(ms: number): { avenue: Lamp; street: Lamp; changesIn: number } {
  const t = secondsOf(ms);
  const p = PHASES.find(([end]) => t < end) ?? PHASES[PHASES.length - 1];
  return { avenue: p[1], street: p[2], changesIn: Math.max(0, (p[0] - t) * 1000) };
}

export type Ped = "walk" | "flash" | "dont";

// [end in s, along the avenue (crossing a street), along the street (crossing the avenue)].
// Clearances at 1.2 m/s: a street (18 m) 15 s, the avenue (30 m) 25 s. WALK starts at the all-red before the
// parallel green, and the flashing hand ends at least 4 s before the crossing traffic's green.
const PED: [number, Ped, Ped][] = [
  [37, "walk", "dont"], // WALK began at 88 s: 4 s before the avenue green
  [52, "flash", "dont"], // 15 s clearance, over 7 s before the street green (59)
  [55, "dont", "dont"],
  [63, "dont", "walk"], // 8 s WALK, 4 s before the street green
  [88, "dont", "flash"], // 25 s clearance, 4 s before the avenue green (2)
  [90, "walk", "dont"],
];

/** The walk signals at a moment. `countdown` is the whole seconds left on whichever hand is flashing, else 0. */
export function walkAt(ms: number): { alongAvenue: Ped; alongStreet: Ped; countdown: number } {
  const t = secondsOf(ms);
  const p = PED.find(([end]) => t < end) ?? PED[PED.length - 1];
  const flashing = p[1] === "flash" || p[2] === "flash";
  return { alongAvenue: p[1], alongStreet: p[2], countdown: flashing ? Math.ceil(p[0] - t) : 0 };
}
