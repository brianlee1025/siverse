import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  BoxGeometry,
  Color,
  FogExp2,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  Group as ThreeGroup,
  type Material,
  type MeshStandardMaterial,
  type Object3D,
  type PerspectiveCamera,
  type ShaderMaterial,
} from "three";
import { STREET_Y, type OfficeLayout } from "../layout";
import { motion } from "../motion";
import { surfaceMaterial } from "../scene/pbr";
import type { Phase } from "../scene/OfficeScene";
import { useStore } from "../store";
import { cityFor, STYLE, type CityGrid, type Glow } from "./cityGrid";
import { cityMaterial, cityUniforms, paintMaterial, roadMaterial, skyMaterial, waterMaterial, type CityUniforms } from "./cityShader";
import { MIDDLE, PROP_REACH, propGeometry, propMaterial, propUniforms, NEAR, type Prop, type PropKind, type PropUniforms } from "./props";
import { citySeedFor } from "./rng";
import { signalAt } from "./signals";
import { headColor, LightPools, lensColor, PROP_GLOW } from "./StreetFurniture";
import CityTraffic from "./CityTraffic";
import PlayerCars from "./PlayerCars";

// City round (2026-11-21): the 5 × 5 blocks round the office (3 × 3 walkable), drawn from cityGrid.ts.
// Lazy: Exterior mounts it inside its hidden group the first time the building is seen from outside or walked,
// so office view never loads it, never draws it, and its first load is unchanged.
//
// Everything is instanced and nothing casts shadows (things on the ground have a soft contact shadow instead):
//   per tile: solids (buildings, slabs, curbs: one shader, cityShader.ts) 2 · one mesh per kind of model in it
//   (cars, lamps, trees, roof plant…, props.ts) · glows 1; for the whole city: road, paint, river, skyline, sky,
//   tower lights, moving cars, and light pools after dark.
// In the outside view, buildings right in front of the camera dissolve.

const FAR = 2500; // the camera's far plane while the city shows (office view keeps its own 300)
interface Sky {
  top: string;
  horizon: string;
  far: string;
  sun: string;
  sunAt: [number, number, number]; // the key light's direction (OfficeScene's PHASES)
  sunPower: number;
  disc: number;
  cloud: string;
  cover: number;
  stars: number;
}
const SKY: Record<Phase, Sky> = {
  morning: { top: "#6fa3d8", horizon: "#f0d3b0", far: "#a49ea4", sun: "#ffd9a0", sunAt: [-10, 16, 12], sunPower: 1.1, disc: 1, cloud: "#fff1e2", cover: 0.75, stars: 0 },
  day: { top: "#3f86cf", horizon: "#c3d9ea", far: "#8fa3b8", sun: "#fff3d6", sunAt: [12, 22, 10], sunPower: 1, disc: 1, cloud: "#ffffff", cover: 0.8, stars: 0 },
  evening: { top: "#3a4a86", horizon: "#e8925e", far: "#6f5a72", sun: "#ffae66", sunAt: [20, 11, 8], sunPower: 1.2, disc: 1.6, cloud: "#d98a78", cover: 0.8, stars: 0.12 },
  night: { top: "#050918", horizon: "#1d2440", far: "#10142a", sun: "#cfdcff", sunAt: [8, 20, 6], sunPower: 0.3, disc: 2.2, cloud: "#1d2540", cover: 0.55, stars: 1.4 },
};
const LIT_SHARE: Record<Phase, number> = { morning: 0.06, day: 0, evening: 0.3, night: 0.4 };
const DIM: Record<Phase, number> = { morning: 0.95, day: 1, evening: 0.75, night: 0.42 };
const PAVE_TINT: Record<Phase, string> = { morning: "#ffffff", day: "#ffffff", evening: "#d8d4d0", night: "#9a98a6" }; // Exterior's SIDEWALK_TINT
const ASPHALT: Record<Phase, string> = { morning: "#807f82", day: "#858588", evening: "#67676e", night: "#484a55" };
/** Fog density (squared falloff): half gone at about 0.83 / density metres. */
const FOG = { walk: 0.0024, drive: 0.0018, outside: 0.00115 } as const;

/** Light sources are brighter than white, so they bloom. */
const glowColor = (c: Color, kind: Glow["kind"], phase: Phase): Color => {
  const dark = phase === "evening" || phase === "night";
  switch (kind) {
    case "head":
      return headColor(c, phase);
    case "globe":
      return dark ? c.set("#4fe089").multiplyScalar(2) : c.set("#3f8f5a");
    case "crown":
      return dark ? c.set("#ffc766").multiplyScalar(1.5) : c.set("#d9cfbd");
    default:
      return c.set("#ff2a1c").multiplyScalar(dark ? 4 : 1.5); // beacons
  }
};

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

