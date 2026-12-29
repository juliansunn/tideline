// "What road am I on?" for the car (groundRide.ts): the traffic layer's packed
// roads (detailBuild.ts roadsOf), put in a grid so a point can be asked about
// every step. Bridges carry their deck's height, so they can be driven over.

import { ROAD_HEAD } from './detailBuild';

export type RoadTileIn = { key: string; roads: Float32Array; ox: number; oz: number; kx: number; kz: number };
/** d: from the centre line (m); half: half the road's width; x, z: the nearest point on it; hx, hz: along it;
 *  oneway: 0, or 1 / -1 along or against hx, hz; deck: a bridge's height there (m), else null. */
export type RoadHit = { d: number; half: number; cls: number; x: number; z: number; hx: number; hz: number; oneway: number; deck: number | null };

const CELL = 48;
/** x0, y0, z0, x1, y1, z1, half width, class, one-way, bridge */
const SEG = 10;
type Grid = { roads: Float32Array; segs: number[]; cells: Map<number, number[]> };
const cellKey = (i: number, j: number) => i * 4096 + j;

function grid(a: Float32Array): Grid {
  const segs: number[] = [], cells = new Map<number, number[]>();
  for (let i = 0; i < a.length;) {
    const n = a[i], cls = a[i + 1], oneway = a[i + 2], w = a[i + 3], bridge = a[i + 4], o = i + ROAD_HEAD;
    i = o + n * 3;
    for (let k = 0; k + 1 < n; k++) {
      const s = segs.length / SEG, p = o + k * 3;
      const x0 = a[p], z0 = a[p + 2], x1 = a[p + 3], z1 = a[p + 5];
      if (x0 === x1 && z0 === z1) continue;
      segs.push(x0, a[p + 1], z0, x1, a[p + 4], z1, w / 2, cls, oneway, bridge);
      for (let cx = Math.floor(Math.min(x0, x1) / CELL); cx <= Math.floor(Math.max(x0, x1) / CELL); cx++)
        for (let cz = Math.floor(Math.min(z0, z1) / CELL); cz <= Math.floor(Math.max(z0, z1) / CELL); cz++) {
          const key = cellKey(cx, cz), c = cells.get(key);
          if (c) c.push(s); else cells.set(key, [s]);
        }
    }
  }
  return { roads: a, segs, cells };
}

export class RoadIndex {
  private grids = new Map<string, Grid>();
  private tiles: RoadTileIn[] = [];

  /** The tiles loaded now. Indexed once each (roadTiles hands out the same array while a tile lives). */
  set(tiles: RoadTileIn[]) {
    this.tiles = tiles;
    const seen = new Set<string>();
    for (const t of tiles) {
      seen.add(t.key);
      if (this.grids.get(t.key)?.roads !== t.roads) this.grids.set(t.key, grid(t.roads));
    }
    for (const k of this.grids.keys()) if (!seen.has(k)) this.grids.delete(k);
  }

  /** Each piece of road that may come within r metres of a local point (some twice): its ends, half width, and whether it's a bridge. */
  pieces(x: number, z: number, r: number, each: (x0: number, z0: number, x1: number, z1: number, half: number, bridge: boolean) => void) {
    for (const t of this.tiles) {
      const g = this.grids.get(t.key);
      if (!g) continue;
      const px = (x - t.ox) / t.kx, pz = (z - t.oz) / t.kz, S = g.segs;
      for (let cx = Math.floor((px - r) / CELL); cx <= Math.floor((px + r) / CELL); cx++)
        for (let cz = Math.floor((pz - r) / CELL); cz <= Math.floor((pz + r) / CELL); cz++)
          for (const s of g.cells.get(cellKey(cx, cz)) ?? []) {
            const o = s * SEG;
            each(t.ox + S[o] * t.kx, t.oz + S[o + 2] * t.kz, t.ox + S[o + 3] * t.kx, t.oz + S[o + 5] * t.kz, S[o + 6], S[o + 9] > 0);
          }
    }
  }

  /** Every road within r metres of a local point, nearest first. */
  near(x: number, z: number, r: number): RoadHit[] {
    const out: RoadHit[] = [];
    for (const t of this.tiles) {
      const g = this.grids.get(t.key);
      if (!g) continue;
      const px = (x - t.ox) / t.kx, pz = (z - t.oz) / t.kz, done = new Set<number>();
      for (let cx = Math.floor((px - r) / CELL); cx <= Math.floor((px + r) / CELL); cx++)
        for (let cz = Math.floor((pz - r) / CELL); cz <= Math.floor((pz + r) / CELL); cz++)
          for (const s of g.cells.get(cellKey(cx, cz)) ?? []) {
            if (done.has(s)) continue;
            done.add(s);
            const S = g.segs, o = s * SEG, dx = S[o + 3] - S[o], dz = S[o + 5] - S[o + 2], l2 = dx * dx + dz * dz;
            const f = Math.max(0, Math.min(1, ((px - S[o]) * dx + (pz - S[o + 2]) * dz) / l2));
            const qx = S[o] + dx * f, qz = S[o + 2] + dz * f, d = Math.hypot(px - qx, pz - qz);
            if (d > r) continue;
            const l = Math.sqrt(l2), y = S[o + 1] + (S[o + 4] - S[o + 1]) * f;
            out.push({ d, half: S[o + 6], cls: S[o + 7], x: t.ox + qx * t.kx, z: t.oz + qz * t.kz, hx: dx / l, hz: dz / l, oneway: S[o + 8], deck: S[o + 9] && Number.isFinite(y) ? y : null });
          }
    }
    return out.sort((a, b) => a.d - b.d);
  }
}
