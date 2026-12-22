import type { Department } from "../shared/types";

// Office floor plan, in world units (1 unit ≈ 1 metre). The floor is a grid of zones: the boss's
// office takes the first cell and every department gets the next one. Workers enter through the
// door at the front-right and walk along corridors to their desk, so they never cut through
// furniture.

export type Vec2 = [x: number, z: number];

export const ZONE_W = 7.4;
export const ZONE_D = 6.2;
const GAP = 1.8; // corridor width between zones
const COLS = 3;
const MARGIN = 2.4;
export const DESK_COLS = 3;
// Bubbles rise up the screen (the back) and strollers use the right-hand corridor, 1.1 past the last zone.
const FOCUS_MARGIN = { left: 1.0, right: 2.5, back: 2.0, front: 1.0 };
// drei <Html> stacking: separate ranges, so a near sign never beats a far bubble. They only count
// inside the scene (.scene-canvas isolates them), so page overlays always stay on top.
export const BUBBLE_Z: [number, number] = [100, 40];
export const SIGN_Z: [number, number] = [30, 0];
const DESK_DX = 2.3;
const DESK_DZ = 2.5;

export interface Zone {
  center: Vec2;
  front: number; // z of the zone's front edge (towards the camera)
}

export interface Desk {
  position: Vec2; // desk centre
  seat: Vec2; // where the worker sits, facing +z
}

/** The lift, in the room's back right corner, with its doors towards +z. */
export interface Lift {
  x: number; // its middle
  front: number; // z of the doors
}

export interface OfficeLayout {
  floor: number; // 0 is the ground floor, shown as "1"
  floors: number; // how many the office has
  boss: Zone | null; // the boss's desk is on the ground floor
  lift: Lift | null; // null while the office has one floor
  meeting: Zone | null; // a table in a cell nobody uses, once there are several floors
  arrive: [from: Vec2, to: Vec2]; // how people come in: from the street through the door, or out of the lift
  departments: Map<string, { zone: Zone; desks: Desk[] }>;
  placeholder: Zone | null; // where the next department will go
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  // What the camera frames: the boss and the departments, not the empty cell for the next one.
  focus: { minX: number; maxX: number; minZ: number; maxZ: number };
  door: Vec2;
  corridorX: number;
  cooler: Vec2; // the water cooler, in the gap between the front row's last two zones
  dividers: Divider[]; // low planters (glass beside the boss) in the back half of the gaps between zones
  kitchenX: number | undefined; // the coffee corner's x on the back wall (behind the back row's last gap)
  wallSlots: { x: number; kind: "window" | "art" }[]; // back-wall windows and art, clear of the coffee corner
  sideWindows: number[]; // z of the left wall's windows (the outside right wall reuses them)
  frontWindows: number[]; // x of the front wall's windows: outside only (world/Facade.tsx)
}

/** Half the door opening: the DoorFrame posts are at ±0.75 and 0.14 wide. */
export const DOOR_HALF = 0.82;
/** Sidewalk width outside the front and side walls (outside view). */
export const SIDEWALK = 4.5;
/** The street's surface, below the sidewalk. */
export const STREET_Y = -0.33;

/** A low divider in the gap between two neighbouring zones, running front-to-back (along z). */
export interface Divider {
  position: Vec2; // centre
  length: number;
  glass: boolean; // the manager's office gets a glass partition instead of a planter
}

// When there are more departments than fit in one room, the office gets more floors: every floor has the same
// room, the boss is on the first and the lift joins them.
const GROUND_DEPARTMENTS = 6;
const FLOOR_DEPARTMENTS = 7;
const CELLS = COLS * 3; // the room's size once there are several floors
/** From one floor to the next, seen from outside. */
export const STOREY_H = 3.2;
export const LIFT_W = 2.1;
export const LIFT_D = 1.7;

/** The departments on each floor, in order. */
export function splitFloors<T>(departments: readonly T[]): T[][] {
  const floors = [departments.slice(0, GROUND_DEPARTMENTS)];
  for (let i = GROUND_DEPARTMENTS; i < departments.length; i += FLOOR_DEPARTMENTS) floors.push(departments.slice(i, i + FLOOR_DEPARTMENTS));
  return floors;
}

/** The floor plan of every floor, from the ground up. */
export function buildOffice(departments: Department[]): OfficeLayout[] {
  const floors = splitFloors(departments);
  return floors.map((own, floor) => buildFloor(own, floor, floors.length));
}

