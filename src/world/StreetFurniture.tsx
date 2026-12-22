import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, InstancedMesh, Matrix4, Object3D, SRGBColorSpace, Vector3 } from "three";
import { STREET_Y, type OfficeLayout } from "../layout";
import type { Phase } from "../scene/OfficeScene";
import { surfaceMaterial } from "../scene/pbr";
import { useStore } from "../store";
import { frontageSlots, streetNames, type CityBlock, type Slot } from "./cityBlock";
import { propGeometry, propMaterial, propUniforms } from "./props";
import { citySeedFor } from "./rng";
import { signalAt, type Lamp } from "./signals";

// Roadmap 3c-i-a: the office's own sidewalk furniture (lamps, the corner signal pole, a hydrant, a bin) from
// cityBlock's seed-free slots. Lazy (mounted by Exterior inside its hidden group the first time the building is
// seen from outside), so office view never loads it. No lights, no shadows (lamps on the avenue sit at the shadow
// box's edge, and swimming pole shadows look wrong). Colliders: colliders.ts, same slots.
// Roadmap 3c-i-b (round 13): the signal's lenses on a 90 s clock (signals.ts), street-name blades on the pole,
// and warm pools of light under the lamps after dark. The models are props.ts's, the same as the rest of the city's.

/** The lamp's lens in the slot's own frame (local +z points at the street, rotY turns it), as in props.ts. */
const HEAD_AT = [0, 4.38, 0.85] as const;
/** Lamp heads by phase. After dark they are light sources, brighter than white, so they bloom. */
export const headColor = (c: Color, phase: Phase): Color =>
  phase === "night" ? c.set("#ffd9a0").multiplyScalar(5) : phase === "evening" ? c.set("#ffd091").multiplyScalar(3.2) : c.set("#d9d4c8");
/** How brightly headlights, tail lights, shop signs… glow (props.ts). */
export const PROP_GLOW: Record<Phase, number> = { morning: 0.12, day: 0.06, evening: 0.85, night: 1 };

// Signal lenses: four faces, so the boss sees a lit lamp from the outside camera (+x/+z) and from the door (−x/−z).
// The avenue runs along z, so the faces with a ±z normal face avenue traffic; ±x faces belong to the street.
const FACES: { n: [number, number]; road: "street" | "avenue" }[] = [
  { n: [1, 0], road: "street" },
  { n: [-1, 0], road: "street" },
  { n: [0, 1], road: "avenue" },
  { n: [0, -1], road: "avenue" },
];
const LAMPS: { lamp: Lamp; y: number }[] = [
  { lamp: "red", y: 3.15 },
  { lamp: "yellow", y: 2.9 },
  { lamp: "green", y: 2.65 },
];
const LIT: Record<Lamp, string> = { red: "#ff2418", yellow: "#ffa200", green: "#14d878" };
const UNLIT: Record<Lamp, string> = { red: "#3a1512", yellow: "#3a2c10", green: "#0f3323" };
/** A signal lens: its own dark glass, or lit (and blooming) when it is the one that is `on`. */
export const lensColor = (c: Color, lamp: Lamp, on: Lamp): Color => (lamp === on ? c.set(LIT[lamp]).multiplyScalar(3) : c.set(UNLIT[lamp]));
const LENS_COUNT = FACES.length * LAMPS.length;

/** The name blades dim with the street after dark (Exterior's SIDEWALK_TINT). */
const PLATE_TINT: Record<Phase, string> = { morning: "#ffffff", day: "#ffffff", evening: "#d8d4d0", night: "#9a98a6" };

/** Two 512 × 114 bands (street on top, avenue below) for 0.9 × 0.2 m blades: the same 4.5 : 1 shape, no stretch. */
function plateTexture(names: CityBlock["names"]): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const g = canvas.getContext("2d")!;
  const font = (p: number) => `600 ${p}px system-ui, "Segoe UI", sans-serif`;
  const band = (y: number, text: string) => {
    g.fillStyle = "#1e6b3c";
    g.fillRect(0, y, 512, 114);
    g.strokeStyle = "#ffffff";
    g.lineWidth = 4;
    g.strokeRect(6, y + 6, 500, 102); // a 4 px border, inset 4 px
    g.fillStyle = "#ffffff";
    g.textAlign = "center";
    g.textBaseline = "middle";
    let px = 72;
    g.font = font(px);
    while (px > 18 && g.measureText(text).width > 470) g.font = font((px -= 2));
    g.fillText(text, 256, y + 60);
  };
  band(0, names.street);
  band(128, names.avenue);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Quads from (centre, right, up, half sizes, v range). Counter-clockwise seen from the side right × up points at. */