/** aCity (style, floor height, bay, seed) is per instance, so `geo` belongs to this mesh alone. */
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
// every box. The city is cut into tiles of 1 block column × 2 rows (≈ 210 × 176 m). Each tile's instanced meshes
// are built lazily (at most TILES_PER_FRAME a frame, nearest first) when the camera comes within STREAM_IN, and
// disposed past STREAM_OUT. Each mesh has its own bounding sphere, so three.js culls it against the view, and
// each is hidden past the distance where you can't make it out: big boxes at LOD_BIG, small ones and lights at
// LOD_SMALL, models each at their own (PROP_REACH). Fog hides the cut-offs.
const TILE_COLS = 1;
const TILE_ROWS = 2;
const STREAM_IN = 1500;
const STREAM_OUT = 2100;
const TILES_PER_FRAME = 4;
const LOD_BIG = 1400;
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
  props: Map<PropKind, number[]>;
  glows: number[];
}
interface TileBuilt {
  data: TileData;
  big?: InstancedMesh;
  small?: InstancedMesh;
  props: [kind: PropKind, mesh: InstancedMesh][];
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
      t = { key, x0: ox + ix * tw, x1: ox + (ix + 1) * tw, z0: oz + iz * td, z1: oz + (iz + 1) * td, big: [], small: [], props: new Map(), glows: [] };
      tiles.set(key, t);
    }
    return t;
  };
  grid.solids.forEach((s, i) => (isSmall(s) ? at(s.x, s.z).small : at(s.x, s.z).big).push(i));
  grid.props.forEach((p, i) => {
    const { props } = at(p.x, p.z);
    const list = props.get(p.kind);
    if (list) list.push(i);
    else props.set(p.kind, [i]);
  });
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
  ball: SphereGeometry;
  propMat: MeshStandardMaterial; // moving things: any distance
  near: MeshStandardMaterial; // full models close by…
  far: MeshStandardMaterial; // … and simple ones past that (props.ts, NEAR)
  parkedNear: MeshStandardMaterial; // the same with their lights off
  parkedFar: MeshStandardMaterial;
  contactMat: Material;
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

const Y_AXIS = new Vector3(0, 1, 0);
const size = new Vector3();
const propMatrix = (p: Prop) => m4.makeRotationAxis(Y_AXIS, p.rotY).scale(size.set(...p.scale)).setPosition(p.x, p.y, p.z);
function buildProps(grid: CityGrid, S: Shared, kind: PropKind, idx: number[]): InstancedMesh {
  const mat = kind === "shadow" ? S.contactMat : kind === "car" ? S.parkedFar : S.far;
  const mesh = new InstancedMesh(propGeometry(kind, kind === "shadow" ? 0 : 2), mat, idx.length);
  idx.forEach((i, k) => {
    const p = grid.props[i];
    mesh.setMatrixAt(k, propMatrix(p));
    if (kind !== "shadow") mesh.setColorAt(k, col.set(p.color));
  });
  if (kind === "shadow") mesh.renderOrder = 1;
  return finish(mesh, false);
}

/** The full models round the camera, one mesh per kind, refilled as it moves. The tiles draw everything farther away. */
class NearProps {
  readonly group = new ThreeGroup();
  private meshes = new Map<PropKind, InstancedMesh>();
  private at = new Vector3(Infinity, 0, 0);

  constructor(
    private grid: CityGrid,
    private S: Shared,
  ) {}

