// Sports grounds from the OpenMapTiles `landuse` layer (class pitch / track;
// the sport comes from the poi layer's pitch point inside the polygon), painted
// onto aerial imagery tiles: the surface refilled with its own photo colour,
// cleaned up and enriched, and close in (≳1 px/m) the lines a court or track
// really has: running lanes, tennis and basketball courts, field markings.

import type { VectorTile } from '@mapbox/vector-tile';
import { minRect } from './geom';

type Pt = { x: number; y: number };
export type SportKind = 'track' | 'tennis' | 'basketball' | 'soccer' | 'football' | 'baseball' | 'volley' | 'pitch';
export type Sport = { kind: SportKind; ring: Pt[]; x0: number; y0: number; x1: number; y1: number };

const insideRing = (px: number, py: number, ring: Pt[]) => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
};
export const ringArea = (r: Pt[]) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j].x - r[i].x) * (r[j].y + r[i].y); return s / 2; };

const SPORT: Record<string, SportKind> = {
  tennis: 'tennis', basketball: 'basketball', soccer: 'soccer', american_football: 'football', rugby_union: 'soccer', rugby_league: 'soccer',
  baseball: 'baseball', softball: 'baseball', beachvolleyball: 'volley', volleyball: 'volley', running: 'track', athletics: 'track',
};

/** The tile's tracks and pitches, tracks first, then pitches largest first (small courts paint over big fields). */
export function sportsOf(vt: VectorTile): Sport[] {
  const lu = vt.layers.landuse;
  if (!lu) return [];
  const pts: Array<{ p: Pt; kind: SportKind }> = [];
  const poi = vt.layers.poi;
  if (poi) for (let i = 0; i < poi.length; i++) {
    const f = poi.feature(i);
    const k = f.properties.class === 'pitch' || f.properties.class === 'running' ? SPORT[String(f.properties.subclass)] : undefined;
    if (k) pts.push({ p: (f.loadGeometry() as Pt[][])[0][0], kind: k });
  }
  const out: Array<Sport & { area: number }> = [];
  for (let i = 0; i < lu.length; i++) {
    const f = lu.feature(i);
    const cls = f.properties.class;
    if (f.type !== 3 || (cls !== 'pitch' && cls !== 'track')) continue;
    for (const ring of f.loadGeometry() as Pt[][]) {
      const area = Math.abs(ringArea(ring));
      if (ring.length < 4 || !area) continue;
      if (out.length && ringArea(ring) * ringArea(out[out.length - 1].ring) < 0 && insideRing(ring[0].x, ring[0].y, out[out.length - 1].ring)) continue; // a hole
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of ring) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
      const hit = pts.find((q) => insideRing(q.p.x, q.p.y, ring));
      const kind: SportKind = cls === 'track' ? 'track' : hit && hit.kind !== 'track' ? hit.kind : 'pitch';
      out.push({ kind, ring, x0, y0, x1, y1, area });
    }
  }
  return out.sort((a, b) => (a.kind === 'track' ? 0 : 1) - (b.kind === 'track' ? 0 : 1) || b.area - a.area);
}

