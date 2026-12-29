// What a craft can fly into: the buildings, big bridges and trees of one detail
// tile, kept in memory after their meshes have gone to the GPU. Built with the
// tile (detailBuild.ts, in its worker), asked by the aircraft (Detail.hitAt).
//
// Plain metres from the tile's north-west corner. Heights are above the ground
// at the building's anchor, as it's drawn (BUILDING_VS), or above the sea for
// things that stand on their own (bridges, buildings on piers).

export type Hit = 'building' | 'bridge' | 'pier' | 'tree';
/** Flags: heights from the sea; a flat top (can be landed on); a bridge; drawn exaggerated with the land, all of it (a big bridge); a pier or wharf. */
export const ABS = 1, FLAT = 2, BRIDGE = 4, TALLER = 8, PIER = 16;

export type SolidsInput = {
  /** w, h: the tile (m) */
  w: number; h: number;
  solids: { ring: { x: number; z: number }[]; bottom: number; top: number; ground: number; ax: number; az: number; flags: number }[];
  /** per tree: x, z, ground, height, crown width factor, 1 for a conifer */
  trees: number[];
};
export type Solids = {
  w: number; h: number;
  /** per solid: bottom, top, ground, anchor x, anchor z, flags, first corner, corners */
  rec: Float32Array; pts: Float32Array; trees: Float32Array;
  /** what's in each of N × N cells: solids, then trees (numbered on from them) */
  start: Uint32Array; items: Uint32Array;
};
const N = 48, REC = 8, TREE = 6;
/** Crowns are ragged: only this much of one counts. */
const CROWN = 0.85;

const cell = (v: number, size: number) => Math.min(N - 1, Math.max(0, Math.floor((v / size) * N)));

export function packSolids({ w, h, solids, trees }: SolidsInput): Solids | null {
  const nt = trees.length / TREE, ns = solids.length;
  if (!ns && !nt) return null;
  const rec = new Float32Array(ns * REC), pts = new Float32Array(solids.reduce((n, s) => n + s.ring.length, 0) * 2);
  const boxes = new Float32Array((ns + nt) * 4);
  let at = 0;
  solids.forEach((s, i) => {
    rec.set([s.bottom, s.top, s.ground, s.ax, s.az, s.flags, at, s.ring.length], i * REC);
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const p of s.ring) {
      pts[at * 2] = p.x; pts[at++ * 2 + 1] = p.z;
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z);
    }
    boxes.set([x0, z0, x1, z1], i * 4);
  });
  for (let i = 0; i < nt; i++) {
    const x = trees[i * TREE], z = trees[i * TREE + 1], r = 0.4 * trees[i * TREE + 3] * trees[i * TREE + 4];
    boxes.set([x - r, z - r, x + r, z + r], (ns + i) * 4);
  }
  // Counted, then filled. (Past the tile's edge goes in the edge cells, as do questions from there.)
  const each = (f: (c: number, i: number) => void) => {
    for (let i = 0; i < ns + nt; i++)
      for (let j = cell(boxes[i * 4 + 1], h); j <= cell(boxes[i * 4 + 3], h); j++)
        for (let k = cell(boxes[i * 4], w); k <= cell(boxes[i * 4 + 2], w); k++) f(j * N + k, i);
  };
  const start = new Uint32Array(N * N + 1);
  each((c) => { start[c + 1]++; });
  for (let c = 0; c < N * N; c++) start[c + 1] += start[c];
  const items = new Uint32Array(start[N * N]), next = start.slice();
  each((c, i) => { items[next[c]++] = i; });
  return { w, h, rec, pts, trees: new Float32Array(trees), start, items };
}

function inRing(s: Solids, first: number, n: number, x: number, z: number) {
  const p = s.pts;
  let c = false;
  for (let i = first, j = first + n - 1; i < first + n; j = i++) {
    const ax = p[i * 2], az = p[i * 2 + 1], bx = p[j * 2], bz = p[j * 2 + 1];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) c = !c;
  }
  return c;
}

/** The ground as drawn now (m, before exaggeration) at a point of the tile; null: as it was when built. */
export type GroundAt = (x: number, z: number) => number | null;

const baseOf = (s: Solids, o: number, ground: GroundAt, exag: number) =>
  (s.rec[o + 5] & ABS ? s.rec[o + 2] : ground(s.rec[o + 3], s.rec[o + 4]) ?? s.rec[o + 2]) * exag;

/** What's at a point of the tile (y as drawn), if anything. trees: whether trees count. */
export function hitSolids(s: Solids, x: number, y: number, z: number, ground: GroundAt, exag: number, trees = true): Hit | null {
  const c = cell(z, s.h) * N + cell(x, s.w), ns = s.rec.length / REC;
  for (let k = s.start[c]; k < s.start[c + 1]; k++) {
    const i = s.items[k];
    if (i < ns) {
      const o = i * REC, r = s.rec;
      if (!inRing(s, r[o + 6], r[o + 7], x, z)) continue;
      // (A big bridge is drawn exaggerated with the land, all of it; a building or a road's deck only up to its foot.)
      const up = y - baseOf(s, o, ground, exag), k = r[o + 5] & TALLER ? exag : 1;
      if (up > r[o] * k && up < r[o + 1] * k - 0.3) return r[o + 5] & BRIDGE ? 'bridge' : r[o + 5] & PIER ? 'pier' : 'building';
    } else if (trees) {
      // The crowns drawn (detail.ts shapes): a cone, or a ball on its trunk.
      const o = (i - ns) * TREE, t = s.trees, tall = t[o + 3], wide = tall * t[o + 4] * CROWN;
      const d = Math.hypot(x - t[o], z - t[o + 1]);
      if (d > 0.4 * wide) continue;
      const up = (y - (ground(t[o], t[o + 1]) ?? t[o + 2]) * exag + 0.5) / tall;
      if (t[o + 5] ? up > 0.2 && d < 0.4 * wide * (1.05 - up) : (d / (0.38 * wide)) ** 2 + ((up - 0.6) / 0.28) ** 2 < 1) return 'tree';
    }
  }
  return null;
}

/** The highest flat roof at a point that isn't above y (as drawn), if any: something to land on. */
export function roofOf(s: Solids, x: number, z: number, y: number, ground: GroundAt, exag: number): number | null {
  const c = cell(z, s.h) * N + cell(x, s.w), ns = s.rec.length / REC;
  let best: number | null = null;
  for (let k = s.start[c]; k < s.start[c + 1]; k++) {
    const i = s.items[k], o = i * REC;
    if (i >= ns || !(s.rec[o + 5] & FLAT) || !inRing(s, s.rec[o + 6], s.rec[o + 7], x, z)) continue;
    const top = baseOf(s, o, ground, exag) + s.rec[o + 1];
    if (top <= y && top > (best ?? -Infinity)) best = top;
  }
  return best;
}

/** A tree's trunk within r metres of a point of the tile (hitSolids asks about crowns). */
export function trunkAt(s: Solids, x: number, z: number, r: number): { x: number; z: number } | null {
  const c = cell(z, s.h) * N + cell(x, s.w), ns = s.rec.length / REC;
  for (let k = s.start[c]; k < s.start[c + 1]; k++) {
    const o = (s.items[k] - ns) * TREE;
    if (o >= 0 && Math.hypot(x - s.trees[o], z - s.trees[o + 1]) < r) return { x: s.trees[o], z: s.trees[o + 1] };
  }
  return null;
}