function cellCenter(index: number): Vec2 {
  const col = index % COLS;
  const row = Math.floor(index / COLS);
  return [col * (ZONE_W + GAP), row * (ZONE_D + GAP)];
}

export function desksFor(center: Vec2, headcount: number): Desk[] {
  const desks: Desk[] = [];
  const rows = Math.ceil(headcount / DESK_COLS);
  for (let i = 0; i < headcount; i++) {
    const col = i % DESK_COLS;
    const row = Math.floor(i / DESK_COLS);
    const x = center[0] + (col - 1) * DESK_DX;
    const z = center[1] + (row - (rows - 1) / 2) * DESK_DZ + 0.3;
    desks.push({ position: [x, z], seat: [x, z - 0.75] });
  }
  return desks;
}

function buildFloor(departments: Department[], floor: number, floors: number): OfficeLayout {
  const first = floor === 0 ? 1 : 0; // the boss's cell
  const taken = first + departments.length + (floor === floors - 1 ? 1 : 0); // … + departments + placeholder
  const tall = floors > 1;
  const cells = tall ? Math.min(CELLS, taken + 1) : taken; // … + the meeting table
  const cols = tall ? COLS : Math.min(COLS, cells);
  const rows = (tall ? CELLS : Math.ceil(cells / COLS) * COLS) / COLS;
  const width = cols * ZONE_W + (cols - 1) * GAP;
  const depth = rows * ZONE_D + (rows - 1) * GAP;
  const offsetX = -width / 2 + ZONE_W / 2;
  const offsetZ = -depth / 2 + ZONE_D / 2;

  const zoneAt = (index: number): Zone => {
    const [x, z] = cellCenter(index);
    const center: Vec2 = [x + offsetX, z + offsetZ];
    return { center, front: center[1] + ZONE_D / 2 };
  };

  const map = new Map<string, { zone: Zone; desks: Desk[] }>();
  departments.forEach((d, i) => {
    const zone = zoneAt(i + first);
    map.set(d.id, { zone, desks: desksFor(zone.center, d.headcount) });
  });

  const bounds = {
    minX: -width / 2 - MARGIN,
    maxX: width / 2 + MARGIN,
    minZ: -depth / 2 - MARGIN,
    maxZ: depth / 2 + MARGIN,
  };
  const boss = floor === 0 ? zoneAt(0) : null;
  const placeholder = floor === floors - 1 ? zoneAt(first + departments.length) : null;
  const meeting = tall && taken < CELLS ? zoneAt(taken) : null;
  // The placeholder only counts while there are no departments yet (it's the call to action then).
  const framed = [
    ...(boss ? [boss] : []),
    ...[...map.values()].map((d) => d.zone),
    ...(departments.length || !placeholder ? [] : [placeholder]),
  ];
  // Several floors: the whole room, so the lift is in view and the camera stays put from floor to floor.
  const focus = tall ? bounds : {
    minX: Math.min(...framed.map((z) => z.center[0])) - ZONE_W / 2 - FOCUS_MARGIN.left,
    maxX: Math.max(...framed.map((z) => z.center[0])) + ZONE_W / 2 + FOCUS_MARGIN.right,
    minZ: Math.min(...framed.map((z) => z.center[1])) - ZONE_D / 2 - FOCUS_MARGIN.back,
    maxZ: Math.max(...framed.map((z) => z.center[1])) + ZONE_D / 2 + FOCUS_MARGIN.front,
  };
  const corridorX = width / 2 + GAP / 2 + 0.2;
  // In the gap right of the front row's last zone, just behind its corridor: the room's front edge and the
  // right-hand corridor's end are off-camera in perspective, but the gaps between zones are always in frame.
  // Nobody walks there: rows are changed only in the right-hand corridor, and desk aisles stay inside zones.
  const frontZ = Math.max(...framed.map((z) => z.front));
  const frontRow = framed.filter((z) => z.front === frontZ);
  const lastX = Math.max(...frontRow.map((z) => z.center[0]));
  const gapX = frontRow.length > 1 ? lastX - ZONE_W / 2 - GAP / 2 : lastX + ZONE_W / 2 + GAP / 2;
  const cooler: Vec2 = [gapX, frontZ - 0.6];
  // Dividers only cover the back half of a gap (from the zone's back edge to just past its middle), so
  // they never meet the cooler (front-row gap, 0.6 behind the front edge) or anyone walking: routes use
  // the corridors in front of zones and the right-hand corridor, never the gaps beside them.
  const dividers: Divider[] = [];
  for (let i = 0; i < cells - 1; i++) {
    if (i % COLS === COLS - 1) continue; // last column: no right-hand neighbour in this row
    const [cx, cz] = zoneAt(i).center;
    const start = cz - ZONE_D / 2 + 0.25;
    const end = cz + 0.6;
    dividers.push({ position: [cx + ZONE_W / 2 + GAP / 2, (start + end) / 2], length: end - start, glass: i === 0 && !!boss });
  }
  // The coffee corner stands against the back wall, behind the back row's last gap between zones:
  // the zone signs float over the zones' back edges, so a gap keeps it in view. Windows and art skip it.
  const backZ = dividers[0]?.position[1];
  const kitchenX = dividers.filter((d) => Math.abs(d.position[1] - backZ) < 0.01).at(-1)?.position[0];
  const lift: Lift | null = tall ? { x: bounds.maxX - LIFT_W / 2, front: bounds.minZ + LIFT_D } : null;
  const wallSlots: { x: number; kind: "window" | "art" }[] = [];
  for (let i = 0, x = bounds.minX + 2.5; x <= bounds.maxX - 2; i++, x += 2.5) {
    const kind = i % 2 === 0 ? "window" : "art";
    const clear = kind === "window" ? 2.9 : 2.1;
    if (lift && Math.abs(x - lift.x) < clear - 0.4) continue;
    if (kitchenX === undefined || Math.abs(x - kitchenX) >= clear) wallSlots.push({ x, kind });
  }
  const roomDepth = bounds.maxZ - bounds.minZ;
  const sideWindows = Array.from({ length: Math.max(1, Math.floor(roomDepth / 6)) }, (_, i) => bounds.minZ + 3 + i * 6).filter(
    (z) => z < bounds.maxZ - 2,
  );
  // Outside only (Exterior/Facade): every 5 m like the back wall's windows, but clear of the canopy and sign
  // over the door. Canopy half 1.2 + window half 1.36 + 0.14 slack = 2.7.
  const canopyX = Math.min(corridorX, bounds.maxX + 0.22 - 1.2); // the same rule as Exterior's canopyX
  const frontWindows: number[] = [];
  for (let x = bounds.minX + 2.5; x <= bounds.maxX - 2; x += 5) if (Math.abs(x - canopyX) >= 2.7) frontWindows.push(x);
  const door: Vec2 = [corridorX, bounds.maxZ - 0.6];
  return {
    floor,
    floors,
    boss,
    lift,
    meeting,
    arrive:
      floor > 0 && lift
        ? [[lift.x, lift.front - LIFT_D / 2], [lift.x, lift.front + 0.5]]
        : [[door[0], bounds.maxZ + 3], door],
    departments: map,
    placeholder,
    bounds,
    focus,
    door,
    corridorX,
    cooler,
    dividers,
    kitchenX,
    wallSlots,
    sideWindows,
    frontWindows,
  };
}

