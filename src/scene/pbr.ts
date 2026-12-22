import {
  CanvasTexture,
  DoubleSide,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  type Material,
} from "three";

// Every surface in the scene, as procedural PBR textures: an albedo, a roughness and a bump map drawn pixel by
// pixel into small canvases (no image files). The albedo is close to white, so a part's own colour tints it and
// one set serves every colour. Made on first use, then shared by every model: a hundred desks, one wood.
//
// Texture coordinates are in metres (scene/builder.ts writes them that way), so grain and bricks keep their real size.

/** One texel: albedo (a grey, or r, g, b), roughness, height. All 0–1. */
type Texel = [albedo: number | [number, number, number], roughness: number, height: number];

function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** Value noise with fx × fy cells over the 0–1 square, wrapping at the edges, so the texture tiles. */
function noise(u: number, v: number, fx: number, fy: number, seed: number): number {
  const x = u * fx;
  const y = v * fy;
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const sx = (x - xi) * (x - xi) * (3 - 2 * (x - xi));
  const sy = (y - yi) * (y - yi) * (3 - 2 * (y - yi));
  const x0 = ((xi % fx) + fx) % fx;
  const y0 = ((yi % fy) + fy) % fy;
  const x1 = (x0 + 1) % fx;
  const y1 = (y0 + 1) % fy;
  const a = hash(x0, y0, seed) + (hash(x1, y0, seed) - hash(x0, y0, seed)) * sx;
  const b = hash(x0, y1, seed) + (hash(x1, y1, seed) - hash(x0, y1, seed)) * sx;
  return a + (b - a) * sy;
}
function fbm(u: number, v: number, fx: number, fy: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * noise(u, v, fx << o, fy << o, seed + o * 17);
    total += amp;
    amp *= 0.5;
  }
  return sum / total;
}
/** Distance to the nearest of n × n scattered points (tiling), about 0–1: pebbles, leather, crowded pile. */
function cells(u: number, v: number, n: number, seed: number): number {
  const x = u * n;
  const y = v * n;
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  let best = 9;
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) {
      const cx = (((xi + i) % n) + n) % n;
      const cy = (((yi + j) % n) + n) % n;
      const dx = xi + i + hash(cx, cy, seed) - x;
      const dy = yi + j + hash(cx, cy, seed + 1) - y;
      best = Math.min(best, dx * dx + dy * dy);
    }
  return Math.min(1, Math.sqrt(best));
}
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const step = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

interface Recipe {
  metres: number; // how much of the world one tile covers
  size?: number;
  bump: number;
  metalness?: number;
  texel: (u: number, v: number) => Texel;
}

