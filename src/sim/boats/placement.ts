// Moored boats (issue #73): where boats lie in marinas and mooring fields,
// worked out per detail tile in the tile worker (detailBuild.ts buildTile).
//   Docks: the map's piers (detailBuild.ts piersOf). Pier lines in or near a
//     marina are floating pontoons: drawn at the water's level, not on piles
//     (the boats layer draws them, so they ride the tide), with boats in the
//     slips along them, bow in, perpendicular to the dock, sized to the room
//     there (fingers, the next dock, land and the boats already placed), most
//     slips taken. Fixed piers and wharves stay as they are.
//   Mooring fields and anchorages: boats scattered over the area, swinging to
//     face the wind (the renderer turns them); single moorings get one each.
// Where docks float, the marina areas and the moorings come from OpenStreetMap,
// baked offline from a Geofabrik extract (scripts/build-marinas.py, served from
// public/boats/); without them a pier line near a mapped marina or harbour
// (the tile's POIs) counts as a floating dock.
// Deterministic: every choice is hashed from where it is, so a reload (or a
// rebuild of the tile) puts the same boats in the same slips.
//
// The instance format is the boat models' (#74, src/sim/boats/models.ts):
// {x, z, heading, length, type, seed}. Until those land the boats layer draws
// placeholder hulls from it (moored.ts).

import type { VectorTile } from '@mapbox/vector-tile';
import type { Pier } from '../detailBuild';

/** Boat types, index = type in the instances. */
export const BOAT_TYPES = ['sail', 'motor', 'fishing', 'skiff'] as const;
export type BoatType = (typeof BOAT_TYPES)[number];
/** One boat. x, z: metres (tile-local in the worker, world in the renderer);
 *  heading: radians clockwise from north (-z), the way the bow points;
 *  length: overall (m); type: index into BOAT_TYPES; seed: 0..1, for its looks. */
export type BoatInstance = { x: number; z: number; heading: number; length: number; type: number; seed: number };
/** Packed boats: x, z, heading, length, type, seed, swing (1: on a mooring, turns to the wind; heading is then its offset from head to wind). */
export const BOAT_STRIDE = 7;
/** Packed floating pontoons: x, z (the piece's middle), heading (along it), length, width (m). */
export const PONTOON_STRIDE = 5;
/** A pontoon's deck stands this high over the water (m). */
export const PONTOON_FREEBOARD = 0.45;
/** Width of a floating dock as drawn (m): main walkways, and the fingers between slips. */
const DOCK_W = 2.4, FINGER_W = 1.2;

type Pt = { x: number; y: number };
type XZ = { x: number; z: number };

// --- baked OpenStreetMap data (public/boats)

/** f: floating (1 yes, 0 no, -1 not tagged); a: an area; p: lon, lat pairs. */
export type BakedDock = { f: number; a: number; p: number[] };
/** k: marina, mooring (a mooring field), anchorage, fairway (keep clear). */
export type BakedArea = { k: 'marina' | 'mooring' | 'anchorage' | 'fairway'; p: number[] };
/** [kind, lon, lat]: a single mooring buoy. */
export type BakedPoint = [string, number, number];
export type MarinaData = { docks: BakedDock[]; areas: BakedArea[]; points: BakedPoint[] };
type Bucket = MarinaData & { v: number; z: number };

const BUCKET_Z = 10;
const lonOfZ = (x: number, z: number) => (x / 2 ** z) * 360 - 180;
const latOfZ = (y: number, z: number) => { const n = Math.PI - (2 * Math.PI * y) / 2 ** z; return (180 / Math.PI) * Math.atan(Math.sinh(n)); };
/** Fractional tile y of a latitude at zoom z. */
const tileYf = (lat: number, z: number) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z; };