  /** `tiles`: the ones close enough to matter. `stale`: some were just built. */
  update(eye: Vector3, tiles: TileData[], stale: boolean) {
    const slack = 8; // metres the camera may move before the next refill
    if (!stale && this.at.distanceTo(eye) < slack) return;
    this.at.copy(eye);
    const found = new Map<PropKind, Prop[]>();
    for (const t of tiles)
      for (const [kind, idx] of t.props) {
        if (kind === "shadow") continue;
        for (const i of idx) {
          const p = this.grid.props[i];
          if (Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z) > NEAR + slack) continue;
          const list = found.get(kind);
          if (list) list.push(p);
          else found.set(kind, [p]);
        }
      }
    for (const [kind, mesh] of this.meshes) if (!found.has(kind)) mesh.visible = false;
    for (const [kind, list] of found) {
      let mesh = this.meshes.get(kind);
      if (!mesh || mesh.instanceMatrix.count < list.length) {
        if (mesh) this.drop(mesh);
        mesh = new InstancedMesh(propGeometry(kind), kind === "car" ? this.S.parkedNear : this.S.near, Math.ceil(list.length * 1.5) + 8);
        mesh.frustumCulled = false;
        mesh.setColorAt(0, col.set("#ffffff"));
        this.meshes.set(kind, mesh);
        this.group.add(mesh);
      }
      list.forEach((p, k) => {
        mesh.setMatrixAt(k, propMatrix(p));
        mesh.setColorAt(k, col.set(p.color));
      });
      mesh.count = list.length;
      mesh.visible = true;
      mesh.instanceMatrix.needsUpdate = mesh.instanceColor!.needsUpdate = true;
    }
  }

  private drop(mesh: InstancedMesh) {
    mesh.removeFromParent();
    mesh.dispose(); // the instances; the geometry is shared
  }
  dispose() {
    this.meshes.forEach((m) => this.drop(m));
    this.meshes.clear();
  }
}

function buildTile(grid: CityGrid, S: Shared, t: TileData, phase: Phase): TileBuilt {
  const solid = (s: CityGrid["solids"][number]) => ({ m: m4.makeScale(s.w, s.h, s.d).setPosition(s.x, s.y + s.h / 2, s.z), color: s.color, city: [STYLE[s.style], s.floorH ?? 3.5, s.bay ?? 2, s.seed ?? 0] });
  const out: TileBuilt = { data: t, glowIndex: t.glows, props: [] };
  out.big = subset(S.box, S.mat, t.big, grid.solids, solid);
  out.small = subset(S.box, S.mat, t.small, grid.solids, solid);
  out.glows = subset(S.ball, S.glowMat, t.glows, grid.glows, (g) => ({ m: m4.makeScale(g.w, g.h, g.d).setPosition(g.x, g.y, g.z), color: "#ffffff" }));
  for (const [kind, idx] of t.props) out.props.push([kind, buildProps(grid, S, kind, idx)]);
  paintTileGlows(grid, out, phase);
  return out;
}

/** Lamp heads and globes by phase; signal lenses by the clock. */
function paintTileGlows(grid: CityGrid, t: TileBuilt, phase: Phase) {
  if (!t.glows) return;
  const now = Date.now();
  t.glowIndex.forEach((gi, k) => {
    const g = grid.glows[gi];
    if (g.lens) lensColor(col, g.lens.lamp, signalAt(now - grid.intersections[g.lens.at].offset)[g.lens.road]);
    else glowColor(col, g.kind, phase);
    t.glows!.setColorAt(k, col);
  });
  t.glows.instanceColor!.needsUpdate = true;
}

function disposeTile(t: TileBuilt) {
  for (const m of [t.big, t.small, t.glows]) {
    m?.removeFromParent();
    m?.geometry.dispose(); // the clone (shared materials stay)
    m?.dispose();
  }
  // The models' geometry is shared by every tile: only the instances go.
  for (const [, m] of t.props) {
    m.removeFromParent();
    m.dispose();
  }
}

