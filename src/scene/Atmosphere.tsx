import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { PerformanceMonitor } from "@react-three/drei";
import {
  AdditiveBlending,
  BackSide,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  Color,
  Float32BufferAttribute,
  HalfFloatType,
  Mesh,
  MeshBasicMaterial,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Vector2,
  WebGLRenderTarget,
  type SpotLight,
} from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import type { OfficeLayout } from "../layout";
import { air as cool, pick } from "../look";
import { motion } from "../motion";
import { useStore } from "../store";
import type { Phase } from "./OfficeScene";

// Light and air: what glossy things reflect, the lamps' own light, dust in the sun, and the final image passes
// (bloom, tone mapping).

// ---- Reflections and backdrop ---------------------------------------------------------------------------------

interface Air {
  zenith: string;
  horizon: string;
  ground: string;
  panel: string; // big soft windows of light, so metal and glass have something to reflect
  panels: number;
  reflect: number; // how strongly the surroundings light the scene
  backdrop: [string, string, string]; // behind the office view: centre, middle, edge
}
const AIR: Record<Phase, Air> = {
  morning: { zenith: "#a9c6e6", horizon: "#ffe7cb", ground: "#a8937a", panel: "#fff0d8", panels: 5, reflect: 0.42, backdrop: ["#fbf4ea", "#efe5d7", "#e0d2bf"] },
  day: { zenith: "#9cc2ea", horizon: "#eef3f6", ground: "#a5967f", panel: "#ffffff", panels: 6, reflect: 0.42, backdrop: ["#f9f3e9", "#ede3d4", "#dccdb8"] },
  evening: { zenith: "#5f6ba3", horizon: "#ffb987", ground: "#7d6757", panel: "#ffcf9b", panels: 5, reflect: 0.4, backdrop: ["#f8e8d8", "#ecd3bd", "#d8b99e"] },
  night: { zenith: "#1b2445", horizon: "#4a5580", ground: "#3b3440", panel: "#ffdca8", panels: 4, reflect: 0.42, backdrop: ["#ddd5d6", "#c3b8c0", "#a497a8"] },
};

/** A small studio (a sky gradient and a few light panels) baked into a reflection map. */
function bakeEnvironment(gl: import("three").WebGLRenderer, air: Air) {
  const scene = new Scene();
  const sphere = new SphereGeometry(20, 32, 16);
  const colors: number[] = [];
  const c = new Color();
  const [zenith, horizon, ground] = [air.zenith, air.horizon, air.ground].map((x) => new Color(x));
  const at = sphere.attributes.position;
  for (let i = 0; i < at.count; i++) {
    const h = at.getY(i) / 20;
    if (h > 0) c.copy(horizon).lerp(zenith, Math.min(1, h * 1.6));
    else c.copy(horizon).lerp(ground, Math.min(1, -h * 5));
    colors.push(c.r, c.g, c.b);
  }
  sphere.setAttribute("color", new Float32BufferAttribute(colors, 3));
  const sky = new MeshBasicMaterial({ vertexColors: true, side: BackSide });
  scene.add(new Mesh(sphere, sky));
  const box = new BoxGeometry(1, 1, 1);
  const light = new MeshBasicMaterial({ color: new Color(air.panel).multiplyScalar(air.panels) });
  for (const [x, y, z, w, h, d] of [
    [0, 11, 0, 7, 0.2, 4],
    [-9, 6, 5, 0.2, 5, 6],
    [9, 5, -3, 0.2, 4, 5],
    [3, 6, 10, 6, 3, 0.2],
  ]) {
    const m = new Mesh(box, light);
    m.position.set(x, y, z);
    m.scale.set(w, h, d);
    scene.add(m);
  }
  const pmrem = new PMREMGenerator(gl);
  const target = pmrem.fromScene(scene, 0.03);
  pmrem.dispose();
  for (const o of [sphere, sky, box, light]) o.dispose();
  return target;
}

