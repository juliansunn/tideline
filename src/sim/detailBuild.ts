// Builds one z14 detail tile's geometry from its raw data: buildings
// extruded from vector-tile footprints (OpenStreetMap, then Overture's
// footprints from other sources), and tree instances from canopy cover or,
// where there is none, mapped woods. Pure and self-contained so it runs in a
// worker (detailWorker.ts); the ground comes in as a grid sampled on the
// main thread, since the scene's height data lives there.

import { buildingStyle, FootprintTags, towerSlope } from './buildingStyle';
import { buildingPalette } from './buildingPalette';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { DataUtils, ShapeUtils, Vector2 } from 'three';
import { CANOPY_PX, canopySpots } from './canopy';
import { offsetLine, roadStyle } from './roads';
import { roofProfile } from './roofProfiles';
import { minRect, smoothWallNormals, type Rect } from './geom';
import { ABS, BRIDGE, FLAT, PIER, TALLER, packSolids, type Solids, type SolidsInput } from './solids';
import { maskVector, OpenMask, photoTrees, treeLike } from './treeSpots';
import { insetRing } from './sports';
import { RoofAtlas, type Atlas } from './roofAtlas';
import { addBigBridges, laidIn, nearBigTower, onBigBridge, type Laid } from './bigBridges';
import { boatsOf, type MarinaData } from './boats/placement';
import { surfaceOf, type RoadSurface } from './roadSurface';
import { trimOf, type TrimBudget } from './buildingTrim';
export { minRect, type Rect } from './geom';

const Z = 14;
const D = Math.PI / 180;
export const MAX_TREES = 12000;
/** Canopy area per drawn tree (m²): roughly one rendered crown. */
const M2_PER_TREE = 110;
/** Ground grid samples per side (tile corners included). */
export const GROUND_N = 65;
/** Lite (far) tiles keep buildings mapped at least this tall (m), or this big (m²). */
const LITE_TALL = 12;
const LITE_AREA = 1500;

type Pt = { x: number; y: number };
const lonOf = (x: number) => (x / 2 ** Z) * 360 - 180;
const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** Z))) / D;
const hash = (n: number) => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); };
const hex = (c: string): [number, number, number] => { const n = parseInt(c.slice(1, 7), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
// sRGB hex → linear, as THREE.Color.set does with colour management on.
const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const colour = (c: string) => hex(c).map(lin) as [number, number, number];
const roofColors = new Map(Object.entries({
  roof_tiles: '#b86442', slate: '#60646a', metal: '#aaaeb2', tar_paper: '#575658', gravel: '#aba498', solar_panels: '#37445a',
}).map(([key, value]) => [key, colour(value)]));
const CONCRETE = colour('#b4b0a8');
/** Roof photo colour → albedo: the photo already has the sun in it, the shader lights it again. */
const ROOF_GAIN = 1.1;
/** Canopy photo colour → crown albedo: the photo's canopy is darkened by its own shade, which the shader adds back. */
export const TREE_GAIN = 2.7;

/** A decoded aerial photo of the whole tile (RGBA rows from the north-west, Web Mercator so tile fractions map linearly). */
export type Img = { data: Uint8ClampedArray; w: number; h: number };

/** Decode a JPEG/PNG to pixels (worker or main thread). */
export async function decodeImage(buf: ArrayBuffer): Promise<Img | null> {
  try {
    // No colour-space or alpha conversion: the bytes as encoded (sRGB photos, opaque).
    const bmp = await createImageBitmap(new Blob([buf]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    return { data: ctx.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
  } catch {
    return null;
  }
}

/** A roof's colour (linear) from the photo: the middle half by brightness of
 *  the pixels inside the footprint shrunk towards its centre (keeps off eaves,
 *  shadows and the yard). Ring in tile fractions. Null where the photo has nothing. */
const ROOF_KEYS = new Float64Array(4096);
/** sRGB byte → linear */
const LIN8 = Float32Array.from({ length: 256 }, (_, v) => lin(v / 255));
export function roofColour(img: Img, ring: Pt[]): [number, number, number] | null {
  let cx = 0, cy = 0;
  const n = ring.length > 1 && ring[0].x === ring[ring.length - 1].x && ring[0].y === ring[ring.length - 1].y ? ring.length - 1 : ring.length;
  for (let k = 0; k < n; k++) { cx += ring[k].x; cy += ring[k].y; }
  cx /= n; cy /= n;
  const s = ring.map((p) => ({ x: (cx + (p.x - cx) * 0.7) * img.w, y: (cy + (p.y - cy) * 0.7) * img.h }));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of s) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const i0 = Math.max(0, Math.floor(x0)), j0 = Math.max(0, Math.floor(y0)), i1 = Math.min(img.w - 1, Math.floor(x1)), j1 = Math.min(img.h - 1, Math.floor(y1));
  const step = Math.max(1, Math.ceil(Math.sqrt(((i1 - i0 + 1) * (j1 - j0 + 1)) / 600)));
  // Samples as brightness × 2²² + pixel index: one numeric sort orders them by
  // brightness, then in scan order (as a stable sort of the samples would).
  const keys = ROOF_KEYS;
  let n0 = 0;
  const take = (i: number, j: number) => {
    const o = (j * img.w + i) * 4, r = img.data[o], g = img.data[o + 1], b = img.data[o + 2];
    if (Math.max(r, g, b) < 10) return; // no photo here
    if (treeLike(r, g, b) > 0.4) return; // a tree over the roof
    if (n0 < keys.length) keys[n0++] = (30 * r + 59 * g + 11 * b) * 4194304 + (o >> 2);
  };
  // Row by row: the spans inside the shrunk footprint (crossings), sampled every step.
  const xs: number[] = [];
  for (let j = j0; j <= j1; j += step) {
    const py = j + 0.5;
    xs.length = 0;
    for (let a = 0, k = s.length - 1; a < s.length; k = a++) {
      const p = s[a], q = s[k];
      if (p.y > py !== q.y > py) xs.push(((q.x - p.x) * (py - p.y)) / (q.y - p.y) + p.x);
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      // i + 0.5 strictly between the crossings, on the step grid from i0.
      let i = Math.max(i0, Math.ceil(xs[k] - 0.5));
      i = i0 + Math.ceil((i - i0) / step) * step;
      for (; i <= i1 && i + 0.5 < xs[k + 1]; i += step) if (i + 0.5 > xs[k]) take(i, j);
    }
  }
  if (n0 < 3) {
    const i = Math.floor(cx * img.w), j = Math.floor(cy * img.h);
    if (i < 0 || j < 0 || i >= img.w || j >= img.h) return null;
    take(i, j);
  }
  if (!n0) return null;
  const px = keys.subarray(0, n0).sort();
  const a = Math.floor(n0 * 0.25), b = Math.max(a + 1, Math.ceil(n0 * 0.75));
  const out: [number, number, number] = [0, 0, 0];
  for (let k = a; k < b; k++) { const o = (px[k] % 4194304) * 4; for (let c = 0; c < 3; c++) out[c] += LIN8[img.data[o + c]]; }
  const c = out.map((v) => (v / (b - a)) * ROOF_GAIN) as [number, number, number];
  // Most roofs are near grey (shingle, tar, metal); the photo's colour cast
  // reads as olive on them. Pull towards grey, but keep red tile red.
  if (c[0] > c[1] * 1.35 && c[0] > c[2] * 1.5) return c;
  const L = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return c.map((v) => L + (v - L) * 0.45) as [number, number, number];
}

/** A pitched roof over a rectangle: eaves at height eave (overhanging by over),
 *  ridge along the long side, slope tan. Hipped (four slopes) or gabled (two
 *  slopes and two wall-coloured gable ends). Triangles as x, y, z lists. */
export function pitchedRoof(r: Rect, eave: number, tan: number, hip: boolean, over = 0.35, shape?: unknown) {
  const vx = -r.uz, vz = r.ux;
  const P = (s: number, t: number, y: number) => [r.cx + r.ux * s + vx * t, y, r.cz + r.uz * s + vz * t];
  const A = r.a + over, B = r.b + over, ye = eave - over * tan, yr = eave + r.b * tan;
  const roof: number[] = [], gable: number[] = [];
  const tri = (out: number[], ...p: number[][]) => { for (const q of p) out.push(...q); };
  const quad = (out: number[], a: number[], b: number[], c: number[], d: number[]) => { tri(out, a, b, c); tri(out, a, c, d); };
  if (shape === 'pyramidal') {
    for (const d of [-1, 1]) {
      tri(roof, P(-A, d*B, ye), P(A, d*B, ye), P(0, 0, yr));
      tri(roof, P(d*A, -B, ye), P(d*A, B, ye), P(0, 0, yr));
    }
    return { roof, gable };
  }
  if (shape === 'skillion') {
    quad(roof, P(-A,-B,ye), P(A,-B,ye), P(A,B,yr), P(-A,B,yr));
    quad(gable, P(-A,B,eave), P(A,B,eave), P(A,B,yr), P(-A,B,yr));
    for (const d of [-1,1]) tri(gable, P(d*A,-B,eave), P(d*A,B,eave), P(d*A,B,yr));
    return { roof, gable };
  }
  if (shape === 'mansard') {
    const a = A - B * 0.3, b = B * 0.7, h = eave + (yr - eave) * 0.8;
    for (const d of [-1,1]) {
      quad(roof, P(-A,d*B,ye), P(A,d*B,ye), P(a,d*b,h), P(-a,d*b,h));
      quad(roof, P(d*A,-B,ye), P(d*A,B,ye), P(d*a,b,h), P(d*a,-b,h));
    }
    roof.push(...pitchedRoof({ ...r, a, b }, h, (yr-h)/b, true, 0).roof);
    return { roof, gable };
  }
  const L = hip ? Math.max(0, A - B) : A;
  for (const sd of [1, -1]) quad(roof, P(-A, sd * B, ye), P(A, sd * B, ye), P(L, 0, yr), P(-L, 0, yr));
  for (const e of [1, -1]) {
    if (hip) tri(roof, P(e * A, B, ye), P(e * A, -B, ye), P(e * L, 0, yr));
    else tri(gable, P(e * r.a, r.b, eave), P(e * r.a, -r.b, eave), P(e * r.a, 0, yr));
  }
  return { roof, gable };
}

/** Overture features worth adding next to the OpenStreetMap ones: footprints from other sources. */
export function isExtraBuilding(props: Record<string, unknown>) {
  return props['@geometry_source'] !== 'OpenStreetMap' && props.is_underground !== true;
}

/** Height in metres from Overture's attributes (height, else floors, else a small default). */
export function overtureHeight(props: Record<string, unknown>) {
  const h = Number(props.height);
  if (h > 0) return h;
  const f = Number(props.num_floors);
  if (f > 0) return f * 3.2;
  return 6;
}

function insideRing(px: number, py: number, ring: Pt[]) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}
const ringArea = (r: Pt[]) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j].x - r[i].x) * (r[j].y + r[i].y); return s / 2; };

