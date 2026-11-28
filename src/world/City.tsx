import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  BackSide,
  BoxGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Fog,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Group,
  type Material,
  type Object3D,
  type PerspectiveCamera,
} from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { STREET_Y, type OfficeLayout } from "../layout";
import type { Phase } from "../scene/OfficeScene";
import { useStore } from "../store";
import { cityFor, STYLE, type CityGrid, type Cyl, type Glow } from "./cityGrid";
import { citySeedFor } from "./rng";
import { signalAt } from "./signals";
import { HEAD_COLOR, LightPools, LIT, UNLIT } from "./StreetFurniture";
import CityTraffic from "./CityTraffic";
import PlayerCars from "./PlayerCars";

// City round (2026-11-21): the 5 × 5 blocks round the office (3 × 3 walkable), drawn from cityGrid.ts.
// Lazy: Exterior mounts it inside its hidden group the first time the building is seen from outside or walked,
// so office view never loads it, never draws it, and its first load is unchanged.
//
// Draw calls (outside view and walk only), all instanced or single meshes, none casting shadows:
//   solids (buildings, slabs, curbs, furniture, cars: one shader) 1 · cylinders 1 · tank roofs 1 · tree crowns 1
//   · glows (lamp heads, signal lenses, globes, cab lights, beacons) 1 · road markings 1 · asphalt 1 · skyline 1
//   · sky 1 · moving cars 1 (CityTraffic.tsx, round 14) · light pools 1 (evening/night) = 10 by day, 11 after dark.
// Windows are drawn by the shader from the box's own size (no textures), so a 200 m tower costs the same 12
// triangles as a newsstand. In the outside view, buildings between the camera and the office are cut away
// (dithered), so the office is never hidden.

const FAR = 2500; // the camera's far plane while the city shows (office view keeps its own 300)
const SKY: Record<Phase, { top: string; horizon: string; far: string }> = {
  morning: { top: "#9fc0e0", horizon: "#f1dcc4", far: "#a49ea4" },
  day: { top: "#7aa8d6", horizon: "#dde4e8", far: "#9aa6b4" },
  evening: { top: "#4d5d93", horizon: "#eeb084", far: "#6f6178" },
  night: { top: "#070b1a", horizon: "#232842", far: "#15182b" },
};
const LIT_SHARE: Record<Phase, number> = { morning: 0.06, day: 0, evening: 0.3, night: 0.4 };
const DIM: Record<Phase, number> = { morning: 0.95, day: 1, evening: 0.75, night: 0.42 };
const PAVE_TINT: Record<Phase, string> = { morning: "#ffffff", day: "#ffffff", evening: "#d8d4d0", night: "#9a98a6" }; // Exterior's SIDEWALK_TINT
const ASPHALT: Record<Phase, string> = { morning: "#5f5f62", day: "#646467", evening: "#4b4b50", night: "#2c2d34" };
const FOG = { walk: [40, 700], drive: [60, 900], outside: [160, 1200] } as const;

const GLOW_COLOR = (kind: Glow["kind"], phase: Phase): string => {
  const dark = phase === "evening" || phase === "night";
  switch (kind) {
    case "head":
      return HEAD_COLOR[phase];
    case "globe":
      return dark ? "#62e38f" : "#3f8f5a";
    case "cab":
      return dark ? "#fff1b8" : "#e9e1c2";
    case "crown":
      return dark ? "#ffd27a" : "#d9cfbd";
    case "beacon":
      return "#ff3326";
    default:
      return UNLIT;
  }
};

// ---- The shader patch: a MeshStandardMaterial that knows the box it's drawing ----------------------------