const RECIPES = {
  /** Straight-grained wood, the grain along u. */
  wood: {
    metres: 1.1,
    bump: 1.2,
    texel: (u, v) => {
      const warp = fbm(u, v, 2, 5, 3, 3) * 1.5;
      const ring = 0.5 + 0.5 * Math.sin((v * 11 + warp) * Math.PI * 2);
      const fibre = noise(u, v, 6, 128, 9);
      const pore = step(0.78, 0.95, noise(u, v, 20, 128, 21));
      return [mix(0.7, 1, 0.55 * ring + 0.45 * fibre) * (1 - 0.25 * pore), 0.42 + 0.22 * fibre + 0.2 * pore, 0.6 * fibre + 0.25 * ring - 0.5 * pore];
    },
  },
  /** Brushed metal: fine streaks along u, a few scratches, duller worn patches. */
  metal: {
    metres: 0.6,
    bump: 0.35,
    metalness: 0.88,
    texel: (u, v) => {
      const streak = 0.6 * noise(u, v, 3, 128, 5) + 0.4 * noise(u, v, 9, 128, 6);
      const wear = step(0.55, 0.8, fbm(u, v, 5, 5, 4, 8));
      const scratch = step(0.965, 0.99, noise(u, v, 4, 90, 13));
      return [mix(0.8, 1, streak) * (1 - 0.18 * wear) + 0.1 * scratch, 0.26 + 0.2 * streak + 0.24 * wear, streak - 0.6 * scratch];
    },
  },
  /** Powder-coated steel: an orange-peel skin with handling marks. */
  paint: {
    metres: 0.5,
    bump: 0.35,
    metalness: 0.2,
    texel: (u, v) => {
      const peel = fbm(u, v, 40, 40, 2, 31);
      const smudge = fbm(u, v, 4, 4, 3, 33);
      return [0.92 + 0.08 * smudge, 0.36 + 0.2 * smudge + 0.08 * peel, peel];
    },
  },
  plastic: {
    metres: 0.4,
    bump: 0.3,
    texel: (u, v) => {
      const grain = cells(u, v, 48, 41);
      const smudge = fbm(u, v, 3, 3, 3, 43);
      return [0.93 + 0.07 * smudge, 0.42 + 0.22 * smudge, grain];
    },
  },
  /** A plain weave: threads over and under. */
  fabric: {
    metres: 0.16,
    bump: 1.3,
    texel: (u, v) => {
      const n = 24;
      const x = u * n;
      const y = v * n;
      const over = (Math.floor(x) + Math.floor(y)) % 2 === 0;
      const fx = Math.sin((x % 1) * Math.PI);
      const fy = Math.sin((y % 1) * Math.PI);
      const h = over ? fx * (0.55 + 0.45 * fy) : fy * (0.55 + 0.45 * fx);
      const slub = noise(u, v, 6, 24, 51);
      return [0.7 + 0.22 * h + 0.08 * slub, 0.84 + 0.1 * (1 - h), h];
    },
  },
  leather: {
    metres: 0.14,
    bump: 0.9,
    texel: (u, v) => {
      const c = cells(u, v, 26, 61);
      const crease = step(0.5, 0.75, c);
      const age = fbm(u, v, 4, 4, 3, 63);
      return [0.86 + 0.14 * age - 0.14 * crease, 0.4 + 0.2 * age + 0.2 * crease, 1 - c];
    },
  },
  concrete: {
    metres: 2.4,
    bump: 1.1,
    texel: (u, v) => {
      const stain = fbm(u, v, 3, 3, 5, 71);
      const grit = noise(u, v, 128, 128, 73);
      const pit = step(0.84, 0.95, noise(u, v, 60, 60, 75));
      return [mix(0.74, 1, stain) * (0.93 + 0.07 * grit) * (1 - 0.3 * pit), 0.76 + 0.14 * grit, 0.5 * grit + 0.4 * stain - 0.7 * pit];
    },
  },
  /** Rolled wall paint. */
  plaster: {
    metres: 1.6,
    bump: 0.5,
    texel: (u, v) => {
      const roller = fbm(u, v, 64, 64, 2, 81);
      const broad = fbm(u, v, 3, 3, 3, 83);
      return [0.95 + 0.05 * broad, 0.8 + 0.1 * roller, roller];
    },
  },
  /** Running bond, 0.2 × 0.08 m bricks with raked mortar. */
  brick: {
    metres: 0.8,
    bump: 2.4,
    texel: (u, v) => {
      const rows = 10;
      const cols = 4;
      const row = Math.floor(v * rows);
      const x = u * cols + (row % 2) * 0.5;
      const col = Math.floor(x) % cols;
      const ex = Math.min(x % 1, 1 - (x % 1)) * 0.2;
      const ey = Math.min((v * rows) % 1, 1 - ((v * rows) % 1)) * 0.08;
      const face = step(0.003, 0.0085, Math.min(ex, ey));
      const tone = 0.68 + 0.32 * hash(col, row, 91);
      const grit = noise(u, v, 110, 110, 93);
      const soot = fbm(u, v, 4, 4, 3, 95);
      const k = tone * (0.86 + 0.14 * grit) * (0.88 + 0.12 * soot);
      const m = 0.8 + 0.15 * grit;
      return [[mix(m, k, face), mix(m, k * 0.97, face), mix(m, k * 0.94, face)], mix(0.94, 0.72 + 0.16 * grit, face), face * (0.75 + 0.25 * grit)];
    },
  },
  /** Honed stone with soft veins. */
  stone: {
    metres: 1.8,
    bump: 0.4,
    texel: (u, v) => {
      const cloud = fbm(u, v, 3, 3, 5, 101);
      const vein = 1 - step(0, 0.045, Math.abs(fbm(u, v, 2, 4, 5, 103) - 0.5));
      return [mix(0.82, 1, cloud) - 0.16 * vein, 0.3 + 0.25 * cloud, cloud];
    },
  },
  /** Glazed 0.1 m wall tiles, matt grout. */
  tile: {
    metres: 0.4,
    bump: 1.6,
    texel: (u, v) => {
      const x = (u * 4) % 1;
      const y = (v * 4) % 1;
      const face = step(0.02, 0.06, Math.min(x, 1 - x, y, 1 - y));
      const tone = 0.93 + 0.07 * hash(Math.floor(u * 4), Math.floor(v * 4), 111);
      return [mix(0.66, tone, face), mix(0.9, 0.2, face), face];
    },
  },
  leaf: {
    metres: 0.3,
    bump: 0.7,
    texel: (u, v) => {
      const mottled = fbm(u, v, 6, 6, 4, 121);
      return [[0.72 + 0.28 * mottled, 0.78 + 0.22 * mottled, 0.68 + 0.2 * mottled], 0.42 + 0.3 * mottled, mottled];
    },
  },
  soil: {
    metres: 0.35,
    bump: 2,
    texel: (u, v) => {
      const c = cells(u, v, 20, 131);
      return [0.6 + 0.4 * (1 - c), 0.95, 1 - c];
    },
  },
  paper: {
    metres: 0.3,
    bump: 0.2,
    texel: (u, v) => {
      const fibre = noise(u, v, 90, 90, 141);
      return [0.95 + 0.05 * fibre, 0.82, fibre];
    },
  },
  skin: {
    metres: 0.25,
    bump: 0.25,
    texel: (u, v) => {
      const blush = fbm(u, v, 4, 4, 3, 151);
      const pore = cells(u, v, 50, 153);
      return [[0.95 + 0.05 * blush, 0.9 + 0.08 * blush, 0.88 + 0.08 * blush], 0.5 + 0.14 * blush, pore];
    },
  },
  /** Strands along v. */
  hair: {
    metres: 0.2,
    bump: 1.4,
    texel: (u, v) => {
      const strand = 0.6 * noise(u, v, 90, 3, 161) + 0.4 * noise(u, v, 40, 2, 163);
      return [0.55 + 0.45 * strand, 0.36 + 0.3 * strand, strand];
    },
  },
  rubber: {
    metres: 0.3,
    bump: 0.5,
    texel: (u, v) => {
      const n = noise(u, v, 80, 80, 171);
      return [0.86 + 0.14 * n, 0.82 + 0.08 * n, n];
    },
  },
  ceramic: {
    metres: 0.5,
    bump: 0.08,
    texel: (u, v) => {
      const n = fbm(u, v, 6, 6, 3, 181);
      return [0.97 + 0.03 * n, 0.2 + 0.08 * n, n];
    },
  },
  /** Loop-pile carpet: rugs and mats. */
  carpet: {
    metres: 0.7,
    bump: 1.6,
    texel: (u, v) => {
      const c = cells(u, v, 64, 191);
      const wear = fbm(u, v, 3, 3, 3, 193);
      return [0.74 + 0.2 * (1 - c) + 0.06 * wear, 0.9, 1 - c];
    },
  },
  asphalt: {
    metres: 5,
    size: 512,
    bump: 1.3,
    texel: (u, v) => {
      const stone = cells(u, v, 110, 201);
      const grit = noise(u, v, 256, 256, 203);
      const tar = fbm(u, v, 24, 24, 3, 207);
      // Broad patches and cracks are the road's own (world/cityShader.ts): here they would repeat every 5 m.
      return [(0.66 + 0.4 * (1 - stone)) * (0.9 + 0.1 * tar) * (0.88 + 0.12 * grit), 0.94 - 0.14 * stone, 0.8 * (1 - stone)];
    },
  },
  /** The office floor: 0.5 m light oak boards with staggered joints, in their own colours. */
  planks: {
    metres: 4,
    size: 512,
    bump: 1.3,
    texel: (u, v) => {
      const rows = 8;
      const row = Math.floor(v * rows);
      const x = u * 2 + ((row * 97) % 5) * 0.2;
      const board = Math.floor(x) % 2;
      const tone = hash(board, row, 221);
      const warp = fbm(u, v, 3, 16, 3, 223 + board) * 1.4;
      const ring = 0.5 + 0.5 * Math.sin((v * rows * 3 + warp * 2 + tone * 6) * Math.PI * 2);
      const fibre = noise(u, v, 14, 256, 225);
      const fy = (v * rows) % 1;
      const fx = x % 1;
      const seam = 1 - step(0.004, 0.02, Math.min(fy, 1 - fy, (Math.min(fx, 1 - fx) * 2) / 0.5));
      const k = (0.84 + 0.12 * tone) * mix(0.88, 1.04, 0.5 * ring + 0.5 * fibre) * (1 - 0.5 * seam);
      return [[0.885 * k, 0.785 * k, 0.64 * k], 0.38 + 0.2 * fibre + 0.35 * seam, 0.5 * fibre + 0.1 * ring + 0.3 - 0.9 * seam];
    },
  },
  /** Codex's office floor (look.ts): power-floated concrete, sawn into 3 m bays. */
  screed: {
    metres: 6,
    size: 512,
    bump: 0.25,
    texel: (u, v) => {
      const x = (u * 2) % 1;
      const y = (v * 2) % 1;
      const cut = 1 - step(0.001, 0.0035, Math.min(x, 1 - x, y, 1 - y));
      const cloud = fbm(u, v, 6, 6, 5, 241);
      const grain = noise(u, v, 256, 256, 243);
      const tone = 0.97 + 0.03 * hash(Math.floor(u * 2), Math.floor(v * 2), 245);
      return [tone * mix(0.9, 1, cloud) * (0.97 + 0.03 * grain) * (1 - 0.4 * cut), 0.34 + 0.16 * cloud + 0.4 * cut, 0.5 + 0.1 * grain - 0.5 * cut];
    },
  },
  /** Cast sidewalk slabs, 1.5 m, tooled joints and gum spots. */
  pavers: {
    metres: 3,
    size: 512,
    bump: 1.6,
    texel: (u, v) => {
      const x = (u * 2) % 1;
      const y = (v * 2) % 1;
      const face = step(0.004, 0.016, Math.min(x, 1 - x, y, 1 - y));
      const tone = 0.9 + 0.1 * hash(Math.floor(u * 2), Math.floor(v * 2), 231);
      const stain = fbm(u, v, 5, 5, 4, 233);
      const grit = noise(u, v, 200, 200, 235);
      const gum = 1 - step(0.02, 0.045, cells(u, v, 7, 237));
      const k = tone * mix(0.8, 1, stain) * (0.92 + 0.08 * grit) * (1 - 0.25 * gum);
      return [[mix(0.5, 0.86 * k, face), mix(0.47, 0.83 * k, face), mix(0.43, 0.775 * k, face)], 0.8 + 0.12 * grit, face * (0.7 + 0.3 * grit)];
    },
  },
} satisfies Record<string, Recipe>;

