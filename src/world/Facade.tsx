import { memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Color, MeshPhysicalMaterial, Object3D, type InstancedMesh } from "three";
import { STOREY_H, type OfficeLayout } from "../layout";
import { air, pick } from "../look";
import type { Builder } from "../scene/builder";
import type { Phase } from "../scene/OfficeScene";
import { mergedModel, propMaterial, propUniforms } from "./props";

// Roadmap step 1c: windows on all four outside walls, as two instanced meshes (glass + frames), so every
// window costs 2 draw calls in total. Rendered inside Exterior's group, so office view never shows it.
// The glass is glossy, and glows in its instance's colour (glassMaterial): the whole day/night look is in there.

const W = 2.6; // the inner Window's sizes (scene/Furniture.tsx)
const H = 1.3;
const Y = 1.85; // the inner windows' centre height, so back and left line up through the wall
const FACE = 0.225; // the brick skin's outer face is 0.22 out; +0.005 against z-fighting

/** The frame in the window's own space, facing +z: a stone surround, two painted sashes with glazing bars, a sill. */
function frame(b: Builder) {
  const paint = pick("#f6f2ea", "#262c33");
  const stone = pick("#c4bbad", "#aeb6bd");
  for (const s of [-1, 1]) {
    b.box("paint", paint, [0.09, H + 0.1, 0.075], [s * (W / 2 + 0.01), 0, 0.035], { r: 0.01 });
    b.box("paint", paint, [W + 0.12, 0.09, 0.075], [0, s * (H / 2 + 0.01), 0.035], { r: 0.01 });
    // A sash each side of the mullion, with its bars, lock and hinges.
    const x = (s * W) / 4;
    const w = W / 2 - 0.05;
    for (const k of [-1, 1]) {
      b.box("paint", paint, [0.045, H - 0.06, 0.04], [x + (k * (w - 0.045)) / 2, 0, 0.03], { r: 0.007 });
      b.box("paint", paint, [w, 0.05, 0.04], [x, k * (H / 2 - 0.06), 0.03], { r: 0.007 });
      b.box("metal", "#a9a294", [0.02, 0.07, 0.02], [s * (W / 2 - 0.045), k * 0.42, 0.055], { r: 0.004 });
    }
    b.box("paint", paint, [w, 0.022, 0.026], [x, 0.2, 0.024], { r: 0.004 });
    b.box("metal", "#c9b27a", [0.022, 0.1, 0.025], [s * 0.055, -0.05, 0.075], { r: 0.006 });
  }
  b.box("paint", paint, [0.07, H, 0.07], [0, 0, 0.035], { r: 0.01 });
  // The sill sheds rain on two brackets; the lintel has a keystone.
  b.box("stone", stone, [W + 0.34, 0.07, 0.2], [0, -H / 2 - 0.075, 0.1], { r: 0.014, rot: [0.05, 0, 0] });
  for (const s of [-1, 1]) b.box("stone", stone, [0.09, 0.09, 0.12], [s * (W / 2 - 0.15), -H / 2 - 0.15, 0.06], { r: 0.014 });
  b.box("stone", stone, [W + 0.3, 0.13, 0.06], [0, H / 2 + 0.12, 0.03], { r: 0.012 });
  b.box("stone", stone, [0.16, 0.17, 0.085], [0, H / 2 + 0.125, 0.042], { r: 0.014 });
}

/** Glossy glass that glows in its instance's colour: softer at the edges, with a blind part of the way down. */
function glassMaterial() {
  const m = new MeshPhysicalMaterial({ roughness: 0.08, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.04 });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec2 vPane;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvPane = position.xy;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec2 vPane;").replace(
      "#include <emissivemap_fragment>",
      /* glsl */ `
      float top = vPane.y / ${H.toFixed(2)} + 0.5;
      float blind = smoothstep(0.69, 0.7, top);
      float slat = 0.8 + 0.2 * smoothstep(0.15, 0.5, abs(fract(vPane.y * 24.0) - 0.5));
      vec3 glow = diffuseColor.rgb * mix(0.62 + 0.3 * top, 0.62 * slat, blind);
      totalEmissiveRadiance += glow * 0.85;
      diffuseColor.rgb *= 0.22;`,
    );
  };
  m.customProgramCacheKey = () => "siverse-pane";
  return m;
}

/** Glass colours per phase: one for daylight; lit and dark ones after dark. */
const GLASS: Record<Phase, { lit: string; dark?: string; power?: number }> = {
  morning: { lit: "#b9cfdd" },
  day: { lit: "#9fb7c9" },
  evening: { lit: "#ffb872", dark: "#4a5466", power: 1.7 },
  night: { lit: "#ffc983", dark: "#1d2536", power: 2 },
};
/** About 1 in 6 windows stays dark at night, in a fixed pattern (stable screenshots). */
const isDark = (i: number) => (i * 7 + 3) % 6 === 0;

/** Step 1c-iii: the inner glass sits 0.01 off the inner wall face (as Room's own windows, Furniture.tsx). */
const INNER = 0.01;

interface Slot {
  x: number;
  y: number;
  z: number;
  rotY: number;
  /** "out" = the outside skin; "in" = the room side of the front and right walls (walk mode). */
  side: "out" | "in";
  /** The team behind an outer window ("boss" or a department id), or null: lit at night only while it works. */
  zone: string | null;
}

/** Round 10: a window belongs to the nearest zone by 2D distance (the office has two rows), within this. */
const ZONE_REACH = 8;

