import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Color, CustomBlending, FrontSide, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, type Mesh } from "three";
import { WALL_H, type OfficeLayout } from "../layout";
import { pick } from "../look";
import { motion } from "../motion";
import type { Phase } from "../scene/OfficeScene";

// "Your office is here": a glow round the building and a column of light up into the sky, so the camera is free
// to roam the city. Lives in Exterior's group (outside view and walk mode only). 6 draw calls, no lights, no shadows.

const BEAM_H = 420; // about twice the tallest tower
const CURTAIN_H = 14;
const GLOW_REACH = 26; // how far the ground glow spreads from the walls

// `cover`: how much the light hides what is behind it. By day it has to (added light vanishes on a bright sky);
// after dark it only adds.
type Glow = { color: string; gain: number; strength: number; cover: number };
const AMBER: Record<Phase, Glow> = {
  morning: { color: "#ffb02a", gain: 1.35, strength: 0.6, cover: 0.85 },
  day: { color: "#ffa60f", gain: 1.35, strength: 0.62, cover: 0.9 },
  evening: { color: "#ffbf50", gain: 1.2, strength: 0.55, cover: 0.35 },
  night: { color: "#ffc974", gain: 0.95, strength: 0.55, cover: 0.12 },
};
const TEAL: Record<Phase, Glow> = {
  morning: { color: "#14c8ad", gain: 1.2, strength: 0.6, cover: 0.85 },
  day: { color: "#06bfa2", gain: 1.2, strength: 0.62, cover: 0.9 },
  evening: { color: "#3fe0c6", gain: 1.1, strength: 0.55, cover: 0.35 },
  night: { color: "#5cf0d8", gain: 0.85, strength: 0.55, cover: 0.12 },
};

