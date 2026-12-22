// The office's furniture, as detailed models (builder.ts) in PBR surfaces (pbr.ts). Everything sits on the floor at
// y = 0 and faces +z (towards the camera) unless rotated by the caller. Footprints match world/colliders.ts.

import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { CanvasTexture, CircleGeometry, MeshPhysicalMaterial, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace, type Group, type Mesh, type MeshBasicMaterial } from "three";
import { air, keep, pick } from "../look";
import { motion } from "../motion";
import { model, type Builder } from "./builder";
import { type Part, Shared, SharedModel } from "./Batches";
import { ModelMesh, useModel } from "./ModelMesh";

const WOOD = "#d3a674";
const WOOD_DARK = "#8a5f3d";
const STEEL = "#c3c8ce";
const DARK = "#33373e";
const BLACK = "#1f2125";
const WHITE = "#f1eee7";
const HALF_PI = Math.PI / 2;

/**
 * Three soft puffs rising and fading in a loop, e.g. over a mug or the coffee machine. Mutated in
 * useFrame (no React state), and each puff has its own material so they fade independently.
 */
// Steam is decoration only (the desk glow already says "busy"), so it's left out with reduced motion.
export function Steam({ height = 0.4, size = 0.05 }: { height?: number; size?: number }) {
  const puffs = useRef<(Mesh | null)[]>([]);
  const clock = useRef(Math.random() * 3);
  useFrame((state, delta) => {
    if (motion.reduced) {
      // Hide the puffs, so switching it on mid-puff doesn't freeze a half-visible one.
      puffs.current.forEach((m) => m && ((m.material as MeshBasicMaterial).opacity = 0));
      return;
    }
    const t = (clock.current += Math.min(delta, 0.05));
    puffs.current.forEach((m, i) => {
      if (!m) return;
      const p = (t * 0.45 + i / 3) % 1; // 0 → 1 over ~2.2 s, puffs a third apart
      m.position.set(Math.sin((t + i) * 2.1) * 0.025, p * height, Math.cos((t + i) * 1.7) * 0.015);
      m.scale.setScalar(0.8 + p * 1.6);
      m.quaternion.copy(state.camera.quaternion);
      (m.material as MeshBasicMaterial).opacity = 0.42 * Math.sin(p * Math.PI);
    });
  });
  return (
    <group>
      {[0, 1, 2].map((i) => (
        <mesh key={i} ref={(m) => void (puffs.current[i] = m)}>
          <planeGeometry args={[size * 2.6, size * 2.6]} />
          <meshBasicMaterial map={softDot()} color="#ffffff" transparent opacity={0} depthWrite={false} />
        </mesh>
      ))}
    </group>
  );
}

/** A white dot that fades to nothing: steam, dust and glows. */
let dotTexture: CanvasTexture | null = null;
export function softDot(): CanvasTexture {
  if (dotTexture) return dotTexture;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const g = canvas.getContext("2d")!;
  const fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, "rgba(255,255,255,1)");
  fade.addColorStop(0.45, "rgba(255,255,255,0.45)");
  fade.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = fade;
  g.fillRect(0, 0, 64, 64);
  dotTexture = new CanvasTexture(canvas);
  dotTexture.colorSpace = SRGBColorSpace;
  return dotTexture;
}

/** What a busy screen shows: an editor with a file list and lines of code, in greys that the team's colour tints. */
let screenTexture: CanvasTexture | null = null;
function screenMap(): CanvasTexture {
  if (screenTexture) return screenTexture;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 144;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#2c2c2c";
  g.fillRect(0, 0, 256, 144);
  g.fillStyle = "#6a6a6a";
  g.fillRect(0, 0, 256, 12);
  g.fillStyle = "#3d3d3d";
  g.fillRect(0, 12, 52, 132);
  for (let i = 0; i < 9; i++) {
    g.fillStyle = i === 2 ? "#ffffff" : "#8b8b8b";
    g.fillRect(8, 22 + i * 12, 18 + ((i * 13) % 20), 4);
  }
  for (let i = 0; i < 13; i++) {
    let x = 62 + ((i * 7) % 4) * 9;
    for (let k = 0; k < 2 + ((i * 5) % 3); k++) {
      const w = 14 + ((i * 31 + k * 17) % 38);
      g.fillStyle = ["#ffffff", "#b9b9b9", "#7f7f7f", "#dedede"][(i + k * 3) % 4];
      g.fillRect(x, 20 + i * 9, w, 4);
      x += w + 6;
    }
  }
  screenTexture = new CanvasTexture(canvas);
  screenTexture.colorSpace = SRGBColorSpace;
  screenTexture.anisotropy = 4;
  return screenTexture;
}

function mug(b: Builder, color: string, x: number, y: number, z: number, turn = 0) {
  b.group([x, y, z], [0, turn, 0], () => {
    b.turn("ceramic", color, [[0, 0], [0.036, 0], [0.041, 0.006], [0.046, 0.05], [0.047, 0.1], [0.045, 0.104], [0.042, 0.1], [0.04, 0.02], [0, 0.016]], [0, 0, 0], { seg: 18 });
    b.turn("plastic", "#4a2c1a", [[0, 0.085], [0.042, 0.085]], [0, 0, 0], { seg: 18 });
    b.ring("ceramic", color, 0.026, 0.0065, [0.05, 0.053, 0], { rot: [0, 0, -HALF_PI], arc: Math.PI, seg: 10 });
  });
}