/** Group rings into polygons: outer rings followed by their holes (opposite winding). */
function polygons(rings: Pt[][]) {
  const out: Array<{ outer: Pt[]; holes: Pt[][] }> = [];
  let sign = 0;
  for (const r of rings) {
    const a = ringArea(r);
    if (a === 0) continue;
    if (!sign) sign = Math.sign(a);
    if (Math.sign(a) === sign) out.push({ outer: r, holes: [] });
    else out[out.length - 1]?.holes.push(r);
  }
  return out;
}

/** Flat normals and triangle indices. Quads share their two diagonal corners
 *  within each face, saving two vertex shader runs per quad in each pass.
 *  Absolute-height vertices (size < 0) stand at y + their own height. */
function buildingFaces(pos: Float32Array, quads: number[], curves: number[], gnd: number[], siz: number[], exag: number) {
  const n = new Float32Array(pos.length);
  const count = pos.length / 3;
  // 65535 is the fixed restart index for UNSIGNED_SHORT.
  const index = new (count <= 65535 ? Uint16Array : Uint32Array)(count + 2 * quads.length);
  const y = (v: number) => pos[v * 3 + 1] + (siz[v] < 0 ? gnd[v] * exag : 0);
  for (let v = 0, face = 0, j = 0; v < count;) {
    const i = v * 3;
    const quad = quads[face] === v;
    index[j++] = v; index[j++] = v + 1; index[j++] = v + 2;
    if (quad) {
      index[j++] = v; index[j++] = v + 2; index[j++] = v + 3;
      face++;
    }
    const ux = pos[i + 3] - pos[i], uy = y(v + 1) - y(v), uz = pos[i + 5] - pos[i + 2];
    const vx = pos[i + 6] - pos[i], vy = y(v + 2) - y(v), vz = pos[i + 8] - pos[i + 2];
    let cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const l = Math.hypot(cx, cy, cz) || 1;
    cx /= l; cy /= l; cz /= l;
    const vertices = quad ? 4 : 3;
    for (let k = 0; k < 3 * vertices; k += 3) { n[i + k] = cx; n[i + k + 1] = cy; n[i + k + 2] = cz; }
    v += vertices;
  }
  for (let i = 0; i < curves.length; i += 2) smoothWallNormals(n, curves[i], curves[i+1]);
  return { normal: packSnorm8(n), index };
}

/** Ground at bridge vertices and supports, in tile fractions and metres. */
type BridgeSample = { u: number; v: number; h: number | null };

export type BuildInput = {
  bridgeSamples?: BridgeSample[];
  x: number; y: number;
  /** OpenFreeMap and Overture z14 vector tiles */
  osm: ArrayBuffer | null; overture: ArrayBuffer | null;
  /** canopy cover percent (CANOPY_PX², row-major from the north-west), when trees are wanted */
  cover: Uint8Array | null;
  withTrees: boolean;
  /** far off (Detail's far ring): only the big and tall buildings, plain boxes; no lamps, roads or trees */
  lite?: boolean;
  /** parapets and rooftop units (default on): only near the eye, where they're more
   *  than a pixel; they're over half the vertices of a dense tile */
  roofDetail?: boolean;
  /** metres per degree (local frame) */
  sx: number; sy: number;
  exag: number;
  /** ground height (m) on a GROUND_N² grid over the tile (u east, v south as tile fractions); NaN where unknown */
  ground: Float32Array;
  /** aerial photo of the tile, for roof colours: encoded (decoded in the worker) or decoded */
  roofJpg?: ArrayBuffer | null;
  roofImg?: Img | null;
  /** a sharper photo for the roofs' texture (falls back to roofImg) */
  atlasJpg?: ArrayBuffer | null;
  atlasImg?: Img | null;
  /** where boats moor, baked from OpenStreetMap (boats/placement.ts marinaTile), when there is any */
  marina?: MarinaData | null;
};
/** roofUv: where each vertex's roof is in roofAtlas (−1 where it has none).
 *  Packed small for the upload (a town is millions of vertices): normal as
 *  normalized bytes, color as half floats, roofUv as normalized shorts. */
