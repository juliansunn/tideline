// The big suspension and cable-stayed bridges (src/data/bridges.json, baked
// by scripts/build-bridges.ts from Wikidata and OpenStreetMap) drawn as they
// stand: towers, main cables and hangers, or stay cables fanning from pylons,
// over a deck at the bridge's real clearance. OpenMapTiles only gives the
// road line, which on its own reads as a long viaduct on stilts.
//
// Pure geometry in tile metres, so it runs in the detail worker. Each piece is
// drawn by the tile that holds its middle, so a bridge across many tiles
// joins up. Heights are absolute (above the sea), see aSize < 0 in BUILDING_VS.

import data from '../data/bridges.json';

type LL = [number, number];
export type BigBridge = { name: string; wd?: string; type: 'suspension' | 'cable-stayed'; a: LL; towers: LL[]; b: LL; top: number; deck: number; width: number; colour?: string };
export const BRIDGES = data as BigBridge[];

/** A tile's frame: degrees → metres from its north-west corner (as detailBuild's mx/mz). */
export type TileFrame = { lon0: number; lat0: number; sx: number; sy: number; w: number; h: number };
/** Writes one vertex: position (y = 0), absolute height, colour, size on screen. */
export type Put = (x: number, z: number, h: number, c: readonly number[], size: number) => void;
/** Told of each tower leg, cross beam and length of deck, for flying into: its outline and height range. */
export type PutSolid = (ring: { x: number; z: number }[], h0: number, h1: number) => void;

/** A bridge laid out along its own axis, in the tile's metres. */
export type Laid = {
  b: BigBridge;
  ox: number; oz: number; ux: number; uz: number; // origin (anchor a) and unit axis
  sT: number[]; sB: number; // towers and anchor b along the axis
  main: [number, number]; // first and last tower
};

export function laidIn(f: TileFrame, list: BigBridge[] = BRIDGES): Laid[] {
  const P = (p: LL) => ({ x: (p[1] - f.lon0) * f.sx, z: (f.lat0 - p[0]) * f.sy });
  const out: Laid[] = [];
  for (const b of list) {
    const A = P(b.a), B = P(b.b);
    const pad = 300;
    if (Math.max(A.x, B.x) < -pad || Math.min(A.x, B.x) > f.w + pad || Math.max(A.z, B.z) < -pad || Math.min(A.z, B.z) > f.h + pad) continue;
    const L = Math.hypot(B.x - A.x, B.z - A.z) || 1, ux = (B.x - A.x) / L, uz = (B.z - A.z) / L;
    const sT = b.towers.map((t) => { const q = P(t); return (q.x - A.x) * ux + (q.z - A.z) * uz; }).sort((p, q) => p - q);
    out.push({ b, ox: A.x, oz: A.z, ux, uz, sT, sB: L, main: [sT[0], sT[sT.length - 1]] });
  }
  return out;
}

const along = (l: Laid, x: number, z: number) => (x - l.ox) * l.ux + (z - l.oz) * l.uz;
const across = (l: Laid, x: number, z: number) => -(x - l.ox) * l.uz + (z - l.oz) * l.ux;
const at = (l: Laid, s: number, t: number) => ({ x: l.ox + l.ux * s - l.uz * t, z: l.oz + l.uz * s + l.ux * t });

/** The deck's height at s along the bridge: the clearance mid-span, a little
 *  lower at the towers, then down the approaches at 4%. */
export function deckAt(l: Laid, s: number): number {
  const [s0, s1] = l.main, half = Math.max(1, (s1 - s0) / 2), mid = (s0 + s1) / 2;
  const camber = Math.min(4, half * 0.005);
  if (s >= s0 && s <= s1) return l.b.deck - camber * ((s - mid) / half) ** 2;
  return l.b.deck - camber - 0.04 * (s < s0 ? s0 - s : s - s1);
}

/** Where a road's deck runs along one of these bridges: its height there and
 *  whether it's in the structure's own reach (no piers wanted). null: not on one. */
export function onBigBridge(laid: Laid[], x: number, z: number): { h: number; w: number; spans: boolean } | null {
  // The bridge it's on, or nearest past the end of (two can meet, as the Bay Bridge's halves do).
  let best: { h: number; w: number; spans: boolean } | null = null, bestOut = Infinity;
  for (const l of laid) {
    if (Math.abs(across(l, x, z)) > l.b.width / 2 + 14) continue;
    const s = along(l, x, z);
    const out = s < 0 ? -s : s > l.sB ? s - l.sB : 0;
    if (out > 250 || out >= bestOut) continue;
    // past the anchors, hand back to the road's own height over 250 m
    best = { h: deckAt(l, s), w: 1 - out / 250, spans: out === 0 };
    bestOut = out;
  }
  return best;
}