/** The desk and everything on it, in the team's colour. Shared by every desk of that team. */
const deskModel = (accent: string) =>
  model(`desk|${accent}`, (b) => {
    b.shadow(1.45, 0.75);
    // The top: a slab on an edge band, with a cable grommet.
    b.box("wood", WOOD, [1.45, 0.034, 0.8], [0, 0.733, 0], { r: 0.008 });
    b.box("wood", "#b98a59", [1.4, 0.024, 0.75], [0, 0.704, 0], { r: 0.004 });
    b.cyl("plastic", BLACK, 0.035, 0.035, 0.006, [0.42, 0.752, 0.3]);
    // A steel frame: T-legs with levelling feet, a beam and a cable tray.
    for (const s of [-1, 1]) {
      b.box("paint", DARK, [0.05, 0.64, 0.08], [s * 0.62, 0.37, 0], { r: 0.008 });
      b.box("paint", DARK, [0.06, 0.035, 0.7], [s * 0.62, 0.045, 0], { r: 0.012 });
      b.box("paint", DARK, [0.05, 0.03, 0.62], [s * 0.62, 0.677, 0], { r: 0.006 });
      for (const z of [-0.3, 0.3]) {
        b.cyl("rubber", BLACK, 0.024, 0.03, 0.03, [s * 0.62, 0.015, z], { seg: 10 });
        b.cyl("metal", STEEL, 0.009, 0.009, 0.006, [s * 0.62, 0.066, z * 0.8], { seg: 6 });
      }
    }
    b.box("paint", DARK, [1.2, 0.05, 0.03], [0, 0.655, 0.05], { r: 0.006 });
    b.box("metal", "#8b9096", [0.8, 0.012, 0.13], [0, 0.6, 0.12], { r: 0.003 });
    b.box("metal", "#8b9096", [0.8, 0.06, 0.008], [0, 0.63, 0.185], { r: 0.003 });
    // A felt privacy panel on the camera's side, in the team's colour, on two clips.
    b.box("fabric", accent, [1.28, 0.3, 0.022], [0, 0.55, 0.36], { r: 0.008, edge: 1 });
    for (const x of [-0.45, 0.45]) b.box("metal", STEEL, [0.035, 0.07, 0.035], [x, 0.685, 0.36], { r: 0.004 });
    // A pedestal with three drawers under the worker's right hand.
    b.box("paint", WHITE, [0.36, 0.52, 0.52], [-0.4, 0.32, -0.02], { r: 0.008 });
    for (const [y, h] of [[0.49, 0.13], [0.34, 0.13], [0.17, 0.17]] as const) {
      b.box("paint", "#e4e0d7", [0.33, h, 0.016], [-0.4, y, -0.288], { r: 0.004 });
      b.box("metal", STEEL, [0.12, 0.012, 0.018], [-0.4, y + h / 2 - 0.03, -0.302], { r: 0.003 });
    }
    for (const x of [-0.53, -0.27]) for (const z of [-0.22, 0.18]) b.cyl("rubber", BLACK, 0.022, 0.022, 0.04, [x, 0.035, z], { rot: [0, 0, HALF_PI], seg: 10 });
    // The monitor (it faces the worker, -z): a foot, a stem, a shell with a vented bulge, a bezel round the glass.
    b.group([0, 0.75, 0.2], [0, 0, 0], () => {
      b.box("metal", "#a9aeb5", [0.24, 0.01, 0.17], [0, 0.005, 0.02], { r: 0.004 });
      b.box("metal", "#a9aeb5", [0.05, 0.22, 0.016], [0, 0.115, 0.05], { r: 0.004, rot: [-0.08, 0, 0] });
      b.box("plastic", DARK, [0.1, 0.1, 0.03], [0, 0.31, 0.034], { r: 0.008 });
      b.box("plastic", "#3b3f47", [0.68, 0.41, 0.022], [0, 0.34, 0], { r: 0.008 });
      b.box("plastic", DARK, [0.44, 0.24, 0.02], [0, 0.33, 0.018], { r: 0.01 });
      for (let i = 0; i < 6; i++) b.box("plastic", BLACK, [0.2, 0.005, 0.004], [0, 0.4 + i * 0.011, 0.029], { r: 0.001 });
      for (const [x, y, w, h] of [[0, 0.539, 0.68, 0.014], [0, 0.146, 0.68, 0.022], [-0.333, 0.34, 0.014, 0.4], [0.333, 0.34, 0.014, 0.4]] as const)
        b.box("plastic", BLACK, [w, h, 0.012], [x, y, -0.014], { r: 0.003 });
      b.tube("rubber", BLACK, [[0.05, 0.27, 0.045], [0.08, 0.16, 0.1], [0.2, 0.03, 0.12], [0.42, 0.002, 0.1]], 0.005);
      b.tube("rubber", "#5b5f66", [[-0.04, 0.27, 0.045], [0.02, 0.12, 0.12], [0.24, 0.02, 0.09], [0.41, 0.002, 0.11]], 0.004);
    });
    // Keyboard with its keys, mouse on a mat, notebook, pen pot, papers and a mug.
    b.box("metal", "#c9cdd2", [0.44, 0.012, 0.14], [0, 0.757, -0.2], { r: 0.004 });
    for (let row = 0; row < 4; row++)
      for (let k = 0; k < 13; k++) {
        if (row === 3 && k > 3 && k < 9) continue;
        b.box("plastic", row === 0 && k === 12 ? accent : "#f0f0f1", [0.027, 0.007, 0.026], [-0.194 + k * 0.0323, 0.766, -0.25 + row * 0.032], { r: 0.003, edge: 1 });
      }
    b.box("plastic", "#f0f0f1", [0.155, 0.007, 0.026], [0, 0.766, -0.154], { r: 0.003, edge: 1 });
    b.box("fabric", "#4a4e57", [0.2, 0.004, 0.2], [-0.38, 0.752, -0.2], { r: 0.001 });
    b.ball("plastic", "#eceded", 0.03, [-0.38, 0.758, -0.2], { scale: [1, 0.62, 1.7], to: HALF_PI, seg: 12 });
    b.box("plastic", DARK, [0.005, 0.007, 0.016], [-0.38, 0.776, -0.226], { r: 0.002 });
    b.box("leather", accent, [0.15, 0.014, 0.21], [0.42, 0.758, -0.16], { r: 0.003, rot: [0, 0.18, 0] });
    b.box("paper", "#fbf8ef", [0.142, 0.009, 0.202], [0.423, 0.758, -0.16], { r: 0.001, rot: [0, 0.18, 0], edge: 1 });
    b.cyl("plastic", "#2f4a6d", 0.0045, 0.0045, 0.14, [0.44, 0.77, -0.14], { rot: [HALF_PI, 0, 0.7], seg: 8, r: 0.002 });
    b.turn("metal", "#9298a0", [[0, 0], [0.036, 0], [0.038, 0.004], [0.038, 0.095], [0.034, 0.095], [0.034, 0.01], [0, 0.01]], [-0.56, 0.75, 0.22], { seg: 14 });
    for (const [x, z, c, tilt] of [[-0.01, 0, "#e0a030", 0.12], [0.012, 0.008, "#b23a3a", -0.14], [0, -0.012, "#2f6d4a", 0.06]] as const)
      b.cyl("plastic", c, 0.0045, 0.0045, 0.15, [-0.56 + x, 0.83, 0.22 + z], { rot: [tilt, 0, tilt], seg: 6, r: 0.002 });
    for (let i = 0; i < 4; i++) b.box("paper", "#fbfaf5", [0.15, 0.003, 0.21], [-0.55 + (i % 2) * 0.006, 0.752 + i * 0.0032, -0.02], { r: 0.0008, rot: [0, 0.1 + i * 0.05, 0], edge: 1 });
    mug(b, accent, 0.52, 0.75, 0.22, 0.4);
  });

/** A dark screen and its standby light: the same on every free desk, so drawn together. */
let idle: Part[] | null = null;
const idleScreen = () =>
  (idle ??= [
    {
      geometry: new PlaneGeometry(0.652, 0.372).rotateY(Math.PI).translate(0, 1.096, 0.1875),
      material: new MeshPhysicalMaterial({ color: "#0d0e11", roughness: 0.16, clearcoat: 0.8, clearcoatRoughness: 0.1 }),
    },
    {
      geometry: new CircleGeometry(0.01, 12).translate(0.29, 0.913, 0.2125),
      material: new MeshStandardMaterial({ color: "#1b1d20", emissive: "#6a6e76", emissiveIntensity: 0.4 }),
    },
  ]);

export function Desk({ busy, accent }: { busy: boolean; accent: string }) {
  return (
    <group>
      <SharedModel model={deskModel(keep(accent))} />
      {!busy && <Shared parts={idleScreen()} />}
      {busy && (
        <group position={[0, 0.75, 0.2]}>
          <mesh position={[0, 0.346, -0.0125]} rotation-y={Math.PI}>
            <planeGeometry args={[0.652, 0.372]} />
            <meshPhysicalMaterial
              color="#16181c"
              roughness={0.16}
              clearcoat={0.8}
              clearcoatRoughness={0.1}
              emissive={accent}
              emissiveMap={screenMap()}
              emissiveIntensity={1.5}
            />
          </mesh>
          {/* The camera sees the monitor's back, so a busy screen also glows around its edges (a halo
              just behind the screen, front side only, so the worker still sees the screen) and its
              power light turns green. A plane, not a light: no extra cost per desk. */}
          <mesh position={[0, 0.34, -0.04]}>
            <planeGeometry args={[1.25, 0.95]} />
            <meshBasicMaterial map={softDot()} color={accent} transparent opacity={0.95} depthWrite={false} />
          </mesh>
          <mesh position={[0.29, 0.163, 0.0125]}>
            <circleGeometry args={[0.01, 12]} />
            <meshStandardMaterial color="#1b1d20" emissive="#3dff83" emissiveIntensity={3} />
          </mesh>
        </group>
      )}
      {busy && (
        <group position={[0.52, 0.86, 0.22]}>
          <Steam height={0.32} size={0.035} />
        </group>
      )}
    </group>
  );
}

const GREENS = ["#5c9450", "#6fa75c", "#4b7f46", "#86b765"];

/** A leafy bush: rings of arching leaves on short stems. */
function bush(b: Builder, x: number, y: number, z: number, size: number, seed: number, leaves = 26) {
  for (let i = 0; i < leaves; i++) {
    const t = i / leaves;
    const yaw = i * 2.4 + seed;
    const lift = 1.45 - t * 1.15;
    b.leaf(GREENS[(i + Math.floor(seed)) % 4], size * (0.75 + 0.45 * ((i * 7 + seed * 3) % 5) * 0.2), size * 0.3, [x + Math.sin(yaw) * 0.03, y + (1 - t) * size * 0.25, z + Math.cos(yaw) * 0.03], yaw, lift, 1.1 + 0.5 * t);
  }
}