export type Buildings = { index: Uint16Array | Uint32Array; style: Uint8Array; position: Float32Array | Int16Array; normal: Int8Array; color: Uint16Array; facade: Float32Array | Int16Array; /** what position and facade are multiplied by in the shader (1: floats) */ q: [number, number]; aGround: Float32Array; aAnchor: Float32Array; aSize: Float32Array; roofUv: Int16Array; /** of everything but color and roofUv: equal → a photo rebuild changes only those two */ shape: number };
/** FNV-1a over some arrays' bytes (4 at a time). */
function hashArrays(arrs: ArrayBufferView[]) {
  let h = 0x811c9dc5;
  for (const a of arrs) {
    const n4 = a.byteLength >> 2, w = new Uint32Array(a.buffer, a.byteOffset, n4), bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    for (let i = 0; i < n4; i++) h = Math.imul(h ^ w[i], 0x01000193);
    for (let i = n4 * 4; i < a.byteLength; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
    h = Math.imul(h ^ a.byteLength, 0x01000193);
  }
  return h >>> 0;
}
/** Metres as shorts in steps of 1/scale (6 cm for positions), or null when one doesn't fit. */
const packQ = (a: Float32Array, scale: number) => {
  const o = new Int16Array(a.length);
  for (let i = 0; i < a.length; i++) { const v = Math.round(a[i] * scale); if (v > 32767 || v < -32768) return null; o[i] = v; }
  return o;
};
const POS_Q = 16, FAC_Q = 8;
const packSnorm8 = (a: Float32Array) => { const o = new Int8Array(a.length); for (let i = 0; i < a.length; i++) o[i] = Math.round(Math.max(-1, Math.min(1, a[i])) * 127); return o; };
const packSnorm16 = (a: Float32Array) => { const o = new Int16Array(a.length); for (let i = 0; i < a.length; i++) o[i] = Math.round(Math.max(-1, Math.min(1, a[i])) * 32767); return o; };
const packHalf = (a: ArrayLike<number>) => {
  const o = new Uint16Array(a.length);
  // Colours repeat run after run (a building's walls, its roof): convert once per run.
  let last = NaN, h = 0;
  for (let i = 0; i < a.length; i++) { const v = a[i]; if (v !== last) { last = v; h = DataUtils.toHalfFloat(v); } o[i] = h; }
  return o;
};
export type Trees = { aInst: Float32Array; aShape: Float32Array; aTint: Float32Array; aRank: Float32Array };
/** Streetlights: x, ground, z, code per lamp (code: pool radius in m, negative for sodium orange);
 *  lampArm: per lamp, the unit direction (x, z) from the road out to its pole. */
/** roofAtlas: the roofs cut out of the aerial photo and packed (roofAtlas.ts), RGBA rows from the top */
/** roads: drivable roads for the traffic layer (roadsOf), packed. */
export type BuildOutput = { bridgeSamples: BridgeSample[]; buildings: Buildings | null; trees: (Trees | null)[]; lamps: Float32Array | null; lampArm: Float32Array | null; roofAtlas: Atlas | null; roads: Float32Array | null; /** the roads' surface near the eye (roadSurface.ts), with roofDetail only */ surface?: RoadSurface | null; /** moored boats and floating pontoons (boats/placement.ts) */ boats?: { boats: Float32Array; pontoons: Float32Array } | null; /** what can be flown into */ solids: Solids | null; /** worker time to decode and build (ms), and per stage */ ms?: number; stages?: Record<string, number> };

/** Every typed array in an output, for transfer. */
export const transferables = (o: BuildOutput) => [
  ...(o.buildings ? (Object.values(o.buildings).filter((v) => ArrayBuffer.isView(v)) as ArrayBufferView[]) : []),
  ...o.trees.flatMap((t) => (t ? Object.values(t) : [])),
  ...(o.lamps ? [o.lamps] : []),
  ...(o.lampArm ? [o.lampArm] : []),
  ...(o.roads ? [o.roads] : []),
  ...(o.surface ? Object.values(o.surface) : []),
  ...(o.boats ? [o.boats.boats, o.boats.pontoons] : []),
  ...(o.roofAtlas ? [o.roofAtlas.data] : []),
  ...(o.solids ? (Object.values(o.solids).filter((v) => ArrayBuffer.isView(v)) as ArrayBufferView[]) : []),
].map((a) => a.buffer);

function hsl(h: number, s: number, l: number): [number, number, number] {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [lin(f(h + 1 / 3)), lin(f(h)), lin(f(h - 1 / 3))];
}

type Sink = {
  ext: number;
  mx: (px: number, ext: number) => number; mz: (py: number, ext: number) => number;
  ground: (px: number, py: number, ext: number) => number | null;
  exag: number;
  pos: number[]; col: number[]; fac: number[]; gnd: number[]; anc: number[]; siz: number[];
  /** what can be flown into: an outline, the height it stands on (m above the sea), and its range over that */
  solid?: (ring: { x: number; z: number }[], ground: number, bottom: number, top: number) => void;
};

/** Deck markings (roads.ts colours, sRGB as the deck's top): width (m), height over the deck (m). */
const MARK_WHITE = [222 / 255, 222 / 255, 214 / 255], MARK_YELLOW = [214 / 255, 178 / 255, 60 / 255];
const MARK_W = 0.2, MARK_Y = 0.03;

/** A bridge's deck height (m) at each point of its line (tile units in line,
 *  metres in M): straight between the heights of the ground at its two ends
 *  (one end in the next tile: level with the other), at the real height on
 *  one of the big bridges, never under the ground. Shared by the decks drawn
 *  (addBridges) and the cars on them (roadsOf), so cars ride on the deck. */
function deckOf(line: Pt[], M: { x: number; y: number }[], ext: number, ground: Sink['ground'], laid: Laid[]) {
  const g = (q: Pt) => ground(q.x, q.y, ext);
  const inside = (q: Pt) => q.x > 8 && q.y > 8 && q.x < ext - 8 && q.y < ext - 8;
  const end = (q: Pt) => (inside(q) ? Math.max(0.5, g(q) ?? 0.5) + 0.3 : null);
  let h0 = end(line[0]), h1 = end(line[line.length - 1]);
  h0 ??= h1 ?? 6; h1 ??= h0;
  const at = [0];
  for (let j = 1; j < M.length; j++) at.push(at[j - 1] + Math.hypot(M[j].x - M[j - 1].x, M[j].y - M[j - 1].y));
  const len = at[at.length - 1] || 1;
  const deck = M.map((q, j) => {
    const own = h0 + ((h1 - h0) * at[j]) / len, b = onBigBridge(laid, q.x, q.y);
    return Math.max(b ? b.h * b.w + own * (1 - b.w) : own, (g(line[j]) ?? -Infinity) + 0.3);
  });
  return { at, len, deck };
}

/** Bridges from the OpenMapTiles transportation layer as decks in the air:
 *  a deck as wide as the road (roads.ts), parapets, and piers where it's high
 *  over the ground or water. The deck runs straight between the heights of the
 *  ground at its two ends (one end in the next tile: level with the other).
 *  Vertices are absolute (aGround = deck height, aSize < 0: see BUILDING_VS),
 *  never below the drawn ground. */
function addBridges(vt: VectorTile | null, k: Sink, laid: Laid[] = []) {
  const tl = vt?.layers.transportation;
  if (!tl) return;
  const { ext, mx, mz, ground, exag } = k;
  const add = (x: number, y: number, z: number, deck: number, c: readonly number[], ax: number, az: number, size: number) => {
    k.pos.push(x, y, z); k.col.push(c[0], c[1], c[2]); k.fac.push(-1, -1); k.gnd.push(deck); k.anc.push(ax, az); k.siz.push(-size);
  };
  for (let i = 0; i < tl.length; i++) {
    const f = tl.feature(i);
    if (f.type !== 2) continue;
    const p = f.properties as Record<string, unknown>;
    if (p.brunnel !== 'bridge') continue;
    const st = roadStyle({ ...p, brunnel: undefined });
    if (!st) continue;
    // The deck's top as the road is painted on the ground (roads.ts): its sRGB
    // fill taken as is, since under the terrain's light (FAR_LOOK in
    // detail.ts) a raw sRGB colour lands about where litColor puts it.
    const top = st.rgb.map((v) => v / 255);
    const half = st.w / 2 + 0.5;
    // [offset from the centre (m, + left), width, colour] per line; a bit wider than painted, so they hold up farther off
    const marks: Array<[number, number, readonly number[]]> = [];
    const hw = st.w / 2;
    if (st.edges) {
      const sgn = st.oneway === -1 ? -1 : 1; // one-way: yellow on the left of travel
      marks.push([sgn * (hw - 0.5), MARK_W, st.oneway ? MARK_YELLOW : MARK_WHITE], [-sgn * (hw - 0.5), MARK_W, MARK_WHITE]);
    }
    if (st.centre) marks.push([0.18, MARK_W, MARK_YELLOW], [-0.18, MARK_W, MARK_YELLOW]);
    for (let j = 1; j < st.lanes; j++) marks.push([-hw + (st.w * j) / st.lanes, MARK_W, MARK_WHITE]);
    for (const line of f.loadGeometry() as Pt[][]) {
      if (line.length < 2) continue;
      const g = (q: Pt) => ground(q.x, q.y, ext);
      const M = line.map((q) => ({ x: mx(q.x, ext), y: mz(q.y, ext) }));
      const { at, len, deck } = deckOf(line, M, ext, ground, laid);
      const Lf = offsetLine(M, half), Rt = offsetLine(M, -half);
      const mid = M[Math.floor(M.length / 2)];
      const size = Math.max(15, Math.min(len, 200) * 0.5);
      for (let j = 0; j < M.length - 1; j++) {
        const qx = (line[j].x + line[j + 1].x) / 2, qy = (line[j].y + line[j + 1].y) / 2;
        if (qx < 0 || qy < 0 || qx >= ext || qy >= ext) continue; // the neighbouring tile draws it
        const d0 = deck[j], d1 = deck[j + 1];
        const A = Lf[j], B = Lf[j + 1], C = Rt[j + 1], E = Rt[j];
        // Solid in lengths of 20 m or less, each at its own height (a long span climbs).
        const nk = Math.max(1, Math.ceil(Math.hypot(B.x - A.x, B.y - A.y) / 20));
        for (let q = 0; q < nk; q++) {
          const f0 = q / nk, f1 = (q + 1) / nk, L = (P: Pt, Q: Pt, f: number) => ({ x: P.x + (Q.x - P.x) * f, z: P.y + (Q.y - P.y) * f });
          k.solid?.([L(A, B, f0), L(A, B, f1), L(E, C, f1), L(E, C, f0)], d0 + (d1 - d0) * (f0 + f1) / 2, -1.4, 0.9);
        }
        // deck
        add(A.x, 0, A.y, d0, top, mid.x, mid.y, size); add(B.x, 0, B.y, d1, top, mid.x, mid.y, size); add(C.x, 0, C.y, d1, top, mid.x, mid.y, size);
        add(A.x, 0, A.y, d0, top, mid.x, mid.y, size); add(C.x, 0, C.y, d1, top, mid.x, mid.y, size); add(E.x, 0, E.y, d0, top, mid.x, mid.y, size);
        // markings as on the painted road (roads.ts): white edge lines (yellow
        // on a one-way's left), a double yellow centre line, lane dividers
        for (const [d, w, c] of marks) {
          const P = offsetLine(M, d + w / 2), Q = offsetLine(M, d - w / 2);
          add(P[j].x, MARK_Y, P[j].y, d0, c, mid.x, mid.y, size); add(P[j + 1].x, MARK_Y, P[j + 1].y, d1, c, mid.x, mid.y, size); add(Q[j + 1].x, MARK_Y, Q[j + 1].y, d1, c, mid.x, mid.y, size);
          add(P[j].x, MARK_Y, P[j].y, d0, c, mid.x, mid.y, size); add(Q[j + 1].x, MARK_Y, Q[j + 1].y, d1, c, mid.x, mid.y, size); add(Q[j].x, MARK_Y, Q[j].y, d0, c, mid.x, mid.y, size);
        }
        // edges: the deck's side and a parapet in one
        for (const [S, T] of [[A, B], [E, C]]) {
          add(S.x, -1.4, S.y, d0, CONCRETE, mid.x, mid.y, size); add(T.x, -1.4, T.y, d1, CONCRETE, mid.x, mid.y, size); add(T.x, 0.9, T.y, d1, CONCRETE, mid.x, mid.y, size);
          add(S.x, -1.4, S.y, d0, CONCRETE, mid.x, mid.y, size); add(T.x, 0.9, T.y, d1, CONCRETE, mid.x, mid.y, size); add(S.x, 0.9, S.y, d0, CONCRETE, mid.x, mid.y, size);
        }
      }
      // piers every ~35 m where the deck is well above what's under it
      for (let s = 17; s < len - 5; s += 35) {
        let j = 0;
        while (j < at.length - 2 && at[j + 1] < s) j++;
        const t = (s - at[j]) / (at[j + 1] - at[j] || 1);
        const px = line[j].x + (line[j + 1].x - line[j].x) * t, py = line[j].y + (line[j + 1].y - line[j].y) * t;
        if (px < 0 || py < 0 || px >= ext || py >= ext) continue;
        const d = deck[j] + (deck[j + 1] - deck[j]) * t;
        if (onBigBridge(laid, mx(px, ext), mz(py, ext))?.spans) continue; // hung from its towers
        const under = Math.max(-8, g({ x: px, y: py }) ?? 0);
        if (d - Math.max(0, under) < 2.5) continue;
        let ux = M[j + 1].x - M[j].x, uz = M[j + 1].y - M[j].y;
        const l = Math.hypot(ux, uz) || 1;
        ux /= l; uz /= l;
        const cx = mx(px, ext), cz = mz(py, ext), a = 0.8, b = half * 0.6, y0 = -(d - under) * exag - 1;
        const cs = [[a, b], [a, -b], [-a, -b], [-a, b]].map(([s1, t1]) => ({ x: cx + ux * s1 - uz * t1, z: cz + uz * s1 + ux * t1 }));
        k.solid?.(cs, d, y0, -1.4);
        for (let m = 0; m < 4; m++) {
          const S = cs[m], T = cs[(m + 1) % 4];
          add(S.x, y0, S.z, d, CONCRETE, mid.x, mid.y, size); add(T.x, y0, T.z, d, CONCRETE, mid.x, mid.y, size); add(T.x, -1.4, T.z, d, CONCRETE, mid.x, mid.y, size);
          add(S.x, y0, S.z, d, CONCRETE, mid.x, mid.y, size); add(T.x, -1.4, T.z, d, CONCRETE, mid.x, mid.y, size); add(S.x, -1.4, S.z, d, CONCRETE, mid.x, mid.y, size);
        }
      }
    }
  }
}

/** Piers and wharves (OpenMapTiles transportation class "pier"): a timber
 *  deck above the water on pilings. The terrain under them is the sea floor
 *  (or the sea), so without this they'd sit under water. Polygons as mapped;
 *  pier lines get a 4 m walkway. Deck height: level with the land it leaves
 *  from, at least 4.5 m (above high water), at most 8 m. */
/** line: as mapped, for a pier mapped as a line; floating: a marina's pontoon (boats/placement.ts boatsOf), drawn by the boats layer at the water's level. */
export type Pier = { ring: Pt[]; deck: number; line?: Pt[]; floating?: boolean };
const PIER_WOOD = colour('#a09382'), PILING = colour('#4d443b');
export function piersOf(vt: VectorTile | null, ground: Sink['ground'], mx: Sink['mx'], mz: Sink['mz']): Pier[] {
  const tl = vt?.layers.transportation;
  if (!tl) return [];
  const ext = tl.extent, out: Pier[] = [];
  const deckFor = (ring: Pt[]) => {
    let land = -Infinity;
    for (const p of ring) { const g = ground(p.x, p.y, ext); if (g !== null && p.x >= 0 && p.y >= 0 && p.x <= ext && p.y <= ext) land = Math.max(land, g); }
    return Math.min(8, Math.max(4.5, land + 0.4));
  };
  for (let i = 0; i < tl.length; i++) {
    const f = tl.feature(i);
    if ((f.properties as Record<string, unknown>).class !== 'pier') continue;
    if (f.type === 3) for (const poly of polygons(f.loadGeometry() as Pt[][])) out.push({ ring: poly.outer, deck: deckFor(poly.outer) });
    else if (f.type === 2) for (const line of f.loadGeometry() as Pt[][]) {
      if (line.length < 2) continue;
      // A walkway: the line widened to a thin polygon (in tile units).
      const k = ext / mx(ext, ext), M = line.map((q) => ({ x: q.x, y: q.y }));
      const L = offsetLine(M, 2 * k), R = offsetLine(M, -2 * k);
      const ring = [...L, ...R.reverse()];
      out.push({ ring, deck: deckFor(ring), line: M });
    }
  }
  void mz;
  return out;
}
export function pierAt(piers: Pier[], px: number, py: number): Pier | null {
  for (const p of piers) if (insideRing(px, py, p.ring)) return p;
  return null;
}

/** The decks: top, a fascia round the edge, a thin rail, and pilings on a ~7 m grid. Absolute heights (aSize < 0). */
function addPiers(piers: Pier[], k: Sink) {
  const { ext, mx, mz, ground, exag } = k;
  const add = (x: number, y: number, z: number, deck: number, c: readonly number[], ax: number, az: number, size: number) => {
    k.pos.push(x, y, z); k.col.push(c[0], c[1], c[2]); k.fac.push(-1, -1); k.gnd.push(deck); k.anc.push(ax, az); k.siz.push(-size);
  };
  let pilings = 0;
  for (const { ring, deck } of piers) {
    if (ring.length < 3) continue;
    const M = ring.map((q) => ({ x: mx(q.x, ext), y: mz(q.y, ext) }));
    let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
    for (const p of M) { bx0 = Math.min(bx0, p.x); bx1 = Math.max(bx1, p.x); bz0 = Math.min(bz0, p.y); bz1 = Math.max(bz1, p.y); }
    const ax = (bx0 + bx1) / 2, az = (bz0 + bz1) / 2, size = Math.max(20, Math.hypot(bx1 - bx0, bz1 - bz0) * 0.5);
    // The deck can be flown into, or landed on. (The rail and pilings are too slight to count.)
    k.solid?.(M.map((p) => ({ x: p.x, z: p.y })), deck, -1.0, 0.05);
    const owned = (q: Pt) => q.x >= 0 && q.y >= 0 && q.x < ext && q.y < ext;
    // Deck top (triangles this tile owns: by centroid).
    const tris = ShapeUtils.triangulateShape(M.map((p) => new Vector2(p.x, p.y)), []);
    for (const t of tris) {
      const c = { x: (ring[t[0]].x + ring[t[1]].x + ring[t[2]].x) / 3, y: (ring[t[0]].y + ring[t[1]].y + ring[t[2]].y) / 3 };
      if (!owned(c)) continue;
      for (const idx of t) add(M[idx].x, 0, M[idx].y, deck, PIER_WOOD, ax, az, size);
    }
    // Edges: the deck's side (1 m of beam) and a slim rail floating on posts' height.
    for (let j = 0; j < M.length; j++) {
      const a = M[j], b = M[(j + 1) % M.length];
      if (!owned({ x: (ring[j].x + ring[(j + 1) % M.length].x) / 2, y: (ring[j].y + ring[(j + 1) % M.length].y) / 2 })) continue;
      for (const [y0, y1, c] of [[-1.0, 0.05, PILING], [0.85, 1.0, PIER_WOOD]] as const) {
        add(a.x, y0, a.y, deck, c, ax, az, size); add(b.x, y0, b.y, deck, c, ax, az, size); add(b.x, y1, b.y, deck, c, ax, az, size);
        add(a.x, y0, a.y, deck, c, ax, az, size); add(b.x, y1, b.y, deck, c, ax, az, size); add(a.x, y1, a.y, deck, c, ax, az, size);
      }
    }
    // Pilings where there's water or low ground under the deck.
    const step = 7, kx = ext / mx(ext, ext), kz = ext / mz(ext, ext);
    for (let z = bz0 + step / 2; z < bz1 && pilings < 6000; z += step)
      for (let x = bx0 + step / 2; x < bx1 && pilings < 6000; x += step) {
        const q = { x: x * kx, y: z * kz };
        if (!owned(q) || !insideRing(q.x, q.y, ring)) continue;
        const under = Math.max(-8, ground(q.x, q.y, ext) ?? 0);
        if (deck - Math.max(0, under) < 1.5) continue;
        pilings++;
        const r = 0.3, y0 = -(deck - under) * exag - 1;
        const cs = [[r, r], [r, -r], [-r, -r], [-r, r]].map(([s, t]) => ({ x: x + s, z: z + t }));
        for (let m = 0; m < 4; m++) {
          const S = cs[m], T = cs[(m + 1) % 4];
          add(S.x, y0, S.z, deck, PILING, ax, az, size); add(T.x, y0, T.z, deck, PILING, ax, az, size); add(T.x, -1.0, T.z, deck, PILING, ax, az, size);
          add(S.x, y0, S.z, deck, PILING, ax, az, size); add(T.x, -1.0, T.z, deck, PILING, ax, az, size); add(S.x, -1.0, S.z, deck, PILING, ax, az, size);
        }
      }
  }
}

/** Lamp spacing (m) and pool radius (m) by road class; service roads only some of the time. */
const LAMP: Record<string, [number, number]> = {
  motorway: [55, 18], trunk: [45, 17], primary: [36, 16], secondary: [36, 15], tertiary: [40, 13], minor: [38, 12], service: [45, 10],
};
export const MAX_LAMPS = 8000;

/** Streetlights along the tile's roads: spaced by class, staggered both sides
 *  on wide roads, one side on small ones, at the road's edge; none in
 *  tunnels, on tracks and paths, or in the water. */
export function lampsOf(vt: VectorTile | null, mx: Sink['mx'], mz: Sink['mz'], ground: Sink['ground']): { lamps: Float32Array; arm: Float32Array } | null {
  const tl = vt?.layers.transportation;
  if (!tl) return null;
  const ext = tl.extent, tw = mx(ext, ext), th = mz(ext, ext);
  const out: number[] = [], arm: number[] = [];
  for (let i = 0; i < tl.length && out.length < MAX_LAMPS * 4; i++) {
    const f = tl.feature(i);
    if (f.type !== 2) continue;
    const p = f.properties as Record<string, unknown>;
    const spec = LAMP[String(p.class)];
    if (!spec || p.brunnel === 'tunnel') continue;
    const st = roadStyle(p);
    if (!st) continue;
    const fh = hash(i * 3.7 + tl.length);
    if (p.class === 'service' && fh < 0.5) continue;
    const sodium = fh < 0.3; // the rest have gone LED
    const [gap, pool] = spec;
    const both = st.w >= 11;
    const side0 = fh < 0.65 ? 1 : -1;
    for (const line of f.loadGeometry() as Pt[][]) {
      const M = line.map((q) => ({ x: mx(q.x, ext), y: mz(q.y, ext) }));
      let next = gap * hash(i + line.length * 0.13), k = 0, walked = 0;
      for (let j = 0; j < M.length - 1 && out.length < MAX_LAMPS * 4; j++) {
        const a = M[j], b = M[j + 1], len = Math.hypot(b.x - a.x, b.y - a.y);
        if (!len) continue;
        const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
        while (next <= walked + len) {
          const t = next - walked;
          const side = both ? (k % 2 ? 1 : -1) : side0;
          const off = st.w / 2 + 1.2;
          const x = a.x + ux * t + uy * off * side, z = a.y + uy * t - ux * off * side;
          next += gap; k++;
          if (x < 0 || z < 0 || x >= tw || z >= th) continue; // the neighbouring tile's
          const g = ground((x / tw) * ext, (z / th) * ext, ext);
          if (g == null || g < 0.3) continue;
          out.push(x, g, z, sodium ? -pool : pool);
          arm.push(uy * side, -ux * side);
        }
        walked += len;
      }
    }
  }
  return out.length ? { lamps: new Float32Array(out), arm: new Float32Array(arm) } : null;
}

/** Road classes the traffic layer drives on (index = code in roadsOf's output). */
export const ROAD_CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'ramp'] as const;