/** Convex hull of a ring, closed (lanes follow the oval, not a notch in the outline). */
export function hull(ring: Pt[]): Pt[] {
  const p = [...ring].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo: Pt[] = [], up: Pt[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  const h = [...lo.slice(0, -1), ...up.slice(0, -1)];
  return [...h, { ...h[0] }];
}

/** A closed ring moved inwards by d (mitred corners). */
export function insetRing(ring: Pt[], d: number): Pt[] {
  const closed = ring.length > 2 && ring[0].x === ring[ring.length - 1].x && ring[0].y === ring[ring.length - 1].y;
  const p = closed ? ring.slice(0, -1) : ring.slice();
  const n = p.length;
  const off = (s: number) => {
    const o = p.map((q, i) => {
      const a = p[(i - 1 + n) % n], b = p[(i + 1) % n];
      const n1 = norm(q.y - a.y, a.x - q.x), n2 = norm(b.y - q.y, q.x - b.x);
      const m = norm(n1[0] + n2[0], n1[1] + n2[1]);
      const k = (s * d) / Math.max(0.35, m[0] * n1[0] + m[1] * n1[1]);
      return { x: q.x + m[0] * k, y: q.y + m[1] * k };
    });
    o.push({ ...o[0] });
    return o;
  };
  const a = off(1);
  return Math.abs(ringArea(a)) < Math.abs(ringArea(ring)) ? a : off(-1);
}
const norm = (x: number, y: number): [number, number] => { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; };

type RGB = [number, number, number];
const TARGET: Partial<Record<SportKind, RGB>> = { track: [170, 76, 58], soccer: [78, 128, 60], football: [78, 128, 60], baseball: [96, 132, 64], pitch: [90, 130, 66] };

/** A surface's colour cleaned up: more saturated, nudged towards what that surface usually is. */
export function enrich(c: RGB, kind: SportKind): RGB {
  const lum = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  let o = c.map((v) => lum + (v - lum) * 1.6) as RGB;
  const t = TARGET[kind];
  if (t) o = o.map((v, i) => v * 0.65 + t[i] * 0.35) as RGB;
  return o.map((v) => Math.max(0, Math.min(255, Math.round(v)))) as RGB;
}

type View = { z: number; x: number; y: number; px: number; vz: number; vx: number; vy: number };
const EARTH_M = 40075016.686;
/** Main lines from this many px per metre (each about a pixel); fine ones (lanes, court inner lines) from FINE_PPM. */
const MARK_PPM = 0.45;
const FINE_PPM = 0.9;
const WHITE = 'rgb(242,242,236)';

/** Paint sports grounds onto the imagery tile in ctx (before the roads). Returns how many. */
export function paintSports(ctx: OffscreenCanvasRenderingContext2D, sports: Sport[], v: View): number {
  if (!sports.length) return 0;
  const k = 2 ** (v.z - v.vz), ext = 4096;
  const s = (v.px * k) / ext;
  const ox = (v.x - v.vx * k) * v.px, oy = (v.y - v.vy * k) * v.px;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (v.y + 0.5)) / 2 ** v.z)));
  const ppm = (v.px * 2 ** v.z) / (EARTH_M * Math.cos(lat));
  if (ppm < 0.35) return 0;
  const W = ctx.canvas.width, H = ctx.canvas.height;
  let n = 0;
  for (const sp of sports) {
    const r = sp.ring.map((p) => ({ x: p.x * s - ox, y: p.y * s - oy }));
    const bx0 = sp.x0 * s - ox, by0 = sp.y0 * s - oy, bx1 = sp.x1 * s - ox, by1 = sp.y1 * s - oy;
    if (bx1 < 0 || by1 < 0 || bx0 > W || by0 > H) continue;
    n++;
    // The surface's own colour, from the pixels inside it on this tile.
    const ix0 = Math.max(0, Math.floor(bx0)), iy0 = Math.max(0, Math.floor(by0)), ix1 = Math.min(W - 1, Math.ceil(bx1)), iy1 = Math.min(H - 1, Math.ceil(by1));
    let rgb: RGB | null = null;
    if (ix1 > ix0 && iy1 > iy0) {
      const id = ctx.getImageData(ix0, iy0, ix1 - ix0 + 1, iy1 - iy0 + 1);
      const step = Math.max(1, Math.floor(Math.sqrt((id.width * id.height) / 900)));
      const sum = [0, 0, 0];
      let m = 0;
      for (let j = 0; j < id.height; j += step) for (let i = 0; i < id.width; i += step) {
        if (!insideRing(ix0 + i + 0.5, iy0 + j + 0.5, r)) continue;
        const o = (j * id.width + i) * 4;
        sum[0] += id.data[o]; sum[1] += id.data[o + 1]; sum[2] += id.data[o + 2]; m++;
      }
      if (m) rgb = [sum[0] / m, sum[1] / m, sum[2] / m];
    }
    const fill = enrich(rgb ?? TARGET[sp.kind] ?? [120, 130, 110], sp.kind);
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = `rgb(${fill[0]},${fill[1]},${fill[2]})`;
    ctx.beginPath();
    r.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.fill();
    if (ppm >= MARK_PPM) {
      ctx.globalAlpha = 0.85 * Math.min(1, ppm / FINE_PPM);
      ctx.strokeStyle = WHITE;
      ctx.lineWidth = Math.max(1, 0.1 * ppm);
      ctx.lineCap = 'butt';
      markings(ctx, sp.kind, r, ppm);
    }
    ctx.restore();
  }
  return n;
}

