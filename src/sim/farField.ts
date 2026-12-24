// Horizon rings for explore mode: coarser terrain and imagery around the
// 3×3 tile window, out to a few hundred km, so the mountains behind a beach
// and the far side of a bay are there. Two rings of Web Mercator tiles:
// AWS Terrain Tiles (Terrarium, free, no key) for heights and the USGS
// imagery basemap (public domain) for colour. Each ring has a hole where the
// ring inside it (or the detailed window) draws. The sea outside the window is
// a flat, shaded surface at the current water level; the Earth's curvature
// drops distant ground below the horizon.

import * as THREE from 'three';
import { BED_GLSL, COMMON } from './shaders';
import { gridMeshHeight } from './meshHeight';
import { stats } from './stats';
import { GDRAW_GLSL } from './groundMap';
import { hostOf, loads } from './loadQueue';
import { eoxTileUrl, fallbackTileUrl, photoTileUrl } from '../data/imagery';
import { budget } from './budget';
import { gpuOnly } from './gpuOnly';
import { tilesUrl } from './labels';
import { Workers } from './terrain/workers';
import { OCEAN_SHORE_M, levelLakes, type WaterMask } from './terrain/waterMask';
import { LEVEE_HOLD_M } from './flood';

const TERRAIN = (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
// USGS, else EOX Sentinel-2 (imagery.ts) for the z13 ring next to the window.
// The outer rings take EOX everywhere: USGS below z12 switches to coarser,
// differently coloured mosaics (tan and blurry at z8), so each ring showed as a
// patch; EOX keeps one look at every zoom.
const EOX_BELOW = 12;
const IMAGERY = (z: number, x: number, y: number) => (z < EOX_BELOW ? eoxTileUrl(z, x, y) : photoTileUrl(z, x, y)!);
const T = 256;
const M_PER_DEG = 111_132;

// Ring zoom levels: z11 is ~60 m per pixel at mid latitudes (5×5 tiles, about
// ±35 km); z8 is ~490 m (5×5 tiles, about ±300 km);
// z5 is ~4 km (7×7 tiles: the continent, for zoomed-out views).
const RINGS = [
  // Between the detailed window (~4 m imagery) and z11 (~60 m): a window tile
  // that hasn't arrived shows ~15 m ground, and its arrival is a small step.
  { z: 13, n: 7, grid: 512, maxD: 60_000 },
  { z: 11, n: 5, grid: 512, maxD: 150_000 }, // its sharper imagery shows as a square from higher up
  { z: 8, n: 5, grid: 384, maxD: Infinity },
  { z: 5, n: 7, grid: 384, maxD: Infinity },
];
const NONE: [number, number, number, number] = [0, 0, 0, 0];
const SEA_M = 1.5; // as SEA in the shaders

/** Trust mapped ocean even where the DEM picks up decks or coastal cliffs.
 *  Keep the depths, inland lake heights and dry land behind levees. Only
 *  fall back to the shore cutoff when the mask request failed. */
export function bakeWater(elev: Float32Array, w: Pick<WaterMask, 'ocean' | 'lake'> | null) {
  const dry = SEA_M + LEVEE_HOLD_M + 0.01;
  for (let i = 0; i < elev.length; i++) {
    const e = elev[i];
    if (w ? w.ocean[i] >= 128 : e <= OCEAN_SHORE_M) elev[i] = Math.min(e, 0);
    else if (w && w.lake[i] < 128 && e <= SEA_M) elev[i] = dry;
  }
}

const tileX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
const tileY = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};

// Terrarium has open sea near shore as ~0 m with a little noise.
// A ring that just loaded (or came into range) blends in from what drew
// there before: its own previous tiles where they overlap, else the next
// ring out. uMorph runs 0 → 1 over MORPH_S.
// Fade radially so neither the transition nor its corners trace the tile box.
// Finish before the 0.004 overlap where the outer mesh can win the depth test.
const INNER = 0.26, RIM = 0.46, OUTER = 0.49;
const SAMPLE = /* glsl */ `${BED_GLSL}
const float SEA = 1.5;
float shore() { return uRise < 0.0 ? uLevel : SEA + uRise; }
uniform sampler2D uPrevElev;
uniform sampler2D uPrevImg;
uniform ivec2 uPrevSize;
uniform vec4 uPrevMerc;
uniform float uHasPrev;
uniform sampler2D uParElev;
uniform sampler2D uParImg;
uniform ivec2 uParSize;
uniform vec4 uParMerc;
uniform float uHasPar;
uniform float uMorph;
uniform float uPrevGrid;
uniform float uParGrid;
// uv → texel centres (as texture() maps them), so a point samples the same
// value whatever box the tiles sit in.
float texElev(sampler2D t, ivec2 size, vec2 uv) {
  if (uFloatLinear) return textureLod(t, uv, 0.0).r;
  vec2 f = clamp(uv * vec2(size) - 0.5, vec2(0.0), vec2(size - 1));
  ivec2 i = ivec2(floor(f));
  vec2 k = fract(f);
  ivec2 m = size - 1;
  float a = texelFetch(t, min(i, m), 0).r;
  float b = texelFetch(t, min(i + ivec2(1, 0), m), 0).r;
  float c = texelFetch(t, min(i + ivec2(0, 1), m), 0).r;
  float d = texelFetch(t, min(i + ivec2(1, 1), m), 0).r;
  return mix(mix(a, b, k.x), mix(c, d, k.x), k.y);
}
float ringElev(vec2 uv) { return texElev(uRingElev, uRingSize, uv); }
// Height as a grid mesh of that texture draws it (vertices at sea level
// below SEA, cells split along the b–c diagonal): meshHeight.ts in GLSL.
float vtx(sampler2D t, ivec2 size, vec2 uv) { float e = texElev(t, size, uv); return e > shore() ? e : uLevel; }
float meshElev(sampler2D t, ivec2 size, float grid, vec2 uv) {
  vec2 g = clamp(uv, 0.0, 1.0) * (grid - 1.0);
  vec2 c = min(floor(g), vec2(grid - 2.0));
  vec2 f = g - c;
  float s = 1.0 / (grid - 1.0);
  float hb = vtx(t, size, (c + vec2(1.0, 0.0)) * s), hc = vtx(t, size, (c + vec2(0.0, 1.0)) * s);
  if (f.x + f.y <= 1.0) { float ha = vtx(t, size, c * s); return ha + f.x * (hb - ha) + f.y * (hc - ha); }
  float hd = vtx(t, size, (c + 1.0) * s);
  return hd + (1.0 - f.x) * (hc - hd) + (1.0 - f.y) * (hb - hd);
}
bool inBox(vec2 uv) { return all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0))); }
vec2 boxUV(vec2 merc, vec4 box) { return (merc - box.xy) / (box.zw - box.xy); }
float edgeFrom(vec2 uv, vec2 merc, float inner) {
  vec2 d = uv - 0.5;
  float r2 = dot(d, d);
  if (uHasPar < 0.5 || r2 <= inner * inner || !inBox(boxUV(merc, uParMerc))) return 0.0;
  return smoothstep(inner, ${OUTER}, sqrt(r2));
}
float edgeBlend(vec2 uv, vec2 merc) { return edgeFrom(uv, merc, ${INNER}); }
// Recentred, a ring's edge easing sits elsewhere: that moves over with the
// morph too. Only the new rim meets the outer mesh from the first frame.
float rimBlend(vec2 uv, vec2 merc) { return edgeFrom(uv, merc, ${RIM}); }
float parentElev(vec2 merc) { return meshElev(uParElev, uParSize, uParGrid, boxUV(merc, uParMerc)); }
float morphK() { return smoothstep(0.0, 1.0, uMorph); }
float fromElev(vec2 merc, float own) {
  if (uHasPrev > 0.5) {
    vec2 uv = boxUV(merc, uPrevMerc);
    if (inBox(uv)) {
      float h = meshElev(uPrevElev, uPrevSize, uPrevGrid, uv), edge = edgeBlend(uv, merc);
      return edge > 0.0 ? mix(h, parentElev(merc), edge) : h; // as it was drawn, its edge easing included
    }
  }
  if (uHasPar > 0.5) { vec2 uv = boxUV(merc, uParMerc); if (inBox(uv)) return meshElev(uParElev, uParSize, uParGrid, uv); }
  return own;
}
vec4 fromImg(vec2 merc) {
  vec2 par = boxUV(merc, uParMerc);
  if (uHasPrev > 0.5) {
    vec2 uv = boxUV(merc, uPrevMerc);
    if (inBox(uv)) return vec4(mix(texture(uPrevImg, uv).rgb, textureLod(uParImg, par, 0.0).rgb, edgeBlend(uv, merc)), 1.0);
  }
  if (uHasPar > 0.5 && inBox(par)) return vec4(texture(uParImg, par).rgb, 1.0);
  return vec4(0.0);
}
`;