/** Fields before each road's points in roadsOf's output. */
export const ROAD_HEAD = 8;

/** How built up a tile is (0 open country .. 1 town), from its buildings per km²:
 *  traffic on the same class of road is far lighter out in the country. */
export function builtUp(buildings: number, km2: number) {
  return Math.min(1, Math.sqrt(buildings / Math.max(0.05, km2) / 600));
}

/** Drivable roads in the tile for the traffic layer (cars.ts), as runs of
 *  points inside the tile: [n, class code, oneway (1, 0, -1), width (m),
 *  bridge (0/1), seed (0..1), lanes each way (0: the class's usual), busy
 *  (demand multiplier, 0..1), then n × (x, ground or NaN, z)] after another.
 *  No tunnels, service roads, tracks or unpaved lanes.
 *  urban: builtUp() of the tile. A trunk or primary road mapped as one two-way
 *  line is undivided: one lane each way out of town (Highway 1 up the coast),
 *  unless it is tagged an expressway. */
export function roadsOf(vt: VectorTile | null, mx: Sink['mx'], mz: Sink['mz'], ground: Sink['ground'], laid: Laid[] = [], urban = 1, bridgeGround = ground): Float32Array | null {
  const tl = vt?.layers.transportation;
  if (!tl) return null;
  const ext = tl.extent, tw = mx(ext, ext), th = mz(ext, ext);
  const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < tw && z < th;
  const out: number[] = [];
  for (let i = 0; i < tl.length && out.length < 600_000; i++) {
    const f = tl.feature(i);
    if (f.type !== 2) continue;
    const p = f.properties as Record<string, unknown>;
    if (p.brunnel === 'tunnel') continue;
    const ramp = Number(p.ramp ?? 0) === 1;
    let code = (ROAD_CLASSES as readonly string[]).indexOf(String(p.class));
    if (code < 0 || code === 6) continue;
    if (ramp && code <= 2) code = 6;
    const st = roadStyle(p);
    if (!st || (code === 5 && st.rgb[0] > 120)) continue; // unpaved
    const oneway = ramp ? (st.oneway || 1) : st.oneway;
    const bridge = p.brunnel === 'bridge' ? 1 : 0;
    const seed = hash(i * 7.31 + tl.length * 0.17);
    const undivided = oneway === 0 && (code === 1 || code === 2);
    const lanes = undivided && Number(p.expressway ?? 0) !== 1 && urban < 0.5 ? 1 : 0;
    // Busy: town traffic at 1, open country about a quarter (a two-lane highway's
    // few hundred cars an hour each way at peak against a city arterial's thousands).
    const busy = 0.25 + 0.75 * urban;
    for (const line of f.loadGeometry() as Pt[][]) {
      const M = line.map((q) => ({ x: mx(q.x, ext), y: mz(q.y, ext) }));
      // On a bridge: the drawn deck's heights (addBridges), not the ground or water under it.
      const deck = bridge && line.length >= 2 ? deckOf(line, M, ext, bridgeGround, laid).deck : null;
      // Runs of segments whose middles are in this tile (the buffer is the neighbour's), as point indices.
      let run: number[] = [];
      const flush = () => {
        if (run.length >= 2) {
          out.push(run.length, code, oneway, st.w, bridge, seed, lanes, busy);
          for (const j of run) {
            const q = M[j];
            const g = deck ? deck[j] : ground((q.x / tw) * ext, (q.y / th) * ext, ext);
            out.push(q.x, g ?? NaN, q.y);
          }
        }
        run = [];
      };
      for (let j = 0; j < M.length - 1; j++) {
        const a = M[j], b = M[j + 1];
        if (inside((a.x + b.x) / 2, (a.y + b.y) / 2)) { if (!run.length) run.push(j); run.push(j + 1); }
        else flush();
      }
      flush();
    }
  }
  return out.length ? new Float32Array(out) : null;
}

