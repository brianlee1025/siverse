import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { PerspectiveCamera } from "@react-three/drei";
import { AdditiveBlending, CanvasTexture, Color, DoubleSide, type Group, type PerspectiveCamera as PerspectiveCameraImpl } from "three";
import { STREET_Y, walkSpot, ZONE_D, ZONE_W, type OfficeLayout, type Zone } from "../layout";
import { useStore, type WalkTarget } from "../store";
import { motion } from "../motion";
import { buildColliders, moveWithCollisions, PLAYER_R, type Box } from "./colliders";
import { cityFor } from "./cityGrid";
import { citySeedFor } from "./rng";
import { carBoxesNear, live } from "./traffic";
import { isTyping } from "./WalkHud";
import { createBody } from "./Body";
import { inCab, lift, liftDoor, resetLift, stepLift } from "./lift";
import { carBox, drive, ensureCars, exitSpots, forward, stepCar, TOP, type DriveInput } from "./drive";

// Roadmap step 2a-ii: first-person walking (lazy chunk, loaded on the first walk). Its own camera, so the
// office view's camera is never moved; drei puts that one back on unmount. Safety rules (R7): an approval,
// a window or a task card releases the pointer lock, and keys typed into fields or held across Alt-Tab
// never walk.
//
// GTA round (2026-11-29): faster walking with a Shift sprint that ramps up, a light head-bob (off under reduced
// motion), your own legs and arms (Body.ts), and driving: E by a parked car gets in, E gets out; WASD/arrows,
// Space handbrake, C chase ⇄ bonnet camera (drive.ts has the handling and the collisions).

const EYE = 1.6;
const WALK = 2.2; // m/s (was 1.4: the city is ten times bigger now)
const RUN = 6; // m/s, Shift (was 3), reached over ≈ 0.6 s
const START = 14; // m/s² from a standstill up to walking pace (instant enough to feel direct)
const SPRINT_RAMP = 6.5; // m/s² from walking to running: the short ramp-up
const STOP = 16; // m/s²
const TURN = 1.8; // rad/s, ← → (× the look speed setting, kept within 0.8–3)
const LOOK = 0.0022; // rad per mouse pixel (× the look speed setting, store.walkPrefs)
const PITCH_MAX = 1.4;
const STEP = 0.1; // sub-step length, so a fast frame can't jump through a thin box (6 m/s × 0.05 s → 3 steps)
const STEP_LEN = { walk: 0.75, run: 1.15 }; // m a step: the stride (and the bob) follow the distance walked
const BOB = { walk: 0.028, run: 0.05 }; // m, up and down per step; under reduced motion 0
const SPRINT_FOV = 5; // degrees wider at a full sprint (none under reduced motion)
const CAR_REACH = 3.2; // m from the car's centre for "E Get in"
const CHASE = { back: 6.4, up: 2.5, look: 4 };
const BONNET = { ahead: 0.55, up: 1.12 };

// Step 2b-i, "E to use": the boss's chair sits at (cx − 0.6, cz − 0.6) behind the desk; coming round the
// desk's end gets you to 1.45 m, so 1.6. A zone counts with half the corridor in front (0.9) and 0.4 at
// the sides; zones never overlap (1.8 m gaps), so you stand in at most one.
// The waypoint's beam: brighter than white, so it blooms, and fading out towards the top.
const BEAM_COLOR = new Color("#e24bd0").multiplyScalar(1.8);
let fade: CanvasTexture | null = null;
function beamFade(): CanvasTexture {
  if (fade) return fade;
  const canvas = document.createElement("canvas");
  canvas.width = 2;
  canvas.height = 128;
  const g = canvas.getContext("2d")!;
  const grad = g.createLinearGradient(0, 128, 0, 0);
  grad.addColorStop(0, "#ffffff");
  grad.addColorStop(0.35, "#777777");
  grad.addColorStop(1, "#000000");
  g.fillStyle = grad;
  g.fillRect(0, 0, 2, 128);
  return (fade = new CanvasTexture(canvas));
}
const DESK_REACH = 1.6;
const ZONE_FRONT_MARGIN = 0.9;
const ZONE_SIDE_MARGIN = 0.4;

const MOVE_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ShiftLeft", "ShiftRight", "Space"]);

const askCount = (s: ReturnType<typeof useStore.getState>) => s.snapshot?.tasks.filter((t) => t.approval).length ?? 0;

/** Step 2b-ii-a: where the boss last stood, kept in memory only (a reload starts at the desk). Tied to the
 * layout object: OfficeScene keeps it until the floor plan changes, so a hire falls back to the spawn. */
