// Close-up detail for explore mode: buildings extruded from OpenStreetMap
// footprints (OpenFreeMap vector tiles, z14, OSM heights where mapped), filled
// in with Overture's other footprints (ML-detected and the like) where OSM has
// none, and instanced trees placed from NLCD tree canopy cover (US) or, where
// there is none, scattered through mapped woods. They stand on whatever
// ground the scene draws there (the detailed window where its tile is in,
// else the horizon ring, triangle for triangle) and are rebuilt when what
// draws the ground changes. Built per z14 tile out to the haze, nearest
// first; trees only on the tiles next to the camera target.

import * as THREE from 'three';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { COMMON } from './shaders';
import { isExtraBuilding, overtureHeight, overtureTile } from './overture';
import { CANOPY_PX, canopySpots, fetchCanopy } from './canopy';
import type { Scene } from './scene';
import { stats } from './stats';
import { Cancelled, hostOf, loads } from './loadQueue';
import { GROUND_MAP_GLSL } from './groundMap';

const Z = 14;
const MAX_TREES = 12000;
/** Canopy area per drawn tree (m²): roughly one rendered crown. */
const M2_PER_TREE = 110;
const MAX_TILES = 70;
/** Tiles out to this many from the centre one (7×7 at most). */
const MAX_RING = 3;
/** Trees thin out past this distance (m) to at most THIN_MIN of them. */
const THIN_D = 900;
const THIN_MIN = 0.2;
/** Seconds a new tile takes to dissolve in. */
const FADE_S = 1.0;
/** Shown below DETAIL_MAX camera distance (fading over the last km). */
export const DETAIL_MAX = 5000;
const D = Math.PI / 180;

type Pt = { x: number; y: number };
const tileX = (lon: number) => Math.floor(((lon + 180) / 360) * 2 ** Z);
const tileY = (lat: number) => Math.floor(((1 - Math.log(Math.tan(lat * D) + 1 / Math.cos(lat * D)) / Math.PI) / 2) * 2 ** Z);
const lonOf = (x: number) => (x / 2 ** Z) * 360 - 180;
const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** Z))) / D;
const hash = (n: number) => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); };
const WALLS = ['#d9d2c5', '#cfc6b6', '#e3ddd2', '#c2b8a8', '#d6cbbb', '#bfb6ab', '#e8e2d8'].map((c) => new THREE.Color(c));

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

// Positions are (x, height above the ground, z) in metres from the tile's
// north-west corner. The base is the drawn ground (ground map) at aAnchor,
// the footprint's lowest corner when built; aGround is that height as it was
// then, used where the map doesn't reach.
const BUILDING_VS = /* glsl */ `${COMMON}${GROUND_MAP_GLSL}
in vec3 position;
in vec3 normal;
in vec3 color;
in vec2 facade;
in float aGround;
in vec2 aAnchor;
in float aSize;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform float uPixelAngle;
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
out vec2 vFacade;
out float vKeep;
void main() {
  vec4 a = modelMatrix * vec4(aAnchor.x, 0.0, aAnchor.y, 1.0);
  float g = mapGround(a.xz, aGround);
  // A building under ~1.5 px across dissolves (the imagery shows its roof).
  float dist = max(1.0, length(vec3(a.x, g * uExag, a.z) - uEye));
  vKeep = smoothstep(1.0, 2.0, aSize / (uPixelAngle * dist));
  if (vKeep <= 0.0) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec4 w = modelMatrix * vec4(position.x, g * uExag + position.y, position.z, 1.0);
  vec2 d = w.xz - uEye.xz;
  w.y -= dot(d, d) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vN = normal;
  vCol = color;
  vFacade = facade;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const LIT = /* glsl */ `
