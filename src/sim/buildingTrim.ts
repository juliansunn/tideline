// The parts of a building that stand out from its box, for the tiles next to
// the eye: cornices, chimneys, porches, shop awnings and balconies. The walls'
// own detail (windows, brick, doors) is drawn in the shader (detail.ts), but
// only real geometry breaks the outline against the sky and throws a shadow.

import { minRect } from './geom';

type Pt = { x: number; z: number };
type RGB = readonly [number, number, number] | readonly number[];
/** Vertices a tile's trim may still use. */
export type TrimBudget = { left: number };
export type TrimInput = {
  /** the outline (closed), metres */
  M: Pt[]; area: number;
  /** buildingStyle.ts: 0 house, 1 flats, 2 offices, 3 shops, 4 industrial, 5 civic */
  type: number; material: number; /** storey height (m) */ floor: number;
  /** top of the walls and of the roof (m) */
  eaves: number; ridge: number; pitched: boolean;
  wall: RGB; seed: number;
};
/** Bay widths of the window grid (BUILDING_FS): doors and balconies line up with it. */
export const BAY = { house: 4.4, flats: 3.2 };

const hash = (n: number) => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); };
const WHITE = [0.62, 0.61, 0.58], METAL = [0.1, 0.105, 0.115], BRICK = [0.23, 0.1, 0.07], STEP = [0.36, 0.35, 0.33];
/** Awning canvas (linear): bottle green, burgundy, navy, black, sand, terracotta. */
const CANVAS = [[0.02, 0.1, 0.06], [0.2, 0.02, 0.03], [0.02, 0.05, 0.15], [0.03, 0.03, 0.035], [0.5, 0.4, 0.26], [0.42, 0.12, 0.05]];