const VERT_HEAD = /* glsl */ `
attribute vec4 aCity;
flat varying vec4 vCity;
varying vec3 vCityLocal;
flat varying vec3 vCitySize;
flat varying vec3 vCityN;
varying vec3 vCityWorld;
`;
const VERT_BODY = /* glsl */ `
vCity = aCity;
vec3 cSz = vec3(1.0);
vec4 cW = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  cSz = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  cW = instanceMatrix * cW;
#endif
vCitySize = cSz;
vCityLocal = (position + 0.5) * cSz;
vCityN = normal;
vCityWorld = (modelMatrix * cW).xyz;
`;
const FRAG_HEAD = /* glsl */ `
uniform float uLit;
uniform float uDim;
uniform vec3 uPaveTint;
uniform float uCutOn;
uniform vec3 uCutCam;
uniform vec3 uCutTarget;
uniform float uCutR0;
uniform float uCutR1;
// flat: per-instance values must not be interpolated. Interpolating a "constant" jitters it by an ulp per pixel,
// and the window hash turns that into speckles (seen in this round's first captures).
flat varying vec4 vCity;
varying vec3 vCityLocal;
flat varying vec3 vCitySize;
flat varying vec3 vCityN;
varying vec3 vCityWorld;
float cityHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float cityRect(vec2 f, vec2 halfSize, vec2 aa) {
  vec2 d = abs(f - 0.5) - halfSize;
  vec2 m = 1.0 - smoothstep(-aa, aa, d);
  return m.x * m.y;
}
`;
// Outside view only: a corridor from the office to the camera. Anything above the line of sight inside it is
// dropped with a dithered edge, the way a sim cuts away walls. Behind the office (t < 0) nothing is cut.
const FRAG_CUT = /* glsl */ `
if (uCutOn > 0.5 && vCity.x > 1.5) {
  vec2 cutA = uCutTarget.xz;
  vec2 cutAB = uCutCam.xz - cutA;
  float cutT = dot(vCityWorld.xz - cutA, cutAB) / max(dot(cutAB, cutAB), 1.0);
  if (cutT > 0.0) {
    float cutC = min(cutT, 1.0);
    float cutR = mix(uCutR0, uCutR1, cutC);
    float cutD = length(vCityWorld.xz - (cutA + cutAB * cutC));
    float cutY = mix(uCutTarget.y, uCutCam.y, cutC) - cutR * 0.6;
    float cutSoft = clamp((cutD - cutR) / 3.0, 0.0, 1.0);
    if (vCityWorld.y > cutY && cutSoft < cityHash(floor(gl_FragCoord.xy))) discard;
  }
}
`;
// Windows by style, from the face's own size (whole bays, so no window is cut at a corner), a shopfront band on
// boxes that start at the ground, a parapet, lit windows after dark (whole floors more often than not), and an
// average colour once a window is smaller than a pixel (no moiré far away). Pavement joints on slab tops.
const FRAG_FACADE = /* glsl */ `
{
  float cStyle = vCity.x;
  vec3 cN = vCityN;
  bool cX = abs(cN.x) > 0.5;
  float cU = cX ? vCityLocal.z : vCityLocal.x;
  float cSU = max(cX ? vCitySize.z : vCitySize.x, 0.01);
  float cFloorH = max(vCity.y, 0.5);
  float cBay = max(vCity.z, 0.5);
  float cSeed = floor(vCity.w * 997.0 + 0.5) / 997.0;
  float cNb = max(1.0, floor(cSU / cBay + 0.5));
  vec2 cCell = vec2(cU / cSU * cNb, (vCityWorld.y - 4.2) / cFloorH);
  // Never a zero-width smoothstep (undefined in GLSL: some drivers return NaN, which shows as speckles).
  vec2 cAA = max(fwidth(cCell) * 0.75, vec2(0.002));
  float cNs = max(1.0, floor(cSU / (cBay * 1.7) + 0.5));
  vec2 cShop = vec2(cU / cSU * cNs, (vCityWorld.y - 0.45) / 2.9);
  vec2 cShopAA = max(fwidth(cShop) * 0.75, vec2(0.002));
  vec2 cPave = vCityWorld.xz / 1.5;
  vec2 cPaveAA = max(fwidth(cPave), vec2(0.002));
  if (cStyle > 0.5 && cStyle < 1.5) {
    if (cN.y > 0.5) {
      vec2 cF = abs(fract(cPave) - 0.5);
      vec2 cJ = smoothstep(0.485 - cPaveAA, 0.485 + cPaveAA * 0.5, cF);
      float cJoint = max(cJ.x, cJ.y) * (1.0 - clamp(max(cPaveAA.x, cPaveAA.y) * 4.0 - 1.0, 0.0, 1.0));
      diffuseColor.rgb *= 1.0 - 0.3 * cJoint;
    }
    diffuseColor.rgb *= uPaveTint;
  } else if (cStyle > 1.5 && cStyle < 6.5) {
    vec3 cWall = diffuseColor.rgb;
    if (cN.y > 0.5) {
      diffuseColor.rgb = cWall * 0.5 * uDim;
    } else if (cN.y > -0.5) {
      vec2 cHalf = cStyle < 2.5 ? vec2(0.22, 0.27) : cStyle < 3.5 ? vec2(0.25, 0.3) : cStyle < 4.5 ? vec2(0.46, 0.42) : cStyle < 5.5 ? vec2(0.5, 0.24) : vec2(0.19, 0.36);
      float cTop = step(vCityLocal.y, vCitySize.y - 0.9);
      float cBottom = vCityWorld.y - vCityLocal.y;
      float cFar = clamp(max(cAA.x, cAA.y) * 3.0 - 0.6, 0.0, 1.0);
      float cMask;
      float cLit;
      vec2 cId;
      if (vCityWorld.y < 4.2 && cBottom < 0.5) {
        cId = vec2(floor(cShop.x), -7.0);
        float cBand = step(0.0, cShop.y) * step(cShop.y, 1.0);
        cMask = cityRect(vec2(fract(cShop.x), clamp(cShop.y, 0.0, 1.0)), vec2(0.44, 0.5), cShopAA) * cBand;
        cLit = step(cityHash(cId + cSeed * 17.0 + (cX ? 3.1 : 7.7)), 0.8) * step(0.01, uLit);
      } else {
        cId = floor(cCell);
        cMask = cityRect(fract(cCell), cHalf, cAA) * cTop * step(0.0, cCell.y);
        cMask = mix(cMask, 4.0 * cHalf.x * cHalf.y * cTop, cFar);
        float cFloorOn = cityHash(vec2(cId.y + 0.5, cSeed * 31.0 + 1.7));
        float cH = cityHash(cId + vec2(cSeed * 13.0, cX ? 5.0 : 11.0));
        cLit = step(cH, uLit * (0.4 + 1.2 * cFloorOn));
        cLit = mix(cLit, uLit, cFar);
      }
      bool cGlassy = cStyle > 3.5 && cStyle < 4.5;
      vec3 cPane = cGlassy ? mix(cWall * 0.55, cWall * 1.3 + 0.04, clamp(vCityLocal.y / vCitySize.y, 0.0, 1.0)) : vec3(0.1, 0.12, 0.15);
      vec3 cSpandrel = cGlassy ? cWall * 0.7 : cWall;
      vec3 cWarm = mix(vec3(1.0, 0.6, 0.26), vec3(0.62, 0.72, 0.9), step(0.72, cityHash(cId + cSeed)));
      // Panes keep the wall's rough finish: a glossy pane gave a noisy sun glint (round's first capture).
      diffuseColor.rgb = mix(cSpandrel, cPane, cMask) * uDim;
      totalEmissiveRadiance += cWarm * cLit * cMask * 0.7;
    }
  } else {
    diffuseColor.rgb *= uDim;
  }
}
`;