vec3 litColor(vec3 albedo, vec3 n) {
  float lambert = max(dot(n, uSun), 0.0);
  vec3 light = uAmbient * (0.65 + 0.45 * (0.5 + 0.5 * n.y)) * 0.8 + uSunColor * lambert * 0.95;
  return albedo * light * 1.1;
}
bool doorHidden(float f) { return f < 0.999 && f <= hash(floor(gl_FragCoord.xy)) * 0.998 + 0.001; }
`;

// Walls get a window grid from the facade attribute (metres along, metres
// up); windows catch the sky by day and some glow warm at night.
const BUILDING_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec3 vCol;
in vec2 vFacade;
in float vKeep;
uniform float uFade;
out highp vec4 fragColor;
${LIT}
void main() {
  if (doorHidden(uFade) || doorHidden(vKeep)) discard;
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 albedo = vCol;
  float glow = 0.0;
  if (vFacade.x >= 0.0 && vFacade.y > 3.0) {
    vec2 cell = vec2(vFacade.x / 3.2, (vFacade.y - 1.0) / 3.6);
    vec2 f = fract(cell);
    float win = step(0.18, f.x) * step(f.x, 0.82) * step(0.25, f.y) * step(f.y, 0.85);
    float aa = clamp(1.5 - 2.0 * max(fwidth(cell.x), fwidth(cell.y)), 0.0, 1.0);
    win = mix(0.35, win, aa);
    float h = hash(floor(cell) + 3.7);
    albedo = mix(albedo, vec3(0.22, 0.27, 0.32), win * 0.75);
    glow = win * step(0.55, h) * uNight * 0.9;
  }
  vec3 col = litColor(albedo, n) + vec3(1.0, 0.78, 0.45) * glow;
  fragColor = vec4(mix(col, uFogColor, hazeAt(vPos)), 1.0);
}`;

// Trees: a y-up model per instance. aInst = (x, ground, z, height),
// aShape = (cos, sin of the turn, crown width factor).
// Thinning with distance: past THIN_D only a share of the trees (the first by
// aRank, a random order) is kept, each a little larger so woods still read as
// woods; and anything under ~1.5 px across dissolves (vKeep → dither).
const TREE_VS = /* glsl */ `${COMMON}${GROUND_MAP_GLSL}
in vec3 position;
in vec3 normal;
in vec3 color;
in vec4 aInst;
in vec3 aShape;
in vec3 aTint;
in float aRank;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform float uPixelAngle;
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
out float vKeep;
void main() {
  vec4 base = modelMatrix * vec4(aInst.x, 0.0, aInst.z, 1.0);
  float g = mapGround(base.xz, aInst.y);
  float dist = max(1.0, length(vec3(base.x, g * uExag, base.z) - uEye));
  float share = clamp(${THIN_D.toFixed(1)} / dist, ${THIN_MIN.toFixed(2)}, 1.0);
  float grow = min(1.6, inversesqrt(share));
  float keep = clamp((share - aRank) / 0.06, 0.0, 1.0);
  keep *= smoothstep(1.0, 2.0, aInst.w * aShape.z * 0.7 * grow / (uPixelAngle * dist));
  vKeep = keep;
  if (keep <= 0.0) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  mat2 rot = mat2(aShape.x, aShape.y, -aShape.y, aShape.x);
  vec3 p = position * vec3(aShape.z * aInst.w, aInst.w, aShape.z * aInst.w) * grow;
  p.xz = rot * p.xz;
  vec3 n = normal;
  n.xz = rot * n.xz;
  vec4 w = modelMatrix * vec4(aInst.x + p.x, g * uExag + p.y - 0.5, aInst.z + p.z, 1.0);
  vec2 d = w.xz - uEye.xz;
  w.y -= dot(d, d) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vN = n;
  vCol = color * aTint;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const TREE_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec3 vCol;
in float vKeep;
uniform float uFade;
out highp vec4 fragColor;
${LIT}
void main() {
  if (doorHidden(uFade) || doorHidden(vKeep)) discard;
  vec3 col = litColor(vCol, normalize(vN));
  fragColor = vec4(mix(col, uFogColor, hazeAt(vPos)), 1.0);
}`;

