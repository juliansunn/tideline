// Quadtree terrain (preview, behind a flag): one tree of Web Mercator tiles
// for the whole view, from the continent down to ~2 m imagery, replacing the
// detailed window + horizon rings + clipmap + close-up imagery stack.
//
//  - Which tiles: screen-space error (tiles.ts). A tile's imagery texel
//    should be about `px` pixels; nearer than that, its four children draw.
//  - No pops: every vertex knows where it would be in its parent's mesh.
//    Approaching the distance where a tile hands over to its parent, it
//    slides into exactly the parent's shape (CDLOD geomorph), so the swap
//    changes nothing on screen. A tile that has just arrived starts in its
//    parent's shape and relaxes into its own over APPEAR_S, its imagery
//    cross-fading from the parent's.
//  - Per-tile GPU resources: an arrival is one small upload; nothing else
//    is rebuilt.
//  - Data: AWS Terrain Tiles (Terrarium) for heights to z15, USGS imagery to
//    z16. Deeper tiles reuse an ancestor's heights (a sub-rectangle of its
//    texture), as does a tile whose own data failed.
//
// Positions are in the scene's local frame (FarField.toLocal), each tile's
// vertices relative to its own centre so float precision stays local.

import * as THREE from 'three';
import { BED_GLSL, COMMON } from '../shaders';
import { GDRAW_GLSL } from '../groundMap';
import { hostOf, loads, Cancelled } from '../loadQueue';
import { lowMemory } from '../budget';
import { gridMeshHeight } from '../meshHeight';
import { coastalCandidate, blendCoast, COAST_MAX_M } from './coastal';
import { diag } from '../../lib/diagnostics';
import { stats } from '../stats';
import { NAIP_BLANK_BYTES, naipTileUrl } from '../../data/elevation';
import { EOX_MAX_Z, fallbackTileUrl, photoTileUrl, usgsTile } from '../../data/imagery';
import type { FarField } from '../farField';
import { tilesUrl } from '../labels';
import { LAND_FLOOR_M, MASK_ZOOMS, OCEAN_SHORE_M, dryMask, isSea, mapCode, maskAt, type WaterMask } from './waterMask';
import { LEVEE_HOLD_M } from '../flood';
import { UploadQueue } from '../../stream/uploads';
import { Workers } from './workers';
import { ROAD_MIN_Z, roadsWanted } from '../roads';
import {
  TILE_PX, type Box, boxDistance, horizonM, keyOf, latOfY, lodK, lonOfX, selectTiles, tileGrid, quadrantRanges, xOfLon, yOfLat,
} from './tiles';