type Uniforms = ReturnType<typeof makeUniforms>;
function makeUniforms() {
  return {
    uLit: { value: 0 },
    uDim: { value: 1 },
    uPaveTint: { value: new Color("#ffffff") },
    uCutOn: { value: 0 },
    uCutCam: { value: new Vector3() },
    uCutTarget: { value: new Vector3() },
    uCutR0: { value: 18 },
    uCutR1: { value: 9 },
  };
}

function cityMaterial(U: Uniforms): MeshStandardMaterial {
  const m = new MeshStandardMaterial({ color: "#ffffff", roughness: 0.85, metalness: 0 });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${VERT_HEAD}`)
      .replace("#include <project_vertex>", `#include <project_vertex>\n${VERT_BODY}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${FRAG_HEAD}`)
      .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>\n${FRAG_CUT}`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n${FRAG_FACADE}`);
  };
  m.customProgramCacheKey = () => "siverse-city-1";
  return m;
}

// ---- Building the meshes, once per grid ---------------------------------------------------------------------

const m4 = new Matrix4();
const col = new Color();

function finish(mesh: InstancedMesh, receive = true): InstancedMesh {
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingSphere();
  mesh.castShadow = false;
  mesh.receiveShadow = receive;
  return mesh;
}

function instanced(geo: BufferGeometry, mat: Material, count: number, fill: (i: number) => { m: Matrix4; color: string; city?: number[] }) {
  const mesh = new InstancedMesh(geo, mat, Math.max(1, count));
  const city = new Float32Array(Math.max(1, count) * 4);
  for (let i = 0; i < count; i++) {
    const f = fill(i);
    mesh.setMatrixAt(i, f.m);
    mesh.setColorAt(i, col.set(f.color)); // before the first render, so the shader has instance colours
    if (f.city) city.set(f.city, i * 4);
  }
  mesh.count = count;
  geo.setAttribute("aCity", new InstancedBufferAttribute(city, 4));
  return mesh;
}

