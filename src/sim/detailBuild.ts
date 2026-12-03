// Builds one z14 detail tile's geometry from its raw data: buildings
// extruded from vector-tile footprints (OpenStreetMap, then Overture's
// footprints from other sources), and tree instances from canopy cover or,
// where there is none, mapped woods. Pure and self-contained so it runs in a
// worker (detailWorker.ts); the ground comes in as a grid sampled on the
// main thread, since the scene's height data lives there.

import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { ShapeUtils, Vector2 } from 'three';
import { CANOPY_PX, canopySpots } from './canopy';

const Z = 14;
const D = Math.PI / 180;
export const MAX_TREES = 12000;
/** Canopy area per drawn tree (m²): roughly one rendered crown. */
const M2_PER_TREE = 110;
/** Ground grid samples per side (tile corners included). */
export const GROUND_N = 65;

type Pt = { x: number; y: number };
const lonOf = (x: number) => (x / 2 ** Z) * 360 - 180;
const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** Z))) / D;
const hash = (n: number) => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); };
const hex = (c: string): [number, number, number] => { const n = parseInt(c.slice(1, 7), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
// sRGB hex → linear, as THREE.Color.set does with colour management on.
const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const colour = (c: string) => hex(c).map(lin) as [number, number, number];
const WALLS = ['#d9d2c5', '#cfc6b6', '#e3ddd2', '#c2b8a8', '#d6cbbb', '#bfb6ab', '#e8e2d8'].map(colour);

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

/** Flat normals for a non-indexed triangle list. */
function flatNormals(pos: Float32Array) {
  const n = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 9) {
    const ux = pos[i + 3] - pos[i], uy = pos[i + 4] - pos[i + 1], uz = pos[i + 5] - pos[i + 2];
    const vx = pos[i + 6] - pos[i], vy = pos[i + 7] - pos[i + 1], vz = pos[i + 8] - pos[i + 2];
    let cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const l = Math.hypot(cx, cy, cz) || 1;
    cx /= l; cy /= l; cz /= l;
    for (let k = 0; k < 9; k += 3) { n[i + k] = cx; n[i + k + 1] = cy; n[i + k + 2] = cz; }
  }
  return n;
}

export type BuildInput = {
  x: number; y: number;
  /** OpenFreeMap and Overture z14 vector tiles */
  osm: ArrayBuffer | null; overture: ArrayBuffer | null;
  /** canopy cover percent (CANOPY_PX², row-major from the north-west), when trees are wanted */
  cover: Uint8Array | null;
  withTrees: boolean;
  /** metres per degree (local frame) */
  sx: number; sy: number;
  exag: number;
  /** ground height (m) on a GROUND_N² grid over the tile (u east, v south as tile fractions); NaN where unknown */
  ground: Float32Array;
};
export type Buildings = { position: Float32Array; normal: Float32Array; color: Float32Array; facade: Float32Array; aGround: Float32Array; aAnchor: Float32Array; aSize: Float32Array };
export type Trees = { aInst: Float32Array; aShape: Float32Array; aTint: Float32Array; aRank: Float32Array };
export type BuildOutput = { buildings: Buildings | null; trees: (Trees | null)[] };

/** Every typed array in an output, for transfer. */
export const transferables = (o: BuildOutput) => [
  ...(o.buildings ? Object.values(o.buildings) : []),
  ...o.trees.flatMap((t) => (t ? Object.values(t) : [])),
].map((a) => a.buffer);

function hsl(h: number, s: number, l: number): [number, number, number] {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = (t: number) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return [lin(f(h + 1 / 3)), lin(f(h)), lin(f(h - 1 / 3))];
}

export function buildTile(inp: BuildInput): BuildOutput {
  const { x, y, sx, sy, ground: G } = inp;
  const out: BuildOutput = { buildings: null, trees: [] };
  const vt = inp.osm ? new VectorTile(new PbfReader(new Uint8Array(inp.osm))) : null;
  const ov = inp.overture ? new VectorTile(new PbfReader(new Uint8Array(inp.overture))) : null;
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
  const pos: number[] = [], col: number[] = [], fac: number[] = [], gnd: number[] = [], anc: number[] = [], siz: number[] = [];
  let nb = 0;
  type Pick = { top: number; minH: number; colour?: unknown };
  const addLayer = (bl: VectorTile['layers'][string] | undefined, pick: (p: Record<string, unknown>) => Pick | null) => {
    if (!bl) return;
    const ext = bl.extent;
    for (let i = 0; i < bl.length; i++) {
      const f = bl.feature(i);
      if (f.type !== 3) continue;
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
        const ax0 = mx(low.x, ext), az0 = mz(low.y, ext);
        if (!Number.isFinite(base) || base < 0.3) continue; // no ground yet, or in the sea
        const frac = ring.map((p) => ({ x: p.x / ext, y: p.y / ext }));
        let x0 = 1, y0b = 1, x1 = 0, y1b = 0;
        for (const p of frac) { x0 = Math.min(x0, p.x); y0b = Math.min(y0b, p.y); x1 = Math.max(x1, p.x); y1b = Math.max(y1b, p.y); }
        for (let gy = Math.max(0, Math.floor(y0b * GRID)); gy <= Math.min(GRID - 1, Math.floor(y1b * GRID)); gy++)
          for (let gx = Math.max(0, Math.floor(x0 * GRID)); gx <= Math.min(GRID - 1, Math.floor(x1 * GRID)); gx++) roofs[gy * GRID + gx].push(frac);
        // Size on screen is judged by the larger of the footprint's width and the height.
        let bx0 = Infinity, bz0 = Infinity, bx1 = -Infinity, bz1 = -Infinity;
        for (const p of ring) { bx0 = Math.min(bx0, mx(p.x, ext)); bx1 = Math.max(bx1, mx(p.x, ext)); bz0 = Math.min(bz0, mz(p.y, ext)); bz1 = Math.max(bz1, mz(p.y, ext)); }
        const size = Math.max(Math.hypot(bx1 - bx0, bz1 - bz0) * 0.7, top * inp.exag * 0.7);
        const wall = typeof pk.colour === 'string' && pk.colour.startsWith('#') ? colour(pk.colour) : WALLS[Math.floor(hash(nb + i * 0.37) * WALLS.length)];
        const roof = wall.map((v) => v * 0.78);
        const y0 = minH ? minH : -4, y1 = Math.max(top, minH + 2);
        let along = 0;
        for (let k = 0; k < ring.length - 1; k++) {
          const ax = mx(ring[k].x, ext), az = mz(ring[k].y, ext), bx = mx(ring[k + 1].x, ext), bz = mz(ring[k + 1].y, ext);
          pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az);
          const len = Math.hypot(bx - ax, bz - az);
          fac.push(along, y0, along + len, y0, along + len, y1, along, y0, along + len, y1, along, y1);
          along += len;
          const shade = 0.85 + 0.15 * hash(nb * 7 + k);
          for (let v = 0; v < 6; v++) { col.push(wall[0] * shade, wall[1] * shade, wall[2] * shade); gnd.push(base); anc.push(ax0, az0); siz.push(size); }
        }
        const contour = ring.map((p) => new Vector2(p.x, p.y));
        const holes = poly.holes.map((h) => h.map((p) => new Vector2(p.x, p.y)));
        const all = [...contour, ...holes.flat()];
        for (const t of ShapeUtils.triangulateShape(contour, holes))
          for (const idx of t) {
            pos.push(mx(all[idx].x, ext), y1, mz(all[idx].y, ext));
            col.push(roof[0], roof[1], roof[2]);
            fac.push(-1, -1);
            gnd.push(base);
            anc.push(ax0, az0);
            siz.push(size);
          }
      }
    }
  };
  addLayer(vt?.layers.building, (p) => (p.hide_3d ? null : { top: Number(p.render_height ?? 6), minH: Number(p.render_min_height ?? 0), colour: p.colour }));
  addLayer(ov?.layers.building, (p) => (isExtraBuilding(p) ? { top: overtureHeight(p), minH: Number(p.min_height ?? 0) || 0 } : null));
  if (pos.length) {
    const position = new Float32Array(pos);
    out.buildings = {
      position, normal: flatNormals(position), color: new Float32Array(col), facade: new Float32Array(fac),
      aGround: new Float32Array(gnd), aAnchor: new Float32Array(anc), aSize: new Float32Array(siz),
    };
  }

  // --- trees: from canopy cover where there is any, else in mapped woods
  const spots: number[] = [];
  let crown = 1;
  const cover = inp.withTrees ? inp.cover : null;
  if (cover) {
    const tileW = (lon1 - lon0) * sx, tileH = (lat0 - lat1) * sy;
    const pixelM2 = (tileW / CANOPY_PX) * (tileH / CANOPY_PX);
    const uv = canopySpots(cover, CANOPY_PX, pixelM2, M2_PER_TREE, MAX_TREES, x * 31 + y);
    let wanted = 0;
    for (const v of cover) wanted += v;
    wanted = (wanted / 100) * pixelM2 / M2_PER_TREE;
    const E = 4096;
    for (let k = 0; k < uv.length; k += 2) {
      const u = uv[k], v = uv[k + 1];
      if (onRoof(u, v)) continue;
      const gz = ground(u * E, v * E, E);
      if (gz == null || gz < 0.5) continue;
      spots.push(mx(u * E, E), gz, mz(v * E, E));
    }
    // Thinned out to the cap: widen the crowns so the canopy still reads as closed.
    if (uv.length) crown = Math.min(1.6, Math.sqrt(Math.max(1, wanted / (uv.length / 2))));
  }
  const lc = inp.withTrees && !cover ? vt?.layers.landcover : undefined;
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
          const gz = ground(px, py, ext);
          if (gz == null || gz < 0.5) continue;
          spots.push(mx(px, ext), gz, mz(py, ext));
        }
      }
    }
  }
  const count = spots.length / 3;
  if (count) {
    const kinds = Array.from({ length: count }, (_, k) => (hash(k * 2.3 + x) < 0.55 ? 0 : 1));
    for (const s of [0, 1]) {
      // A random order, so the first n of them are an even thinning (TREE_VS in detail.ts).
      const idx = kinds.flatMap((v, k) => (v === s ? [k] : [])).sort((a, b) => hash(a * 3.17 + x + s) - hash(b * 3.17 + x + s));
      if (!idx.length) { out.trees.push(null); continue; }
      const aRank = new Float32Array(idx.length).map((_, j) => j / idx.length);
      const aInst = new Float32Array(idx.length * 4), aShape = new Float32Array(idx.length * 3), aTint = new Float32Array(idx.length * 3);
      idx.forEach((k, j) => {
        const h = (9 + hash(k * 1.7) * 16) * (s === 1 ? 0.75 : 1);
        aInst.set([spots[k * 3], spots[k * 3 + 1], spots[k * 3 + 2], h], j * 4);
        const a = hash(k) * Math.PI * 2;
        aShape.set([Math.cos(a), Math.sin(a), (0.8 + 0.4 * hash(k * 3.1)) * crown], j * 3);
        aTint.set(hsl(0.25 + 0.08 * hash(k * 9.7), 0.28 + 0.18 * hash(k * 2.9), 0.08 + 0.08 * hash(k * 4.1)), j * 3);
      });
      out.trees.push({ aInst, aShape, aTint, aRank });
    }
  }
  return out;
}