/** A low planter box with shrubs, used as a divider between zones. Runs along z, `length` long. */
export function Planter({ length }: { length: number }) {
  const m = useModel(
    (b) => {
      b.shadow(0.5, length);
      b.box("paint", DARK, [0.4, 0.05, length - 0.1], [0, 0.025, 0], { r: 0.006 });
      // Slatted timber sides on a dark core, between corner posts, under a cap rail.
      b.box("paint", "#3a322b", [0.42, 0.42, length - 0.08], [0, 0.26, 0], { r: 0.004 });
      for (let i = 0; i < 4; i++) {
        const y = 0.105 + i * 0.1;
        for (const s of [-1, 1]) {
          b.box("wood", i % 2 ? "#c1935f" : "#b98a58", [0.024, 0.088, length - 0.06], [s * 0.222, y, 0], { r: 0.005 });
          b.box("wood", i % 2 ? "#b98a58" : "#c1935f", [0.42, 0.088, 0.024], [0, y, s * (length / 2 - 0.028)], { r: 0.005 });
        }
      }
      for (const sx of [-1, 1])
        for (const sz of [-1, 1]) {
          b.box("metal", "#7a7f87", [0.034, 0.46, 0.034], [sx * 0.228, 0.26, sz * (length / 2 - 0.022)], { r: 0.005 });
          for (const y of [0.12, 0.4]) b.cyl("metal", STEEL, 0.007, 0.007, 0.006, [sx * 0.248, y, sz * (length / 2 - 0.022)], { rot: [0, 0, HALF_PI], seg: 6 });
        }
      for (const s of [-1, 1]) {
        b.box("wood", WOOD, [0.06, 0.026, length], [s * 0.22, 0.49, 0], { r: 0.007 });
        b.box("wood", WOOD, [0.38, 0.026, 0.06], [0, 0.49, s * (length / 2 - 0.03)], { r: 0.007 });
      }
      b.box("soil", "#5b4231", [0.39, 0.03, length - 0.1], [0, 0.462, 0], { r: 0.004, edge: 1 });
      const n = Math.max(2, Math.round(length / 0.42));
      for (let i = 0; i < n; i++) bush(b, (i % 2 ? 0.05 : -0.05), 0.47, -length / 2 + (length / n) * (i + 0.5), i % 2 ? 0.34 : 0.42, i * 1.7, 20);
      for (let i = 0; i < length * 5; i++) b.ball("stone", i % 3 ? "#b9b0a2" : "#8d867b", 0.012 + (i % 3) * 0.004, [((i * 37) % 30) / 100 - 0.15, 0.48, -length / 2 + 0.1 + (((i * 53) % 97) / 97) * (length - 0.2)], { seg: 6, scale: [1.3, 0.7, 1] });
    },
    [length],
  );
  return <ModelMesh model={m} />;
}

/** A framed glass partition along z, for the manager's office. */
export function GlassPartition({ length }: { length: number }) {
  const m = useModel(
    (b) => {
      const H = 1.5;
      const frame = "#474c55";
      b.shadow(0.1, length);
      b.box("paint", frame, [0.09, 0.07, length + 0.08], [0, 0.035, 0], { r: 0.008 });
      b.box("paint", frame, [0.07, 0.05, length + 0.08], [0, H, 0], { r: 0.01 });
      const bays = Math.max(2, Math.round(length / 1.1));
      for (let i = 0; i <= bays; i++) {
        const z = -length / 2 + (length / bays) * i;
        const end = i === 0 || i === bays;
        b.box("paint", frame, [end ? 0.08 : 0.05, H, end ? 0.08 : 0.04], [0, H / 2, z], { r: 0.008 });
        b.box("metal", STEEL, [0.13, 0.012, 0.09], [0, 0.076, z], { r: 0.003 });
        for (const s of [-1, 1]) b.cyl("metal", STEEL, 0.009, 0.009, 0.008, [s * 0.05, 0.084, z], { seg: 6 });
        if (i === bays) break;
        const mid = z + length / bays / 2;
        const w = length / bays - 0.05;
        b.box("glass", "#dcecf2", [0.012, H - 0.12, w], [0, H / 2, mid], { r: 0.002, edge: 1.4 });
        // Rubber gaskets, and a frosted band at sitting height.
        for (const y of [0.08, H - 0.035]) b.box("rubber", BLACK, [0.022, 0.016, w], [0, y, mid], { r: 0.003 });
        b.box("glass", "#ffffff", [0.016, 0.3, w], [0, 0.72, mid], { r: 0.001 });
        b.box("glass", "#ffffff", [0.018, 0.04, w], [0, 0.95, mid], { r: 0.001 });
      }
    },
    [length],
  );
  return <ModelMesh model={m} />;
}

const windowModel = () =>
  model(
    "window",
    (b) => {
      const W = 2.6;
      const H = 1.3;
      const c = "#f6f2ea";
      // Casing, sash, mullion and transom, then the sill on two brackets.
      for (const s of [-1, 1]) {
        b.box("paint", c, [W + 0.2, 0.1, 0.05], [0, s * (H / 2 + 0.03), 0.03], { r: 0.01 });
        b.box("paint", c, [0.1, H + 0.02, 0.05], [s * (W / 2 + 0.03), 0, 0.03], { r: 0.01 });
        b.box("paint", c, [W, 0.04, 0.03], [0, s * (H / 2 - 0.03), 0.04], { r: 0.006 });
        b.box("paint", c, [0.04, H, 0.03], [s * (W / 2 - 0.03), 0, 0.04], { r: 0.006 });
        b.box("paint", c, [0.022, H, 0.022], [s * W * 0.25, 0, 0.032], { r: 0.004 });
        b.box("paint", c, [0.05, 0.09, 0.1], [s * (W / 2 - 0.2), -H / 2 - 0.13, 0.06], { r: 0.01 });
        b.box("metal", "#c8a45c", [0.022, 0.08, 0.02], [s * 0.05, -0.04, 0.075], { r: 0.004 });
        b.box("metal", "#c8a45c", [0.014, 0.014, 0.07], [s * 0.05, -0.02, 0.09], { r: 0.004 });
      }
      b.box("paint", c, [0.075, H, 0.05], [0, 0, 0.045], { r: 0.01 });
      b.box("paint", c, [W, 0.022, 0.022], [0, H * 0.18, 0.032], { r: 0.004 });
      b.box("stone", "#efe9dd", [W + 0.34, 0.045, 0.22], [0, -H / 2 - 0.065, 0.1], { r: 0.012 });
      // A rolled blind in its box.
      b.box("paint", "#e4ddd0", [W + 0.1, 0.09, 0.09], [0, H / 2 - 0.02, 0.09], { r: 0.012 });
      b.box("fabric", "#efe6d4", [W - 0.04, 0.16, 0.008], [0, H / 2 - 0.13, 0.09], { r: 0.002 });
      b.cyl("wood", WOOD, 0.012, 0.012, W - 0.02, [0, H / 2 - 0.215, 0.09], { rot: [0, 0, HALF_PI], seg: 8 });
      b.tube("fabric", "#efe6d4", [[W / 2 - 0.1, H / 2 - 0.05, 0.12], [W / 2 - 0.1, 0.05, 0.12], [W / 2 - 0.1, -0.15, 0.12]], 0.003);
    },
    1,
  );

/** A window on a wall (facing +z). `glass` and `glow` change with the time of day. */
export function Window({ glass, glow }: { glass: string; glow: number }) {
  return (
    <group>
      <mesh position={[0, 0, 0.012]}>
        <planeGeometry args={[2.6, 1.3]} />
        <meshPhysicalMaterial color={glass} emissive={glass} emissiveIntensity={glow} roughness={0.12} clearcoat={0.6} />
      </mesh>
      <SharedModel model={windowModel()} />
    </group>
  );
}

const TEAL_PRINTS = [
  ["#0f766e", "#cfe8e4", "#1f2937"],
  ["#334155", "#e2e8f0", "#14b8a6"],
  ["#1e3a5f", "#d5e3ee", "#5eead4"],
  ["#94a3b8", "#0f766e", "#111827"],
];
const ART = [
  ["#e07a5f", "#f2cc8f", "#3d405b"],
  ["#81b29a", "#f4f1de", "#e07a5f"],
  ["#3d85c6", "#f2cc8f", "#9b72cf"],
  ["#f2cc8f", "#81b29a", "#3d405b"],
];

