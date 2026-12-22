import {
  BufferGeometry,
  CatmullRomCurve3,
  Color,
  Euler,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Matrix3,
  Matrix4,
  Quaternion,
  Shape,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector3,
} from "three";
import { currentLook, tone } from "../look";
import { FLAT, type Surface } from "./pbr";

// Detailed models from many small parts, cheap to draw. A model is written part by part (chamfered boxes, turned
// profiles, tubes, leaves…), then merged into one mesh per surface: a desk with forty parts costs a handful of draw
// calls. Each part's colour goes into the vertices, and texture coordinates are in metres (see pbr.ts).

export type V3 = readonly [number, number, number];
export type Model = { surface: Surface; geometry: BufferGeometry }[];

interface Buffer {
  position: number[];
  normal: number[];
  uv: number[];
  color: number[];
  pbr: number[]; // roughness, metalness, glow, painted (merged() only)
  index: number[];
}
interface PartOptions {
  rot?: V3;
  /** Bevel, in metres. */
  r?: number;
  /** How much lighter the worn edges are (1 = no wear). */
  edge?: number;
  seg?: number;
  /** Boxes: keep the texture level (bricks), even on a part that is taller than wide. */
  level?: boolean;
  /** Props only: how brightly it glows after dark. */
  glow?: number;
  /** Props only: takes the instance's colour (a car's bodywork). */
  painted?: boolean;
}

const ONE: V3 = [1, 1, 1];
const ZERO: V3 = [0, 0, 0];

export class Builder {
  private buffers = new Map<Surface, Buffer>();
  private stack: Matrix4[] = [new Matrix4()];
  private parts = 0;
  private flags = { glow: 0, painted: 0 };

  /** `shade`: how dark parts get towards the floor (1 = not at all), over `shadeHeight` metres. `coarse`: the version
   * for far away: no bevels, fewer sides, and nothing thinner than this many metres (0 = full detail). `dressed`: in the colours of the office's look (look.ts). */
  constructor(
    private shade = 0.78,
    private shadeHeight = 0.35,
    readonly coarse = 0,
    private dressed = false,
  ) {}

  private sides(n: number): number {
    return this.coarse > 0.15 ? Math.max(5, Math.round(n * 0.25)) : this.coarse ? Math.max(6, Math.round(n * 0.45)) : n;
  }

  private buffer(surface: Surface): Buffer {
    let b = this.buffers.get(surface);
    if (!b) this.buffers.set(surface, (b = { position: [], normal: [], uv: [], color: [], pbr: [], index: [] }));
    return b;
  }

  /** Everything `draw` adds is moved and turned together. */
  group(position: V3, rotation: V3, draw: () => void, scale: V3 = ONE): this {
    this.stack.push(this.stack.at(-1)!.clone().multiply(matrix(position, rotation, scale)));
    draw();
    this.stack.pop();
    return this;
  }

