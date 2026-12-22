// GTA round (2026-11-29): the walker's own body in first person ("full body awareness"), procedural.
// Plain three objects built once, moved by WalkControls' frame loop (no React state, no extra useFrame, so the
// body is never a frame behind the camera).
//
// Two parts, the way first-person games split it:
// - `legs`: hips, legs and shoes in the world at the walker's feet, turned with the yaw only (not the pitch).
//   Looking down shows them; the torso stands 0.16 m behind the eye and stops 0.2 m under it, so the camera
//   (near 0.1) never sees inside it.
// - `arms`: upper arms, forearms and hands as a viewmodel, children of the camera. They are drawn last and
//   squeezed into the nearest sliver of the depth range, so they never vanish into a wall you stand against (the
//   player's radius is 0.25 m) and still cover themselves properly. Looking ahead, the arms sit a little higher and
//   bend a little more than real ones, so each hand comes up into view at the front of its swing and drops out
//   again; looking down, they hang from the shoulders beside the body.
// The walk cycle follows the distance walked (not time), so it stops when you stop, and grows with speed (a sprint
// pumps the arms). Each arm swings from the shoulder against its leg; the elbow follows a moment later and the wrist
// after that, which is what makes it look loose. Under reduced motion everything hangs still.

import { BufferGeometry, CatmullRomCurve3, Float32BufferAttribute, Group, MathUtils, Mesh, Vector3, type Material, type MeshStandardMaterial, type Object3D } from "three";
import { Builder, type V3 } from "../scene/builder";
import { surfaceMaterial, type Surface } from "../scene/pbr";

const SHIRT = "#3e5c7a";
const TROUSERS = "#2b2f38";
const SHOES = "#1f1c1b";
const SKIN = "#d9a77f";
const CUFF = "#33506b";
const HALF_PI = Math.PI / 2;
const NAIL = "#e9c3ab";
const UPPER_ARM = 0.27; // m, shoulder to elbow
const FOREARM = 0.26; // m, elbow to wrist
const KNUCKLES = 0.094; // m, wrist to knuckles
const THIGH = 0.42; // m, hip to knee

export interface BodyStep {
  /** The feet. */
  x: number;
  z: number;
  floorY: number;
  yaw: number;
  pitch: number;
  /** The stride, in radians: 2π is two steps. */
  phase: number;
  /** 0–1: how much of a walk, and how much of a sprint. */
  swing: number;
  sprint: number;
  delta: number;
  /** Reduced motion: hold still. */
  still: boolean;
}

export interface FirstPersonBody {
  legs: Group;
  arms: Group;
  update: (step: BodyStep) => void;
  dispose: () => void;
}

/** Shirt and belt, seen when you look down: top at 1.40, 0.2 m under the eye. */
function torso(b: Builder) {
  b.turn("fabric", SHIRT, [[0.165, 0.95], [0.18, 1.08], [0.195, 1.25], [0.17, 1.36], [0.09, 1.4], [0, 1.41]], [0, 0, 0.16], { seg: 22, smooth: true });
  for (let i = 0; i < 4; i++) b.cyl("plastic", "#e9ecef", 0.008, 0.008, 0.006, [0, 1.02 + i * 0.09, -0.028 - 0.004 * i], { rot: [HALF_PI, 0, 0], seg: 10 });
  b.box("fabric", CUFF, [0.026, 0.36, 0.012], [0, 1.14, -0.02], { r: 0.004 });
  b.turn("leather", "#241a14", [[0.172, 0.915], [0.18, 0.92], [0.18, 0.95], [0.17, 0.955]], [0, 0, 0.12], { seg: 22 });
  b.box("metal", "#c9b27a", [0.05, 0.04, 0.012], [0, 0.935, -0.064], { r: 0.006 });
  b.turn("fabric", TROUSERS, [[0.13, 0.8], [0.172, 0.85], [0.172, 0.93]], [0, 0, 0.1], { seg: 20, smooth: true });
}