let index: Promise<Set<string>> | null = null;
const buckets = new Map<string, Promise<Bucket | null>>();
const getJson = async <T,>(url: string): Promise<T | null> => {
  const r = await fetch(url);
  return r.ok ? ((await r.json()) as T) : null;
};
/** The baked marina data for a z14 tile (only what reaches into it), or null where there's none. Main thread or worker. */
export async function marinaTile(x: number, y: number, z = 14, base = '/boats'): Promise<MarinaData | null> {
  index ??= getJson<{ tiles: [number, number][] }>(`${base}/index.json`)
    .then((j) => new Set((j?.tiles ?? []).map(([a, b]) => `${a}-${b}`)))
    .catch(() => { index = null; return new Set<string>(); });
  const s = 2 ** (z - BUCKET_Z), key = `${Math.floor(x / s)}-${Math.floor(y / s)}`;
  if (!(await index).has(key)) return null;
  let b = buckets.get(key);
  if (!b) {
    buckets.set(key, (b = getJson<Bucket>(`${base}/${key}.json`).catch(() => { buckets.delete(key); return null; })));
    if (buckets.size > 24) buckets.delete(buckets.keys().next().value!);
  }
  const all = await b;
  return all ? clip(all, x, y, z) : null;
}

/** What of a bucket reaches into tile x, y (with a margin: a dock's slips can reach across the edge). */
export function clip(all: MarinaData, x: number, y: number, z: number): MarinaData | null {
  const m = 0.002; // degrees (~200 m)
  const w = lonOfZ(x, z) - m, e = lonOfZ(x + 1, z) + m, n = latOfZ(y, z) + m, s = latOfZ(y + 1, z) - m;
  const hits = (p: number[]) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]); }
    return x1 >= w && x0 <= e && y1 >= s && y0 <= n;
  };
  const out: MarinaData = { docks: all.docks.filter((d) => hits(d.p)), areas: all.areas.filter((a) => hits(a.p)), points: all.points.filter((p) => p[1] >= w && p[1] <= e && p[2] >= s && p[2] <= n) };
  return out.docks.length || out.areas.length || out.points.length ? out : null;
}

// --- placement

/** A deterministic 0..1 from two numbers. */
export const hash2 = (a: number, b: number) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

/** A boat length (m) and type for a slip with room for up to `room` metres. */
function pickBoat(h: number, h2: number, room: number, mooring: boolean): { length: number; type: number } {
  // Lengths as in a West Coast recreational marina: most 8-12 m, a tail to 18.
  const L = Math.min(room, 6 + 12 * Math.pow(h, 1.6));
  const type = mooring
    ? (h2 < 0.6 ? 0 : h2 < 0.85 ? 2 : 1)
    : L < 6.5 ? (h2 < 0.6 ? 3 : 1)
    : (h2 < 0.45 ? 0 : h2 < 0.88 ? 1 : 2);
  return { length: L, type };
}
const beamOf = (L: number, type: number) => (type === 3 ? 0.38 : type === 0 ? 0.31 : 0.35) * L + 0.3;