export const Facade = memo(function Facade({
  floors,
  phase,
  innerGlass,
  busy,
}: {
  floors: OfficeLayout[];
  phase: Phase;
  /** The room's own pane colour for this phase (OfficeScene's look.glass): a string, so memo holds. */
  innerGlass: string;
  /** Zones with someone working, comma-joined (a string, so memo holds). */
  busy: string;
}) {
  const glass = useRef<InstancedMesh>(null);
  const frames = useRef<InstancedMesh>(null);
  const { minX, maxX, minZ, maxZ } = floors[0].bounds;

  const slots = useMemo<Slot[]>(() => floors.flatMap((layout) => {
    const y = Y + layout.floor * STOREY_H;
    // The placeholder isn't a team, so it's never a match.
    const zones: [string, number, number][] = [
      ...(layout.boss ? [["boss", ...layout.boss.center] as [string, number, number]] : []),
      ...[...layout.departments].map(([id, { zone }]): [string, number, number] => [id, ...zone.center]),
    ];
    const nearest = (x: number, z: number) => {
      let best: string | null = null;
      let bestD = ZONE_REACH;
      for (const [id, cx, cz] of zones) {
        const d = Math.hypot(x - cx, z - cz);
        if (d <= bestD) {
          best = id;
          bestD = d;
        }
      }
      return best;
    };
    const raw: Omit<Slot, "zone" | "y">[] = [
      // Plane normals face +z; rotY turns each one outward.
      ...layout.wallSlots.filter((s) => s.kind === "window").map((s) => ({ x: s.x, z: minZ - FACE, rotY: Math.PI, side: "out" as const })),
      ...layout.frontWindows.map((x) => ({ x, z: maxZ + FACE, rotY: 0, side: "out" as const })),
      ...layout.sideWindows.map((z) => ({ x: minX - FACE, z, rotY: -Math.PI / 2, side: "out" as const })),
      ...layout.sideWindows.map((z) => ({ x: maxX + FACE, z, rotY: Math.PI / 2, side: "out" as const })),
      // Step 1c-iii: the same windows seen from inside (the back and left walls have Room's). Appended last,
      // so the outer windows keep their indices (and the night pattern). rotY turns +z into the room.
      // Once: whichever floor you're on is drawn at ground level.
      ...(layout.floor === 0
        ? [
            ...layout.frontWindows.map((x) => ({ x, z: maxZ - INNER, rotY: Math.PI, side: "in" as const })),
            ...layout.sideWindows.map((z) => ({ x: maxX - INNER, z, rotY: -Math.PI / 2, side: "in" as const })),
          ]
        : []),
    ];
    return raw.map((s) => ({ ...s, y, zone: s.side === "out" ? nearest(s.x, s.z) : null }));
  }), [floors, minX, maxX, minZ, maxZ]);
  const n = slots.length;

  // Matrices before the first frame. The meshes are keyed on the count, so a hire re-creates them.
  useLayoutEffect(() => {
    const g = glass.current;
    const f = frames.current;
    if (!g || !f) return;
    const dummy = new Object3D();
    const white = new Color("#ffffff");
    slots.forEach((s, i) => {
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(0, s.rotY, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      g.setMatrixAt(i, dummy.matrix);
      f.setMatrixAt(i, dummy.matrix);
      f.setColorAt(i, white);
    });
    g.instanceMatrix.needsUpdate = true;
    f.instanceMatrix.needsUpdate = true;
    g.computeBoundingSphere();
    f.computeBoundingSphere();
  }, [slots]);

  const parts = useMemo(() => ({ frame: mergedModel(frame), paint: propMaterial(propUniforms()), glass: glassMaterial() }), []);
  useEffect(() => () => Object.values(parts).forEach((p) => p.dispose()), [parts]);

  // R5: the glass colour per phase (no new meshes, the same 2 draw calls).
  useLayoutEffect(() => {
    const g = glass.current;
    if (!g) return;
    const fresh = !g.instanceColor;
    const { lit, dark, power = 1 } = GLASS[phase];
    const litColor = new Color(air(lit)).multiplyScalar(power);
    const darkColor = dark ? new Color(dark) : litColor;
    // Inside, the pane is the view out in every phase, as Room's Window shows it.
    const inColor = new Color(innerGlass);
    // Round 10: after dark, a window with a team behind it is lit only while that team works; one with no
    // team keeps the fixed pattern. By day `dark` is unset, so every outer pane is the daylight colour.
    const working = new Set(busy.split(","));
    const outColor = (s: Slot, i: number) => (s.zone ? (working.has(s.zone) ? litColor : darkColor) : isDark(i) ? darkColor : litColor);
    slots.forEach((s, i) => g.setColorAt(i, s.side === "in" ? inColor : outColor(s, i)));
    g.instanceColor!.needsUpdate = true;
    // three only adds instance colours to the shader if they exist when the material compiles.
    if (fresh) (g.material as { needsUpdate: boolean }).needsUpdate = true;
  }, [phase, n, slots, innerGlass, busy]);

  if (!n) return null;
  return (
    <group>
      <instancedMesh key={`g${n}`} ref={glass} args={[undefined, undefined, n]} material={parts.glass} castShadow={false} receiveShadow={false}>
        <planeGeometry args={[W, H]} />
      </instancedMesh>
      <instancedMesh key={`f${n}`} ref={frames} args={[parts.frame, parts.paint, n]} castShadow={false} receiveShadow={false} />
    </group>
  );
});
