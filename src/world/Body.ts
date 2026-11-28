// GTA round (2026-11-29): the walker's own body in first person ("full body awareness"), low-poly and procedural.
// Plain three objects built once, moved by WalkControls' frame loop (no React state, no extra useFrame, so the
// body is never a frame behind the camera).
//
// Two parts, the way first-person games split it:
// - `legs`: hips, legs and shoes in the world at the walker's feet, turned with the yaw only (not the pitch).
//   Looking down shows them; the torso stands 0.16 m behind the eye and stops 0.2 m under it, so the camera
//   (near 0.1) never sees inside it.
// - `arms`: forearms and hands as a viewmodel, children of the camera, low in the frame. They draw on top
//   (depthTest off, high renderOrder), so they never vanish into a wall you stand against (the player's radius is
//   0.25 m; the hands reach 0.5 m).
// The walk cycle: legs and arms swing with the distance walked (not time), so they stop when you stop, and the
// swing grows with speed (a sprint pumps the arms). Under reduced motion they hold still.

import { BoxGeometry, Group, Mesh, MeshStandardMaterial, type Object3D } from "three";

const SHIRT = "#3e5c7a";
const TROUSERS = "#2b2f38";
const SHOES = "#1a1a1d";
const SKIN = "#d9a77f";
const CUFF = "#33506b";
// The arms' rest pose (camera space). At −0.3 with no tilt the hands sat on the bottom edge of the view (the
// first AFTER shot); −0.25 and a 0.1 rad tilt bring them up to ≈ 26° under the centre.
const ARM_Y = -0.25;
const ARM_TILT = 0.1;

export interface FirstPersonBody {
  legs: Group;
  arms: Group;
  /** x, z, floorY: the feet. phase: the stride (radians, 2π = two steps). swing 0–1: how much. */
  update: (x: number, z: number, floorY: number, yaw: number, phase: number, swing: number, sprint: number) => void;
  dispose: () => void;
}

export function createBody(): FirstPersonBody {
  const geo = new BoxGeometry(1, 1, 1);
  const mats = [SHIRT, TROUSERS, SHOES, SKIN, CUFF].map((c) => new MeshStandardMaterial({ color: c, roughness: 0.8 }));
  const [shirt, trousers, shoes, skin, cuff] = mats;
  const part = (mat: MeshStandardMaterial, w: number, h: number, d: number, x: number, y: number, z: number, parent: Object3D) => {
    const m = new Mesh(geo, mat);
    m.scale.set(w, h, d);
    m.position.set(x, y, z);
    m.castShadow = false;
    m.receiveShadow = false;
    parent.add(m);
    return m;
  };

  // ---- Legs (world) ----
  const legs = new Group();
  part(shirt, 0.4, 0.5, 0.22, 0, 1.15, 0.16, legs); // torso: top at 1.40, 0.2 m under the eye
  part(trousers, 0.36, 0.16, 0.22, 0, 0.88, 0.08, legs); // hips
  const hips: Group[] = [];
  for (const side of [-1, 1]) {
    const hip = new Group(); // the pivot
    hip.position.set(side * 0.1, 0.86, 0.06);
    legs.add(hip);
    part(trousers, 0.15, 0.8, 0.17, 0, -0.42, 0, hip);
    part(shoes, 0.13, 0.09, 0.28, 0, -0.84, -0.05, hip);
    hips.push(hip);
  }

  // ---- Arms (viewmodel, camera space: x right, y up, −z ahead) ----
  const arms = new Group();
  const shoulders: Group[] = [];
  for (const side of [-1, 1]) {
    const sh = new Group();
    sh.position.set(side * 0.27, ARM_Y, -0.12);
    sh.rotation.x = ARM_TILT;
    arms.add(sh);
    part(shirt, 0.1, 0.1, 0.36, 0, 0, -0.18, sh); // forearm
    part(cuff, 0.105, 0.105, 0.05, 0, 0, -0.36, sh);
    part(skin, 0.085, 0.07, 0.12, 0, -0.005, -0.43, sh); // hand
    shoulders.push(sh);
  }
  // Drawn on top of the world: own materials with depthTest off (the legs keep theirs).
  const viewMats = [shirt, cuff, skin].map((m) => {
    const v = m.clone();
    v.depthTest = false;
    v.depthWrite = false;
    return v;
  });
  arms.traverse((o) => {
    if (o instanceof Mesh) {
      const k = [shirt, cuff, skin].indexOf(o.material as MeshStandardMaterial);
      if (k >= 0) o.material = viewMats[k];
    }
  });
  // Forearm first, then cuff, then hand (they overlap in that order from the camera's side).
  shoulders.forEach((sh) => sh.children.forEach((c, k) => (c.renderOrder = 10 + k)));

  const update: FirstPersonBody["update"] = (x, z, floorY, yaw, phase, swing, sprint) => {
    legs.position.set(x, floorY, z);
    legs.rotation.set(0, yaw, 0);
    const s = Math.sin(phase);
    const legAmp = (0.42 + 0.25 * sprint) * swing;
    hips[0].rotation.x = s * legAmp;
    hips[1].rotation.x = -s * legAmp;
    // Arms: swing opposite to the legs; a sprint pumps them higher and brings them in.
    const armAmp = (0.12 + 0.3 * sprint) * swing;
    // A small upward tilt (ARM_TILT) keeps the hands in the lower fifth of a 70° view (≈ 26° under centre).
    shoulders[0].rotation.x = ARM_TILT - s * armAmp + 0.05 * sprint;
    shoulders[1].rotation.x = ARM_TILT + s * armAmp + 0.05 * sprint;
    shoulders[0].position.y = ARM_Y - 0.02 * swing + 0.04 * sprint * Math.max(0, -s);
    shoulders[1].position.y = ARM_Y - 0.02 * swing + 0.04 * sprint * Math.max(0, s);
    shoulders[0].position.x = -0.27 + 0.03 * sprint;
    shoulders[1].position.x = 0.27 - 0.03 * sprint;
  };

  return {
    legs,
    arms,
    update,
    dispose: () => {
      geo.dispose();
      mats.forEach((m) => m.dispose());
      viewMats.forEach((m) => m.dispose());
    },
  };
}