/** The thigh, hanging from the hip at the origin to the knee. */
function thigh(b: Builder) {
  b.turn("fabric", TROUSERS, [[0.077, -THIGH], [0.088, -0.2], [0.092, 0]], [0, 0, 0], { seg: 16, smooth: true });
  b.ball("fabric", TROUSERS, 0.077, [0, -THIGH, 0], { seg: 16 });
  b.box("fabric", "#23272f", [0.006, 0.3, 0.004], [0, -0.24, -0.085], { r: 0.001 });
}

/** From the knee at the origin: a tapered trouser leg with a crease, and a laced leather shoe. */
function shin(b: Builder, side: number) {
  b.group([0, THIGH, 0], [0, 0, 0], () => {
    b.turn("fabric", TROUSERS, [[0.076, -0.8], [0.074, -0.79], [0.07, -0.6], [0.077, -THIGH]], [0, 0, 0], { seg: 16, smooth: true });
    b.box("fabric", "#23272f", [0.006, 0.3, 0.004], [0, -0.61, -0.074], { r: 0.001 });
    b.turn("fabric", "#23272f", [[0.077, -0.802], [0.081, -0.795], [0.08, -0.77], [0.075, -0.765]], [0, 0, 0], { seg: 16 });
    const x = side * 0.004;
    b.box("rubber", "#121112", [0.1, 0.025, 0.285], [x, -0.872, -0.05], { r: 0.01 });
    b.ball("leather", SHOES, 0.052, [x, -0.845, -0.125], { scale: [0.94, 0.72, 1.35], seg: 16 });
    b.ball("leather", SHOES, 0.055, [x, -0.825, 0.02], { scale: [0.86, 0.95, 1.35], seg: 16 });
    b.box("leather", "#2b2624", [0.05, 0.012, 0.09], [x, -0.79, -0.075], { r: 0.005, rot: [-0.42, 0, 0] });
    for (let i = 0; i < 4; i++) b.box("fabric", "#4a4340", [0.052, 0.006, 0.008], [x, -0.778 - i * 0.01, -0.05 - i * 0.02], { r: 0.002, rot: [-0.42, 0.25 * (i % 2 ? 1 : -1), 0] });
  });
}

// The arms are modelled hanging straight down (−y) with the palm towards the body and the thumb ahead (−z).

/** The sleeve from the shoulder at the origin to the elbow. */
function upperArm(b: Builder) {
  b.turn("fabric", SHIRT, [[0.05, -UPPER_ARM], [0.053, -0.24], [0.051, -0.21], [0.057, -0.13], [0.062, -0.03], [0.062, 0]], [0, 0, 0], { seg: 18, smooth: true });
  b.ball("fabric", SHIRT, 0.062, [0, 0, 0], { seg: 18 });
  b.ball("fabric", SHIRT, 0.05, [0, -UPPER_ARM, 0], { seg: 18 });
}

/** From the elbow at the origin to the wrist: a creased sleeve, a buttoned cuff, and a watch on the left. */
function forearm(b: Builder, side: number) {
  b.turn("fabric", SHIRT, [[0.037, -0.2], [0.041, -0.185], [0.039, -0.165], [0.044, -0.12], [0.049, -0.055], [0.047, -0.035], [0.05, 0]], [0, 0, 0], { seg: 18, smooth: true });
  b.turn("fabric", CUFF, [[0.033, -0.226], [0.038, -0.228], [0.0405, -0.222], [0.0405, -0.186], [0.037, -0.182]], [0, 0, 0], { seg: 18 });
  b.cyl("plastic", "#e9ecef", 0.0055, 0.0055, 0.004, [side * 0.028, -0.205, 0.029], { rot: [HALF_PI, 0, -side * 0.76], seg: 10 });
  if (side < 0) {
    b.group([0, -0.241, 0], [0, 0, HALF_PI], () => {
      // Here +y is away from the body (the back of the wrist) and x runs along the arm.
      b.cyl("metal", "#c8ccd1", 0.0185, 0.0195, 0.009, [0, 0.0285, 0], { seg: 22, r: 0.002 });
      b.cyl("ceramic", "#f4f4f1", 0.0155, 0.0155, 0.002, [0, 0.0335, 0], { seg: 20, r: 0 });
      b.box("metal", "#22262b", [0.002, 0.0015, 0.012], [0, 0.0349, -0.005], { r: 0 });
      b.box("metal", "#22262b", [0.008, 0.0015, 0.002], [0.0035, 0.0349, 0], { r: 0 });
      b.cyl("metal", "#c8ccd1", 0.003, 0.003, 0.005, [0, 0.029, -0.021], { rot: [HALF_PI, 0, 0], seg: 8, r: 0.001 });
    });
    b.geo("leather", "#2b1d15", loft([[0, -0.232, 0], [0, -0.234, 0], [0, -0.248, 0], [0, -0.25, 0]], [[0.022, 0.03], [0.0265, 0.034], [0.0265, 0.034], [0.022, 0.03]], 20), [0, 0, 0]);
  }
}