// ---- GTA round (roadmap 4a): tiles, streaming and level of detail -------------------------------------------
// The grid grew ten times, so one city-wide InstancedMesh (which frustum-culls as one object) would always draw
// every box. The city is cut into tiles of 2 block columns × 3 rows (≈ 420 × 264 m). Each tile has up to six
// instanced meshes, built lazily (at most TILES_PER_FRAME a frame, nearest first) when the camera comes within
// STREAM_IN, and disposed past STREAM_OUT. Each mesh has its own bounding sphere, so three.js culls it against
// the view, and three distance levels hide what you can't see anyway:
//   big (buildings, slabs, curbs, park lawns): to LOD_BIG · mid (tanks, trunks, crowns): to LOD_MID ·
//   small (lamps, signals, bins, parked cars, glows): to LOD_SMALL.
// Fog (walk 40–700 m, driving 60–900, outside 160–1,200) hides the cut-offs.
const TILE_COLS = 2;
const TILE_ROWS = 3;
const STREAM_IN = 1500;
const STREAM_OUT = 2100;
const TILES_PER_FRAME = 2;
const LOD_BIG = 1400;
const LOD_MID = 480;
const LOD_SMALL = 320;
const WATER: Record<Phase, string> = { morning: "#4f6f84", day: "#4d7591", evening: "#3d4a66", night: "#111827" };

interface TileData {
  key: string;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  big: number[];
  small: number[];
  cyls: number[];
  cones: number[];
  crowns: number[];
  glows: number[];
}
interface TileBuilt {
  data: TileData;
  big?: InstancedMesh;
  small?: InstancedMesh;
  cyls?: InstancedMesh;
  cones?: InstancedMesh;
  crowns?: InstancedMesh;
  glows?: InstancedMesh;
  glowIndex: number[]; // grid.glows index per instance of `glows`
}

const isSmall = (s: { h: number; w: number; d: number }) => s.h < 5 && Math.max(s.w, s.d) < 12;

/** Which tile each thing is in, once per grid. Global glows (beacons, crowns) stay out: they're seen from far. */
function partition(grid: CityGrid, pitch: [number, number]): TileData[] {
  const tw = pitch[0] * TILE_COLS;
  const td = pitch[1] * TILE_ROWS;
  const ox = grid.extent.x0;
  const oz = grid.extent.z0;
  const tiles = new Map<string, TileData>();
  const at = (x: number, z: number) => {
    const ix = Math.floor((x - ox) / tw);
    const iz = Math.floor((z - oz) / td);
    const key = `${ix}|${iz}`;
    let t = tiles.get(key);
    if (!t) {
      t = { key, x0: ox + ix * tw, x1: ox + (ix + 1) * tw, z0: oz + iz * td, z1: oz + (iz + 1) * td, big: [], small: [], cyls: [], cones: [], crowns: [], glows: [] };
      tiles.set(key, t);
    }
    return t;
  };
  grid.solids.forEach((s, i) => (isSmall(s) ? at(s.x, s.z).small : at(s.x, s.z).big).push(i));
  grid.cyls.forEach((c, i) => at(c.x, c.z).cyls.push(i));
  grid.cones.forEach((c, i) => at(c.x, c.z).cones.push(i));
  grid.crowns.forEach((c, i) => at(c.x, c.z).crowns.push(i));
  grid.glows.forEach((g, i) => {
    if (g.kind !== "beacon" && g.kind !== "crown") at(g.x, g.z).glows.push(i);
  });
  // A big box can poke out of its tile (a long curb, a slab): grow the tile's box to what it holds.
  for (const t of tiles.values())
    for (const i of t.big) {
      const s = grid.solids[i];
      t.x0 = Math.min(t.x0, s.x - s.w / 2);
      t.x1 = Math.max(t.x1, s.x + s.w / 2);
      t.z0 = Math.min(t.z0, s.z - s.d / 2);
      t.z1 = Math.max(t.z1, s.z + s.d / 2);
    }
  return [...tiles.values()];
}