export type Textured = keyof typeof RECIPES;
/** Textured surfaces, plus clear glass, a tinted water bottle and the soft shadow under things. */
export type Surface = Textured | "glass" | "bottle" | "contact";

export interface PbrMaps {
  map: CanvasTexture;
  roughnessMap: CanvasTexture;
  bumpMap: CanvasTexture;
}

const mapCache = new Map<Textured, PbrMaps>();
/** The helper: a surface's albedo, roughness and bump maps, drawn once. They repeat every `metres`. */
export function pbrMaps(kind: Textured): PbrMaps {
  const known = mapCache.get(kind);
  if (known) return known;
  const recipe: Recipe = RECIPES[kind];
  const size = recipe.size ?? 256;
  const layers = [0, 1, 2].map(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const g = canvas.getContext("2d")!;
    return { canvas, g, image: g.createImageData(size, size) };
  });
  const [albedo, rough, bump] = layers.map((l) => l.image.data);
  for (let y = 0, i = 0; y < size; y++)
    for (let x = 0; x < size; x++, i += 4) {
      const [a, r, h] = recipe.texel(x / size, y / size);
      const [cr, cg, cb] = typeof a === "number" ? [a, a, a] : a;
      albedo[i] = cr * 255;
      albedo[i + 1] = cg * 255;
      albedo[i + 2] = cb * 255;
      rough[i] = rough[i + 1] = rough[i + 2] = r * 255;
      bump[i] = bump[i + 1] = bump[i + 2] = h * 255;
      albedo[i + 3] = rough[i + 3] = bump[i + 3] = 255;
    }
  const [map, roughnessMap, bumpMap] = layers.map((l, k) => {
    l.g.putImageData(l.image, 0, 0);
    const tex = new CanvasTexture(l.canvas);
    tex.wrapS = tex.wrapT = RepeatWrapping;
    tex.repeat.setScalar(1 / recipe.metres);
    tex.colorSpace = k === 0 ? SRGBColorSpace : NoColorSpace;
    tex.anisotropy = 8;
    return tex;
  });
  const maps = { map, roughnessMap, bumpMap };
  mapCache.set(kind, maps);
  return maps;
}