type Seg = { ax: number; az: number; bx: number; bz: number; r: number; tag?: unknown; stamp?: number };
/** Capsules (segments with a radius) on a grid, for "is there room here". */
class Room {
  private cells = new Map<number, Seg[]>();
  private stamp = 0;
  constructor(private cell = 8) {}
  private key(i: number, j: number) { return (i + 32768) * 65536 + (j + 32768); }
  add(s: Seg) {
    const c = this.cell, r = s.r;
    for (let i = Math.floor((Math.min(s.ax, s.bx) - r) / c); i <= Math.floor((Math.max(s.ax, s.bx) + r) / c); i++)
      for (let j = Math.floor((Math.min(s.az, s.bz) - r) / c); j <= Math.floor((Math.max(s.az, s.bz) + r) / c); j++) {
        const k = this.key(i, j);
        let l = this.cells.get(k);
        if (!l) this.cells.set(k, (l = []));
        l.push(s);
      }
  }
  /** Whether a capsule from a to b of radius r touches anything (but what's tagged `skip`). */
  clear(ax: number, az: number, bx: number, bz: number, r: number, skip?: unknown) {
    const c = this.cell, stamp = ++this.stamp;
    for (let i = Math.floor((Math.min(ax, bx) - r) / c); i <= Math.floor((Math.max(ax, bx) + r) / c); i++)
      for (let j = Math.floor((Math.min(az, bz) - r) / c); j <= Math.floor((Math.max(az, bz) + r) / c); j++)
        for (const s of this.cells.get(this.key(i, j)) ?? []) {
          if (s.stamp === stamp || (skip !== undefined && s.tag === skip)) continue;
          s.stamp = stamp;
          if (segDist(ax, az, bx, bz, s.ax, s.az, s.bx, s.bz) < r + s.r) return false;
        }
    return true;
  }
}
/** Distance from a point to a segment. */
function ptSeg(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  return Math.hypot(px - ax - dx * t, pz - az - dz * t);
}
/** Distance between two segments (0 when they cross). */
function segDist(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number) {
  const cr = (ox: number, oz: number, px: number, pz: number, qx: number, qz: number) => (px - ox) * (qz - oz) - (pz - oz) * (qx - ox);
  const d1 = cr(cx, cz, dx, dz, ax, az), d2 = cr(cx, cz, dx, dz, bx, bz), d3 = cr(ax, az, bx, bz, cx, cz), d4 = cr(ax, az, bx, bz, dx, dz);
  if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
  return Math.min(ptSeg(ax, az, cx, cz, dx, dz), ptSeg(bx, bz, cx, cz, dx, dz), ptSeg(cx, cz, ax, az, bx, bz), ptSeg(dx, dz, ax, az, bx, bz));
}
function inside(x: number, z: number, ring: XZ[]) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) c = !c;
  }
  return c;
}

/** A dock as placement sees it, in metres: its line, whether it floats. */
export type Dock = { line: XZ[]; floating: boolean };
export type PlaceInput = {
  docks: Dock[];
  /** fixed piers and wharves (outlines, metres): kept clear */
  fixed: XZ[][];
  areas: { k: BakedArea['k']; ring: XZ[] }[];
  moorings: XZ[];
  /** ground (m above the sea) at a point, null where unknown */
  ground: (x: number, z: number) => number | null;
  /** the tile's size (m): boats are kept whose middle is in [0, w) × [0, h) */
  w: number; h: number;
  /** offsets for the hashes (where the tile is), so each place has its own boats */
  ox: number; oz: number;
};
/** Ground above this (m) is land: no hull there. The ground grid is coarse (~30 m), so a harbour's edge reads a little high. */
const LAND = 2.5;
/** A mooring field's bed must be at least this deep (m below mean sea level): afloat at low tide. */
const LOW_TIDE_DEPTH = -1;
/** Share of slips left empty. */
const VACANT = 0.13;