/** A framed abstract print on a wall facing +z: moulded frame, bevelled mat, brushy colour blocks. */
export function WallArt({ variant }: { variant: number }) {
  const prints = pick(ART, TEAL_PRINTS);
  const v = variant % prints.length;
  const m = model(
    `art|${v}`,
    (b) => {
      const [c1, c2, c3] = prints[v];
      const tall = v % 2 === 1;
      const w = tall ? 0.7 : 0.95;
      const h = tall ? 0.95 : 0.7;
      for (const s of [-1, 1]) {
        b.box("wood", WOOD_DARK, [w + 0.12, 0.055, 0.05], [0, s * (h / 2 + 0.03), 0.03], { r: 0.012 });
        b.box("wood", WOOD_DARK, [0.055, h + 0.01, 0.05], [s * (w / 2 + 0.03), 0, 0.03], { r: 0.012 });
        b.box("metal", "#c8a45c", [w + 0.01, 0.01, 0.018], [0, s * (h / 2 - 0.002), 0.04], { r: 0.003 });
        b.box("metal", "#c8a45c", [0.01, h + 0.01, 0.018], [s * (w / 2 - 0.002), 0, 0.04], { r: 0.003 });
      }
      b.box("paper", "#fbf8f2", [w, h, 0.02], [0, 0, 0.02], { r: 0.002 });
      const r = Math.min(w, h) * 0.26;
      b.cyl("fabric", c1, r, r, 0.004, [-w * 0.12, h * 0.1, 0.032], { rot: [HALF_PI, 0, 0], seg: 32, r: 0.001 });
      b.box("fabric", c2, [w * 0.42, h * 0.38, 0.004], [w * 0.14, -h * 0.12, 0.036], { r: 0.001 });
      b.box("fabric", c3, [w * 0.7, 0.035, 0.004], [w * 0.05, -h * 0.3, 0.039], { r: 0.001 });
      b.box("fabric", c3, [0.012, h * 0.5, 0.004], [-w * 0.3, 0.02, 0.039], { r: 0.001, rot: [0, 0, 0.3] });
    },
    1,
  );
  return <ModelMesh model={m} />;
}

const clockModel = () =>
  model(
    "clock",
    (b) => {
      b.turn("metal", "#6d737c", [[0.24, 0], [0.315, 0], [0.325, 0.012], [0.325, 0.045], [0.312, 0.06], [0.295, 0.06], [0.285, 0.04]], [0, 0, 0], { rot: [HALF_PI, 0, 0], seg: 40, smooth: true });
      b.cyl("paper", "#fbf8f2", 0.29, 0.29, 0.02, [0, 0, 0.03], { rot: [HALF_PI, 0, 0], seg: 40 });
      for (let i = 0; i < 60; i++) {
        const a = (i / 60) * Math.PI * 2;
        const hour = i % 5 === 0;
        const l = i % 15 === 0 ? 0.045 : hour ? 0.03 : 0.012;
        b.box("plastic", "#2f3540", [hour ? 0.012 : 0.004, l, 0.003], [Math.sin(a) * (0.265 - l / 2), Math.cos(a) * (0.265 - l / 2), 0.0415], { r: 0.001, rot: [0, 0, -a] });
      }
    },
    1,
  );
const hourHand = () => model("clock-hour", (b) => b.box("plastic", "#2f3540", [0.018, 0.17, 0.004], [0, 0.065, 0], { r: 0.0015 }), 1);
const minuteHand = () =>
  model(
    "clock-minute",
    (b) => {
      b.box("plastic", "#c0392b", [0.011, 0.25, 0.004], [0, 0.095, 0], { r: 0.0015 });
      b.cyl("metal", STEEL, 0.014, 0.014, 0.01, [0, 0, 0.003], { rot: [HALF_PI, 0, 0], seg: 12 });
    },
    1,
  );

/** A wall clock (facing +z) that shows the boss's real local time; hands move once a second. */
export function WallClock() {
  const hour = useRef<Group>(null);
  const minute = useRef<Group>(null);
  const last = useRef(-1);
  useFrame(() => {
    const now = new Date();
    const s = now.getSeconds();
    if (s === last.current) return;
    last.current = s;
    const m = now.getMinutes() + s / 60;
    const h = (now.getHours() % 12) + m / 60;
    if (minute.current) minute.current.rotation.z = -(m / 60) * Math.PI * 2;
    if (hour.current) hour.current.rotation.z = -(h / 12) * Math.PI * 2;
  });
  return (
    <group>
      <ModelMesh model={clockModel()} />
      <group ref={hour} position={[0, 0, 0.047]}>
        <ModelMesh model={hourHand()} cast={false} />
      </group>
      <group ref={minute} position={[0, 0, 0.052]}>
        <ModelMesh model={minuteHand()} cast={false} />
      </group>
    </group>
  );
}

