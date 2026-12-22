import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { CanvasTexture, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, type Group } from "three";
import type { Model } from "./builder";
import { LIFT_D, LIFT_W, type Lift as LiftSpot } from "../layout";
import { useStore } from "../store";
import { pick } from "../look";
import { DOOR_H, DOORWAY, FRONT, lift, stepDoors } from "../world/lift";
import type { Builder } from "./builder";
import { ModelMesh, useModel } from "./ModelMesh";
import { pbrMaterial } from "./pbr";

// The lift in the room's back corner (only when the office has several floors). The origin is the middle of the
// doorway at floor level, +z out into the room. How the doors and displays move is up to world/lift.ts.

const HALF = LIFT_W / 2;
const CAB_X = HALF - 0.2; // the cab's half width
const BACK = -(LIFT_D - 0.14); // the cab's back wall
const CAB_H = 2.42;
const TOP = 2.975; // just under walk mode's ceiling
const HALF_PI = Math.PI / 2;
const STEEL = "#c3c7cb";
const DARK_STEEL = "#7f858b";
const STONE = "#d6cfc4";
const BLACK = "#15171a";

/** The shaft as the room sees it: honed stone slabs, a steel door frame, the call panel and the display's housing. */
function shaft(b: Builder) {
  const slab = TOP / 3;
  for (let i = 0; i < 3; i++) {
    const y = slab * (i + 0.5);
    b.box("stone", STONE, [0.2, slab - 0.006, LIFT_D - FRONT], [-HALF + 0.1, y, -(LIFT_D + FRONT) / 2], { r: 0.006 });
    b.box("stone", STONE, [0.2, slab - 0.006, LIFT_D - FRONT], [HALF - 0.1, y, -(LIFT_D + FRONT) / 2], { r: 0.006 });
    for (const s of [-1, 1]) b.box("stone", STONE, [HALF - DOORWAY / 2, slab - 0.006, FRONT], [s * (HALF + DOORWAY / 2) * 0.5, y, -FRONT / 2], { r: 0.006 });
  }
  b.box("stone", STONE, [DOORWAY, TOP - DOOR_H, FRONT], [0, (TOP + DOOR_H) / 2, -FRONT / 2], { r: 0.006 });
  b.box("concrete", "#6e6a65", [LIFT_W - 0.02, 0.04, LIFT_D - 0.02], [0, TOP - 0.016, -LIFT_D / 2], { r: 0 });
  b.box("wood", "#8f6a47", [LIFT_W + 0.02, 0.03, 0.03], [0, 0.015, 0.012], { r: 0.006 });
  // The door frame: folded steel that turns into the doorway.
  for (const s of [-1, 1]) b.box("metal", STEEL, [0.07, DOOR_H + 0.07, FRONT + 0.05], [s * (DOORWAY / 2 + 0.032), (DOOR_H + 0.07) / 2, -FRONT / 2 + 0.004], { r: 0.008 });
  b.box("metal", STEEL, [DOORWAY + 0.13, 0.07, FRONT + 0.05], [0, DOOR_H + 0.035, -FRONT / 2 + 0.004], { r: 0.008 });
  // The sill, with the grooves the doors run in.
  b.box("metal", DARK_STEEL, [DOORWAY, 0.014, FRONT + 0.09], [0, 0.007, -FRONT / 2 - 0.015], { r: 0.003 });
  for (const z of [-0.055, -0.125]) b.box("rubber", BLACK, [DOORWAY, 0.003, 0.012], [0, 0.0145, z], { r: 0 });
  // The display's housing and the call panel.
  b.box("metal", DARK_STEEL, [0.46, 0.2, 0.024], [0, DOOR_H + 0.27, 0.012], { r: 0.008 });
  b.box("ceramic", BLACK, [0.42, 0.16, 0.01], [0, DOOR_H + 0.27, 0.026], { r: 0.004 });
  b.box("metal", STEEL, [0.11, 0.3, 0.012], [0.79, 1.12, 0.006], { r: 0.005 });
  for (const y of [1.17, 1.07]) {
    b.cyl("metal", DARK_STEEL, 0.026, 0.028, 0.012, [0.79, y, 0.014], { rot: [HALF_PI, 0, 0], seg: 24, r: 0.002 });
    b.cyl("ceramic", "#f2efe8", 0.019, 0.019, 0.008, [0.79, y, 0.02], { rot: [HALF_PI, 0, 0], seg: 20, r: 0.002 });
  }
  for (const y of [1.255, 0.985]) b.cyl("metal", DARK_STEEL, 0.005, 0.005, 0.004, [0.79, y, 0.013], { rot: [HALF_PI, 0, 0], seg: 8, r: 0.001 });
}