/** A finger or thumb. `bends`: how far each bone has turned from straight down towards the palm. `out`: along z, per metre. */
function digit(b: Builder, palm: number, from: V3, bones: readonly number[], bends: readonly number[], radius: number, out: number) {
  const points: V3[] = [from];
  let [x, y, z] = from;
  bones.forEach((length, k) => {
    x += palm * Math.sin(bends[k]) * length;
    y -= Math.cos(bends[k]) * length;
    z += out * length;
    points.push([x, y, z]);
  });
  b.geo("skin", SKIN, loft(points, [radius * 1.04, radius * 1.03, radius * 0.95, radius * 0.8].map((r) => [r, r] as const), 10, 12), [0, 0, 0]);
  b.ball("skin", SKIN, radius * 0.81, [x, y, z], { seg: 10 });
  const last = bends[bends.length - 1];
  const back = radius * 0.62;
  b.ball("skin", NAIL, radius * 0.62, [x - palm * (Math.cos(last) * back + Math.sin(last) * 0.004), y - Math.sin(last) * back + Math.cos(last) * 0.004, z], { rot: [0, 0, palm * last], scale: [0.45, 1.15, 0.9], seg: 8 });
}

/** The palm and the thumb, from the wrist at the origin. */
function hand(b: Builder, side: number) {
  const palm = -side; // the way the palm faces, along x
  // Wrist (it starts inside the cuff), heel of the hand, knuckles.
  b.geo("skin", SKIN, loft([[0, 0.04, 0], [0, 0, 0], [0, -0.022, 0], [0, -0.05, 0.001], [0, -0.078, 0.001], [0, -0.096, 0.001], [palm * 0.002, -0.104, 0.001]], [[0.018, 0.02], [0.0195, 0.0265], [0.0195, 0.03], [0.0175, 0.038], [0.0155, 0.0405], [0.0125, 0.0395], [0.006, 0.034]], 20), [0, 0, 0]);
  b.ball("skin", SKIN, 0.02, [palm * 0.009, -0.04, -0.024], { scale: [0.8, 1.55, 0.95], seg: 14 }); // the ball of the thumb
  b.ball("skin", SKIN, 0.017, [palm * 0.008, -0.045, 0.025], { scale: [0.75, 1.7, 0.8], seg: 12 });
  digit(b, palm, [palm * 0.008, -0.024, -0.027], [0.03, 0.03, 0.024], [0.34, 0.42, 0.7], 0.0112, -0.5);
}

/** The four fingers, relaxed: each a little more curled than the one before it. The origin is at the knuckles. */
function fingers(b: Builder, side: number) {
  const palm = -side;
  const lengths = [0.074, 0.082, 0.077, 0.06];
  for (let i = 0; i < 4; i++) {
    const z = -0.0295 + i * 0.0198;
    const l = lengths[i];
    const first = 0.42 + 0.09 * i;
    const second = first + 0.72 + 0.06 * i;
    const y = [-0.094, -0.098, -0.095, -0.088][i];
    digit(b, palm, [palm * 0.001, y + KNUCKLES, z], [l * 0.45, l * 0.31, l * 0.24], [first, second, second + 0.45], [0.0091, 0.0094, 0.009, 0.0079][i], (i - 1.5) * 0.02);
    b.ball("skin", SKIN, 0.0098, [side * 0.0035, y + KNUCKLES + 0.003, z], { scale: [0.85, 1.1, 0.9], seg: 10 }); // the knuckle
  }
}

