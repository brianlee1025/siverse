import { useLayoutEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { type BufferGeometry, type Group, InstancedMesh, type Material, Matrix4 } from "three";
import type { Model } from "./builder";
import { surfaceMaterial, type Surface } from "./pbr";

// Furniture that stands around many times (chairs, windows, a team's desks) is drawn in one go per part, however many
// there are. `Shared` marks a spot in the scene; `Batches` draws everything that is marked. For things that stay put:
// a spot that moves is noticed, but that part of the batch is written again.

export interface Part {
  geometry: BufferGeometry;
  material: Material;
  cast?: boolean;
  receive?: boolean;
  renderOrder?: number;
}

// Not the surfaces' own materials: three keeps a program per material, and would swap it back and forth between batches
// and single models in every frame.
const materials = new Map<Surface, Material>();
function batchMaterial(surface: Surface): Material {
  let material = materials.get(surface);
  if (!material) materials.set(surface, (material = surfaceMaterial(surface).clone()));
  return material;
}

const known = new WeakMap<Model, Part[]>();
/** A cached model (builder.ts `model`) as parts: the same list every time. */
function partsOf(model: Model): Part[] {
  let parts = known.get(model);
  if (!parts) {
    parts = model.map(({ surface, geometry }) => {
      const solid = surface !== "contact" && surface !== "glass";
      return { geometry, material: batchMaterial(surface), cast: solid, receive: solid, renderOrder: surface === "contact" ? -1 : 0 };
    });
    known.set(model, parts);
  }
  return parts;
}

const spots = new Map<Part[], Set<Group>>();
const stale = new Set<Part[]>();

export function Shared({ parts }: { parts: Part[] }) {
  const spot = useRef<Group>(null);
  useLayoutEffect(() => {
    const group = spot.current!;
    if (!spots.has(parts)) spots.set(parts, new Set());
    spots.get(parts)!.add(group);
    stale.add(parts);
    return () => {
      const left = spots.get(parts);
      left?.delete(group);
      if (!left?.size) spots.delete(parts);
      stale.add(parts);
    };
  }, [parts]);
  return <group ref={spot} />;
}

export const SharedModel = ({ model }: { model: Model }) => <Shared parts={partsOf(model)} />;

const matrix = new Matrix4();

/** Goes at the top of the group the furniture is in, so it is hidden along with it. */
export function Batches() {
  const root = useRef<Group>(null);
  const drawn = useMemo(() => new Map<Part[], { meshes: InstancedMesh[]; groups: Group[] }>(), []);

  useLayoutEffect(() => {
    for (const parts of spots.keys()) stale.add(parts);
    return () => {
      for (const { meshes } of drawn.values()) for (const mesh of meshes) mesh.removeFromParent().dispose();
      drawn.clear();
    };
  }, [drawn]);

  useFrame(() => {
    for (const [parts, { meshes, groups }] of drawn) {
      // The spots' own matrices are up to date as of the last frame drawn.
      if (groups.some((g, i) => !same(g.matrixWorld.elements, meshes[0].instanceMatrix.array, i * 16))) stale.add(parts);
    }
    if (!stale.size) return;
    for (const parts of stale) fill(parts);
    stale.clear();
  });

  const fill = (parts: Part[]) => {
    const groups = [...(spots.get(parts) ?? [])];
    let entry = drawn.get(parts);
    if (entry && entry.groups.length !== groups.length) {
      for (const mesh of entry.meshes) mesh.removeFromParent().dispose();
      drawn.delete(parts);
      entry = undefined;
    }
    if (!groups.length || !root.current) return;
    if (!entry) {
      const meshes = parts.map((part) => {
        const mesh = new InstancedMesh(part.geometry, part.material, groups.length);
        mesh.castShadow = part.cast ?? false;
        mesh.receiveShadow = part.receive ?? false;
        mesh.renderOrder = part.renderOrder ?? 0;
        mesh.raycast = () => {};
        root.current!.add(mesh);
        return mesh;
      });
      drawn.set(parts, (entry = { meshes, groups }));
    }
    entry.groups = groups;
    groups.forEach((group, i) => {
      group.updateWorldMatrix(true, false);
      matrix.copy(group.matrixWorld);
      for (const mesh of entry.meshes) mesh.setMatrixAt(i, matrix);
    });
    for (const mesh of entry.meshes) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  };

  return <group ref={root} />;
}

function same(a: ArrayLike<number>, b: ArrayLike<number>, from: number): boolean {
  for (let i = 0; i < 16; i++) if (Math.abs(a[i] - b[from + i]) > 1e-4) return false;
  return true;
}
