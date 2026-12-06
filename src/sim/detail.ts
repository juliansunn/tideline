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
import { COMMON } from './shaders';
import { overtureTile } from './overture';
import { fetchCanopy } from './canopy';
import { buildTile, decodeImage, GROUND_N, type BuildInput, type BuildOutput } from './detailBuild';
import type { Scene } from './scene';
import { stats } from './stats';
import { Cancelled, hostOf, loads } from './loadQueue';
import { GROUND_MAP_GLSL } from './groundMap';
import { budget } from './budget';
import { gpuOnly } from './gpuOnly';

const Z = 14;
const MAX_TILES = budget.detailTiles;
/** Tiles out to this many from the centre one (7×7 at most). */
const MAX_RING = budget.detailRing;
/** Trees out to this many tiles from the centre one (fewer than buildings: there are many more of them). */
const TREE_RING = Math.min(2, MAX_RING);
/** Trees thin out past scene.thinD (m, set by the quality governor) to at most THIN_MIN of them. */
const THIN_MIN = 0.2;
/** Seconds a new tile takes to dissolve in. */
const FADE_S = 1.0;
/** Shown below DETAIL_MAX camera distance (fading over the last km). */
export const DETAIL_MAX = 5000;
const D = Math.PI / 180;

const tileX = (lon: number) => Math.floor(((lon + 180) / 360) * 2 ** Z);
const tileY = (lat: number) => Math.floor(((1 - Math.log(Math.tan(lat * D) + 1 / Math.cos(lat * D)) / Math.PI) / 2) * 2 ** Z);
const lonOf = (x: number) => (x / 2 ** Z) * 360 - 180;
const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** Z))) / D;