const TERRAIN = (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
// USGS imagery basemap to z16 (~2 m); z17 is NAIP (~0.5 m, 512 px) through
// a direct NAIP export, slow when cold, so it's fetched last and the z16 tile fills
// in meanwhile (and where NAIP has nothing). Outside the US: EOX Sentinel-2
// (imagery.ts) to z15, the parent tile beyond. Null: nothing to fetch.
const IMAGERY = (z: number, x: number, y: number): string | null =>
  z <= 16 ? photoTileUrl(z, x, y, EOX_MAX_Z) : usgsTile(z, x, y) ? naipTileUrl(z, x, y) : null;
const ROOT_Z = 2;
// NOAA coastal DEMs (CUDEM 1/9", ~3 m, land and seafloor) as z16 heights,
// fetched straight from NOAA in a tile worker; asked for only where the z15 tile has low ground (they
// cover the coast). Cells NOAA lacks are filled from the z15 tile.
const NOAA_Z = 16;

/** The coast simulation's heights come from this level (≈ 7.6 m texels at
 *  37° N, a little finer than the simulation's grid); its coastal tiles also
 *  get NOAA's DEM, for the bathymetry the wave refraction runs on. */
const SIM_Z = 14;
const SIM_PRIO = 560;
/** The first view waits for heights down to FIRST_Z and imagery down to
 *  FIRST_IMG_Z, in view, at most FIRST_MAX_MS. */
const FIRST_Z = 9;
const FIRST_IMG_Z = 7;
const FIRST_MAX_MS = 3000;
const ELEV_MAX_Z = 15;
const IMG_MAX_Z = 17;
const APPEAR_S = 0.6;
/** Imagery landing on a tile already drawn fades in over this long. */
const IMG_FADE_S = 0.5;
/** Moving, also fetch for where the eye will be this many seconds on. */
const LEAD_S = 4;
/** Tiles used within this long are never evicted. */
const KEEP_MS = 8000;
const SEA = 1.5; // as SEA in the shaders: ground up to here (+ the what-if rise) is sea
/** Morph to the parent's shape between these fractions of the parent's range. */
const MORPH0 = 0.7, MORPH1 = 0.95;

// A tile whose children are partly in draws only the quadrants they don't cover.
const MASK = /* glsl */ `
bool masked(vec2 uv) {
  int q = (uv.x >= 0.5 ? 1 : 0) + (uv.y >= 0.5 ? 2 : 0);
  return ((uMask >> q) & 1) == 0;
}`;

const SAMPLE = /* glsl */ `${BED_GLSL}
const float SEA = ${SEA.toFixed(1)};
uniform float uLevel;
uniform float uDatum;  // added to every height: NAVD88 -> the scene's tide datum
uniform sampler2D uElevT;
uniform vec3 uElevR;   // this tile's uv -> its height texture's uv: offset.xy, scale
// Bilinear between texel centres (as texture() would), from a 256² float texture.
float texE(sampler2D t, vec2 uv) {
  #ifdef LINEAR_HEIGHT
  return texture(t, uv).r + uDatum;
  #else
  vec2 f = clamp(uv * ${TILE_PX.toFixed(1)} - 0.5, vec2(0.0), vec2(${(TILE_PX - 1).toFixed(1)}));
  ivec2 i = ivec2(floor(f));
  vec2 k = fract(f);
  ivec2 m = ivec2(${TILE_PX - 1});
  float a = texelFetch(t, i, 0).r, b = texelFetch(t, min(i + ivec2(1, 0), m), 0).r;
  float c = texelFetch(t, min(i + ivec2(0, 1), m), 0).r, d = texelFetch(t, min(i + ivec2(1, 1), m), 0).r;
  return mix(mix(a, b, k.x), mix(c, d, k.x), k.y) + uDatum;
  #endif
}
float ownE(vec2 uv) { return texE(uElevT, uElevR.xy + uv * uElevR.z); }
// Land / water (waterMask.ts): r ocean, g lake; -1 where no mask is in.
uniform sampler2D uWaterT;
uniform vec3 uWaterR;
uniform float uHasWater;
vec2 waterAt(vec2 uv) { return uHasWater > 0.5 ? texture(uWaterT, uWaterR.xy + uv * uWaterR.z).rg : vec2(-1.0); }
// As isSea in waterMask.ts. w: ocean, lake.
bool isSea(float e, vec2 w) {
  if (uRise < 0.0) return (w.r < 0.0 || w.r > 0.5) && e < uLevel;
  if (w.r < 0.0) return e <= SEA + uRise;
  if (w.r > 0.5) return e <= ${OCEAN_SHORE_M.toFixed(1)} + uRise;
  if (w.g > 0.5) return e <= SEA + uRise;
  return e <= SEA + uRise && e > (uRise > ${LEVEE_HOLD_M.toFixed(1)} ? ${LAND_FLOOR_M.toFixed(1)} : SEA);
}
float seaClamp(float e, vec2 w) { return isSea(e, w) ? uLevel : e; }
`;

// How far the tiles' flat sea stays below the sea level (m, before
// exaggeration): under the deepest trough the wave mesh (WATER_VS) can draw,
// or the tiles cover its troughs with dark patches. Bounds addSwell() in
// shaders.ts: a trough is at most 0.5 * hb (hb <= 0.85 depth with an offshore
// wind) and 0.69 * the shoaled height, with half again to spare for corners
// too far apart to follow the bed in the surf zone. 0 where the waves end: at
// the shoreline, the window's edge, and high up (uSwell fades out).
// Returns the drop, and how surely the simulation has open water here: there,
// heights above the sea in a tile's ocean are bad readings, and sink too.
const SEA_SINK = /* glsl */ `
uniform vec4 uSwell[3];
uniform float uWaveExag;
uniform float uWaterEdge;
vec2 seaSink(vec2 xz) {
  vec2 edge = min(xz, uExtent - xz);
  float inside = min(edge.x, edge.y);
  if (inside <= 0.0) return vec2(0.0);
  float depth = uLevel - softElev(xz / uExtent);
  if (depth <= 0.0) return vec2(0.0);
  float a = 0.0;
  for (int i = 0; i < 3; i++) a += min(0.45 * depth, 1.2 * uSwell[i].x) * uSwell[i].w;
  // (No waves, calm or high up: still under the flat water, and stray ground
  // still pushed down, or it shows through as shards.)
  float edgeK = uWaterEdge > 0.0 ? smoothstep(0.0, uWaterEdge, inside) : 1.0;
  return vec2((1.5 * a * uWaveExag + min(depth, 0.5)) * edgeK, smoothstep(0.5, 2.0, depth) * edgeK);
}
`;

const tileVS = (height: boolean) => /* glsl */ `${COMMON}${GDRAW_GLSL}
in vec2 aPos;   // local x, z from the tile's centre (m)
in vec2 aPar;   // where it sits in the parent's mesh
in vec2 aUV;
in vec4 aEnds;  // uv of the two parent vertices it morphs between
in float aSkirt;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform vec3 uCentre;
uniform float uZ;
uniform float uLodK;
uniform float uTexel0; // width of a z0 texel in the local frame (tiles.ts rangeOf)
uniform float uSkirt;
uniform sampler2D uParT;
uniform vec3 uParR;
uniform float uHasPar;
uniform float uAppear;
// Arriving in place of an ancestor coarser than the parent (several levels
// came in at once): start in the shape that was drawn, the ancestor's mesh.
uniform float uFrom;
uniform sampler2D uFromT;
uniform vec3 uFromR;   // the ancestor's uv -> its height texture's uv
uniform vec3 uFromA;   // this tile's uv -> the ancestor's uv
uniform sampler2D uFromWT;
uniform vec3 uFromWR;
uniform float uHasFromW;
uniform float uN;      // mesh cells per tile side
uniform sampler2D uPWaterT;
uniform vec3 uPWaterR;
uniform float uHasPWater;
out vec2 vUV;
out vec3 vPos;
out float vH;
${SAMPLE}
${height ? '' : SEA_SINK}
float parE(vec2 uv) { return texE(uParT, uParR.xy + uv * uParR.z); }
float fromV(vec2 a) {
  vec2 o = uHasFromW > 0.5 ? texture(uFromWT, uFromWR.xy + a * uFromWR.z).rg : vec2(-1.0);
  return seaClamp(texE(uFromT, uFromR.xy + a * uFromR.z), o);
}
// The ancestor's mesh at a point (cells split along b–c, as gridMeshHeight).
float fromMesh(vec2 uv) {
  vec2 g = clamp(uFromA.xy + uv * uFromA.z, 0.0, 1.0) * uN;
  vec2 c = min(floor(g), vec2(uN - 1.0)), f = g - c;
  float hb = fromV((c + vec2(1.0, 0.0)) / uN), hc = fromV((c + vec2(0.0, 1.0)) / uN);
  if (f.x + f.y <= 1.0) { float ha = fromV(c / uN); return ha + f.x * (hb - ha) + f.y * (hc - ha); }
  float hd = fromV((c + 1.0) / uN);
  return hd + (1.0 - f.x) * (hc - hd) + (1.0 - f.y) * (hb - hd);
}
vec2 pOcean(vec2 uv) { return uHasPWater > 0.5 ? texture(uPWaterT, uPWaterR.xy + uv * uPWaterR.z).rg : vec2(-1.0); }
void main() {
  float own = seaClamp(ownE(aUV), waterAt(aUV));
  float y = own;
  vec2 xz = aPos;
  if (uHasPar > 0.5) {
    float d = distance(uCentre + vec3(aPos.x, own * uExag, aPos.y), uEye);
    float R = 2.0 * uTexel0 / exp2(uZ) * uLodK; // the parent's range
    float m = max(clamp((d - ${MORPH0} * R) / (${(MORPH1 - MORPH0).toFixed(2)} * R), 0.0, 1.0), uFrom > 0.5 ? 0.0 : uAppear);
    float tgt = 0.5 * (seaClamp(parE(aEnds.xy), pOcean(aEnds.xy)) + seaClamp(parE(aEnds.zw), pOcean(aEnds.zw)));
    y = mix(own, tgt, m);
    xz = mix(aPos, aPar, m);
  }
  if (uFrom > 0.5) { y = mix(y, fromMesh(aUV), uAppear); xz = mix(xz, aPos, uAppear); }
  vH = y;
  vUV = aUV;
  ${height ? '' : `if (y > uLevel - 0.01) {
    vec2 sink = seaSink(uCentre.xz + xz);
    float k = 1.0 - smoothstep(0.0, 0.5, y - uLevel);
    if (k < 1.0 && sink.y > 0.0) k = max(k, waterAt(aUV).r > 0.5 ? sink.y : 0.0);
    y = mix(y, uLevel - sink.x, sink.x > 0.0 ? k : 0.0);
  }`}
  vec3 p = uCentre + vec3(xz.x, y * uExag - aSkirt * uSkirt, xz.y);
  vec2 dd = p.xz - uEye.xz;
  float drop = dot(dd, dd) / (2.0 * 6371000.0); // the Earth's curvature
  vPos = p - vec3(0.0, drop, 0.0);
  ${height ? 'gl_Position = mapClip(p.xz);' : 'gl_Position = projectionMatrix * modelViewMatrix * vec4(xz.x, y * uExag - aSkirt * uSkirt - drop, xz.y, 1.0);'}
}`;

const FS = /* glsl */ `#define NOISE_TEX
${COMMON}
in vec2 vUV;
in vec3 vPos;
in float vH;
uniform vec2 uCell;      // local metres per height texel, east and south
uniform float uAppear;
uniform sampler2D uParT;
uniform vec3 uParR;
uniform float uFrom;
uniform sampler2D uFromT;
uniform vec3 uFromR;
uniform vec3 uFromA;
uniform sampler2D uImgT;
uniform vec3 uImgR;
uniform float uHasImg;
uniform sampler2D uPImgT;
uniform vec3 uPImgR;
uniform float uHasPImg;
uniform float uImgFade; // the coarser imagery's share: arrival, or its own imagery just landed
uniform int uMask;
uniform float uSeaHide;   // as in TERRAIN_FS
uniform float uWaterEdge;
out highp vec4 fragColor;
const bool WATER = true;  // (DRY_FS leaves it out)
${SAMPLE}
${MASK}
// Sea that the simulation's opaque water covers: never seen, so not shaded.
bool underWaves(vec3 pos) {
  if (uSeaHide <= 0.0 || uEye.y <= uLevel * uExag) return false;
  vec2 uv = seaUV(pos, uLevel), edge = min(uv, 1.0 - uv) * uExtent;
  if (min(edge.x, edge.y) <= 0.4 * uWaterEdge) return false;
  return waterCovered(uv) && softElev(uv) < uLevel - uSeaHide;
}
vec3 ramp(float e) {
  if (e < 3.0) return vec3(0.74, 0.69, 0.56);
  return mix(vec3(0.40, 0.46, 0.32), vec3(0.52, 0.48, 0.40), clamp((e - 50.0) / 900.0, 0.0, 1.0));
}
float lum(vec3 c) { return max(c.r, max(c.g, c.b)); }
vec3 landNormal(sampler2D heights, vec2 uv, vec2 cell) {
  float s = 1.0 / ${TILE_PX.toFixed(1)};
  float dx = (texE(heights, uv + vec2(s, 0.0)) - texE(heights, uv - vec2(s, 0.0))) * uExag / (2.0 * cell.x);
  float dz = (texE(heights, uv + vec2(0.0, s)) - texE(heights, uv - vec2(0.0, s))) * uExag / (2.0 * cell.y);
  return normalize(vec3(-dx, 1.0, -dz));
}
vec3 arrivingNormal(vec2 uv) {
  vec3 n = landNormal(uElevT, uv, uCell);
  // Match the previous tile's lighting and rock coverage while the mesh
  // grows in. No extra height reads on settled or shared-height tiles.
  if (uAppear <= 0.0) return n;
  vec3 rect = uFrom > 0.5 ? vec3(uFromR.xy + uFromA.xy * uFromR.z, uFromA.z * uFromR.z) : uParR;
  if (rect.z == uElevR.z) return n;
  vec2 oldUV = rect.xy + vUV * rect.z;
  vec2 cell = uCell * (uElevR.z / rect.z);
  vec3 old = uFrom > 0.5 ? landNormal(uFromT, oldUV, cell) : landNormal(uParT, oldUV, cell);
  return normalize(mix(n, old, uAppear));
}
void main() {
  if (masked(vUV)) discard;
  vec3 view = uEye - vPos;
  float dist = length(view);
  vec3 V = view / dist;
  vec2 euv = uElevR.xy + vUV * uElevR.z;
  float e = texE(uElevT, euv);
  vec2 w = waterAt(vUV);
  vec3 col;
  if (WATER && isSea(e, w)) {
    if (underWaves(vPos)) { fragColor = vec4(0.01, 0.06, 0.1, 1.0); return; }
    col = aerialOcean(vPos, V, uLevel, 0.0);
  } else if (WATER && w.g > 0.5) {
    col = inlandWater(vPos, V, e);
  } else {
    vec3 n = arrivingNormal(euv);
    vec3 albedo = ramp(e);
    vec3 img = vec3(0.0);
    float has = 0.0;
    if (uHasImg > 0.5) { img = liftShadows(texture(uImgT, uImgR.xy + vUV * uImgR.z).rgb); has = 1.0; }
    if (uHasPImg > 0.5 && uImgFade > 0.0) {
      vec3 p = liftShadows(texture(uPImgT, uPImgR.xy + vUV * uPImgR.z).rgb);
      img = has > 0.5 ? mix(img, p, uImgFade) : p;
      has = 1.0;
    }
    // (black imagery: outside the basemap's coverage)
    if (has > 0.5) albedo = mix(albedo, img, smoothstep(0.015, 0.05, lum(img)));
    if (uRise < 0.0 && e < uDatum + 1.5 && (w.r > 0.5 || (w.r < 0.0 && e < uDatum)))
      albedo = seaBed(uDatum - e, n, e - uLevel);
    else albedo = rockFace(vPos, n, albedo, dist);
    float lambert = max(dot(n, uSun), 0.0) * sunShadow(vPos, n);
    vec3 light = uAmbient * (0.65 + 0.45 * (0.5 + 0.5 * n.y)) * 0.8 + uSunColor * lambert * 0.95;
    col = albedo * light * 1.1 * rainDarkening(step(uLevel, e));
  }
  fragColor = vec4(aerialPerspective(col, vPos, 0.0), 1.0);
}`;
/** For tiles with no sea or lake: that code costs every pixel, used or not. */
const DRY_FS = FS.replace('const bool WATER = true;', 'const bool WATER = false;');
/** Where the geometry leaves out covered quadrants itself (no discard: early depth test). */
const open = (fs: string) => fs.replace('if (masked(vUV)) discard;', '');
const FS_OPEN = open(FS), DRY_FS_OPEN = open(DRY_FS);

// Height pass for the ground map (what buildings and trees stand on).
const HEIGHT_FS = /* glsl */ `
precision highp float;
precision highp int;
in float vH;
in vec2 vUV;
uniform int uMask;
out highp vec4 fragColor;
${MASK}
void main() {
  if (masked(vUV)) discard;
  fragColor = vec4(vH, 0.0, 0.0, 1.0);
}`;

type Src = { tile: Tile; rect: THREE.Vector3 };

type Tile = {
  z: number; x: number; y: number; key: string;
  refining?: boolean;
  state: 'new' | 'loading' | 'ready';
  elev: Float32Array | null;
  elevTex: THREE.DataTexture | null;
  img: THREE.Texture | null;
  water: WaterMask | null;
  waterTex: THREE.Texture | null;
  waterSrc: Tile | null;
  /** the mask tile its dryness was read from, and the verdict (see DRY_FS) */
  drySrc: Tile | null;
  dry: boolean;
  minE: number; maxE: number;
  elevSrc: Tile | null;
  imgSrc: Tile | null;
  mesh: THREE.Mesh | null;
  hMesh: THREE.Mesh | null;
  mat: THREE.RawShaderMaterial | null;
  hMat: THREE.RawShaderMaterial | null;
  /** the local frame's scale its geometry was built for */
  built: string;
  prio: number;
  wantedAt: number;
  drawnFrame: number;
  appearAt: number;
  appear: number;
  /** the ancestor (not the parent) it replaced on arrival, while it appears */
  from: Tile | null;
  imgState: 'none' | 'loading' | 'done';
  /** when its own imagery landed (it fades in from the coarser one) */
  imgAt: number;
  retryAt?: number;
  retries?: number;
  /** the data-source lookups below were made at this epoch */
  srcEpoch: number;
  /** quadrants drawn this frame (see Selection.draw) */
  mask: number;
};

/** Where a tile's uv lands in an ancestor's (or its own) texture: offset x, y and scale. */
function rectIn(t: { z: number; x: number; y: number }, a: { z: number; x: number; y: number }, out = new THREE.Vector3()) {
  const k = 2 ** (t.z - a.z), s = 1 / k;
  return out.set((t.x - a.x * k) * s, (t.y - a.y * k) * s, s);
}

function surveyArea(t: Tile, heights?: Float32Array) {
  return coastalCandidate([lonOfX(t.x, t.z), latOfY(t.y + 1, t.z),
    lonOfX(t.x + 1, t.z), latOfY(t.y, t.z)], heights);
}

async function dem(w: Workers, t: Tile) {
  const start = performance.now();
  const r = await w.run({ kind: 'dem', z: t.z, x: t.x, y: t.y });
  stats.note(r.elev ? 'noaa-tile' : r.failed ? 'noaa-error' : 'noaa-empty', performance.now() - start);
  if (!r.elev) diag.survey(r.failed ? 'failed' : 'empty');
  return r.elev ? { grid: r.elev, edge: r.edge } : null;
}

function bilinear(e: Float32Array, u: number, v: number) {
  const n = TILE_PX;
  const fx = Math.min(n - 1, Math.max(0, u * n - 0.5)), fy = Math.min(n - 1, Math.max(0, v * n - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(n - 1, x0 + 1), y1 = Math.min(n - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  return (e[y0 * n + x0] * (1 - tx) + e[y0 * n + x1] * tx) * (1 - ty) + (e[y1 * n + x0] * (1 - tx) + e[y1 * n + x1] * tx) * ty;
}

export type QuadOpts = {
  stream?: { renderer: THREE.WebGLRenderer; target: () => readonly number[] };
  small: boolean;
  /** Download priority boost for a local box (Scene.viewPriority). */
  priority?: (x0: number, z0: number, x1: number, z1: number) => number;
};

export class QuadTerrain {
  readonly group = new THREE.Group();
  /** The drawn tiles with the height-pass material (see groundMap.ts). */
  readonly heightGroup = new THREE.Group();
  /** Target size of an imagery texel on screen (px): the one LOD knob. */
  px = 1.3;
  /** vertical exaggeration, set by the scene */
  exag = 2;
  /** sea level what-if (m), set by the scene */
  rise = 0;
  /** metres added to every height (NAVD88 -> the scene's tide datum), set by the scene */
  get datum() { return this.datumU.value; }
  set datum(v: number) { this.datumU.value = v; }
  private datumU = { value: 0 };
  level = 0;
  private tiles = new Map<string, Tile>();
  private drawn: Tile[] = [];
  private frame = 0;
  private k = 1;
  private eye: [number, number, number] = [0, 0, 0];
  private readonly n: number;
  private readonly cap: number;
  private splits = new Set<string>();
  private masks?: ReturnType<typeof quadrantRanges>;
  private grid: ReturnType<typeof tileGrid>;
  private attrs: { uv: THREE.BufferAttribute; ends: THREE.BufferAttribute; skirt: THREE.BufferAttribute; index: THREE.BufferAttribute };
  private lodK = { value: 1 };
  private texel0 = { value: 1 };
  private readonly linear: boolean;
  private blankTex: THREE.DataTexture;
  private workers = new Workers();
  private storeTiles = false;
  private disposed = false;
  /** OpenFreeMap's vector tile URL template (for the water masks) */
  private vectorTiles = tilesUrl();
  private roads = roadsWanted();
  private sig = '';

  constructor(private shared: Record<string, THREE.IUniform>, private far: FarField, private opts: QuadOpts) {
    this.storeTiles = !!opts.stream;
    this.linear = !!opts.stream?.renderer.extensions.has('OES_texture_float_linear');
    this.n = opts.small ? 32 : 64;
    // ~0.7 MB a tile on the GPU (heights, imagery + mips, mask, mesh). A view
    // uses ~150-200; the cap is a soft limit above that (see evict).
    this.cap = lowMemory ? 220 : 450;
    this.grid = tileGrid(this.n);
    if (opts.stream) this.masks = quadrantRanges(this.grid);
    this.attrs = {
      uv: new THREE.BufferAttribute(this.grid.uv, 2),
      ends: new THREE.BufferAttribute(this.grid.ends, 4),
      skirt: new THREE.BufferAttribute(this.grid.skirt, 1),
      index: new THREE.BufferAttribute(this.masks?.packed ?? this.grid.index, 1),
    };
    this.blankTex = new THREE.DataTexture(new Float32Array(4), 2, 2, THREE.RedFormat, THREE.FloatType);
    this.blankTex.needsUpdate = true;
  }

  get tileCount() { return this.tiles.size; }
  get drawnCount() { return this.drawn.length; }
  /** Drawn tiles by zoom (for the bench / debugging). */
  /** Wanted tiles not in yet, by zoom (for the bench). */
  pendingLevels() { return { ...this.pendingZ }; }
  private destination?: {lon:number; lat:number; until:number};
  anticipate(lon:number,lat:number) {
    if(this.opts.stream) this.destination={lon,lat,until:performance.now()+6000};
  }
  private pendingZ: Record<number, number> = {};
  drawnLevels() { const m: Record<number, number> = {}; for (const t of this.drawn) m[t.z] = (m[t.z] ?? 0) + 1; return m; }
  /** Wanted tiles not in yet. */
  pending = 0;
  /** Coarse levels are in: worth showing (the loading screen waits for it). */
  firstViewReady = false;
  private born = performance.now();
  private simArea: Array<[number, number, number, number]> = [];

  private get(z: number, x: number, y: number, make = false): Tile | undefined {
    const n = 2 ** z;
    const xx = ((x % n) + n) % n;
    const key = keyOf(z, xx, y);
    let t = this.tiles.get(key);
    if (!t && make) {
      t = { z, x: xx, y, key, state: 'new', elev: null, elevTex: null, img: null, water: null, waterTex: null, waterSrc: null, drySrc: null, dry: false, minE: 0, maxE: 0, elevSrc: null, imgSrc: null, mesh: null, hMesh: null, mat: null, hMat: null, built: '', prio: 0, wantedAt: 0, drawnFrame: -10, appearAt: 0, appear: 0, from: null, imgState: 'none', imgAt: -1e9, srcEpoch: -1, mask: 15 };
      this.tiles.set(key, t);
    }
    return t;
  }
  private parentOf(t: Tile) { return t.z > 0 ? this.get(t.z - 1, t.x >> 1, t.y >> 1) : undefined; }

  /** The tile (itself or the nearest ancestor) whose heights it draws. */
  /** Bumped on every arrival: cached data sources (elevOf, imgOf, waterOf) are looked up again. */
  private epoch = 0;
  private fresh(t: Tile) {
    if (t.srcEpoch !== this.epoch) { t.srcEpoch = this.epoch; t.elevSrc = t.imgSrc = t.waterSrc = null; }
  }
  private elevOf(t: Tile): Tile | null {
    this.fresh(t);
    if (t.elevSrc?.elev) return t.elevSrc;
    for (let a: Tile | undefined = t; a; a = this.parentOf(a)) if (a.state === 'ready' && a.elev) return (t.elevSrc = a);
    return null;
  }
  private waterOf(t: Tile): Tile | null {
    this.fresh(t);
    if (t.waterSrc?.water) return t.waterSrc;
    for (let a: Tile | undefined = t; a; a = this.parentOf(a)) if (a.state === 'ready' && a.water) return (t.waterSrc = a);
    return null;
  }
  private imgOf(t: Tile): Tile | null {
    this.fresh(t);
    if (t.imgSrc?.img) return t.imgSrc;
    for (let a: Tile | undefined = t; a; a = this.parentOf(a)) if (a.img) return (t.imgSrc = a);
    return null;
  }

  // ---- TileSource (tiles.ts)
  box(z: number, x: number, y: number): Box {
    const [x0, z0] = this.far.toLocal(lonOfX(x, z), latOfY(y, z));
    const [x1, z1] = this.far.toLocal(lonOfX(x + 1, z), latOfY(y + 1, z));
    let lo = -100, hi = 4500;
    for (let a = this.get(z, x, y); a; a = this.parentOf(a)) {
      if (a.state === 'ready' && a.elev) { lo = a.minE + this.datum; hi = a.maxE + this.datum; break; }
    }
    return { x0, z0, x1, z1, y0: (Math.min(lo, this.level) - 20) * this.exag, y1: (Math.max(hi, this.level) + 20) * this.exag };
  }
  visible: (b: Box) => boolean = () => true;
  ready(z: number, x: number, y: number) {
    const t = this.get(z, x, y);
    if (!t || t.state !== 'ready' || !this.elevOf(t)) return false;
    t.wantedAt = this.now; // in use: the walk looked at it (keeps it from eviction)
    return true;
  }
  private now = 0;

  /** Per frame: choose tiles, queue what's missing, place and show what's drawn.
   *  velocity (m/s, local x, z): moving fast, also queue what the view will
   *  want a few seconds ahead. */
  update(eye: [number, number, number], screenH: number, fovDeg: number, inView: (b: Box) => boolean, velocity: readonly [number, number] = [0, 0]) {
    this.frame++;
    this.uploads.flush();
    this.timings.uploadMs=this.uploads.ms;
    this.timings.uploadBytes=this.uploads.uploaded;
    this.eye = eye;
    this.visible = inView;
    this.k = lodK(screenH, fovDeg, this.px);
    this.lodK.value = this.k;
    this.texel0.value = (this.far.scale.x * 360) / TILE_PX;
    const now = (this.now = performance.now());
    const sel = selectTiles(this, {
      eye, k: this.k, texel0: this.texel0.value, rootZ: ROOT_Z, maxZ: IMG_MAX_Z,
      horizon: horizonM(Math.max(eye[1], 1)) + horizonM(4500 * this.exag),
      fillMissingRoots: !!this.opts.stream,
      splits: this.opts.stream ? this.splits : undefined,
      ahead: 16, // the whole chain down to what the view wants, coarse first
    });
    const ahead = LEAD_S * Math.hypot(velocity[0], velocity[1]);
    if (ahead > 300) {
      // Where the eye will be: wanted after what's needed now. (Not culled
      // to the current view: you may be turning towards it.)
      const lead: [number, number, number] = [eye[0] + velocity[0] * LEAD_S, eye[1], eye[2] + velocity[1] * LEAD_S];
      const later = selectTiles({ box: (z, x, y) => this.box(z, x, y), visible: () => true, ready: (z, x, y) => this.ready(z, x, y) }, {
        eye: lead, k: this.k, texel0: this.texel0.value, rootZ: ROOT_Z, maxZ: IMG_MAX_Z,
        horizon: Math.min(horizonM(Math.max(eye[1], 1)), 20_000), ahead: 16,
      });
      const have = new Set(sel.want.map((w) => keyOf(w.z, w.x, w.y)));
      for (const w of later.want) if (!have.has(keyOf(w.z, w.x, w.y))) sel.want.push({ ...w, prio: w.prio - 150 });
    }
    this.pending = 0;
    this.pendingZ = {};
    const target = this.opts.stream?.target();
    const focus = target && this.far.lonLat(target[0],target[2]);
    for (const w of sel.want) {
      const t = this.get(w.z, w.x, w.y, true)!;
      t.wantedAt = now;
      t.prio = w.prio - (w.z > 16 ? 300 : 0); // NAIP last (see IMAGERY)
      if (focus) {
        const d = Math.max(Math.abs(xOfLon(focus[0],w.z)-w.x-.5),Math.abs(yOfLat(focus[1],w.z)-w.y-.5));
        if (d <= .5) t.prio = 1500 - 12*w.z;
        else if (d < 1.6 && w.z <= 16) t.prio = 1100 - 10*w.z - d;
      }
      if (t.state === 'new') this.load(t);
      if (t.state !== 'ready' || t.imgState === 'loading') { this.pending++; this.pendingZ[t.z] = (this.pendingZ[t.z] ?? 0) + 1; }
    }
    // Only speculate with free network slots, at lower priority than any visible work.
    if (this.destination && this.destination.until>now && loads.inFlight<12 && loads.queued<4) {
      const {lon,lat}=this.destination;
      for(const z of [11,13,15]) {
        const t=this.get(z,Math.floor(xOfLon(lon,z)),Math.floor(yOfLat(lat,z)),true)!;
        if (t.wantedAt===now) continue;
        t.wantedAt=now;
        t.prio=-100-z;
        if(t.state==='new') this.load(t);
      }
    }
    if (!focus && !this.firstViewReady && (now - this.born > FIRST_MAX_MS || !sel.want.some((w) => {
      const t = this.get(w.z, w.x, w.y);
      return (w.z <= FIRST_Z && t?.state !== 'ready') || (w.z <= FIRST_IMG_Z && t?.imgState !== 'done');
    }))) this.firstViewReady = true;
    const scaleKey = `${this.far.scale.x.toFixed(6)},${this.far.scale.y.toFixed(6)}`;
    const next: Tile[] = [];
    for (const [z, x, y, mask] of sel.draw) {
      const t = this.get(z, x, y)!;
      t.mask = mask;
      // Replacing an ancestor drawn last frame: start in the parent's shape.
      if (t.drawnFrame !== this.frame - 1) {
        let replaced: Tile | null = null;
        for (let a = this.parentOf(t); a; a = this.parentOf(a)) if (a.drawnFrame === this.frame - 1) { replaced = a; break; }
        t.appearAt = replaced ? now : -1e9;
        t.from = replaced && replaced !== this.parentOf(t) ? replaced : null;
        if (replaced) stats.note('qt-split');
      }
      t.drawnFrame = this.frame;
      t.wantedAt = now;
      t.appear = 1 - Math.min(1, (now - t.appearAt) / (APPEAR_S * 1000));
      t.appear = t.appear * t.appear * (3 - 2 * t.appear);
      if (t.appear <= 0) t.from = null;
      this.place(t, scaleKey);
      next.push(t);
    }
    // The coast simulation's area: its SIM_Z tiles, after what the view needs, and kept.
    for (const [w, s, e, n] of this.simArea) {
      const x0 = Math.floor(xOfLon(w, SIM_Z)), x1 = Math.floor(xOfLon(e, SIM_Z) - 1e-9);
      const y0 = Math.floor(yOfLat(n, SIM_Z)), y1 = Math.floor(yOfLat(s, SIM_Z) - 1e-9);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const t = this.get(SIM_Z, x, y, true)!;
        if (t.wantedAt !== now) t.prio = SIM_PRIO - 10 * Math.log2(1 + boxDistance(eye, this.box(SIM_Z, x, y)) / 100);
        t.wantedAt = now;
        if (t.state === 'new') this.load(t);
      }
    }
    for (const t of this.drawn) if (t.drawnFrame !== this.frame && t.mesh) { t.mesh.visible = false; t.hMesh!.visible = false; }
    this.drawn = next;
    if (focus) {
      for (const t of this.tiles.values()) {
        if (t.wantedAt !== now || t.state !== 'ready') continue;
        if (t.retryAt && now >= t.retryAt && navigator.onLine) {
          t.retryAt = undefined;
          t.imgState = 'none';
        }
        if (t.imgState === 'none') this.loadImage(t);
        if (t.imgState === 'loading') this.pending++;
      }
    }
    if (focus && !this.revealed) {
      // The displayed first pass already has a local photo. Wait until the
      // replacement's target has finished blending out its coarse parent.
      const sample = this.photoAt(...focus,true);
      this.firstViewReady = this.revealed = sample >= 15 || (sample >= 12 && now-this.born>4000) || now-this.born>7000;
    }
    this.evict();
    // The ground map redraws when the drawn set, a blend or the eye (morphs) moves.
    const q = Math.max(4, eye[1] * 0.02);
    this.sig = next.map((t) => t.key + (t.mask !== 15 ? '/' + t.mask : '') + (t.appear > 0 ? ':' + Math.round(t.appear * 10) : '')).join(',') + `|${Math.round(eye[0] / q)},${Math.round(eye[1] / q)},${Math.round(eye[2] / q)}|${this.level.toFixed(2)}|${this.rise}`;
  }

  /** Where the coast simulation runs (lon/lat boxes, w s e n): its tiles at
   *  the simulation's level are fetched and kept while it's set. */
  setSimArea(boxes: Array<[number, number, number, number]>) { this.simArea = boxes; }

  /** Whether every simulation-level tile over a lon/lat box has its heights in. */
  simReady([w, s, e, n]: [number, number, number, number]) {
    const x0 = Math.floor(xOfLon(w, SIM_Z)), x1 = Math.floor(xOfLon(e, SIM_Z) - 1e-9);
    const y0 = Math.floor(yOfLat(n, SIM_Z)), y1 = Math.floor(yOfLat(s, SIM_Z) - 1e-9);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const t = this.get(SIM_Z, x, y);
      if (!t || t.state !== 'ready' || !t.elev || t.refining) return false;
    }
    return true;
  }

  /**
   * Heights (m, NAVD88) at the centres of a cols × rows grid over a lon/lat
   * box, row 0 north, from the simulation's level, or the nearest coarser
   * tile that's in. NaN where nothing is; `complete` once every cell came
   * from the simulation's level.
   */
  sampleHeights([w, s, e, n]: [number, number, number, number], cols: number, rows: number) {
    const out = new Float32Array(cols * rows);
    // The water map's verdict per cell (MAP_* in flood.ts; 0: no map).
    const land = new Uint8Array(cols * rows);
    const fx = new Float64Array(cols);
    for (let c = 0; c < cols; c++) fx[c] = xOfLon(w + ((c + 0.5) / cols) * (e - w), SIM_Z);
    let complete = true;
    let ck = '', src: Tile | null = null, wsrc: Tile | null = null;
    for (let r = 0; r < rows; r++) {
      const fy = yOfLat(n - ((r + 0.5) / rows) * (n - s), SIM_Z);
      const ty = Math.floor(fy);
      for (let c = 0; c < cols; c++) {
        const tx = Math.floor(fx[c]);
        const k = tx + ',' + ty;
        if (k !== ck) {
          ck = k;
          src = null;
          for (let d = 0; d <= SIM_Z - ROOT_Z && !src; d++) {
            const a = this.get(SIM_Z - d, tx >> d, ty >> d);
            if (a?.state === 'ready' && a.elev) src = a;
          }
          if (!src || src.z < SIM_Z || src.refining) complete = false;
          wsrc = src && this.waterOf(src);
        }
        if (!src) { out[r * cols + c] = NaN; continue; }
        const m = 2 ** (SIM_Z - src.z);
        out[r * cols + c] = bilinear(src.elev!, fx[c] / m - src.x, fy / m - src.y);
        if (wsrc?.water) {
          const mw = 2 ** (SIM_Z - wsrc.z), u = fx[c] / mw - wsrc.x, v = fy / mw - wsrc.y;
          land[r * cols + c] = mapCode(maskAt(wsrc.water.ocean, u, v), maskAt(wsrc.water.lake, u, v));
        }
      }
    }
    return { e: out, land, complete };
  }

  cullHeightPass(bounds: readonly [number,number,number] | null) {
    if (!bounds) return;
    const [x,z,span] = bounds;
    for (const tile of this.drawn) {
      const b = this.box(tile.z,tile.x,tile.y);
      tile.hMesh!.visible = b.x1>=x && b.x0<=x+span && b.z1>=z && b.z0<=z+span;
    }
  }

  /** Changes whenever what's drawn changes (for the ground map). */
  signature() { return this.sig; }

  private revealed = false;
  photoAt(lon: number, lat: number, settled = false) {
    for (let z=IMG_MAX_Z; z>=ROOT_Z; z--) {
      const x=xOfLon(lon,z), y=yOfLat(lat,z);
      const t=this.get(z,Math.floor(x),Math.floor(y));
      if (t?.drawnFrame !== this.frame || !(t.mask & (1 << ((x%1>=.5?1:0)+(y%1>=.5?2:0))))) continue;
      if (settled && t.mat?.uniforms.uHasPImg.value && t.mat.uniforms.uImgFade.value > .01) return -1;
      return this.imgOf(t)?.z ?? -1;
    }
    return -1;
  }

  private uploads = new UploadQueue();
  private stage(tile:Tile, textures:THREE.Texture[], bytes:number, publish:()=>void) {
    const stream=this.opts.stream;
    if (!stream) return publish();
    this.uploads.add({
      bytes,
      priority:()=>this.tiles.get(tile.key)===tile ? tile.prio : null,
      submit:()=>{
        for(const texture of textures) stream.renderer.initTexture(texture);
        publish();
      },
      discard:()=>{
        for (const texture of textures) {
          (texture.image as ImageBitmap | undefined)?.close?.();
          texture.dispose();
        }
      },
    });
  }

  private place(t: Tile, scaleKey: string) {
    if (!t.mesh) this.makeMesh(t);
    if (t.built !== scaleKey) this.build(t, scaleKey);
    const lonC = lonOfX(t.x + 0.5, t.z), latC = latOfY(t.y + 0.5, t.z);
    const [cx, cz] = this.far.toLocal(lonC, latC);
    t.mesh!.position.set(cx, 0, cz);
    t.hMesh!.position.set(cx, 0, cz);
    const u = t.mat!.uniforms;
    (u.uCentre.value as THREE.Vector3).set(cx, 0, cz);
    const es = this.elevOf(t)!;
    u.uElevT.value = es.elevTex;
    rectIn(t, es, u.uElevR.value as THREE.Vector3);
    // east: the frame's linear degrees; south: Mercator rows shrink with cos(lat)
    (u.uCell.value as THREE.Vector2).set(this.texel0.value / 2 ** es.z, (360 / 2 ** es.z / TILE_PX) * Math.cos((latC * Math.PI) / 180) * this.far.scale.y);
    const p = this.parentOf(t);
    const pe = p && this.elevOf(p);
    u.uHasPar.value = pe ? 1 : 0;
    if (pe) { u.uParT.value = pe.elevTex; rectIn(t, pe, u.uParR.value as THREE.Vector3); }
    const is = this.imgOf(t);
    u.uHasImg.value = is ? 1 : 0;
    if (is) { u.uImgT.value = is.img; rectIn(t, is, u.uImgR.value as THREE.Vector3); }
    // Arriving in place of a coarser ancestor: its shape and imagery, fading out.
    const A = t.from, fe = A && this.elevOf(A);
    u.uFrom.value = fe ? 1 : 0;
    if (A && fe) {
      u.uFromT.value = fe.elevTex;
      rectIn(A, fe, u.uFromR.value as THREE.Vector3);
      rectIn(t, A, u.uFromA.value as THREE.Vector3);
      const fw = this.waterOf(A);
      u.uHasFromW.value = fw ? 1 : 0;
      if (fw) { u.uFromWT.value = fw.waterTex; rectIn(A, fw, u.uFromWR.value as THREE.Vector3); }
    }
    const pi = fe ? this.imgOf(A!) : p && this.imgOf(p);
    u.uHasPImg.value = pi && pi !== is ? 1 : 0;
    if (pi) { u.uPImgT.value = pi.img; rectIn(t, pi, u.uPImgR.value as THREE.Vector3); }
    const ws = this.waterOf(t);
    u.uHasWater.value = ws ? 1 : 0;
    if (ws) { u.uWaterT.value = ws.waterTex; rectIn(t, ws, u.uWaterR.value as THREE.Vector3); }
    if (ws && t.drySrc !== ws) {
      const r = u.uWaterR.value as THREE.Vector3;
      t.drySrc = ws;
      t.dry = dryMask(ws.water!, r.x, r.y, r.z);
    }
    // (A raised sea floods mapped land too.)
    const fs = this.tileFs(!!ws && t.dry && (this.shared.uRise.value as number) <= 0);
    if (t.mat!.fragmentShader !== fs) { t.mat!.fragmentShader = fs; t.mat!.needsUpdate = true; }
    const pw = p && this.waterOf(p);
    u.uHasPWater.value = pw ? 1 : 0;
    if (pw) { u.uPWaterT.value = pw.waterTex; rectIn(t, pw, u.uPWaterR.value as THREE.Vector3); }
    u.uAppear.value = pe || fe ? t.appear : 0;
    const f = 1 - Math.min(1, (this.now - t.imgAt) / (IMG_FADE_S * 1000));
    u.uImgFade.value = Math.max(u.uAppear.value as number, f * f * (3 - 2 * f));
    if (this.masks) {
      const {start,count} = this.masks.ranges[t.mask];
      t.mesh!.geometry.setDrawRange(start,count);
    }
    u.uMask.value = t.mask;
    u.uSkirt.value = Math.max(2, (this.texel0.value / 2 ** t.z * TILE_PX * 2) / this.n) * this.exag;
    t.mesh!.visible = true;
    t.hMesh!.visible = true;
  }

  /** The tiles' fragment shader, with or without water. */
  private tileFs(dry: boolean) {
    return this.masks ? (dry ? DRY_FS_OPEN : FS_OPEN) : dry ? DRY_FS : FS;
  }

  /** Both versions of the tile material, to link before they're needed. */
  warmMeshes() {
    const first = this.group.children[0] as THREE.Mesh | undefined;
    if (!first) return [];
    return [false, true].map((dry) => {
      const mat = (first.material as THREE.RawShaderMaterial).clone();
      mat.fragmentShader = this.tileFs(dry);
      return new THREE.Mesh(first.geometry, mat);
    });
  }

  private makeMesh(t: Tile) {
    const uniforms: Record<string, THREE.IUniform> = {
      ...this.shared,
      uLodK: this.lodK,
      uTexel0: this.texel0,
      uDatum: this.datumU,
      uCentre: { value: new THREE.Vector3() },
      uZ: { value: t.z },
      uSkirt: { value: 10 },
      uElevT: { value: this.blankTex }, uElevR: { value: new THREE.Vector3(0, 0, 1) },
      uParT: { value: this.blankTex }, uParR: { value: new THREE.Vector3(0, 0, 1) }, uHasPar: { value: 0 },
      uImgT: { value: null }, uImgR: { value: new THREE.Vector3(0, 0, 1) }, uHasImg: { value: 0 },
      uPImgT: { value: null }, uPImgR: { value: new THREE.Vector3(0, 0, 1) }, uHasPImg: { value: 0 },
      uAppear: { value: 0 }, uImgFade: { value: 0 },
      uFrom: { value: 0 }, uFromT: { value: this.blankTex }, uFromR: { value: new THREE.Vector3(0, 0, 1) },
      uFromA: { value: new THREE.Vector3(0, 0, 1) }, uFromWT: { value: this.blankTex },
      uFromWR: { value: new THREE.Vector3(0, 0, 1) }, uHasFromW: { value: 0 }, uN: { value: this.n },
      uMask: { value: 15 },
      uWaterT: { value: null }, uWaterR: { value: new THREE.Vector3(0, 0, 1) }, uHasWater: { value: 0 },
      uPWaterT: { value: null }, uPWaterR: { value: new THREE.Vector3(0, 0, 1) }, uHasPWater: { value: 0 },
      uCell: { value: new THREE.Vector2(10, 10) },
    };
    const mat = new THREE.RawShaderMaterial({ defines: this.linear ? {LINEAR_HEIGHT:1} : {}, glslVersion: THREE.GLSL3, vertexShader: tileVS(false), fragmentShader: this.tileFs(false), uniforms });
    // A hair behind the coast simulation's water where the two overlap.
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = 1;
    mat.polygonOffsetUnits = 4;
    const hMat = new THREE.RawShaderMaterial({ defines: this.linear ? {LINEAR_HEIGHT:1} : {}, glslVersion: THREE.GLSL3, vertexShader: tileVS(true), fragmentShader: this.masks ? HEIGHT_FS.replace('if (masked(vUV)) discard;', '') : HEIGHT_FS, uniforms, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    const g = new THREE.BufferGeometry();
    g.setAttribute('aUV', this.attrs.uv);
    g.setAttribute('aEnds', this.attrs.ends);
    g.setAttribute('aSkirt', this.attrs.skirt);
    g.setIndex(this.attrs.index);
    t.mesh = new THREE.Mesh(g, mat);
    t.hMesh = new THREE.Mesh(g, hMat);
    t.mesh.frustumCulled = t.hMesh.frustumCulled = false; // culled per tile in update()
    t.hMesh.renderOrder = t.z; // (tiles don't overlap; finer last anyway)
    t.mesh.renderOrder = 60; // after the sky (see FarField's rings: the offset can reach the far plane)
    t.mat = mat;
    t.hMat = hMat;
    this.group.add(t.mesh);
    this.heightGroup.add(t.hMesh);
  }

  /** Vertex positions in the local frame, relative to the tile centre, in double precision. */
  private build(t: Tile, scaleKey: string) {
    const g = t.mesh!.geometry, { uv, ends, count } = this.grid;
    const sx = this.far.scale.x, sy = this.far.scale.y;
    const lonC = lonOfX(t.x + 0.5, t.z), latC = latOfY(t.y + 0.5, t.z);
    const px = (u: number) => (lonOfX(t.x + u, t.z) - lonC) * sx;
    const pz = (v: number) => (latC - latOfY(t.y + v, t.z)) * sy;
    const reuse = (name: string, size: number) => {
      const a = g.getAttribute(name) as THREE.BufferAttribute | undefined;
      if (a) { a.needsUpdate = true; return a.array as Float32Array; }
      const arr = new Float32Array(count * size);
      g.setAttribute(name, new THREE.BufferAttribute(arr, size));
      return arr;
    };
    const pos = reuse('aPos', 2), par = reuse('aPar', 2);
    // Only n+1 distinct rows. Reuse the Mercator inverse across each row,
    // including skirts and the two endpoints of the parent morph.
    const rows = Float64Array.from({length:this.n+1}, (_,i)=>pz(i/this.n));
    for (let k = 0; k < count; k++) {
      const u = uv[k * 2], v = uv[k * 2 + 1];
      pos[k * 2] = px(u); pos[k * 2 + 1] = rows[v*this.n];
      par[k * 2] = (px(ends[k * 4]) + px(ends[k * 4 + 2])) / 2;
      par[k * 2 + 1] = (rows[ends[k * 4 + 1]*this.n] + rows[ends[k * 4 + 3]*this.n]) / 2;
    }
    t.built = scaleKey;
  }

  readonly timings = {photos:0,hits:0,bytes:0,fetchMs:0,decodeMs:0,uploadMs:0,uploadBytes:0,failed:0};
  private loadImage(t: Tile) {
    const prio = () => this.disposed || this.tiles.get(t.key)!==t || performance.now()-t.wantedAt>1500 ? null : t.prio;
    const q = (kind: string, url: string) => loads.add(`qt:${kind}:${t.key}`, hostOf(url), prio, async signal => {
      // Roads (roads.ts) are painted onto the imagery in the worker.
      const roads = this.roads && t.z >= ROAD_MIN_Z ? await this.vectorTiles : undefined;
      const result = await this.workers.run({ kind: 'image', cache:this.storeTiles, url, z: t.z, x: t.x, y: t.y, roads, minBytes: t.z > 16 ? NAIP_BLANK_BYTES : 0, fallback: fallbackTileUrl(url, t.z, t.x, t.y) }, signal);
      const timing=result.timing, totals=this.timings;
      if (timing) {
        totals.photos++;
        totals.hits+=Number(timing.hit);
        totals.bytes+=timing.bytes;
        totals.fetchMs+=timing.fetchMs;
        totals.decodeMs+=timing.decodeMs;
      } else if (!result.img) totals.failed++;
      return result.img ?? null;
    }, !!this.opts.stream);
    let ip: Promise<unknown> = Promise.resolve();
    const photo = t.imgState === 'none' && t.z <= IMG_MAX_Z ? IMAGERY(t.z, t.x, t.y) : null;
    if (t.imgState === 'none' && t.z <= IMG_MAX_Z && !photo) t.imgState = 'done'; // past EOX's detail: the parent shows
    if (photo) {
      t.imgState = 'loading';
      ip = q('i', photo).then((ib) => {
        if (this.disposed || this.tiles.get(t.key) !== t) { ib?.close(); return; }
        if (ib) {
          const tex = new THREE.Texture(ib);
          tex.colorSpace = THREE.NoColorSpace;
          tex.flipY = false; // row 0 is the north edge, as the height texture
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.anisotropy = 4;
          tex.needsUpdate = true;
          this.stage(t,[tex],Math.ceil(ib.width*ib.height*16/3),()=>{
            t.img = tex;
            t.imgAt = performance.now();
            t.imgState = 'done';
            this.epoch++;
          });
          return;
        }
        t.imgState = 'done';
        if (this.opts.stream && (t.retries ?? 0) < 2) {
          t.retries = (t.retries ?? 0)+1;
          t.retryAt = performance.now() + 2000*t.retries;
        }
      }, (err) => { t.imgState = err instanceof Cancelled ? 'none' : 'done'; });
    }
    return ip;
  }

  private load(t: Tile) {
    // Selection queues the whole chain in one frame. A pending parent
    // means we cannot yet rule out high ground or fill a survey's holes.
    // Leave this tile new so the next selection checks again.
    let survey = false;
    if (t.z === NOAA_Z && surveyArea(t)) {
      const parent = this.parentOf(t);
      const base = parent && this.elevOf(parent);
      if (parent?.state !== 'ready' || !base) {
        if (t.imgState === 'none') void this.loadImage(t);
        return;
      }
      survey = base.minE <= COAST_MAX_M;
      if (!survey) diag.survey('skipped');
    }
    t.state = 'loading';
    const prio = () => {
      if (this.disposed || performance.now() - t.wantedAt > 1500) return null;
      return t.prio;
    };
    const tp: Promise<Float32Array | null> = t.z <= ELEV_MAX_Z
      ? loads.add(`qt:t:${t.key}`, 's3.amazonaws.com', prio, signal => this.workers.run({ kind: 'terrarium', url: TERRAIN(t.z, t.x, t.y) }, signal).then((r) => r.elev ?? null), !!this.opts.stream)
      : Promise.resolve(null);
    // z16 morphs from the visible z15 parent when the survey arrives.
    const np = survey
      ? loads.add(`qt:n:${t.key}`, 'gis.ngdc.noaa.gov', prio, () => dem(this.workers, t))
      : Promise.resolve(null);
    // Imagery on its own track: the shape draws once the heights are in, and
    // the imagery fades in over the coarser one when it lands. (Its host is
    // the slowest; the shapes, the first view and splitting don't wait on it.)
    const ip = this.loadImage(t);
    const wp: Promise<WaterMask | null> = MASK_ZOOMS.includes(t.z)
      ? loads.add(`qt:w:${t.key}`, 'tiles.openfreemap.org', prio, async () => (await this.workers.run({ kind: 'water', url: await this.vectorTiles, z: t.z, x: t.x, y: t.y })).water ?? null)
      : Promise.resolve(null);
    void Promise.allSettled([tp, np, wp]).then(async ([a, c, w]) => {
      const mask = w.status === 'fulfilled' ? w.value : null;
      const eb = a.status === 'fulfilled' ? a.value : null;
      const noaa = c.status === 'fulfilled' ? c.value : null;
      const cancelled = [a, c, w].some((r) => r.status === 'rejected' && r.reason instanceof Cancelled);
      const gone = () => this.disposed || this.tiles.get(t.key) !== t;
      if (gone() || cancelled) {
        mask?.image.close();
        if (!gone()) t.state = 'new'; // wanted again later: fetch again (imagery that's in stays)
        return;
      }
      // A tile with no heights of its own only adds imagery: worth drawing once that's in.
      if (!eb && !noaa) {
        await ip;
        if (gone()) { mask?.image.close(); return; }
        if (t.imgState === 'none') { mask?.image.close(); t.state = 'new'; return; } // imagery cancelled: later
      }
      if (eb) this.setElev(t, eb);
      if (noaa) {
        const parent = this.sampleParent(t);
        if (parent) {
          this.setElev(t, blendCoast(parent, noaa.grid, TILE_PX, noaa.edge));
          diag.survey('applied');
        }
      }
      if (mask) {
        const tex = new THREE.Texture(mask.image);
        tex.colorSpace = THREE.NoColorSpace;
        tex.flipY = false;
        tex.generateMipmaps = false;
        tex.minFilter = tex.magFilter = THREE.LinearFilter;
        tex.needsUpdate = true;
        t.water = mask;
        t.waterTex = tex;
      }
      const textures:THREE.Texture[]=[];
      if(t.elevTex) textures.push(t.elevTex);
      if(t.waterTex) textures.push(t.waterTex);
      const publish=()=>{
        t.state='ready';
        this.epoch++;
        stats.note('qt-tile');
        // Publish global heights before requesting simulation detail. The
        // simulation takes its final sample once the survey settles.
        if (eb && t.z === SIM_Z && !this.opts.stream && surveyArea(t, eb)) {
          t.refining = true;
          void loads.add(`qt:n:${t.key}`, 'gis.ngdc.noaa.gov', prio, () => dem(this.workers, t))
            .then(detail => {
              if (detail && !gone()) {
                this.setElev(t, blendCoast(eb, detail.grid, TILE_PX, detail.edge));
                diag.survey('applied');
                this.epoch++;
              }
            }).catch(() => {}).finally(() => { t.refining = false; });
        }
      };
      if(textures.length) this.stage(t,textures,textures.length*TILE_PX*TILE_PX*4,publish);
      else publish();
    });
  }

  private setElev(t: Tile, e: Float32Array) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < e.length; i++) { const h = e[i]; if (h < lo) lo = h; if (h > hi) hi = h; }
    t.elevTex?.dispose();
    t.elev = e;
    t.minE = lo; t.maxE = hi;
    const tex = new THREE.DataTexture(e, TILE_PX, TILE_PX, THREE.RedFormat, THREE.FloatType);
    tex.minFilter = tex.magFilter = this.linear ? THREE.LinearFilter : THREE.NearestFilter;
    tex.needsUpdate = true;
    t.elevTex = tex;
  }

  private sampleParent(t: Tile) {
    let up: Tile | undefined;
    for (let a = this.parentOf(t); a; a = this.parentOf(a)) if (a.state === 'ready' && a.elev) { up = a; break; }
    if (!up) return null;
    const r = rectIn(t, up);
    const e = new Float32Array(TILE_PX * TILE_PX);
    for (let j = 0; j < TILE_PX; j++) for (let i = 0; i < TILE_PX; i++) {
      const k = j * TILE_PX + i;
      e[k] = bilinear(up.elev!, r.x + ((i + 0.5) / TILE_PX) * r.z, r.y + ((j + 0.5) / TILE_PX) * r.z);
    }
    return e;
  }

  /** Over the cap: drop the tiles drawn or wanted longest ago, never one
   *  that's drawn or whose data a drawn tile uses. */
  private allocation(t: Tile) {
    const mesh = t.mesh ? this.grid.count*16 : 0;
    const image = t.img?.image as ImageBitmap | undefined;
    const photo = image ? image.width*image.height*4 : 0;
    const mask = t.water ? t.water.ocean.byteLength*4 : 0;
    const heights = t.elev?.byteLength ?? 0;
    return {gpu: mesh+Math.ceil(photo*4/3)+mask+heights, ram: mesh+photo+mask*1.5+heights};
  }
  usage = {gpu:0,ram:0};
  private evict() {
    const limit = (lowMemory ? 144 : 300)*1024*1024;
    let gpu=0,ram=0;
    if (this.opts.stream) {
      for (const t of this.tiles.values()) {
        const b=this.allocation(t);
        gpu+=b.gpu; ram+=b.ram;
      }
      ram+=this.uploads.bytes;
      this.usage={gpu,ram};
    }
    const over = () => gpu>limit || ram>limit;
    if (this.tiles.size <= this.cap && !over()) return;
    const keep = new Set<Tile>();
    for (const t of this.drawn) {
      keep.add(t);
      for (let a = this.parentOf(t); a; a = this.parentOf(a)) keep.add(a); // morph and data sources
    }
    // Never what the view used in the last few seconds: over the cap for a
    // while beats fetching the same tiles again and again.
    const stale = this.now - (over() ? 0 : KEEP_MS);
    const old = [...this.tiles.values()].filter((t) => !keep.has(t) && t.state !== 'loading' && t.wantedAt < stale).sort((a, b) => a.wantedAt - b.wantedAt);
    for (const t of old.slice(0,16)) {
      if (this.tiles.size<=this.cap && !over()) break;
      const b=this.allocation(t);
      gpu-=b.gpu; ram-=b.ram;
      this.drop(t);
    }
  }

  private drop(t: Tile) {
    this.epoch++;
    this.tiles.delete(t.key);
    this.splits.delete(t.key);
    t.elevTex?.dispose();
    t.img?.dispose();
    (t.img?.image as ImageBitmap | undefined)?.close?.();
    t.waterTex?.dispose();
    t.water?.image.close();
    t.elev = null; t.img = null; t.elevTex = null; t.water = null; t.waterTex = null;
    if (t.mesh) {
      this.group.remove(t.mesh);
      this.heightGroup.remove(t.hMesh!);
      // The uv, ends, skirt and index buffers are shared by every tile: take
      // them off first so disposing frees only this tile's own.
      const g = t.mesh.geometry;
      for (const k of ['aUV', 'aEnds', 'aSkirt']) g.deleteAttribute(k);
      g.setIndex(null);
      g.dispose();
      t.mat!.dispose();
      t.hMat!.dispose();
    }
  }

  /** Ground height (m) as drawn — the tile's own triangles, morph included —
   *  at a lon/lat, and the zoom of the tile drawing it; null where nothing is. */
  ground(lon: number, lat: number): { h: number; z: number } | null {
    let t: Tile | undefined;
    for (let z = IMG_MAX_Z; z >= ROOT_Z && !t; z--) {
      const fx = xOfLon(lon, z), fy = yOfLat(lat, z);
      const c = this.get(z, Math.floor(fx), Math.floor(fy));
      if (!c || c.drawnFrame !== this.frame || c.state !== 'ready') continue;
      const q = (fx - Math.floor(fx) >= 0.5 ? 1 : 0) + (fy - Math.floor(fy) >= 0.5 ? 2 : 0);
      if (c.mask & (1 << q)) t = c;
    }
    if (!t) return null;
    const es = this.elevOf(t);
    if (!es) return null;
    const n = this.n, r = rectIn(t, es);
    // Heights as the vertex shader has them: datum added, sea (by the water mask) at the sea level.
    type Water = { src: Tile; r: THREE.Vector3 } | null;
    const waterFor = (tile: Tile | undefined): Water => { const w = tile && this.waterOf(tile); return w ? { src: w, r: rectIn(t, w) } : null; };
    const own = (src: Tile, rr: THREE.Vector3, wt: Water, u: number, v: number) => {
      const h = bilinear(src.elev!, rr.x + u * rr.z, rr.y + v * rr.z) + this.datum;
      const mu = wt ? wt.r.x + u * wt.r.z : 0, mv = wt ? wt.r.y + v * wt.r.z : 0;
      const ocean = wt ? maskAt(wt.src.water!.ocean, mu, mv) : -1, lake = wt ? maskAt(wt.src.water!.lake, mu, mv) : -1;
      return isSea(h, ocean, lake, SEA, this.rise, this.level) ? this.level : h;
    };
    const p = this.parentOf(t), pe = p && this.elevOf(p), pr = pe ? rectIn(t, pe) : null;
    const wOwn = waterFor(t), wPar = waterFor(p);
    // Arriving in place of a coarser ancestor: as the shader, towards its mesh.
    const A = t.from, fe = A && this.elevOf(A);
    const fromAt = (() => {
      if (!A || !fe) return null;
      const fr = rectIn(A, fe), ar = rectIn(t, A), wA = waterFor(A);
      const wr = wA ? rectIn(A, wA.src) : null;
      const vA = (i: number, j: number) => own(fe, fr, wA && { src: wA.src, r: wr! }, i / n, j / n);
      return (u: number, v: number) => gridMeshHeight(ar.x + u * ar.z, ar.y + v * ar.z, n + 1, n + 1, vA);
    })();
    const appear = pe && !fromAt ? t.appear : 0;
    const vert = (i: number, j: number) => {
      const h0 = vertGeo(i, j);
      return fromAt && t.appear > 0 ? h0 + (fromAt(i / n, j / n) - h0) * t.appear : h0;
    };
    const vertGeo = (i: number, j: number) => {
      const u = i / n, v = j / n;
      const h = own(es, r, wOwn, u, v);
      if (!pe || !pr) return h;
      const vlat = latOfY(t.y + v, t.z);
      const [x, zz] = this.far.toLocal(lonOfX(t.x + u, t.z), vlat);
      const d = Math.hypot(x - this.eye[0], h * this.exag - this.eye[1], zz - this.eye[2]);
      const R = (2 * this.texel0.value / 2 ** t.z) * this.k;
      const m = Math.max(Math.min(1, Math.max(0, (d - MORPH0 * R) / ((MORPH1 - MORPH0) * R))), appear);
      if (m <= 0) return h;
      const oi = i % 2 === 1, oj = j % 2 === 1;
      let a: [number, number] = [i, j], b: [number, number] = [i, j];
      if (oi && !oj) { a = [i - 1, j]; b = [i + 1, j]; } else if (!oi && oj) { a = [i, j - 1]; b = [i, j + 1]; } else if (oi && oj) { a = [i + 1, j - 1]; b = [i - 1, j + 1]; }
      const tgt = (own(pe, pr, wPar, a[0] / n, a[1] / n) + own(pe, pr, wPar, b[0] / n, b[1] / n)) / 2;
      return h + (tgt - h) * m;
    };
    const u = xOfLon(lon, t.z) - t.x, v = yOfLat(lat, t.z) - t.y;
    return { h: gridMeshHeight(u, v, n + 1, n + 1, vert), z: t.z };
  }

  setVisible(on: boolean) {
    this.group.visible = on;
    this.heightGroup.visible = on;
  }

  dispose() {
    this.workers.dispose();
    this.disposed = true;
    this.uploads.clear();
    for (const t of [...this.tiles.values()]) this.drop(t);
    this.blankTex.dispose();
  }
}