const VERT = /* glsl */ `
varying vec3 vWorld;
varying vec3 vN;
varying float vUp;
void main() {
  vUp = uv.y;
  vN = normalize(normalMatrix * normal);
  vN = normalize((inverse(viewMatrix) * vec4(vN, 0.0)).xyz);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;
// kind 0: a column, brightest down its middle so its edges melt away. 1: the curtain of light on the walls.
// 2: the glow on the ground, by distance from the building's outline.
const FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uStrength;
uniform float uCover;
uniform float uGain;
uniform float uTime;
uniform int uKind;
uniform vec4 uBox; // centre x, z and half size x, z
varying vec3 vWorld;
varying vec3 vN;
varying float vUp;
void main() {
  float a;
  if (uKind == 0) {
    vec2 toCam = normalize(cameraPosition.xz - vWorld.xz);
    float facing = clamp(dot(normalize(vN.xz), toCam), 0.0, 1.0);
    a = pow(facing, 1.8) * pow(1.0 - vUp, 1.3) * smoothstep(0.0, 0.035, vUp) * (1.0 + 0.1 * sin(vUp * 70.0 - uTime * 1.6));
  } else if (uKind == 1) {
    a = pow(1.0 - vUp, 2.2) * 0.75 * step(abs(vN.y), 0.5);
  } else {
    vec2 q = abs(vWorld.xz - uBox.xy) - uBox.zw;
    float d = length(max(q, 0.0));
    float edge = clamp(1.0 - d / ${GLOW_REACH.toFixed(1)}, 0.0, 1.0);
    a = step(0.001, d) * edge * edge * edge * 0.9;
  }
  a = clamp(a * uStrength * uGain, 0.0, 1.0);
  // Premultiplied: colour adds, and covers by uCover.
  gl_FragColor = vec4(uColor * a, a * uCover);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function light(kind: 0 | 1 | 2, depthTest = true) {
  return new ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: {
      uColor: { value: new Color() },
      uStrength: { value: 0 },
      uCover: { value: 0 },
      uGain: { value: 1 },
      uTime: { value: 0 },
      uKind: { value: kind },
      uBox: { value: [0, 0, 1, 1] },
    },
    transparent: true,
    depthWrite: false,
    depthTest,
    side: FrontSide, // from inside the column or the building, there is nothing to see
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
  });
}

const noRaycast = () => null; // clicks go through the light

// Round 15 (R7): an approval is waiting. Coral for both looks: the Claude look's beam is already amber.
const ASK = { color: "#ff5a48", gain: 1.3, strength: 0.7 };

/** `rise`: how much taller the building is than one storey. `asking`: an approval waits (the beam turns coral and pulses). */
export function Beacon({ layout, phase, rise, asking = false }: { layout: OfficeLayout; phase: Phase; rise: number; asking?: boolean }) {
  const { minX, maxX, minZ, maxZ } = layout.bounds;
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  const halfX = (maxX - minX) / 2 + 0.3;
  const halfZ = (maxZ - minZ) / 2 + 0.3;
  const reach = Math.max(halfX, halfZ);
  // `ghost` is the column again, faint and in front of everything: it shows through the towers that hide it.
  const mats = useMemo(() => ({ beam: light(0), core: light(0), ghost: light(0, false), curtain: light(1), ground: light(2) }), []);
  useEffect(() => () => Object.values(mats).forEach((m) => m.dispose()), [mats]);
  const beam = useRef<Mesh>(null);
  const LOOK = pick(AMBER, TEAL);
  const edge = pick(1, 0.45); // dark walls show the light on them far more than brick does
  const glow: Glow = asking ? { ...ASK, cover: LOOK[phase].cover } : LOOK[phase];

  useEffect(() => {
    const look = glow;
    for (const m of Object.values(mats)) {
      m.uniforms.uColor.value.set(look.color).multiplyScalar(look.gain);
      m.uniforms.uCover.value = look.cover;
      m.uniforms.uBox.value = [cx, cz, halfX, halfZ];
    }
    mats.core.uniforms.uGain.value = 0.7;
    mats.ghost.uniforms.uGain.value = 0.3;
  }, [mats, glow.color, glow.gain, glow.cover, cx, cz, halfX, halfZ]);

  useFrame(({ camera }) => {
    if (!beam.current?.parent?.parent?.visible) return;
    // Soft close by, where the office is in plain sight; full strength from a few blocks away.
    const d = Math.hypot(camera.position.x - cx, camera.position.z - cz);
    const t = Math.min(1, Math.max(0, (d - reach * 1.3) / (reach * 4)));
    const time = motion.reduced ? 0 : performance.now() / 1000;
    // While an approval waits: a slow pulse (about 0.6 Hz). Under reduced motion it stays steady, still coral.
    const pulse = asking && !motion.reduced ? 0.8 + 0.2 * Math.sin(time * 4) : 1;
    const strength = glow.strength * pulse * (0.16 + 0.84 * t * t * (3 - 2 * t));
    for (const m of Object.values(mats)) {
      m.uniforms.uStrength.value = strength;
      m.uniforms.uTime.value = time;
    }
    // The bright core reads as a solid pole up close: it only comes in with distance.
    mats.core.uniforms.uStrength.value = strength * t;
    // The outline of light on the building itself doesn't need the distance.
    mats.curtain.uniforms.uStrength.value = mats.ground.uniforms.uStrength.value = edge * glow.strength * pulse * (camera.userData.walk ? 0.12 : 0.55 + 0.45 * t); // on foot, only a hint of it
  });

  const top = WALL_H + 0.2 + rise;
  const curtain = CURTAIN_H + rise;
  const y = top + BEAM_H / 2;
  return (
    <group>
      <mesh position={[cx, 0.1, cz]} rotation-x={-Math.PI / 2} material={mats.ground} renderOrder={2} raycast={noRaycast}>
        <planeGeometry args={[(halfX + GLOW_REACH) * 2, (halfZ + GLOW_REACH) * 2]} />
      </mesh>
      <mesh position={[cx, curtain / 2, cz]} material={mats.curtain} renderOrder={3} raycast={noRaycast}>
        <boxGeometry args={[(halfX + 0.5) * 2, curtain, (halfZ + 0.5) * 2]} />
      </mesh>
      <mesh ref={beam} position={[cx, y, cz]} scale={[halfX, 1, halfZ]} material={mats.beam} renderOrder={4} raycast={noRaycast}>
        <cylinderGeometry args={[0.7, 1, BEAM_H, 48, 1, true]} />
      </mesh>
      <mesh position={[cx, y, cz]} scale={[halfX * 0.3, 1, halfZ * 0.3]} material={mats.core} renderOrder={5} raycast={noRaycast}>
        <cylinderGeometry args={[0.6, 1, BEAM_H, 32, 1, true]} />
      </mesh>
      <mesh position={[cx, y, cz]} scale={[halfX * 0.5, 1, halfZ * 0.5]} material={mats.ghost} renderOrder={6} raycast={noRaycast}>
        <cylinderGeometry args={[0.7, 1, BEAM_H, 32, 1, true]} />
      </mesh>
    </group>
  );
}