/** A tube through some points whose oval section ([radius across x, radius across z] per point) changes on the way. */
function loft(points: readonly V3[], radii: readonly (readonly [number, number])[], seg: number, steps = (points.length - 1) * 4): BufferGeometry {
  const curve = new CatmullRomCurve3(points.map((p) => new Vector3(...p)), false, "centripetal");
  const position: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const centre = new Vector3();
  const along = new Vector3();
  const u = new Vector3();
  const v = new Vector3();
  let length = 0;
  let before: Vector3 | null = null;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    curve.getPoint(t, centre);
    curve.getTangent(t, along);
    // The section keeps facing z: none of these parts ever runs along it.
    u.set(0, 0, 1).cross(along).normalize();
    v.crossVectors(along, u);
    const at = t * (radii.length - 1);
    const k = Math.min(radii.length - 2, Math.floor(at));
    const w = MathUtils.smoothstep(at - k, 0, 1);
    const rx = MathUtils.lerp(radii[k][0], radii[k + 1][0], w);
    const rz = MathUtils.lerp(radii[k][1], radii[k + 1][1], w);
    if (before) length += before.distanceTo(centre);
    before = centre.clone();
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      const [c, s] = [Math.cos(a) * rx, Math.sin(a) * rz];
      position.push(centre.x + u.x * c + v.x * s, centre.y + u.y * c + v.y * s, centre.z + u.z * c + v.z * s);
      uv.push(a * Math.max(rx, rz), length);
      if (i < steps && j < seg) {
        const p = i * (seg + 1) + j;
        index.push(p, p + 1, p + seg + 1, p + 1, p + seg + 2, p + seg + 1);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(position, 3));
  g.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  // Where the tube closes on itself, both edges share one normal, so no seam shows.
  const n = g.attributes.normal;
  for (let i = 0; i <= steps; i++) {
    const [p, q] = [i * (seg + 1), i * (seg + 1) + seg];
    u.fromBufferAttribute(n, p).add(v.fromBufferAttribute(n, q)).normalize();
    n.setXYZ(p, u.x, u.y, u.z);
    n.setXYZ(q, u.x, u.y, u.z);
  }
  return g;
}