export function placeBoats(inp: PlaceInput): { boats: Float32Array; pontoons: Float32Array } {
  const boats: number[] = [], pontoons: number[] = [];
  const room = new Room();
  const { ground, w, h, ox, oz } = inp;
  const owned = (x: number, z: number) => x >= 0 && z >= 0 && x < w && z < h;
  const land = (x: number, z: number) => (ground(x, z) ?? -Infinity) > LAND;
  // Floating docks; fingers: short, one end on another dock (their slips are the main dock's).
  const floating = inp.docks.filter((d) => d.floating && d.line.length >= 2);
  const lenOf = (d: Dock) => lineLen(d.line);
  const fingers = new Set<Dock>(), lines = new Room(16);
  for (const d of floating) for (let i = 0; i + 1 < d.line.length; i++) lines.add({ ax: d.line[i].x, az: d.line[i].z, bx: d.line[i + 1].x, bz: d.line[i + 1].z, r: 0, tag: d });
  for (const d of floating) {
    if (lenOf(d) >= 25) continue;
    const touches = (p: XZ) => !lines.clear(p.x, p.z, p.x, p.z, 3, d);
    if (touches(d.line[0]) || touches(d.line[d.line.length - 1])) fingers.add(d);
  }
  const widthOf = (d: Dock) => (fingers.has(d) ? FINGER_W : DOCK_W);
  // Everything to keep clear of: every dock (as a capsule its half-width wide) and fixed pier.
  for (const d of inp.docks)
    for (let i = 0; i + 1 < d.line.length; i++) room.add({ ax: d.line[i].x, az: d.line[i].z, bx: d.line[i + 1].x, bz: d.line[i + 1].z, r: d.floating ? widthOf(d) / 2 : 2 });
  for (const ring of inp.fixed)
    for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; room.add({ ax: a.x, az: a.z, bx: b.x, bz: b.z, r: 0.5 }); }
  const add = (x: number, z: number, heading: number, length: number, type: number, seed: number, swing: number) => {
    const L2 = length / 2, bx = Math.sin(heading) * L2, bz = -Math.cos(heading) * L2;
    room.add({ ax: x - bx * 0.8, az: z - bz * 0.8, bx: x + bx * 0.8, bz: z + bz * 0.8, r: beamOf(length, type) / 2 });
    if (owned(x, z)) boats.push(x, z, heading, length, type, seed, swing);
  };

  // Floating docks: the pontoons, then slips along them, longest docks first.
  for (const d of floating) for (let i = 0; i + 1 < d.line.length; i++) {
    const a = d.line[i], b = d.line[i + 1], L = Math.hypot(b.x - a.x, b.z - a.z);
    if (L < 0.5) continue;
    const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
    if (owned(mx, mz)) pontoons.push(mx, mz, Math.atan2(b.x - a.x, -(b.z - a.z)), L + widthOf(d) * 0.5, widthOf(d));
  }
  const order = floating.map((d) => ({ d, L: lenOf(d) })).sort((p, q) => q.L - p.L);
  for (const { d } of order) {
    if (fingers.has(d)) continue;
    const half = widthOf(d) / 2;
    for (const side of [1, -1]) {
      for (let i = 0; i + 1 < d.line.length; i++) {
        const a = d.line[i], b = d.line[i + 1], L = Math.hypot(b.x - a.x, b.z - a.z);
        if (L < 1) continue;
        const ux = (b.x - a.x) / L, uz = (b.z - a.z) / L;
        // Out from the dock on this side (right of the line's direction for side 1).
        const nx = -uz * side, nz = ux * side;
        let t = 1;
        while (t < L - 1) {
          const px = a.x + ux * t, pz = a.z + uz * t;
          const h1 = hash2(Math.round(px + ox) * 0.37, Math.round(pz + oz) * 0.53), h2 = hash2(h1 * 91.3, side), h3 = hash2(h2 * 17.1, t);
          const want = pickBoat(h1, h2, 18, false);
          const beam = beamOf(want.length, want.type);
          // The room straight out from the dock (to a finger's end, the next dock, land, another boat).
          const x0 = px + nx * (half + 0.5), z0 = pz + nz * (half + 0.5);
          // The hull as a capsule from its stern to r out (rounded ends inside the hull).
          const rr = beam / 2 + 0.1;
          let reach = 0;
          for (let r = Math.ceil(2 * rr); r <= want.length + 0.01; r += 1) {
            const ex = x0 + nx * r, ez = z0 + nz * r;
            if (!room.clear(x0 + nx * rr, z0 + nz * rr, ex - nx * rr, ez - nz * rr, rr) || land(ex, ez)) break;
            reach = r;
          }
          if (reach < 5) { t += 0.5; continue; }
          const length = Math.min(want.length, reach - 0.3);
          const type = length < 6.5 && want.type !== 3 ? (h2 < 0.5 ? 3 : 1) : want.type;
          const cx = x0 + nx * (length / 2), cz = z0 + nz * (length / 2);
          if (h3 >= VACANT) {
            // Bow in (towards the dock) for most, stern in for some.
            const bowIn = h3 > 0.35;
            const heading = Math.atan2(bowIn ? -nx : nx, bowIn ? nz : -nz);
            add(cx, cz, heading, length, type, h1, 0);
          } else room.add({ ax: x0, az: z0, bx: x0 + nx * length, bz: z0 + nz * length, r: beam / 2 }); // an empty slip stays empty
          t += beam + 0.9 + 0.4 * h2;
        }
      }
    }
  }

  // Mooring fields, anchorages, single moorings.
  const clearOf = inp.areas.filter((a) => a.k === 'fairway').map((a) => a.ring);
  const swingAt = (x: number, z: number, L: number, type: number, seed: number) => {
    const g = ground(x, z);
    if (g !== null && g > LOW_TIDE_DEPTH) return false; // aground at low water (or land)
    if (clearOf.some((r) => inside(x, z, r))) return false;
    // A boat on a mooring swings round it: keep the whole circle clear.
    if (!room.clear(x, z, x, z, L * 0.55)) return false;
    add(x, z, (seed - 0.5) * 0.5, L, type, seed, 1);
    return true;
  };
  for (const a of inp.areas) {
    if (a.k !== 'mooring' && a.k !== 'anchorage') continue;
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const p of a.ring) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
    // Keep to the part that can matter to this tile.
    x0 = Math.max(x0, -100); z0 = Math.max(z0, -100); x1 = Math.min(x1, w + 100); z1 = Math.min(z1, h + 100);
    const S = a.k === 'mooring' ? 26 : 70, fill = a.k === 'mooring' ? 0.8 : 0.3;
    // A jittered grid on a world-anchored lattice (the same spots from either tile).
    for (let gz = Math.floor((z0 + oz) / S); gz * S - oz <= z1; gz++)
      for (let gx = Math.floor((x0 + ox) / S); gx * S - ox <= x1; gx++) {
        const h1 = hash2(gx * 1.13, gz * 2.71), h2 = hash2(gx * 5.3 + 1, gz * 0.7), h3 = hash2(h1 * 13.7, h2 * 3.1);
        if (h3 > fill) continue;
        const x = gx * S - ox + (h1 - 0.5) * S * 0.6, z = gz * S - oz + (h2 - 0.5) * S * 0.6;
        if (!inside(x, z, a.ring)) continue;
        const b = pickBoat(hash2(h3 * 7.7, gx), hash2(gz, h3 * 5.1), 16, true);
        swingAt(x, z, b.length, b.type, h1);
      }
  }
  for (const m of inp.moorings) {
    const h1 = hash2(Math.round(m.x + ox) * 0.71, Math.round(m.z + oz) * 0.29);
    if (h1 < 0.15) continue; // an empty buoy
    const b = pickBoat(hash2(h1 * 3.3, 1), hash2(h1 * 9.1, 2), 15, true);
    swingAt(m.x, m.z, b.length, b.type, h1);
  }
  return { boats: new Float32Array(boats), pontoons: new Float32Array(pontoons) };
}

