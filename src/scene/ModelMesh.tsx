import { useEffect, useMemo } from "react";
import type { ThreeElements } from "@react-three/fiber";
import { Builder, type Model } from "./builder";
import { surfaceMaterial } from "./pbr";

/** Draws a merged model: one mesh per surface. Clear and flat surfaces throw no shadow. */
export function ModelMesh({ model, cast = true, ...group }: { model: Model; cast?: boolean } & ThreeElements["group"]) {
  return (
    <group {...group}>
      {model.map(({ surface, geometry }) => (
        <mesh
          key={surface}
          geometry={geometry}
          material={surfaceMaterial(surface)}
          castShadow={cast && surface !== "contact" && surface !== "glass"}
          receiveShadow={surface !== "contact" && surface !== "glass"}
          renderOrder={surface === "contact" ? -1 : 0}
          // R3F would dispose a shared material with the first model that goes away.
          dispose={null}
        />
      ))}
    </group>
  );
}

/** A model that depends on sizes (a wall, a sidewalk): rebuilt when they change, freed when it goes. */
export function useModel(draw: (b: Builder) => void, deps: unknown[], shade?: number): Model {
  const model = useMemo(() => {
    const b = new Builder(shade, undefined, 0, true);
    draw(b);
    return b.build();
    // The caller lists what `draw` reads, as with useMemo.
  }, deps);
  useEffect(() => () => model.forEach((m) => m.geometry.dispose()), [model]);
  return model;
}