function backdropTexture([inner, middle, outer]: Air["backdrop"]): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 320;
  const g = canvas.getContext("2d")!;
  g.scale(1, 320 / 512);
  const fade = g.createRadialGradient(256, 195, 0, 256, 195, 390);
  fade.addColorStop(0, inner);
  fade.addColorStop(0.55, middle);
  fade.addColorStop(1, outer);
  g.fillStyle = fade;
  g.fillRect(0, 0, 512, 512);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

/** The reflection map and the backdrop for the time of day. */
export function Surroundings({ phase }: { phase: Phase }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    const { backdrop: tones, ...rest } = AIR[phase];
    const look: Air = { ...rest, horizon: cool(rest.horizon), ground: cool(rest.ground), panel: cool(rest.panel), backdrop: [cool(tones[0]), cool(tones[1]), cool(tones[2])] };
    const env = bakeEnvironment(gl, look);
    const backdrop = backdropTexture(look.backdrop);
    scene.environment = env.texture;
    scene.environmentIntensity = look.reflect;
    scene.background = backdrop;
    scene.backgroundIntensity = 1.15; // tone mapping darkens it a little
    return () => {
      scene.environment = null;
      scene.background = null;
      env.dispose();
      backdrop.dispose();
    };
  }, [gl, scene, phase]);
  return null;
}

// ---- Lamps ----------------------------------------------------------------------------------------------------

const LAMP: Record<Phase, number> = { morning: 0.7, day: 0.45, evening: 1.3, night: 1.7 };
const DOOR: Record<Phase, number> = { morning: 0, day: 0, evening: 14, night: 22 };

/** Real light from three lamps you can see: the boss's desk, the coffee corner and the entrance; and a cool rim
 * light from behind. Always the same number of lights: changing it would recompile every material. */
export function AccentLights({ layout, phase }: { layout: OfficeLayout; phase: Phase }) {
  const [bx, bz] = layout.boss?.center ?? [0, 0];
  const k = LAMP[phase];
  const lamp = pick("#ffc98a", "#d5efff");
  const door = useRef<SpotLight>(null);
  const x = layout.door[0];
  const z = layout.bounds.maxZ + 0.75;
  useEffect(() => {
    const light = door.current;
    if (!light) return;
    light.target.position.set(x, 0, z + 0.7);
    light.target.updateMatrixWorld();
  }, [x, z]);
  return (
    <>
      <directionalLight position={[-14, 9, -16]} color="#a9c4ff" intensity={0.35} />
      <pointLight position={[bx - 1.46, 1.0, bz + 0.16]} color={lamp} intensity={layout.boss ? 1.9 * k : 0} distance={5} decay={2} />
      <pointLight position={[(layout.kitchenX ?? 0) + 0.45, 2.15, layout.bounds.minZ + 0.6]} color={lamp} intensity={layout.kitchenX === undefined ? 0 : 2.2 * k} distance={6} decay={2} />
      <spotLight ref={door} position={[x, 2.36, z]} color={pick("#ffd59a", "#c4f3ea")} intensity={DOOR[phase]} distance={9} angle={0.95} penumbra={0.8} decay={2} />
    </>
  );
}

// ---- Dust -----------------------------------------------------------------------------------------------------

const DUST: Record<Phase, [string, number]> = { morning: ["#fff1d2", 0.75], day: ["#fff8e8", 0.55], evening: ["#ffd9a8", 0.7], night: ["#ffe2b4", 0.4] };