/** Distance on the ground from (x, z) to a tile's rectangle (0 inside). */
const tileDist = (t: TileData, x: number, z: number) => Math.hypot(Math.max(t.x0 - x, 0, x - t.x1), Math.max(t.z0 - z, 0, z - t.z1));

interface Shared {
  mat: MeshStandardMaterial;
  box: BoxGeometry;
  cyl: CylinderGeometry;
  cone: ConeGeometry;
  ico: IcosahedronGeometry;
  crownMat: MeshStandardMaterial;
  glowMat: MeshBasicMaterial;
}

/** One instanced mesh over a subset (indices) of a list. The geometry is shared, so aCity is per mesh: a clone. */
function subset<T>(geo: BufferGeometry, mat: Material, idx: number[], list: T[], fill: (t: T) => { m: Matrix4; color: string; city?: number[] }) {
  if (!idx.length) return undefined;
  return finish(
    instanced(geo.clone(), mat, idx.length, (k) => fill(list[idx[k]])),
    false,
  );
}

function buildTile(grid: CityGrid, S: Shared, t: TileData, phase: Phase): TileBuilt {
  const solid = (s: CityGrid["solids"][number]) => ({ m: m4.makeScale(s.w, s.h, s.d).setPosition(s.x, s.y + s.h / 2, s.z), color: s.color, city: [STYLE[s.style], s.floorH ?? 3.5, s.bay ?? 2, s.seed ?? 0] });
  const cyl = (c: Cyl) => ({ m: m4.makeScale(c.r, c.h, c.r).setPosition(c.x, c.y + c.h / 2, c.z), color: c.color, city: [c.cut ? STYLE.roof : STYLE.plain, 0, 0, 0] });
  const out: TileBuilt = { data: t, glowIndex: t.glows };
  out.big = subset(S.box, S.mat, t.big, grid.solids, solid);
  out.small = subset(S.box, S.mat, t.small, grid.solids, solid);
  out.cyls = subset(S.cyl, S.mat, t.cyls, grid.cyls, cyl);
  out.cones = subset(S.cone, S.mat, t.cones, grid.cones, cyl);
  out.crowns = subset(S.ico, S.crownMat, t.crowns, grid.crowns, (c) => ({ m: m4.makeScale(c.r, c.r * 0.85, c.r).setPosition(c.x, c.y, c.z), color: c.color }));
  out.glows = subset(S.box, S.glowMat, t.glows, grid.glows, (g) => ({ m: m4.makeScale(g.w, g.h, g.d).setPosition(g.x, g.y, g.z), color: GLOW_COLOR(g.kind, phase) }));
  return out;
}

const tileMeshes = (t: TileBuilt) => [t.big, t.small, t.cyls, t.cones, t.crowns, t.glows].filter((m): m is InstancedMesh => !!m);

function disposeTile(t: TileBuilt) {
  for (const m of tileMeshes(t)) {
    m.removeFromParent();
    m.geometry.dispose(); // the clone (shared materials stay)
    m.dispose();
  }
}

interface Built {
  list: Object3D[];
  mat: MeshStandardMaterial; // the patched city material (Traffic draws its cars in it)
  shared: Shared;
  bigGlows: InstancedMesh; // beacons and crowns: seen from anywhere
  bigGlowIndex: number[];
  marks: InstancedMesh;
  far: InstancedMesh;
  asphalt: Mesh;
  water: Mesh;
  sky: Mesh;
  skyMat: ShaderMaterial;
  dispose: () => void;
}