/** Trunk (brown) + crown (white, tinted per instance) as one geometry with vertex colours. */
function mergeTree(trunk: THREE.BufferGeometry, crown: THREE.BufferGeometry) {
  const parts = [trunk, crown].map((g) => (g.index ? g.toNonIndexed() : g));
  const colours = [new THREE.Color(0x5a4636).multiplyScalar(0.5), new THREE.Color(1, 1, 1)];
  const pos: number[] = [], nrm: number[] = [], col: number[] = [];
  parts.forEach((g, i) => {
    g.computeVertexNormals();
    pos.push(...(g.attributes.position.array as Float32Array));
    nrm.push(...(g.attributes.normal.array as Float32Array));
    for (let k = 0; k < g.attributes.position.count; k++) col.push(colours[i].r, colours[i].g, colours[i].b);
  });
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return out;
}
let treeShapes: THREE.BufferGeometry[] | null = null;
const shapes = () => (treeShapes ??= (() => {
  const trunk = new THREE.CylinderGeometry(0.05, 0.07, 0.3, 5).translate(0, 0.15, 0);
  return [
    mergeTree(trunk, new THREE.ConeGeometry(0.34, 0.85, 7).translate(0, 0.62, 0)),
    mergeTree(trunk, new THREE.IcosahedronGeometry(0.36, 0).scale(1, 0.85, 1).translate(0, 0.62, 0)),
  ];
})());

const NO_MAP = { uGround: { value: null }, uGOn: { value: 0 }, uGSize: { value: 2 } };

type Tile = {
  group: THREE.Group;
  /** metres per degree when built (the local frame can be re-centred) */
  scale: [number, number];
  /** what drew the ground at a few points when built (see groundSig) */
  sig: string;
  trees: boolean;
  /** ground (m, before exaggeration) at a 3×3 grid when built: how far a rebuild moves things */
  probe: number[];
  fade: number;
  /** trees dissolve in on their own when a tile gains them later */
  treeFade: number;
  used: number;
  mats: THREE.RawShaderMaterial[];
  treeMats: THREE.RawShaderMaterial[];
};

export class Detail {
  private tiles = new Map<string, Tile>();
  private bufs = new Map<string, Promise<ArrayBuffer | null>>();
  private extra = new Map<string, Promise<ArrayBuffer | null>>();
  private canopy = new Map<string, Promise<Uint8Array | null>>();
  private pending = new Set<string>();
  private frame = 0;
  private last = 0;
  enabled = true;

  private missing = 0;
  /** Tiles wanted now and their ring (0 = the centre tile), for download priority. */
  private wantRing = new Map<string, number>();
  constructor(private scene: Scene, private url: Promise<string>) {
    stats.busy.detail = () => (this.enabled ? this.pending.size + this.missing : 0);
  }

  /** Download priority of a tile's data (loadQueue.ts); null once not wanted. */
  private prio(x: number, y: number): number | null {
    const ring = this.wantRing.get(`${x}/${y}`);
    const far = this.scene.farField;
    if (ring == null || !far) return null;
    const [ax, az] = far.toLocal(lonOf(x), latOf(y)), [bx, bz] = far.toLocal(lonOf(x + 1), latOf(y + 1));
    return 200 - 25 * ring + this.scene.viewPriority(ax, az, bx, bz, 600);
  }
  /** Fetch through the shared queue. */
  private queued<T>(kind: string, x: number, y: number, url: string, get: () => Promise<T>) {
    return loads.add(`detail:${kind}:${x}/${y}`, hostOf(url), () => this.prio(x, y), get);
  }