// --- the detail tile's glue (worker)

/** A pier this near a marina or harbour POI with no baked data counts as a marina's dock (tile units are converted to metres). */
const NEAR_HARBOUR_M = 450;

/**
 * Boats for a detail tile: marks which of its piers float (they're then left
 * out of the fixed piers' drawing) and places boats along them and in the
 * mooring areas. Coordinates out: metres from the tile's north-west corner.
 *   piers: piersOf()'s, for this tile; marina: the baked data (marinaTile), or null.
 */
export function boatsOf(vt: VectorTile | null, piers: Pier[], marina: MarinaData | null, tile: { x: number; y: number; z: number },
  ground: (px: number, py: number, ext: number) => number | null, mx: (px: number, ext: number) => number, mz: (py: number, ext: number) => number): { boats: Float32Array; pontoons: Float32Array } | null {
  const ext = vt?.layers.transportation?.extent ?? 4096;
  const toM = (p: Pt): XZ => ({ x: mx(p.x, ext), z: mz(p.y, ext) });
  // Baked lon/lat → tile units → metres.
  const lon0 = lonOfZ(tile.x, tile.z), lon1 = lonOfZ(tile.x + 1, tile.z);
  const ll = (lon: number, lat: number): XZ => toM({ x: ((lon - lon0) / (lon1 - lon0)) * ext, y: (tileYf(lat, tile.z) - tile.y) * ext });
  const ring = (p: number[]) => { const o: XZ[] = []; for (let i = 0; i < p.length; i += 2) o.push(ll(p[i], p[i + 1])); return o; };
  const baked = marina ? marina.docks.map((d) => ({ f: d.f, a: d.a, line: ring(d.p) })) : [];
  const areas = marina ? marina.areas.map((a) => ({ k: a.k, ring: ring(a.p) })) : [];
  const moorings = marina ? marina.points.map((p) => ll(p[1], p[2])) : [];
  const marinas = areas.filter((a) => a.k === 'marina').map((a) => a.ring);
  // Harbour and marina POIs in the tile (for where nothing was baked).
  const harbours: XZ[] = [];
  const poi = vt?.layers.poi;
  if (poi) for (let i = 0; i < poi.length; i++) {
    const f = poi.feature(i), c = (f.properties as Record<string, unknown>).class, s = (f.properties as Record<string, unknown>).subclass;
    if (f.type === 1 && (c === 'harbor' || s === 'marina')) for (const g of f.loadGeometry()) for (const p of g) harbours.push(toM(p));
  }
  if (!piers.length && !areas.length && !moorings.length) return null;
  const docks: Dock[] = [], fixed: XZ[][] = [];
  for (const p of piers) {
    const line = p.line?.map(toM);
    if (!line) { fixed.push(p.ring.map(toM)); continue; }
    // Floating: as tagged where the baked dock along it says; else a line in or near a marina.
    let floating: boolean | null = null;
    if (baked.length) {
      const probe = [line[0], line[Math.floor(line.length / 2)], line[line.length - 1]];
      let best = Infinity, f = -1, area = 0;
      for (const b of baked) for (let i = 1; i < b.line.length; i++)
        for (const q of probe) {
          const d = ptSeg(q.x, q.z, b.line[i - 1].x, b.line[i - 1].z, b.line[i].x, b.line[i].z);
          if (d < best) { best = d; f = b.f; area = b.a; }
        }
      if (best < 6) floating = f === 1 ? true : f === 0 ? false : !area;
    }
    if (floating === null) {
      const mid = line[Math.floor(line.length / 2)];
      floating = marinas.some((r) => inside(mid.x, mid.z, r)) || harbours.some((q) => Math.hypot(q.x - mid.x, q.z - mid.z) < NEAR_HARBOUR_M);
      // A long pier out from the beach (a fishing or town pier) isn't a dock even near a harbour.
      if (floating && lineLen(line) > 350) floating = false;
    }
    if (floating) p.floating = true;
    else if (p.line) fixed.push(p.ring.map(toM));
    if (floating) docks.push({ line, floating });
  }
  if (!docks.length && !areas.length && !moorings.length) return null;
  const w = mx(ext, ext), h = mz(ext, ext);
  const out = placeBoats({
    docks, fixed, areas, moorings, w, h,
    ox: tile.x * w, oz: tile.y * h,
    ground: (x, z) => ground((x / w) * ext, (z / h) * ext, ext),
  });
  return out.boats.length || out.pontoons.length ? out : null;
}
const lineLen = (l: XZ[]) => l.reduce((s, p, i) => (i ? s + Math.hypot(p.x - l[i - 1].x, p.z - l[i - 1].z) : 0), 0);