  /** Adds a triangle list. `tint` is a brightness per vertex. */
  private add(surface: Surface, color: string, local: Matrix4, position: number[], normal: number[], uv: number[], index: number[], tint?: number[], o?: PartOptions) {
    if (this.dressed) [surface, color] = tone(surface, color);
    const b = this.buffer(surface);
    const m = this.stack.at(-1)!.clone().multiply(local);
    const nm = new Matrix3().getNormalMatrix(m);
    const base = b.position.length / 3;
    const c = new Color(color);
    const [rough, metal] = FLAT[surface];
    const p = new Vector3();
    const n = new Vector3();
    // Each part starts elsewhere in the texture, so two boards never show the same grain.
    const ou = (this.parts * 0.37) % 1;
    const ov = (this.parts * 0.61) % 1;
    this.parts++;
    for (let i = 0; i < position.length / 3; i++) {
      p.set(position[i * 3], position[i * 3 + 1], position[i * 3 + 2]).applyMatrix4(m);
      n.set(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]).applyMatrix3(nm).normalize();
      b.position.push(p.x, p.y, p.z);
      b.normal.push(n.x, n.y, n.z);
      if (surface === "contact") b.uv.push(uv[i * 2], uv[i * 2 + 1]);
      else b.uv.push(uv[i * 2] + ou, uv[i * 2 + 1] + ov);
      const low = Math.min(1, Math.max(0, p.y / this.shadeHeight));
      const k = (this.shade + (1 - this.shade) * low) * (tint?.[i] ?? 1);
      b.color.push(c.r * k, c.g * k, c.b * k);
      b.pbr.push(rough, metal, o?.glow ?? this.flags.glow, o?.painted ? 1 : this.flags.painted);
    }
    // A mirrored transform turns the triangles inside out: swap them back.
    const flip = m.determinant() < 0;
    for (let i = 0; i < index.length; i += 3) b.index.push(base + index[i], base + index[i + (flip ? 2 : 1)], base + index[i + (flip ? 1 : 2)]);
  }

  /** A box with bevelled, slightly worn edges. `at` is its centre. */
  box(surface: Surface, color: string, size: V3, at: V3, o: PartOptions = {}): this {
    if (this.coarse && [...size].sort((p, q) => q - p)[1] < this.coarse) return this;
    const half = size.map((s) => s / 2);
    const r = this.coarse ? 0 : Math.min(o.r ?? 0.008, Math.min(...half) * 0.6);
    const edge = o.edge ?? 1.14;
    const position: number[] = [];
    const normal: number[] = [];
    const uv: number[] = [];
    const tint: number[] = [];
    const index: number[] = [];
    // The corner (sx, sy, sz) as it lies on the face of `axis`.
    const vertex = (axis: number, s: number[], bright: number) => {
      const p = half.map((h, k) => s[k] * (k === axis ? h : h - r));
      position.push(...p);
      normal.push(...[0, 1, 2].map((k) => (k === axis ? s[k] : 0)));
      const [a, b] = axis === 0 ? [2, 1] : axis === 1 ? [0, 2] : [0, 1];
      // The grain follows the longer side.
      uv.push(...(o.level || size[a] >= size[b] ? [p[a], p[b]] : [p[b], p[a]]));
      tint.push(bright);
      return position.length / 3 - 1;
    };
    const face = (ids: number[]) => {
      const P = (i: number) => new Vector3(position[i * 3], position[i * 3 + 1], position[i * 3 + 2]);
      const N = new Vector3(normal[ids[0] * 3], normal[ids[0] * 3 + 1], normal[ids[0] * 3 + 2]);
      for (let k = 2; k < ids.length; k++) {
        const [a, b, c] = [ids[0], ids[k - 1], ids[k]];
        const out = P(b).sub(P(a)).cross(P(c).sub(P(a)));
        const mid = N.clone();
        for (const i of ids) mid.add(new Vector3(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]));
        index.push(...(out.dot(mid) >= 0 ? [a, b, c] : [a, c, b]));
      }
    };
    const signs = [-1, 1];
    for (let axis = 0; axis < 3; axis++) {
      const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
      for (const s of signs) {
        const corner = (a: number, b: number) => {
          const c = [0, 0, 0];
          c[axis] = s;
          c[u] = a;
          c[v] = b;
          return c;
        };
        face([corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)].map((c) => vertex(axis, c, 1)));
      }
      if (r <= 0) continue; // a plain box: 12 triangles
      // The four edges that run along `axis`: a strip between the faces of u and v.
      for (const a of signs)
        for (const b of signs) {
          const c = (t: number) => {
            const k = [0, 0, 0];
            k[axis] = t;
            k[u] = a;
            k[v] = b;
            return k;
          };
          face([vertex(u, c(-1), edge), vertex(u, c(1), edge), vertex(v, c(1), edge), vertex(v, c(-1), edge)]);
        }
    }
    if (r > 0) for (const x of signs) for (const y of signs) for (const z of signs) face([0, 1, 2].map((axis) => vertex(axis, [x, y, z], edge)));
    this.add(surface, color, matrix(at, o.rot), position, normal, uv, index, tint, o);
    return this;
  }

  /** A turned part: a profile of [radius, y] points from bottom to top, spun round y. `smooth` rounds the profile. */
  turn(surface: Surface, color: string, profile: readonly (readonly [number, number])[], at: V3, o: PartOptions & { smooth?: boolean; arc?: number } = {}): this {
    const seg = this.sides(o.seg ?? 16);
    if (this.coarse && Math.max(...profile.map((p) => p[0])) < Math.min(0.055, this.coarse * 0.6)) return this;
    const arc = o.arc ?? Math.PI * 2;
    const position: number[] = [];
    const normal: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    const slope = (i: number) => {
      const [r0, y0] = profile[i];
      const [r1, y1] = profile[i + 1];
      const l = Math.hypot(r1 - r0, y1 - y0) || 1;
      return [(y1 - y0) / l, -(r1 - r0) / l];
    };
    const widest = Math.max(...profile.map((p) => p[0]));
    let along = 0;
    for (let i = 0; i < profile.length - 1; i++) {
      const [r0, y0] = profile[i];
      const [r1, y1] = profile[i + 1];
      const flat = slope(i);
      const blend = (j: number) => {
        if (!o.smooth || j < 0 || j >= profile.length - 1) return flat;
        const other = slope(j);
        const l = Math.hypot(flat[0] + other[0], flat[1] + other[1]) || 1;
        return [(flat[0] + other[0]) / l, (flat[1] + other[1]) / l];
      };
      const n0 = blend(i - 1);
      const n1 = blend(i + 1);
      const next = along + Math.hypot(r1 - r0, y1 - y0);
      const base = position.length / 3;
      for (let k = 0; k <= seg; k++) {
        const t = (k / seg) * arc;
        const s = Math.sin(t);
        const c = Math.cos(t);
        position.push(r0 * s, y0, r0 * c, r1 * s, y1, r1 * c);
        normal.push(n0[0] * s, n0[1], n0[0] * c, n1[0] * s, n1[1], n1[0] * c);
        const u = t * widest;
        uv.push(u, along, u, next);
        if (k < seg) {
          const a = base + k * 2;
          index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        }
      }
      along = next;
    }
    this.add(surface, color, matrix(at, o.rot), position, normal, uv, index, undefined, o);
    return this;
  }

  /** A cylinder (or cone) with bevelled rims. `at` is its centre. */
  cyl(surface: Surface, color: string, top: number, bottom: number, height: number, at: V3, o: PartOptions = {}): this {
    const h = height / 2;
    const r = this.coarse ? 0 : Math.min(o.r ?? 0.006, height * 0.3, Math.max(top, bottom) * 0.3);
    const profile: [number, number][] = [];
    if (bottom > 0.0001) profile.push([0, -h], [Math.max(0, bottom - r), -h]);
    profile.push([bottom, -h + (bottom > 0.0001 ? r : 0)], [top, h - (top > 0.0001 ? r : 0)]);
    if (top > 0.0001) profile.push([Math.max(0, top - r), h], [0, h]);
    return this.turn(surface, color, profile, at, o);
  }

  /** Any three.js geometry. `metres` scales its 0–1 texture coordinates to its real size. */
  geo(surface: Surface, color: string, geometry: BufferGeometry, at: V3, o: PartOptions & { scale?: V3; metres?: readonly [number, number] } = {}): this {
    const index = geometry.index ? [...geometry.index.array] : Array.from({ length: geometry.attributes.position.count }, (_, i) => i);
    const [mu, mv] = o.metres ?? [1, 1];
    const uv = [...geometry.attributes.uv.array].map((t, i) => t * (i % 2 ? mv : mu));
    this.add(surface, color, matrix(at, o.rot, o.scale), [...geometry.attributes.position.array], [...geometry.attributes.normal.array], uv, index, undefined, o);
    geometry.dispose();
    return this;
  }

  ball(surface: Surface, color: string, radius: number, at: V3, o: PartOptions & { scale?: V3; from?: number; to?: number } = {}): this {
    if (radius < this.coarse * 0.6) return this;
    const seg = this.sides(o.seg ?? 14);
    const from = o.from ?? 0;
    return this.geo(surface, color, new SphereGeometry(radius, seg, Math.max(5, Math.round(seg * 0.7)), 0, Math.PI * 2, from, (o.to ?? Math.PI) - from), at, {
      ...o,
      metres: [radius * 6.28, radius * 3.14],
    });
  }

  ring(surface: Surface, color: string, radius: number, tube: number, at: V3, o: PartOptions & { arc?: number } = {}): this {
    return this.geo(surface, color, new TorusGeometry(radius, tube, 6, o.seg ?? 14, o.arc), at, { ...o, metres: [radius * 6.28, tube * 6.28] });
  }

  /** A cable, hose or bent rod through some points. */
  tube(surface: Surface, color: string, points: readonly V3[], radius: number, o: PartOptions & { steps?: number } = {}): this {
    if (radius < Math.min(0.03, this.coarse * 0.25)) return this;
    const curve = new CatmullRomCurve3(points.map((p) => new Vector3(...p)));
    return this.geo(surface, color, new TubeGeometry(curve, this.coarse ? points.length : (o.steps ?? points.length * 4), radius, this.coarse ? 4 : (o.seg ?? 6)), ZERO, { ...o, metres: [curve.getLength(), radius * 6.28] });
  }

  /** A flat outline (x, y points) pulled `depth` along z with bevelled edges, centred on z. */
  extrude(surface: Surface, color: string, outline: readonly (readonly [number, number])[], depth: number, at: V3, o: PartOptions = {}): this {
    const shape = new Shape();
    outline.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
    const r = this.coarse ? 0 : (o.r ?? 0.01);
    const geometry = new ExtrudeGeometry(shape, { depth: Math.max(0.001, depth - 2 * r), bevelEnabled: r > 0, bevelSize: r, bevelOffset: -r, bevelThickness: r, bevelSegments: 1, curveSegments: o.seg ?? 6 });
    geometry.translate(0, 0, -Math.max(0.001, depth - 2 * r) / 2);
    return this.geo(surface, color, geometry, at, o);
  }

  /** An arching leaf from `at`: `yaw` is where it points, `lift` how steeply it starts, `droop` how far it bends over. */
  leaf(color: string, length: number, width: number, at: V3, yaw: number, lift: number, droop: number): this {
    const rows = 4;
    const position: number[] = [];
    const normal: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    let y = 0;
    let z = 0;
    for (let i = 0; i <= rows; i++) {
      const t = i / rows;
      const a = lift - droop * t;
      const w = width * Math.sin(Math.PI * Math.min(0.98, 0.12 + t * 0.88)) * 0.5;
      const [ny, nz] = [Math.cos(a), -Math.sin(a)];
      position.push(-w, y + w * 0.35, z, 0, y, z, w, y + w * 0.35, z);
      normal.push(0.35, ny, nz, 0, ny, nz, -0.35, ny, nz);
      uv.push(0, t * length, width / 2, t * length, width, t * length);
      if (i < rows) {
        const b = i * 3;
        index.push(b, b + 3, b + 1, b + 1, b + 3, b + 4, b + 1, b + 4, b + 2, b + 2, b + 4, b + 5);
      }
      y += (Math.sin(a) * length) / rows;
      z += (Math.cos(a) * length) / rows;
    }
    this.add("leaf", color, matrix(at, [0, yaw, 0]), position, normal, uv, index);
    return this;
  }

  /** A flat rectangle: `w` across x, `h` along y, facing +z unless turned. */
  plane(surface: Surface, color: string, w: number, h: number, at: V3, o: PartOptions = {}): this {
    const [x, y] = [w / 2, h / 2];
    const uv = surface === "contact" ? [0, 0, 1, 0, 1, 1, 0, 1] : [-x, -y, x, -y, x, y, -x, y];
    this.add(surface, color, matrix(at, o.rot), [-x, -y, 0, x, -y, 0, x, y, 0, -x, y, 0], [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], uv, [0, 1, 2, 0, 2, 3], undefined, o);
    return this;
  }

  /** The dark contact shadow under something w × d on the floor. */
  shadow(w: number, d: number, x = 0, z = 0, y = 0.02): this {
    return this.plane("contact", "#000000", w * 1.45 + 0.1, d * 1.45 + 0.1, [x, y, z], { rot: [-Math.PI / 2, 0, 0] });
  }

  /** One geometry per surface. */
  build(): Model {
    return [...this.buffers].map(([surface, b]) => ({ surface, geometry: geometryOf(b) }));
  }

  /** Everything in one geometry, for instancing (world/props.ts): surfaces become numbers per vertex, no textures. */
  merged(): BufferGeometry {
    const all: Buffer = { position: [], normal: [], uv: [], color: [], pbr: [], index: [] };
    for (const b of this.buffers.values()) {
      const base = all.position.length / 3;
      for (const key of ["position", "normal", "uv", "color", "pbr"] as const) for (const x of b[key]) all[key].push(x);
      for (const i of b.index) all.index.push(base + i);
    }
    const geometry = geometryOf(all);
    geometry.deleteAttribute("uv");
    geometry.setAttribute("aPbr", new Float32BufferAttribute(all.pbr, 4));
    return geometry;
  }
}

function matrix(at: V3, rot: V3 = ZERO, scale: V3 = ONE): Matrix4 {
  return new Matrix4().compose(new Vector3(...at), new Quaternion().setFromEuler(new Euler(...rot)), new Vector3(...scale));
}

function geometryOf(b: Buffer): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(b.position, 3));
  g.setAttribute("normal", new Float32BufferAttribute(b.normal, 3));
  g.setAttribute("uv", new Float32BufferAttribute(b.uv, 2));
  g.setAttribute("color", new Float32BufferAttribute(b.color, 3));
  g.setIndex(b.index);
  g.computeBoundingSphere();
  return g;
}

const cache = new Map<string, Model>();
/** A model that is built once and shared by everything with the same key. */
export function model(key: string, draw: (b: Builder) => void, shade?: number): Model {
  const dressed = !/^(person|body|arm|leg)\b/.test(key); // people wear their own colours
  if (dressed) key = `${currentLook()}|${key}`;
  let m = cache.get(key);
  if (!m) {
    const b = new Builder(shade, undefined, 0, dressed);
    draw(b);
    cache.set(key, (m = b.build()));
  }
  return m;
}