  private fetchTile(x: number, y: number) {
    return this.cached(this.bufs, x, y, () => this.url.then((u) => {
      const url = u.replace('{z}', String(Z)).replace('{x}', String(x)).replace('{y}', String(y));
      return this.queued('osm', x, y, url, () => fetch(url).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null));
    }));
  }

  /** Per-tile cache in front of a fetcher, capped like the vector tiles. */
  private cached<T>(m: Map<string, Promise<T>>, x: number, y: number, get: () => Promise<T>) {
    const k = `${x}/${y}`;
    let p = m.get(k);
    if (!p) {
      p = get();
      m.set(k, p);
      p.catch(() => m.get(k) === p && m.delete(k)); // dropped from the queue: fetch again later
      if (m.size > MAX_TILES) m.delete(m.keys().next().value!);
    }
    return p;
  }

  private material(vs: string, fs: string, side: THREE.Side) {
    return new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: vs, fragmentShader: fs, side,
      uniforms: { ...this.scene.shared, ...(this.scene.groundMap?.uniforms ?? NO_MAP), uFade: { value: 0 } },
    });
  }

  /** Which mesh draws the ground at the tile's corners and centre. */
  private groundSig(x: number, y: number) {
    const far = this.scene.farField!;
    let sig = '';
    for (const [fx, fy] of [[0.5, 0.5], [0.02, 0.02], [0.98, 0.02], [0.02, 0.98], [0.98, 0.98]]) {
      const [lx, lz] = far.toLocal(lonOf(x + fx), latOf(y + fy));
      sig += (this.scene.groundWithSource(lx, lz)?.src ?? '-') + ',';
    }
    return sig;
  }

  private async build(x: number, y: number, withTrees: boolean): Promise<Tile | null> {
    const [buf, extraBuf, cover] = await Promise.all([
      this.fetchTile(x, y),
      this.cached(this.extra, x, y, () => this.queued('overture', x, y, 'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/', () => overtureTile(x, y))),
      withTrees ? this.cached(this.canopy, x, y, () => this.queued('canopy', x, y, '/api/canopy', () => fetchCanopy(x, y))) : null,
    ]);
    const far = this.scene.farField;
    if (!far) return null;
    const lon0 = lonOf(x), lat0 = latOf(y), lon1 = lonOf(x + 1), lat1 = latOf(y + 1);
    const sx = far.scale.x, sy = far.scale.y;
    const group = new THREE.Group();
    const mats: THREE.RawShaderMaterial[] = [];
    const sig = this.groundSig(x, y);
    if (sig.includes('-')) return null; // no ground there yet: try again later
    const probe: number[] = [];
    for (const fy of [0.1, 0.5, 0.9]) for (const fx of [0.1, 0.5, 0.9]) {
      const [lx, lz] = far.toLocal(lonOf(x + fx), latOf(y + fy));
      probe.push(this.scene.groundAt(lx, lz) ?? 0);
    }
    const treeMats: THREE.RawShaderMaterial[] = [];
    const tile: Tile = { group, scale: [sx, sy], sig, trees: withTrees, probe, fade: 0, treeFade: 0, used: this.frame, mats, treeMats };
    const vt = buf ? new VectorTile(new PbfReader(new Uint8Array(buf))) : null;
    const ov = extraBuf ? new VectorTile(new PbfReader(new Uint8Array(extraBuf))) : null;
    if (!vt && !ov) return tile;
    // Tile units → metres from the north-west corner, and the ground there.
    const mx = (px: number, ext: number) => (px / ext) * (lon1 - lon0) * sx;
    const mz = (py: number, ext: number) => {
      const lat = latOf(y + py / ext);
      return (lat0 - lat) * sy;
    };
    const ground = (px: number, py: number, ext: number) => {
      const lon = lon0 + (px / ext) * (lon1 - lon0), lat = latOf(y + py / ext);
      const [lx, lz] = far.toLocal(lon, lat);
      return this.scene.groundAt(lx, lz);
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
    const c = new THREE.Color();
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
        polys: for (const poly of polygons(f.loadGeometry() as Pt[][])) {
          const ring = poly.outer;
          nb++;
          const first = ring[0];
          if (first.x < 0 || first.y < 0 || first.x >= ext || first.y >= ext) continue polys; // the neighbouring tile owns it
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
          const size = Math.max(Math.hypot(bx1 - bx0, bz1 - bz0) * 0.7, top * this.scene.exag * 0.7);
          const wall = typeof pk.colour === 'string' && pk.colour.startsWith('#') ? c.set(pk.colour) : c.copy(WALLS[Math.floor(hash(nb + i * 0.37) * WALLS.length)]);
          const roof = wall.clone().multiplyScalar(0.78);
          const y0 = minH ? minH : -4, y1 = Math.max(top, minH + 2);
          let along = 0;
          for (let k = 0; k < ring.length - 1; k++) {
            const ax = mx(ring[k].x, ext), az = mz(ring[k].y, ext), bx = mx(ring[k + 1].x, ext), bz = mz(ring[k + 1].y, ext);
            pos.push(ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az);
            const len = Math.hypot(bx - ax, bz - az);
            fac.push(along, y0, along + len, y0, along + len, y1, along, y0, along + len, y1, along, y1);
            along += len;
            const shade = 0.85 + 0.15 * hash(nb * 7 + k);
            for (let v = 0; v < 6; v++) { col.push(wall.r * shade, wall.g * shade, wall.b * shade); gnd.push(base); anc.push(ax0, az0); siz.push(size); }
          }
          const contour = ring.map((p) => new THREE.Vector2(p.x, p.y));
          const holes = poly.holes.map((h) => h.map((p) => new THREE.Vector2(p.x, p.y)));
          const all = [...contour, ...holes.flat()];
          for (const t of THREE.ShapeUtils.triangulateShape(contour, holes))
            for (const idx of t) {
              pos.push(mx(all[idx].x, ext), y1, mz(all[idx].y, ext));
              col.push(roof.r, roof.g, roof.b);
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
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setAttribute('facade', new THREE.Float32BufferAttribute(fac, 2));
      g.setAttribute('aGround', new THREE.Float32BufferAttribute(gnd, 1));
      g.setAttribute('aAnchor', new THREE.Float32BufferAttribute(anc, 2));
      g.setAttribute('aSize', new THREE.Float32BufferAttribute(siz, 1));
      g.computeVertexNormals();
      const m = this.material(BUILDING_VS, BUILDING_FS, THREE.DoubleSide);
      mats.push(m);
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      group.add(mesh);
    }

    // --- trees: from canopy cover where there is any, else in mapped woods
    const spots: number[] = [];
    let crown = 1;
    if (withTrees && cover) {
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
    const lc = withTrees && !cover ? vt?.layers.landcover : undefined;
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
    {
      const count = spots.length / 3;
      if (count) {
        const kinds = Array.from({ length: count }, (_, k) => (hash(k * 2.3 + x) < 0.55 ? 0 : 1));
        shapes().forEach((shape, s) => {
          // A random order, so the first n of them are an even thinning (see TREE_VS).
          const idx = kinds.flatMap((v, k) => (v === s ? [k] : [])).sort((a, b) => hash(a * 3.17 + x + s) - hash(b * 3.17 + x + s));
          if (!idx.length) return;
          const rank = new Float32Array(idx.length).map((_, j) => j / idx.length);
          const inst = new Float32Array(idx.length * 4), shp = new Float32Array(idx.length * 3), tint = new Float32Array(idx.length * 3);
          const t = new THREE.Color();
          idx.forEach((k, j) => {
            const h = (9 + hash(k * 1.7) * 16) * (s === 1 ? 0.75 : 1);
            inst.set([spots[k * 3], spots[k * 3 + 1], spots[k * 3 + 2], h], j * 4);
            const a = hash(k) * Math.PI * 2;
            shp.set([Math.cos(a), Math.sin(a), (0.8 + 0.4 * hash(k * 3.1)) * crown], j * 3);
            t.setHSL(0.25 + 0.08 * hash(k * 9.7), 0.28 + 0.18 * hash(k * 2.9), 0.08 + 0.08 * hash(k * 4.1));
            tint.set([t.r, t.g, t.b], j * 3);
          });
          const g = new THREE.InstancedBufferGeometry();
          for (const a of ['position', 'normal', 'color']) g.setAttribute(a, (shape.getAttribute(a) as THREE.BufferAttribute).clone());
          g.setAttribute('aInst', new THREE.InstancedBufferAttribute(inst, 4));
          g.setAttribute('aShape', new THREE.InstancedBufferAttribute(shp, 3));
          g.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 3));
          g.setAttribute('aRank', new THREE.InstancedBufferAttribute(rank, 1));
          g.instanceCount = idx.length;
          g.userData.full = idx.length;
          const m = this.material(TREE_VS, TREE_FS, THREE.FrontSide);
          treeMats.push(m);
          const mesh = new THREE.Mesh(g, m);
          mesh.frustumCulled = false;
          group.add(mesh);
        });
      }
    }
    return tile;
  }

  private drop(k: string) {
    const t = this.tiles.get(k);
    if (!t) return;
    this.scene.layers.remove(t.group);
    t.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    for (const m of [...t.mats, ...t.treeMats]) m.dispose();
    this.tiles.delete(k);
  }

  update() {
    const s = this.scene, far = s.farField;
    if (!far) return;
    this.frame++;
    const now = performance.now() / 1000;
    const dt = this.last ? Math.min(0.1, now - this.last) : 0;
    this.last = now;
    const d = s.viewRange;
    const show = this.enabled ? 1 - THREE.MathUtils.smoothstep(d, DETAIL_MAX - 1000, DETAIL_MAX) : 0;
    // Tile key → whether it gets trees, nearest first. The block grows with
    // the camera distance: looking across, buildings go out to the haze.
    const want = new Map<string, boolean>();
    if (show <= 0) this.wantRing.clear();
    if (show > 0) {
      // Centred a little ahead when moving: the tiles you're heading for load first.
      const [lx, lz] = s.lead(1.2, 1200);
      const [lon, lat] = far.lonLat(lx, lz);
      const cx = tileX(lon), cy = tileY(lat);
      const tileM = (40_075_016 * Math.cos(lat * D)) / 2 ** Z;
      const r = Math.max(1, Math.min(MAX_RING, Math.ceil((d * 1.3) / tileM)));
      const offs: Array<[number, number]> = [];
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) offs.push([dx, dy]);
      offs.sort((a, b) => Math.max(Math.abs(a[0]), Math.abs(a[1])) - Math.max(Math.abs(b[0]), Math.abs(b[1])) || Math.hypot(...a) - Math.hypot(...b));
      this.wantRing.clear();
      for (const [dx, dy] of offs) {
        want.set(`${cx + dx}/${cy + dy}`, Math.max(Math.abs(dx), Math.abs(dy)) <= 1);
        this.wantRing.set(`${cx + dx}/${cy + dy}`, Math.max(Math.abs(dx), Math.abs(dy)));
      }
      // The ground map covers every tile in the block.
      const [gx, gz] = far.toLocal(lonOf(cx + 0.5), latOf(cy + 0.5));
      s.groundMap?.place(gx, gz, (2 * r + 1.25) * tileM);
    }
    for (const [k, t] of this.tiles) {
      const on = want.has(k);
      t.group.visible = on;
      if (!on) continue;
      t.used = this.frame;
      const [x, y] = k.split('/').map(Number);
      const lon0 = lonOf(x), lat0 = latOf(y);
      const [px, pz] = far.toLocal(lon0, lat0);
      // Off screen: not drawn (still kept, and fading in as if it were).
      const [qx, qz] = far.toLocal(lonOf(x + 1), latOf(y + 1));
      const top = (Math.max(...t.probe) + 250) * s.exag;
      t.group.visible = s.inView(px - 20, -50, pz - 20, qx + 20, top, qz + 20);
      // Draw only the share of trees the nearest point of the tile keeps (TREE_VS).
      if (t.group.visible && t.trees) {
        const e = s.eyePos();
        const dx = Math.max(Math.min(px, qx) - e.x, 0, e.x - Math.max(px, qx)), dz = Math.max(Math.min(pz, qz) - e.z, 0, e.z - Math.max(pz, qz));
        const dy = Math.max(0, e.y - Math.max(...t.probe) * s.exag);
        const share = Math.min(1, Math.max(THIN_MIN, THIN_D / Math.max(1, Math.hypot(dx, dz, dy))) + 0.06);
        t.group.traverse((o) => {
          const g = (o as THREE.Mesh).geometry as THREE.InstancedBufferGeometry | undefined;
          if (g?.isInstancedBufferGeometry && g.userData.full) g.instanceCount = Math.min(g.userData.full, Math.ceil(g.userData.full * share));
        });
      }
      t.group.position.set(px, 0, pz);
      t.group.scale.set(far.scale.x / t.scale[0], 1, far.scale.y / t.scale[1]);
      t.fade = Math.min(1, t.fade + dt / FADE_S);
      t.treeFade = Math.min(t.fade, t.treeFade + dt / FADE_S);
      for (const m of t.mats) m.uniforms.uFade.value = t.fade * show;
      for (const m of t.treeMats) m.uniforms.uFade.value = t.treeFade * show;
    }
    // New tiles first (nearest first), then rebuilds: trees now wanted, or a
    // different mesh drawing the ground (the window's tile came in or moved,
    // a sharper ring loaded).
    let missing = 0;
    for (const [k, trees] of want) if (!this.tiles.has(k)) { missing++; this.load(k, false, trees); }
    this.missing = missing;
    if (this.frame % 15 === 0)
      for (const [k, trees] of want) {
        const t = this.tiles.get(k);
        if (!t || this.pending.has(k)) continue;
        const [x, y] = k.split('/').map(Number);
        // With the ground map, buildings and trees follow the drawn ground
        // on the GPU: no rebuild when it changes.
        const followsGround = !!this.scene.groundMap?.on;
        if ((trees && !t.trees) || (!followsGround && this.groundSig(x, y) !== t.sig)) this.load(k, true, trees);
      }
    if (this.tiles.size > MAX_TILES) {
      const old = [...this.tiles.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, this.tiles.size - MAX_TILES);
      for (const [k] of old) if (!want.has(k)) this.drop(k);
    }
  }

  private load(k: string, replace: boolean, trees: boolean) {
    if (this.pending.has(k) || this.pending.size >= 3) return;
    this.pending.add(k);
    const [x, y] = k.split('/').map(Number);
    this.build(x, y, trees).then((t) => {
      if (!t) return;
      const old = this.tiles.get(k);
      if (old) {
        t.fade = replace ? 1 : old.fade;
        // Trees already showing stay shown; newly added ones dissolve in.
        t.treeFade = old.trees ? old.treeFade : 0;
        // How far things moved: nothing when they follow the ground map.
        const moved = this.scene.groundMap?.on ? 0 : Math.max(...t.probe.map((h, i) => Math.abs(h - old.probe[i]))) * this.scene.exag;
        if (old.group.visible) stats.note('detail-rebuild', moved);
        this.drop(k);
      } else stats.note('detail-new');
      this.tiles.set(k, t);
      this.scene.layers.add(t.group);
    }).catch((e) => { if (!(e instanceof Cancelled)) console.warn('detail tile failed', k, e); }).finally(() => this.pending.delete(k));
  }

  dispose() {
    for (const k of [...this.tiles.keys()]) this.drop(k);
  }
}