function quads(list: { c: Vector3; right: Vector3; up: Vector3; hw: number; hh: number; v0: number; v1: number; u0?: number; u1?: number }[]) {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const p = new Vector3();
  list.forEach((q, i) => {
    const corners: [number, number, number, number][] = [
      [-1, -1, q.u0 ?? 0, q.v0],
      [1, -1, q.u1 ?? 1, q.v0],
      [1, 1, q.u1 ?? 1, q.v1],
      [-1, 1, q.u0 ?? 0, q.v1],
    ];
    for (const [a, b, u, v] of corners) {
      p.copy(q.c).addScaledVector(q.right, a * q.hw).addScaledVector(q.up, b * q.hh);
      pos.push(p.x, p.y, p.z);
      uv.push(u, v);
    }
    const o = i * 4;
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  });
  const geo = new BufferGeometry();
  geo.setAttribute("position", new Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

const X = new Vector3(1, 0, 0);
const NX = new Vector3(-1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);
const NZ = new Vector3(0, 0, -1);
// Blade faces stand 0.045 m out from the pole's centre, just outside the 0.08 m extension, so its middle isn't
// buried in the pole. The two blades are at different heights (3.52–3.72, 3.76–3.96), so they never cross.
const BLADE = 0.045;
// With flipY (the default), canvas row y is v = 1 − y/256.
const STREET_V: [number, number] = [1 - 114 / 256, 1];
const AVENUE_V: [number, number] = [1 - 242 / 256, 1 - 128 / 256];
function bladeGeometry() {
  const s = { hw: 0.45, hh: 0.1, v0: STREET_V[0], v1: STREET_V[1] };
  const a = { hw: 0.45, hh: 0.1, v0: AVENUE_V[0], v1: AVENUE_V[1] };
  return quads([
    { ...s, c: new Vector3(0, 3.62, BLADE), right: X, up: Y }, // faces +z, read from the avenue side's walkers
    { ...s, c: new Vector3(0, 3.62, -BLADE), right: NX, up: Y }, // faces −z
    { ...a, c: new Vector3(BLADE, 3.86, 0), right: NZ, up: Y }, // faces +x
    { ...a, c: new Vector3(-BLADE, 3.86, 0), right: Z, up: Y }, // faces −x
  ]);
}

export default function StreetFurniture({ layout, phase, name }: { layout: OfficeLayout; phase: Phase; name: string }) {
  const { slots } = useMemo(() => frontageSlots(layout), [layout]);
  const lenses = useRef<InstancedMesh>(null);
  const lamps = useMemo(() => slots.filter((s) => s.kind === "lamp"), [slots]);
  const signal = useMemo(() => slots.find((s) => s.kind === "signal"), [slots]);
  const citySeed = useStore((s) => s.citySeed);
  const names = useMemo(() => streetNames(citySeedFor(name, citySeed)), [name, citySeed]);
  const plates = useMemo(() => plateTexture(names), [names]);
  useEffect(() => () => plates.dispose(), [plates]);
  const blades = useMemo(bladeGeometry, []);
  useEffect(() => () => blades.dispose(), [blades]);

  // One instanced mesh per kind of model, plus the lamps' lenses and the contact shadows.
  const uniforms = useMemo(() => propUniforms(), []);
  const mat = useMemo(() => propMaterial(uniforms), [uniforms]);
  useEffect(() => () => mat.dispose(), [mat]);
  useEffect(() => {
    uniforms.uGlow.value = PROP_GLOW[phase];
    mat.color.setScalar(phase === "night" ? 0.62 : phase === "evening" ? 0.84 : 1); // as City's
  }, [uniforms, mat, phase]);
  const meshes = useMemo(() => {
    const m = new Matrix4();
    const up = new Vector3(0, 1, 0);
    const scale = new Vector3();
    const out: InstancedMesh[] = [];
    for (const kind of ["lamp", "signal", "hydrant", "bin"] as const) {
      const list = slots.filter((s) => s.kind === kind);
      if (!list.length) continue;
      const mesh = new InstancedMesh(propGeometry(kind), mat, list.length);
      list.forEach((s, i) => {
        mesh.setMatrixAt(i, m.makeRotationAxis(up, s.rotY).setPosition(s.x, 0.012, s.z));
        mesh.setColorAt(i, new Color("#ffffff"));
      });
      out.push(mesh);
    }
    const shadows = new InstancedMesh(propGeometry("shadow"), surfaceMaterial("contact"), Math.max(1, slots.length));
    shadows.count = slots.length;
    slots.forEach((s, i) => {
      const w = s.kind === "bin" ? 0.85 : 0.6;
      shadows.setMatrixAt(i, m.makeRotationAxis(up, s.rotY).scale(scale.set(w, 1, w)).setPosition(s.x, 0.02, s.z));
    });
    out.push(shadows);
    out.forEach((o) => o.computeBoundingSphere());
    return out;
  }, [slots, mat]);
  useEffect(() => () => meshes.forEach((m) => m.dispose()), [meshes]); // shared geometries and materials stay
  const heads = useMemo(() => {
    const local = new Vector3();
    return lamps.map((s) => {
      local.set(...HEAD_AT).applyAxisAngle(new Vector3(0, 1, 0), s.rotY);
      return [s.x + local.x, local.y, s.z + local.z] as const;
    });
  }, [lamps]);
  const headTint = useMemo(() => headColor(new Color(), phase), [phase]);

  // The lenses: 12 domed lamps on the housing's four faces. Colours for the current light right away, then
  // rewritten only when the light changes (6 times per 90 s, never per frame).
  const lastKey = useRef("");
  const paintLenses = (m: InstancedMesh) => {
    const now = signalAt(Date.now());
    const color = new Color();
    let i = 0;
    for (const f of FACES) for (const l of LAMPS) m.setColorAt(i++, lensColor(color, l.lamp, now[f.road]));
    m.instanceColor!.needsUpdate = true;
    lastKey.current = now.avenue + now.street;
  };
  useLayoutEffect(() => {
    const m = lenses.current;
    if (!m || !signal) return;
    const fresh = !m.instanceColor;
    const dummy = new Object3D();
    const local = new Vector3();
    let i = 0;
    for (const f of FACES)
      for (const l of LAMPS) {
        local.set(f.n[0] * 0.16, l.y, f.n[1] * 0.16).applyAxisAngle(dummy.up, signal.rotY); // housing half-width 0.15
        dummy.position.set(signal.x + local.x, local.y, signal.z + local.z);
        dummy.rotation.set(0, signal.rotY + Math.atan2(f.n[0], f.n[1]), 0); // the thin side faces out
        dummy.scale.set(0.17, 0.17, 0.04);
        dummy.updateMatrix();
        m.setMatrixAt(i++, dummy.matrix);
      }
    m.instanceMatrix.needsUpdate = true;
    paintLenses(m);
    if (fresh) (m.material as { needsUpdate: boolean }).needsUpdate = true;
    m.computeBoundingSphere();
  }, [signal]);
  // Runs while the group is hidden too: cheap, and the light is right the moment the boss zooms out.
  useFrame(() => {
    const m = lenses.current;
    if (!m || !m.instanceColor) return;
    const s = signalAt(Date.now());
    if (s.avenue + s.street === lastKey.current) return;
    paintLenses(m);
  });

  if (!slots.length) return null;
  const night = phase === "evening" || phase === "night";
  return (
    <group>
      {meshes.map((m) => (
        <primitive key={m.uuid} object={m} />
      ))}
      {heads.map((at, i) => (
        // Unlit: the colour is what the boss sees.
        <mesh key={i} position={at} scale={[0.42, 0.05, 0.42]}>
          <sphereGeometry args={[0.5, 14, 8]} />
          <meshBasicMaterial color={headTint} />
        </mesh>
      ))}
      {signal && (
        <>
          {/* calls: +1 (outside/walk only). White base: the instance colours carry the light. */}
          <instancedMesh key="l12" ref={lenses} args={[undefined, undefined, LENS_COUNT]} castShadow={false} receiveShadow={false}>
            <sphereGeometry args={[0.5, 12, 8]} />
            <meshBasicMaterial />
          </instancedMesh>
          {/* calls: +1 (outside/walk only). The name blades, white on green (MUTCD). No collider: they start at 3.52 m. */}
          <mesh geometry={blades} position={[signal.x, 0, signal.z]} rotation-y={signal.rotY} castShadow={false} receiveShadow={false}>
            <meshStandardMaterial map={plates} color={PLATE_TINT[phase]} roughness={0.35} metalness={0.2} emissive="#ffffff" emissiveMap={plates} emissiveIntensity={0.25} />
          </mesh>
        </>
      )}
      {night && lamps.length > 0 && <LightPools lamps={lamps} phase={phase} />}
    </group>
  );
}

/** A soft white disc with alpha falling to 0 at the edge, drawn once (like Exterior's groundFade). */
let poolTexture: CanvasTexture | null = null;
function poolMap(): CanvasTexture {
  if (poolTexture) return poolTexture;
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d")!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(255, 255, 255, 1)");
  grad.addColorStop(1, "rgba(255, 255, 255, 0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  poolTexture = new CanvasTexture(canvas);
  poolTexture.colorSpace = SRGBColorSpace;
  return poolTexture;
}

/** Facing up: right = +x, up (in the plane) = −z. A circle of radius R round the lamp head (local z HEAD_AT[2]). */
const R = 2;
const CURB = 0.6; // the slot sits 0.6 m inside the curb
function poolGeometry() {
  const hz = HEAD_AT[2];
  const vOf = (z: number) => (z - hz + R) / (2 * R);
  const flat = (y: number, z0: number, z1: number) => ({
    c: new Vector3(0, y, (z0 + z1) / 2),
    right: X,
    up: NZ,
    hw: R,
    hh: (z1 - z0) / 2,
    v0: vOf(z1), // the quad's "bottom" edge is its +z side
    v1: vOf(z0),
  });
  return quads([
    flat(0.035, hz - R, CURB), // the sidewalk half: over the joint plane (0.012) and the curb top (0.03)
    flat(STREET_Y + 0.01, CURB, hz + R), // the street half: the curb box covers 0.5–0.7, the right occlusion
  ]);
}

/** Round 13 (3c-i-b): warm pools of light under the lamps, only mounted in the evening and at night (0 calls by
 * day). Normal alpha blending, not additive: the street plane is only fully opaque near the centre, and additive
 * colour over our premultiplied transparent canvas over-brightens. renderOrder 1 draws it after that plane. */
export function LightPools({ lamps, phase }: { lamps: Slot[]; phase: Phase }) {
  const mesh = useRef<InstancedMesh>(null);
  const geo = useMemo(poolGeometry, []);
  useEffect(() => () => geo.dispose(), [geo]);
  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const dummy = new Object3D();
    lamps.forEach((s, i) => {
      dummy.position.set(s.x, 0, s.z);
      dummy.rotation.set(0, s.rotY, 0);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
    m.computeBoundingSphere();
  }, [lamps]);
  return (
    // calls: +1 (evening/night, outside/walk only)
    <instancedMesh key={`p${lamps.length}`} ref={mesh} args={[geo, undefined, lamps.length]} renderOrder={1} castShadow={false} receiveShadow={false}>
      {/* City round: a polygon offset beyond the city asphalt's (−1), so the street half stays on top of it. */}
      <meshBasicMaterial map={poolMap()} color="#ffd9a0" transparent opacity={phase === "night" ? 0.55 : 0.35} depthWrite={false} polygonOffset polygonOffsetFactor={-6} polygonOffsetUnits={-6} />
    </instancedMesh>
  );
}