/** Motes drifting through the room's light. One draw call, moved on the graphics card. */
export function Dust({ layout, phase }: { layout: OfficeLayout; phase: Phase }) {
  const { minX, maxX, minZ, maxZ } = layout.bounds;
  const dpr = useThree((s) => s.viewport.dpr);
  const geometry = useMemo(() => {
    const n = Math.round(Math.min(420, (maxX - minX) * (maxZ - minZ) * 0.55));
    const position: number[] = [];
    const seed: number[] = [];
    // A tiny hash instead of Math.random(), so the motes sit in the same places in every screenshot.
    const h = (i: number, k: number) => {
      const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
      return s - Math.floor(s);
    };
    for (let i = 0; i < n; i++) {
      position.push(minX + h(i, 0) * (maxX - minX), 0.3 + h(i, 1) * 2.5, minZ + h(i, 2) * (maxZ - minZ));
      seed.push(h(i, 3));
    }
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(position, 3));
    g.setAttribute("aSeed", new Float32BufferAttribute(seed, 1));
    return g;
  }, [minX, maxX, minZ, maxZ]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const material = useMemo(
    () =>
      new ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uColor: { value: new Color() }, uAlpha: { value: 0 }, uPx: { value: 1 } },
        vertexShader: /* glsl */ `
          attribute float aSeed;
          uniform float uTime;
          uniform float uPx;
          varying float vA;
          void main() {
            float t = uTime * (0.05 + 0.05 * aSeed) + aSeed * 40.0;
            vec3 p = position + vec3(sin(t * 1.7) * 0.5, sin(t + aSeed * 9.0) * 0.3, cos(t * 1.3) * 0.5);
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = clamp((0.014 + 0.02 * aSeed) * uPx * 1100.0 / -mv.z, 1.0 * uPx, 7.0 * uPx);
            // Motes catch the light and lose it again; the nearest and farthest fade out.
            vA = (0.35 + 0.65 * pow(0.5 + 0.5 * sin(t * 5.0), 3.0)) * smoothstep(0.4, 1.2, -mv.z) * (1.0 - smoothstep(38.0, 60.0, -mv.z));
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          uniform float uAlpha;
          varying float vA;
          void main() {
            float d = length(gl_PointCoord - 0.5) * 2.0;
            float a = (1.0 - smoothstep(0.2, 1.0, d)) * vA * uAlpha;
            gl_FragColor = vec4(uColor * a, a);
          }`,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
      }),
    [],
  );
  useEffect(() => () => material.dispose(), [material]);
  useFrame((_, delta) => {
    const u = material.uniforms;
    if (!motion.reduced) u.uTime.value += Math.min(delta, 0.05);
    u.uColor.value.set(cool(DUST[phase][0]));
    u.uAlpha.value = DUST[phase][1];
    u.uPx.value = dpr;
  });
  return <points geometry={geometry} material={material} renderOrder={3} raycast={() => null} />;
}

// ---- The final image ------------------------------------------------------------------------------------------

/** Render, bloom (only real light sources pass the threshold), tone map. Takes over R3F's own render call. */
function Composer({ paused }: { paused: boolean }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const size = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);
  const first = useThree((s) => s.camera);
  const chain = useMemo(() => {
    const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 });
    const composer = new EffectComposer(gl, target);
    const render = new RenderPass(scene, first);
    const bloom = new UnrealBloomPass(new Vector2(1, 1), 0.32, 0.55, 1.15);
    const output = new OutputPass();
    for (const pass of [render, bloom, output]) composer.addPass(pass);
    return { composer, render, bloom, output };
    // The camera is set every frame (walk mode has its own).
  }, [gl, scene]);
  useEffect(() => {
    // Several renders make one frame now: count draw calls per frame (FpsDebug), not per render.
    gl.info.autoReset = false;
    return () => {
      gl.info.autoReset = true;
      chain.bloom.dispose();
      chain.output.dispose();
      chain.composer.dispose();
    };
  }, [chain, gl]);
  useEffect(() => {
    chain.composer.setPixelRatio(dpr);
    chain.composer.setSize(size.width, size.height);
  }, [chain, size.width, size.height, dpr]);
  useFrame(({ camera }, delta) => {
    if (paused) return;
    chain.render.camera = camera;
    gl.info.reset();
    chain.composer.render(delta);
  }, 1);
  return null;
}

/** Draws nothing: a frame callback with a priority takes over R3F's own render call. */
function Paused() {
  useFrame(() => {}, 1);
  return null;
}

const CALM_MS = 1000 / 31; // about 30 frames a second
const AWAY_AFTER_MS = 2000;
const STILL_AFTER_MS = 30_000;

/**
 * Half the frames while nobody is steering: you're typing in another window with the office beside it, or just watching.
 * People move slowly enough that it looks the same. The first mouse move over the view, key or click brings the rest back.
 */
