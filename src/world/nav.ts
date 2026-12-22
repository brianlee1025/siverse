// GTA round (2026-11-29): the GPS route, as pure maths. No React, no three. Lazy chunks only (MapHud).
//
// The street grid is a graph: a node at every crossing of an avenue and a street (8 × 14 today), an edge along
// each road between neighbouring crossings. A start or goal point is snapped onto the nearest road centre line
// and joined to the two crossings at the ends of that road segment, then A* (a Manhattan-distance heuristic,
// exact on a grid) finds the shortest way. One-way rules are ignored on purpose: the route is a guide for
// walking as well as driving, and the arcade car may drive against the flow. 112 nodes: well under 0.1 ms.

import type { CityGrid } from "./cityGrid";

type P = [number, number];

interface Snap {
  p: P; // the point on the road's centre line
  ends: { node: number; cost: number }[]; // the segment's two crossings
}

function graph(grid: CityGrid) {
  const xs = grid.roads.avenues.map((a) => (a.x0 + a.x1) / 2);
  const zs = grid.roads.streets.map((s) => (s.z0 + s.z1) / 2);
  return { xs, zs, id: (i: number, j: number) => j * xs.length + i, n: xs.length * zs.length };
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** The nearest road centre line: along an avenue (x fixed) or a street (z fixed). */
function snap(g: ReturnType<typeof graph>, x: number, z: number): Snap {
  const { xs, zs, id } = g;
  const px = clamp(x, xs[0], xs[xs.length - 1]);
  const pz = clamp(z, zs[0], zs[zs.length - 1]);
  const nearest = (list: number[], v: number) => list.reduce((best, c, k) => (Math.abs(c - v) < Math.abs(list[best] - v) ? k : best), 0);
  const ai = nearest(xs, px);
  const sj = nearest(zs, pz);
  const span = (list: number[], v: number) => {
    let k = 0;
    while (k < list.length - 2 && list[k + 1] < v) k++;
    return k;
  };
  if (Math.abs(xs[ai] - px) <= Math.abs(zs[sj] - pz)) {
    // On avenue ai, between streets j and j + 1.
    const j = span(zs, pz);
    return { p: [xs[ai], pz], ends: [{ node: id(ai, j), cost: pz - zs[j] }, { node: id(ai, j + 1), cost: zs[j + 1] - pz }] };
  }
  const i = span(xs, px);
  return { p: [px, zs[sj]], ends: [{ node: id(i, sj), cost: px - xs[i] }, { node: id(i + 1, sj), cost: xs[i + 1] - px }] };
}

/** The nearest point on a road (for a waypoint clicked on a roof). */
export function snapToRoad(grid: CityGrid, x: number, z: number): P {
  return snap(graph(grid), x, z).p;
}

/** The route from `from` to `to`, as world points (from, onto the road, crossings…, off the road, to). */
export function routeTo(grid: CityGrid, from: P, to: P): P[] {
  const g = graph(grid);
  const { xs, zs } = g;
  const nodeP = (k: number): P => [xs[k % xs.length], zs[Math.floor(k / xs.length)]];
  const a = snap(g, from[0], from[1]);
  const b = snap(g, to[0], to[1]);
  // The same segment (both ends shared): straight along it.
  if (a.ends[0].node === b.ends[0].node && a.ends[1].node === b.ends[1].node) return [from, a.p, b.p, to];

  const N = g.n;
  const dist = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const done = new Uint8Array(N);
  const goalCost = new Float64Array(N).fill(Infinity);
  for (const e of b.ends) goalCost[e.node] = e.cost;
  const h = (k: number) => {
    const [x, z] = nodeP(k);
    return Math.abs(x - b.p[0]) + Math.abs(z - b.p[1]);
  };
  for (const e of a.ends) dist[e.node] = e.cost;
  let best = Infinity;
  let bestNode = -1;
  for (;;) {
    // A*: the open node with the lowest g + h (a linear scan: 112 nodes).
    let k = -1;
    let f = Infinity;
    for (let q = 0; q < N; q++) {
      if (done[q] || dist[q] === Infinity) continue;
      const fq = dist[q] + h(q);
      if (fq < f) {
        f = fq;
        k = q;
      }
    }
    if (k < 0 || f >= best) break;
    done[k] = 1;
    if (dist[k] + goalCost[k] < best) {
      best = dist[k] + goalCost[k];
      bestNode = k;
    }
    const i = k % xs.length;
    const j = Math.floor(k / xs.length);
    const near: [number, number][] = [];
    if (i > 0) near.push([k - 1, xs[i] - xs[i - 1]]);
    if (i < xs.length - 1) near.push([k + 1, xs[i + 1] - xs[i]]);
    if (j > 0) near.push([k - xs.length, zs[j] - zs[j - 1]]);
    if (j < zs.length - 1) near.push([k + xs.length, zs[j + 1] - zs[j]]);
    for (const [q, c] of near) {
      if (done[q] || dist[k] + c >= dist[q]) continue;
      dist[q] = dist[k] + c;
      prev[q] = k;
    }
  }
  if (bestNode < 0) return [from, to];
  const path: P[] = [];
  for (let k = bestNode; k >= 0; k = prev[k]) path.push(nodeP(k));
  path.reverse();
  return [from, a.p, ...path, b.p, to];
}

/** Length of a polyline, in metres. */
export const pathLength = (p: P[]) => p.reduce((n, q, k) => (k ? n + Math.hypot(q[0] - p[k - 1][0], q[1] - p[k - 1][1]) : 0), 0);

const ON_ROUTE = 14; // m from its line: half an avenue
const WORTH_IT = 10; // m shorter before the directions change

/**
 * `fresh`, or what's left of `old` if you're still on it and it's about as short. A street grid has many routes of
 * the same length, and picking again at every step would change the directions in the middle of a turn.
 */
export function stickTo(old: P[], fresh: P[]): P[] {
  const [x, z] = fresh[0];
  let near = ON_ROUTE;
  let kept: P[] | null = null;
  for (let k = 1; k < old.length - 2; k++) {
    const [ax, az] = old[k];
    const [dx, dz] = [old[k + 1][0] - ax, old[k + 1][1] - az];
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    const on: P = [ax + t * dx, az + t * dz];
    const far = Math.hypot(x - on[0], z - on[1]);
    if (far <= near) {
      near = far;
      kept = [fresh[0], on, ...old.slice(k + 1)];
    }
  }
  return kept && pathLength(kept) < pathLength(fresh) + WORTH_IT ? kept : fresh;
}

/** The first real corner ahead on a route: how far, which way, and a point on the road it leads onto. */
export function nextTurn(route: P[]): { metres: number; right: boolean; onto: P } | null {
  // The first leg only joins the road's centre line, so directions start at its end.
  const p = route.slice(1).filter((q, k, all) => !k || Math.hypot(q[0] - all[k - 1][0], q[1] - all[k - 1][1]) > 0.5);
  let metres = 0;
  for (let k = 1; k < p.length - 1; k++) {
    const [ax, az] = [p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]];
    const [bx, bz] = [p[k + 1][0] - p[k][0], p[k + 1][1] - p[k][1]];
    metres += Math.hypot(ax, az);
    const cross = ax * bz - az * bx; // z points south, so positive is clockwise: a right turn
    if (Math.abs(cross) > 0.5 * Math.hypot(ax, az) * Math.hypot(bx, bz)) return { metres, right: cross > 0, onto: [p[k][0] + bx / 2, p[k][1] + bz / 2] };
  }
  return null;
}
