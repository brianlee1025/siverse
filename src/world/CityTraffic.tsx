import { useEffect, useLayoutEffect, useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import { BoxGeometry, Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, type Material } from "three";
import { STREET_Y } from "../layout";
import { motion } from "../motion";
import { CAR_L, CAR_W, STYLE, type CityGrid } from "./cityGrid";
import { carScale, createTraffic, live, stepTraffic, type Traffic as Sim } from "./traffic";

// Round 14 (roadmap 5a-i): the moving cars, drawn inside City (a plain import: City is already a lazy chunk).
// Named CityTraffic, not Traffic: Windows file names ignore case, so "./Traffic" would resolve to traffic.ts.
// calls: +1, by day and at night. One instanced box mesh, 4 boxes per car (chassis, body, cabin, and a roof
// sign on cabs), in City's patched material as "plain" (never cut away, no windows). The cars move, so the mesh
// is never frustum-culled: InstancedMesh culls as one object, with the bounding sphere of its first matrices.
// Under reduced motion the cars stand still where cityGrid starts them (mid-block, clear of the crossings).

const PER_CAR = 4;
const CHASSIS = "#15171a";
const CABIN = "#22272e";
const ROOF_SIGN = "#f3e3a0";
const m4 = new Matrix4();
const col = new Color();

/** [along, across, y bottom, h, along offset towards the rear] per box, as addCar draws a parked car. */
const PARTS: [number, number, number, number, number][] = [
  [CAR_L - 0.3, CAR_W - 0.1, 0, 0.35, 0],
  [CAR_L, CAR_W, 0.3, 0.6, 0],
  [2.4, CAR_W - 0.2, 0.9, 0.52, 0.3],
  [0.25, 0.7, 1.42, 0.18, 0.3],
];

function write(mesh: InstancedMesh, t: Sim) {
  t.cars.forEach((car, ci) => {
    const lane = t.lanes[car.lane];
    const sc = carScale(t, car);
    const alongX = lane.axis === "x";
    PARTS.forEach(([along, across, y, h, back], p) => {
      const k = p === 3 && !car.cab ? 0 : sc;
      const s = car.s - lane.dir * back * k;
      const x = alongX ? s : lane.fixed;
      const z = alongX ? lane.fixed : s;
      m4.makeScale((alongX ? along : across) * k, h * k, (alongX ? across : along) * k).setPosition(x, STREET_Y + (y + h / 2) * k, z);
      mesh.setMatrixAt(ci * PER_CAR + p, m4);
    });
  });
  mesh.instanceMatrix.needsUpdate = true;
}

export default function CityTraffic({ grid, mat }: { grid: CityGrid; mat: Material }) {
  const sim = useMemo(() => createTraffic(grid.traffic), [grid]);
  const offsets = useMemo(() => grid.intersections.map((i) => i.offset), [grid]);
  const mesh = useMemo(() => {
    const n = Math.max(1, sim.cars.length * PER_CAR);
    const geo = new BoxGeometry(1, 1, 1);
    const city = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) city.set([STYLE.plain, 3.5, 2, 0], i * 4);
    geo.setAttribute("aCity", new InstancedBufferAttribute(city, 4));
    const m = new InstancedMesh(geo, mat, n);
    m.count = sim.cars.length * PER_CAR;
    m.instanceMatrix.setUsage(DynamicDrawUsage);
    m.frustumCulled = false;
    m.castShadow = false;
    m.receiveShadow = false;
    // Colours before the first render, so the shader is compiled with instance colours.
    sim.cars.forEach((car, ci) => {
      [CHASSIS, car.color, CABIN, ROOF_SIGN].forEach((c, p) => m.setColorAt(ci * PER_CAR + p, col.set(c)));
    });
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    write(m, sim);
    return m;
  }, [sim, mat]);
  useEffect(
    () => () => {
      mesh.geometry.dispose();
      mesh.dispose();
    },
    [mesh],
  );

  // The shared ref WalkControls reads (car boxes) and writes (the walker).
  useLayoutEffect(() => {
    live.traffic = sim;
    return () => {
      if (live.traffic === sim) live.traffic = null;
    };
  }, [sim]);

  useFrame((_, delta) => {
    // Only while the city shows: the mesh sits in City's group, inside Exterior's hidden group.
    if (!mesh.parent?.parent?.visible) return;
    if (motion.reduced) return; // frozen at the start spots (written once above)
    stepTraffic(sim, Math.min(delta, 0.05), Date.now(), offsets, live.walker);
    write(mesh, sim);
  });

  return <primitive object={mesh} />;
}