let lastWalk: { layout: OfficeLayout; x: number; z: number; yaw: number; pitch: number } | null = null;
/** GTA round: chase or bonnet camera, kept for the session. */
let camMode: "chase" | "bonnet" = "chase";

/** A short note on the drive HUD ("Slow down to get out"): a DOM write, no React state. */
function flash(text: string) {
  const el = document.getElementById("drive-note");
  if (!el) return;
  el.textContent = text;
  el.dataset.until = String(Date.now() + 2000);
}

const insideAny = (x: number, z: number, boxes: Box[], r: number) => boxes.some((b) => x > b.minX - r && x < b.maxX + r && z > b.minZ - r && z < b.maxZ + r);

/** A cache of the boxes near a point, re-picked after `move` metres. */
function nearCache(list: () => Box[], r: number, move: number) {
  let at: { x: number; z: number; boxes: Box[]; src: Box[] } | null = null;
  return (x: number, z: number) => {
    const src = list();
    if (at && at.src === src && Math.hypot(x - at.x, z - at.z) < move) return at.boxes;
    const boxes = src.filter((b) => b.maxX > x - r && b.minX < x + r && b.maxZ > z - r && b.minZ < z + r);
    at = { x, z, boxes, src };
    return boxes;
  };
}

/** `layout` is the floor you're on, drawn at ground level like every floor; `floors` is the whole building. */
export default function WalkControls({ layout, floors, name }: { layout: OfficeLayout; floors: OfficeLayout[]; name: string }) {
  const ground = floors[0];
  const cam = useRef<PerspectiveCameraImpl>(null);
  // Round 13 (R6): look speed, field of view, invert up/down. Read through a ref so the [gl] effect never re-runs.
  const prefs = useStore((s) => s.walkPrefs);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  // Round 13 (R5): the 📍 chip names the street you stand on. One seed formula (citySeedFor), as ?plan.
  // City round: the whole grid (the same cached one City draws) gives the names, the ground and the colliders.
  const citySeed = useStore((s) => s.citySeed);
  const grid = useMemo(() => cityFor(ground, citySeedFor(name, citySeed)), [ground, name, citySeed]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const gridRef = useRef(grid);
  gridRef.current = grid;
  useEffect(() => {
    ensureCars(grid);
    drive.grid = grid;
  }, [grid]);
  const placeKey = useRef<string | null>("");
  const gl = useThree((s) => s.gl);
  const setEvents = useThree((s) => s.setEvents);
  // The office's own boxes (no curb ring) + the city's. Each frame only tests the boxes within 25 m, re-picked
  // after every 5 m walked, so a step costs the same as before the city.
  const allBoxes = useMemo(() => [...buildColliders(layout, false), ...grid.colliders], [layout, grid]);
  const allRef = useRef(allBoxes);
  allRef.current = allBoxes;
  const nearBoxes = useMemo(() => nearCache(() => allRef.current, 25, 5), []);
  // GTA round: what the car hits (curbs as block rectangles, parked cars, the boundary, the seawall).
  const carStatics = useMemo(() => nearCache(() => gridRef.current.carColliders, 60, 15), []);
  const cars = useRef<Box[]>([]);
  const combined = useRef<Box[]>([]);
  const floorY = useRef(0); // eased: down the curb to the street (STREET_Y) and back up
  const held = useRef(new Set<string>());
  const look = useRef({ yaw: 0, pitch: 0 });
  const onStreet = useRef(false);
  const dragging = useRef(false);
  const targetKey = useRef("");
  // GTA round: movement state.
  const gait = useRef({ speed: 0, dirX: 0, dirZ: 0, phase: 0, sprint: 0, fov: 0 });
  const carLook = useRef({ yaw: 0, pitch: 0, idle: 0, placed: false });
  const speedShown = useRef("");
  const body = useMemo(createBody, []);
  useEffect(() => () => body.dispose(), [body]);
  const beam = useRef<Group>(null);

  // Spawn beside the boss's desk at eye height, facing the middle of the departments.
  const desk = useMemo(() => {
    const [bx, bz] = (ground.boss as Zone).center;
    const x = bx + 0.9;
    const z = bz + 1.6;
    const { minX, maxX, minZ, maxZ } = ground.focus;
    const tx = (minX + maxX) / 2;
    const tz = (minZ + maxZ) / 2;
    return { x, z, yaw: Math.atan2(-(tx - x), -(tz - z)) };
  }, [ground]);
  const deskRef = useRef(desk); // for R, whose key effect only depends on [gl]
  deskRef.current = desk;
  // Upstairs you start in front of the lift, looking into the room.
  const spawn = layout.boss || !layout.lift ? desk : { x: layout.lift.x - 0.3, z: layout.lift.front + 1, yaw: Math.PI / 2 + 0.75 };

  // GTA round: in and out of a car.
  const setDriving = (on: boolean) => {
    const c = cam.current;
    if (c) c.userData.driving = on; // City's fog reads it
    body.legs.visible = !on;
    body.arms.visible = !on;
    carLook.current = { yaw: 0, pitch: 0, idle: 0, placed: false };
    speedShown.current = ""; // the speedometer's markup is new each time: write the first number again
    if (useStore.getState().driving !== on) useStore.setState({ driving: on, walkTarget: null });
    targetKey.current = "";
  };
  const enterCar = (i: number) => {
    if (!drive.cars[i]) return;
    drive.active = i;
    drive.cars[i].v = 0;
    held.current.clear();
    setDriving(true);
  };
  const exitCar = () => {
    const car = drive.cars[drive.active];
    const c = cam.current;
    if (!car || !c) return;
    if (Math.abs(car.v) > 4) {
      flash("Slow down to get out");
      return;
    }
    const others = drive.cars.filter((o) => o !== car).map((o) => carBox(o));
    const traffic = live.traffic ? carBoxesNear(live.traffic, car.x, car.z, 10, []) : [];
    const blockers = [...nearBoxes(car.x, car.z), ...traffic, ...others, carBox(car)];
    const spot = exitSpots(car).find(([x, z]) => !insideAny(x, z, blockers, PLAYER_R + 0.02));
    if (!spot) {
      flash("No room to get out here");
      return;
    }
    car.v = 0;
    car.steer = 0;
    drive.active = -1;
    c.position.set(spot[0], EYE + STREET_Y, spot[1]);
    floorY.current = gridRef.current.groundAt(spot[0], spot[1]);
    look.current = { yaw: car.yaw, pitch: 0 };
    gait.current.speed = 0;
    held.current.clear();
    setDriving(false);
  };
  const enterRef = useRef(enterCar);
  enterRef.current = enterCar;
  const exitRef = useRef(exitCar);
  exitRef.current = exitCar;

  // Step 2b-ii-b, "Walk there": the department's corridor spot, or null if it's gone (closed, or hidden while
  // the AI office is off). Read through a ref in the [gl] effect, which would otherwise keep a stale layout.
  const spotFor = (to: ReturnType<typeof useStore.getState>["walkTo"]) => {
    // Round 14 (R6, ?view=walk&at=street): the sidewalk 2 m outside the door, facing the street (+z is yaw π).
    const show = (floor: number) => useStore.getState().floor !== floor && useStore.setState({ floor });
    if (to && "street" in to) {
      show(0);
      return { x: ground.door[0], z: ground.bounds.maxZ + 2.2, yaw: Math.PI, pitch: -0.05 };
    }
    // Round 15 (2b-ii-c-i, "🏢 Back inside"): 1.2 m inside the front wall, in the door's corridor, facing the room.
    if (to && "door" in to) {
      show(0);
      return { x: ground.door[0], z: ground.door[1] - 0.6, yaw: 0, pitch: 0 };
    }
    // GTA round (?view=walk&at=car): beside the first car (WalkControls then gets in).
    if (to && "car" in to) {
      show(0);
      ensureCars(gridRef.current);
      const car = drive.cars[0];
      return car ? { x: car.x, z: car.z, yaw: car.yaw, pitch: 0, car: 0 } : null;
    }
    const home = to && floors.find((f) => f.departments.has(to.departmentId));
    if (!home) return null;
    show(home.floor);
    return walkSpot(home.departments.get(to.departmentId)!.zone);
  };
  const spotForRef = useRef(spotFor);
  spotForRef.current = spotFor;
  const spawned = useRef(false);
  useLayoutEffect(() => {
    const c = cam.current;
    if (!c || spawned.current) return;
    spawned.current = true;
    c.userData.walk = true; // CameraRig waits until this camera is gone (OfficeScene.tsx)
    c.rotation.order = "YXZ";
    // "Walk there" first, then back where the boss left off (unless the floor plan changed since), then the
    // desk. A box you start inside doesn't hold you (colliders.ts), and the first frame's inside check sets
    // scene--street on the sidewalk.
    const walkTo = useStore.getState().walkTo;
    const to = spotForRef.current(walkTo);
    if (walkTo) useStore.setState({ walkTo: null }); // used (or gone): a later V doesn't re-teleport
    const from = lastWalk?.layout === layout ? lastWalk : null;
    const pose = to ?? from ?? { ...spawn, pitch: 0 };
    c.position.set(pose.x, EYE, pose.z);
    look.current = { yaw: pose.yaw, pitch: pose.pitch };
    c.rotation.set(pose.pitch, pose.yaw, 0);
    floorY.current = gridRef.current.groundAt(pose.x, pose.z);
    if (to && "car" in to && typeof to.car === "number") enterRef.current(to.car);
  }, [spawn, layout]);

  // Save the pose on leaving (or when a hire swaps the layout). The camera is captured now: the ref can be
  // detached by the time an unmount's cleanup runs. Leaving from a car: you're left beside it, and it stops.
  useEffect(() => {
    const c = cam.current;
    return () => {
      if (!c) return;
      const car = drive.cars[drive.active];
      if (car) {
        const [x, z] = exitSpots(car)[0];
        car.v = 0;
        drive.active = -1;
        lastWalk = { layout, x, z, yaw: car.yaw, pitch: 0 };
        c.userData.driving = false;
        return;
      }
      lastWalk = { layout, x: c.position.x, z: c.position.z, yaw: look.current.yaw, pitch: look.current.pitch };
    };
  }, [layout]);

  // No R3F pointer events while walking: a click to lock the pointer must not open a rug's department
  // window or close the task card. Labels shrink: at FOV 70 a bubble 4 m away is ≈ 2.5× its office size.
  useEffect(() => {
    setEvents({ enabled: false });
    document.documentElement.style.setProperty("--label-boost", "0.5");
    const canvas = gl.domElement.closest(".scene-canvas");
    return () => {
      setEvents({ enabled: true });
      canvas?.classList.remove("scene--street");
      useStore.setState({ walkTarget: null, walkPlace: null, walkOutside: false, driving: false });
      live.walker = null; // cars stop waiting for someone who left
      drive.mapOpen = false;
      resetLift();
      // --label-boost is rewritten by CameraRig on its first frame (its boost ref starts at 0).
    };
  }, [setEvents, gl]);

  // Keys, mouse look, and the rules that keep walking from hiding anything.
  useEffect(() => {
    const canvas = gl.domElement;
    const keys = held.current;
    const locked = () => document.pointerLockElement === canvas;
    const unlock = () => locked() && document.exitPointerLock();
    const blocked = (e: KeyboardEvent) => {
      const s = useStore.getState();
      return e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || !!s.modal || !!s.selectedTaskId || drive.mapOpen;
    };

    const onDown = (e: KeyboardEvent) => {
      if (e.code === "KeyE") {
        if (blocked(e)) return;
        if (drive.active >= 0) return exitRef.current();
        const s = useStore.getState();
        const t = s.walkTarget;
        if (t?.kind === "department") s.openModal({ type: "department", departmentId: t.id }); // the lock is released below
        else if (t?.kind === "car") enterRef.current(t.index);
        else if (t?.kind === "lift") document.exitPointerLock?.(); // the mouse is free for the lift's panel
        else if (t?.kind === "desk") {
          document.exitPointerLock?.();
          s.setViewMode("office"); // CameraRig restores the orbit pose the boss left (lastOrbit)
        }
        return;
      }
      // In the lift, a number picks the floor (the panel is Floors.tsx).
      const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      if (digit) {
        const s = useStore.getState();
        if (blocked(e) || s.walkTarget?.kind !== "lift" || s.liftTo !== null) return;
        const to = Number(digit[1]) - 1;
        if (to < layoutRef.current.floors && to !== layoutRef.current.floor) useStore.setState({ liftTo: to });
        return;
      }
      // GTA round: C swaps the chase and bonnet cameras.
      if (e.code === "KeyC") {
        if (blocked(e) || drive.active < 0) return;
        camMode = camMode === "chase" ? "bonnet" : "chase";
        carLook.current.placed = false;
        return;
      }
      // Step 2b-ii-a: R takes you back beside your desk. Same guards as E, so Ctrl+R still reloads. Not from a car.
      if (e.code === "KeyR") {
        if (blocked(e) || drive.active >= 0) return;
        const c = cam.current;
        const home = deskRef.current;
        resetLift();
        useStore.setState({ floor: 0, liftTo: null });
        if (c) c.position.set(home.x, EYE, home.z);
        look.current = { yaw: home.yaw, pitch: 0 };
        return;
      }
      if (!MOVE_KEYS.has(e.code) || e.ctrlKey || e.metaKey || isTyping(e.target) || useStore.getState().modal || drive.mapOpen) return;
      keys.add(e.code);
      if (e.code.startsWith("Arrow") || e.code === "Space") e.preventDefault(); // no page scroll
    };
    const onUp = (e: KeyboardEvent) => keys.delete(e.code);
    const clear = () => keys.clear();
    const onVisibility = () => document.hidden && clear();
    // Drag to look where pointer lock is refused (the HUD then shows no lock layer, so drags reach the
    // canvas). R3F events are off, so a drag can't hit a rug.
    const onPress = (e: MouseEvent) => {
      if (e.button === 0 && !locked()) dragging.current = true;
    };
    const onRelease = () => (dragging.current = false);
    const onMouse = (e: MouseEvent) => {
      if (!locked() && !dragging.current) return;
      const p = prefsRef.current;
      const k = LOOK * p.look;
      const dy = e.movementY * k * (p.invertY ? -1 : 1);
      if (drive.active >= 0) {
        // In a car the mouse looks round (it drifts back behind the car once you stop moving it).
        const l = carLook.current;
        l.yaw = Math.max(-2.6, Math.min(2.6, l.yaw - e.movementX * k));
        l.pitch = Math.max(-0.5, Math.min(0.35, l.pitch - dy));
        l.idle = 0;
        return;
      }
      const l = look.current;
      l.yaw -= e.movementX * k;
      l.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, l.pitch - dy));
    };

    // R7: an ask arriving (count rises), a window or a task card opening all release the lock; a window
    // also drops the held keys. Done and failed toasts don't. GTA round: an ask also drops the held keys, so
    // a car coasts to a stop while the boss answers.
    let asks = askCount(useStore.getState());
    const unsubscribe = useStore.subscribe((s, prev) => {
      const now = askCount(s);
      if (now > asks) {
        unlock();
        clear();
      }
      asks = now;
      if (s.modal && !prev.modal) {
        unlock();
        clear();
      }
      if (s.selectedTaskId && !prev.selectedTaskId) unlock();
      // "Walk there" while already walking: jump to the team. Clearing walkTo notifies again with null,
      // which the first check ignores. From a car, you get out first.
      if (s.walkTo && s.walkTo !== prev.walkTo) {
        if ("door" in s.walkTo) {
          resetLift(); // a stale ride can't carry on after the jump
          useStore.setState({ liftTo: null });
        }
        const to = spotForRef.current(s.walkTo);
        useStore.setState({ walkTo: null });
        const c = cam.current;
        if (to && c) {
          if (drive.active >= 0) {
            drive.cars[drive.active].v = 0;
            drive.active = -1;
            setDriving(false);
          }
          c.position.set(to.x, EYE, to.z);
          look.current = { yaw: to.yaw, pitch: to.pitch };
          clear(); // held keys don't carry over the jump
          if ("car" in to && typeof to.car === "number") enterRef.current(to.car);
        }
      }
    });

    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("mousemove", onMouse);
    canvas.addEventListener("mousedown", onPress);
    window.addEventListener("mouseup", onRelease);
    window.addEventListener("blur", onRelease);
    return () => {
      unsubscribe();
      canvas.removeEventListener("mousedown", onPress);
      window.removeEventListener("mouseup", onRelease);
      window.removeEventListener("blur", onRelease);
      onRelease();
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("mousemove", onMouse);
      clear();
      unlock();
    };
  }, [gl]);

  /** The speedometer: a DOM write only when the shown number changes. */
  const showSpeed = (v: number) => {
    const kmh = Math.round(Math.abs(v) * 3.6);
    const gear = v < -0.3 ? "R" : Math.abs(v) < 0.3 ? "N" : "D";
    const key = `${kmh}${gear}`;
    if (key === speedShown.current) return;
    const el = document.getElementById("drive-speed");
    const g = document.getElementById("drive-gear");
    if (!el || !g) return;
    speedShown.current = key;
    el.textContent = String(kmh);
    g.textContent = gear;
  };

  /** One frame in a car. */
  const driveFrame = (c: PerspectiveCameraImpl, delta: number) => {
    const car = drive.cars[drive.active];
    const k = held.current;
    const input: DriveInput = {
      throttle: k.has("KeyW") || k.has("ArrowUp"),
      brake: k.has("KeyS") || k.has("ArrowDown"),
      left: k.has("KeyA") || k.has("ArrowLeft"),
      right: k.has("KeyD") || k.has("ArrowRight"),
      handbrake: k.has("Space"),
    };
    const statics = carStatics(car.x, car.z);
    const all = combined.current;
    all.length = 0;
    for (const b of statics) all.push(b);
    if (live.traffic) for (const b of carBoxesNear(live.traffic, car.x, car.z, 14, cars.current)) all.push(b);
    for (const o of drive.cars) if (o !== car) all.push(carBox(o));
    stepCar(car, input, delta, all);
    // Traffic brakes for you as it does for a walker in the lane.
    if (live.walker) {
      live.walker.x = car.x;
      live.walker.z = car.z;
    } else live.walker = { x: car.x, z: car.z };
    drive.player.x = car.x;
    drive.player.z = car.z;
    drive.player.yaw = car.yaw;
    showSpeed(car.v);

    // The camera: chase (behind and above, eased, pulled in so a building never comes between) or bonnet.
    const l = carLook.current;
    l.idle += delta;
    if (l.idle > 1 && Math.abs(car.v) > 2) {
      const ease = Math.min(1, delta * 2.5);
      l.yaw -= l.yaw * ease;
      l.pitch -= l.pitch * ease;
    }
    const yaw = car.yaw + l.yaw;
    const [fx, fz] = forward(yaw);
    if (camMode === "bonnet") {
      const [cx, cz] = forward(car.yaw);
      c.position.set(car.x + cx * BONNET.ahead, STREET_Y + BONNET.up, car.z + cz * BONNET.ahead);
      c.rotation.set(l.pitch - 0.04, yaw, 0);
    } else {
      // Pull in: walk back from the car towards the wanted spot and stop before the first building box.
      const near = nearBoxes(car.x, car.z);
      let t = 1;
      for (; t > 0.25; t -= 0.125) {
        const px = car.x - fx * CHASE.back * t;
        const pz = car.z - fz * CHASE.back * t;
        if (!near.some((b) => (b.maxX - b.minX) * (b.maxZ - b.minZ) > 4 && px > b.minX - 0.3 && px < b.maxX + 0.3 && pz > b.minZ - 0.3 && pz < b.maxZ + 0.3)) break;
      }
      const wx = car.x - fx * CHASE.back * t;
      const wz = car.z - fz * CHASE.back * t;
      const wy = STREET_Y + CHASE.up * (0.6 + 0.4 * t) - l.pitch * 3;
      if (!l.placed || motion.reduced) {
        c.position.set(wx, wy, wz);
        l.placed = true;
      } else {
        const e = 1 - Math.exp(-delta * 9);
        c.position.x += (wx - c.position.x) * e;
        c.position.y += (wy - c.position.y) * e;
        c.position.z += (wz - c.position.z) * e;
      }
      c.lookAt(car.x + fx * CHASE.look, STREET_Y + 1.1, car.z + fz * CHASE.look);
    }
    // A little wider at speed (not under reduced motion).
    const fov = prefsRef.current.fov + (motion.reduced ? 0 : 9 * Math.min(1, Math.abs(car.v) / TOP));
    if (Math.abs(fov - c.fov) > 0.05) {
      c.fov = fov;
      c.updateProjectionMatrix();
    }
    // The 📍 chip.
    const place = gridRef.current.placeAt(car.x, car.z);
    if (place !== placeKey.current) {
      placeKey.current = place;
      useStore.setState({ walkPlace: place });
    }
    if (!onStreet.current) {
      onStreet.current = true;
      gl.domElement.closest(".scene-canvas")?.classList.add("scene--street");
      useStore.setState({ walkOutside: true });
    }
  };

  useFrame((_, rawDelta) => {
    const c = cam.current;
    if (!c) return;
    const delta = Math.min(rawDelta, 0.05);
    const k = held.current;
    if (drive.mapOpen && k.size) k.clear();
    // The waypoint beam (MapHud sets drive.waypoint).
    const wp = drive.waypoint;
    if (beam.current) {
      beam.current.visible = !!wp;
      if (wp) beam.current.position.set(wp.x, STREET_Y, wp.z);
    }
    if (drive.active >= 0 && drive.cars[drive.active]) return driveFrame(c, delta);

    if (layout.lift) {
      const s = useStore.getState();
      stepLift(layout.lift, c.position.x, c.position.z, layout.floor, s.liftTo, delta, (floor) => useStore.setState({ floor }), () => useStore.getState().liftTo !== null && useStore.setState({ liftTo: null }));
    }

    const l = look.current;
    const turn = Math.min(3, Math.max(0.8, TURN * prefsRef.current.look));
    if (k.has("ArrowLeft")) l.yaw += turn * delta;
    if (k.has("ArrowRight")) l.yaw -= turn * delta;
    c.rotation.set(l.pitch, l.yaw, 0);

    // GTA round: the speed ramps (a quick start to walking pace, a short ramp up to the sprint, a quick stop).
    const g = gait.current;
    const forwardIn = (k.has("KeyW") || k.has("ArrowUp") ? 1 : 0) - (k.has("KeyS") || k.has("ArrowDown") ? 1 : 0);
    const strafe = (k.has("KeyD") ? 1 : 0) - (k.has("KeyA") ? 1 : 0);
    const moving = !!(forwardIn || strafe);
    const sprinting = moving && (k.has("ShiftLeft") || k.has("ShiftRight")) && forwardIn >= 0;
    const want = !moving ? 0 : sprinting ? RUN : WALK;
    if (g.speed < want) g.speed = Math.min(want, g.speed + (g.speed < WALK ? START : SPRINT_RAMP) * delta);
    else g.speed = Math.max(want, g.speed - STOP * delta);
    if (moving) {
      const len = Math.hypot(forwardIn, strafe);
      const sin = Math.sin(l.yaw);
      const cos = Math.cos(l.yaw);
      // Camera forward is −z rotated by yaw: (−sin, −cos); right is (cos, −sin).
      g.dirX = (-sin * forwardIn + cos * strafe) / len;
      g.dirZ = (-cos * forwardIn - sin * strafe) / len;
    }
    let walked = 0;
    if (g.speed > 0.01) {
      const mx = g.dirX * g.speed * delta;
      const mz = g.dirZ * g.speed * delta;
      const steps = Math.max(1, Math.ceil(Math.hypot(mx, mz) / STEP));
      let x = c.position.x;
      let z = c.position.z;
      // Round 14 (R5): the moving cars are solid too, re-read every frame (they never go in the 5 m cache).
      // GTA round: so are the drivable cars. One combined array per frame, reused; a box you're already inside
      // never holds you (colliders.ts).
      const statics = nearBoxes(x, z);
      const all = combined.current;
      all.length = 0;
      for (const b2 of statics) all.push(b2);
      if (live.traffic) for (const b2 of carBoxesNear(live.traffic, x, z, 8, cars.current)) all.push(b2);
      for (const car of drive.cars) if (Math.abs(car.x - x) < 8 && Math.abs(car.z - z) < 8) all.push(carBox(car));
      const shut = layout.lift && liftDoor(layout.lift);
      if (shut) all.push(shut);
      for (let i = 0; i < steps; i++) [x, z] = moveWithCollisions(x, z, mx / steps, mz / steps, all);
      walked = Math.hypot(x - c.position.x, z - c.position.z);
      c.position.x = x;
      c.position.z = z;
    }

    const { x, z } = c.position;
    // City round (roadmap 3a-ii-c): step down off the curb to the street and back up. A short ease (a cut under
    // reduced motion), so the 0.33 m step reads as a step, not a jolt.
    const ground = gridRef.current.groundAt(x, z);
    floorY.current = motion.reduced ? ground : floorY.current + (ground - floorY.current) * Math.min(1, delta * 14);
    // GTA round: the stride follows the distance actually walked (so a wall stops it), the bob is a light dip
    // each step, bigger when running, none under reduced motion. The sprint share (0–1) also widens the view.
    const runShare = Math.max(0, Math.min(1, (g.speed - WALK) / (RUN - WALK)));
    g.sprint += (runShare - g.sprint) * Math.min(1, delta * 8);
    const stepLen = STEP_LEN.walk + (STEP_LEN.run - STEP_LEN.walk) * g.sprint;
    g.phase += (walked / stepLen) * Math.PI;
    const swing = Math.min(1, g.speed / WALK);
    const amp = motion.reduced ? 0 : (BOB.walk + (BOB.run - BOB.walk) * g.sprint) * swing;
    const bob = amp * (Math.abs(Math.sin(g.phase)) - 0.5);
    c.position.y = floorY.current + EYE + bob + lift.shake;
    const fov = prefsRef.current.fov + (motion.reduced ? 0 : SPRINT_FOV * g.sprint);
    if (Math.abs(fov - c.fov) > 0.05) {
      c.fov = fov;
      c.updateProjectionMatrix();
    }
    body.update({ x, z, floorY: floorY.current, yaw: l.yaw, pitch: l.pitch, phase: g.phase, swing, sprint: g.sprint, delta, still: motion.reduced });
    drive.player.x = x;
    drive.player.z = z;
    drive.player.yaw = l.yaw;

    // Round 14 (R5): cars stop for the boss. Only off the curb: someone on the sidewalk is never in a lane.
    const w = live.walker;
    if (ground === STREET_Y) {
      if (w) {
        w.x = x;
        w.z = z;
      } else live.walker = { x, z };
    } else if (w) live.walker = null;
    // What E would use here. A store write only when it changes, not every frame.
    const [bx, bz] = layout.boss?.center ?? [0, 0];
    let next: WalkTarget = null;
    if (layout.lift && inCab(layout.lift, x, z)) next = { kind: "lift" };
    else if (layout.boss && Math.hypot(x - (bx - 0.6), z - (bz - 0.6)) < DESK_REACH) next = { kind: "desk" };
    else
      for (const [id, { zone }] of layout.departments) {
        const [zx, zz] = zone.center;
        if (Math.abs(x - zx) < ZONE_W / 2 + ZONE_SIDE_MARGIN && z > zz - ZONE_D / 2 && z < zone.front + ZONE_FRONT_MARGIN) {
          next = { kind: "department", id };
          break;
        }
      }
    // GTA round: by a drivable car → "E Get in".
    if (!next) {
      let best = CAR_REACH;
      drive.cars.forEach((car, index) => {
        const d = Math.hypot(car.x - x, car.z - z);
        if (d < best) {
          best = d;
          next = { kind: "car", index };
        }
      });
    }
    const t = next as WalkTarget;
    const key = t ? (t.kind === "desk" || t.kind === "lift" ? t.kind : t.kind === "car" ? `car${t.index}` : t.id) : "";
    if (key !== targetKey.current) {
      targetKey.current = key;
      useStore.setState({ walkTarget: t });
    }

    // Out on the sidewalk, the walls are between you and the labels: hide them (with a little hysteresis).
    const b = layout.bounds;
    const pad = onStreet.current ? -0.3 : 0.3;
    const inside = x > b.minX - pad && x < b.maxX + pad && z > b.minZ - pad && z < b.maxZ + pad;
    // Round 13 (R5): which street you're on, for the 📍 chip. A store write only on a change, like walkTarget.
    // The `inside` hysteresis already stops flicker at the door. City round: the grid names every street and
    // avenue (and corner); the office's left strip is still its service passage.
    const passage = x < b.minX && x > b.minX - 4.6 && z > b.minZ - 0.2 && z < b.maxZ + 0.2;
    const place = inside ? (layout.floors > 1 ? `Floor ${layout.floor + 1}` : null) : passage ? "Service passage" : gridRef.current.placeAt(x, z);
    if (place !== placeKey.current) {
      placeKey.current = place;
      useStore.setState({ walkPlace: place });
    }
    if (inside === !onStreet.current) return;
    onStreet.current = !inside;
    gl.domElement.closest(".scene-canvas")?.classList.toggle("scene--street", !inside);
    useStore.setState({ walkOutside: !inside }); // behind the change guard above: one store write per change
  });

  // No position prop: a hire re-builds the layout, and a prop would teleport the boss back to the spawn.
  // far 2500 (was 150): the city and its skyline; fog (City.tsx) fades the blocks long before that.
  // GTA round: the arms are the camera's children (a viewmodel); the legs stand in the world.
  return (
    <>
      <PerspectiveCamera ref={cam} makeDefault fov={prefs.fov} near={0.1} far={2500}>
        <primitive object={body.arms} />
      </PerspectiveCamera>
      <primitive object={body.legs} />
      {/* calls: +2 while a waypoint is set: a tall soft beam and a ring on the road (MapHud sets it). */}
      <group ref={beam} visible={false}>
        <mesh position-y={30} renderOrder={2}>
          <cylinderGeometry args={[1.2, 1.2, 60, 16, 1, true]} />
          <meshBasicMaterial color={BEAM_COLOR} alphaMap={beamFade()} transparent opacity={0.4} depthWrite={false} side={DoubleSide} blending={AdditiveBlending} fog={false} />
        </mesh>
        {/* The ring: a glowing band in a dark metal kerb. */}
        <mesh position-y={0.05} rotation-x={-Math.PI / 2} renderOrder={2}>
          <torusGeometry args={[2.6, 0.09, 8, 48]} />
          <meshStandardMaterial color="#33203a" emissive="#ff3fe0" emissiveIntensity={2.4} roughness={0.4} metalness={0.4} />
        </mesh>
        <mesh position-y={0.035} rotation-x={-Math.PI / 2} renderOrder={2}>
          <ringGeometry args={[2.3, 2.9, 48]} />
          <meshStandardMaterial color="#26282d" roughness={0.45} metalness={0.7} />
        </mesh>
      </group>
    </>
  );
}
