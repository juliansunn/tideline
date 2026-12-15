// Trees where the aerial photo shows canopy. The 30 m canopy-cover raster
// says roughly how much; the ~2 m photo says exactly where, and what colour:
// each ~10 m cell gets a tree with the odds of how much of it looks like
// foliage (darker green or shadowed, and textured, unlike a lawn), placed on
// the foliage and tinted with it. Roads, rails, sports grounds and roofs are
// masked out first, so no tree stands on a street, a track or a court.

import type { VectorTile } from '@mapbox/vector-tile';
import { roadStyle } from './roads';
import { sportsOf } from './sports';

type Pt = { x: number; y: number };
/** A decoded photo (as detailBuild's Img). */
type Img = { data: Uint8ClampedArray; w: number; h: number };

/** Open-ground mask cells per side over the tile. */
export const OPEN_N = 512;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const hash = (n: number) => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); };
const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** How much a photo pixel (sRGB 0–255) looks like foliage, 0–1: green or
 *  shadowed and not bright; not asphalt, a red track, sand, brick, water or a roof. */
export function treeLike(r: number, g: number, b: number): number {
  const lum = 0.3 * r + 0.59 * g + 0.11 * b;
  if (lum < 14 || lum > 150) return 0;
  if (b > g + 6 || r > g + 10) return 0;
  // Canopy in the photos is dark (lum ~50–75) and clearly green for its
  // brightness; lawns are as green but much brighter (lum ~110+), asphalt and
  // dry yards are barely green.
  const exg = 2 * g - r - b;
  return clamp01((exg / (lum + 10) - 0.15) / 0.25) * clamp01((100 - lum) / 25);
}

/** Cells (tile fractions on an OPEN_N grid) where no tree may stand. */
export class OpenMask {
  readonly m = new Uint8Array(OPEN_N * OPEN_N);
  has(u: number, v: number) {
    const i = Math.floor(u * OPEN_N), j = Math.floor(v * OPEN_N);
    return i < 0 || j < 0 || i >= OPEN_N || j >= OPEN_N ? false : this.m[j * OPEN_N + i] === 1;
  }
  /** Cells i0..i1 of row j (clamped). */
  private span(j: number, i0: number, i1: number) {
    const N = OPEN_N;
    if (j < 0 || j >= N) return;
    i0 = Math.max(0, i0); i1 = Math.min(N - 1, i1);
    if (i1 >= i0) this.m.fill(1, j * N + i0, j * N + i1 + 1);
  }
  /** A polygon (tile fractions): the cells whose centre is inside (even-odd), a row at a time. */
  ring(r: Pt[]) {
    const N = OPEN_N, n = r.length;
    if (n < 3) return;
    let y0 = 1, y1 = 0;
    for (const p of r) { y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    const xs: number[] = [];
    for (let j = Math.max(0, Math.floor(y0 * N)); j <= Math.min(N - 1, Math.floor(y1 * N)); j++) {
      const py = (j + 0.5) / N;
      xs.length = 0;
      for (let i = 0, k = n - 1; i < n; k = i++) {
        const a = r[i], b = r[k];
        if (a.y > py !== b.y > py) xs.push(((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x);
      }
      xs.sort((p, q) => p - q);
      // Cell centres (i + 0.5) / N strictly left of each crossing count as in between pairs.
      for (let k = 0; k + 1 < xs.length; k += 2) this.span(j, Math.ceil(xs[k] * N - 0.5), Math.ceil(xs[k + 1] * N - 0.5) - 1);
    }
  }
  /** A line (tile fractions) with a half width (tile fractions): each segment's capsule, a row at a time. */
  line(l: Pt[], half: number) {
    const N = OPEN_N, rc = half * N;
    for (let k = 0; k + 1 < l.length; k++) {
      const ax = l[k].x * N, ay = l[k].y * N, bx = l[k + 1].x * N, by = l[k + 1].y * N;
      const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      for (let j = Math.max(0, Math.floor(Math.min(ay, by) - rc)); j <= Math.min(N - 1, Math.floor(Math.max(ay, by) + rc)); j++) {
        const cy = j + 0.5;
        let lo = Infinity, hi = -Infinity;
        // The end discs.
        for (const [px, py] of [[ax, ay], [bx, by]]) {
          const h = rc * rc - (cy - py) ** 2;
          if (h >= 0) { const w = Math.sqrt(h); lo = Math.min(lo, px - w); hi = Math.max(hi, px + w); }
        }
        // The band between them: |cross| <= rc·|d| and 0 <= dot <= |d|² are each an interval in x.
        if (L2 > 1e-12) {
          const L = Math.sqrt(L2);
          let a0 = -Infinity, a1 = Infinity;
          // cross = dx·(cy - ay) - dy·(x - ax), in [-rc·L, rc·L]
          if (Math.abs(dy) > 1e-12) {
            const c = ax + (dx * (cy - ay)) / dy, w = Math.abs((rc * L) / dy);
            a0 = c - w; a1 = c + w;
          } else if (Math.abs(cy - ay) > rc) { a0 = 1; a1 = 0; }
          // dot = dx·(x - ax) + dy·(cy - ay), in [0, L²]
          if (Math.abs(dx) > 1e-12) {
            const t0 = ax - (dy * (cy - ay)) / dx, t1 = ax + (L2 - dy * (cy - ay)) / dx;
            a0 = Math.max(a0, Math.min(t0, t1)); a1 = Math.min(a1, Math.max(t0, t1));
          } else { const d = dy * (cy - ay); if (d < 0 || d > L2) { a0 = 1; a1 = 0; } }
          if (a1 >= a0) { lo = Math.min(lo, a0); hi = Math.max(hi, a1); }
        }
        if (hi >= lo) this.span(j, Math.ceil(lo - 0.5), Math.floor(hi - 0.5));
      }
    }
  }
}

const ringSigned = (r: Pt[]) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j].x - r[i].x) * (r[j].y + r[i].y); return s; };