const coffeeModel = () =>
  model("coffee", (b) => {
    b.shadow(2.2, 0.6, -0.4, 0.32);
    b.shadow(0.7, 0.62, 1.05, 0.36);
    // Glazed splashback with a steel trim, and a shelf of cups above it.
    b.box("tile", "#dfeae7", [2.2, 0.55, 0.02], [-0.4, 1.22, 0.015], { r: 0.003 });
    b.box("metal", STEEL, [2.22, 0.014, 0.03], [-0.4, 1.502, 0.018], { r: 0.003 });
    // Counter: toe kick, carcass, three framed doors with bar handles, stone worktop.
    b.box("plastic", BLACK, [2.04, 0.1, 0.5], [-0.4, 0.05, 0.3], { r: 0.004 });
    b.box("paint", "#4f6d68", [2.1, 0.8, 0.56], [-0.4, 0.49, 0.32], { r: 0.006 });
    for (const x of [-1.08, -0.4, 0.28]) {
      b.box("paint", "#5f7f7a", [0.64, 0.74, 0.022], [x, 0.49, 0.61], { r: 0.006 });
      b.box("paint", "#587670", [0.48, 0.56, 0.01], [x, 0.49, 0.618], { r: 0.004 });
      b.cyl("metal", "#d0b070", 0.008, 0.008, 0.2, [x, 0.79, 0.655], { rot: [0, 0, HALF_PI], seg: 10 });
      for (const s of [-1, 1]) b.cyl("metal", "#d0b070", 0.006, 0.006, 0.035, [x + s * 0.08, 0.79, 0.637], { rot: [HALF_PI, 0, 0], seg: 8 });
    }
    b.box("stone", "#efe6d6", [2.22, 0.045, 0.66], [-0.4, 0.922, 0.33], { r: 0.012 });
    b.box("stone", "#efe6d6", [2.22, 0.06, 0.02], [-0.4, 0.97, 0.03], { r: 0.004 });
    // Espresso machine: body, cup rail, group head and portafilter, drip tray, steam wand, dials.
    b.group([-1.05, 0.945, 0.3], [0, 0, 0], () => {
      b.box("paint", DARK, [0.44, 0.1, 0.36], [0, 0.07, 0], { r: 0.012 });
      b.box("metal", STEEL, [0.44, 0.3, 0.17], [0, 0.27, -0.09], { r: 0.014 });
      b.box("metal", STEEL, [0.44, 0.13, 0.34], [0, 0.4, 0], { r: 0.018 });
      b.box("metal", "#8b9096", [0.36, 0.008, 0.15], [0, 0.123, 0.09], { r: 0.002 });
      for (let i = 0; i < 9; i++) b.box("rubber", BLACK, [0.024, 0.004, 0.13], [-0.15 + i * 0.0375, 0.127, 0.09], { r: 0.001 });
      b.cyl("metal", "#aab0b7", 0.035, 0.04, 0.05, [-0.06, 0.32, 0.08], { seg: 16 });
      b.cyl("metal", "#8b9096", 0.036, 0.03, 0.025, [-0.06, 0.283, 0.08], { seg: 16 });
      b.cyl("wood", WOOD_DARK, 0.011, 0.014, 0.13, [-0.06, 0.28, 0.17], { rot: [HALF_PI - 0.12, 0, 0], seg: 10 });
      b.tube("metal", STEEL, [[0.15, 0.35, 0.1], [0.16, 0.3, 0.15], [0.165, 0.18, 0.16]], 0.006);
      for (const x of [0.06, 0.12]) b.cyl("plastic", BLACK, 0.016, 0.018, 0.018, [x, 0.4, 0.178], { rot: [HALF_PI, 0, 0], seg: 12 });
      b.turn("metal", "#6d737c", [[0.0, 0], [0.026, 0], [0.026, 0.012], [0.021, 0.014]], [-0.05, 0.4, 0.168], { rot: [HALF_PI, 0, 0], seg: 18 });
      for (const [p, q] of [[[-0.2, 0.52, 0.14], [0.2, 0.52, 0.14]], [[-0.2, 0.52, 0.14], [-0.2, 0.52, -0.14]], [[0.2, 0.52, 0.14], [0.2, 0.52, -0.14]]] as const) b.tube("metal", STEEL, [p, q], 0.005, { steps: 1 });
      for (const x of [-0.2, 0.2]) for (const z of [-0.14, 0.14]) b.cyl("metal", STEEL, 0.005, 0.005, 0.06, [x, 0.492, z], { seg: 6 });
      mug(b, "#f6f2ea", -0.1, 0.465, -0.03, 1);
      mug(b, "#f6f2ea", 0.02, 0.465, 0.02, 2);
      mug(b, "#81b29a", 0.12, 0.465, -0.05, 3);
      mug(b, "#fbf8f2", -0.06, 0.128, 0.09, 0.5);
    });
    // Grinder with a hopper of beans.
    b.group([-0.68, 0.945, 0.27], [0, 0, 0], () => {
      b.box("paint", DARK, [0.15, 0.22, 0.2], [0, 0.11, 0], { r: 0.014 });
      b.turn("glass", "#e9e2d6", [[0.035, 0.22], [0.075, 0.3], [0.078, 0.4]], [0, 0, 0], { seg: 18 });
      b.cyl("soil", "#5a3820", 0.066, 0.036, 0.07, [0, 0.265, 0], { seg: 16 });
      b.cyl("plastic", BLACK, 0.08, 0.08, 0.014, [0, 0.405, 0], { seg: 18 });
      b.box("metal", STEEL, [0.03, 0.05, 0.05], [0, 0.13, 0.12], { r: 0.004 });
    });
    // Fruit bowl.
    b.turn("ceramic", "#fbf8f2", [[0, 0], [0.06, 0], [0.065, 0.01], [0.12, 0.045], [0.16, 0.1], [0.153, 0.1], [0.11, 0.055], [0, 0.022]], [-0.3, 0.945, 0.33], { seg: 28, smooth: true });
    for (const [x, y, z, c] of [[-0.36, 1.02, 0.31, "#c8442f"], [-0.25, 1.02, 0.3, "#e39a2d"], [-0.3, 1.02, 0.39, "#8fb04a"], [-0.3, 1.075, 0.33, "#d1552f"]] as const) {
      b.ball("plastic", c, 0.052, [x, y, z], { scale: [1, 0.92, 1] });
      b.cyl("wood", "#5b4028", 0.002, 0.003, 0.018, [x, y + 0.05, z], { seg: 5, r: 0 });
    }
    mug(b, "#3d85c6", 0.13, 0.945, 0.3, -0.5);
    mug(b, "#fbf8f2", 0.27, 0.945, 0.34, 0.9);
    // Fridge: two gasketed doors, tube handles, hinges, a vent and feet.
    b.group([1.05, 0, 0.36], [0, 0, 0], () => {
      b.box("paint", "#e8e4da", [0.7, 1.64, 0.6], [0, 0.88, -0.03], { r: 0.02 });
      b.box("rubber", "#6b6862", [0.67, 1.6, 0.02], [0, 0.88, 0.275], { r: 0.004 });
      b.box("paint", "#f4f1ea", [0.7, 0.46, 0.06], [0, 1.465, 0.31], { r: 0.018 });
      b.box("paint", "#f4f1ea", [0.7, 1.12, 0.06], [0, 0.66, 0.31], { r: 0.018 });
      for (const [y, h] of [[1.42, 0.24], [0.92, 0.42]] as const) {
        b.cyl("metal", STEEL, 0.012, 0.012, h, [-0.27, y, 0.385], { seg: 10 });
        for (const s of [-1, 1]) b.cyl("metal", STEEL, 0.008, 0.008, 0.05, [-0.27, y + s * (h / 2 - 0.03), 0.362], { rot: [HALF_PI, 0, 0], seg: 8 });
      }
      for (let i = 0; i < 4; i++) b.box("plastic", BLACK, [0.5, 0.008, 0.01], [0, 0.028 + i * 0.016, 0.27], { r: 0.002 });
      for (const y of [1.7, 1.225]) b.box("metal", "#8b9096", [0.05, 0.02, 0.05], [0.31, y, 0.31], { r: 0.004 });
      b.box("metal", "#c8a45c", [0.1, 0.018, 0.004], [0.14, 1.6, 0.342], { r: 0.001 });
      for (const [x, y, c, t] of [[0.1, 0.98, "#f2cc8f", 0.08], [0.2, 0.85, "#fbf8f2", -0.1], [0.02, 0.8, "#9cc8e8", 0.05]] as const) {
        b.box("paper", c, [0.09, 0.09, 0.002], [x, y, 0.342], { r: 0.0005, rot: [0, 0, t] });
        b.cyl("plastic", "#c0392b", 0.009, 0.009, 0.006, [x, y + 0.035, 0.345], { rot: [HALF_PI, 0, 0], seg: 10 });
      }
    });
    // Two bar stools: padded seat, steel column, foot ring, weighted base.
    for (const x of [-0.95, -0.1]) {
      b.shadow(0.34, 0.34, x, 0.95);
      b.group([x, 0, 0.95], [0, 0, 0], () => {
        b.turn("leather", "#c96347", [[0, 0.625], [0.16, 0.625], [0.185, 0.64], [0.19, 0.665], [0.175, 0.69], [0.12, 0.698], [0, 0.692]], [0, 0, 0], { seg: 24, smooth: true });
        b.cyl("metal", "#8b9096", 0.13, 0.05, 0.03, [0, 0.61, 0], { seg: 18 });
        b.cyl("metal", STEEL, 0.022, 0.022, 0.56, [0, 0.32, 0], { seg: 14 });
        b.cyl("metal", "#8b9096", 0.034, 0.034, 0.2, [0, 0.16, 0], { seg: 14 });
        b.ring("metal", STEEL, 0.13, 0.009, [0, 0.25, 0], { rot: [HALF_PI, 0, 0], seg: 24 });
        for (const a of [0, HALF_PI]) b.cyl("metal", STEEL, 0.007, 0.007, 0.26, [0, 0.25, 0], { rot: [HALF_PI, 0, a], seg: 6 });
        b.turn("metal", "#6d737c", [[0.18, 0], [0.185, 0.008], [0.17, 0.02], [0.05, 0.034], [0.036, 0.06]], [0, 0, 0], { seg: 26, smooth: true });
      });
    }
    // A pendant lamp's flex and shade over the counter (its light is in Atmosphere.tsx).
    b.cyl("rubber", BLACK, 0.004, 0.004, 0.62, [0.45, 2.68, 0.42], { seg: 6, r: 0 });
    b.tube("metal", "#8b9096", [[0.45, 2.98, 0.42], [0.45, 2.98, 0.2], [0.45, 2.98, 0.0]], 0.01);
  });

/** The coffee corner against a wall (facing +z): counter with a steaming machine, fridge, stools. */
export function CoffeeCorner() {
  return (
    <group>
      <ModelMesh model={coffeeModel()} />
      <mesh position={[-0.97, 1.35, 0.472]}>
        <planeGeometry args={[0.03, 0.012]} />
        <meshStandardMaterial color="#201408" emissive="#ffb347" emissiveIntensity={4} />
      </mesh>
      <PendantShade position={[0.45, 2.36, 0.42]} />
      <group position={[-1.11, 1.18, 0.4]}>
        <Steam height={0.3} size={0.035} />
      </group>
    </group>
  );
}

const shadeModel = () =>
  model(
    "pendant",
    (b) => {
      b.turn("paint", "#2f5d56", [[0.15, -0.08], [0.153, -0.076], [0.13, 0], [0.07, 0.05], [0.022, 0.066], [0.02, 0.1], [0, 0.1]], [0, 0, 0], { seg: 28, smooth: true });
      b.turn("paint", "#f3e7cf", [[0.0, 0.06], [0.066, 0.042], [0.125, -0.004], [0.148, -0.08]], [0, 0, 0], { seg: 28, smooth: true, edge: 1 });
      b.cyl("metal", "#c8a45c", 0.016, 0.022, 0.03, [0, 0.11, 0], { seg: 12 });
    },
    1,
  );
export function PendantShade({ position }: { position: [number, number, number] }) {
  return (
    <group position={position}>
      <ModelMesh model={shadeModel()} cast={false} />
      <mesh position={[0, -0.03, 0]}>
        <sphereGeometry args={[0.042, 14, 10]} />
        <meshStandardMaterial color={air("#fff0d2")} emissive={air("#ffd08a")} emissiveIntensity={3.2} />
      </mesh>
    </group>
  );
}