interface Built {
  list: Object3D[];
  shared: Shared;
  near: NearProps;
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

function build(grid: CityGrid, U: CityUniforms, P: PropUniforms): Built {
  const mat = cityMaterial(U);
  const geos: BufferGeometry[] = [];
  const mats: Material[] = [mat];
  const keep = <T extends BufferGeometry>(g: T) => (geos.push(g), g);
  const keepM = <T extends Material>(m: T) => (mats.push(m), m);

  const parked: PropUniforms = { ...P, uGlow: { value: 0 } };
  // The tiles' shared geometries and materials (each tile mesh clones the geometry for its own aCity).
  const shared: Shared = {
    mat,
    box: keep(new BoxGeometry(1, 1, 1)),
    ball: keep(new SphereGeometry(0.5, 10, 7)),
    propMat: keepM(propMaterial(P)),
    near: keepM(propMaterial(P, "near")),
    far: keepM(propMaterial(P, "far")),
    parkedNear: keepM(propMaterial(parked, "near")),
    parkedFar: keepM(propMaterial(parked, "far")),
    contactMat: keepM(surfaceMaterial("contact").clone()),
    glowMat: keepM(new MeshBasicMaterial()),
  };
  Object.assign(shared.contactMat, { opacity: 0.62, polygonOffsetFactor: -5, polygonOffsetUnits: -5 }); // over the paint
  // calls: +1. Beacons and crown bands, global (they top the towers, seen from across the city).
  const bigGlowIndex = grid.glows.flatMap((g, i) => (g.kind === "beacon" || g.kind === "crown" ? [i] : []));
  const bigGlows = finish(
    instanced(keep(new BoxGeometry(1, 1, 1)), shared.glowMat, bigGlowIndex.length, (k) => {
      const g = grid.glows[bigGlowIndex[k]];
      return { m: m4.makeScale(g.w, g.h, g.d).setPosition(g.x, g.y, g.z), color: "#ffffff" };
    }),
    false,
  );

  const near = new NearProps(grid, shared);

  // calls: +1. Lane lines, bus lanes, crosswalks and stop bars: flat quads just over the asphalt, with a
  // polygon offset so they never flicker against it far away.
  const plane = keep(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
  const marks = finish(
    instanced(
      plane,
      keepM(paintMaterial()),
      grid.marks.length,
      (i) => {
        const k = grid.marks[i];
        return { m: m4.makeScale(k.w, 1, k.d).setPosition(k.x, STREET_Y + 0.006, k.z), color: k.color };
      },
    ),
  );

  // calls: +1. The asphalt under the whole city and out to the haze. Over Exterior's fading street plane.
  const road = keep(new PlaneGeometry(4000, 4000).rotateX(-Math.PI / 2));
  const uv = road.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 4000, uv.getY(i) * 4000); // metres
  const asphalt = new Mesh(road, keepM(roadMaterial()));
  // GTA round: from the seawall east (the river is west of it).
  asphalt.position.set(grid.water.x + 2000, STREET_Y + 0.003, grid.centre[1]);
  asphalt.receiveShadow = true;
  // calls: +1. GTA round: the river, west of the seawall, 0.9 m under the street.
  const water = new Mesh(
    keep(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
    keepM(waterMaterial(U)),
  );
  water.position.set(grid.water.x - 2000, -0.9, grid.centre[1]);
  water.scale.set(4000, 1, 4000);

  // calls: +1. The skyline: plain boxes, no fog (they are the haze), coloured per phase.
  const far = finish(
    instanced(keep(new BoxGeometry(1, 1, 1)), keepM(new MeshBasicMaterial({ fog: false })), grid.far.length, (i) => {
      const f = grid.far[i];
      return { m: m4.makeScale(f.w, f.h, f.d).setPosition(f.x, STREET_Y + f.h / 2, f.z), color: "#9aa6b4" };
    }),
    false,
  );

  // calls: +1. The sky: a small sphere that follows the camera, drawn at the far plane, behind everything.
  const skyMat = keepM(skyMaterial(U));
  const sky = new Mesh(keep(new SphereGeometry(50, 24, 12)), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = 5; // after everything solid, so only the pixels that show it are worked out

  return {
    list: [sky, asphalt, water, bigGlows, marks, far, near.group],
    shared,
    near,
    bigGlows,
    bigGlowIndex,
    marks,
    far,
    asphalt,
    water,
    sky,
    skyMat,
    dispose: () => {
      near.dispose();
      for (const m of [bigGlows, marks, far]) m.dispose();
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
    },
  };
}

export default function City({ layout, phase, name }: { layout: OfficeLayout; phase: Phase; name: string }) {
  const citySeed = useStore((s) => s.citySeed);
  const grid = useMemo(() => cityFor(layout, citySeedFor(name, citySeed)), [layout, name, citySeed]);
  const U = useMemo(cityUniforms, []);
  const P = useMemo(() => propUniforms(), []);
  const built = useMemo(() => build(grid, U, P), [grid, U, P]);
  useEffect(() => () => built.dispose(), [built]);
  const root = useRef<ThreeGroup>(null);
  const scene = useThree((s) => s.scene);
  const fog = useMemo(() => new FogExp2("#dde4e8", FOG.outside), []);

  // Phase: uniforms and the per-phase colours (a few hundred writes, only when the phase changes).
  useEffect(() => {
    U.uLit.value = LIT_SHARE[phase];
    U.uDim.value = DIM[phase];
    U.uPaveTint.value.set(PAVE_TINT[phase]);
    const sky = SKY[phase];
    U.uTop.value.set(sky.top);
    U.uHorizon.value.set(sky.horizon);
    P.uGlow.value = PROP_GLOW[phase];
    const air = built.skyMat.uniforms;
    air.uSunDir.value.set(...sky.sunAt).normalize();
    air.uSun.value.set(sky.sun).multiplyScalar(sky.sunPower);
    air.uDisc.value = sky.disc;
    air.uCloud.value.set(sky.cloud);
    air.uCover.value = sky.cover;
    air.uStars.value = sky.stars;
    fog.color.set(sky.horizon);
    (built.asphalt.material as MeshStandardMaterial).color.set(ASPHALT[phase]);
    const dim = DIM[phase];
    (built.marks.material as MeshStandardMaterial).color.setScalar(dim);
    const { propMat, near, far, parkedNear, parkedFar } = built.shared;
    for (const m of [propMat, near, far, parkedNear, parkedFar]) m.color.setScalar(0.35 + 0.65 * dim);
    const horizon = new Color(sky.horizon);
    const tone = new Color(sky.far);
    grid.far.forEach((f, i) => built.far.setColorAt(i, col.copy(tone).lerp(horizon, 0.15 + 0.6 * f.t)));
    built.far.instanceColor!.needsUpdate = true;
    (built.water.material as MeshStandardMaterial).color.set(WATER[phase]);
    built.bigGlowIndex.forEach((g, k) => built.bigGlows.setColorAt(k, glowColor(col, grid.glows[g].kind, phase)));
    built.bigGlows.instanceColor!.needsUpdate = true;
    phaseRef.current = phase;
    for (const t of tiles.current.values()) paintTileGlows(grid, t, phase);
  }, [phase, built, grid, U, P, fog]);

  // ---- GTA round: the tiles (streamed in and out, each mesh with its own reach) ------------------------------------
  const phaseRef = useRef(phase);
  const tileData = useMemo(() => {
    const r = grid.roads;
    const pitch: [number, number] = [r.avenues[1].x0 - r.avenues[0].x0, r.streets[1].z0 - r.streets[0].z0];
    return partition(grid, pitch);
  }, [grid]);
  const tiles = useRef(new Map<string, TileBuilt>());
  const tileGroup = useRef<ThreeGroup>(null);
  useEffect(() => {
    const map = tiles.current;
    return () => {
      for (const t of map.values()) disposeTile(t);
      map.clear();
    };
  }, [tileData, built]);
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
        t.glows!.setColorAt(k, lensColor(col, l.lamp, s[l.road]));
        any = true;
      });
      if (any) t.glows.instanceColor!.needsUpdate = true;
    }
  };
  useEffect(() => {
    lensKeys.current = [];
  }, [built]);

  /** Stream tiles in (nearest first, a few a frame) and out, and set each mesh's LOD visibility. */
  const streamTiles = (eye: Vector3) => {
    const { x, z } = eye;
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
      for (const m of [b.big, b.small, b.glows, ...b.props.map((p) => p[1])]) if (m) parent.add(m);
      map.set(t.key, b);
    }
    const close: TileData[] = [];
    for (const [key, t] of map) {
      const d = tileDist(t.data, x, z);
      if (d < NEAR + 10) close.push(t.data);
      if (d > STREAM_OUT) {
        disposeTile(t);
        map.delete(key);
        continue;
      }
      if (t.big) t.big.visible = d < LOD_BIG;
      for (const [kind, m] of t.props) {
        m.visible = d < PROP_REACH[kind];
        if (m.visible && kind !== "shadow") m.geometry = propGeometry(kind, d < MIDDLE ? 1 : 2);
      }
      for (const m of [t.small, t.glows]) if (m) m.visible = d < LOD_SMALL;
    }
    built.near.update(eye, close, budget < TILES_PER_FRAME);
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
  useFrame(({ camera }, delta) => {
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
    fog.density = cam.userData.driving ? FOG.drive : walk ? FOG.walk : FOG.outside;
    if (!motion.reduced) U.uTime.value += Math.min(delta, 0.05);
    built.sky.position.copy(cam.position);
    streamTiles(cam.position);
    P.uEye.value.copy(cam.position);
    U.uCutOn.value = P.uCutOn.value = walk ? 0 : 1;
    U.uCutCam.value.copy(cam.position);
    P.uCutCam.value.copy(cam.position);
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
      <PlayerCars grid={grid} mat={built.shared.propMat} shadow={built.shared.contactMat} />
      {/* calls: +3. Round 14: the moving cars (CityTraffic.tsx). */}
      <CityTraffic grid={grid} mat={built.shared.propMat} shadow={built.shared.contactMat} />
      {/* calls: +1 at evening/night: the same two-level pools as the office's own lamps. */}
      {night && grid.lamps.length > 0 && <LightPools lamps={grid.lamps} phase={phase} />}
    </group>
  );
}