const ringVS = (height: boolean) => /* glsl */ `${COMMON}${GDRAW_GLSL}
in vec2 aUV;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform sampler2D uRingElev;
uniform ivec2 uRingSize;
uniform vec4 uMerc;    // ring box in normalised Web Mercator: x0, y0, x1, y1
uniform vec4 uOrigin;  // lon, lat of the local origin, and its x, z (m)
uniform vec2 uScale;   // metres per degree of lon, lat: the detailed window's own linear mapping, so the two line up
uniform float uLevel;
out vec2 vUV;
out vec3 vPos;
out vec2 vLonLat;
out float vElev;
out vec2 vMerc;
out float vH;
${SAMPLE}void main() {
  vec2 merc = mix(uMerc.xy, uMerc.zw, aUV);
  float lon = merc.x * 360.0 - 180.0;
  float lat = degrees(atan(sinh(3.14159265 * (1.0 - 2.0 * merc.y))));
  float e = ringElev(aUV);
  float k = morphK();
  bool land = e > shore();
  float edge = edgeBlend(aUV, merc);
  if (edge > 0.0) e = mix(e, parentElev(merc), edge);
  // Newly resolved sea must meet the window immediately, even during the morph.
  if (k < 1.0 && land) {
    e = mix(fromElev(merc, e), e, k);
    float rim = rimBlend(aUV, merc);
    if (rim > 0.0) e = mix(e, parentElev(merc), rim);
  }
  float y = e > shore() ? e : uLevel;
  vH = y;
  vMerc = merc;
  vec3 pos = vec3(uOrigin.z + (lon - uOrigin.x) * uScale.x, y * uExag, uOrigin.w + (uOrigin.y - lat) * uScale.y);
  vec2 d = pos.xz - uEye.xz;
  pos.y -= dot(d, d) / (2.0 * 6371000.0); // the Earth's curvature
  vUV = aUV;
  vPos = pos;
  vLonLat = vec2(lon, lat);
  vElev = e;
  ${height ? 'gl_Position = mapClip(pos.xz);' : 'gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);'}
}`;
const VS = ringVS(false);

// Height pass: the ring's drawn height (m, sea at the sea level), except
// where the next ring in draws (the window draws over its own part later).
const HEIGHT_FS = /* glsl */ `
precision highp float;
in vec2 vLonLat;
in float vH;
uniform vec4 uHole;
uniform float uHoleIsWin;
out highp vec4 fragColor;
void main() {
  if (uHoleIsWin < 0.5 && vLonLat.x > uHole.x && vLonLat.x < uHole.z && vLonLat.y > uHole.y && vLonLat.y < uHole.w) discard;
  fragColor = vec4(vH, 0.0, 0.0, 1.0);
}`;

