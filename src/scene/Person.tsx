import { useRef, type RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { MathUtils, type Group } from "three";
import { motion as reducedMotion } from "../motion";
import { model, type Builder } from "./builder";
import { ModelMesh } from "./ModelMesh";

// A stylised person built in code (builder.ts), so the project needs no 3D asset files. The parent
// drives the pose through a `motion` ref; this component animates limbs to match every frame.

export interface Motion {
  walking: boolean;
  sitting: boolean;
  typing: boolean;
}

const SKIN_TONES = ["#f1c7a5", "#e0ac8a", "#c68863", "#a86c4a", "#7d4e33", "#f6d3b8"];
const HAIR_COLORS = ["#2b1d14", "#4a3020", "#121212", "#8a5a2b", "#c99a5b", "#6b6b6b", "#3b2a4a"];

/** Stable look for a name, so the same worker always looks the same. */
export function lookFor(seed: string) {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return {
    skin: SKIN_TONES[hash % SKIN_TONES.length],
    hair: HAIR_COLORS[(hash >> 3) % HAIR_COLORS.length],
    longHair: ((hash >> 6) & 1) === 1,
  };
}

interface PersonProps {
  shirt: string;
  skin: string;
  hair: string;
  longHair?: boolean;
  pants?: string;
  tie?: string;
  motion: RefObject<Motion>;
}

const HALF_PI = Math.PI / 2;

/** Trousers with a knee, a cuff and a crease, and a laced shoe on a rubber sole. The hip is at the origin. */
const legModel = (pants: string) =>
  model(
    `leg|${pants}`,
    (b) => {
      b.turn("fabric", pants, [[0.055, -0.56], [0.066, -0.555], [0.067, -0.5], [0.072, -0.38], [0.077, -0.3], [0.08, -0.2], [0.092, -0.05], [0.09, 0.03], [0.05, 0.07], [0, 0.075]], [0, 0, 0], { seg: 14, smooth: true });
      b.ring("fabric", pants, 0.064, 0.007, [0, -0.548, 0], { rot: [HALF_PI, 0, 0], seg: 14 });
      b.cyl("fabric", "#4d4f57", 0.042, 0.04, 0.05, [0, -0.57, 0], { seg: 12 });
      b.box("rubber", "#ddd6c8", [0.105, 0.022, 0.27], [0, -0.609, 0.045], { r: 0.01 });
      b.ball("leather", "#2a2320", 0.056, [0, -0.6, -0.02], { scale: [0.94, 1, 1.1], to: HALF_PI });
      b.ball("leather", "#2a2320", 0.052, [0, -0.6, 0.075], { scale: [1, 0.92, 1.95], to: HALF_PI, seg: 16 });
      for (let i = 0; i < 3; i++) b.box("fabric", "#d9d2c4", [0.04, 0.005, 0.006], [0, -0.546 - i * 0.004, 0.045 + i * 0.02], { r: 0.002, rot: [0.4, 0, 0] });
    },
    1,
  );

/** A sleeve, cuff, and a hand with a thumb and four fingers. The shoulder is at the origin. */
const armModel = (shirt: string, skin: string, side: number) =>
  model(
    `arm|${shirt}|${skin}|${side}`,
    (b) => {
      b.turn("fabric", shirt, [[0.038, -0.4], [0.046, -0.395], [0.05, -0.34], [0.055, -0.22], [0.062, -0.1], [0.068, 0], [0.05, 0.055], [0, 0.07]], [0, 0, 0], { seg: 13, smooth: true });
      b.turn("fabric", shirt, [[0.044, -0.415], [0.05, -0.412], [0.051, -0.375], [0.046, -0.37]], [0, 0, 0], { seg: 13, edge: 1 });
      b.ball("ceramic", "#f3efe6", 0.006, [side * 0.051, -0.393, 0.004], { seg: 6 });
      b.cyl("skin", skin, 0.03, 0.028, 0.05, [0, -0.425, 0], { seg: 10 });
      b.ball("skin", skin, 0.042, [0, -0.47, 0.004], { scale: [0.62, 1.05, 0.95], seg: 10 });
      for (let i = 0; i < 4; i++) b.ball("skin", skin, 0.013, [0, -0.515 + Math.abs(i - 1.4) * 0.004, -0.022 + i * 0.0165], { scale: [0.95, 2.2, 0.75], seg: 7 });
      b.ball("skin", skin, 0.013, [-side * 0.006, -0.472, 0.046], { scale: [0.9, 2, 0.85], rot: [-0.55, 0, 0], seg: 7 });
    },
    1,
  );

function torso(b: Builder, shirt: string, skin: string, pants: string, tie?: string) {
  // The body: hips, waist, chest and sloping shoulders, flattened front to back.
  b.group([0, 0, 0], [0, 0, 0], () => {
    b.turn("fabric", pants, [[0, 0.58], [0.09, 0.585], [0.16, 0.615], [0.194, 0.675], [0.19, 0.745]], [0, 0, 0], { seg: 20, smooth: true });
    b.turn("fabric", shirt, [[0.202, 0.725], [0.206, 0.735], [0.2, 0.82], [0.215, 0.95], [0.232, 1.06], [0.232, 1.14], [0.2, 1.21], [0.13, 1.255], [0.075, 1.27]], [0, 0, 0], { seg: 22, smooth: true });
    b.turn("leather", "#2f2620", [[0.204, 0.725], [0.208, 0.728], [0.208, 0.757], [0.204, 0.76]], [0, 0, 0], { seg: 22 });
  }, [1, 1, 0.72]);
  b.box("metal", "#cfa95e", [0.045, 0.034, 0.01], [0, 0.742, 0.151], { r: 0.004 });
  // Collar, placket with buttons, chest pocket.
  for (const s of [-1, 1]) b.box("fabric", shirt, [0.085, 0.012, 0.05], [s * 0.05, 1.262, 0.062], { r: 0.005, rot: [0.75, s * 0.55, s * -0.35], edge: 1.2 });
  b.ring("fabric", shirt, 0.07, 0.016, [0, 1.262, 0], { rot: [HALF_PI, 0, 0], seg: 18 });
  if (tie) {
    b.box("fabric", tie, [0.045, 0.035, 0.022], [0, 1.238, 0.096], { r: 0.008, rot: [-0.45, 0, 0] });
    b.extrude("fabric", tie, [[-0.016, 0.17], [0.016, 0.17], [0.034, -0.13], [0, -0.17], [-0.034, -0.13]], 0.012, [0, 1.05, 0.171], { r: 0.003, rot: [-0.04, 0, 0] });
  } else {
    b.box("fabric", shirt, [0.032, 0.36, 0.008], [0, 1.0, 0.163], { r: 0.003, rot: [0.03, 0, 0], edge: 1.18 });
    for (let i = 0; i < 4; i++) b.cyl("ceramic", "#f3efe6", 0.007, 0.007, 0.004, [0, 0.87 + i * 0.08, 0.163 + i * 0.0026], { rot: [HALF_PI, 0, 0], seg: 8, r: 0.001 });
  }
  b.box("fabric", shirt, [0.075, 0.08, 0.008], [0.095, 1.07, 0.152], { r: 0.003, rot: [0, 0.3, 0], edge: 1.18 });
  // A lanyard card, so everyone reads as staff.
  if (!tie) {
    for (const s of [-1, 1]) b.tube("fabric", "#3d4a63", [[s * 0.07, 1.255, 0.04], [s * 0.05, 1.14, 0.158], [s * 0.012, 0.99, 0.174]], 0.0045, { seg: 5 });
    b.box("plastic", "#f7f5ef", [0.055, 0.075, 0.004], [0, 0.945, 0.174], { r: 0.0015 });
    b.box("paper", "#6f8fb3", [0.022, 0.026, 0.002], [-0.01, 0.955, 0.1775], { r: 0.0005 });
  }
  b.cyl("skin", skin, 0.052, 0.058, 0.1, [0, 1.29, 0], { seg: 14 });
}

function head(b: Builder, skin: string, hair: string, longHair: boolean) {
  const Y = 1.5;
  // Skull and jaw, ears, nose, brows, eyes with irises, a mouth.
  const skull: [number, number][] = [];
  for (let i = 0; i <= 18; i++) {
    const t = (i / 18) * Math.PI; // chin to crown, narrower at the jaw
    const y = -Math.cos(t);
    skull.push([0.19 * Math.sin(t) ** 0.92 * (y < 0 ? 1 + 0.2 * y : 1), Y + 0.005 + y * (y < 0 ? 0.205 : 0.2)]);
  }
  b.turn("skin", skin, skull, [0, 0, 0.004], { seg: 26, smooth: true });
  for (const s of [-1, 1]) {
    b.ball("skin", skin, 0.04, [s * 0.185, Y - 0.005, -0.005], { scale: [0.42, 1, 0.75], seg: 10 });
    b.ball("ceramic", "#fbf8f4", 0.031, [s * 0.07, Y + 0.012, 0.163], { scale: [1, 1.08, 0.6], seg: 14 });
    b.ball("ceramic", "#4a3524", 0.019, [s * 0.068, Y + 0.01, 0.176], { scale: [1, 1.1, 0.5], seg: 12 });
    b.ball("ceramic", "#121212", 0.011, [s * 0.067, Y + 0.01, 0.1835], { scale: [1, 1.1, 0.4], seg: 10 });
    b.ball("ceramic", "#ffffff", 0.004, [s * 0.067 + 0.006, Y + 0.018, 0.1865], { seg: 6 });
    b.ball("hair", hair, 0.034, [s * 0.072, Y + 0.063, 0.168], { scale: [1.05, 0.22, 0.4], rot: [0, s * 0.35, s * -0.1], seg: 10 });
  }
  b.ball("skin", skin, 0.024, [0, Y - 0.03, 0.188], { scale: [0.9, 1.15, 0.95], seg: 12 });
  b.tube("skin", "#a4544a", [[-0.042, Y - 0.092, 0.166], [0, Y - 0.102, 0.178], [0.042, Y - 0.092, 0.166]], 0.0065, { seg: 6 });
  // Hair: a cap over the crown, a swept fringe, sideburns; long hair falls behind the shoulders.
  b.ball("hair", hair, 0.206, [0, Y + 0.035, -0.022], { scale: [0.98, 1.02, 1.02], to: 1.62, rot: [-0.42, 0, 0], seg: 24 });
  for (let i = 0; i < 7; i++) {
    const x = -0.13 + i * 0.043;
    b.ball("hair", hair, 0.052, [x, Y + 0.148 - Math.abs(x) * 0.32, 0.112 - Math.abs(x) * 0.42], { scale: [0.75, 0.62, 1.5], rot: [0.75, 0.35, -0.5], seg: 9 });
  }
  for (const s of [-1, 1]) b.box("hair", hair, [0.02, 0.085, 0.045], [s * 0.178, Y + 0.035, 0.03], { r: 0.008, edge: 1 });
  if (longHair) {
    b.turn("hair", hair, [[0.1, Y - 0.32], [0.15, Y - 0.29], [0.178, Y - 0.16], [0.198, Y], [0.19, Y + 0.08]], [0, 0, -0.03], { seg: 22, smooth: true, arc: Math.PI * 1.16, rot: [0, Math.PI * 0.42, 0] });
    for (const s of [-1, 1]) b.ball("hair", hair, 0.05, [s * 0.165, Y - 0.12, 0.02], { scale: [0.55, 2.9, 0.85], seg: 10 });
  }
}

const bodyModel = (p: Omit<PersonProps, "motion" | "pants"> & { pants: string }) =>
  model(
    `body|${p.shirt}|${p.skin}|${p.hair}|${p.longHair}|${p.pants}|${p.tie}`,
    (b) => {
      torso(b, p.shirt, p.skin, p.pants, p.tie);
      head(b, p.skin, p.hair, !!p.longHair);
    },
    1,
  );
const shadowModel = () => model("person-shadow", (b) => b.shadow(0.42, 0.36, 0, 0.02, 0.022));

export function Person({ shirt, skin, hair, longHair, pants = "#3d4451", tie, motion }: PersonProps) {
  const body = useRef<Group>(null);
  const legL = useRef<Group>(null);
  const legR = useRef<Group>(null);
  const armL = useRef<Group>(null);
  const armR = useRef<Group>(null);
  const clock = useRef(Math.random() * 10);

  useFrame((_, delta) => {
    const m = motion.current;
    if (!m || !body.current || !legL.current || !legR.current || !armL.current || !armR.current) return;
    const t = (clock.current += delta);
    const k = 1 - Math.exp(-delta * 12); // frame-rate independent smoothing
    const swing = m.walking ? Math.sin(t * 9) * 0.55 : 0;
    const legBase = m.sitting ? -Math.PI / 2 : 0;

    legL.current.rotation.x = MathUtils.lerp(legL.current.rotation.x, legBase + swing, k);
    legR.current.rotation.x = MathUtils.lerp(legR.current.rotation.x, legBase - swing, k);

    // Under reduced motion, seated typists hold still; walkers keep their stride (it shows who's moving).
    const calm = reducedMotion.reduced;
    const armTargetL = m.typing ? -1.15 + (calm ? 0 : Math.sin(t * 16) * 0.09) : -swing * 0.8;
    const armTargetR = m.typing ? -1.15 + (calm ? 0 : Math.sin(t * 16 + 1.7) * 0.09) : swing * 0.8;
    armL.current.rotation.x = MathUtils.lerp(armL.current.rotation.x, armTargetL, k);
    armR.current.rotation.x = MathUtils.lerp(armR.current.rotation.x, armTargetR, k);

    const bob = m.walking ? Math.abs(Math.sin(t * 9)) * 0.05 : m.typing && !calm ? Math.sin(t * 2.2) * 0.012 : 0;
    body.current.position.y = MathUtils.lerp(body.current.position.y, (m.sitting ? -0.17 : 0) + bob, k);
  });

  return (
    <>
      <ModelMesh model={shadowModel()} />
      <group ref={body}>
        <group ref={legL} position={[-0.1, 0.62, 0]}>
          <ModelMesh model={legModel(pants)} />
        </group>
        <group ref={legR} position={[0.1, 0.62, 0]}>
          <ModelMesh model={legModel(pants)} />
        </group>
        <group ref={armL} position={[-0.265, 1.15, 0]} rotation-z={-0.07}>
          <ModelMesh model={armModel(shirt, skin, -1)} />
        </group>
        <group ref={armR} position={[0.265, 1.15, 0]} rotation-z={0.07}>
          <ModelMesh model={armModel(shirt, skin, 1)} />
        </group>
        <ModelMesh model={bodyModel({ shirt, skin, hair, longHair, pants, tie })} />
      </group>
    </>
  );
}