/** An office chair: contoured cushions, armrests, a gas lift and a five-star base on castors. The back is at -z. */
export function Chair({ color }: { color: string }) {
  const m = model(`chair|${color}`, (b) => {
    b.shadow(0.5, 0.5);
    b.box("fabric", color, [0.5, 0.075, 0.47], [0, 0.45, 0.005], { r: 0.03, edge: 1.04 });
    b.box("plastic", BLACK, [0.44, 0.03, 0.42], [0, 0.405, 0], { r: 0.012 });
    b.group([0, 0.52, -0.24], [-0.09, 0, 0], () => {
      b.box("fabric", color, [0.46, 0.5, 0.055], [0, 0.3, 0.012], { r: 0.025, edge: 1.04 });
      b.box("fabric", color, [0.4, 0.13, 0.03], [0, 0.17, 0.042], { r: 0.014, edge: 1.04 });
      b.box("plastic", BLACK, [0.42, 0.46, 0.02], [0, 0.3, -0.024], { r: 0.01 });
      b.box("plastic", DARK, [0.07, 0.42, 0.03], [0, 0.14, -0.045], { r: 0.01 });
      for (let i = 0; i < 5; i++) b.box("plastic", DARK, [0.3, 0.012, 0.008], [0, 0.22 + i * 0.05, -0.036], { r: 0.003 });
    });
    b.box("plastic", DARK, [0.07, 0.03, 0.2], [0, 0.4, -0.18], { r: 0.008 });
    for (const s of [-1, 1]) {
      b.tube("plastic", DARK, [[s * 0.18, 0.4, 0.02], [s * 0.27, 0.42, 0.02], [s * 0.285, 0.55, 0.01], [s * 0.285, 0.64, 0]], 0.014, { seg: 8 });
      b.box("rubber", BLACK, [0.06, 0.026, 0.25], [s * 0.285, 0.655, 0.01], { r: 0.012 });
    }
    b.box("metal", "#8b9096", [0.18, 0.04, 0.2], [0, 0.375, 0], { r: 0.008 });
    b.tube("metal", STEEL, [[0.08, 0.37, 0.05], [0.2, 0.36, 0.06], [0.24, 0.36, 0.06]], 0.005);
    b.cyl("metal", STEEL, 0.019, 0.019, 0.18, [0, 0.29, 0], { seg: 14 });
    b.cyl("plastic", BLACK, 0.03, 0.034, 0.14, [0, 0.17, 0], { seg: 14 });
    b.cyl("metal", "#8b9096", 0.045, 0.055, 0.05, [0, 0.1, 0], { seg: 16 });
    for (let i = 0; i < 5; i++)
      b.group([0, 0, 0], [0, (i / 5) * Math.PI * 2, 0], () => {
        b.box("metal", "#a6abb2", [0.038, 0.026, 0.24], [0, 0.092, 0.14], { r: 0.008, rot: [0.1, 0, 0] });
        for (const s of [-1, 1]) b.cyl("rubber", BLACK, 0.026, 0.026, 0.017, [s * 0.013, 0.026, 0.25], { rot: [0, 0, HALF_PI], seg: 12 });
        b.box("plastic", DARK, [0.03, 0.026, 0.04], [0, 0.058, 0.247], { r: 0.008 });
      });
  });
  return <SharedModel model={m} />;
}

/** A meeting table with six chairs: a rounded top on two steel frames, papers, a laptop and mugs. */
export function MeetingTable() {
  const m = model("meeting", (b) => {
    b.shadow(2.6, 1.3);
    b.box("wood", "#a87b50", [2.6, 0.045, 1.2], [0, 0.735, 0], { r: 0.018 });
    b.box("wood", "#6f4e31", [2.5, 0.03, 1.1], [0, 0.7, 0], { r: 0.008 });
    for (const s of [-1, 1]) {
      b.box("metal", "#33373d", [0.06, 0.04, 0.95], [s * 0.95, 0.02, 0], { r: 0.008 });
      for (const z of [-0.36, 0.36]) b.box("metal", "#33373d", [0.05, 0.67, 0.05], [s * 0.95, 0.355, z], { r: 0.008 });
      b.box("metal", "#33373d", [0.06, 0.04, 0.8], [s * 0.95, 0.675, 0], { r: 0.008 });
    }
    b.box("metal", "#33373d", [1.9, 0.04, 0.05], [0, 0.66, 0], { r: 0.006 });
    b.box("plastic", BLACK, [0.26, 0.012, 0.11], [0, 0.763, 0], { r: 0.004 }); // the sockets' cover
    for (const [x, z, turn] of [[-0.8, 0.34, 0.1], [0.05, -0.36, -0.15], [0.82, 0.32, 0.3]] as const) {
      b.box("paper", "#fbfaf5", [0.21, 0.006, 0.29], [x, 0.761, z], { r: 0, rot: [0, turn, 0] });
      b.cyl("ceramic", x > 0.5 ? "#c46b4f" : "#f4f1ea", 0.04, 0.034, 0.09, [x + 0.22, 0.803, z - 0.02], { seg: 18, r: 0.004 });
    }
    b.group([0.62, 0.758, -0.32], [0, Math.PI + 0.2, 0], () => {
      b.box("metal", "#aeb3b9", [0.32, 0.014, 0.22], [0, 0.007, 0], { r: 0.005 });
      b.box("plastic", BLACK, [0.27, 0.003, 0.1], [0, 0.0155, -0.03], { r: 0 });
      b.box("metal", "#aeb3b9", [0.32, 0.21, 0.01], [0, 0.115, -0.13], { r: 0.004, rot: [-0.25, 0, 0] });
      b.box("ceramic", "#22303f", [0.3, 0.19, 0.002], [0, 0.116, -0.1235], { r: 0, rot: [-0.25, 0, 0] });
    });
  });
  return (
    <group>
      <ModelMesh model={m} />
      {[-0.8, 0, 0.8].flatMap((x) =>
        [-1, 1].map((s) => (
          <group key={`${x}${s}`} position={[x, 0, s * 0.92]} rotation-y={s > 0 ? Math.PI : 0}>
            <Chair color="#4a4f5a" />
          </group>
        )),
      )}
    </group>
  );
}

/** A tall house plant: a turned pot on feet, a cane and big arching leaves. */
export function Plant({ scale = 1 }: { scale?: number }) {
  const m = model("plant", (b) => {
    b.shadow(0.5, 0.5);
    b.turn("concrete", "#e2d5c2", [[0, 0.02], [0.155, 0.02], [0.17, 0.035], [0.225, 0.4], [0.24, 0.44], [0.24, 0.49], [0.225, 0.5], [0.21, 0.49], [0.2, 0.42]], [0, 0, 0], { seg: 28, smooth: true });
    for (let i = 0; i < 3; i++) b.box("wood", WOOD_DARK, [0.04, 0.03, 0.04], [Math.sin(i * 2.1) * 0.12, 0.012, Math.cos(i * 2.1) * 0.12], { r: 0.006 });
    b.cyl("soil", "#4d3828", 0.21, 0.2, 0.03, [0, 0.45, 0], { seg: 20 });
    const canes: [number, number, number, number][] = [
      [-0.05, 0.02, 0.85, 0.1],
      [0.06, 0.04, 0.6, -0.12],
      [0, -0.06, 1.05, 0.02],
    ];
    canes.forEach(([x, z, h, lean], c) => {
      b.tube("wood", "#8a7350", [[x, 0.44, z], [x + lean * 0.3, 0.44 + h * 0.5, z], [x + lean, 0.44 + h, z + lean * 0.4]], 0.014, { seg: 7 });
      for (let i = 0; i < 13; i++) {
        const t = 0.3 + (i / 13) * 0.7;
        b.leaf(GREENS[(i + c) % 4], 0.42 - 0.14 * t + (i % 3) * 0.04, 0.12, [x + lean * t, 0.44 + h * t, z + lean * 0.4 * t], i * 2.4 + c, 0.5 + 0.8 * t, 1.5);
      }
    });
  });
  return (
    <group scale={scale}>
      <ModelMesh model={m} />
    </group>
  );
}

