// Real roads for the ground: OpenStreetMap roads from the OpenMapTiles
// `transportation` layer (OpenFreeMap, the same z14 vector tiles as the
// labels and water masks), painted onto aerial imagery tiles before they
// reach the GPU. Widths are in metres by road class, so a road is as wide on
// the ground as it really is; close in (≳1 px per metre) lane markings,
// kerbs and centre lines are drawn too. Tunnels are skipped. Runs in the
// tile workers (terrain/tileWorker.ts), or on the main thread without them.

import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

/** Vector tiles stop at z14; deeper imagery tiles paint a part of their z14 ancestor. */
export const ROAD_Z = 14;
/** Imagery tiles from this zoom down get roads (z14 ≈ 7–9 m/px: major roads a pixel or two). */
export const ROAD_MIN_Z = 14;
/** Pixels per metre from which markings and kerbs are drawn. */
const MARK_PPM = 0.9;
const EARTH_M = 40075016.686;

type Pt = { x: number; y: number };
export type RoadStyle = {
  /** width on the ground (m) */
  w: number;
  /** sRGB fill */
  rgb: [number, number, number];
  alpha: number;
  /** draw order: wider and more important roads over smaller ones, bridges on top */
  rank: number;
  /** centre line: double yellow (two-way), none */
  centre: boolean;
  /** white edge lines */
  edges: boolean;
  /** lanes in this line's carriageway (dashed dividers between them) */
  lanes: number;
  /** a one-way carriageway: yellow line on its left edge */
  oneway: 0 | 1 | -1;
  /** a kerb / shoulder band either side */
  kerb: boolean;
};

const ASPHALT: [number, number, number] = [74, 75, 78];
const ASPHALT_OLD: [number, number, number] = [90, 90, 91];
const CONCRETE: [number, number, number] = [104, 103, 100];
const DIRT: [number, number, number] = [142, 124, 98];
const TRAIL: [number, number, number] = [176, 162, 136];
const BALLAST: [number, number, number] = [96, 88, 80];
const UNPAVED = new Set(['unpaved', 'gravel', 'dirt', 'ground', 'grass', 'sand', 'compacted', 'fine_gravel', 'earth', 'mud']);

/** How a transportation feature is drawn, or null when it isn't (tunnels, ferries, transit). */
export function roadStyle(p: Record<string, unknown>): RoadStyle | null {
  const cls = String(p.class ?? '');
  if (p.brunnel === 'tunnel') return null;
  const oneway = (Number(p.oneway ?? 0) === 1 ? 1 : Number(p.oneway ?? 0) === -1 ? -1 : 0) as 0 | 1 | -1;
  const ramp = Number(p.ramp ?? 0) === 1;
  const bridge = p.brunnel === 'bridge' ? 100 : 0;
  const unpaved = UNPAVED.has(String(p.surface ?? '')) || p.surface === 'unpaved';
  const road = (w2: number, w1: number, lanes1: number, rank: number, big: boolean, rgb = ASPHALT): RoadStyle => {
    if (ramp) return { w: 5.5, rgb, alpha: 0.85, rank: rank - 0.5 + bridge, centre: false, edges: true, lanes: 1, oneway: oneway || 1, kerb: false };
    return oneway
      ? { w: w1, rgb, alpha: 0.85, rank: rank + bridge, centre: false, edges: big, lanes: lanes1, oneway, kerb: !big }
      : { w: w2, rgb, alpha: 0.85, rank: rank + bridge, centre: big || rank >= 5, edges: big, lanes: 1, oneway: 0, kerb: !big };
  };
  switch (cls) {
    case 'motorway': return road(24, 11.5, 3, 9, true);
    case 'trunk': return road(17, 8.5, 2, 8, true);
    case 'primary': return road(14, 7.5, 2, 7, true);
    case 'secondary': return road(12, 7, 2, 6, false);
    case 'tertiary': return road(10, 6.5, 2, 5, false);
    case 'minor': return unpaved
      ? { w: 5, rgb: DIRT, alpha: 0.6, rank: 3 + bridge, centre: false, edges: false, lanes: 1, oneway: 0, kerb: false }
      : road(8, 5, 1, 4, false, ASPHALT_OLD);
    case 'busway': return road(8, 4.5, 1, 4, false, ASPHALT_OLD);
    case 'service': {
      const sub = String(p.service ?? '');
      // Parking aisles and driveways: the photo already shows them (and the cars); lines there only add clutter.
      if (sub === 'parking_aisle' || sub === 'driveway' || sub === 'drive-through') return null;
      const w = sub === 'alley' ? 4 : 4.5;
      return { w, rgb: unpaved ? DIRT : ASPHALT_OLD, alpha: unpaved ? 0.55 : 0.8, rank: 2 + bridge, centre: false, edges: false, lanes: 1, oneway: 0, kerb: false };
    }
    case 'raceway': return { w: 12, rgb: ASPHALT, alpha: 0.9, rank: 4 + bridge, centre: false, edges: true, lanes: 1, oneway: 0, kerb: false };
    case 'track': return { w: 3.2, rgb: DIRT, alpha: unpaved || !p.surface ? 0.5 : 0.7, rank: 1 + bridge, centre: false, edges: false, lanes: 1, oneway: 0, kerb: false };
    case 'path': {
      const sub = String(p.subclass ?? '');
      const paved = !unpaved && (sub === 'cycleway' || sub === 'footway' || sub === 'pedestrian' || p.surface === 'paved' || p.surface === 'asphalt' || p.surface === 'concrete');
      return { w: sub === 'pedestrian' ? 4 : sub === 'cycleway' ? 2.5 : 1.8, rgb: paved ? CONCRETE : TRAIL, alpha: paved ? 0.55 : 0.45, rank: 0.5 + bridge, centre: false, edges: false, lanes: 1, oneway: 0, kerb: false };
    }
    case 'rail': {
      if (p.subclass === 'subway' || p.service === 'yard' || p.service === 'siding') return null;
      return { w: 3.4, rgb: BALLAST, alpha: 0.6, rank: 1.5 + bridge, centre: false, edges: false, lanes: 1, oneway: 0, kerb: false };
    }
    default: return null;
  }
}