const FS = /* glsl */ `#define NOISE_TEX
${COMMON}
in vec2 vUV;
in vec3 vPos;
in vec2 vLonLat;
in float vElev;
in vec2 vMerc;
uniform sampler2D uRingElev;
uniform sampler2D uRingImg;
uniform ivec2 uRingSize;
uniform vec2 uParCell;
uniform sampler2D uParLake;
uniform vec2 uRingCell;  // metres per elevation texel (x, z)
uniform vec4 uHole;      // lon/lat box drawn by the ring inside: w, s, e, n
uniform float uHoleIsWin; // the hole is the detailed window: only cut where its tile is in
uniform float uLevel;
uniform float uHasImg;
uniform sampler2D uRingLake; // lake / river share per elevation texel
uniform float uHasLake;
out highp vec4 fragColor;
${SAMPLE}
float re(vec2 uv) { return ringElev(uv); }
vec3 ramp(float e) {
  if (e < 3.0) return vec3(0.74, 0.69, 0.56);
  return mix(vec3(0.40, 0.46, 0.32), vec3(0.52, 0.48, 0.40), clamp((e - 50.0) / 900.0, 0.0, 1.0));
}
void main() {
  bool overlap = false;
  if (vLonLat.x > uHole.x && vLonLat.x < uHole.z && vLonLat.y > uHole.y && vLonLat.y < uHole.w) {
    if (uHoleIsWin < 0.5) discard;
    // The window is flat and the rings curve away beneath it. Leave a
    // narrow overlap under water at exposed edges to cover subpixel gaps.
    vec2 wuv = vPos.xz / uExtent;
    if (waterTile(clamp(ivec2(wuv * 3.0), ivec2(0), ivec2(2))) >= 0.999) {
      if (waterCovered(wuv)) {
        if (vPos.y > uLevel * uExag || uEye.y <= uLevel * uExag) discard;
        if (waterCovered(seaUV(vPos, uLevel))) discard;
      }
      overlap = true;
    }
  }
  vec3 view = uEye - vPos;
  float dist = length(view);
  vec3 V = view / dist;
  vec3 col;
  vec2 px = 1.0 / vec2(uRingSize);
  float k = morphK();
  float eOwn = re(vUV);
  float e = eOwn;
  float edge = edgeBlend(vUV, vMerc), rim = k < 1.0 ? rimBlend(vUV, vMerc) : 0.0;
  vec2 puv = boxUV(vMerc, uParMerc);
  if (edge > 0.0) e = mix(e, texElev(uParElev, uParSize, puv), edge);
  if (k < 1.0 && eOwn > shore()) {
    e = mix(fromElev(vMerc, e), e, k);
    if (rim > 0.0) e = mix(e, texElev(uParElev, uParSize, puv), rim);
  }
  if (e <= shore()) {
    col = aerialOcean(vPos, V, uLevel, 0.0);
  } else {
    float lake = uHasLake > 0.5 ? texture(uRingLake, vUV).r : 0.0;
    if (edge > 0.0) lake = mix(lake, textureLod(uParLake, puv, 0.0).r, edge);
    if (overlap && lake < 0.7) discard;
    if (lake >= 0.7) {
      fragColor = vec4(applyFog(inlandWater(vPos, V, e) + 0.17 * lightningAt(vPos.xz), vPos), 1.0);
      return;
    }
    float dx = (re(vUV + vec2(px.x, 0.0)) - re(vUV - vec2(px.x, 0.0))) * uExag / (2.0 * uRingCell.x);
    float dz = (re(vUV + vec2(0.0, px.y)) - re(vUV - vec2(0.0, px.y))) * uExag / (2.0 * uRingCell.y);
    // Match the outer ring's lighting too. Fine normals alone reveal the seam.
    if (edge > 0.0) {
      vec2 dp = 1.0 / vec2(uParSize);
      float hx = texElev(uParElev, uParSize, puv + vec2(dp.x, 0.0)) - texElev(uParElev, uParSize, puv - vec2(dp.x, 0.0));
      float hz = texElev(uParElev, uParSize, puv + vec2(0.0, dp.y)) - texElev(uParElev, uParSize, puv - vec2(0.0, dp.y));
      dx = mix(dx, hx * uExag / (2.0 * uParCell.x), edge);
      dz = mix(dz, hz * uExag / (2.0 * uParCell.y), edge);
    }
    vec3 n = normalize(vec3(-dx, 1.0, -dz));
    vec3 albedo = ramp(e);
    if (uHasImg > 0.5) {
      vec3 img = liftShadows(texture(uRingImg, vUV).rgb);
      albedo = mix(albedo, img, smoothstep(0.015, 0.05, max(img.r, max(img.g, img.b))));
    }
    vec3 parent = albedo;
    if (edge > 0.0) {
      vec3 img = liftShadows(texture(uParImg, puv).rgb);
      parent = mix(ramp(e), img, smoothstep(0.015, 0.05, max(img.r, max(img.g, img.b))));
      albedo = mix(albedo, parent, edge);
    }
    if (k < 1.0) {
      vec4 fi = fromImg(vMerc);
      vec3 from = mix(ramp(e), fi.rgb, fi.a * smoothstep(0.015, 0.05, max(fi.r, max(fi.g, fi.b))));
      albedo = mix(mix(from, albedo, k), parent, rim);
    }
    if (uRise < 0.0 && e <= 0.0 && lake < 0.3) albedo = seaBed(-e, n, e - uLevel);
    else albedo = rockFace(vPos, n, albedo, dist);
    float lambert = max(dot(n, uSun), 0.0) * sunShadow(vPos, n);
    vec3 light = uAmbient * (0.65 + 0.45 * (0.5 + 0.5 * n.y)) * 0.8 + uSunColor * lambert * 0.95;
    col = albedo * light * 1.1 * rainDarkening(step(uLevel, e));
    if (lake > 0.3) col = mix(col, inlandWater(vPos, V, e), smoothstep(0.3, 0.7, lake));
  }
  fragColor = vec4(aerialPerspective(col + 0.20 * lightningAt(vPos.xz), vPos, 0.0), 1.0);
}`;

function gridGeometry(n: number) {
  const uv = new Float32Array(n * n * 2);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { uv[(y * n + x) * 2] = x / (n - 1); uv[(y * n + x) * 2 + 1] = y / (n - 1); }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let y = 0; y < n - 1; y++)
    for (let x = 0; x < n - 1; x++) {
      const a = y * n + x, b = a + 1, c = a + n, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  return g;
}

/** Cells [i0, i1) × [j0, j1) of a grid × grid ring mesh, with the mesh's own aUV. */
function gridBlock(n: number, i0: number, i1: number, j0: number, j1: number) {
  const w = i1 - i0 + 1, h = j1 - j0 + 1;
  const uv = new Float32Array(w * h * 2);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { uv[(y * w + x) * 2] = (i0 + x) / (n - 1); uv[(y * w + x) * 2 + 1] = (j0 + y) / (n - 1); }
  const idx = new Uint32Array((w - 1) * (h - 1) * 6);
  let k = 0;
  for (let y = 0; y < h - 1; y++)
    for (let x = 0; x < w - 1; x++) {
      const a = y * w + x, b = a + 1, c = a + w, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b; idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('aUV', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  return g;
}
/** Chunks per ring side: each is drawn only when it can be on screen. */
const CHUNKS = 8;
export type InView = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => boolean;

async function bitmap(url: string, fallback?: string): Promise<ImageBitmap | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return fallback ? bitmap(fallback) : null;
    return await createImageBitmap(await r.blob());
  } catch {
    return null;
  }
}