export function WaterCooler() {
  const m = model("cooler", (b) => {
    b.shadow(0.4, 0.4);
    b.box("plastic", "#3b3f47", [0.34, 0.05, 0.34], [0, 0.03, 0], { r: 0.008 });
    b.box("plastic", "#e9ebed", [0.38, 0.9, 0.36], [0, 0.5, -0.01], { r: 0.022 });
    b.box("plastic", "#d5d9dc", [0.3, 0.2, 0.03], [0, 0.72, 0.165], { r: 0.008 });
    b.box("plastic", "#4a4f57", [0.27, 0.17, 0.02], [0, 0.72, 0.176], { r: 0.006 });
    for (const [x, c] of [[-0.06, "#3d85c6"], [0.06, "#c0392b"]] as const) {
      b.cyl("plastic", "#e9ebed", 0.014, 0.014, 0.05, [x, 0.755, 0.2], { rot: [HALF_PI, 0, 0], seg: 10 });
      b.box("plastic", c, [0.03, 0.03, 0.016], [x, 0.778, 0.216], { r: 0.005 });
      b.cyl("plastic", "#e9ebed", 0.008, 0.01, 0.025, [x, 0.735, 0.215], { seg: 8 });
    }
    b.box("metal", "#a6abb2", [0.25, 0.014, 0.1], [0, 0.625, 0.21], { r: 0.004 });
    for (let i = 0; i < 8; i++) b.box("plastic", BLACK, [0.012, 0.003, 0.075], [-0.098 + i * 0.028, 0.633, 0.21], { r: 0.001 });
    b.box("plastic", "#dfe2e4", [0.3, 0.42, 0.012], [0, 0.34, 0.172], { r: 0.006 });
    b.cyl("metal", STEEL, 0.01, 0.01, 0.012, [0.12, 0.34, 0.182], { rot: [HALF_PI, 0, 0], seg: 10 });
    for (let i = 0; i < 6; i++) b.box("plastic", "#8b9096", [0.004, 0.01, 0.24], [0.192, 0.3 + i * 0.03, 0], { r: 0.001 });
    // The bottle: a ribbed carboy upside down in its collar.
    b.turn("plastic", "#d5d9dc", [[0.15, 0.94], [0.155, 0.95], [0.12, 0.985], [0.07, 0.985]], [0, 0, 0], { seg: 24 });
    b.turn("bottle", "#9ad0ee", [[0.05, 0.965], [0.07, 0.99], [0.155, 1.04], [0.165, 1.08], [0.158, 1.12], [0.165, 1.16], [0.158, 1.2], [0.165, 1.24], [0.158, 1.28], [0.165, 1.32], [0.165, 1.4], [0.14, 1.435], [0, 1.44]], [0, 0, 0], { seg: 26, smooth: true });
    // A sleeve of paper cups.
    b.cyl("plastic", "#d5d9dc", 0.036, 0.036, 0.3, [-0.225, 0.78, 0.02], { seg: 14 });
    b.turn("paper", "#fbfaf5", [[0.024, 0.55], [0.033, 0.63], [0.03, 0.63]], [-0.225, 0, 0.02], { seg: 14 });
  });
  return <ModelMesh model={m} />;
}

export function Bookshelf() {
  const m = model("bookshelf", (b) => {
    b.shadow(1.6, 0.4);
    const oak = "#7a5334";
    b.box("wood", "#5f3f27", [1.52, 1.7, 0.02], [0, 0.92, -0.18], { r: 0.003 });
    for (const x of [-0.78, 0, 0.78]) b.box("wood", oak, [x ? 0.045 : 0.03, 1.72, 0.38], [x, 0.92, 0], { r: 0.006 });
    b.box("wood", oak, [1.6, 0.04, 0.4], [0, 1.79, 0], { r: 0.01 });
    b.box("wood", "#6a462b", [1.66, 0.03, 0.42], [0, 1.82, 0.005], { r: 0.01 });
    b.box("wood", "#5f3f27", [1.5, 0.09, 0.34], [0, 0.045, 0], { r: 0.005 });
    const shelves = [0.11, 0.53, 0.95, 1.37];
    for (const y of shelves) b.box("wood", oak, [1.54, 0.03, 0.36], [0, y, 0], { r: 0.005 });
    const colors = ["#a8472f", "#2f5f8f", "#d9b169", "#5f8f78", "#7a5aa8", "#e6dcc8", "#32435a", "#b06a3a"];
    // Books of every thickness, with bands on the spines; some lie flat, and there are ornaments between them.
    shelves.forEach((y, row) => {
      for (const bay of [-1, 1]) {
        let x = bay < 0 ? -0.74 : 0.03;
        const end = x + 0.7 - ((row + bay + 3) % 3) * 0.13;
        for (let i = 0; x < end; i++) {
          const k = (i * 7 + row * 5 + bay * 3 + 21) % 11;
          const w = 0.022 + (k % 4) * 0.009;
          const h = 0.25 + (k % 5) * 0.022;
          const d = 0.2 + (k % 3) * 0.02;
          const c = colors[(k + row) % 8];
          const z = 0.14 - d / 2;
          b.box(k % 3 ? "fabric" : "leather", c, [w, h, d], [x + w / 2, y + 0.016 + h / 2, z], { r: 0.003 });
          b.box("paper", "#f3ead6", [w - 0.007, 0.004, d - 0.012], [x + w / 2, y + 0.0175 + h, z - 0.003], { r: 0.0005, edge: 1 });
          if (k % 2) for (const t of [0.72, 0.8]) b.box("metal", "#cfa95e", [w + 0.001, 0.005, 0.002], [x + w / 2, y + 0.016 + h * t, z + d / 2], { r: 0.0004 });
          x += w + 0.002;
        }
        if ((row + bay) % 2)
          for (let i = 0; i < 2; i++) b.box("leather", colors[(row * 3 + i * 2 + 1) % 8], [0.17 - i * 0.02, 0.03, 0.12], [end + 0.05, y + 0.031 + i * 0.031, 0.05], { r: 0.003, rot: [0, 0.15 * i, 0] });
      }
    });
    b.turn("ceramic", "#3f7f86", [[0, 0], [0.04, 0], [0.065, 0.05], [0.05, 0.11], [0.022, 0.14], [0.03, 0.17]], [0.63, 0.965, 0.02], { seg: 20, smooth: true });
    b.ball("metal", "#c8a45c", 0.055, [-0.09, 1.45, 0.04]);
    b.cyl("wood", WOOD_DARK, 0.04, 0.05, 0.02, [-0.09, 1.395, 0.04], { seg: 14 });
    b.box("plastic", "#e9e4d8", [0.3, 0.2, 0.26], [-0.45, 1.935, 0], { r: 0.01 });
    b.box("paper", WHITE, [0.09, 0.05, 0.002], [-0.45, 1.95, 0.131], { r: 0.0004 });
    b.turn("concrete", "#d9cbb8", [[0, 0], [0.06, 0], [0.085, 0.11], [0.075, 0.11]], [0.45, 1.835, 0], { seg: 18 });
    bush(b, 0.45, 1.92, 0, 0.24, 2.3, 18);
  });
  return <ModelMesh model={m} />;
}

const trayModel = (color: string) =>
  model(`tray|${color}`, (b) => {
    b.shadow(0.6, 0.45);
    b.box("plastic", BLACK, [0.54, 0.05, 0.4], [0, 0.025, 0], { r: 0.004 });
    b.box("paint", color, [0.6, 0.7, 0.45], [0, 0.4, 0], { r: 0.01 });
    for (const y of [0.24, 0.57]) {
      b.box("paint", color, [0.55, 0.3, 0.018], [0, y, 0.232], { r: 0.006, edge: 1.25 });
      b.box("metal", STEEL, [0.16, 0.014, 0.02], [0, y + 0.06, 0.252], { r: 0.004 });
      b.box("metal", STEEL, [0.09, 0.04, 0.004], [0, y + 0.105, 0.243], { r: 0.001 });
      b.box("paper", "#fbfaf7", [0.075, 0.028, 0.002], [0, y + 0.105, 0.2455], { r: 0.0004 });
    }
    b.cyl("metal", "#c8a45c", 0.01, 0.01, 0.008, [0.24, 0.69, 0.245], { rot: [HALF_PI, 0, 0], seg: 10 });
    // The wire tray on top.
    b.box("wood", WOOD, [0.6, 0.02, 0.45], [0, 0.76, 0], { r: 0.006 });
    b.box("metal", "#6d737c", [0.46, 0.006, 0.36], [0, 0.778, 0], { r: 0.002 });
    for (const y of [0.8, 0.84]) {
      b.tube("metal", "#6d737c", [[-0.23, y, 0.18], [-0.23, y, -0.18]], 0.004, { steps: 1 });
      b.tube("metal", "#6d737c", [[0.23, y, 0.18], [0.23, y, -0.18]], 0.004, { steps: 1 });
      b.tube("metal", "#6d737c", [[-0.23, y, -0.18], [0.23, y, -0.18]], 0.004, { steps: 1 });
    }
    for (const x of [-0.23, 0.23]) for (const z of [-0.18, 0.18]) b.cyl("metal", "#6d737c", 0.005, 0.005, 0.07, [x, 0.81, z], { seg: 6, r: 0 });
  });
