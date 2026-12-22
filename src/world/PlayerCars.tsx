import { useEffect, useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import { Color, type Material } from "three";
import type { CityGrid } from "./cityGrid";
import { carMesh, placeCar } from "./CityTraffic";
import { drive, ensureCars } from "./drive";

// GTA round (2026-11-29): the drivable cars near the office, drawn inside City (lazy). calls: +2, the cars (props.ts)
// and their contact shadows. Rewritten every frame from drive.cars (3 cars: nothing).

const col = new Color();

export default function PlayerCars({ grid, mat, shadow }: { grid: CityGrid; mat: Material; shadow: Material }) {
  ensureCars(grid);
  const count = drive.cars.length;
  const [cars, shadows] = useMemo(() => {
    const m = carMesh("car", mat, count);
    drive.cars.forEach((c, i) => m.setColorAt(i, col.set(c.color)));
    return [m, carMesh("shadow", shadow, count)];
  }, [count, mat, shadow]);
  useEffect(
    () => () => {
      cars.dispose();
      shadows.dispose();
    },
    [cars, shadows],
  );

  useFrame(() => {
    if (!cars.parent?.parent?.visible) return;
    drive.cars.forEach((c, i) => placeCar(cars, i, shadows, i, c.x, c.z, c.yaw));
    cars.instanceMatrix.needsUpdate = shadows.instanceMatrix.needsUpdate = true;
  });

  return (
    <>
      <primitive object={cars} />
      <primitive object={shadows} />
    </>
  );
}