function build(grid: CityGrid, U: Uniforms): Built {
  const mat = cityMaterial(U);
  const geos: BufferGeometry[] = [];
  const mats: Material[] = [mat];
  const keep = <T extends BufferGeometry>(g: T) => (geos.push(g), g);
  const keepM = <T extends Material>(m: T) => (mats.push(m), m);

  // The tiles' shared geometries and materials (each tile mesh clones the geometry for its own aCity).
  const shared: Shared = {
    mat,
    box: keep(new BoxGeometry(1, 1, 1)),
    cyl: keep(new CylinderGeometry(1, 1, 1, 10)),
    cone: keep(new ConeGeometry(1, 1, 10)),
    ico: keep(new IcosahedronGeometry(1, 0)),
    crownMat: keepM(new MeshStandardMaterial({ color: "#ffffff", roughness: 0.9, flatShading: true })),
    glowMat: keepM(new MeshBasicMaterial({ toneMapped: false })),
  };
  // calls: +1. Beacons and crown bands, global (they top the towers, seen from across the city).
  const bigGlowIndex = grid.glows.flatMap((g, i) => (g.kind === "beacon" || g.kind === "crown" ? [i] : []));
  const bigGlows = finish(
    instanced(keep(new BoxGeometry(1, 1, 1)), shared.glowMat, bigGlowIndex.length, (k) => {
      const g = grid.glows[bigGlowIndex[k]];
      return { m: m4.makeScale(g.w, g.h, g.d).setPosition(g.x, g.y, g.z), color: GLOW_COLOR(g.kind, "day") };
    }),
    false,
  );

  // calls: +1. Lane lines, bus lanes, crosswalks and stop bars: flat quads just over the asphalt, with a
  // polygon offset so they never flicker against it far away.
  const plane = keep(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
  const marks = finish(
    instanced(
      plane,
      keepM(new MeshStandardMaterial({ color: "#ffffff", roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })),
      grid.marks.length,
      (i) => {
        const k = grid.marks[i];
        return { m: m4.makeScale(k.w, 1, k.d).setPosition(k.x, STREET_Y + 0.006, k.z), color: k.color };
      },
    ),
  );

  // calls: +1. The asphalt under the whole city and out to the haze. Over Exterior's fading street plane.
  const asphaltMat = keepM(new MeshStandardMaterial({ color: ASPHALT.day, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
  const asphalt = new Mesh(keep(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2)), asphaltMat);
  // GTA round: from the seawall east (the river is west of it).
  asphalt.position.set(grid.water.x + 2000, STREET_Y + 0.003, grid.centre[1]);
  asphalt.scale.set(4000, 1, 4000);
  asphalt.receiveShadow = true;
  // calls: +1. GTA round: the river, west of the seawall, 0.9 m under the street.
  const water = new Mesh(
    keep(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
    keepM(new MeshStandardMaterial({ color: WATER.day, roughness: 0.25, metalness: 0.15 })),
  );
  water.position.set(grid.water.x - 2000, -0.9, grid.centre[1]);
  water.scale.set(4000, 1, 4000);

  // calls: +1. The skyline: plain boxes, no fog (they are the haze), coloured per phase.
  const far = finish(
    instanced(keep(new BoxGeometry(1, 1, 1)), keepM(new MeshBasicMaterial({ fog: false, toneMapped: false })), grid.far.length, (i) => {
      const f = grid.far[i];
      return { m: m4.makeScale(f.w, f.h, f.d).setPosition(f.x, STREET_Y + f.h / 2, f.z), color: "#9aa6b4" };
    }),
    false,
  );

  // calls: +1. The sky: a small sphere that follows the camera, drawn at the far plane, behind everything.
  const skyMat = keepM(
    new ShaderMaterial({
      uniforms: { uTop: { value: new Color() }, uHorizon: { value: new Color() } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = vec4(p.xy, p.w * 0.99999, p.w);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTop;
        uniform vec3 uHorizon;
        varying vec3 vDir;
        void main() {
          float h = normalize(vDir).y;
          gl_FragColor = vec4(mix(uHorizon, uTop, smoothstep(0.0, 0.5, h)), 1.0);
          #include <colorspace_fragment>
        }`,
      side: BackSide,
      depthWrite: false,
      fog: false,
    }),
  );
  const sky = new Mesh(keep(new SphereGeometry(50, 24, 12)), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;

  return {
    list: [sky, asphalt, water, bigGlows, marks, far],
    mat,
    shared,
    bigGlows,
    bigGlowIndex,
    marks,
    far,
    asphalt,
    water,
    sky,
    skyMat,
    dispose: () => {
      for (const m of [bigGlows, marks, far]) m.dispose();
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
    },
  };
}

export default function City({ layout, phase, name }: { layout: OfficeLayout; phase: Phase; name: string }) {
  const citySeed = useStore((s) => s.citySeed);
  const grid = useMemo(() => cityFor(layout, citySeedFor(name, citySeed)), [layout, name, citySeed]);
  const U = useMemo(makeUniforms, []);
  const built = useMemo(() => build(grid, U), [grid, U]);
  useEffect(() => () => built.dispose(), [built]);
  const root = useRef<Group>(null);
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null;
  const scene = useThree((s) => s.scene);
  const fog = useMemo(() => new Fog("#dde4e8", FOG.outside[0], FOG.outside[1]), []);

  // The office's size sets the cutaway near it: half its longer side, plus a margin.
  useEffect(() => {
    const b = layout.bounds;
    U.uCutR0.value = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) / 2 + 3;
  }, [layout, U]);

  // Phase: uniforms and the per-phase colours (a few hundred writes, only when the phase changes).
  useEffect(() => {
    U.uLit.value = LIT_SHARE[phase];
    U.uDim.value = DIM[phase];
    U.uPaveTint.value.set(PAVE_TINT[phase]);
    const sky = SKY[phase];
    built.skyMat.uniforms.uTop.value.set(sky.top);
    built.skyMat.uniforms.uHorizon.value.set(sky.horizon);
    fog.color.set(sky.horizon);
    (built.asphalt.material as MeshStandardMaterial).color.set(ASPHALT[phase]);
    const dim = DIM[phase];
    (built.marks.material as MeshStandardMaterial).color.setScalar(dim);
    built.shared.crownMat.color.setScalar(dim);
    const horizon = new Color(sky.horizon);
    const tone = new Color(sky.far);
    grid.far.forEach((f, i) => built.far.setColorAt(i, col.copy(tone).lerp(horizon, 0.15 + 0.6 * f.t)));
    built.far.instanceColor!.needsUpdate = true;
    (built.water.material as MeshStandardMaterial).color.set(WATER[phase]);
    built.bigGlowIndex.forEach((g, k) => built.bigGlows.setColorAt(k, col.set(GLOW_COLOR(grid.glows[g].kind, phase))));
    built.bigGlows.instanceColor!.needsUpdate = true;
    phaseRef.current = phase;
    for (const t of tiles.current.values()) paintTileGlows(t, phase);
  }, [phase, built, grid, U, fog]);

  // ---- GTA round: the tiles (streamed in and out, three LOD levels) ------------------------------------
  const phaseRef = useRef(phase);
  const tileData = useMemo(() => {
    const r = grid.roads;
    const pitch: [number, number] = [r.avenues[1].x0 - r.avenues[0].x0, r.streets[1].z0 - r.streets[0].z0];
    return partition(grid, pitch);
  }, [grid]);
  const tiles = useRef(new Map<string, TileBuilt>());
  const tileGroup = useRef<Group>(null);
  useEffect(() => {
    const map = tiles.current;
    return () => {
      for (const t of map.values()) disposeTile(t);
      map.clear();
    };
  }, [tileData, built]);
  /** Lamp heads, globes and cab lights by phase; lenses by the clock. */
  const paintTileGlows = (t: TileBuilt, ph: Phase) => {
    if (!t.glows) return;
    const now = Date.now();
    t.glowIndex.forEach((gi, k) => {
      const g = grid.glows[gi];
      if (g.lens) {
        const s = signalAt(now - grid.intersections[g.lens.at].offset);
        t.glows!.setColorAt(k, col.set(s[g.lens.road] === g.lens.lamp ? LIT[g.lens.lamp] : UNLIT));
      } else t.glows!.setColorAt(k, col.set(GLOW_COLOR(g.kind, ph)));
    });
    t.glows.instanceColor!.needsUpdate = true;
  };

  // Lenses: each intersection's light on its own offset of the 90 s clock (a green wave up the avenues).
  // Colours are rewritten only for a crossing whose light changed, and only in tiles that are loaded.
  const lensKeys = useRef<string[]>([]);
  const changedAt = useRef<boolean[]>([]);
  const paintLenses = (now: number) => {
    let changed = false;
    const ch = changedAt.current;
    grid.intersections.forEach((x, at) => {
      const s = signalAt(now - x.offset);
      const key = s.avenue + s.street;
      ch[at] = lensKeys.current[at] !== key;
      if (!ch[at]) return;
      lensKeys.current[at] = key;
      changed = true;
    });
    if (!changed) return;
    for (const t of tiles.current.values()) {
      if (!t.glows) continue;
      let any = false;
      t.glowIndex.forEach((gi, k) => {
        const l = grid.glows[gi].lens;
        if (!l || !ch[l.at]) return;
        const s = signalAt(now - grid.intersections[l.at].offset);
        t.glows!.setColorAt(k, col.set(s[l.road] === l.lamp ? LIT[l.lamp] : UNLIT));
        any = true;
      });
      if (any) t.glows.instanceColor!.needsUpdate = true;
    }
  };
  useEffect(() => {
    lensKeys.current = [];
  }, [built]);

  /** Stream tiles in (nearest first, a few a frame) and out, and set each mesh's LOD visibility. */
  const streamTiles = (x: number, z: number) => {
    const map = tiles.current;
    const parent = tileGroup.current;
    if (!parent) return;
    let budget = TILES_PER_FRAME;
    const want = tileData
      .map((t) => ({ t, d: tileDist(t, x, z) }))
      .filter((w) => w.d < STREAM_IN && !map.has(w.t.key))
      .sort((p, q) => p.d - q.d);
    for (const { t } of want) {
      if (budget-- <= 0) break;
      const b = buildTile(grid, built.shared, t, phaseRef.current);
      for (const m of tileMeshes(b)) parent.add(m);
      map.set(t.key, b);
    }
    for (const [key, t] of map) {
      const d = tileDist(t.data, x, z);
      if (d > STREAM_OUT) {
        disposeTile(t);
        map.delete(key);
        continue;
      }
      if (t.big) t.big.visible = d < LOD_BIG;
      for (const m of [t.cyls, t.cones, t.crowns]) if (m) m.visible = d < LOD_MID;
      for (const m of [t.small, t.glows]) if (m) m.visible = d < LOD_SMALL;
    }
  };

  // Fog, the far plane and the sky follow the outside view / walk mode (Exterior's group `visible`); office view
  // gets its own camera far plane and no fog back, so it renders exactly as before.
  const shown = useRef(false);
  const stretched = useRef<{ cam: PerspectiveCamera; far: number } | null>(null);
  const prevFog = useRef(scene.fog);
  useEffect(
    () => () => {
      scene.fog = prevFog.current;
      const s = stretched.current;
      if (s) {
        s.cam.far = s.far;
        s.cam.updateProjectionMatrix();
      }
      stretched.current = null;
    },
    [scene],
  );
  useFrame(({ camera }) => {
    const vis = !!root.current?.parent?.visible;
    const cam = camera as PerspectiveCamera;
    const walk = !!cam.userData.walk;
    if (vis !== shown.current) {
      shown.current = vis;
      scene.fog = vis ? fog : prevFog.current;
    }
    if (vis && !walk && cam.far < FAR && !stretched.current) {
      stretched.current = { cam, far: cam.far };
      cam.far = FAR;
      cam.updateProjectionMatrix();
    } else if (!vis && stretched.current) {
      const s = stretched.current;
      s.cam.far = s.far;
      s.cam.updateProjectionMatrix();
      stretched.current = null;
    }
    if (!vis) return;
    const [near, farD] = cam.userData.driving ? FOG.drive : walk ? FOG.walk : FOG.outside;
    fog.near = near;
    fog.far = farD;
    built.sky.position.copy(cam.position);
    streamTiles(cam.position.x, cam.position.z);
    const target = controls?.target;
    if (!walk && target) {
      U.uCutOn.value = 1;
      U.uCutCam.value.copy(cam.position);
      U.uCutTarget.value.set(target.x, 1.5, target.z);
    } else U.uCutOn.value = 0;
    paintLenses(Date.now());
  });

  const night = phase === "evening" || phase === "night";
  return (
    <group ref={root}>
      {built.list.map((o) => (
        <primitive key={o.uuid} object={o} />
      ))}
      {/* GTA round: the streamed tiles (added and removed imperatively, streamTiles). */}
      <group ref={tileGroup} />
      {/* GTA round: the drivable cars near the office. */}
      <PlayerCars grid={grid} mat={built.mat} />
      {/* calls: +1. Round 14: the moving cars (CityTraffic.tsx). */}
      <CityTraffic grid={grid} mat={built.mat} />
      {/* calls: +1 at evening/night: the same two-level pools as the office's own lamps. */}
      {night && grid.lamps.length > 0 && <LightPools lamps={grid.lamps} phase={phase} />}
    </group>
  );
}