/** Height of the room's walls (the dollhouse's back and left walls, and the outside view's shell). */
export const WALL_H = 3;

/**
 * How far back the office-view camera sits to frame `layout.focus` at this aspect ratio. `fit` grows on
 * narrow viewports (up to ×2 and beyond), `distance` is the framing factor CameraRig applies along
 * (0.38, 0.66, 0.76), so the real camera-to-target distance is `distance × FRAMING_LENGTH`.
 */
export function framing(layout: OfficeLayout, aspect: number): { distance: number; fit: number } {
  const { minX, maxX, minZ, maxZ } = layout.focus;
  const size = Math.max(maxX - minX, (maxZ - minZ) * 1.3);
  const fit = Math.max(1, 1.5 / aspect);
  const roundedFit = Math.round(fit * 4) / 4; // avoid re-framing on every pixel of a resize
  if (layout.floors > 1) return { distance: wholeRoom(layout, 1.5 / roundedFit), fit: roundedFit };
  return { distance: (size * 0.78 + 4) * roundedFit, fit: roundedFit };
}
export const FRAMING_DIR: [number, number, number] = [0.38, 0.66, 0.76];
export const FRAMING_LENGTH = Math.hypot(...FRAMING_DIR); // ≈ 1.076
export const CAMERA_FOV = 35;

