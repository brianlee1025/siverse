import { useEffect, useLayoutEffect, useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import { Color, DynamicDrawUsage, InstancedMesh, Matrix4, Vector3, type Material } from "three";
import { STREET_Y } from "../layout";
import { motion } from "../motion";
import { CAR_L, CAR_W, type CityGrid } from "./cityGrid";
import { NEAR, propGeometry, type Detail, type PropKind } from "./props";
import { carScale, createTraffic, live, stepTraffic, type Traffic as Sim } from "./traffic";

// Round 14 (roadmap 5a-i): the moving cars, drawn inside City (a plain import: City is already a lazy chunk).
// Named CityTraffic, not Traffic: Windows file names ignore case, so "./Traffic" would resolve to traffic.ts.
// calls: up to +5, by day and at night: the cars, the cabs (full models near the camera, simple ones past NEAR,
// props.ts) and their contact shadows. The cars move, so the
// meshes are never frustum-culled: InstancedMesh culls as one object, with the bounding sphere of its first matrices.
// Under reduced motion the cars stand still where cityGrid starts them (mid-block, clear of the crossings).

const m4 = new Matrix4();
const col = new Color();
const scl = new Vector3();
const UP = new Vector3(0, 1, 0);

/** A mesh of cars that move: never culled, its matrices rewritten every frame. */
export function carMesh(kind: PropKind, mat: Material, count: number, detail: Detail = 0): InstancedMesh {
  const m = new InstancedMesh(propGeometry(kind, detail), mat, Math.max(1, count));
  m.count = count;
  m.instanceMatrix.setUsage(DynamicDrawUsage);
  m.frustumCulled = false;
  if (kind === "shadow") m.renderOrder = 1;
  return m;
}
/** Puts car i (and its shadow i) at x, z, facing `yaw` (0 = −z), `k` of its full size. */
export function placeCar(cars: InstancedMesh, i: number, shadows: InstancedMesh, j: number, x: number, z: number, yaw: number, k = 1) {
  cars.setMatrixAt(i, m4.makeRotationAxis(UP, yaw).scale(scl.setScalar(k)).setPosition(x, STREET_Y, z));
  shadows.setMatrixAt(j, m4.makeRotationAxis(UP, yaw).scale(scl.set(CAR_W * 1.5 * k, 1, CAR_L * 1.5 * k)).setPosition(x, STREET_Y + 0.012, z));
}

interface Fleet {
  car: [near: InstancedMesh, far: InstancedMesh];
  cab: [near: InstancedMesh, far: InstancedMesh];
  shadows: InstancedMesh;
}
const all = (f: Fleet) => [...f.car, ...f.cab, f.shadows];

function write(f: Fleet, t: Sim, eye: Vector3) {
  for (const m of [...f.car, ...f.cab]) m.count = 0;
  t.cars.forEach((car, i) => {
    const lane = t.lanes[car.lane];
    const alongX = lane.axis === "x";
    const yaw = alongX ? -lane.dir * (Math.PI / 2) : lane.dir > 0 ? Math.PI : 0;
    const x = alongX ? car.s : lane.fixed;
    const z = alongX ? lane.fixed : car.s;
    const m = f[car.cab ? "cab" : "car"][Math.hypot(x - eye.x, eye.y, z - eye.z) < NEAR ? 0 : 1];
    m.setColorAt(m.count, col.set(car.color));
    placeCar(m, m.count++, f.shadows, i, x, z, yaw, carScale(t, car));
  });
  for (const m of all(f)) {
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }
}

export default function CityTraffic({ grid, mat, shadow }: { grid: CityGrid; mat: Material; shadow: Material }) {
  const sim = useMemo(() => createTraffic(grid.traffic), [grid]);
  const offsets = useMemo(() => grid.intersections.map((i) => i.offset), [grid]);
  const fleet = useMemo<Fleet>(() => {
    const n = sim.cars.length;
    const pair = (kind: PropKind): Fleet["car"] => [carMesh(kind, mat, n), carMesh(kind, mat, n, 1)];
    const f: Fleet = { car: pair("car"), cab: pair("cab"), shadows: carMesh("shadow", shadow, n) };
    // Colours before the first render, so the shader is compiled with instance colours.
    if (n) for (const m of [...f.car, ...f.cab]) m.setColorAt(0, col.set("#ffffff"));
    write(f, sim, new Vector3());
    return f;
  }, [sim, mat, shadow]);
  useEffect(() => () => all(fleet).forEach((m) => m.dispose()), [fleet]);

  // The shared ref WalkControls reads (car boxes) and writes (the walker).
  useLayoutEffect(() => {
    live.traffic = sim;
    return () => {
      if (live.traffic === sim) live.traffic = null;
    };
  }, [sim]);

  useFrame(({ camera }, delta) => {
    // Only while the city shows: the meshes sit in City's group, inside Exterior's hidden group.
    if (!fleet.shadows.parent?.parent?.visible) return;
    // Under reduced motion they stay at their start spots.
    if (!motion.reduced) stepTraffic(sim, Math.min(delta, 0.05), Date.now(), offsets, live.walker);
    write(fleet, sim, camera.position);
  });

  return (
    <>
      {all(fleet).map((m) => (
        <primitive key={m.uuid} object={m} />
      ))}
    </>
  );
}