/** A soft rounded-rectangle shadow: the dark contact under anything that stands on a floor. */
let contactTexture: CanvasTexture | null = null;
function contactMap(): CanvasTexture {
  if (contactTexture) return contactTexture;
  const size = 96;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d")!;
  const image = g.createImageData(size, size);
  for (let y = 0, i = 0; y < size; y++)
    for (let x = 0; x < size; x++, i += 4) {
      const dx = Math.max(0, Math.abs((x + 0.5) / size - 0.5) - 0.24) / 0.26;
      const dy = Math.max(0, Math.abs((y + 0.5) / size - 0.5) - 0.24) / 0.26;
      const d = Math.min(1, Math.hypot(dx, dy));
      image.data[i + 3] = 255 * (1 - d) ** 2 * (1 + 2 * d);
    }
  g.putImageData(image, 0, 0);
  contactTexture = new CanvasTexture(canvas);
  return contactTexture;
}

/** A material of one surface in one colour, for the few meshes that aren't built by builder.ts. The caller owns it. */
export function pbrMaterial(kind: Textured, color = "#ffffff"): MeshStandardMaterial {
  const recipe: Recipe = RECIPES[kind];
  return new MeshStandardMaterial({ ...pbrMaps(kind), color, bumpScale: recipe.bump, roughness: 1, metalness: recipe.metalness ?? 0 });
}