/** A box's top and sides (quads as x, y, z lists): centred at (cx, cz), axes (ux, uz) and its normal, half sizes hw × hd. */
function box(cx: number, cz: number, ux: number, uz: number, hw: number, hd: number, y0: number, y1: number) {
  const vx = -uz, vz = ux;
  const P = (s: number, t: number, y: number) => [cx + ux * s * hw + vx * t * hd, y, cz + uz * s * hw + vz * t * hd];
  const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const out: number[] = [];
  const quad = (a: number[], b: number[], cc: number[], d: number[]) => out.push(...a, ...b, ...cc, ...d);
  quad(P(-1, -1, y1), P(1, -1, y1), P(1, 1, y1), P(-1, 1, y1));
  for (let k = 0; k < 4; k++) { const [s0, t0] = c[k], [s1, t1] = c[(k + 1) % 4]; quad(P(s0, t0, y0), P(s1, t1, y0), P(s1, t1, y1), P(s0, t0, y1)); }
  return out;
}

/** A flat roof's parapet (outer walls carried up, an inner face, a cap) and,
 *  on big roofs, a few rooftop units. M: the outline in metres (closed). */
export function flatRoofDetail(M: { x: number; z: number }[], area: number, top: number, wall: readonly number[], seed: number,
  emit: (tris: number[], c: readonly number[]) => void,
  emitQuads = (vertices: number[], c: readonly number[]) => {
    // Triangle-list callers can still use the same roof generator.
    const tris: number[] = [];
    for (let i = 0; i < vertices.length; i += 12)
      tris.push(...vertices.slice(i, i + 9), ...vertices.slice(i, i + 3), ...vertices.slice(i + 6, i + 12));
    emit(tris, c);
  }) {
  const outer = M.map((p) => ({ x: p.x, y: p.z }));
  const inner = insetRing(outer, 0.35);
  if (inner.length !== outer.length) return;
  const ph = 0.6 + 0.5 * hash(seed * 5.3), yt = top + ph;
  const out: number[] = [], inn: number[] = [], cap: number[] = [];
  for (let k = 0; k + 1 < outer.length; k++) {
    const a = outer[k], b = outer[k + 1], c = inner[k], d = inner[k + 1];
    out.push(a.x, top, a.y, b.x, top, b.y, b.x, yt, b.y, a.x, yt, a.y);
    inn.push(c.x, top, c.y, d.x, top, d.y, d.x, yt, d.y, c.x, yt, c.y);
    cap.push(a.x, yt, a.y, b.x, yt, b.y, d.x, yt, d.y, a.x, yt, a.y, d.x, yt, d.y, c.x, yt, c.y);
  }
  emitQuads(out, wall);
  emitQuads(inn, wall.map((v) => v * 0.8));
  // The inset may fold across a corner. Keep separate normals for the two triangles.
  emit(cap, wall.map((v) => Math.min(1, v * 1.05)));
  if (area < 300) return;
  const r = minRect(M);
  const n = Math.min(8, Math.floor(area / 300));
  const grey = 0.5 + 0.15 * hash(seed * 8.1);
  const unit = [grey, grey * 1.01, grey * 1.03];
  for (let k = 0, tries = 0; k < n && tries < n * 6; tries++) {
    const s = (hash(seed * 3.7 + tries * 1.3) * 2 - 1) * (r.a - 3), t = (hash(seed * 6.1 + tries * 2.9) * 2 - 1) * (r.b - 3);
    const cx = r.cx + r.ux * s - r.uz * t, cz = r.cz + r.uz * s + r.ux * t;
    if (!insideRing(cx, cz, outer)) continue;
    const hw = 0.8 + 1.4 * hash(seed + tries * 4.4), hd = 0.7 + 0.9 * hash(seed + tries * 7.7);
    emitQuads(box(cx, cz, r.ux, r.uz, hw, hd, top, top + 0.9 + 0.9 * hash(seed + tries)), unit);
    k++;
  }
}