/** Bilinear at (u, v) of a size × size grid, as the shader's texElev. */
const latOfMerc = (my: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;

function bilinear(e: Float32Array, size: number, u: number, v: number) {
  const fx = Math.min(size - 1, Math.max(0, u * size - 0.5)), fy = Math.min(size - 1, Math.max(0, v * size - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(size - 1, x0 + 1), y1 = Math.min(size - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  return (e[y0 * size + x0] * (1 - tx) + e[y0 * size + x1] * tx) * (1 - ty) + (e[y1 * size + x0] * (1 - tx) + e[y1 * size + x1] * tx) * ty;
}
/** Height as a grid × grid mesh of that texture draws it, at a Web Mercator
 *  point inside its box (x0, y0, x1, y1); null outside. */
function sampleBox(e: Float32Array, size: number, grid: number, merc: readonly [number, number, number, number], mx: number, my: number, sea: number, water: number) {
  const u = (mx - merc[0]) / (merc[2] - merc[0]), v = (my - merc[1]) / (merc[3] - merc[1]);
  if (u < 0 || v < 0 || u > 1 || v > 1) return null;
  return gridMeshHeight(u, v, grid, grid, (i, j) => { const h = bilinear(e, size, i / (grid - 1), j / (grid - 1)); return h > sea ? h : water; });
}

type Ring = {
  z: number; n: number; maxD: number;
  grid: number; // mesh vertices per side
  loadedKey: string;
  key: string;
  cx: number; cy: number;
  mesh: THREE.Mesh;
  mat: THREE.RawShaderMaterial;
  elevTex: THREE.DataTexture;
  imgTex: THREE.CanvasTexture;
  /** lake / river cells of the water map, as the elevation texture's */
  lakeTex: THREE.DataTexture | null;
  box: [number, number, number, number]; // lon/lat box covered: w, s, e, n
  loaded: boolean;
  elev: Float32Array | null; // CPU copy, for heightAt
  merc: readonly [number, number, number, number];
  abort: AbortController | null;
  /** drawn (fading in, steady, or fading out) */
  shown: boolean;
  /** 0..1: blend from what drew here before (see SAMPLE) */
  morph: number;
  /** the tiles before the last load, kept while blending from them */
  prev: { elev: Float32Array; elevTex: THREE.DataTexture; imgTex: THREE.CanvasTexture; merc: readonly [number, number, number, number]; size: number } | null;
  /** the visible pass, in chunks (u0..u1, v0..v1 of the ring's uv); mesh draws the height pass only */
  chunks: Array<{ mesh: THREE.Mesh; u0: number; u1: number; v0: number; v1: number }>;
  /** highest elevation in the ring's tiles (m) */
  maxE: number;
  /** the coarser ring blended from, fixed when a blend starts (switching mid-blend would jump) */
  par: Ring | null;
  /** the same mesh with the height-pass material (see groundMap.ts) */
  hMesh: THREE.Mesh;
  hMat: THREE.RawShaderMaterial;
};

type CachedTile = { elev: Float32Array | null; img: ImageBitmap | null; lake: Uint8Array | null };
const MAX_CACHE = budget.farTiles;
/** Seconds a ring takes to blend in (or out). */
const MORPH_S = 0.8;
const ease = (t: number) => t * t * (3 - 2 * t);
const blank = () => {
  const t = new THREE.DataTexture(new Float32Array(4), 2, 2, THREE.RedFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
};

export class FarField {
  readonly group = new THREE.Group();
  /** The rings with the height-pass material, coarse first (see groundMap.ts). */
  readonly heightGroup = new THREE.Group();
  private lastUpdate = 0;
  /** vertical exaggeration (for view tests), set by the scene */
  exag = 2;
  /** Sea level what-if (m), set by the scene: ground up to SEA_M + rise is sea. */
  rise = 0;
  level = 0;
  private blankElev = blank();
  private blankImg = new THREE.CanvasTexture(document.createElement('canvas'));
  private rings: Ring[] = [];
  /** Local frame: lon, lat of the origin and its x, z; metres per degree of lon, lat. */
  readonly origin = new THREE.Vector4();
  readonly scale = new THREE.Vector2(1, 1);
  private window: [number, number, number, number] = NONE;
  private cache = new Map<string, Promise<CachedTile>>();
  private disposed = false;
  private born = performance.now();
  private firstRing = false;
  // Keep the controls reachable even if a provider is down.
  get firstViewReady() { return this.firstRing || performance.now() - this.born > 3000; }
  private workers = new Workers(2);
  private vectorTiles = tilesUrl();

  /** Rings that matter at this distance still loading their current tiles. */
  busy(distance: number) {
    return this.rings.filter((r) => distance < r.maxD && r.loadedKey !== r.key).length;
  }

  constructor(private shared: Record<string, THREE.IUniform>, private small: boolean, lazy = false) {
    if (!lazy) this.ensureRings();
  }

  // Streaming still uses this coordinate frame, but has no horizon rings.
  ensureRings() {
    if (this.rings.length) return;
    const {shared,small}=this;
    for (const r of RINGS) {
      const elevTex = new THREE.DataTexture(new Float32Array(4).fill(-50), 2, 2, THREE.RedFormat, THREE.FloatType);
      elevTex.minFilter = elevTex.magFilter = THREE.NearestFilter;
      elevTex.needsUpdate = true;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 2;
      const imgTex = new THREE.CanvasTexture(canvas);
      // Vertices on whole-tile steps: when the ring re-centres by a tile they
      // land where vertices were before, so the same ground draws the same.
      const g0 = small ? Math.round(r.grid * 0.6) : r.grid;
      const grid = Math.round((g0 - 1) / r.n) * r.n + 1;
      const mat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS,
        uniforms: {
          ...shared,
          uRingElev: { value: elevTex },
          uRingImg: { value: imgTex },
          uRingSize: { value: new THREE.Vector2(2, 2) },
          uParLake: { value: this.blankElev },
          uParCell: { value: new THREE.Vector2(1, 1) },
          uRingCell: { value: new THREE.Vector2(1000, 1000) },
          uMerc: { value: new THREE.Vector4(0, 0, 1, 1) },
          uOrigin: { value: this.origin },
          uScale: { value: this.scale },
          uHole: { value: new THREE.Vector4(0, 0, 0, 0) },
          uHoleIsWin: { value: 0 },
          uHasImg: { value: 0 },
          uRingLake: { value: this.blankElev },
          uHasLake: { value: 0 },
          uPrevElev: { value: this.blankElev },
          uPrevImg: { value: this.blankImg },
          uPrevSize: { value: new THREE.Vector2(2, 2) },
          uPrevMerc: { value: new THREE.Vector4(0, 0, 1, 1) },
          uHasPrev: { value: 0 },
          uParElev: { value: this.blankElev },
          uParImg: { value: this.blankImg },
          uParSize: { value: new THREE.Vector2(2, 2) },
          uParMerc: { value: new THREE.Vector4(0, 0, 1, 1) },
          uHasPar: { value: 0 },
          uMorph: { value: 1 },
          uPrevGrid: { value: grid },
          uParGrid: { value: 2 },
        },
      });
      // Outer rings sit a hair behind the ones inside them where they overlap.
      mat.polygonOffset = true;
      mat.polygonOffsetFactor = 1 + this.rings.length;
      mat.polygonOffsetUnits = 4 * (1 + this.rings.length);
      const mesh = new THREE.Mesh(gpuOnly(gridGeometry(grid)), mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      // After the sky (Scene: it fills only what's left by the depth test, and
      // the offset above can push a far ring's depth to the far plane, where the
      // sky would win): rings draw over it.
      mesh.renderOrder = 60;
      this.group.add(mesh);
      // Same geometry and uniforms, drawing heights into the ground map.
      const hMat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: ringVS(true), fragmentShader: HEIGHT_FS,
        uniforms: mat.uniforms, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      });
      const chunks: Ring['chunks'] = [];
      for (let cj = 0; cj < CHUNKS; cj++) for (let ci = 0; ci < CHUNKS; ci++) {
        const i0 = Math.floor((ci * (grid - 1)) / CHUNKS), i1 = Math.floor(((ci + 1) * (grid - 1)) / CHUNKS);
        const j0 = Math.floor((cj * (grid - 1)) / CHUNKS), j1 = Math.floor(((cj + 1) * (grid - 1)) / CHUNKS);
        const cm = new THREE.Mesh(gpuOnly(gridBlock(grid, i0, i1, j0, j1)), mat);
        cm.frustumCulled = false;
        cm.visible = false;
        cm.renderOrder = mesh.renderOrder;
        this.group.add(cm);
        chunks.push({ mesh: cm, u0: i0 / (grid - 1), u1: i1 / (grid - 1), v0: j0 / (grid - 1), v1: j1 / (grid - 1) });
      }
      this.group.remove(mesh);
      const hMesh = new THREE.Mesh(mesh.geometry, hMat);
      hMesh.frustumCulled = false;
      hMesh.visible = false;
      this.rings.push({ z: r.z, n: r.n, maxD: r.maxD, grid, key: '', cx: 0, cy: 0, loadedKey: '', mesh, mat, elevTex, imgTex, lakeTex: null, box: NONE, loaded: false, abort: null, elev: null, merc: [0, 0, 1, 1], shown: false, morph: 0, prev: null, par: null, hMesh, hMat, chunks, maxE: 1000 });
    }
    // Coarse first, so finer rings overwrite them in the ground map.
    [...this.rings].reverse().forEach((r, i) => { r.hMesh.renderOrder = i; this.heightGroup.add(r.hMesh); });
  }

  /** Prepare just the rows intersecting this top-down map. The height meshes
   * use row-major indices and are separate from the visible chunks. A finer
   * ring that covers the map overwrites every coarser sample, so neither
   * their geometry nor their changing blend factors affect this pass. */
  prepareHeights(bounds: readonly [number, number, number] | null) {
    if (!bounds) return '';
    const [x, z, span] = bounds;
    const [west, north] = this.lonLat(x, z), [east, south] = this.lonLat(x + span, z + span);
    const top = tileY(Math.min(85.05113, north), 0), bottom = tileY(Math.max(-85.05113, south), 0);
    let covered = false;
    let sig = `${this.origin.x},${this.origin.y}|${this.rise}`;
    for (const r of this.rings) {
      r.hMesh.visible = r.shown && !covered;
      if (!r.hMesh.visible) continue;
      const [w, s, e, n] = r.box;
      // Allow for float projection and the interpolated latitude at the edge.
      const margin = 0.001;
      if (west > w + margin && east < e - margin && south > s + margin && north < n - margin) covered = true;
      const rows = r.grid - 1, scale = rows / (r.merc[3] - r.merc[1]);
      const first = Math.max(0, Math.floor((top - r.merc[1]) * scale) - 1);
      const end = Math.min(rows, Math.ceil((bottom - r.merc[1]) * scale) + 1);
      if (end <= first) { r.hMesh.visible = false; continue; }
      r.hMesh.geometry.setDrawRange(first * rows * 6, (end - first) * rows * 6);
      sig += `|${r.loadedKey}:${Math.round(r.morph * 20)}`;
      // During a blend the parent's elevation can change even when the
      // parent mesh itself is entirely hidden.
      if (r.par) sig += '/' + r.par.loadedKey;
    }
    return sig;
  }

  /** Whether the sharpest ring is drawn and not still appearing: window
   *  tiles grow out of it, so they wait for it (else they'd start from the
   *  coarse rings and lurch when it arrives). */
  get underReady() {
    const r = this.rings[0];
    return !!r && r.shown && (r.morph >= 1 || !!r.prev);
  }

  /** Whether any ring is still blending. */
  get morphing() {
    return this.rings.some((r) => r.shown && r.morph < 1);
  }

  /** The detailed window's lon/lat box and its size in local metres: the
   *  local origin and the lon/lat → metres mapping the rings share with it. */
  setWindow(bbox: [number, number, number, number], extent: [number, number]) {
    this.window = bbox;
    const [w, s, e, n] = bbox;
    this.origin.set((w + e) / 2, (s + n) / 2, extent[0] / 2, extent[1] / 2);
    this.scale.set(extent[0] / (e - w), extent[1] / (n - s));
  }

  /** Local metres → lon/lat, with the window's mapping. */
  lonLat(x: number, z: number): [number, number] {
    return [this.origin.x + (x - this.origin.z) / this.scale.x, this.origin.y - (z - this.origin.w) / this.scale.y];
  }

  /** Per frame: centre the rings on what the camera looks at, show the ones
   *  that matter at this distance, and cut each ring's hole to whatever draws
   *  inside it (the next ring in, or the detailed window when it is on). */
  /** Set by the scene: download priority of a local box (Scene.viewPriority). */
  priority: ((x0: number, z0: number, x1: number, z1: number) => number) | null = null;
  private lastDistance = 0;

  update(x: number, z: number, distance: number, nearOn: boolean, inView?: InView) {
    this.lastDistance = distance;
    const [lon, lat] = this.lonLat(x, z);
    const now = performance.now() / 1000;
    const dt = this.lastUpdate ? Math.min(1 / 30, now - this.lastUpdate) : 0; // a stall pauses blends (see Scene.render)
    this.lastUpdate = now;
    this.rings.forEach((r, i) => {
      const cx = Math.floor(tileX(lon, r.z)), cy = Math.floor(tileY(Math.max(-84, Math.min(84, lat)), r.z));
      const key = `${r.z}/${cx}/${cy}`;
      if (key !== r.key) { r.key = key; r.cx = cx; r.cy = cy; void this.load(r, cx, cy); }
      // Coming into range: blend in from the ring outside. Leaving: blend
      // back out to it, then stop drawing.
      const want = r.loaded && distance < r.maxD;
      const coarser = () => this.rings.slice(i + 1).find((q) => q.loaded && q.shown) ?? null;
      // Appear only once the ring outside is settled: blending from a ring
      // that is itself still blending would start from the wrong surface.
      const outer = this.rings.slice(i + 1).find((q) => q.loaded);
      const outerSettled = !outer || (outer.shown && (outer.morph >= 1 || !!outer.prev));
      if (want && !r.shown && outerSettled) { r.shown = true; r.morph = 0; r.par = coarser(); this.dropPrev(r); }
      if (want && r.shown) r.morph = Math.min(1, r.morph + dt / MORPH_S);
      else if (r.shown) {
        if (r.morph >= 1 || r.prev) r.par = coarser();
        this.dropPrev(r);
        r.morph = Math.max(0, r.morph - dt / MORPH_S);
        if (r.morph <= 0) r.shown = false;
      }
      // Outer tiles can arrive after this ring has finished its entrance.
      if (r.shown && r.morph >= 1) r.par = coarser();
      if (r.prev && r.morph >= 1) this.dropPrev(r);
      r.mesh.visible = r.hMesh.visible = r.shown;
      if (r.shown) this.firstRing = true;
      // Chunks that can't be on screen aren't drawn (curvature allowed for in inView).
      const yTop = Math.max(r.maxE, r.par?.maxE ?? 0, r.prev ? r.maxE : 0) * (this.exag ?? 2) + 50;
      const yBot = -200;
      for (const c of r.chunks) {
        if (!r.shown) { c.mesh.visible = false; continue; }
        if (!inView) { c.mesh.visible = true; continue; }
        const m = r.merc;
        const mx0 = m[0] + c.u0 * (m[2] - m[0]), mx1 = m[0] + c.u1 * (m[2] - m[0]);
        const my0 = m[1] + c.v0 * (m[3] - m[1]), my1 = m[1] + c.v1 * (m[3] - m[1]);
        const [ax, az] = this.toLocal(mx0 * 360 - 180, latOfMerc(my0)), [bx, bz] = this.toLocal(mx1 * 360 - 180, latOfMerc(my1));
        c.mesh.visible = inView(Math.min(ax, bx), yBot, Math.min(az, bz), Math.max(ax, bx), yTop, Math.max(az, bz));
      }
      const u = r.mat.uniforms;
      u.uMorph.value = r.morph;
      u.uHasPrev.value = r.prev ? 1 : 0;
      const par = r.par && r.par.loaded ? r.par : null;
      const hasPar = !!par;
      u.uHasPar.value = hasPar ? 1 : 0;
      if (hasPar) {
        u.uParLake.value = par.lakeTex ?? this.blankElev;
        u.uParCell.value = par.mat.uniforms.uRingCell.value;
        u.uParElev.value = par.elevTex;
        u.uParImg.value = par.imgTex;
        (u.uParSize.value as THREE.Vector2).copy(par.mat.uniforms.uRingSize.value as THREE.Vector2);
        (u.uParMerc.value as THREE.Vector4).set(...par.merc);
        u.uParGrid.value = par.grid;
      }
    });
    // Holes are a little smaller than what fills them: the overlap hides
    // cracks where the two meshes' edges don't share vertices.
    let inner = nearOn ? this.window : NONE;
    let isWin = nearOn;
    for (const r of this.rings) {
      (r.mat.uniforms.uHole.value as THREE.Vector4).set(...inner);
      r.mat.uniforms.uHoleIsWin.value = isWin ? 1 : 0;
      if (r.shown) {
        isWin = false;
        const [w, s, e, n] = r.box;
        const mx = (e - w) * 0.004, my = (n - s) * 0.004;
        inner = [w + mx, s + my, e - mx, n - my];
      }
    }
  }

  /** Download priority of a ring tile (loadQueue.ts): sharper rings first (the
   *  ground near the camera), on screen / central / near first; null once no
   *  ring wants it. */
  private tilePrio(z: number, x: number, y: number): number | null {
    const r = this.rings.find((q) => q.z === z);
    if (this.disposed || !r || !r.key) return null;
    const { cx, cy } = r;
    const h = (r.n - 1) / 2;
    const x0 = cx - h, y0 = Math.max(0, Math.min(2 ** r.z - r.n, cy - h));
    if (x < x0 || x >= x0 + r.n || y < y0 || y >= y0 + r.n) return null;
    // Each ring is atomic. Finish the first drawable surface (even its
    // offscreen corners) before spending slots on details with no ground.
    if (!this.firstRing && r === this.rings.find(q => this.lastDistance < q.maxD)) return 600;
    const base = { 13: 330, 11: 300, 8: 220, 5: 160 }[z] ?? 100;
    const inRange = this.lastDistance < r.maxD ? 0 : -150;
    const Z = 2 ** z;
    const [ax, az] = this.toLocal((x / Z) * 360 - 180, latOfMerc(y / Z)), [bx, bz] = this.toLocal(((x + 1) / Z) * 360 - 180, latOfMerc((y + 1) / Z));
    const view = this.priority ? this.priority(Math.min(ax, bx), Math.min(az, bz), Math.max(ax, bx), Math.max(az, bz)) * 0.5 : 0;
    return base + inRange + view;
  }

  private tile(z: number, x: number, y: number): Promise<CachedTile> {
    const k = `${z}/${x}/${y}`;
    let p = this.cache.get(k);
    if (p) { this.cache.delete(k); this.cache.set(k, p); return p; } // most recently used last
    const n = 2 ** z;
    const xx = ((x % n) + n) % n;
    const priority = () => this.tilePrio(z, x, y);
    const dem = TERRAIN(z, xx, y), photo = IMAGERY(z, xx, y);
    const heights = loads.add(`ring:t:${k}`, hostOf(dem), priority, async () =>
      (await this.workers.run({ kind: 'terrarium', url: dem })).elev ?? null);
    const image = loads.add(`ring:i:${k}`, hostOf(photo), priority, () => bitmap(photo, fallbackTileUrl(photo, z, xx, y)));
    const water = loads.add(`ring:w:${k}`, 'tiles.openfreemap.org', priority, async () =>
      (await this.workers.run({ kind: 'water', url: await this.vectorTiles, z, x: xx, y })).water ?? null).catch(() => null);
    p = Promise.all([heights, image, water]).then(([elev, img, wm]) => {
      if (elev) bakeWater(elev, wm);
      wm?.image.close();
      return { elev, img, lake: wm && wm.lake.some((v) => v >= 128) ? wm.lake : null };
    }, err => {
      // A sibling can finish after cancellation.
      void image.then(img => img?.close(), () => {});
      void water.then(wm => wm?.image.close());
      throw err;
    });
    this.cache.set(k, p);
    p.catch(() => this.cache.get(k) === p && this.cache.delete(k)); // dropped from the queue: fetch again if wanted later
    while (this.cache.size > MAX_CACHE) {
      const old = this.cache.keys().next().value!;
      void this.cache.get(old)!.then((t) => t.img?.close(), () => {});
      this.cache.delete(old);
    }
    return p;
  }

  private async load(r: Ring, cx: number, cy: number) {
    r.abort?.abort();
    const ac = new AbortController();
    r.abort = ac;
    const h = (r.n - 1) / 2;
    const x0 = cx - h, y0 = Math.max(0, Math.min(2 ** r.z - r.n, cy - h));
    const tiles: Array<Promise<CachedTile>> = [];
    for (let ty = 0; ty < r.n; ty++) for (let tx = 0; tx < r.n; tx++) tiles.push(this.tile(r.z, x0 + tx, y0 + ty));
    let got: CachedTile[];
    try { got = await Promise.all(tiles); } catch { return; } // the ring moved on before its tiles came
    if (ac.signal.aborted || this.disposed) return;
    // Mid-blend, what's drawn is neither the old tiles nor the new: let the
    // blend finish first, then blend again from what's drawn now.
    while (r.shown && r.morph < 1) {
      await new Promise((res) => setTimeout(res, 50));
      if (ac.signal.aborted || this.disposed) return;
    }
    const size = r.n * T;
    const elev = new Float32Array(size * size);
    const can = document.createElement('canvas');
    can.width = can.height = size;
    const ctx = can.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    let imgs = 0;
    const lake = got.some((t) => t.lake) ? new Uint8Array(size * size) : null;
    got.forEach((t, i) => {
      const tx = i % r.n, ty = Math.floor(i / r.n);
      if (t.elev) for (let y = 0; y < T; y++) elev.set(t.elev.subarray(y * T, y * T + T), (ty * T + y) * size + tx * T);
      if (t.lake && lake) for (let y = 0; y < T; y++) lake.set(t.lake.subarray(y * T, y * T + T), (ty * T + y) * size + tx * T);
      // (width 0: evicted from the cache and closed while this waited)
      if (t.img?.width) { ctx.drawImage(t.img, tx * T, ty * T, T, T); imgs++; }
    });
    if (lake) levelLakes(elev, lake, size, size, 64, SEA_M + 5); // (coastal lagoons are the sea's)
    const Z = 2 ** r.z;
    const merc = [x0 / Z, y0 / Z, (x0 + r.n) / Z, (y0 + r.n) / Z] as const;
    const lonOf = (mx: number) => mx * 360 - 180;
    const latOf = (my: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
    r.box = [lonOf(merc[0]), latOf(merc[3]), lonOf(merc[2]), latOf(merc[1])];
    // Drawn already: blend from the old tiles. Not drawn: nothing to blend from.
    this.dropPrev(r);
    if (r.shown && r.elev) {
      r.prev = { elev: r.elev, elevTex: r.elevTex, imgTex: r.imgTex, merc: r.merc, size: (r.mat.uniforms.uRingSize.value as THREE.Vector2).x };
      const u0 = r.mat.uniforms;
      u0.uPrevElev.value = r.elevTex;
      u0.uPrevImg.value = r.imgTex;
      (u0.uPrevSize.value as THREE.Vector2).set(r.prev.size, r.prev.size);
      (u0.uPrevMerc.value as THREE.Vector4).set(...r.merc);
      r.morph = 0;
      const i = this.rings.indexOf(r);
      r.par = this.rings.slice(i + 1).find((q) => q.loaded && q.shown) ?? null;
    } else {
      r.elevTex.dispose();
      r.imgTex.dispose();
    }
    r.elevTex = new THREE.DataTexture(elev, size, size, THREE.RedFormat, THREE.FloatType);
    r.elevTex.minFilter = r.elevTex.magFilter = r.mat.uniforms.uFloatLinear.value ? THREE.LinearFilter : THREE.NearestFilter;
    r.elevTex.needsUpdate = true;
    r.imgTex = new THREE.CanvasTexture(can);
    r.imgTex.colorSpace = THREE.NoColorSpace;
    r.imgTex.flipY = false; // row 0 is the north edge, as in the elevation texture
    r.imgTex.minFilter = THREE.LinearMipmapLinearFilter;
    r.imgTex.anisotropy = 4;
    const u = r.mat.uniforms;
    u.uRingElev.value = r.elevTex;
    u.uRingImg.value = r.imgTex;
    (u.uRingSize.value as THREE.Vector2).set(size, size);
    const midLat = (r.box[1] + r.box[3]) / 2;
    (u.uRingCell.value as THREE.Vector2).set(((r.box[2] - r.box[0]) * M_PER_DEG * Math.cos((midLat * Math.PI) / 180)) / size, ((r.box[3] - r.box[1]) * M_PER_DEG) / size);
    (u.uMerc.value as THREE.Vector4).set(...merc);
    u.uHasImg.value = imgs > 0 ? 1 : 0;
    r.lakeTex?.dispose();
    r.lakeTex = null;
    if (lake) {
      r.lakeTex = new THREE.DataTexture(lake, size, size, THREE.RedFormat, THREE.UnsignedByteType);
      r.lakeTex.minFilter = r.lakeTex.magFilter = THREE.LinearFilter;
      r.lakeTex.unpackAlignment = 1;
      r.lakeTex.needsUpdate = true;
    }
    u.uRingLake.value = r.lakeTex ?? this.blankElev;
    u.uHasLake.value = lake ? 1 : 0;
    r.elev = elev;
    r.merc = merc;
    let mxE = 0;
    for (let i = 0; i < elev.length; i += 3) if (elev[i] > mxE) mxE = elev[i];
    r.maxE = mxE;
    if (r.shown) stats.note('ring' + r.z);
    r.loaded = true;
    r.loadedKey = `${r.z}/${cx}/${cy}`;
  }

  /** lon/lat → local metres, with the window's mapping. */
  toLocal(lon: number, lat: number): [number, number] {
    return [this.origin.z + (lon - this.origin.x) * this.scale.x, this.origin.w + (this.origin.y - lat) * this.scale.y];
  }

  /** Ground height (m, sea = 0) from the sharpest ring that covers the point. */
  heightAt(lon: number, lat: number): number | null {
    return this.ground(lon, lat)?.h ?? null;
  }

  /** Ground height as the sharpest covering ring draws it (its triangles,
   *  not the finer texture under them), and that ring's zoom. */
  ground(lon: number, lat: number): { h: number; z: number } | null {
    const mx = tileX(lon, 0), my = tileY(lat, 0), sea = this.rise < 0 ? this.level : SEA_M + this.rise;
    const water = this.rise < 0 ? this.level : 0;
    for (let ri = 0; ri < this.rings.length; ri++) {
      const r = this.rings[ri];
      if (!r.shown || !r.elev || lon < r.box[0] || lon > r.box[2] || lat < r.box[1] || lat > r.box[3]) continue;
      const size = r.n * T, e = r.elev;
      const k = ease(r.morph), par = r.par && r.par.loaded ? r.par : null;
      // The vertex shader: bilinear at uv * (size - 1), blended from the
      // previous tiles / outer ring while morphing; sea vertices at sea level.
      const vert = (i: number, j: number) => {
        const u = i / (r.grid - 1), v = j / (r.grid - 1);
        let h = bilinear(e, size, u, v);
        const land = h > sea;
        const m0 = r.merc[0] + u * (r.merc[2] - r.merc[0]), m1 = r.merc[1] + v * (r.merc[3] - r.merc[1]);
        const parent = () => (par?.elev ? sampleBox(par.elev, par.n * T, par.grid, par.merc, m0, m1, sea, water) : null);
        /** h eased into the outer ring past `inner` from the centre of a box (edgeFrom in SAMPLE). */
        const toParent = (h: number, u: number, v: number, inner: number) => {
          const d = Math.hypot(u - 0.5, v - 0.5), outer = d > inner ? parent() : null;
          return outer === null ? h : h + (outer - h) * ease(Math.min(1, (d - inner) / (OUTER - inner)));
        };
        h = toParent(h, u, v, INNER);
        if (k < 1 && land) {
          const p = r.prev;
          let from = p ? sampleBox(p.elev, p.size, r.grid, p.merc, m0, m1, sea, water) : null;
          if (p && from !== null) from = toParent(from, (m0 - p.merc[0]) / (p.merc[2] - p.merc[0]), (m1 - p.merc[1]) / (p.merc[3] - p.merc[1]), INNER);
          from ??= parent() ?? h;
          h = toParent(from + (h - from) * k, u, v, RIM);
        }
        return h > sea ? h : water;
      };
      const u = (mx - r.merc[0]) / (r.merc[2] - r.merc[0]), v = (my - r.merc[1]) / (r.merc[3] - r.merc[1]);
      return { h: gridMeshHeight(u, v, r.grid, r.grid, vert), z: r.z };
    }
    return null;
  }

  private dropPrev(r: Ring) {
    if (!r.prev) return;
    r.prev.elevTex.dispose();
    r.prev.imgTex.dispose();
    r.prev = null;
    r.mat.uniforms.uPrevElev.value = this.blankElev;
    r.mat.uniforms.uPrevImg.value = this.blankImg;
  }

  dispose() {
    this.disposed = true;
    this.workers.dispose();
    for (const tile of this.cache.values()) void tile.then(t => t.img?.close(), () => {});
    this.cache.clear();
    this.blankElev.dispose();
    this.blankImg.dispose();
    for (const r of this.rings) {
      this.dropPrev(r);
      r.lakeTex?.dispose();
      r.hMat.dispose();
      for (const c of r.chunks) c.mesh.geometry.dispose();
      r.abort?.abort();
      r.mesh.geometry.dispose();
      r.mat.dispose();
      r.elevTex.dispose();
      r.imgTex.dispose();
    }
  }
}