const sheetsModel = (sheets: number) =>
  model(`sheets|${sheets}`, (b) => {
    for (let i = 0; i < sheets; i++) {
      b.box("paper", i % 4 === 3 ? "#f3e3b8" : "#fbfaf7", [0.4, 0.016, 0.3], [(i % 2) * 0.012, 0.792 + i * 0.018, (i % 3) * 0.008], { r: 0.002, rot: [0, (i % 4) * 0.05 - 0.07, 0], edge: 1 });
      if (i % 3 === 1) b.box("metal", STEEL, [0.012, 0.02, 0.045], [-0.14, 0.794 + i * 0.018, 0.14], { r: 0.001 });
    }
  });

/** A filing cabinet with an in-tray; the stack of papers grows with the number of queued tasks. */
export function InTray({ count, color }: { count: number; color: string }) {
  const sheets = Math.min(count, 12);
  return (
    <group>
      <SharedModel model={trayModel(keep(color))} />
      {sheets > 0 && <ModelMesh model={sheetsModel(sheets)} />}
    </group>
  );
}

export function DoorFrame() {
  const m = model("door", (b) => {
    const c = "#565d6a";
    for (const s of [-1, 1]) {
      b.box("paint", c, [0.13, 2.44, 0.2], [s * 0.75, 1.22, 0], { r: 0.012 });
      b.box("paint", "#4a505c", [0.025, 2.4, 0.1], [s * 0.68, 1.2, 0], { r: 0.004 });
      b.box("metal", STEEL, [0.15, 0.16, 0.215], [s * 0.75, 0.08, 0], { r: 0.006 });
      for (const y of [0.35, 1.25, 2.1]) {
        b.box("metal", "#8b9096", [0.01, 0.1, 0.05], [s * 0.681, y, 0.06], { r: 0.002 });
        b.cyl("metal", STEEL, 0.009, 0.009, 0.11, [s * 0.68, y, 0.09], { seg: 8 });
      }
    }
    b.box("paint", c, [1.64, 0.14, 0.21], [0, 2.5, 0], { r: 0.012 });
    b.box("paint", "#4a505c", [1.4, 0.02, 0.1], [0, 2.425, 0], { r: 0.004 });
    b.box("metal", "#a6abb2", [1.38, 0.014, 0.2], [0, 0.008, 0], { r: 0.004 });
    // The access reader, and a boot-scraper mat with a rubber lip.
    b.box("plastic", BLACK, [0.05, 0.12, 0.02], [0.75, 1.15, 0.108], { r: 0.006 });
    b.box("rubber", "#2c2a28", [1.4, 0.014, 0.9], [0, 0.009, 0.55], { r: 0.005 });
    b.box("carpet", "#7a5c4a", [1.28, 0.012, 0.78], [0, 0.0145, 0.55], { r: 0.004, edge: 1 });
    for (let i = 0; i < 3; i++) b.box("carpet", "#4f3a2e", [1.2, 0.012, 0.03], [0, 0.0155, 0.3 + i * 0.25], { r: 0.003, edge: 1 });
  });
  return (
    <group>
      <ModelMesh model={m} />
      <mesh position={[0.75, 1.18, 0.119]}>
        <circleGeometry args={[0.006, 10]} />
        <meshStandardMaterial color="#0c1a10" emissive="#3dff83" emissiveIntensity={3} />
      </mesh>
    </group>
  );
}

/** The boss's desk: panelled walnut with a leather top, brass lamp, laptop, papers. The seat is at -z. */
export function BossDesk() {
  const m = model("boss-desk", (b) => {
    const walnut = "#6b452c";
    const deep = "#54351f";
    b.shadow(2.4, 1);
    b.box("wood", walnut, [2.4, 0.045, 1.1], [0, 0.757, 0], { r: 0.012 });
    b.box("wood", deep, [2.32, 0.035, 1.02], [0, 0.717, 0], { r: 0.008 });
    b.box("leather", "#33463d", [1.3, 0.004, 0.62], [0, 0.781, -0.16], { r: 0.001, edge: 1.3 });
    // Pedestals with brass-handled drawers, joined by a panelled front.
    for (const s of [-1, 1]) {
      b.box("wood", walnut, [0.52, 0.62, 0.86], [s * 0.86, 0.39, 0], { r: 0.008 });
      b.box("wood", deep, [0.56, 0.08, 0.9], [s * 0.86, 0.04, 0], { r: 0.008 });
      for (const y of [0.2, 0.4, 0.58]) {
        b.box("wood", "#7a5134", [0.44, 0.15, 0.018], [s * 0.86, y, -0.435], { r: 0.006 });
        b.tube("metal", "#d0a95a", [[s * 0.86 - 0.05, y, -0.445], [s * 0.86 - 0.04, y - 0.005, -0.47], [s * 0.86 + 0.04, y - 0.005, -0.47], [s * 0.86 + 0.05, y, -0.445]], 0.005);
      }
    }
    b.box("wood", deep, [1.24, 0.56, 0.03], [0, 0.42, 0.38], { r: 0.004 });
    for (const x of [-0.98, -0.49, 0, 0.49, 0.98]) {
      b.box("wood", walnut, [0.42, 0.44, 0.022], [x, 0.4, 0.44], { r: 0.008 });
      b.box("wood", "#7a5134", [0.32, 0.34, 0.014], [x, 0.4, 0.452], { r: 0.007 });
    }
    // Banker's lamp (its light is in Atmosphere.tsx).
    b.group([-0.86, 0.78, 0.12], [0, 0, 0], () => {
      b.turn("metal", "#d0a95a", [[0, 0], [0.09, 0], [0.092, 0.01], [0.05, 0.025], [0.014, 0.034], [0.012, 0.3], [0, 0.3]], [0, 0, 0], { seg: 24, smooth: true });
      b.tube("metal", "#d0a95a", [[0, 0.29, 0], [0, 0.35, -0.02], [0, 0.36, -0.06]], 0.008);
      // The shade: a half cylinder along x, open below, pale inside.
      const shade = { rot: [0, 0, HALF_PI] as const, seg: 18, arc: Math.PI };
      b.turn("ceramic", "#1f6b47", [[0.075, -0.15], [0.075, 0.15]], [0, 0.3, -0.08], shade);
      b.turn("ceramic", "#f3ecd8", [[0.072, 0.15], [0.072, -0.15]], [0, 0.3, -0.08], shade);
      for (const x of [-0.15, 0.15]) b.turn("ceramic", "#1f6b47", [[0, -0.002], [0.075, -0.002], [0.075, 0.002], [0, 0.002]], [x, 0.3, -0.08], shade);
    });
    // Laptop, papers, pen stand, phone, a mug.
    b.box("metal", "#c3c8ce", [0.36, 0.014, 0.25], [0, 0.79, -0.2], { r: 0.005 });
    b.box("plastic", DARK, [0.3, 0.003, 0.1], [0, 0.798, -0.21], { r: 0.001 });
    b.box("metal", "#c3c8ce", [0.36, 0.24, 0.01], [0, 0.9, -0.055], { r: 0.004, rot: [0.28, 0, 0] });
    for (let i = 0; i < 5; i++) b.box("paper", "#fbfaf4", [0.21, 0.004, 0.297], [0.55 + (i % 2) * 0.01, 0.782 + i * 0.0042, -0.12], { r: 0.0008, rot: [0, -0.1 + i * 0.06, 0], edge: 1 });
    b.cyl("metal", "#1f2226", 0.006, 0.005, 0.15, [0.55, 0.807, -0.1], { rot: [HALF_PI, 0, 0.6], seg: 10 });
    b.box("stone", "#2b2d30", [0.2, 0.03, 0.09], [0.3, 0.795, 0.25], { r: 0.006 });
    for (const x of [0.26, 0.34]) b.cyl("metal", "#d0a95a", 0.004, 0.006, 0.14, [x, 0.875, 0.26], { rot: [0.35, 0, 0], seg: 8, r: 0.001 });
    b.box("wood", deep, [0.3, 0.07, 0.03], [-0.1, 0.815, 0.4], { r: 0.006, rot: [-0.3, 0, 0] });
    b.box("metal", "#d0a95a", [0.26, 0.044, 0.004], [-0.1, 0.82, 0.417], { r: 0.001, rot: [-0.3, 0, 0] });
    mug(b, "#2f3a56", 0.92, 0.78, -0.2, 0.8);
  });
  return (
    <group>
      <ModelMesh model={m} />
      <mesh position={[-0.86, 1.075, 0.04]} rotation={[0, 0, HALF_PI]}>
        <capsuleGeometry args={[0.022, 0.18, 4, 10]} />
        <meshStandardMaterial color="#fff0d2" emissive="#ffd08a" emissiveIntensity={3} />
      </mesh>
    </group>
  );
}