function useCalm(): boolean {
  const walking = useStore((s) => s.viewMode === "walk");
  const setFrameloop = useThree((s) => s.setFrameloop);
  const invalidate = useThree((s) => s.invalidate);
  const [calm, setCalm] = useState(false);
  useEffect(() => {
    setCalm(false);
    if (walking) return;
    let last = performance.now();
    let resting = false;
    const awake = () => {
      last = performance.now();
      if (resting) setCalm((resting = false));
    };
    const timer = setInterval(() => {
      const quiet = performance.now() - last;
      if (!resting && quiet > (document.hasFocus() ? STILL_AFTER_MS : AWAY_AFTER_MS)) setCalm((resting = true));
    }, 1000);
    const kinds = ["pointermove", "pointerdown", "wheel", "keydown", "focus"];
    for (const kind of kinds) window.addEventListener(kind, awake, { passive: true, capture: true });
    return () => {
      clearInterval(timer);
      for (const kind of kinds) window.removeEventListener(kind, awake, { capture: true });
    };
  }, [walking]);
  useEffect(() => {
    if (!calm) return;
    setFrameloop("demand");
    let drawn = 0;
    let frame = requestAnimationFrame(function next(now) {
      frame = requestAnimationFrame(next);
      if (now - drawn < CALM_MS - 2) return; // screens don't refresh at exact intervals
      drawn = now;
      invalidate();
    });
    return () => {
      cancelAnimationFrame(frame);
      setFrameloop("always");
    };
  }, [calm, setFrameloop, invalidate]);
  return calm;
}

/** Shadows are drawn again every other frame: they're soft and what throws them moves slowly, but they cost as much as the room. */
function useHalfRateShadows() {
  const gl = useThree((s) => s.gl);
  const odd = useRef(false);
  useEffect(() => {
    gl.shadowMap.autoUpdate = false;
    gl.shadowMap.needsUpdate = true;
    return () => {
      gl.shadowMap.autoUpdate = true;
    };
  }, [gl]);
  useFrame(() => {
    odd.current = !odd.current;
    if (odd.current) gl.shadowMap.needsUpdate = true;
  });
}

// Headless captures render at "0 fps": a decline there would hide bloom from every screenshot.
const HEADLESS = typeof navigator !== "undefined" && (navigator.webdriver || /Headless/i.test(navigator.userAgent));
const MAX_FLIPS = 4; // real level changes before the monitor stops: it can't make up its mind, so stay put

/** What the quality ladder is doing, for `?fps` (FpsDebug reads it; written by Effects). */
export const quality = { level: 0, calm: false, pinned: false };

/** The image passes, with a way down for slow graphics cards (first fewer pixels, then no bloom) and back up. */
export function Effects() {
  const [level, setLevel] = useState(0);
  const [pinned, setPinned] = useState(false);
  const flips = useRef(0);
  const last = useRef(0);
  const covered = useStore((s) => s.mapOpen); // the full map hides the whole view
  const setDpr = useThree((s) => s.setDpr);
  const calm = useCalm();
  useHalfRateShadows();
  useEffect(() => {
    setDpr(level > 0 ? 1 : [1, 2]); // [1, 2] is the Canvas's own range (OfficeScene)
    // Count real changes only: drei's own flipflops also counts inclines at level 0, which change nothing.
    if (level !== last.current && ++flips.current >= MAX_FLIPS) setPinned(true);
    last.current = level;
  }, [level, setDpr]);
  useEffect(() => {
    Object.assign(quality, { level, calm, pinned });
  }, [level, calm, pinned]);
  const step = (by: 1 | -1) => setLevel((l) => Math.max(0, Math.min(2, l + by)));
  return (
    <>
      {!calm && !pinned && !HEADLESS && <PerformanceMonitor bounds={() => [26, 50]} onDecline={() => step(1)} onIncline={() => step(-1)} />}
      {level < 2 ? <Composer paused={covered} /> : covered && <Paused />}
    </>
  );
}