/** Near one of these bridges' towers (OSM's own tower parts there are skipped: these draw them). */
export function nearBigTower(laid: Laid[], x: number, z: number): boolean {
  // generous: where OSM has no towers the bake places them by the published spans, which can be off by tens of metres
  return laid.some((l) => l.sT.some((s) => { const p = at(l, s, 0); return Math.hypot(x - p.x, z - p.z) < l.b.width / 2 + 110; }));
}

const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const rgb = (h: string) => [1, 3, 5].map((i) => lin(parseInt(h.slice(i, i + 2), 16) / 255));
const STEEL = rgb('#868b8f'), CONCRETE = rgb('#c4bfb4'), STAY = rgb('#e4e4e0');

export function addBigBridges(laid: Laid[], f: TileFrame, put: Put, solid?: PutSolid) {
  for (const l of laid) addOne(l, f, put, solid);
}

function addOne(l: Laid, f: TileFrame, put: Put, solid?: PutSolid) {
  const { b } = l;
  const mine = (x: number, z: number) => x >= 0 && z >= 0 && x < f.w && z < f.h;
  const susp = b.type === 'suspension';
  const steel = b.colour ? rgb(b.colour) : susp ? STEEL : CONCRETE;
  const cableC = b.colour ? rgb(b.colour) : susp ? STEEL : STAY;
  const size = Math.max(400, b.top * 3);
  const half = b.width / 2 + 1;
  // A box between two points on the axis frame: s, t, height ranges.
  const quad = (p: { x: number; z: number; h: number }[], c: readonly number[]) => {
    put(p[0].x, p[0].z, p[0].h, c, size); put(p[1].x, p[1].z, p[1].h, c, size); put(p[2].x, p[2].z, p[2].h, c, size);
    put(p[0].x, p[0].z, p[0].h, c, size); put(p[2].x, p[2].z, p[2].h, c, size); put(p[3].x, p[3].z, p[3].h, c, size);
  };
  const box = (s: number, t: number, ds: number, dt: number, h0: number, h1: number, c: readonly number[], taper = 1) => {
    const ring = (h: number, k: number) => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => ({ ...at(l, s + i * ds * k, t + j * dt * k), h }));
    const lo = ring(h0, 1), hi = ring(h1, taper);
    solid?.(ring(h0, (1 + taper) / 2), h0, h1);
    for (let m = 0; m < 4; m++) {
      const n = (m + 1) % 4, shade = m % 2 ? 0.86 : 1;
      quad([lo[m], lo[n], hi[n], hi[m]], c.map((v) => v * shade));
    }
    quad(hi, c);
  };

  // --- towers / pylons
  for (const s of l.sT) {
    const c = at(l, s, 0);
    if (!mine(c.x, c.z)) continue;
    const hd = deckAt(l, s);
    const ds = Math.min(9, Math.max(3.5, b.top / 26)), dt = ds * 0.75;
    for (const side of [-1, 1]) box(s, side * half, ds, dt, -14, b.top, steel, 0.7);
    // portals: one under the deck, then evenly up to the top
    box(s, 0, ds * 0.6, half, hd - 12, hd - 6, steel);
    const n = susp ? Math.max(1, Math.round((b.top - hd) / 45)) : 1;
    for (let k = 1; k <= n; k++) {
      const y = susp ? hd + ((b.top - hd) * k) / n - 4 : b.top * 0.82;
      box(s, 0, ds * 0.5, half, y - (susp ? 5 : 4), y, steel);
    }
    // a pier under it, to the water
    box(s, 0, ds * 1.6, half + ds * 1.2, -14, Math.min(hd - 12, 8), CONCRETE);
  }

  // --- deck girder: the stiffening truss under the road, between the anchors
  const step = 10;
  for (let s = 0; s < l.sB; s += step) {
    const s1 = Math.min(l.sB, s + step), m = at(l, (s + s1) / 2, 0);
    if (!mine(m.x, m.z)) continue;
    const h0 = deckAt(l, s), h1 = deckAt(l, s1), d = susp ? Math.min(8, Math.max(3, b.width * 0.25)) : 3;
    for (const t of [-half + 0.5, half - 0.5]) {
      const A = at(l, s, t), B = at(l, s1, t);
      quad([{ ...A, h: h0 - d }, { ...B, h: h1 - d }, { ...B, h: h1 - 0.6 }, { ...A, h: h0 - 0.6 }], steel);
    }
    const P = [at(l, s, -half), at(l, s1, -half), at(l, s1, half), at(l, s, half)];
    solid?.(P, (h0 + h1) / 2 - d, (h0 + h1) / 2);
    quad([{ ...P[0], h: h0 - d }, { ...P[1], h: h1 - d }, { ...P[2], h: h1 - d }, { ...P[3], h: h0 - d }], steel.map((v) => v * 0.75));
  }

  if (susp) {
    // --- main cables: a parabola between the towers, down to the anchors either side
    const [s0, s1] = l.main, mid = (s0 + s1) / 2, hh = Math.max(1, (s1 - s0) / 2);
    const yTop = b.top - 3, low = deckAt(l, mid) + 2.5;
    const cable = (s: number): number => {
      if (s >= s0 && s <= s1) return low + (yTop - low) * ((s - mid) / hh) ** 2;
      const [sa, sb] = s < s0 ? [0, s0] : [l.sB, s1]; // anchor, tower
      const fr = (s - sa) / (sb - sa || 1), ya = deckAt(l, sa) - 1;
      return ya + (yTop - ya) * fr - 0.04 * Math.abs(sb - sa) * fr * (1 - fr);
    };
    const r = 0.9; // radius, drawn a little fat so it reads from afar
    for (let s = 0; s < l.sB; s += step) {
      const sN = Math.min(l.sB, s + step), m = at(l, (s + sN) / 2, 0);
      if (!mine(m.x, m.z)) continue;
      const y0 = cable(s), y1 = cable(sN);
      for (const side of [-1, 1]) {
        const t = side * half, A = at(l, s, t), B = at(l, sN, t);
        quad([{ ...A, h: y0 - r }, { ...B, h: y1 - r }, { ...B, h: y1 + r }, { ...A, h: y0 + r }], cableC);
        const Ai = at(l, s, t - r), Ao = at(l, s, t + r), Bi = at(l, sN, t - r), Bo = at(l, sN, t + r);
        quad([{ ...Ai, h: y0 + r }, { ...Bi, h: y1 + r }, { ...Bo, h: y1 + r }, { ...Ao, h: y0 + r }], cableC);
        // hangers down to the deck every 15 m
        const sh = Math.ceil(s / 15) * 15;
        if (sh < sN && sh > 5 && sh < l.sB - 5 && Math.abs(sh - s0) > 4 && Math.abs(sh - s1) > 4) {
          const yc = cable(sh), yd = deckAt(l, sh) + 0.5;
          if (yc - yd > 2) {
            const P = at(l, sh, t), w = 0.25;
            const Q = at(l, sh - w, t), R = at(l, sh + w, t);
            quad([{ ...Q, h: yd }, { ...R, h: yd }, { ...R, h: yc }, { ...Q, h: yc }], cableC);
            const U = at(l, sh, t - w), V = at(l, sh, t + w);
            quad([{ ...U, h: yd }, { ...V, h: yd }, { ...V, h: yc }, { ...U, h: yc }], cableC);
            void P;
          }
        }
      }
    }
  } else {
    // --- stay cables: a fan from each pylon's upper part to the deck either way
    for (const sp of l.sT) {
      const k = l.sT.indexOf(sp);
      const toMain = l.sT.length > 1 ? (k === 0 ? 1 : -1) : 1;
      for (const dir of [-1, 1]) {
        const isMain = l.sT.length > 1 && dir === toMain;
        const reach = isMain ? (l.main[1] - l.main[0]) / 2 - 6 : dir < 0 ? sp - 5 : l.sB - sp - 5;
        const n = Math.floor(Math.max(0, reach - 15) / 12);
        const hd0 = deckAt(l, sp);
        for (let i = 0; i <= n; i++) {
          const sd = sp + dir * (15 + i * 12);
          const ya = b.top - 4 - (n - i) * Math.min(1.5, (b.top - hd0 - 15) / Math.max(1, n) * 0.5);
          const yd = deckAt(l, sd) + 0.5;
          const m = at(l, (sp + sd) / 2, 0);
          if (!mine(m.x, m.z)) continue;
          for (const side of [-1, 1]) {
            const t = side * half, A = at(l, sp, t), B = at(l, sd, t), w = 0.3;
            quad([{ ...A, h: ya - w }, { ...B, h: yd - w }, { ...B, h: yd + w }, { ...A, h: ya + w }], cableC);
            const Ai = at(l, sp, t - w), Ao = at(l, sp, t + w), Bi = at(l, sd, t - w), Bo = at(l, sd, t + w);
            quad([{ ...Ai, h: ya }, { ...Bi, h: yd }, { ...Bo, h: yd }, { ...Ao, h: ya }], cableC);
          }
        }
      }
    }
  }
}