/** The lines of a court, field or track, in canvas px (ring in px, ppm px per metre). */
function markings(ctx: OffscreenCanvasRenderingContext2D, kind: SportKind, r: Pt[], ppm: number) {
  const stroke = (pts: Pt[]) => { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.stroke(); };
  if (kind === 'track') {
    // Lanes 1.22 m, up to 8, from the outer edge in.
    const h = hull(r);
    for (let l = 0; l <= 8; l++) if (ppm >= FINE_PPM || l === 0 || l === 8) stroke(insetRing(h, (0.3 + l * 1.22) * ppm));
    return;
  }
  const R = minRect(r.map((p) => ({ x: p.x, z: p.y })));
  const A = R.a / ppm, B = R.b / ppm; // half-lengths in metres
  const vx = -R.uz, vz = R.ux;
  const P = (sx: number, t: number) => ({ x: R.cx + (R.ux * sx + vx * t) * ppm, y: R.cz + (R.uz * sx + vz * t) * ppm });
  const box = (s0: number, t0: number, s1: number, t1: number) => stroke([P(s0, t0), P(s1, t0), P(s1, t1), P(s0, t1), P(s0, t0)]);
  const seg = (s0: number, t0: number, s1: number, t1: number) => stroke([P(s0, t0), P(s1, t1)]);
  const circle = (sc: number, tc: number, rad: number, a0 = 0, a1 = Math.PI * 2) => {
    const pts: Pt[] = [];
    for (let i = 0; i <= 32; i++) { const a = a0 + ((a1 - a0) * i) / 32; pts.push(P(sc + Math.cos(a) * rad, tc + Math.sin(a) * rad)); }
    stroke(pts);
  };
  // Courts side by side across the polygon's width (a row of tennis courts is one polygon).
  const row = (len: number, wid: number, pitch: number, draw: (tc: number) => void) => {
    if (A < len / 2 * 0.9 || B < wid / 2 * 0.9) return false;
    const n = Math.max(1, Math.min(8, Math.floor((2 * B) / pitch + 0.25)));
    for (let i = 0; i < n; i++) draw(-B + (2 * B * (i + 0.5)) / n);
    return true;
  };
  if (kind === 'tennis' || (kind === 'pitch' && A * 2 < 45 && A * 2 > 30 && B * 2 > 15)) {
    row(23.77, 10.97, 18.3, (t) => {
      const L = 11.885, Wd = 5.485, Ws = 4.115, Sv = 6.4;
      box(-L, t - Wd, L, t + Wd);
      if (ppm < FINE_PPM) return;
      seg(-L, t - Ws, L, t - Ws); seg(-L, t + Ws, L, t + Ws);
      seg(-Sv, t - Ws, -Sv, t + Ws); seg(Sv, t - Ws, Sv, t + Ws);
      seg(-Sv, t, Sv, t);
      seg(0, t - Wd - 0.9, 0, t + Wd + 0.9); // net
    });
    return;
  }
  if (kind === 'basketball') {
    row(28, 15, 19, (t) => {
      box(-14, t - 7.5, 14, t + 7.5);
      if (ppm < FINE_PPM) return;
      seg(0, t - 7.5, 0, t + 7.5);
      circle(0, t, 1.8);
      for (const e of [-1, 1]) {
        box(e * 14, t - 2.45, e * (14 - 5.8), t + 2.45);
        circle(e * (14 - 1.575), t, 6.75, e > 0 ? Math.PI / 2 : -Math.PI / 2, e > 0 ? (3 * Math.PI) / 2 : Math.PI / 2);
      }
    });
    return;
  }
  if (kind === 'volley') {
    row(16, 8, 12, (t) => { box(-8, t - 4, 8, t + 4); seg(0, t - 4.5, 0, t + 4.5); });
    return;
  }
  if (kind === 'baseball') return; // diamond orientation isn't in the data
  const big = A * 2 > 60 && B * 2 > 30;
  if (kind === 'soccer' || kind === 'football' || (kind === 'pitch' && big)) {
    const L = A - 1.5, Wd = B - 1.5;
    box(-L, -Wd, L, Wd);
    seg(0, -Wd, 0, Wd);
    if (kind === 'football') {
      for (let yd = -50; yd <= 50; yd += 10) seg(yd * 0.9144 * (L / 54.86), -Wd, yd * 0.9144 * (L / 54.86), Wd);
      return;
    }
    circle(0, 0, Math.min(9.15, Wd * 0.3));
    for (const e of [-1, 1]) {
      const pb = Math.min(16.5, L * 0.3), pw = Math.min(20.15, Wd * 0.6), gb = Math.min(5.5, L * 0.1), gw = Math.min(9.16, Wd * 0.28);
      box(e * L, -pw, e * (L - pb), pw);
      box(e * L, -gw, e * (L - gb), gw);
    }
    return;
  }
  // Anything else: just its edge.
  stroke(insetRing(r, 0.5 * ppm));
}