/** The cab: brushed panels with shadow gaps, a stone floor, kick plates, a handrail and the ceiling's frame. */
function cab(b: Builder) {
  const depth = -BACK - FRONT;
  const mid = (BACK - FRONT) / 2;
  b.box("rubber", BLACK, [CAB_X * 2, 0.012, depth], [0, 0.006, mid], { r: 0 });
  for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) b.box("stone", (i + j) % 2 ? "#4b4743" : "#544f4a", [(CAB_X * 2) / 3 - 0.006, 0.012, depth / 2 - 0.006], [(i - 1) * ((CAB_X * 2) / 3), 0.014, FRONT * -1 - depth * (0.25 + 0.5 * j)], { r: 0.002 });
  // What shows in the gaps between the panels.
  b.box("plastic", "#24272b", [CAB_X * 2, CAB_H, 0.02], [0, CAB_H / 2, BACK - 0.01], { r: 0 });
  for (const s of [-1, 1]) b.box("plastic", "#24272b", [0.012, CAB_H, depth], [s * (CAB_X - 0.004), CAB_H / 2, mid], { r: 0 });
  const wall = (width: number, n: number, mirror: boolean) => {
    // In the wall's own frame: x along it, +z into the cab.
    const w = width / n;
    for (let i = 0; i < n; i++) {
      const x = -width / 2 + w * (i + 0.5);
      b.box("metal", STEEL, [w - 0.012, 0.78, 0.014], [x, 0.53, 0.012], { r: 0.004, rot: [0, 0, 0] });
      if (!mirror) b.box("metal", STEEL, [w - 0.012, CAB_H - 1.02, 0.014], [x, (CAB_H + 0.94) / 2, 0.012], { r: 0.004 });
    }
    b.box("metal", DARK_STEEL, [width - 0.01, 0.12, 0.02], [0, 0.075, 0.014], { r: 0.004 });
    b.tube("metal", "#dfe2e5", [[-width / 2 + 0.1, 0.96, 0.012], [-width / 2 + 0.1, 0.96, 0.07], [width / 2 - 0.1, 0.96, 0.07], [width / 2 - 0.1, 0.96, 0.012]].map((p) => p as [number, number, number]), 0.017, { seg: 12, steps: 40 });
    for (const x of [-width / 4, width / 4]) {
      b.cyl("metal", DARK_STEEL, 0.008, 0.008, 0.06, [x, 0.955, 0.04], { rot: [HALF_PI, 0, 0], seg: 10, r: 0.001 });
      b.cyl("metal", DARK_STEEL, 0.022, 0.022, 0.006, [x, 0.955, 0.021], { rot: [HALF_PI, 0, 0], seg: 16, r: 0.001 });
    }
  };
  b.group([0, 0, BACK], [0, 0, 0], () => wall(CAB_X * 2, 3, true));
  b.group([-CAB_X, 0, mid], [0, HALF_PI, 0], () => wall(depth, 2, false));
  b.group([CAB_X, 0, mid], [0, -HALF_PI, 0], () => wall(depth, 2, false));
  // The returns beside the doors, seen from inside, and the panel over them.
  for (const s of [-1, 1]) b.box("metal", STEEL, [CAB_X - DOORWAY / 2 - 0.004, CAB_H, 0.02], [(s * (CAB_X + DOORWAY / 2)) / 2, CAB_H / 2, -FRONT - 0.012], { r: 0.004 });
  b.box("metal", STEEL, [DOORWAY + 0.02, CAB_H - DOOR_H, 0.02], [0, (CAB_H + DOOR_H) / 2, -FRONT - 0.012], { r: 0.004 });
  // The ceiling: a steel tray round the light.
  b.box("metal", "#d5d8db", [CAB_X * 2, 0.03, depth], [0, CAB_H + 0.015, mid], { r: 0 });
  for (const s of [-1, 1]) b.box("metal", DARK_STEEL, [CAB_X * 1.5, 0.02, 0.02], [0, CAB_H - 0.01, mid + s * depth * 0.33], { r: 0.003 });
  for (const s of [-1, 1]) b.box("metal", DARK_STEEL, [0.02, 0.02, depth * 0.66], [s * CAB_X * 0.75, CAB_H - 0.01, mid], { r: 0.003 });
  // The control panel's plate on the right return.
  b.box("metal", "#dfe2e5", [0.24, 1.02, 0.012], [CAB_X - 0.15, 1.29, -FRONT - 0.026], { r: 0.004 });
}