const materials = new Map<Surface, Material>();
/** The shared material of a surface. Parts carry their colour per vertex (builder.ts), so there is one per surface. */
export function surfaceMaterial(kind: Surface): Material {
  const known = materials.get(kind);
  if (known) return known;
  let material: Material;
  if (kind === "contact") {
    material = new MeshBasicMaterial({ color: "#1a120c", map: contactMap(), transparent: true, opacity: 0.5, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  } else if (kind === "glass") {
    material = new MeshPhysicalMaterial({ vertexColors: true, transparent: true, opacity: 0.22, roughness: 0.06, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.05, depthWrite: false });
  } else if (kind === "bottle") {
    material = new MeshPhysicalMaterial({ vertexColors: true, transparent: true, opacity: 0.55, roughness: 0.12, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.08 });
  } else if (kind === "ceramic") {
    const recipe: Recipe = RECIPES.ceramic;
    material = new MeshPhysicalMaterial({ ...pbrMaps(kind), vertexColors: true, bumpScale: recipe.bump, roughness: 1, clearcoat: 0.7, clearcoatRoughness: 0.12 });
  } else {
    const m = pbrMaterial(kind);
    m.vertexColors = true;
    if (kind === "leaf") m.side = DoubleSide;
    material = m;
  }
  materials.set(kind, material);
  return material;
}

/** Roughness and metalness of a surface as two numbers, for the city's props (one material for everything, world/props.ts). */
export const FLAT: Record<Surface, [roughness: number, metalness: number]> = {
  wood: [0.6, 0],
  metal: [0.34, 0.85],
  paint: [0.45, 0.2],
  plastic: [0.5, 0],
  fabric: [0.9, 0],
  leather: [0.55, 0],
  concrete: [0.85, 0],
  plaster: [0.88, 0],
  brick: [0.85, 0],
  stone: [0.5, 0],
  tile: [0.25, 0],
  leaf: [0.6, 0],
  soil: [0.9, 0],
  paper: [0.85, 0],
  skin: [0.55, 0],
  hair: [0.5, 0],
  rubber: [0.86, 0],
  ceramic: [0.22, 0],
  carpet: [0.9, 0],
  asphalt: [0.9, 0],
  planks: [0.5, 0],
  screed: [0.4, 0],
  pavers: [0.85, 0],
  glass: [0.2, 0.3],
  bottle: [0.2, 0],
  contact: [0.9, 0],
};