/** A polyline offset sideways by d (to the left of its direction, y down), mitred at the vertices. */
export function offsetLine(pts: Pt[], d: number): Pt[] {
  const n = pts.length;
  if (n < 2 || d === 0) return pts;
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[i], c = pts[Math.min(n - 1, i + 1)];
    let n1x = 0, n1y = 0, n2x = 0, n2y = 0;
    if (i > 0) { const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1; n1x = dy / l; n1y = -dx / l; }
    if (i < n - 1) { const dx = c.x - b.x, dy = c.y - b.y, l = Math.hypot(dx, dy) || 1; n2x = dy / l; n2y = -dx / l; }
    if (i === 0) { n1x = n2x; n1y = n2y; }
    if (i === n - 1) { n2x = n1x; n2y = n1y; }
    let mx = n1x + n2x, my = n1y + n2y;
    const ml = Math.hypot(mx, my);
    if (ml < 1e-6) { mx = n2x; my = n2y; } else { mx /= ml; my /= ml; }
    // Mitre length, capped so hairpins don't spike.
    const k = Math.min(3, 1 / Math.max(0.33, mx * n2x + my * n2y));
    out.push({ x: b.x + mx * d * k, y: b.y + my * d * k });
  }
  return out;
}

export type Road = { s: RoadStyle; lines: Pt[][]; x0: number; y0: number; x1: number; y1: number; shade: number };

/** The drawable roads of one vector tile (in its own tile units), in draw order. */
export function roadsOf(vt: VectorTile): { extent: number; roads: Road[] } | null {
  const L = vt.layers.transportation;
  if (!L) return null;
  const roads: Road[] = [];
  for (let i = 0; i < L.length; i++) {
    const f = L.feature(i);
    if (f.type !== 2) continue;
    const s = roadStyle(f.properties as Record<string, unknown>);
    if (!s) continue;
    const lines = f.loadGeometry() as Pt[][];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const l of lines) for (const p of l) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    const h = Math.sin(i * 12.9898 + L.length) * 43758.5453;
    roads.push({ s, lines, x0, y0, x1, y1, shade: 0.94 + 0.12 * (h - Math.floor(h)) });
  }
  roads.sort((a, b) => a.s.rank - b.s.rank);
  return { extent: L.extent, roads };
}

/** The part of a canvas 2D context the painter uses (OffscreenCanvas or a test double). */
export type Ctx = Pick<OffscreenCanvasRenderingContext2D,
  'beginPath' | 'moveTo' | 'lineTo' | 'stroke' | 'setLineDash' | 'save' | 'restore'> & {
  lineWidth: number; strokeStyle: string | CanvasGradient | CanvasPattern; globalAlpha: number;
  lineCap: CanvasLineCap; lineJoin: CanvasLineJoin;
};

/** Where an imagery tile (z, x, y, px wide) sits in the vector tile (vz, vx, vy). */
export type View = { z: number; x: number; y: number; px: number; vz: number; vx: number; vy: number };