/** One sliding door: a brushed leaf with a folded edge and a rubber seal. `s` is its side. */
function leaf(b: Builder, s: number) {
  const w = DOORWAY / 2;
  for (const z of [-0.055, -0.125]) {
    b.box("metal", "#b9bec3", [w, DOOR_H - 0.012, 0.03], [(s * w) / 2, DOOR_H / 2 + 0.006, z], { r: 0.004 });
    for (const y of [0.42, 1.72]) b.box("metal", DARK_STEEL, [w - 0.02, 0.008, 0.033], [(s * w) / 2, y, z], { r: 0.001 });
    b.box("rubber", BLACK, [0.008, DOOR_H - 0.02, 0.022], [s * 0.004, DOOR_H / 2 + 0.006, z], { r: 0 });
  }
}

let steel: MeshStandardMaterial | null = null;
/**
 * The lift's own steel. The furniture's metal has worn patches that would show as a repeating pattern on panels this
 * big, right in front of your eyes; this is only brush strokes along u, long enough to wrap round without a seam.
 */
function brushedSteel(): MeshStandardMaterial {
  if (steel) return steel;
  const size = 512;
  const strokes = new Float32Array(size * size);
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let v = 0; v < size; v++) {
    const row = random();
    for (let u = 0; u < size; u++) strokes[v * size + u] = 0.35 * row;
  }
  for (let i = 0; i < 5200; i++) {
    const v = Math.floor(random() * size);
    const from = Math.floor(random() * size);
    const length = 60 + random() * 380;
    const strength = (random() - 0.5) * 0.5;
    // Each stroke fades in and out.
    for (let k = 0; k < length; k++) strokes[v * size + ((from + k) % size)] += strength * Math.sin((k / length) * Math.PI);
  }
  const picture = (low: number, high: number) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const g = canvas.getContext("2d")!;
    const image = g.createImageData(size, size);
    for (let i = 0; i < strokes.length; i++) {
      const value = 255 * (low + (high - low) * Math.min(1, Math.max(0, strokes[i] + 0.3)));
      image.data.set([value, value, value, 255], i * 4);
    }
    g.putImageData(image, 0, 0);
    const texture = new CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = RepeatWrapping;
    texture.repeat.setScalar(1 / 0.7); // texture coordinates are in metres
    texture.anisotropy = 8;
    return texture;
  };
  const map = picture(0.84, 1);
  map.colorSpace = SRGBColorSpace;
  const roughnessMap = picture(0.26, 0.42);
  steel = new MeshStandardMaterial({ map, roughnessMap, roughness: 1, metalness: 0.7, vertexColors: true, envMapIntensity: 1.5 });
  steel.color.setScalar(1.25);
  return steel;
}

function Steel({ model, cast = false }: { model: Model; cast?: boolean }) {
  return (
    <>
      <ModelMesh model={model.filter((m) => m.surface !== "metal")} cast={cast} />
      {model
        .filter((m) => m.surface === "metal")
        .map((m) => (
          <mesh key={m.surface} geometry={m.geometry} material={brushedSteel()} receiveShadow dispose={null} />
        ))}
    </>
  );
}

function screen(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  const material = new MeshStandardMaterial({ color: "#000000", emissive: "#ffffff", emissiveMap: texture, emissiveIntensity: 1.5, roughness: 0.25 });
  return { g: canvas.getContext("2d")!, texture, material };
}

const lit = () => pick("#ffab3d", "#4fe3cb"); // the display and the buttons

/** The floor and the way it's going, lit up. */
function drawDisplay(g: CanvasRenderingContext2D, floor: number, way: number) {
  const { width: w, height: h } = g.canvas;
  g.fillStyle = "#050403";
  g.fillRect(0, 0, w, h);
  g.fillStyle = lit();
  g.font = `700 ${h * 0.86}px ui-monospace, Consolas, monospace`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(String(floor + 1), w * (way ? 0.64 : 0.5), h * 0.54);
  if (!way) return;
  const [x, y, r] = [w * 0.28, h * 0.5, h * 0.26];
  g.beginPath();
  g.moveTo(x, y - way * r);
  g.lineTo(x - r, y + way * r * 0.7);
  g.lineTo(x + r, y + way * r * 0.7);
  g.fill();
}

