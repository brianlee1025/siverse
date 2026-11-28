import { useEffect, useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import { BoxGeometry, Color, DynamicDrawUsage, Euler, InstancedBufferAttribute, InstancedMesh, Matrix4, Quaternion, Vector3, type Material } from "three";
import { STREET_Y } from "../layout";
import { STYLE, type CityGrid } from "./cityGrid";
import { CAR, drive, ensureCars } from "./drive";

// GTA round (2026-11-29): the drivable cars near the office, drawn inside City (lazy). calls: +1. One instanced
// box mesh, 12 boxes a car (chassis, body, cabin, 4 wheels, 2 head and 2 tail lights, a roof spoiler line), in
// City's patched material as "plain" (no windows, never cut away). Rewritten every frame from drive.cars (3 cars,
// 36 matrices: nothing). Not frustum-culled: the cars move.

const W = CAR.W;
const L = CAR.L;
/** [across, y bottom, along (+ = rear), w, h, d, colour] in the car's own frame. "body" = the car's paint. */
const PARTS: [number, number, number, number, number, number, string][] = [
  [0, 0.14, 0, W - 0.1, 0.28, L - 0.25, "#15171a"],
  [0, 0.32, 0, W, 0.46, L, "body"],
  [0, 0.78, 0.3, W - 0.24, 0.46, 2.1, "#1d232b"],
  [W / 2 - 0.12, 0, -1.35, 0.26, 0.6, 0.6, "#111"],
  [-(W / 2 - 0.12), 0, -1.35, 0.26, 0.6, 0.6, "#111"],
  [W / 2 - 0.12, 0, 1.35, 0.26, 0.6, 0.6, "#111"],
  [-(W / 2 - 0.12), 0, 1.35, 0.26, 0.6, 0.6, "#111"],
  [0.6, 0.55, -L / 2 - 0.02, 0.36, 0.13, 0.05, "#fff4d6"],
  [-0.6, 0.55, -L / 2 - 0.02, 0.36, 0.13, 0.05, "#fff4d6"],
  [0.62, 0.58, L / 2 + 0.02, 0.34, 0.12, 0.05, "#c2201b"],
  [-0.62, 0.58, L / 2 + 0.02, 0.34, 0.12, 0.05, "#c2201b"],
  [0, 0.8, L / 2 - 0.25, W - 0.3, 0.06, 0.3, "body"],
];

const m4 = new Matrix4();
const q = new Quaternion();
const e = new Euler();
const pos = new Vector3();
const scl = new Vector3();
const col = new Color();

export default function PlayerCars({ grid, mat }: { grid: CityGrid; mat: Material }) {
  ensureCars(grid);
  const count = drive.cars.length * PARTS.length;
  const mesh = useMemo(() => {
    const n = Math.max(1, count);
    const geo = new BoxGeometry(1, 1, 1);
    const city = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) city.set([STYLE.plain, 3.5, 2, 0], i * 4);
    geo.setAttribute("aCity", new InstancedBufferAttribute(city, 4));
    const m = new InstancedMesh(geo, mat, n);
    m.count = count;
    m.instanceMatrix.setUsage(DynamicDrawUsage);
    m.frustumCulled = false;
    m.castShadow = false;
    m.receiveShadow = false;
    drive.cars.forEach((c, ci) => PARTS.forEach((p, k) => m.setColorAt(ci * PARTS.length + k, col.set(p[6] === "body" ? c.color : p[6]))));
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
    return m;
  }, [count, mat]);
  useEffect(
    () => () => {
      mesh.geometry.dispose();
      mesh.dispose();
    },
    [mesh],
  );

  useFrame(() => {
    if (!mesh.parent?.parent?.visible) return;
    drive.cars.forEach((c, ci) => {
      const cos = Math.cos(c.yaw);
      const sin = Math.sin(c.yaw);
      q.setFromEuler(e.set(0, c.yaw, 0));
      PARTS.forEach(([ax, y, az, w, h, d], k) => {
        // Local (across, along) → world: x' = x cos + z sin, z' = −x sin + z cos (local −z is forward).
        pos.set(c.x + ax * cos + az * sin, STREET_Y + y + h / 2, c.z - ax * sin + az * cos);
        mesh.setMatrixAt(ci * PARTS.length + k, m4.compose(pos, q, scl.set(w, h, d)));
      });
    });
    mesh.instanceMatrix.needsUpdate = true;
  });

  return <primitive object={mesh} />;
}