/** emit takes quads (four corners, x y z each). Repeatable: a rebuild for the photo must give the same shape. */
export function trimOf(b: TrimInput, budget: TrimBudget, emit: (quads: number[], c: RGB) => void) {
  const out = (q: number[], c: RGB) => { if (!q.length) return; budget.left -= q.length / 3; emit(q, c); };
  if (budget.left <= 0) return;
  const { M, seed } = b;
  let turn = 0;
  for (let k = 0; k + 1 < M.length; k++) turn += M[k].x * M[k + 1].z - M[k + 1].x * M[k].z;
  if (!turn) return;
  /** per wall: start, unit direction, unit outward normal, length, metres of wall before it (the shader's facade x) */
  let run = 0;
  const walls = M.slice(0, -1).map((a, k) => {
    const c = M[k + 1], len = Math.hypot(c.x - a.x, c.z - a.z) || 1e-6, ux = (c.x - a.x) / len, uz = (c.z - a.z) / len, s = Math.sign(turn);
    const w = { a, ux, uz, nx: uz * s, nz: -ux * s, len, run };
    run += len;
    return w;
  });
  type Wall = (typeof walls)[number];
  const at = (w: Wall, s: number, d: number, y: number) => [w.a.x + w.ux * s + w.nx * d, y, w.a.z + w.uz * s + w.nz * d];
  /** A box on a wall: from s0 to s1 along it, d0 to d1 out from it, y0 to y1 up; its back face is left off. */
  const slab = (w: Wall, s0: number, s1: number, d0: number, d1: number, y0: number, y1: number, drop = 0) => {
    const p = (s: number, d: number, y: number) => at(w, s, d, y - (d === d1 ? drop : 0));
    return [
      p(s0, d1, y0), p(s1, d1, y0), p(s1, d1, y1), p(s0, d1, y1),
      p(s0, d0, y1), p(s0, d1, y1), p(s1, d1, y1), p(s1, d0, y1),
      p(s0, d0, y0), p(s1, d0, y0), p(s1, d1, y0), p(s0, d1, y0),
      p(s0, d0, y0), p(s0, d1, y0), p(s0, d1, y1), p(s0, d0, y1),
      p(s1, d0, y0), p(s1, d0, y1), p(s1, d1, y1), p(s1, d1, y0),
    ].flat();
  };
  const long = [...walls].sort((p, q) => q.len - p.len);

  if (b.pitched) {
    if (b.type !== 0 && b.type !== 1) return;
    if (hash(seed * 4.7) < 0.55 && b.area > 60) {
      // A chimney, off the ridge towards one end.
      const r = minRect(M), s = r.a * (0.35 + 0.35 * hash(seed * 2.2)) * (hash(seed * 9.4) < 0.5 ? 1 : -1), t = r.b * 0.22;
      const cx = r.cx + r.ux * s - r.uz * t, cz = r.cz + r.uz * s + r.ux * t;
      const stack = (hw: number, hd: number, y0: number, y1: number) => {
        const P = (i: number, j: number, y: number) => [cx + r.ux * i * hw - r.uz * j * hd, y, cz + r.uz * i * hw + r.ux * j * hd], c = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
        const q = [P(-1, -1, y1), P(1, -1, y1), P(1, 1, y1), P(-1, 1, y1)];
        for (let k = 0; k < 4; k++) { const [i, j] = c[k], [m, n] = c[(k + 1) % 4]; q.push(P(i, j, y0), P(m, n, y0), P(m, n, y1), P(i, j, y1)); }
        return q.flat();
      };
      const c = hash(seed * 6.6) < 0.6 ? BRICK : b.wall;
      out(stack(0.42, 0.3, b.eaves, b.ridge + 0.55), c);
      out(stack(0.5, 0.38, b.ridge + 0.55, b.ridge + 0.68), STEP);
    }
    if (b.type === 0) {
      // A porch over the front door, which the shader puts in the second bay.
      const w = walls.find((q) => q.run <= BAY.house * 1.5 - 1.2 && q.run + q.len >= BAY.house * 1.5 + 1.2);
      if (w) {
        const c = BAY.house * 1.5 - w.run, top = Math.min(b.eaves - 0.1, 2.65);
        out(slab(w, c - 1.1, c + 1.1, 0, 1.25, top - 0.16, top, 0.12), WHITE);
        out(slab(w, c - 0.95, c + 0.95, 0, 1.1, -0.6, 0.14), STEP);
        for (const e of [-1, 1]) out(slab(w, c + e * 0.98 - 0.05, c + e * 0.98 + 0.05, 1.05, 1.15, 0, top - 0.2), WHITE);
      }
    }
    return;
  }

  if (b.type !== 4 && b.material !== 3 && b.area >= 80 && b.eaves >= 3.5 && M.length <= 40) {
    // A cornice: a band round the top of the walls, and a slighter one over the ground floor.
    const d = Math.min(0.42, 0.14 + b.eaves * 0.02), h = Math.min(0.6, 0.22 + b.eaves * 0.02), pale = b.wall.map((v) => Math.min(0.85, v * 1.12));
    for (const w of walls) if (w.len > 0.6) {
      out(slab(w, -d, w.len + d, 0, d, b.eaves - h * 0.4, b.eaves + h * 0.6), pale);
      if (b.eaves > b.floor * 2.5 && b.type !== 1) out(slab(w, -0.1, w.len + 0.1, 0, 0.12, b.floor - 0.12, b.floor + 0.1), pale);
    }
  }
  if (b.type === 3 && b.eaves >= 3.2) {
    // Shop awnings, one shopfront at a time.
    for (const w of long.slice(0, 2)) for (let s = 0.6, k = 0; s + 3.4 < w.len && k < 12; k++) {
      const h = hash(seed * 3.1 + k * 1.9 + w.run), l = Math.min(w.len - s - 0.4, 4 + 4 * h);
      if (h > 0.42) out(slab(w, s, s + l, 0, 1.35, 2.75, 2.95, 0.5), CANVAS[Math.floor(hash(h * 91 + seed) * CANVAS.length)]);
      s += l + 0.5;
    }
  }
  if (b.type === 1 && b.material !== 3 && b.eaves >= 6 && b.eaves < 60 && hash(seed * 7.9) < 0.6) {
    // Balconies up the two longest walls, in the window grid's bays.
    const every = hash(seed * 5.5) < 0.5 ? 1 : 2, glass = hash(seed * 8.8) < 0.4, rail = glass ? [0.2, 0.27, 0.3] : METAL;
    let n = 0;
    for (const w of long.slice(0, 2)) {
      for (let bay = Math.ceil(w.run / BAY.flats); (bay + 1) * BAY.flats < w.run + w.len && n < 90; bay++) {
        if (bay % every) continue;
        const s = bay * BAY.flats - w.run + 0.22, e = s + BAY.flats - 0.44;
        for (let y = b.floor; y + b.floor <= b.eaves + 0.2 && n < 90; y += b.floor, n++) {
          out(slab(w, s, e, 0, 1.25, y - 0.12, y + 0.04), STEP);
          const q: number[] = [];
          const bar = (s0: number, s1: number, d0: number, d1: number, y0: number, y1: number) => q.push(...at(w, s0, d0, y0), ...at(w, s1, d1, y0), ...at(w, s1, d1, y1), ...at(w, s0, d0, y1));
          for (const [p, r, d0, d1] of [[s, e, 1.22, 1.22], [s, s, 0, 1.22], [e, e, 0, 1.22]]) {
            bar(p, r, d0, d1, y + 0.98, y + 1.06);
            if (glass) bar(p, r, d0, d1, y + 0.1, y + 0.92);
            else {
              const m = Math.max(3, Math.round((Math.abs(r - p) + d1 - d0) / 0.3));
              const tx = (r - p) / m, td = (d1 - d0) / m, k = 0.035 / (Math.hypot(tx, td) || 1);
              for (let i = 0; i <= m; i += 1) bar(p + tx * i, p + tx * (i + k), d0 + td * i, d0 + td * (i + k), y + 0.04, y + 0.98);
            }
          }
          out(q, rail);
        }
      }
    }
  }
}