/** Buttons from the bottom up, in two columns once there are many. The one you picked is lit. */
function drawButtons(g: CanvasRenderingContext2D, floors: number, floor: number, to: number | null) {
  const { width: w, height: h } = g.canvas;
  g.clearRect(0, 0, w, h);
  g.fillStyle = "#17191c";
  g.fillRect(0, 0, w, h);
  const columns = floors > 6 ? 2 : 1;
  const rows = Math.ceil(floors / columns);
  const gap = Math.min(h / rows, w / columns, 150);
  const r = gap * 0.36;
  for (let i = 0; i < floors; i++) {
    const x = w / 2 + ((i % columns) - (columns - 1) / 2) * gap;
    const y = h / 2 - (Math.floor(i / columns) - (rows - 1) / 2) * gap;
    const chosen = i === to;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = chosen ? lit() : "#3b3f45";
    g.fill();
    g.lineWidth = r * 0.14;
    g.strokeStyle = chosen || i === floor ? lit() : "#aab0b6";
    g.stroke();
    g.fillStyle = chosen ? pick("#2a1a05", "#04241f") : "#f4f1ea";
    g.font = `600 ${r * 1.15}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(String(i + 1), x, y + r * 0.06);
  }
}

export function Lift({ spot, floor, floors }: { spot: LiftSpot; floor: number; floors: number }) {
  const frame = useModel(shaft, [], 0.85);
  const inside = useModel(cab, [], 1);
  const left = useModel((b) => leaf(b, -1), [], 0.9);
  const right = useModel((b) => leaf(b, 1), [], 0.9);
  const leftDoor = useRef<Group>(null);
  const rightDoor = useRef<Group>(null);
  const drawn = useRef("");
  const to = useStore((s) => s.liftTo);

  const parts = useMemo(() => {
    const lamp = pbrMaterial("paper", "#fff6e8");
    lamp.emissive.set("#fff1dc");
    lamp.emissiveIntensity = 1.5;
    const mirror = new MeshStandardMaterial({ color: "#dfe6ea", metalness: 1, roughness: 0.045 });
    return { lamp, mirror, display: screen(256, 96), buttons: screen(256, 1024) };
  }, []);
  useEffect(
    () => () => {
      parts.lamp.dispose();
      parts.mirror.dispose();
      for (const s of [parts.display, parts.buttons]) {
        s.texture.dispose();
        s.material.dispose();
      }
    },
    [parts],
  );
  useEffect(() => {
    drawButtons(parts.buttons.g, floors, floor, to);
    parts.buttons.texture.needsUpdate = true;
  }, [parts, floors, floor, to]);

  useFrame((_, delta) => {
    // On foot WalkControls runs the lift; in the office view its doors only open for the team.
    if (useStore.getState().viewMode !== "walk") stepDoors(false, Math.min(delta, 0.05));
    const open = lift.open * lift.open * (3 - 2 * lift.open) * (DOORWAY / 2 - 0.02);
    if (leftDoor.current) leftDoor.current.position.x = -open;
    if (rightDoor.current) rightDoor.current.position.x = open;
    // In the office view it never rides, so it shows the floor you're looking at.
    const shown = lift.ride ? lift.shown : floor;
    const key = `${shown}|${lift.way}`;
    if (key === drawn.current) return;
    drawn.current = key;
    drawDisplay(parts.display.g, shown, lift.way);
    parts.display.texture.needsUpdate = true;
  });

  const depth = -BACK - FRONT;
  const mid = (BACK - FRONT) / 2;
  return (
    <group position={[spot.x, 0, spot.front]}>
      <Steel model={frame} cast />
      <Steel model={inside} />
      <group ref={leftDoor}>
        <Steel model={left} />
      </group>
      <group ref={rightDoor}>
        <Steel model={right} />
      </group>
      <mesh position={[0, (CAB_H + 0.94) / 2, BACK + 0.012]} material={parts.mirror}>
        <planeGeometry args={[CAB_X * 2 - 0.03, CAB_H - 1.02]} />
      </mesh>
      <mesh position={[0, CAB_H - 0.004, mid]} rotation-x={HALF_PI} material={parts.lamp}>
        <planeGeometry args={[CAB_X * 1.5, depth * 0.66]} />
      </mesh>
      {/* The displays: over the doors outside, and over the buttons inside. */}
      <mesh position={[0, DOOR_H + 0.27, 0.0325]} material={parts.display.material}>
        <planeGeometry args={[0.38, 0.1425]} />
      </mesh>
      <group position={[CAB_X - 0.15, 0, -FRONT - 0.0335]} rotation-y={Math.PI}>
        <mesh position={[0, 1.71, 0]} material={parts.display.material}>
          <planeGeometry args={[0.19, 0.071]} />
        </mesh>
        <mesh position={[0, 1.23, 0]} material={parts.buttons.material}>
          <planeGeometry args={[0.2, 0.8]} />
        </mesh>
      </group>
    </group>
  );
}