const latOfY = (y: number, z: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180 / Math.PI;
const rgba = (c: [number, number, number], k = 1) => `rgb(${Math.round(c[0] * k)},${Math.round(c[1] * k)},${Math.round(c[2] * k)})`;

/** Paint roads (from roadsOf) onto the imagery tile in ctx. Returns how many were drawn. */
export function paintRoads(ctx: Ctx, data: { extent: number; roads: Road[] }, v: View): number {
  const k = 2 ** (v.z - v.vz);
  const s = (v.px * k) / data.extent; // tile units → canvas px
  const ox = (v.x - v.vx * k) * v.px, oy = (v.y - v.vy * k) * v.px;
  const ppm = (v.px * 2 ** v.z) / (EARTH_M * Math.cos(latOfY(v.y + 0.5, v.z) * Math.PI / 180)); // canvas px per metre
  const pad = 30 * ppm; // widest road, half
  const u0 = (ox - pad) / s, u1 = (ox + v.px + pad) / s, w0 = (oy - pad) / s, w1 = (oy + v.px + pad) / s;
  const vis = data.roads.filter((r) => r.x1 >= u0 && r.x0 <= u1 && r.y1 >= w0 && r.y0 <= w1);
  if (!vis.length) return 0;
  const toPx = (l: Pt[]) => l.map((p) => ({ x: p.x * s - ox, y: p.y * s - oy }));
  const px = vis.map((r) => r.lines.map(toPx));
  const marks = ppm >= MARK_PPM;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const path = (lines: Pt[][]) => {
    ctx.beginPath();
    for (const l of lines) l.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.stroke();
  };
  // A line w metres wide: under a pixel it fades instead of thinning, so small roads don't flicker.
  const line = (lines: Pt[][], wm: number, colour: string, alpha: number) => {
    const wp = wm * ppm;
    ctx.lineWidth = Math.max(wp, 1);
    ctx.globalAlpha = alpha * Math.min(1, wp);
    ctx.strokeStyle = colour;
    path(lines);
  };
  // Kerbs / shoulders first, all roads, so junctions merge into one surface.
  if (marks) vis.forEach((r, i) => { if (r.s.kerb) line(px[i], r.s.w + 1.2, rgba(CONCRETE, 1.25), 0.45); });
  vis.forEach((r, i) => line(px[i], r.s.w, rgba(r.s.rgb, r.shade), r.s.alpha));
  if (marks) {
    const WHITE = 'rgb(222,222,214)', YELLOW = 'rgb(214,178,60)', MW = 0.15;
    vis.forEach((r, i) => {
      const st = r.s, half = st.w / 2;
      if (!st.edges && !st.centre && st.lanes < 2) return;
      for (const l of px[i]) {
        const at = (d: number) => [offsetLine(l, d * ppm)];
        if (st.edges) {
          // One-way: yellow on the left of travel, white on the right.
          const left = st.oneway === 0 ? WHITE : YELLOW;
          const sgn = st.oneway === -1 ? -1 : 1;
          line(at(sgn * (half - 0.5)), MW, left, 0.8);
          line(at(-sgn * (half - 0.5)), MW, WHITE, 0.8);
        }
        if (st.centre) { line(at(0.18), MW, YELLOW, 0.8); line(at(-0.18), MW, YELLOW, 0.8); }
        if (st.lanes > 1) {
          ctx.setLineDash([3 * ppm, 9 * ppm]);
          for (let j = 1; j < st.lanes; j++) line(at(-half + (st.w * j) / st.lanes), MW, WHITE, 0.75);
          ctx.setLineDash([]);
        }
      }
    });
  }
  ctx.restore();
  return vis.length;
}

// ---- fetching (with a small per-thread cache: deeper tiles share their z14 ancestor)

const cache = new Map<string, Promise<{ extent: number; roads: Road[] } | null>>();
const CACHE_MAX = 48;

export function roadTile(urlTemplate: string, z: number, x: number, y: number) {
  const key = `${z}/${x}/${y}`;
  const have = cache.get(key);
  if (have) { cache.delete(key); cache.set(key, have); return have; }
  const url = urlTemplate.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
  const p = fetch(url)
    .then((r) => (r.ok ? r.arrayBuffer() : null))
    .then((b) => (b ? roadsOf(new VectorTile(new PbfReader(new Uint8Array(b)))) : null))
    .catch(() => null);
  cache.set(key, p);
  void p.then((v) => { if (!v) cache.delete(key); }); // retry failures later
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return p;
}

/** The imagery tile (z, x, y) with its roads painted on, or the bitmap as it was
 *  when there are none (or they can't be had). Closes the input when it returns a new one. */
export async function withRoads(img: ImageBitmap, urlTemplate: string, z: number, x: number, y: number): Promise<ImageBitmap> {
  if (z < ROAD_MIN_Z) return img;
  const d = z - ROAD_Z;
  const data = await roadTile(urlTemplate, ROAD_Z, x >> d, y >> d);
  if (!data || !data.roads.length) return img;
  const c = new OffscreenCanvas(img.width, img.height);
  const ctx = c.getContext('2d');
  if (!ctx) return img;
  ctx.drawImage(img, 0, 0);
  const n = paintRoads(ctx, data, { z, x, y, px: img.width, vz: ROAD_Z, vx: x >> d, vy: y >> d });
  if (!n) return img;
  img.close();
  return c.transferToImageBitmap();
}

/** Roads on or off: ?roads=0 / localStorage tl-roads=0 turns them off (for comparing). */
export function roadsWanted() {
  if (typeof window === 'undefined') return true;
  const q = new URLSearchParams(window.location.search).get('roads');
  if (q) return q !== '0';
  try { return localStorage.getItem('tl-roads') !== '0'; } catch { return true; }
}