export function buildTile(inp: BuildInput): BuildOutput {
  const { x, y, sx, sy, ground: G } = inp;
  const out: BuildOutput = { bridgeSamples: [], buildings: null, trees: [], lamps: null, lampArm: null, roofAtlas: null, roads: null, solids: null };
  const solids: SolidsInput['solids'] = [], treeSolids: number[] = [];
  // Where the time goes (ms per stage: town-load bench).
  const stages: Record<string, number> = {};
  let lapAt = performance.now();
  const lap = (name: string) => { const t = performance.now(); stages[name] = (stages[name] ?? 0) + t - lapAt; lapAt = t; };
  out.stages = stages;
  const vt = inp.osm ? new VectorTile(new PbfReader(new Uint8Array(inp.osm))) : null;
  const ov = inp.overture ? new VectorTile(new PbfReader(new Uint8Array(inp.overture))) : null;
  lap('parse');
  const lon0 = lonOf(x), lat0 = latOf(y), lon1 = lonOf(x + 1), lat1 = latOf(y + 1);
  // Tile units → metres from the north-west corner, and the ground there.
  const mx = (px: number, ext: number) => (px / ext) * (lon1 - lon0) * sx;
  const mz = (py: number, ext: number) => (lat0 - latOf(y + py / ext)) * sy;
  const N1 = GROUND_N - 1;
  const ground = (px: number, py: number, ext: number): number | null => {
    const u = Math.min(N1, Math.max(0, (px / ext) * N1)), v = Math.min(N1, Math.max(0, (py / ext) * N1));
    const i = Math.min(N1 - 1, Math.floor(u)), j = Math.min(N1 - 1, Math.floor(v)), fu = u - i, fv = v - j;
    const a = G[j * GROUND_N + i], b = G[j * GROUND_N + i + 1], c = G[(j + 1) * GROUND_N + i], d = G[(j + 1) * GROUND_N + i + 1];
    const h = (a * (1 - fu) + b * fu) * (1 - fv) + (c * (1 - fu) + d * fu) * fv;
    return Number.isNaN(h) ? null : h;
  };

  // --- buildings: OpenStreetMap, then Overture's footprints from other sources
  // Footprints as tile fractions, binned on a coarse grid, so trees keep off roofs.
  const GRID = 16;
  const roofs: Pt[][][] = Array.from({ length: GRID * GRID }, () => []);
  const onRoof = (u: number, v: number) => {
    const cell = roofs[Math.min(GRID - 1, Math.floor(v * GRID)) * GRID + Math.min(GRID - 1, Math.floor(u * GRID))];
    return cell?.some((r) => insideRing(u, v, r)) ?? false;
  };
  // Where no tree may stand: roofs (below), roads, rails and sports grounds.
  const open = new OpenMask();
  const tileW = (lon1 - lon0) * sx;
  maskVector(open, vt, tileW);
  lap('mask');
  const pos: number[] = [], col: number[] = [], fac: number[] = [], gnd: number[] = [], anc: number[] = [], siz: number[] = [];
  // One record per building. Expand only once, when the final vertex count is known.
  const styles: number[] = [];
  const curves: number[] = [];
  const quads: number[] = []; // first vertex of each quad, in order
  // Bin zones to avoid scanning every land-use polygon for every house.
  type Zone = { outer: Pt[]; holes: Pt[][]; use: string };
  const zones: Zone[][] = Array.from({ length: GRID * GRID }, () => []);
  const land = vt?.layers.landuse;
  const cell = (u: number) => Math.min(GRID - 1, Math.max(0, Math.floor(u * GRID)));
  if (land) for (let i = 0; i < land.length; i++) {
    const f = land.feature(i), use = String(f.properties.class);
    if (!['residential', 'commercial', 'industrial', 'retail'].includes(use)) continue;
    for (const poly of polygons(f.loadGeometry())) {
      const zone = { ...poly, use };
      let left = GRID, right = 0, top = GRID, bottom = 0;
      for (const p of poly.outer) {
        const x = cell(p.x / land.extent), y = cell(p.y / land.extent);
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      for (let j = top; j <= bottom; j++) for (let k = left; k <= right; k++) zones[j * GRID + k].push(zone);
    }
  }
  function zoneAt(u: number, v: number) {
    if (!land) return;
    const x = u * land.extent, y = v * land.extent;
    for (const z of zones[cell(v) * GRID + cell(u)]) {
      if (insideRing(x, y, z.outer) && !z.holes.some(h => insideRing(x, y, h))) return z.use;
    }
  }
  let nb = 0;
  const trims: TrimBudget = { left: 150_000 };
  /** known: the height was mapped (not a default) */
  type Pick = { top: number; minH: number; colour?: unknown; known: boolean };
  const img = inp.roofImg ?? null;
  const aImg = inp.atlasImg ?? img;
  const atlas = aImg ? new RoofAtlas() : null;
  // Piers and wharves: decks above the water; buildings on them stand on the deck.
  // The big suspension and cable-stayed bridges near this tile.
  const laid = laidIn({ lon0, lat0, sx, sy, w: mx(1, 1), h: mz(1, 1) });
  const pierExt = vt?.layers.transportation?.extent ?? 4096;
  // (a big bridge's tower footings are mapped as piers sometimes: bigBridges draws those)
  const allPiers = piersOf(vt, ground, mx, mz).filter((p) => !laid.length || !nearBigTower(laid,
    mx(p.ring.reduce((s, q) => s + q.x, 0) / p.ring.length, pierExt), mz(p.ring.reduce((s, q) => s + q.y, 0) / p.ring.length, pierExt)));
  // Moored boats; a marina's floating pontoons are theirs to draw (at the tide), not decks on piles.
  out.boats = inp.lite ? null : boatsOf(vt, allPiers, inp.marina ?? null, { x, y, z: Z }, ground, mx, mz);
  const piers = allPiers.filter((p) => !p.floating);
  lap('boats');
  /** The building being added stands on a pier deck: absolute heights (aSize < 0, see BUILDING_VS). */
  let onDeck = false;
  const push = (tris: number[], c: readonly number[], base: number, ax0: number, az0: number, size: number) => {
    const sz = onDeck ? -size : size;
    for (let k = 0; k < tris.length; k += 3) { pos.push(tris[k], tris[k + 1], tris[k + 2]); col.push(c[0], c[1], c[2]); fac.push(-1, -1); gnd.push(base); anc.push(ax0, az0); siz.push(sz); }
  };
  // Read Overture once. Keep OSM metadata without extruding duplicate geometry.
  const ovBuildings = ov?.layers.building;
  const tagged = new FootprintTags();
  type Feature = ReturnType<NonNullable<typeof ovBuildings>['feature']>;
  const downtownSF = Math.abs(lon0 + 122.40) < 0.035 && Math.abs(lat0 - 37.79) < 0.03;
  // Tower setbacks and crowns must follow the same ground sample and LOD
  // as their base, even when the terrain mesh changes resolution.
  const towers = new Map<unknown, { base: number; x: number; z: number; height: number }>();
  const parents = new Map<unknown, Feature['properties']>();
  const parts = new Map<number, FootprintTags>();
  const unmeasuredRoofs = new FootprintTags();
  const extras: Feature[] = [];
  if (ovBuildings) for (let i = 0; i < ovBuildings.length; i++) {
    const f = ovBuildings.feature(i), p = f.properties;
    if (downtownSF) {
      // Local visual defaults only where Overture lacks a facade material.
      if (!p.facade_material && ['181 Fremont Tower', 'Park Tower at Transbay', '50 Fremont Center',
        'One Front Street', 'One Sansome Street', '425 Market'].includes(String(p['@name']))) p.facade_material = 'glass';
      if (p['@name'] === 'Transamerica Pyramid' && p.roof_shape === 'pyramidal' && p.height === p.roof_height && Number(p.height) > 0 &&
          f.loadGeometry()[0]?.length === 5 && ov?.layers.building_part?.extent === vt?.layers.building?.extent) {
        p.pyramid = true;
        p.facade_color = '#eee9de';
        extras[i] = f;
      }
    }
    if (p.has_parts && p.id) {
      parents.set(p.id, p);
      if (Number(p.height) >= 40 && f.type === 3) {
        const ext = ovBuildings.extent;
        let base = Infinity;
        for (const pt of f.loadGeometry()[0] ?? []) {
          const h = ground(pt.x, pt.y, ext);
          if (h != null && h >= 0.3 && h < base) {
            base = h;
            towers.set(p.id, { base, x: mx(pt.x, ext), z: mz(pt.y, ext), height: Number(p.height) });
          }
        }
      }
    }
    if (isExtraBuilding(p)) extras[i] = f;
    else if (p['@geometry_source'] === 'OpenStreetMap' && !p.is_underground && f.type === 3 &&
      ovBuildings.extent === vt?.layers.building?.extent &&
      (p.class || p.subtype || p.roof_shape || p.roof_material || p.facade_material || p.facade_color || p.roof_color || p.num_floors)) {
      tagged.add(f.bbox(), p);
    }
  }
  // OpenFreeMap already supplies part polygons, often merged by height.
  // Match each separately so stacked sections retain their own materials.
  const layer = ov?.layers.building_part;
  if (layer && layer.extent === vt?.layers.building?.extent) for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i), p = f.properties;
    if (p.is_underground || f.type !== 3) continue;
    if (!(Number(p.height) > 0)) {
      if (p.roof_shape) unmeasuredRoofs.add(f.bbox(), p);
      continue;
    }
    const h = Math.round(Number(p.height));
    let index = parts.get(h);
    if (!index) parts.set(h, index = new FootprintTags());
    const parent = parents.get(p.building_id);
    index.add(f.bbox(), {
      pyramidPart: parent?.pyramid,
      class: parent?.class, subtype: parent?.subtype,
      facade_material: parent?.facade_material, facade_color: parent?.facade_color, ...p,
    });
  }
  const addLayer = (bl: VectorTile['layers'][string] | undefined, pick: (p: Record<string, unknown>) => Pick | null) => {
    if (!bl) return;
    const ext = bl.extent;
    for (let i = 0; i < bl.length; i++) {
      const f = bl === ovBuildings ? extras[i] : bl.feature(i);
      if (!f || f.type !== 3) continue;
      const pk = pick(f.properties as Record<string, unknown>);
      if (!pk) continue;
      const { top, minH } = pk;
      // One feature can hold many buildings (OpenFreeMap merges footprints
      // with the same attributes), so ownership is decided per polygon.
      for (const poly of polygons(f.loadGeometry() as Pt[][])) {
        const ring = poly.outer;
        nb++;
        const first = ring[0];
        if (first.x < 0 || first.y < 0 || first.x >= ext || first.y >= ext) continue; // the neighbouring tile owns it
        let base = Infinity, low = ring[0];
        for (const p of ring) { const h = ground(p.x, p.y, ext) ?? Infinity; if (h < base) { base = h; low = p; } }
        let ax0 = mx(low.x, ext), az0 = mz(low.y, ext);
        let cxr = 0, cyr = 0;
        for (const p of ring) { cxr += p.x; cyr += p.y; }
        const deck = piers.length ? pierAt(piers, (cxr / ring.length) * (pierExt / ext), (cyr / ring.length) * (pierExt / ext)) : null;
        onDeck = !!deck;
        if (deck) base = deck.deck;
        // A big bridge's own tower as mapped (OSM or Overture): bigBridges draws it.
        if ((base < 0.3 || top >= 30 || deck) && laid.length && nearBigTower(laid, mx(cxr / ring.length, ext), mz(cyr / ring.length, ext))) continue;
        // In the water, a tall mapped structure (another bridge's towers, a lighthouse) stands from the sea up.
        if (Number.isFinite(base) && base < 0.3 && !deck && pk.known && top >= 15) { base = 0; onDeck = true; }
        if (!Number.isFinite(base) || base < 0.3 && !onDeck) continue; // no ground yet, or in the sea
        const frac = ring.map((p) => ({ x: p.x / ext, y: p.y / ext }));
        let x0 = 1, y0b = 1, x1 = 0, y1b = 0;
        for (const p of frac) { x0 = Math.min(x0, p.x); y0b = Math.min(y0b, p.y); x1 = Math.max(x1, p.x); y1b = Math.max(y1b, p.y); }
        for (let gy = Math.max(0, Math.floor(y0b * GRID)); gy <= Math.min(GRID - 1, Math.floor(y1b * GRID)); gy++)
          for (let gx = Math.max(0, Math.floor(x0 * GRID)); gx <= Math.min(GRID - 1, Math.floor(x1 * GRID)); gx++) roofs[gy * GRID + gx].push(frac);
        open.ring(frac);
        // Size on screen is judged by the larger of the footprint's width and the height.
        let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
        for (const p of ring) { bx0 = Math.min(bx0, mx(p.x, ext)); bx1 = Math.max(bx1, mx(p.x, ext)); bz0 = Math.min(bz0, mz(p.y, ext)); bz1 = Math.max(bz1, mz(p.y, ext)); }

        // Houses: small, plain, about rectangular, height not mapped as tall →
        // a pitched roof (hipped or gabled) over walls one or two storeys high.
        const M = ring.map((p) => ({ x: mx(p.x, ext), z: mz(p.y, ext) }));
        const area = Math.abs(ringArea(M.map((p) => ({ x: p.x, y: p.z }))));
        if (inp.lite && !(pk.known && top >= LITE_TALL) && area < LITE_AREA) continue; // would be a pixel or two out there
        const match = (index?: FootprintTags) => index?.match(x0 * ext, y0b * ext, x1 * ext, y1b * ext);
        const tags = bl === ovBuildings ? f.properties : match(parts.get(Math.round(top))) ??
          (top > minH ? match(unmeasuredRoofs) : undefined) ?? match(tagged) ?? f.properties;
        // Keep the gabled elevator wings, replacing the stepped core with its parent.
        if (tags.pyramidPart && tags.roof_shape !== 'gabled') continue;
        const tower = onDeck ? undefined : towers.get(tags.building_id ?? tags.id);
        if (tower) {
          base = tower.base;
          ax0 = tower.x;
          az0 = tower.z;
        }
        const size = Math.max(Math.hypot(bx1-bx0, bz1-bz0), Math.max(top, tower?.height ?? 0) * inp.exag) * 0.7;
        const seed = tower ? ax0 * 0.37 + az0 : nb + i * 0.37;
        const slope = towerSlope(M, tags, minH, top);
        const use = zoneAt((x0+x1)/2, (y0b+y1b)/2);
        const w = bx1-bx0, d = bz1-bz0;
        const { type, material, floor } = buildingStyle(tags, use, area, top-minH, Math.max(w,d)/Math.max(1,Math.min(w,d)));
        const palette = buildingPalette(lon0, lat0, seed, type, material);
        const paint = pk.colour ?? tags.facade_color, roofPaint = tags.roof_color;
        const explicit = typeof paint === 'string' && paint.startsWith('#') ? colour(paint) : null;
        const wall = explicit ?? palette.wall;
        const mapped = typeof roofPaint === 'string' && roofPaint.startsWith('#') ? colour(roofPaint) : null;
        const roof = mapped ?? (img && roofColour(img, frac)) ?? roofColors.get(String(tags.roof_material)) ?? palette.roof;
        styles.push(pos.length/3, type, material, floor, explicit ? 1 : 0);
        const shape = tags.roof_shape;
        let pitched: { roof: number[]; gable: number[] } | null = null, eave = 0;
        const rise = Number(tags.roof_height);
        const profile = !tags.pyramid && !poly.holes.length && roofProfile(M, shape, rise, minH, top, !!inp.lite);
        if (profile) {
          pitched = profile;
          eave = profile.eave;
        } else if (!tags.pyramid && !slope && !inp.lite && shape !== 'flat' && !minH && !poly.holes.length && ring.length <= 60 && area >= 25 && area <= (shape ? 1500 : 600) && (shape || !pk.known || top <= 14)) {
          const r = minRect(M);
          if (area / (4 * r.a * r.b) > 0.8 && r.b > 2) {
            const tan = Math.tan((20 + 14 * hash(seed * 3.3)) * D);
            eave = pk.known ? Math.max(2.6, top - r.b * tan) : hash(seed * 1.9) < 0.3 ? 5.8 : 3.1;
            pitched = pitchedRoof(r, eave, tan, shape ? shape !== 'gabled' : hash(seed * 2.7) < 0.6, 0.35, shape);
          }
        }
        const y0 = minH ? minH : onDeck ? (base === 0 ? -10 : -0.5) : -4, y1 = pitched ? eave : Math.max(top, minH + 2);
        // A pitched roof counts up to partway from the eaves to the ridge.
        const ridge = pitched ? pitched.roof.reduce((m, v, k) => (k % 3 === 1 ? Math.max(m, v) : m), y1) : y1;
        solids.push({ ring: M, bottom: minH ? y0 : -50, top: y1 + (ridge - y1) * 0.6, ground: base, ax: ax0, az: az0, flags: (onDeck ? ABS : 0) | (pitched || slope || tags.pyramid ? 0 : FLAT) });
        const vStart = pos.length / 3;
        // What stands out from the walls and roof (buildingTrim.ts). After the photo's
        // vertices are counted: awnings and chimneys have colours of their own.
        const trim = (eaves: number, ridge: number) => {
          if (inp.lite || !inp.roofDetail || minH || onDeck || poly.holes.length) return;
          trimOf({ M, area, type, material, floor: floor / 10, eaves, ridge, pitched: !!pitched, wall, seed }, trims, (vertices, c) => {
            for (let i = 0; i < vertices.length; i += 12) quads.push((pos.length + i) / 3);
            push(vertices, c, base, ax0, az0, size);
          });
        };
        if (tags.pyramid && M.length === 5) {
          // Windowed taper below a solid pale spire. Project the bays in metres
          // so their width stays constant as the floor plates shrink.
          const { cx, cz } = minRect(M);
          const shoulder = top * 0.78;
          const inset = (p: typeof M[number]) => ({ x: cx + (p.x-cx)*0.22, z: cz + (p.z-cz)*0.22 });
          for (let k = 1; k < M.length; k++) {
            const a = M[k-1], b = M[k], c = inset(b), d = inset(a);
            const len = Math.hypot(b.x-a.x, b.z-a.z);
            quads.push(pos.length / 3);
            push([a.x,y0,a.z, b.x,y0,b.z, c.x,shoulder,c.z, d.x,shoulder,d.z], wall, base, ax0, az0, size);
            fac.splice(fac.length-8, 8, 0,y0, len,y0, len*0.61,shoulder, len*0.39,shoulder);
            push([d.x,shoulder,d.z, c.x,shoulder,c.z, cx,top,cz], wall, base, ax0, az0, size);
          }
          continue;
        }
        const curved = top >= 25 && ring.length >= 9 && !slope && !pitched;
        let along = 0;
        for (let k = 0; y1 > y0 && k < ring.length - 1; k++) {
          const ax = mx(ring[k].x, ext), az = mz(ring[k].y, ext), bx = mx(ring[k + 1].x, ext), bz = mz(ring[k + 1].y, ext);
          quads.push(pos.length / 3);
          const ya = slope?.height(ax, az) ?? y1, yb = slope?.height(bx, bz) ?? y1;
          pos.push(ax, y0, az, bx, y0, bz, bx, yb, bz, ax, ya, az);
          const len = Math.hypot(bx - ax, bz - az);
          fac.push(along, y0, along + len, y0, along + len, yb, along, ya);
          along += len;
          const shade = curved ? 0.925 : 0.85 + 0.15 * hash(nb * 7 + k);
          for (let v = 0; v < 4; v++) { col.push(wall[0] * shade, wall[1] * shade, wall[2] * shade); gnd.push(base); anc.push(ax0, az0); siz.push(onDeck ? -size : size); }
        }
        if (curved) curves.push(vStart, pos.length / 3);
        if (pitched) {
          push(pitched.roof, roof, base, ax0, az0, size);
          push(pitched.gable, wall, base, ax0, az0, size);
          if (aImg) atlas!.add(x0, y0b, x1, y1b, vStart, pos.length / 3, aImg);
          trim(eave, ridge);
          continue;
        }
        const contour = ring.map((p) => new Vector2(p.x, p.y));
        const holes = poly.holes.map((h) => h.map((p) => new Vector2(p.x, p.y)));
        const all = [...contour, ...holes.flat()];
        const glazed = slope && (material === 3 || tags.roof_material === 'glass');
        const offset = glazed ? Math.min(...M.map(p => slope.along(p.x, p.z))) : 0;
        for (const t of ShapeUtils.triangulateShape(contour, holes))
          for (const idx of t) {
            const x = mx(all[idx].x, ext), z = mz(all[idx].y, ext);
            const y = slope?.height(x, z) ?? y1;
            pos.push(x, y, z);
            const c = glazed ? wall : roof;
            col.push(c[0], c[1], c[2]);
            if (glazed) fac.push(slope.along(x, z) - offset, y);
            else fac.push(-1, -1);
            gnd.push(base);
            anc.push(ax0, az0);
            siz.push(onDeck ? -size : size);
          }
        // Flat roofs of any size get a parapet; big ones the clutter real ones carry (air handlers, vents).
        if (!slope && !inp.lite && inp.roofDetail !== false && area >= 80 && ring.length <= 200) {
          const add = (vertices: number[], c: readonly number[]) => push(vertices, c, base, ax0, az0, size);
          flatRoofDetail(M, area, y1, wall, seed, add, (vertices, c) => {
            for (let i = 0; i < vertices.length; i += 12) quads.push((pos.length + i) / 3);
            add(vertices, c);
          });
        }
        if (aImg) atlas!.add(x0, y0b, x1, y1b, vStart, pos.length / 3, aImg);
        if (!slope && !profile) trim(y1, y1);
      }
    }
  };
  // OpenMapTiles' render_height is 5 when nothing is mapped.
  addLayer(vt?.layers.building, (p) => (p.hide_3d ? null : { top: Number(p.render_height ?? 6), minH: Number(p.render_min_height ?? 0), colour: p.colour, known: p.render_height != null && Number(p.render_height) !== 5 }));
  lap('osmBuildings');
  addLayer(ovBuildings, p => ({
    top: overtureHeight(p), minH: Number(p.min_height ?? 0) || 0,
    known: Number(p.height) > 0 || Number(p.num_floors) > 0,
  }));
  lap('overture');
  const structureStart = pos.length / 3; // buildings already share a single anchor per footprint
  styles.push(structureStart); // sentinel before nonbuilding geometry
  onDeck = false;
  // A small bridge can fit between samples of the tile's 65×65 grid.
  // Remember its actual sampling points so later builds can use the drawn
  // terrain there, shared by the mesh, its collision solids and the lanes.
  const samples = new Map(inp.bridgeSamples?.map(p => [p.u + ',' + p.v, p]));
  const bridgeGround: Sink['ground'] = (x, y, ext) => {
    const u = x / ext, v = y / ext, key = u + ',' + v;
    let sample = samples.get(key);
    if (!sample) {
      sample = { u, v, h: ground(x, y, ext) };
      samples.set(key, sample);
    }
    return sample.h;
  };
  addBridges(vt, { ext: pierExt, mx, mz, ground: bridgeGround, exag: inp.exag, pos, col, fac, gnd, anc, siz,
    solid: (ring, g, bottom, top) => solids.push({ ring, bottom, top, ground: g, ax: ring[0].x, az: ring[0].z, flags: ABS | BRIDGE }) }, laid);
  addBigBridges(laid, { lon0, lat0, sx, sy, w: mx(1, 1), h: mz(1, 1) }, (px, pz, h, c, size) => {
    pos.push(px, 0, pz); col.push(c[0], c[1], c[2]); fac.push(-1, -1); gnd.push(h); anc.push(px, pz); siz.push(-size);
  }, (ring, h0, h1) => solids.push({ ring, bottom: h0, top: h1, ground: 0, ax: ring[0].x, az: ring[0].z, flags: ABS | BRIDGE | TALLER }));
  const pv0 = pos.length / 3;
  addPiers(piers, { ext: pierExt, mx, mz, ground, exag: inp.exag, pos, col, fac, gnd, anc, siz,
    solid: (ring, g, bottom, top) => solids.push({ ring, bottom, top, ground: g, ax: ring[0].x, az: ring[0].z, flags: ABS | PIER | FLAT }) });
  // The decks take the photo too (planks, cars, the wear), like roofs.
  if (aImg && atlas && pos.length / 3 > pv0) {
    let u0 = 1, v0 = 1, u1 = 0, v1 = 0;
    for (const p of piers) for (const q of p.ring) { u0 = Math.min(u0, q.x / pierExt); u1 = Math.max(u1, q.x / pierExt); v0 = Math.min(v0, q.y / pierExt); v1 = Math.max(v1, q.y / pierExt); }
    atlas.add(Math.max(0, u0), Math.max(0, v0), Math.min(1, u1), Math.min(1, v1), pv0, pos.length / 3, aImg);
  }
  lap('bridgesPiers');
  const lamps = inp.lite ? null : lampsOf(vt, mx, mz, ground);
  lap('lamps');
  out.lamps = lamps?.lamps ?? null;
  out.lampArm = lamps?.arm ?? null;
  out.roads = inp.lite ? null : roadsOf(vt, mx, mz, ground, laid, builtUp(nb, (mx(1, 1) * mz(1, 1)) / 1e6), bridgeGround);
  // (Not by default, unlike the roofs' detail: only the tiles next to the eye are ever close enough.)
  out.surface = inp.lite || !inp.roofDetail ? null
    : surfaceOf(vt, mx, mz, ground, (line, M, ext) => deckOf(line, M, ext, bridgeGround, laid).deck, builtUp(nb, (mx(1, 1) * mz(1, 1)) / 1e6) > 0.4);
  out.bridgeSamples = [...samples.values()];
  lap('roads');
  if (pos.length) {
    // Absolute-height pieces (bridges, decks, cables) are anchored per vertex, and
    // BUILDING_VS culls by the anchor: one triangle's corners must go together, or a
    // half-culled one stretches to the culled corner (dark streaks towards the eye).
    for (let v = structureStart; v + 2 < siz.length; v += 3)
      if (siz[v] < 0) for (const k of [1, 2]) { anc[(v + k) * 2] = anc[v * 2]; anc[(v + k) * 2 + 1] = anc[v * 2 + 1]; }
    const position = new Float32Array(pos);
    const roofUv = new Float32Array((pos.length / 3) * 2).fill(-1);
    if (aImg && atlas) {
      // Metres from the tile's north-west corner → tile fraction (the photo is Web Mercator).
      const merc = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * D) / 2));
      const m0 = merc(lat0), mspan = m0 - merc(lat1);
      // Across one tile Mercator's y is smooth in metres south: tabulated (a log·tan per vertex was a hot spot).
      const MT = 1024, spanZ = (lat0 - lat1) * sy, mtab = new Float64Array(MT + 1);
      for (let k = 0; k <= MT; k++) mtab[k] = (m0 - merc(lat0 - (k / MT) * spanZ / sy)) / mspan;
      const fracOf = (px: number, pz: number): [number, number] => {
        const t = Math.min(MT, Math.max(0, (pz / spanZ) * MT)), k = Math.min(MT - 1, Math.floor(t));
        return [px / tileW, pz < 0 || pz > spanZ ? (m0 - merc(lat0 - pz / sy)) / mspan : mtab[k] + (mtab[k + 1] - mtab[k]) * (t - k)];
      };
      out.roofAtlas = atlas.build(aImg, position, roofUv, fracOf, aImg.w >= 2048 ? 2048 : 1024);
    }
    const style = new Uint8Array(4 * pos.length / 3);
    for (let i = 0; i + 5 < styles.length; i += 5) {
      for (let j = styles[i] * 4; j < styles[i+5] * 4; j += 4) {
        style[j] = styles[i+1]; style[j+1] = styles[i+2]; style[j+2] = styles[i+3]; style[j+3] = styles[i+4];
      }
    }
    const bl = {
      style, ...buildingFaces(position, quads, curves, gnd, siz, inp.exag),
      position: position as Float32Array | Int16Array, color: packHalf(col), facade: new Float32Array(fac) as Float32Array | Int16Array,
      aGround: new Float32Array(gnd), aAnchor: new Float32Array(anc), aSize: new Float32Array(siz), roofUv: packSnorm16(roofUv), shape: 0, q: [1, 1] as [number, number],
    };
    // Positions (m from the tile's corner) and facade metres as shorts: 10 B a vertex less to upload.
    const qp = packQ(position, POS_Q), qf = packQ(bl.facade as Float32Array, FAC_Q);
    if (qp) { bl.position = qp; bl.q[0] = 1 / POS_Q; }
    if (qf) { bl.facade = qf; bl.q[1] = 1 / FAC_Q; }
    bl.shape = hashArrays([bl.index, bl.position, bl.normal, bl.facade, bl.style, bl.aGround, bl.aAnchor, bl.aSize]);
    out.buildings = bl;
  }

  // --- trees: where the aerial photo shows canopy (treeSpots.ts); without a
  // photo, from canopy cover, else in mapped woods. Never on roofs, roads,
  // rails or sports grounds.
  lap('meshAtlas');
  const spots: number[] = [];
  /** per spot: crown colour (linear), conifer odds, height factor */
  const tints: Array<[number, number, number] | null> = [], conifer: number[] = [], tall: number[] = [];
  let crown = 1;
  const cover = inp.withTrees ? inp.cover : null;
  const E = 4096;
  const keep = (u: number, v: number) => {
    if (open.has(u, v) || onRoof(u, v)) return null;
    const gz = ground(u * E, v * E, E);
    return gz == null || gz < 0.5 ? null : gz;
  };
  if (inp.withTrees && img) {
    const found = photoTrees(img, open, tileW, Math.sqrt(M2_PER_TREE), x * 31 + y, cover ? { data: cover, n: CANOPY_PX } : null);
    const step = found.length > MAX_TREES ? found.length / MAX_TREES : 1;
    for (let k = 0; k < found.length; k += step) {
      const t = found[Math.floor(k)];
      const gz = keep(t.u, t.v);
      if (gz == null) continue;
      spots.push(mx(t.u * E, E), gz, mz(t.v * E, E));
      tints.push(t.rgb);
      // Dark, blue-green canopy is mostly conifers here (redwoods, pines, cypress).
      conifer.push(t.lum < 58 ? 0.7 : 0.2);
      tall.push(0.6 + 0.5 * t.fill);
    }
    if (step > 1) crown = Math.min(1.6, Math.sqrt(step));
  } else if (cover) {
    const tileH = (lat0 - lat1) * sy;
    const pixelM2 = (tileW / CANOPY_PX) * (tileH / CANOPY_PX);
    const uv = canopySpots(cover, CANOPY_PX, pixelM2, M2_PER_TREE, MAX_TREES, x * 31 + y);
    let wanted = 0;
    for (const v of cover) wanted += v;
    wanted = (wanted / 100) * pixelM2 / M2_PER_TREE;
    for (let k = 0; k < uv.length; k += 2) {
      const gz = keep(uv[k], uv[k + 1]);
      if (gz == null) continue;
      spots.push(mx(uv[k] * E, E), gz, mz(uv[k + 1] * E, E));
      tints.push(null); conifer.push(0.45); tall.push(1);
    }
    // Thinned out to the cap: widen the crowns so the canopy still reads as closed.
    if (uv.length) crown = Math.min(1.6, Math.sqrt(Math.max(1, wanted / (uv.length / 2))));
  }
  const lc = inp.withTrees && !img && !cover ? vt?.layers.landcover : undefined;
  if (lc) {
    const ext = lc.extent;
    const m2PerUnit = ((lon1 - lon0) * sx / ext) * ((lat0 - lat1) * sy / ext);
    for (let i = 0; i < lc.length && spots.length < MAX_TREES * 3; i++) {
      const f = lc.feature(i);
      if (f.type !== 3 || f.properties.class !== 'wood') continue;
      for (const poly of polygons(f.loadGeometry() as Pt[][])) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const p of poly.outer) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
        minX = Math.max(0, minX); minY = Math.max(0, minY); maxX = Math.min(ext, maxX); maxY = Math.min(ext, maxY);
        if (maxX <= minX || maxY <= minY) continue;
        const area = Math.abs(ringArea(poly.outer)) * m2PerUnit;
        const n = Math.min(MAX_TREES, Math.round(area / 160));
        for (let k = 0; k < n * 2 && spots.length < MAX_TREES * 3; k++) {
          const px = minX + hash(i * 131 + k * 7.1) * (maxX - minX), py = minY + hash(i * 71 + k * 3.3 + 0.5) * (maxY - minY);
          if (!insideRing(px, py, poly.outer) || poly.holes.some((h) => insideRing(px, py, h))) continue;
          const gz = keep(px / ext, py / ext);
          if (gz == null) continue;
          spots.push(mx(px, ext), gz, mz(py, ext));
          tints.push(null); conifer.push(0.45); tall.push(1);
        }
      }
    }
  }
  lap('treeSpots');
  const count = spots.length / 3;
  if (count) {
    const kinds = Array.from({ length: count }, (_, k) => (hash(k * 2.3 + x) < conifer[k] ? 0 : 1));
    for (const s of [0, 1]) {
      // A random order, so the first n of them are an even thinning (TREE_VS in detail.ts).
      const idx = kinds.flatMap((v, k) => (v === s ? [k] : [])).sort((a, b) => hash(a * 3.17 + x + s) - hash(b * 3.17 + x + s));
      if (!idx.length) { out.trees.push(null); continue; }
      const aRank = new Float32Array(idx.length).map((_, j) => j / idx.length);
      const aInst = new Float32Array(idx.length * 4), aShape = new Float32Array(idx.length * 3), aTint = new Float32Array(idx.length * 3);
      idx.forEach((k, j) => {
        // Conifers run taller and narrower; broadleaf crowns vary from round to spreading.
        const h = (7 + hash(k * 1.7) * 14) * tall[k] * (s === 0 ? 1.15 : 0.85);
        aInst.set([spots[k * 3], spots[k * 3 + 1], spots[k * 3 + 2], h], j * 4);
        const a = hash(k) * Math.PI * 2;
        aShape.set([Math.cos(a), Math.sin(a), (s === 0 ? 0.75 + 0.3 * hash(k * 3.1) : 0.8 + 0.6 * hash(k * 3.1)) * crown], j * 3);
        const t = tints[k];
        if (t) {
          // The canopy's own colour, a little varied tree to tree.
          const v = TREE_GAIN * (0.85 + 0.3 * hash(k * 4.1)), w = 0.06 * (hash(k * 9.7) - 0.5);
          aTint.set([Math.min(0.6, t[0] * v * (1 + w)), Math.min(0.6, t[1] * v), Math.min(0.6, t[2] * v * (1 - w))], j * 3);
        } else {
          // No photo (yet): a typical canopy green, as bright as the photo-tinted ones
          // (TREE_GAIN too: without it these drew near black until the photo came).
          const c = hsl(0.25 + 0.08 * hash(k * 9.7), 0.25 + 0.15 * hash(k * 2.9), 0.2 + 0.08 * hash(k * 4.1));
          aTint.set([c[0] * TREE_GAIN, c[1] * TREE_GAIN, c[2] * TREE_GAIN].map((v) => Math.min(0.6, v)), j * 3);
        }
      });
      for (let j = 0; j < idx.length; j++) treeSolids.push(aInst[j * 4], aInst[j * 4 + 2], aInst[j * 4 + 1], aInst[j * 4 + 3], aShape[j * 3 + 2], s === 0 ? 1 : 0);
      out.trees.push({ aInst, aShape, aTint, aRank });
    }
  }
  lap('treeOut');
  out.solids = packSolids({ w: mx(1, 1), h: mz(1, 1), solids, trees: treeSolids });
  lap('solids');
  return out;
}