function inside(px: number, py: number, ring: Pt[]) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/** Roads and rails (paths and tracks stay: trails run under trees), sports grounds and mapped water (lakes and lagoons above sea level); tileW in metres. */
export function maskVector(mask: OpenMask, vt: VectorTile | null, tileW: number) {
  const tl = vt?.layers.transportation;
  if (tl) {
    const ext = tl.extent;
    for (let i = 0; i < tl.length; i++) {
      const f = tl.feature(i);
      if (f.type !== 2) continue;
      const p = f.properties as Record<string, unknown>;
      if (p.class === 'path' || p.class === 'track' || p.brunnel === 'bridge') continue;
      const st = roadStyle(p);
      if (!st) continue;
      const half = (st.w / 2 + 1) / tileW;
      for (const line of f.loadGeometry() as Pt[][]) mask.line(line.map((q) => ({ x: q.x / ext, y: q.y / ext })), half);
    }
  }
  const wl = vt?.layers.water;
  if (wl) {
    const ext = wl.extent;
    for (let i = 0; i < wl.length; i++) {
      const f = wl.feature(i);
      if (f.type !== 3) continue;
      // Outer rings wind like the first one; holes (islands) the other way and keep their trees.
      const rings = f.loadGeometry() as Pt[][], sign = Math.sign(ringSigned(rings[0] ?? []));
      for (const r of rings) if (Math.sign(ringSigned(r)) === sign) mask.ring(r.map((q) => ({ x: q.x / ext, y: q.y / ext })));
    }
  }
  if (vt?.layers.landuse) {
    const ext = vt.layers.landuse.extent;
    for (const s of sportsOf(vt)) mask.ring(s.ring.map((q) => ({ x: q.x / ext, y: q.y / ext })));
  }
}

export type PhotoTree = { u: number; v: number; rgb: [number, number, number]; fill: number; lum: number };

/** One tree per cell (cellM metres) with the odds of how much of the cell is
 *  foliage, on the foliage, coloured by it (linear). cover (percent, a coarse
 *  grid from the north-west) halves the odds where it says there are no trees. */
export function photoTrees(img: Img, mask: OpenMask, tileW: number, cellM: number, seed: number, cover?: { data: Uint8Array; n: number } | null): PhotoTree[] {
  const cpx = Math.max(2, Math.round((cellM / tileW) * img.w));
  const out: PhotoTree[] = [];
  const cells = Math.floor(img.w / cpx);
  for (let cj = 0; cj < cells; cj++) for (let ci = 0; ci < cells; ci++) {
    let n = 0, tsum = 0, l1 = 0, l2 = 0, wx = 0, wy = 0, wsum = 0, cr = 0, cg = 0, cb = 0, cl = 0;
    for (let j = cj * cpx; j < (cj + 1) * cpx; j++) for (let i = ci * cpx; i < (ci + 1) * cpx; i++) {
      const u = (i + 0.5) / img.w, v = (j + 0.5) / img.h;
      if (mask.has(u, v)) continue;
      const o = (j * img.w + i) * 4, r = img.data[o], g = img.data[o + 1], b = img.data[o + 2];
      if (Math.max(r, g, b) < 6) continue; // no photo
      const lum = 0.3 * r + 0.59 * g + 0.11 * b, t = treeLike(r, g, b);
      n++; tsum += t; l1 += lum; l2 += lum * lum;
      if (t > 0.25) { wx += u * t; wy += v * t; wsum += t; cr += lin(r / 255) * t; cg += lin(g / 255) * t; cb += lin(b / 255) * t; cl += lum * t; }
    }
    if (n < (cpx * cpx) / 3 || wsum <= 0) continue;
    const mean = l1 / n, sd = Math.sqrt(Math.max(0, l2 / n - mean * mean));
    // Canopy is lumpy (crowns and their shadows); a lawn is smooth.
    const texture = clamp01((sd - 5) / 12);
    let odds = (tsum / n) * 1.6 * (0.35 + 0.65 * texture);
    if (cover) {
      const k = cover.data[Math.min(cover.n - 1, Math.floor(((cj + 0.5) / cells) * cover.n)) * cover.n + Math.min(cover.n - 1, Math.floor(((ci + 0.5) / cells) * cover.n))];
      if (!k) odds *= 0.5;
    }
    const h = hash(seed + cj * 1013 + ci * 7.31);
    if (h >= odds) continue;
    const jx = (hash(h * 91.7) - 0.5) * 0.6 / img.w, jy = (hash(h * 53.1) - 0.5) * 0.6 / img.h;
    out.push({ u: wx / wsum + jx, v: wy / wsum + jy, rgb: [cr / wsum, cg / wsum, cb / wsum], fill: clamp01(tsum / n * 1.5), lum: cl / wsum });
  }
  return out;
}