/** The distance at which every corner of the room is in view: with a lift in one corner, all four matter. */
function wholeRoom({ focus }: OfficeLayout, aspect: number): number {
  const [dx, dy, dz] = FRAMING_DIR.map((k) => k / FRAMING_LENGTH);
  const flat = Math.hypot(dx, dz);
  const tall = Math.tan((CAMERA_FOV * Math.PI) / 360) * 0.94; // a little air round the edge
  const wide = tall * aspect;
  const [w, d] = [(focus.maxX - focus.minX) / 2, (focus.maxZ - focus.minZ) / 2];
  let far = 0;
  for (const x of [-w, w])
    for (const z of [-d, d])
      for (const y of [0, WALL_H]) {
        const towards = x * dx + y * dy + z * dz;
        const across = (x * dz - z * dx) / flat;
        const up = y * flat - (dy * (x * dx + z * dz)) / flat;
        far = Math.max(far, towards + Math.abs(across) / wide, towards + Math.abs(up) / tall);
      }
  return far / FRAMING_LENGTH;
}

/** The corridor in front of the cooler, where staff stop for a drink; null when the camera doesn't frame it. */
function coolerSpot(layout: OfficeLayout): Vec2 | null {
  const spot: Vec2 = [layout.cooler[0], layout.cooler[1] + 0.6 + GAP / 2];
  const { minX, maxX, maxZ } = layout.focus;
  return spot[0] >= minX && spot[0] <= maxX && spot[1] <= maxZ ? spot : null;
}

/**
 * Waypoints from the street to a seat: in from the sidewalk (3 m out, off-camera in office view), through
 * the door (upstairs: out of the lift), along the right corridor, along the row, down the desk aisle. Leaving is the same list reversed.
 */
export function pathToSeat(layout: OfficeLayout, zone: Zone, seat: Vec2): Vec2[] {
  const corridorZ = zone.front + GAP / 2;
  const laneX = seat[0] + DESK_DX / 2;
  return [...layout.arrive, [layout.corridorX, corridorZ], [laneX, corridorZ], [laneX, seat[1]], seat];
}

// Permanent employees between tasks stroll the open floor: the corridors in front of each zone and
// the right-hand corridor, which joins them. They only turn into another row in that corridor.

/** Where free employees stop for a while: along the corridor in front of every zone, and at the water cooler. */
export function strollSpots(layout: OfficeLayout): Vec2[] {
  const zones = [...(layout.boss ? [layout.boss] : []), ...[...layout.departments.values()].map((d) => d.zone)];
  const spots: Vec2[] = [];
  for (const zone of zones) {
    // The boss row's far-left spot sits further in: at -2.4 its bubbles were clipped by the board.
    const left = zone === layout.boss ? -1.6 : -2.4;
    for (const dx of [left, 0, 2.4]) spots.push([zone.center[0] + dx, zone.front + GAP / 2]);
  }
  const cooler = coolerSpot(layout);
  if (cooler) spots.push(cooler);
  return spots;
}

/** An employee's own stroll spots: the corridor in front of their zone, and the water cooler. */
export function homeSpots(layout: OfficeLayout, zone: Zone): Vec2[] {
  const spots: Vec2[] = [-2.4, 0, 2.4].map((dx) => [zone.center[0] + dx, zone.front + GAP / 2]);
  const cooler = coolerSpot(layout);
  if (cooler) spots.push(cooler);
  return spots;
}

/** Waypoints between two points on the open floor, changing rows only in the right-hand corridor. */
export function floorRoute(layout: OfficeLayout, from: Vec2, to: Vec2): Vec2[] {
  if (Math.abs(from[1] - to[1]) < 0.05) return [to];
  if (Math.abs(from[0] - layout.corridorX) < 0.05) return [[layout.corridorX, to[1]], to];
  return [[layout.corridorX, from[1]], [layout.corridorX, to[1]], to];
}

/** The aisle beside a seat: `lane` is where it meets the corridor, `top` is level with the seat. */
export function aisle(zone: Zone, seat: Vec2): { lane: Vec2; top: Vec2 } {
  const laneX = seat[0] + DESK_DX / 2;
  return { lane: [laneX, zone.front + GAP / 2], top: [laneX, seat[1]] };
}

export function inZone(zone: Zone, point: Vec2): boolean {
  return Math.abs(point[0] - zone.center[0]) < ZONE_W / 2 && Math.abs(point[1] - zone.center[1]) < ZONE_D / 2;
}

/** "Walk there" (roadmap 2b-ii-b): the corridor in front of a zone, facing it (yaw 0 looks along −z), tilted
 * down a little so the desks are in view. 0.6, not GAP/2: WalkControls' E counts a zone only while z < front + 0.9. */
export const walkSpot = (zone: Zone) => ({ x: zone.center[0], z: zone.front + 0.6, yaw: 0, pitch: -0.2 });