// One worker builds tiles in turn (they arrive a few at a time); in place
// where workers aren't available.
let worker: Worker | null | undefined;
let nextId = 0;
const waiting = new Map<number, { ok: (o: BuildOutput) => void; fail: (e: Error) => void }>();
function buildOffThread(input: BuildInput): Promise<BuildOutput> {
  if (worker === undefined) {
    try {
      worker = new Worker(new URL('./detailWorker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<{ id: number; out?: BuildOutput; error?: string }>) => {
        const w = waiting.get(e.data.id);
        waiting.delete(e.data.id);
        if (e.data.out) w?.ok(e.data.out); else w?.fail(new Error(e.data.error));
      };
    } catch { worker = null; }
  }
  if (!worker) return Promise.all([input.roofJpg, input.atlasJpg].map((b) => (b ? decodeImage(b).catch(() => null) : null))).then(([roofImg, atlasImg]) => buildTile({ ...input, roofJpg: null, atlasJpg: null, roofImg, atlasImg }));
  const id = nextId++;
  return new Promise((ok, fail) => { waiting.set(id, { ok, fail }); worker!.postMessage({ id, input }, [input.roofJpg, input.atlasJpg].filter((b): b is ArrayBuffer => !!b)); });
}

/** USGS aerial photo of a z14 tile (US only; ~1.9 m/px), for roof colours. */
const ROOF_PX = 1024;
/** Near the eye (tiles one ring out or closer) the photo is fetched sharper: it textures the roofs. */
const ROOF_PX_HI = 2048;
function tileBbox(x: number, y: number) {
  const M = 40075016.686, w = M / 2 ** Z;
  return [x * w - M / 2, M / 2 - (y + 1) * w, (x + 1) * w - M / 2, M / 2 - y * w].map((v) => v.toFixed(2)).join(',');
}
function roofPhotoUrl(x: number, y: number, px = ROOF_PX) {
  return `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export?bbox=${tileBbox(x, y)}&bboxSR=3857&imageSR=3857&size=${px},${px}&format=jpg&f=image`;
}
/** NAIP (~0.6 m/px, much sharper than the export above): the roofs' texture near the eye.
 *  Trees are still found in the USGS photo (treeLike is calibrated on its colours). */
function naipUrl(x: number, y: number) {
  return `https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage?bbox=${tileBbox(x, y)}&bboxSR=3857&imageSR=3857&size=${ROOF_PX_HI},${ROOF_PX_HI}&format=jpg&compressionQuality=85&f=image`;
}
const imageOrNull = (url: string, ms: number) =>
  fetch(url, { signal: AbortSignal.timeout(ms) }).then((r) => (r.ok && (r.headers.get('content-type') ?? '').includes('image') ? r.arrayBuffer() : null)).catch(() => null);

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
in vec2 aRoofUv;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform float uPixelAngle;
uniform vec2 uFadeR;
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
out vec2 vFacade;
out vec2 vRoofUv;
out float vKeep;
flat out float vSeed;
void main() {
  vRoofUv = aRoofUv;
  vec4 a = modelMatrix * vec4(aAnchor.x, 0.0, aAnchor.y, 1.0);
  vSeed = hash(aAnchor * 0.731 + 17.3); // one per building (its anchor corner)
  float g = mapGround(a.xz, aGround);
  // A building under ~1.5 px across dissolves (the imagery shows its roof).
  float dist = max(1.0, length(vec3(a.x, g * uExag, a.z) - uEye));
  vKeep = smoothstep(1.0, 2.0, abs(aSize) / (uPixelAngle * dist));
  // Out towards the edge of what's loaded, buildings thin out by distance
  // (not tile by tile), so the block's edge never shows.
  vKeep *= 1.0 - smoothstep(uFadeR.x, uFadeR.y, length(a.xz - uEye.xz));
  if (vKeep <= 0.0) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec4 w = modelMatrix * vec4(position.x, 0.0, position.z, 1.0);
  // Bridges (aSize < 0): each vertex at its own deck height, never under the drawn ground.
  if (aSize < 0.0) g = max(aGround, mapGround(w.xz, -1.0e4) + 0.25);
  w.y = g * uExag + position.y;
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
// up); windows catch the sky by day. At night a share of rooms is lit: uLit
// (by the hour) scaled per building, some buildings dark, a room one to three
// windows wide, warm or cool light. Far off, where windows are under a pixel,
// the facade glows with that share's average instead of a per-pixel coin toss.
const BUILDING_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec3 vCol;
in vec2 vFacade;
in vec2 vRoofUv;
in float vKeep;
flat in float vSeed;
uniform float uFade;
uniform float uLit;
uniform sampler2D uRoofTex;
uniform float uRoofOn;
out highp vec4 fragColor;
${LIT}
void main() {
  if (doorHidden(uFade) || doorHidden(vKeep)) discard;
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 albedo = vCol;
  // Roofs (faces looking up) show the aerial photo of themselves (roofAtlas.ts),
  // with the photo's colour cast pulled towards grey as for roof colours; red tile kept.
  if (uRoofOn > 0.5 && vRoofUv.x >= 0.0 && n.y > 0.45) {
    vec3 ph = texture(uRoofTex, vRoofUv).rgb * 1.25;
    float L = dot(ph, vec3(0.2126, 0.7152, 0.0722));
    if (!(ph.r > ph.g * 1.35 && ph.r > ph.b * 1.5)) ph = mix(vec3(L), ph, 0.7);
    albedo = ph;
  }
  vec3 glowC = vec3(0.0);
  if (vFacade.x >= 0.0 && vFacade.y > 0.6) {
    vec2 cell = vec2(vFacade.x / 3.2, (vFacade.y - 1.0) / 3.6);
    vec2 f = fract(cell);
    float win = step(0.18, f.x) * step(f.x, 0.82) * step(0.25, f.y) * step(f.y, 0.85);
    float aa = clamp(1.5 - 2.0 * max(fwidth(cell.x), fwidth(cell.y)), 0.0, 1.0);
    win = mix(0.35, win, aa);
    albedo = mix(albedo, vec3(0.22, 0.27, 0.32), win * 0.75);
    if (uNight > 0.01) {
      float share = uLit * mix(0.3, 1.7, fract(vSeed * 7.13)) * step(0.15, fract(vSeed * 3.71));
      float roomW = 1.0 + floor(fract(vSeed * 5.31) * 3.0);
      vec2 room = vec2(floor(floor(cell.x) / roomW), floor(cell.y));
      float h = hash(room + vSeed * 91.7);
      float on = step(h, share);
      float h2 = hash(room * 1.37 + vSeed * 13.1);
      vec3 tint = mix(vec3(1.0, 0.74, 0.42), vec3(0.85, 0.9, 1.0), step(0.75, h2)) * (0.55 + 0.6 * fract(h2 * 9.7));
      vec3 nearGlow = tint * win * on;
      vec3 farGlow = vec3(1.0, 0.8, 0.55) * 0.3 * share;
      glowC = mix(farGlow, nearGlow, aa) * uNight * 0.9;
    }
  }
  vec3 col = litColor(albedo, n) + glowC;
  fragColor = vec4(mix(col, uFogColor, hazeAt(vPos)), 1.0);
}`;

// Streetlights (detailBuild.ts lampsOf): aLamp = (x, ground, z, code), code
// the pool radius (m), negative for sodium orange. Two meshes share it: a
// pool of light on the ground (a flat disc that follows the drawn ground,
// added on), and the lamp head, a dot at least ~2 px across, so streets
// still read as strings of lights from far off. Night only.
const LAMP_VS = /* glsl */ `${COMMON}${GROUND_MAP_GLSL}
in vec3 position;
in vec4 aLamp;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform float uPixelAngle;
uniform vec2 uFadeR;
uniform float uHead;
out vec2 vQ;
out vec3 vCol;
out float vK;
out vec3 vPos;
void main() {
  vec4 base = modelMatrix * vec4(aLamp.x, 0.0, aLamp.z, 1.0);
  float keep = (1.0 - smoothstep(uFadeR.x, uFadeR.y, length(base.xz - uEye.xz))) * smoothstep(0.02, 0.3, uNight);
  if (keep <= 0.0) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  float g = mapGround(base.xz, aLamp.y);
  vCol = aLamp.w > 0.0 ? vec3(1.0, 0.86, 0.68) : vec3(1.0, 0.6, 0.26);
  vQ = position.xz;
  vec4 w;
  if (uHead > 0.5) {
    w = vec4(base.x, g * uExag + 7.5, base.z, 1.0);
    vec2 d = w.xz - uEye.xz;
    w.y -= dot(d, d) / (2.0 * 6371000.0);
    float dist = length(w.xyz - uEye);
    float size = max(0.45, 1.2 * uPixelAngle * dist);
    vec4 c = viewMatrix * w;
    c.xy += position.xz * size;
    vK = keep * min(1.0, 0.45 / size + 0.35);
    vPos = w.xyz;
    gl_Position = projectionMatrix * c;
    return;
  }
  float rad = abs(aLamp.w);
  w = modelMatrix * vec4(aLamp.x + position.x * rad, 0.0, aLamp.z + position.z * rad, 1.0);
  w.y = mapGround(w.xz, g) * uExag + 0.35;
  vec2 d = w.xz - uEye.xz;
  w.y -= dot(d, d) / (2.0 * 6371000.0);
  vK = keep;
  vPos = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const LAMP_FS = /* glsl */ `${COMMON}
in vec2 vQ;
in vec3 vCol;
in float vK;
in vec3 vPos;
uniform float uFade;
uniform float uHead;
out highp vec4 fragColor;
void main() {
  float r2 = dot(vQ, vQ);
  if (r2 >= 1.0) discard;
  float a = uHead > 0.5 ? pow(1.0 - sqrt(r2), 2.0) * 2.2 : pow(1.0 - r2, 2.0) * 0.32;
  fragColor = vec4(vCol * a * vK * uFade * (1.0 - hazeAt(vPos)), 1.0);
}`;

// Trees: a y-up model per instance. aInst = (x, ground, z, height),
// aShape = (cos, sin of the turn, crown width factor).
// Thinning with distance: past uThinD only a share of the trees (the first by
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
uniform float uThinD;
uniform vec2 uFadeR;
uniform float uLevel;
uniform float uRise;
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
out float vKeep;
void main() {
  vec4 base = modelMatrix * vec4(aInst.x, 0.0, aInst.z, 1.0);
  float g = mapGround(base.xz, aInst.y);
  // Raised sea (what-if): trees it covers are gone.
  if (uRise > 0.0 && g < uLevel) { vKeep = 0.0; gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  float dist = max(1.0, length(vec3(base.x, g * uExag, base.z) - uEye));
  float share = clamp(uThinD / dist, ${THIN_MIN.toFixed(2)}, 1.0);
  float grow = min(1.6, inversesqrt(share));
  float keep = clamp((share - aRank) / 0.06, 0.0, 1.0);
  keep *= smoothstep(1.0, 2.0, aInst.w * aShape.z * 0.7 * grow / (uPixelAngle * dist));
  keep *= 1.0 - smoothstep(uFadeR.x, uFadeR.y, length(base.xz - uEye.xz));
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
    if (!g.attributes.normal) g.computeVertexNormals(); // the shapes' own normals are smooth: soft, leafy shading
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
/** Push vertices in or out by a little noise of their position (shared corners move together), normals left round. */
function lumpy(g: THREE.BufferGeometry, amount: number, seed: number) {
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const n = Math.sin(x * 37.1 + y * 17.3 + z * 29.7 + seed * 5.1) * 43758.5453;
    const k = 1 + amount * ((n - Math.floor(n)) * 2 - 1);
    p.setXYZ(i, x * k, y * k, z * k);
  }
  return g;
}
/** Non-indexed copies of several geometries (positions and normals) as one. */
function mergeGeoms(gs: THREE.BufferGeometry[]) {
  const pos: number[] = [], nrm: number[] = [];
  for (const g0 of gs) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    pos.push(...(g.attributes.position.array as Float32Array));
    nrm.push(...(g.attributes.normal.array as Float32Array));
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  return out;
}
let treeShapes: THREE.BufferGeometry[] | null = null;
const shapes = () => (treeShapes ??= (() => {
  const trunk = new THREE.CylinderGeometry(0.035, 0.055, 0.35, 5).translate(0, 0.175, 0);
  // Conifer: three tiers, each a little narrower, overlapping.
  const tiers = mergeGeoms([
    new THREE.ConeGeometry(0.34, 0.5, 9).translate(0, 0.45, 0),
    new THREE.ConeGeometry(0.27, 0.42, 9).translate(0, 0.68, 0),
    new THREE.ConeGeometry(0.17, 0.34, 9).translate(0, 0.88, 0),
  ]);
  // Broadleaf: a lumpy main crown with two smaller lobes, so the outline isn't a ball.
  const lobes = mergeGeoms([
    lumpy(new THREE.IcosahedronGeometry(0.32, 1), 0.12, 1).scale(1, 0.8, 1).translate(0, 0.62, 0),
    lumpy(new THREE.IcosahedronGeometry(0.2, 1), 0.15, 2).translate(0.17, 0.55, 0.08),
    lumpy(new THREE.IcosahedronGeometry(0.19, 1), 0.15, 3).translate(-0.12, 0.6, -0.16),
  ]);
  return [mergeTree(trunk, tiers), mergeTree(trunk, lobes)];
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
  /** built with the sharp photo; its roofs' texture (roofAtlas.ts) */
  photoHi: boolean;
  tex: THREE.DataTexture | null;
};

export class Detail {
  private tiles = new Map<string, Tile>();
  private bufs = new Map<string, Promise<ArrayBuffer | null>>();
  private extra = new Map<string, Promise<ArrayBuffer | null>>();
  private canopy = new Map<string, Promise<Uint8Array | null>>();
  private photos = new Map<string, Promise<ArrayBuffer | null>>();
  private photosHi = new Map<string, Promise<ArrayBuffer | null>>();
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
  private queued<T>(kind: string, x: number, y: number, url: string, get: () => Promise<T>, host = hostOf(url), bias = 0) {
    return loads.add(`detail:${kind}:${x}/${y}`, host, () => { const p = this.prio(x, y); return p == null ? null : p + bias; }, get);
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

  private material(vs: string, fs: string, side: THREE.Side, fadeR: THREE.IUniform) {
    return new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: vs, fragmentShader: fs, side,
      uniforms: { ...this.scene.shared, ...(this.scene.groundMap?.uniforms ?? NO_MAP), uFade: { value: 0 }, uFadeR: fadeR },
    });
  }

  /** Distances from the eye (m) over which buildings and trees fade out
   *  towards the edge of the loaded block; shared by every tile's material,
   *  eased towards their targets so a bigger or smaller block is no jump. */
  private buildR = { value: new THREE.Vector2(1500, 2000) };
  private treeR = { value: new THREE.Vector2(1000, 1500) };
  private easeR(u: { value: THREE.Vector2 }, end: number, width: number, dt: number) {
    const v = u.value, step = 1500 * dt;
    const e = v.y + Math.max(-step, Math.min(step, end - v.y));
    v.set(Math.max(0, e - width), e);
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

  /** Ground (m) on a GROUND_N² grid over the tile, NaN where nothing draws yet. */
  private groundGrid(x: number, y: number) {
    const far = this.scene.farField!;
    const g = new Float32Array(GROUND_N * GROUND_N);
    const lon0 = lonOf(x), lon1 = lonOf(x + 1);
    for (let j = 0; j < GROUND_N; j++) {
      const lat = latOf(y + j / (GROUND_N - 1));
      for (let i = 0; i < GROUND_N; i++) {
        const [lx, lz] = far.toLocal(lon0 + (i / (GROUND_N - 1)) * (lon1 - lon0), lat);
        g[j * GROUND_N + i] = this.scene.groundAt(lx, lz) ?? NaN;
      }
    }
    return g;
  }

  private async build(x: number, y: number, withTrees: boolean, hi: boolean): Promise<Tile | null> {
    const [buf, extraBuf, cover, photo, sharp] = await Promise.all([
      this.fetchTile(x, y),
      this.cached(this.extra, x, y, () => this.queued('overture', x, y, 'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/', () => overtureTile(x, y))),
      withTrees ? this.cached(this.canopy, x, y, () => this.queued('canopy', x, y, '/api/canopy', () => fetchCanopy(x, y))) : null,
      this.cached(this.photos, x, y, () => {
        const url = roofPhotoUrl(x, y);
        // Slow (a rendered export): its own slots, after the ground imagery from the same server.
        return this.queued('photo', x, y, url, () => imageOrNull(url, 60000), 'usgs-export', -60);
      }),
      hi ? this.cached(this.photosHi, x, y, () => { const url = naipUrl(x, y); return this.queued('naip', x, y, url, () => imageOrNull(url, 45000), 'naip-export', -60); }) : null,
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
    const tile: Tile = { group, scale: [sx, sy], sig, trees: withTrees, probe, fade: 0, treeFade: 0, used: this.frame, mats, treeMats, photoHi: hi, tex: null };
    if (!buf && !extraBuf && !(withTrees && cover)) return tile;
    // Parsing, triangulating and placing run in a worker; the ground it needs
    // is sampled here on a grid.
    // A copy of the photo goes (it's transferred, and kept cached here for rebuilds).
    const out = await buildOffThread({ x, y, osm: buf, overture: extraBuf, cover, withTrees, sx, sy, exag: this.scene.exag, ground: this.groundGrid(x, y), roofJpg: photo ? photo.slice(0) : null, atlasJpg: sharp ? sharp.slice(0) : null });
    if (!this.scene.farField) return null;
    // Bounds for the whole tile (computing them would need the data, which is freed after upload).
    const tw = (lonOf(x + 1) - lonOf(x)) * sx, th = (latOf(y) - latOf(y + 1)) * sy;
    const tileSphere = new THREE.Sphere(new THREE.Vector3(tw / 2, 0, th / 2), Math.hypot(tw, th, 2000) / 2);
    if (out.buildings) {
      const g = new THREE.BufferGeometry();
      const b = out.buildings;
      g.setAttribute('position', new THREE.BufferAttribute(b.position, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(b.normal, 3));
      g.setAttribute('color', new THREE.BufferAttribute(b.color, 3));
      g.setAttribute('facade', new THREE.BufferAttribute(b.facade, 2));
      g.setAttribute('aGround', new THREE.BufferAttribute(b.aGround, 1));
      g.setAttribute('aAnchor', new THREE.BufferAttribute(b.aAnchor, 2));
      g.setAttribute('aSize', new THREE.BufferAttribute(b.aSize, 1));
      g.setAttribute('aRoofUv', new THREE.BufferAttribute(b.roofUv, 2));
      gpuOnly(g, tileSphere);
      const m = this.material(BUILDING_VS, BUILDING_FS, THREE.DoubleSide, this.buildR);
      const a = out.roofAtlas;
      if (a) {
        const tex = new THREE.DataTexture(a.data, a.w, a.h, THREE.RGBAFormat, THREE.UnsignedByteType);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.anisotropy = 4;
        tex.needsUpdate = true;
        tile.tex = tex;
      }
      m.uniforms.uRoofTex = { value: tile.tex };
      m.uniforms.uRoofOn = { value: tile.tex ? 1 : 0 };
      mats.push(m);
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    if (out.lamps) {
      const quad = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2); // x, z in -1..1 (y 0)
      for (const head of [0, 1]) {
        const g = new THREE.InstancedBufferGeometry();
        g.setIndex(quad.getIndex());
        g.setAttribute('position', quad.getAttribute('position'));
        g.setAttribute('aLamp', new THREE.InstancedBufferAttribute(head ? out.lamps : out.lamps.slice(), 4));
        g.instanceCount = out.lamps.length / 4;
        gpuOnly(g, tileSphere);
        const m = this.material(LAMP_VS, LAMP_FS, THREE.DoubleSide, head ? this.buildR : this.treeR);
        m.uniforms.uHead = { value: head };
        m.transparent = true;
        m.depthWrite = false;
        m.blending = THREE.AdditiveBlending;
        mats.push(m);
        const mesh = new THREE.Mesh(g, m);
        mesh.frustumCulled = false;
        mesh.renderOrder = 2;
        mesh.userData.lamp = true;
        group.add(mesh);
      }
    }
    shapes().forEach((shape, s) => {
      const t = out.trees[s];
      if (!t) return;
      const n = t.aRank.length;
      const g = new THREE.InstancedBufferGeometry();
      for (const a of ['position', 'normal', 'color']) g.setAttribute(a, (shape.getAttribute(a) as THREE.BufferAttribute).clone());
      g.setAttribute('aInst', new THREE.InstancedBufferAttribute(t.aInst, 4));
      g.setAttribute('aShape', new THREE.InstancedBufferAttribute(t.aShape, 3));
      g.setAttribute('aTint', new THREE.InstancedBufferAttribute(t.aTint, 3));
      g.setAttribute('aRank', new THREE.InstancedBufferAttribute(t.aRank, 1));
      gpuOnly(g, tileSphere);
      g.instanceCount = n;
      g.userData.full = n;
      const m = this.material(TREE_VS, TREE_FS, THREE.FrontSide, this.treeR);
      treeMats.push(m);
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      group.add(mesh);
    });
    return tile;
  }

  private drop(k: string) {
    const t = this.tiles.get(k);
    if (!t) return;
    this.scene.layers.remove(t.group);
    t.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    for (const m of [...t.mats, ...t.treeMats]) m.dispose();
    t.tex?.dispose();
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
      // Looking across (not down), the ground shows far: the whole block.
      const r = s.camera.pitch < 0.5 ? MAX_RING : Math.max(1, Math.min(MAX_RING, Math.ceil((d * 1.3) / tileM)));
      const tr = Math.min(TREE_RING, r);
      // The block is centred on the tile ahead of the eye, so everything
      // within about r tiles of the eye is in it: fade out just inside that.
      this.easeR(this.buildR, r * tileM - 200, 0.5 * tileM, dt);
      this.easeR(this.treeR, tr * tileM - 200, 0.6 * tileM, dt);
      const offs: Array<[number, number]> = [];
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) offs.push([dx, dy]);
      offs.sort((a, b) => Math.max(Math.abs(a[0]), Math.abs(a[1])) - Math.max(Math.abs(b[0]), Math.abs(b[1])) || Math.hypot(...a) - Math.hypot(...b));
      this.wantRing.clear();
      for (const [dx, dy] of offs) {
        want.set(`${cx + dx}/${cy + dy}`, Math.max(Math.abs(dx), Math.abs(dy)) <= tr);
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
      // Wholly past the fade: nothing of it would show.
      const ey = s.eyePos();
      const near = Math.hypot(Math.max(Math.min(px, qx) - ey.x, 0, ey.x - Math.max(px, qx)), Math.max(Math.min(pz, qz) - ey.z, 0, ey.z - Math.max(pz, qz)));
      t.group.visible = near < this.buildR.value.y && s.inView(px - 20, -50, pz - 20, qx + 20, top, qz + 20);
      const night = (s.shared.uNight.value as number) > 0.02;
      for (const c of t.group.children) {
        if (c.userData.lamp) c.visible = night;
        else if ((c as THREE.Mesh).geometry instanceof THREE.InstancedBufferGeometry) c.visible = near < this.treeR.value.y;
      }
      // Draw only the share of trees the nearest point of the tile keeps (TREE_VS).
      if (t.group.visible && t.trees) {
        const e = s.eyePos();
        const dx = Math.max(Math.min(px, qx) - e.x, 0, e.x - Math.max(px, qx)), dz = Math.max(Math.min(pz, qz) - e.z, 0, e.z - Math.max(pz, qz));
        const dy = Math.max(0, e.y - Math.max(...t.probe) * s.exag);
        const share = Math.min(1, Math.max(THIN_MIN, s.thinD / Math.max(1, Math.hypot(dx, dz, dy))) + 0.06);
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
    const hiAt = (k: string) => (this.wantRing.get(k) ?? 9) <= 1;
    for (const [k, trees] of want) if (!this.tiles.has(k)) { missing++; this.load(k, false, trees, hiAt(k)); }
    this.missing = missing;
    if (this.frame % 15 === 0)
      for (const [k, trees] of want) {
        const t = this.tiles.get(k);
        if (!t || this.pending.has(k)) continue;
        const [x, y] = k.split('/').map(Number);
        // With the ground map, buildings and trees follow the drawn ground
        // on the GPU: no rebuild when it changes.
        const followsGround = !!this.scene.groundMap?.on;
        // Near tiles built with the coarse photo get the sharp one (roofs).
        if ((trees && !t.trees) || (hiAt(k) && !t.photoHi) || (!followsGround && this.groundSig(x, y) !== t.sig)) this.load(k, true, trees, hiAt(k) || t.photoHi);
      }
    if (this.tiles.size > MAX_TILES) {
      const old = [...this.tiles.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, this.tiles.size - MAX_TILES);
      for (const [k] of old) if (!want.has(k)) this.drop(k);
    }
  }

  private load(k: string, replace: boolean, trees: boolean, hi: boolean) {
    if (this.pending.has(k) || this.pending.size >= 3) return;
    this.pending.add(k);
    const [x, y] = k.split('/').map(Number);
    this.build(x, y, trees, hi).then((t) => {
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