export function createBody(): FirstPersonBody {
  const geometries: { dispose: () => void }[] = [];
  const near = new Map<Surface, Material>();
  /** The arms' own materials: everything else in the view is farther than they are. */
  const viewMaterial = (surface: Surface) => {
    let m = near.get(surface);
    if (!m) {
      m = (surfaceMaterial(surface) as MeshStandardMaterial).clone();
      if (surface === "fabric") {
        // Right in front of your eyes, the weave has to be finer.
        for (const key of ["map", "roughnessMap", "bumpMap"] as const) {
          const t = (m as MeshStandardMaterial)[key]!.clone();
          t.repeat.multiplyScalar(3);
          (m as MeshStandardMaterial)[key] = t;
          geometries.push(t);
        }
        (m as MeshStandardMaterial).bumpScale *= 0.5;
      }
      m.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>", "#include <project_vertex>\ngl_Position.z = -gl_Position.w + (gl_Position.z + gl_Position.w) * 0.03;");
      };
      m.customProgramCacheKey = () => "siverse-viewmodel";
      near.set(surface, m);
    }
    return m;
  };
  const add = (parent: Object3D, draw: (b: Builder) => void, viewmodel = false) => {
    const b = new Builder(1);
    draw(b);
    for (const { surface, geometry } of b.build()) {
      geometries.push(geometry);
      const mesh = new Mesh(geometry, viewmodel ? viewMaterial(surface) : surfaceMaterial(surface));
      if (viewmodel) mesh.renderOrder = 10;
      parent.add(mesh);
    }
  };

  // ---- Legs (world) ----
  const legs = new Group();
  add(legs, torso);
  const joint = (parent: Object3D, x: number, y: number, z: number, draw: (b: Builder) => void, viewmodel = false) => {
    const g = new Group();
    g.position.set(x, y, z);
    parent.add(g);
    add(g, draw, viewmodel);
    return g;
  };
  const leftRight = [-1, 1];
  const legJoints = leftRight.map((side) => {
    const hip = joint(legs, side * 0.1, 0.89, 0.06, thigh);
    return { hip, knee: joint(hip, 0, -THIGH, 0, (b) => shin(b, side)) };
  });

  // ---- Arms (viewmodel, camera space: x right, y up, −z ahead) ----
  const arms = new Group();
  const armJoints = leftRight.map((side) => {
    const shoulder = joint(arms, side * 0.2, 0, 0, upperArm, true);
    shoulder.rotation.order = "YXZ";
    const elbow = joint(shoulder, 0, -UPPER_ARM, 0, (b) => forearm(b, side), true);
    const wrist = joint(elbow, 0, -FOREARM, 0, (b) => hand(b, side), true);
    wrist.rotation.order = "YXZ";
    const knuckles = joint(wrist, 0, -KNUCKLES, 0, (b) => fingers(b, side), true);
    return { side, shoulder, elbow, wrist, knuckles };
  });

  let amount = 0; // eased: the arms take a step to get going, and settle after you stop
  let turn = 0; // the arms trail a little behind a turn
  let lastYaw: number | null = null;
  let time = 0;
  const ease = (from: number, to: number, rate: number, delta: number) => from + (to - from) * (1 - Math.exp(-rate * delta));

  const update: FirstPersonBody["update"] = ({ x, z, floorY, yaw, pitch, phase, swing, sprint, delta, still }) => {
    legs.position.set(x, floorY, z);
    legs.rotation.set(0, yaw, 0);
    const walk = still ? 0 : swing;
    const stride = (0.42 + 0.25 * sprint) * walk;
    legJoints.forEach(({ hip, knee }, i) => {
      const p = phase + i * Math.PI;
      hip.rotation.x = Math.sin(p) * stride + 0.1 * stride;
      // The knee bends while the leg comes forward, and is nearly straight when the foot lands.
      knee.rotation.x = -stride * (0.12 + 1.5 * Math.max(0, Math.cos(p)) ** 2);
    });

    if (still) amount = turn = 0;
    else {
      time += delta;
      amount = ease(amount, swing, swing > amount ? 7 : 4, delta);
      const rate = lastYaw === null || delta <= 0 ? 0 : (yaw - lastYaw) / delta;
      turn = ease(turn, MathUtils.clamp(-rate * 0.03, -0.09, 0.09), 9, delta);
    }
    lastYaw = yaw;

    // Looking down, the arms stay with the body; looking up, they mostly drop out of view.
    const down = MathUtils.smoothstep(-pitch, 0.1, 0.9);
    arms.rotation.set(-pitch * (pitch < 0 ? down : 0.7), turn, 0);
    arms.position.y = amount * 0.006 * Math.sin(2 * phase - 0.7);
    const shoulderY = MathUtils.lerp(-0.09 - 0.06 * sprint, -0.26, down);
    const breath = still ? 0 : 0.012 * Math.sin(time * 1.5);
    for (const { side, shoulder, elbow, wrist, knuckles } of armJoints) {
      const p = phase + (side < 0 ? Math.PI : 0); // against the leg on the same side
      const wave = (lag: number) => Math.sin(p - lag) * amount;
      const ahead = Math.max(0, wave(0.15));
      shoulder.position.y = shoulderY;
      shoulder.rotation.set(
        0.08 + 0.12 * amount * (1 - down) + breath + (MathUtils.lerp(0.42, 0.34, down) + 0.2 * sprint) * wave(0),
        side * (0.03 + (0.13 + 0.16 * sprint) * ahead), // it swings in across the body, not straight ahead
        side * (0.07 - 0.03 * ahead),
      );
      const bend = MathUtils.lerp(0.9 + 0.3 * sprint, 0.42 + 0.9 * sprint, down);
      elbow.rotation.x = MathUtils.lerp(0.28, bend, amount) + breath + MathUtils.lerp(0.45, 0.24, down) * wave(0.45);
      wrist.rotation.set(-0.14 - 0.13 * wave(1), side * (0.42 - 0.12 * wave(0.6)), -side * (0.08 + 0.1 * wave(1.1)));
      knuckles.rotation.z = -side * (0.55 * sprint + 0.06 * wave(1.3)); // running closes the hand
    }
  };

  return {
    legs,
    arms,
    update,
    dispose: () => {
      geometries.forEach((g) => g.dispose());
      near.forEach((m) => m.dispose());
    },
  };
}
