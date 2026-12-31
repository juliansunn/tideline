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
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { COMMON } from './shaders';
import { depthMaterial } from './shadows';
import { overtureTile } from './overture';
import { coarseTrees, treeFootprint } from './treeLod';
import { fetchCanopy } from './canopy';
import { buildTile, decodeImage, GROUND_N, TREE_GAIN, type BuildInput, type BuildOutput, type Trees } from './detailBuild';
import { marinaTile } from './boats/placement';
import type { Scene } from './scene';
import { stats } from './stats';
import { minPhotoBytes, usgsTile } from '../data/imagery';
import { Cancelled, hostOf, loads } from './loadQueue';
import { DETAIL_MAX, GROUND_MAP_GLSL } from './groundMap';
import { budget, lowMemory } from './budget';
import { gpuOnly, gpuOnlyTex } from './gpuOnly';
import { roadsWanted } from './roads';
import { ROAD_FAR, ROAD_FS, ROAD_ORDER, ROAD_VS } from './roadSurface';
import { NEAR_TREES_GLSL, type NearTree } from './nearTrees';
import { hitSolids, roofOf, trunkAt, type Hit, type Solids } from './solids';

const Z = 14;
const MAX_TILES = budget.detailTiles;
/** Past the block, tiles in view out to this ring get the big and tall buildings
 *  only (lite: no trees, lamps, photos), so a city stays a city towards the haze. */
const FAR_RING = budget.farRing;
/** Tiles out to this many from the centre one (7×7 at most). */
const MAX_RING = budget.detailRing;
/** Trees out to this many tiles from the centre one (fewer than buildings: there are many more of them). */
const TREE_RING = Math.min(2, MAX_RING);
/** Seconds a smaller block must hold before it shrinks (Detail.ringFor). */
const RING_HOLD = 3;
/** Trees thin out past scene.thinD (m, set by the quality governor) to at most THIN_MIN of them
 *  (each grown so the canopy keeps its cover: see TREE_VS). */
const THIN_MIN = 0.2;
/** Share of the rank order over which one thinned tree shrinks away (wide: gradual, no popping). */
const THIN_RAMP = 0.1;
/** Seconds a new tile takes to rise in. */
const FADE_S = 1.0;
// At close range both vertex shaders reach full size halfway through the fade.
const FULL_SIZE = 0.5;
/** Shown below DETAIL_MAX camera distance (settling into the ground photo over the last DETAIL_FADE m). */
export { DETAIL_MAX };
const DETAIL_FADE = 2000;
/** Buildings and trees draw before the ground (renderOrder 0), so the ground's
 *  costly shader skips the pixels they cover (#54). three sorts opaque draws by
 *  material id before depth, which put every ground level first. */
const OCCLUDER_ORDER = -1;
const D = Math.PI / 180;

const tileX = (lon: number) => Math.floor(((lon + 180) / 360) * 2 ** Z);
const tileY = (lat: number) => Math.floor(((1 - Math.log(Math.tan(lat * D) + 1 / Math.cos(lat * D)) / Math.PI) / 2) * 2 ** Z);
const lonOf = (x: number) => (x / 2 ** Z) * 360 - 180;
const latOf = (y: number) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** Z))) / D;

// A few workers build tiles side by side (each tile is ~0.2-3 s of decoding,
// masking and meshing: one alone left a city queued for most of a minute);
// each new build goes to the one with the least in hand. In place where
// workers aren't available.
const POOL = Math.max(1, Math.min(lowMemory ? 2 : 3, Math.floor((typeof navigator !== 'undefined' ? navigator.hardwareConcurrency ?? 4 : 4) / 3)));
let pool: Array<{ w: Worker; busy: number }> | null | undefined;
let nextId = 0;
const waiting = new Map<number, { ok: (o: BuildOutput) => void; fail: (e: Error) => void; slot: { busy: number } }>();
function buildOffThread(input: BuildInput): Promise<BuildOutput> {
  if (pool === undefined) {
    try {
      pool = Array.from({ length: POOL }, () => {
        const slot = { w: new Worker(new URL('./detailWorker.ts', import.meta.url), { type: 'module' }), busy: 0 };
        slot.w.onmessage = (e: MessageEvent<{ id: number; out?: BuildOutput; error?: string }>) => {
          const w = waiting.get(e.data.id);
          waiting.delete(e.data.id);
          if (w) w.slot.busy--;
          if (e.data.out) w?.ok(e.data.out); else w?.fail(new Error(e.data.error));
        };
        // A worker that dies (or fails to load) fails its builds, which retry, instead of leaving them waiting for good.
        const dead = (e: Event) => {
          for (const [id, w] of waiting) if (w.slot === slot) { waiting.delete(id); slot.busy--; w.fail(new Error('detail worker: ' + ((e as ErrorEvent).message || e.type))); }
        };
        slot.w.onerror = dead;
        slot.w.onmessageerror = dead;
        return slot;
      });
    } catch { pool = null; }
  }
  if (!pool) return Promise.all([input.roofJpg, input.atlasJpg].map((b) => (b ? decodeImage(b).catch(() => null) : null))).then(([roofImg, atlasImg]) => buildTile({ ...input, roofJpg: null, atlasJpg: null, roofImg, atlasImg }));
  const id = nextId++;
  const slot = pool.reduce((a, b) => (b.busy < a.busy ? b : a));
  slot.busy++;
  return new Promise((ok, fail) => { waiting.set(id, { ok, fail, slot }); slot.w.postMessage({ id, input }, [input.roofJpg, input.atlasJpg].filter((b): b is ArrayBuffer => !!b)); });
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
/** A download that failed for now (network, timeout, a busy server): retried later, never remembered as "nothing here". */
class Transient extends Error {}
/** The image, or null when the server says there is none (a 4xx, or not an image: outside coverage). */
const imageOrNull = (url: string, ms: number, px: number) =>
  fetch(url, { signal: AbortSignal.timeout(ms) }).then(async (r) => {
    if (r.status >= 500 || r.status === 429) throw new Transient(`${r.status} ${url}`);
    if (!r.ok || !r.headers.get('content-type')?.includes('image')) return null;
    const buf = await r.arrayBuffer();
    return buf.byteLength >= minPhotoBytes(px, px) ? buf : null;
  });
/** How long a tile waits for its aerial photos before building without them (they're added when they land). */
const PHOTO_WAIT_MS = 900;
/** ...or this long, when it won't come that soon (one in the browser's cache still makes it). */
const PHOTO_GRACE_MS = 40;
/** First retry of a failed download (doubling each time, to RETRY_MAX_MS). */
const RETRY_MS = 8000;
const RETRY_MAX_MS = 300_000;
type Kind = 'osm' | 'overture' | 'canopy' | 'photo' | 'naip';
/** What a tile can be built without and fill in later: a download, or the ground under part of it. */
type Missing = Kind | 'ground';
/** v once p settles within ms; undefined if it hasn't by then, null if it failed. */
const within = <T>(p: Promise<T> | null, ms: number): Promise<T | null | undefined> =>
  p ? Promise.race([p.catch(() => null), new Promise<undefined>((r) => setTimeout(r, ms))]) : Promise.resolve(null);

// Positions are (x, height above the ground, z) in metres from the tile's
// north-west corner. The base is the drawn ground (ground map) at aAnchor,
// the footprint's lowest corner when built; aGround is that height as it was
// then, used where the map doesn't reach.
const BUILDING_VS = /* glsl */ `${COMMON}${GROUND_MAP_GLSL}
in vec3 position;
in vec3 normal;
in vec3 color;
in vec2 facade;
in vec4 aStyle;
flat out vec4 vStyle;
in float aGround;
in vec2 aAnchor;
in float aSize;
in vec2 aRoofUv;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform vec2 uFadeR;
uniform float uFade;
uniform vec2 uQ; // position, facade: shorts to metres (1 when floats)
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
out vec2 vFacade;
out vec2 vRoofUv;
flat out float vLook;
flat out float vSeed;
void main() {
  vRoofUv = aRoofUv;
  vec4 a = modelMatrix * vec4(aAnchor.x, 0.0, aAnchor.y, 1.0);
  // Tiles straddle the fade radius. Reject whole footprints before the
  // four ground-map reads per vertex (also in both shadow passes).
  float r = length(a.xz - uEye.xz), rw = uFadeR.y - uFadeR.x;
  if (r >= uFadeR.y) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vSeed = hash(aAnchor * 0.731 + 17.3); // one per building (its anchor corner)
  float g = mapGround(a.xz, aGround);
  // No dither anywhere: a building going away settles into the ground (its
  // walls sink, its roof, coloured from the aerial photo, lands on the photo
  // of itself), so far off it becomes the imagery's own blur. Under ~1.5 px
  // across, past the loaded block's edge (by distance, not tile by tile), or
  // as the whole layer hands over to the photo (uFade, also the rise of a
  // newly arrived tile); each time after easing into the photo's look.
  float dist = max(1.0, length(vec3(a.x, g * uExag, a.z) - uEye));
  float px = abs(aSize) / (uPixelAngle * dist);
  // First it takes on the photo's look (vLook → 0: see FAR_LOOK), then it goes.
  vLook = smoothstep(2.0, 7.0, px) * (1.0 - smoothstep(uFadeR.x - rw, uFadeR.x, r)) * smoothstep(0.5, 1.0, uFade);
  float keep = smoothstep(0.6, 1.6, px);
  keep *= 1.0 - smoothstep(uFadeR.x, uFadeR.y, r);
  keep *= smoothstep(0.0, ${FULL_SIZE.toFixed(1)}, uFade);
  if (aSize < 0.0) { keep = step(0.02, keep); vLook = 1.0; } // bridges: shown or not (their decks have their own heights)
  if (keep <= 0.02) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  keep = keep * keep * (3.0 - 2.0 * keep);
  vec3 P = position * uQ.x;
  vec4 w = modelMatrix * vec4(P.x, 0.0, P.z, 1.0);
  // Bridges (aSize < 0): each vertex at its own deck height, never under the drawn ground.
  if (aSize < 0.0) g = max(aGround, mapGround(w.xz, -1.0e4) + 0.25);
  w.y = g * uExag + P.y * (aSize < 0.0 ? 1.0 : keep);
  vec2 d = w.xz - uEye.xz;
  w.y -= dot(d, d) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vN = normal;
  vCol = color;
  vStyle = aStyle;
  vFacade = facade * uQ.y;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// FAR_LOOK: how the ground photo shows a thing: its photo colour (linear here,
// raw sRGB in the terrain shader, which does no conversion) under the
// terrain's light for flat ground (shaders.ts). Buildings and trees ease into
// this before they sink or shrink away, so going doesn't show: the far city
// reads as the photo instead of thinning out from green and grey 3D to flat.
const LIT = /* glsl */ `
vec3 farLook(vec3 linearAlbedo) {
  vec3 light = uAmbient * 1.1 + uSunColor * max(uSun.y, 0.0) * 0.95;
  return pow(max(linearAlbedo, vec3(0.0)), vec3(1.0 / 2.2)) * light * 1.1;
}
vec3 litColor(vec3 albedo, vec3 n, float sh) {
  float lambert = max(dot(n, uSun), 0.0) * sh;
  vec3 light = uAmbient * (0.65 + 0.45 * (0.5 + 0.5 * n.y)) * 0.8 + uSunColor * lambert * 0.95;
  return albedo * light * 1.1;
}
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
flat in vec4 vStyle;
in vec2 vRoofUv;
flat in float vLook;
flat in float vSeed;
uniform float uLit;
uniform sampler2D uRoofTex;
uniform float uRoofOn;
out highp vec4 fragColor;
${LIT}
void main() {
  // (No discard: these opaque shaders keep the GPU's early depth test.)
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 albedo = vCol;
  vec3 far = vCol;
  vec2 footprint = max(fwidth(vFacade), vec2(0.0001));
  // Roofs (faces looking up) show the aerial photo of themselves (roofAtlas.ts),
  // with the photo's colour cast pulled towards grey as for roof colours; red tile kept.
  if (uRoofOn > 0.5 && vRoofUv.x >= 0.0 && n.y > 0.45) {
    far = texture(uRoofTex, vRoofUv).rgb;
    vec3 ph = far * 1.25;
    float L = dot(ph, vec3(0.2126, 0.7152, 0.0722));
    if (!(ph.r > ph.g * 1.35 && ph.r > ph.b * 1.5)) ph = mix(vec3(L), ph, 0.7);
    albedo = ph;
  }
  // At the far end of the fade only the photo and night lights remain.
  if (vLook == 0.0 && uNight <= 0.01) {
    fragColor = vec4(aerialPerspective(farLook(far), vPos, 0.0), 1.0);
    return;
  }
  // Back-lit walls can still reflect the sun through their glazing.
  float sh = vFacade.x >= 0.0 || dot(n, uSun) > 0.0 ? sunShadow(vPos, n) : 1.0;
  vec3 glowC = vec3(0.0);
  vec3 spec = vec3(0.0);
  vec3 room = vec3(0.0); // what shows through a window near the eye, and how much of the pixel it is
  float roomK = 0.0;
  float day = smoothstep(-0.08, 0.04, uSunDisc.y);
  float wet = uRain * day;
  albedo *= 1.0 - wet * (0.09 + 0.18 * max(n.y, 0.0));
  if (wet > 0.0 && n.y > 0.45) {
    // The smoother water film on a roof reflects more sky at grazing angles.
    vec3 V = normalize(uEye - vPos);
    vec3 R = reflect(-V, n);
    float grazing = 1.0 - clamp(dot(n, V), 0.0, 1.0);
    vec3 sky = mix(uHorizon, uZenith, sqrt(max(R.y, 0.0)));
    spec = wet * n.y * sky * (0.05 + 0.34 * grazing * grazing * grazing);
  }
  // Use metre coordinates for both glazing and fine material detail.
  // Derivatives must be evaluated before the wall/roof and floor branches.
  float kind = vStyle.x;
  float surface = vStyle.y;
  bool curtain = surface == 3.0;
  bool masonry = kind == 2.0 && (surface == 1.0 || surface == 6.0 || (surface == 0.0 && vSeed < 0.28));
  // No material mapped: what a building of its kind is most often faced with.
  if (surface == 0.0 && vFacade.x >= 0.0) {
    float pick = fract(vSeed * 23.7);
    surface = kind == 0.0 ? (pick < 0.55 ? 7.0 : 5.0) : kind == 4.0 ? 4.0 : masonry ? 6.0
      : kind == 2.0 ? 2.0 : pick < 0.3 ? 1.0 : 5.0;
  }
  float fine = max(footprint.x, footprint.y); // metres per pixel on the wall
  float floorH = max(2.5, vStyle.z * 0.1);
  float bay = curtain ? 1.65 : kind == 0.0 ? 4.4 : kind == 4.0 ? 6.0 : kind == 2.0 ? 2.4 : 3.2;
  vec2 cell = vFacade / vec2(bay, floorH);
  vec2 px = footprint / vec2(bay, floorH);
  if (vFacade.x >= 0.0) {
    // Contact shadow at the foundation, including exposed downhill walls.
    albedo *= 0.65 + 0.35 * smoothstep(0.0, 3.0, vFacade.y);
    if (surface != 0.0 && surface != 3.0 && max(footprint.x, footprint.y) < 0.6) {
      bool brick = surface == 1.0;
      bool siding = surface == 7.0 || surface == 4.0;
      vec2 repeatM = brick ? vec2(0.24, 0.085) : siding ? vec2(4.0, 0.19)
        : surface == 6.0 ? vec2(0.68, 0.33) : vec2(3.2, floorH);
      vec2 p = vFacade / repeatM;
      if (brick || surface == 6.0) p.x += 0.5 * mod(floor(p.y), 2.0);
      vec2 width = footprint / repeatM;
      vec2 line = abs(fract(p + 0.5) - 0.5);
      vec2 joint = (1.0 - smoothstep(vec2(0.0), width + 0.012 / repeatM, line))
        * (1.0 - smoothstep(vec2(0.08), vec2(0.48), width));
      float seam = max(joint.y, siding ? 0.0 : joint.x);
      float fade = 1.0 - smoothstep(0.25, 0.6, max(footprint.x, footprint.y));
      if (surface == 5.0) albedo *= 1.0 + (hash(floor(vFacade * 8.0)) - 0.5) * 0.06 * (1.0 - smoothstep(0.02, 0.1, max(footprint.x, footprint.y)));
      else albedo *= 1.0 + (brick ? 0.22 : -0.18) * seam * fade;
      // No two bricks or blocks quite alike; boards in shade under each lap.
      if (brick || surface == 6.0) albedo *= 1.0 + (hash(floor(p) + vSeed) - 0.5) * 0.34 * (1.0 - seam) * (1.0 - smoothstep(0.12, 0.5, width.y));
      if (siding) albedo *= 1.0 - 0.2 * smoothstep(0.72, 1.0, fract(p.y)) * (1.0 - smoothstep(0.1, 0.5, width.y));
    }
    if (fine < 0.5 && !curtain) {
      // Weather: blotches, streaks run down from above, splashes at the foot.
      float k = 1.0 - smoothstep(0.15, 0.5, fine);
      float blotch = vnoise(vFacade * 0.7 + vSeed * 50.0) - 0.5;
      float streak = vnoise(vec2(vFacade.x * 3.2 + vSeed * 90.0, vFacade.y * 0.16)) - 0.5;
      albedo *= 1.0 + k * (0.1 * blotch + 0.11 * streak);
      albedo *= 1.0 - 0.18 * k * smoothstep(0.9, 0.1, vFacade.y + blotch * 0.6);
      if (fine < 0.02) albedo *= 1.0 + 0.16 * (vnoise(vFacade * 70.0) - 0.5) * (1.0 - smoothstep(0.006, 0.02, fine));
    }
  } else if (n.y > 0.45) {
    // Roofs up close, where a pixel of the photo covers metres of screen.
    float px = uPixelAngle * length(uEye - vPos) / max(0.25, dot(n, normalize(uEye - vPos)));
    if (px < 0.3) {
      float k = 1.0 - smoothstep(0.1, 0.3, px);
      vec2 at = vPos.xz;
      albedo *= 1.0 + 0.14 * k * (vnoise(at * 1.9) - 0.5);
      if (px < 0.05) albedo *= 1.0 + 0.3 * (vnoise(at * 24.0) - 0.5) * (1.0 - smoothstep(0.012, 0.05, px));
      if (n.y < 0.985 && vRoofUv.x >= 0.0) {
        // Shingles or tiles in courses, each lapping the one below, half a tab along from it.
        vec2 fall = normalize(n.xz);
        float up = dot(vPos.xz, fall) / n.y, side = dot(vPos.xz, vec2(-fall.y, fall.x));
        bool clay = albedo.r > albedo.g * 1.35 && albedo.r > albedo.b * 1.5;
        vec2 tab = clay ? vec2(0.24, 0.34) : vec2(0.3, 0.17);
        vec2 q = vec2(side, up) / tab;
        q.x += 0.5 * mod(floor(q.y), 2.0);
        float lap = 1.0 - smoothstep(0.12, 0.45, px / tab.y), split = 1.0 - smoothstep(0.08, 0.35, px / tab.x);
        albedo *= 1.0 - (clay ? 0.42 : 0.3) * lap * smoothstep(0.7, 1.0, fract(q.y));
        albedo *= 1.0 + 0.24 * split * (hash(floor(q)) - 0.5);
        if (clay) albedo *= 1.0 + 0.4 * split * (sin(fract(q.x) * 3.14159) - 0.64);
        else albedo *= 1.0 - 0.35 * split * (1.0 - smoothstep(0.02, 0.05 + px / tab.x, min(fract(q.x), 1.0 - fract(q.x))));
      }
    }
  }
  if (vFacade.x >= 0.0) {
  }
  if (vFacade.x >= 0.0 && cell.y >= 0.0 && (kind != 0.0 || cell.y < 2.0)) {
    vec2 f = fract(cell);
    vec2 pane = vec2(0.56, 0.55);
    float centre = 0.55;
    bool opaqueDoor = false;
    bool balcony = kind == 1.0 && !curtain && cell.y >= 1.0 && vSeed > 0.48;
    if (curtain) {
      pane = vec2(0.95, 0.89);
      centre = 0.52;
    } else if (kind == 0.0) {
      pane = vec2(0.32, 0.44);
      if (cell.y < 1.0 && floor(cell.x) == 1.0) {
        opaqueDoor = true;
        pane = vec2(0.24, 0.68);
        centre = 0.34;
      }
    } else if (kind == 4.0) {
      // Loading bays at street level, narrow clerestories above.
      bool loading = cell.y < 1.0 && mod(floor(cell.x), 3.0) == 1.0;
      opaqueDoor = loading;
      pane = loading ? vec2(0.62, 0.74) : vec2(0.68, 0.14);
      centre = loading ? 0.37 : 0.8;
    } else if (kind == 3.0 && cell.y < 1.0) {
      pane = vec2(0.92, 0.72);
      centre = 0.42;
    } else if (balcony) {
      pane = vec2(0.76, 0.78);
      centre = 0.48;
    } else if (kind == 2.0) {
      pane = masonry ? vec2(0.61, 0.72) : vec2(0.94, 0.64);
    }
    vec2 edge = pane * 0.5 - abs(f - vec2(0.5, centre));
    // Average each axis independently. At a grazing angle the panes
    // merge horizontally long before the floors merge vertically.
    vec2 resolved = 1.0 - smoothstep(vec2(0.20), vec2(0.58), px);
    vec2 coverage = mix(pane, clamp(edge / px + 0.5, 0.0, 1.0), resolved);
    if (kind == 1.0 || (kind == 3.0 && cell.y < 1.0)) {
      float band = 1.0 - smoothstep(0.04, 0.08 + px.y, abs(f.y - 0.9));
      albedo *= 1.0 - 0.28 * band * resolved.y;
    }
    // Continuous piers and recessed spandrels on masonry office towers.
    if (masonry) {
      float pier = 1.0 - smoothstep(0.09, 0.14 + px.x, abs(f.x - 0.5) - 0.30);
      albedo *= 1.0 + resolved.x * (0.12 - 0.32 * pier);
    }
    float win = coverage.x * coverage.y;
    // Up close the glass stands back in the wall, and there's a room behind it.
    float near = 1.0 - smoothstep(0.035, 0.09, fine);
    vec2 size = vec2(bay, floorH), glassAt = vFacade;
    vec3 ray = normalize(vPos - uEye);
    vec2 slant = vec2(0.0);
    vec3 way = normalize(cross(vec3(0.0, 1.0, 0.0), normalize(vN) + vec3(1e-5, 0.0, 0.0))); // along the facade
    if (near > 0.0) {
      slant = clamp(vec2(dot(ray, way), ray.y) / max(dot(ray, -n), 0.05), -6.0, 6.0); // metres sideways per metre in
      glassAt += slant * (curtain ? 0.02 : opaqueDoor ? 0.1 : 0.14);
    }
    vec2 backEdge = (pane * 0.5 - abs(glassAt / size - floor(cell) - vec2(0.5, centre))) * size; // metres inside the opening, at the glass
    float behind = clamp(min(backEdge.x, backEdge.y) / max(fine, 0.001) + 0.5, 0.0, 1.0);
    if (near > 0.0 && !curtain) {
      vec2 o = -edge * size; // metres outside the opening
      float e = max(fine, 0.004);
      if (kind == 0.0 || kind == 1.0 || kind == 5.0) {
        // Painted trim round it, and a sill that sticks out with its shadow below.
        float trim = clamp((0.09 - max(o.x, o.y)) / e + 0.5, 0.0, 1.0) * (1.0 - win);
        albedo = mix(albedo, vec3(0.62, 0.61, 0.58), trim * near * (surface == 1.0 ? 0.45 : 0.8));
      }
      if (!opaqueDoor && kind != 4.0 && !(kind == 3.0 && cell.y < 1.0)) {
        float below = (centre - pane.y * 0.5 - f.y) * floorH, across_ = step(o.x, 0.12);
        float sill = across_ * clamp((0.045 - abs(below - 0.045)) / e + 0.5, 0.0, 1.0);
        albedo = mix(albedo, vec3(0.56, 0.55, 0.52), sill * near * 0.85);
        albedo *= 1.0 - 0.45 * near * across_ * smoothstep(0.24, 0.09, below) * step(0.09, below);
      }
      if (kind == 3.0 && cell.y < 1.0) {
        // Shop signs: a painted board over every two or three bays.
        float shop = floor(cell.x / 2.0), hs = hash(vec2(shop, vSeed * 53.0));
        vec3 board = 0.06 + 0.5 * pow(0.5 + 0.5 * cos(6.283 * (hs * 3.0 + vec3(0.0, 0.33, 0.67))), vec3(2.0));
        float in_ = clamp((0.075 - abs(f.y - 0.885)) * floorH / e + 0.5, 0.0, 1.0) * clamp((abs(fract(cell.x / 2.0 + 0.5) - 0.5) * 2.0 * bay - 0.15) / e + 0.5, 0.0, 1.0);
        albedo = mix(albedo, board, in_ * near);
        glowC += board * in_ * near * uNight * step(0.3, hs) * 0.8;
      }
    }
    if (opaqueDoor) {
      if (near > 0.0) {
        // A panelled front door, or a roller shutter in slats, set back in its frame.
        vec2 q = (glassAt / size - floor(cell) - vec2(0.5, centre)) / pane + 0.5;
        float hd = fract(vSeed * 41.3), e = max(fine, 0.003);
        vec3 leaf;
        if (kind == 4.0) leaf = vec3(0.42, 0.43, 0.44) * (0.82 + 0.18 * smoothstep(0.0, 0.5, fract(glassAt.y / 0.11)));
        else {
          leaf = hd < 0.25 ? vec3(0.28, 0.03, 0.03) : hd < 0.45 ? vec3(0.03, 0.08, 0.16) : hd < 0.6 ? vec3(0.03, 0.12, 0.08) : hd < 0.8 ? vec3(0.17, 0.08, 0.04) : vec3(0.55);
          vec2 pq = abs(fract(q * vec2(2.0, 3.0)) - 0.5);
          float inset = max(pq.x, pq.y);
          leaf *= 1.0 - 0.35 * smoothstep(0.33, 0.36, inset) * (1.0 - smoothstep(0.38, 0.41, inset));
          vec2 knob = (q - vec2(0.88, 0.45)) * pane * size;
          leaf = mix(leaf, vec3(0.6, 0.48, 0.2), clamp((0.035 - length(knob)) / e + 0.5, 0.0, 1.0));
        }
        leaf = mix(albedo * 0.45, leaf, behind); // the reveal
        albedo = mix(albedo * (1.0 - 0.52 * win * resolved.x), mix(albedo, leaf, win), near);
      } else albedo *= 1.0 - 0.52 * win * resolved.x;
      win = 0.0;
    }
    if (near > 0.0 && win > 0.0) {
      vec3 reveal = albedo * (glassAt.y < vFacade.y ? 0.75 : 0.4); // looking down on the sill, or up at the head
      // The room: a box behind the pane, its walls found by the ray through the glass.
      vec2 id = floor(cell);
      float depth = kind == 3.0 && cell.y < 1.0 ? 7.0 : 4.2;
      vec2 p = glassAt - id * size; // metres in the room's front plane
      vec2 wallT = mix((size - p) / max(slant, vec2(1e-4)), -p / min(slant, vec2(-1e-4)), lessThan(slant, vec2(0.0)));
      float t = min(depth, min(wallT.x, wallT.y));
      vec2 hit = p + slant * t;
      float hr = hash(id * 1.31 + vSeed * 57.0), hr2 = hash(id * 2.17 + vSeed * 23.0);
      vec3 paint = mix(vec3(0.62, 0.58, 0.5), vec3(0.45, 0.52, 0.56), step(0.6, hr)) * (0.75 + 0.35 * hr2);
      if (t == wallT.y) paint = slant.y < 0.0 ? mix(vec3(0.24, 0.15, 0.09), vec3(0.3, 0.3, 0.31), step(1.5, kind)) : vec3(0.72);
      else if (t >= depth) {
        // The back wall: a doorway or a picture, and something standing in front of it.
        vec2 q = hit / size;
        vec2 pic = abs(q - vec2(0.3 + 0.4 * hr2, 0.56)) - vec2(0.13, 0.12);
        paint = mix(paint, vec3(hr, hr2, 0.4) * 0.5, step(max(pic.x, pic.y), 0.0) * step(0.35, hr2));
        paint *= 1.0 - 0.7 * step(q.y, 0.18 + 0.2 * hr) * step(abs(q.x - hr2), 0.28);
      }
      paint *= 0.45 + 0.55 * smoothstep(0.0, 0.5, min(min(hit.x, size.x - hit.x), min(hit.y, size.y - hit.y)) + (t >= depth ? 0.0 : 0.3));
      // Daylight falls off into the room; at night its own lamp fills it.
      float share = uLit * mix(0.3, 1.7, fract(vSeed * 7.13)) * step(0.15, fract(vSeed * 3.71));
      float roomW = 1.0 + floor(fract(vSeed * 5.31) * 3.0);
      vec2 lampRoom = vec2(floor(id.x / roomW), id.y);
      float on = step(hash(lampRoom + vSeed * 91.7), share), h2 = hash(lampRoom * 1.37 + vSeed * 13.1);
      vec3 lampC = mix(vec3(1.0, 0.72, 0.4), vec3(0.85, 0.9, 1.0), step(0.75, h2)) * (0.8 + 0.7 * fract(h2 * 9.7));
      // (Shops keep theirs on all day.)
      float lamp = max(on * uNight * 1.7, kind == 3.0 && cell.y < 1.0 ? 0.55 : 0.12 * on);
      vec3 inside = paint * (uAmbient * 1.25 * exp(-0.3 * t) + lampC * lamp);
      // Curtains drawn part of the way across, in homes.
      if (kind < 2.0) {
        float side = abs(p.x / size.x - 0.5) / pane.x * 2.0, open_ = 0.35 + 0.65 * hr;
        float cloth = clamp((side - open_) * pane.x * size.x * 0.5 / max(fine, 0.004) + 0.5, 0.0, 1.0);
        inside = mix(inside, vec3(0.6, 0.56, 0.5) * (0.8 + 0.2 * sin(p.x * 60.0) * (1.0 - smoothstep(0.01, 0.04, fine))) * (uAmbient * 0.5 + lampC * on * uNight * 0.55), cloth);
      }
      // Frame, glazing bars, and the sky (or the street) in the glass.
      float e = max(fine, 0.003), frameW = curtain ? 0.03 : 0.055;
      vec2 mid = abs(glassAt / size - id - vec2(0.5, centre)) * size;
      float bars = kind == 4.0 ? 1.0 : clamp((mid.x - 0.02) / e + 0.5, 0.0, 1.0);
      if (kind < 2.0) bars *= clamp((mid.y - 0.022) / e + 0.5, 0.0, 1.0);
      float clear_ = clamp((min(backEdge.x, backEdge.y) - frameW) / e + 0.5, 0.0, 1.0) * bars;
      vec3 V = -ray, R = reflect(ray, n);
      float g = 1.0 - clamp(dot(n, V), 0.0, 1.0), k = (curtain ? 0.3 : 0.1) + 0.75 * g * g * g * g * g;
      vec3 sky = mix(uHorizon, uZenith, sqrt(max(R.y, 0.0)));
      // The buildings and trees across the street, as a dark uneven skyline.
      float skyline = 0.06 + 0.16 * vnoise(vec2(atan(R.z, R.x) * 9.0, 7.0)) + 0.08 * vnoise(vec2(atan(R.z, R.x) * 31.0, 2.0));
      vec3 env = mix(uAmbient * 0.3, sky, smoothstep(skyline - 0.02, skyline + 0.03, R.y));
      env += uSunColor * pow(max(dot(R, uSunDisc), 0.0), 600.0) * 6.0 * sh * day * (1.0 - uCloud);
      bool white = kind < 2.0 && fract(vSeed * 17.9) < 0.7;
      vec3 frame = litColor(white ? vec3(0.66, 0.65, 0.62) : vec3(0.07, 0.072, 0.08), n, sh) * 0.85;
      room = mix(frame, mix(inside, env, k), clear_);
      room = mix(litColor(reveal, n, sh * 0.35), room, behind);
      roomK = win * near;
    }
    float aa = min(resolved.x, resolved.y);
    albedo = mix(albedo, vec3(0.22, 0.27, 0.32), win * 0.75);
    // Curtain walls keep reflecting the sky even when individual bays merge.
    float reflection = curtain ? 1.0 : aa;
    if (day * reflection * win > 0.0) {
      // A narrow reveal around each pane. Fade before the frame breaks into dots.
      float close = 1.0 - smoothstep(0.04, 0.14, max(px.x, px.y));
      vec2 inset = clamp((edge - 0.025) / px + 0.5, 0.0, 1.0);
      // A subpixel bar covers at most its actual width in pixels.
      float mullion = min(0.024 / px.x, clamp((0.012 - abs(f.x - 0.5)) / px.x + 0.5, 0.0, 1.0));
      float glass = mix(win, inset.x * inset.y * (1.0 - mullion), close);
      albedo *= 1.0 - day * close * (win - glass) * 0.62;
      // Interior brightness is fixed to the room. Reflect the sky above
      // the horizon and a much dimmer street below it, without another pass.
      vec3 V = normalize(uEye - vPos);
      vec3 R = reflect(-V, n);
      float grazing = 1.0 - clamp(dot(n, V), 0.0, 1.0);
      float fresnel = grazing * grazing * grazing * grazing * grazing;
      float shade = hash(floor(cell) + vSeed * 91.7);
      // Roller blinds vary in height and vanish with the frame.
      float blindEdge = 0.72 - 0.32 * shade;
      float blur = max(0.02, px.y * 0.5);
      float blind = smoothstep(blindEdge - blur, blindEdge + blur, f.y) * close;
      vec3 sky = mix(uHorizon, uZenith, sqrt(max(R.y, 0.0)));
      vec3 env = mix(uAmbient * 0.4, sky, smoothstep(-0.12, 0.12, R.y));
      float glint = pow(max(dot(R, uSunDisc), 0.0), 128.0) * sh * (1.0 - uCloud);
      float k = glass * day * reflection;
      if (curtain) {
        shade = mix(0.5, shade, aa);
        vec3 tint = mix(vec3(0.53, 0.76, 0.90), vec3(0.83, 0.91, 0.96), vSeed);
        env *= tint * (1.65 + 0.18 * shade);
      }
      albedo = mix(albedo, vec3(0.06 + 0.09 * shade + 0.10 * blind * shade), k);
      spec = k * (env * (0.32 + 0.50 * fresnel) + uSunColor * glint * 0.65);
    }
    if (uNight > 0.01) {
      float share = uLit * mix(0.3, 1.7, fract(vSeed * 7.13)) * step(0.15, fract(vSeed * 3.71));
      float roomW = 1.0 + floor(fract(vSeed * 5.31) * 3.0);
      vec2 room = vec2(floor(floor(cell.x) / roomW), floor(cell.y));
      float h = hash(room + vSeed * 91.7);
      float on = step(h, share);
      float h2 = hash(room * 1.37 + vSeed * 13.1);
      vec3 tint = mix(vec3(1.0, 0.74, 0.42), vec3(0.85, 0.9, 1.0), step(0.75, h2)) * (0.55 + 0.6 * fract(h2 * 9.7));
      // Fade room-to-room variation before a pixel spans adjacent rooms.
      // Keep the floor pattern through the same coverage as daytime glass.
      vec3 average = vec3(0.925, 0.82, 0.71) * 0.85 * share;
      glowC = mix(average, tint * on, aa) * win * uNight * 0.9;
    }
    if (balcony) {
      // Recess shadow, slab edge and thin metal rail in front of glazing.
      float recess = smoothstep(0.25, 0.84, f.y) * resolved.y;
      float slab = 1.0 - smoothstep(0.026, 0.045 + px.y, abs(f.y - 0.065));
      float rail = 1.0 - smoothstep(0.005, 0.014 + px.y, abs(f.y - 0.37));
      float bars = 1.0 - smoothstep(0.035, 0.08 + px.x*8.0, abs(fract(f.x*8.0)-0.5));
      float metal = max(rail, bars * (1.0 - smoothstep(0.02, 0.12, px.x)) * step(f.y, 0.37));
      float mask = max(slab, metal) * resolved.y;
      albedo = mix(albedo * (1.0 - 0.42 * recess), vCol * mix(0.32, 1.18, slab), mask);
      spec *= 1.0 - mask;
      roomK *= 1.0 - mask;
      glowC *= 1.0 - mask;
    }
  }
  vec3 col = litColor(albedo, n, sh) + spec;
  col = mix(col, room, roomK);
  glowC *= 1.0 - roomK;
  if (vLook < 1.0) col = mix(farLook(far), col, vLook);
  fragColor = vec4(aerialPerspective(col + glowC, vPos, 0.0), 1.0);
}`;

// Streetlights (detailBuild.ts lampsOf): aLamp = (x, ground, z, code), code
// the pool radius (m), negative for sodium orange. Two meshes share it: a
// pool of light on the ground (a flat disc that follows the drawn ground,
// added on), and the lamp head, a dot at least ~2 px across, so streets
// still read as strings of lights from far off. Night only.
/** Past this (m) poles are gone (the heads stay). */
const POLE_FAR = 600;
/** A streetlight pole in its own frame (POLE_VS): x out from the road, the
 *  head at the origin. Pole (y below 7.45), then arm and housing above. */
function poleShape() {
  const parts = [
    [1.0, 0.16, 0, 7.44, 0.16], // pole: centre x, size x, y0, y1, size z
    [0.5, 1.0, 7.5, 7.58, 0.1], // arm
    [0.05, 0.5, 7.46, 7.62, 0.24], // housing
  ].map(([cx, sx, y0, y1, sz]) => new THREE.BoxGeometry(sx, y1 - y0, sz).translate(cx, (y0 + y1) / 2, 0));
  const pos: number[] = [], nor: number[] = [];
  for (const b of parts) {
    const nb = b.toNonIndexed();
    pos.push(...(nb.getAttribute('position').array as Float32Array));
    nor.push(...(nb.getAttribute('normal').array as Float32Array));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return g;
}

const LAMP_VS = /* glsl */ `${COMMON}${GROUND_MAP_GLSL}
in vec3 position;
in vec4 aLamp;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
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
    w = vec4(base.x, g * uExag + 7.3, base.z, 1.0); // under the housing (POLE_VS)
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
  w.y = mapGround(w.xz, g) * uExag;
  // Clear of the ground far off; close to, only just, or it lights the tyres and kerbs from above.
  float off = length(w.xyz - uEye);
  w.y += mix(0.06, 0.35, smoothstep(40.0, 150.0, off));
  vec2 d = w.xz - uEye.xz;
  w.y -= dot(d, d) / (2.0 * 6371000.0);
  vK = keep;
  vPos = w.xyz;
  w.xyz += (uEye - w.xyz) * min(0.12, (0.12 + 0.014 * off) / max(off, 0.1)); // as the road under it (roadSurface.ts)
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
// Streetlight poles: a grey pole set back from the road's edge (aArm, unit, from
// the road outward), an arm reaching back over the kerb and the lamp housing at
// its end, under the glowing head (LAMP_VS). Day and night. Kept at least ~1 px
// wide so they don't shimmer, and gone past a few hundred metres, where
// they're under a pixel anyway.
const POLE_VS = /* glsl */ `${COMMON}${GROUND_MAP_GLSL}
in vec3 position;
in vec3 normal;
in vec4 aLamp;
in vec2 aArm;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform vec2 uFadeR;
uniform float uFade;
out vec3 vPos;
out vec3 vN;
void main() {
  vec4 base = modelMatrix * vec4(aLamp.x, 0.0, aLamp.z, 1.0);
  float g = mapGround(base.xz, aLamp.y);
  float dist = max(1.0, length(vec3(base.x, g * uExag + 4.0, base.z) - uEye));
  float r = length(base.xz - uEye.xz);
  float keep = (1.0 - smoothstep(${(POLE_FAR * 0.6).toFixed(1)}, ${POLE_FAR.toFixed(1)}, dist)) * (1.0 - smoothstep(uFadeR.x, uFadeR.y, r)) * smoothstep(0.0, 0.5, uFade);
  if (keep <= 0.02) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  // Thin parts (|x|, |z| under 0.2 m) widened to ~1 px.
  float px = uPixelAngle * dist * 0.6;
  vec3 p = position;
  float wide = max(1.0, px / 0.07);
  p.z *= wide;
  if (p.y < 7.45) p.x = 1.0 + (p.x - 1.0) * wide; // the pole (the arm's length stays)
  else p.y = 7.54 + (p.y - 7.54) * wide;
  p.y *= keep;
  vec2 u = aArm, v = vec2(-aArm.y, aArm.x);
  vec2 xz = u * p.x + v * p.z;
  vec4 w = modelMatrix * vec4(aLamp.x + xz.x, g * uExag + p.y, aLamp.z + xz.y, 1.0);
  vec2 d = w.xz - uEye.xz;
  w.y -= dot(d, d) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vN = vec3(u * normal.x + v * normal.z, normal.y).xzy;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const POLE_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
out highp vec4 fragColor;
${LIT}
void main() {
  vec3 col = litColor(vec3(0.22, 0.23, 0.24), normalize(vN), 1.0);
  fragColor = vec4(aerialPerspective(col, vPos, 0.0), 1.0);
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
// aRank, a random order) is kept, each grown by 1/sqrt(share) so the canopy's
// cover stays the same (up to 1.6×); a tree leaving shrinks away (no dither), as
// does one under ~1.5 px across (after taking on the photo's look: FAR_LOOK),
// and a newly arrived tile's trees grow in.
const TREE_VS = /* glsl */ `${COMMON}${GROUND_MAP_GLSL}${NEAR_TREES_GLSL}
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
uniform float uThinD;
uniform vec2 uFadeR;
uniform float uLevel;
uniform float uRise;
uniform float uFade;
out vec3 vPos;
out vec3 vN;
flat out vec3 vCol;
flat out vec3 vFar;
out vec4 vCrown;
flat out float vLook;
void main() {
  vec4 base = modelMatrix * vec4(aInst.x, 0.0, aInst.z, 1.0);
  // Horizontal distance is a lower bound on dist. A rank already
  // thinned out here cannot survive after the ground-map lookup.
  float r = length(base.xz - uEye.xz), rw = uFadeR.y - uFadeR.x;
  if (r >= uFadeR.y || (aRank >= ${THIN_MIN.toFixed(2)} && aRank * r >= uThinD)) {
    gl_Position = vec4(0.0, 0.0, -2.0, 1.0);
    return;
  }
  float g = mapGround(base.xz, aInst.y);
  // Raised sea (what-if): trees it covers are gone.
  if (uRise > 0.0 && g < uLevel) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  float dist = max(1.0, length(vec3(base.x, g * uExag, base.z) - uEye));
  float share = clamp(uThinD / dist, ${THIN_MIN.toFixed(2)}, 1.0);
  // Capped: past it thinning wins over cover (huge crowns read as blobs over roads and roofs).
  float grow = min(1.6, inversesqrt(share));
  float keep = clamp((share - aRank) / ${THIN_RAMP.toFixed(2)}, 0.0, 1.0);
  float px = aInst.w * aShape.z * 0.7 * grow / (uPixelAngle * dist);
  // Keep distant trees close to the photo. Near the eye, bring shading
  // in as the crown grows so full-size trees never appear as flat cutouts.
  vLook = smoothstep(2.0, 7.0, px) * (1.0 - smoothstep(uFadeR.x - rw, uFadeR.x, r)) * smoothstep(0.10, 0.65, uFade);
  keep *= smoothstep(0.6, 1.6, px);
  keep *= 1.0 - smoothstep(uFadeR.x, uFadeR.y, r);
  keep *= smoothstep(0.0, ${FULL_SIZE.toFixed(1)}, uFade);
  if (keep <= 0.02) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  keep = keep * keep * (3.0 - 2.0 * keep);
  mat2 rot = mat2(aShape.x, aShape.y, -aShape.y, aShape.x);
  // Shrinking away: the whole tree, evenly (squashing only its height left pale,
  // wrongly lit discs lying over the ground and roads).
  // Beside the car a detailed tree takes this one's place (nearTrees.ts).
  vec4 own = uReflPass > 0.5 || uFade < 1.0 ? vec4(position, 1.0) : giveWay(position, color.r, dist);
  if (own.w < 0.5) { gl_Position = vec4(0.0, 0.0, -2.0, 1.0); return; }
  vec3 p = own.xyz * vec3(aShape.z * aInst.w, aInst.w, aShape.z * aInst.w) * (grow * keep);
  p.xz = rot * p.xz;
  vec3 n = normal;
  n.xz = rot * n.xz;
  vec4 w = modelMatrix * vec4(aInst.x + p.x, g * uExag + p.y - 0.5, aInst.z + p.z, 1.0);
  vec2 d = w.xz - uEye.xz;
  w.y -= dot(d, d) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vN = n;
  vCol = color * (uNearTrees.y > 0.0 ? treeTint(aTint) : aTint);
  // Local metres keep the foliage fixed while the tile origin moves.
  // The crown vertices are white before tinting, the trunk is brown.
  vCrown = vec4(position * aInst.w + aRank * 37.0, color.r);
  vFar = aTint / ${TREE_GAIN.toFixed(2)}; // the canopy's photo colour (detailBuild.ts)
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const TREE_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
flat in vec3 vCol;
flat in vec3 vFar;
in vec4 vCrown;
flat in float vLook;
out highp vec4 fragColor;
${LIT}
// Interpolate between horizontal slices so the pattern doesn't stretch
// into stripes on the sides of the crown.
float foliage(vec3 p) {
  vec2 shift = vec2(19.7, 31.3);
  vec2 q = p.xz + floor(p.y) * shift;
  return mix(vnoise(q), vnoise(q + shift), smoothstep(0.0, 1.0, fract(p.y))) - 0.5;
}
void main() {
  if (vLook == 0.0) {
    fragColor = vec4(aerialPerspective(farLook(vFar) * rainDarkening(1.0), vPos, 0.0), 1.0);
    return;
  }
  vec3 nt = normalize(vN);
  // Both diffuse and wet highlights multiply shadow by the cosine.
  float sh = dot(nt, uSun) > 0.0 ? sunShadow(vPos, nt) : 1.0;
  vec3 nearCol = litColor(vCol, nt, sh);
  float px = length(uEye - vPos) * uPixelAngle;
  if (vCrown.w > 0.5 && px < 0.48 && uReflPass < 0.5) {
    // Clusters of leaves and needles. Fade each scale before it sparkles.
    float fade = 1.0 - smoothstep(0.2, 0.48, px);
    float bunch = foliage(vCrown.xyz * vec3(1.25, 1.65, 1.25)) * fade;
    if (px < 0.10) bunch += foliage(vCrown.xyz * 6.0) * 0.8 * (1.0 - smoothstep(0.04, 0.10, px));
    nearCol *= 1.0 + 0.44 * bunch;
    // Broad highlights on the wet, exposed tops of clusters.
    float top = smoothstep(-0.15, 0.75, nt.y) * fade;
    nearCol += uRain * top * (0.055 + 0.06 * bunch) * (uAmbient + uSunColor * sh * max(dot(nt, uSun), 0.0));
  }
  if (vLook < 1.0) nearCol = mix(farLook(vFar), nearCol, vLook);
  fragColor = vec4(aerialPerspective(nearCol * rainDarkening(1.0), vPos, 0.0), 1.0);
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
  // Indexed: shared corners are shaded once (the GPU's vertex cache), about a
  // third of the vertex work for every one of the thousands of trees per tile.
  return mergeVertices(out, 1e-4);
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
  // Preserve all three tiers and lobes at distance. Share one index buffer
  // and one set of instance attributes across both levels of each tree.
  const stem = new THREE.CylinderGeometry(0.035, 0.055, 0.35, 3, 1, true).translate(0, 0.175, 0);
  const farTiers = mergeGeoms([
    new THREE.ConeGeometry(0.36, 0.5, 6, 1, true).translate(0, 0.45, 0),
    new THREE.ConeGeometry(0.28, 0.42, 6, 1, true).translate(0, 0.68, 0),
    new THREE.ConeGeometry(0.18, 0.34, 6, 1, true).translate(0, 0.88, 0),
  ]);
  const farLobes = mergeGeoms([
    new THREE.IcosahedronGeometry(0.35).scale(1, 0.8, 1).translate(0, 0.62, 0),
    new THREE.IcosahedronGeometry(0.22).translate(0.17, 0.55, 0.08),
    new THREE.IcosahedronGeometry(0.21).translate(-0.12, 0.6, -0.16),
  ]);
  return [tiers, lobes].map((crown, i) => {
    const full = mergeTree(trunk, crown);
    const shape = mergeGeometries([full, mergeTree(stem, i ? farLobes : farTiers)]);
    shape.userData.fullIndices = full.index!.count;
    return shape;
  });
})());

const NO_MAP = { uGround: { value: null }, uGOn: { value: 0 }, uGSize: { value: 2 } };

type Tile = {
  group: THREE.Group;
  /** the buildings' mesh, and a hash of its shape (detailBuild Buildings.shape) */
  bldg?: { mesh: THREE.Mesh; shape: number };
  /** the ground grid it was built on, and at what exaggeration */
  ground?: Float32Array;
  bridgeSamples?: BuildOutput['bridgeSamples'];
  exag?: number;
  /** drivable roads (detailBuild.ts roadsOf), for the traffic layer */
  roads?: Float32Array | null;
  /** moored boats and floating pontoons (boats/placement.ts), for the boats layer */
  boats?: BuildOutput['boats'];
  /** what can be flown into (solids.ts) */
  solids?: Solids | null;
  /** its trees as built (the GPU's copies drop theirs), for the detailed ones near the car */
  planted?: ((Trees & { bounds: [number, number, number, number] }) | null)[];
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
  /** data it was built without (failed, or the photos not in yet): rebuilt when they arrive */
  missing: Missing[];
  /** built lite (far ring): big and tall buildings only */
  lite: boolean;
  /** its load timeline (stats.tiles) */
  log?: (typeof stats.tiles)[number];
};

export class Detail {
  private tiles = new Map<string, Tile>();
  private bufs = new Map<string, Promise<ArrayBuffer | null>>();
  private extra = new Map<string, Promise<ArrayBuffer | null>>();
  private canopy = new Map<string, Promise<Uint8Array | null>>();
  private photos = new Map<string, Promise<ArrayBuffer | null>>();
  private photosHi = new Map<string, Promise<ArrayBuffer | null>>();
  private byKind: Record<Kind, Map<string, Promise<unknown>>> = { osm: this.bufs, overture: this.extra, canopy: this.canopy, photo: this.photos, naip: this.photosHi };
  /** `kind:x/y` downloads that came in (data or a definite "none") */
  private ok = new Set<string>();
  /** when each download started (ms), and how long each kind has been taking lately */
  private started = new Map<string, number>();
  private latency: Partial<Record<Kind, number>> = {};
  /** failures in a row per `kind:x/y`, for the retry backoff */
  private fails = new Map<string, number>();
  /** a tile whose build failed waits until then (ms) before trying again */
  private retryAt = new Map<string, number>();
  private pending = new Set<string>();
  /** Built tiles waiting to go on screen: one a frame (nearest first), so a
   *  town arriving at once doesn't upload all its meshes and roof atlases in one frame. */
  private arrivals: Array<{ k: string; t: Tile; replace: boolean }> = [];
  private frame = 0;
  private last = 0;
  enabled = true;

  private disposed = false;
  private missing = 0;
  /** Trees of a replaced tile fading out while the new layout (placed from the photo) grows in. */
  private leaving: Array<{ k: string; t: Tile; f: number }> = [];
  /** Tiles wanted now and their ring (0 = the centre tile), for download priority. */
  private wantRing = new Map<string, number>();
  // Raw programs are shared by shader source. Keep one reference through
  // tile churn so the last tile leaving cannot evict a linked program.
  private readonly programs: THREE.RawShaderMaterial[];
  constructor(private scene: Scene, private url: Promise<string>) {
    // Start both passes while the first tiles download. Linking in commit()
    // can block the first reflection or shadow draw for an entire frame.
    const building = this.material(BUILDING_VS, BUILDING_FS, THREE.DoubleSide, this.buildR);
    const tree = this.material(TREE_VS, TREE_FS, THREE.FrontSide, this.treeR);
    this.programs = [
      building, tree, depthMaterial(building), depthMaterial(tree),
      this.material(POLE_VS, POLE_FS, THREE.FrontSide, this.treeR),
      this.material(LAMP_VS, LAMP_FS, THREE.DoubleSide, this.buildR),
      this.roadMaterial(),
    ];
    scene.warm(new THREE.Mesh(new THREE.BufferGeometry(), this.programs));
    stats.busy.detail = () => (this.enabled ? this.pending.size + this.missing + this.arrivals.length : 0);
    stats.detailParts = () => ({ pending: this.pending.size, missing: this.missing, arrivals: this.arrivals.length, pendingKeys: [...this.pending].join('|') });
  }

  /** Download priority of a tile's data (loadQueue.ts); null once not wanted. */
  private prio(x: number, y: number): number | null {
    const ring = this.wantRing.get(`${x}/${y}`);
    const far = this.scene.farField;
    if (ring == null || !far) return null;
    const [ax, az] = far.toLocal(lonOf(x), latOf(y)), [bx, bz] = far.toLocal(lonOf(x + 1), latOf(y + 1));
    // The block around the eye goes ahead of distant terrain: its vector tiles are small and they're what you look at.
    return (this.scene.streaming && ring <= 1 ? 740 : 200) - 25 * ring + (ring <= 1 ? 150 : 0) + this.scene.viewPriority(ax, az, bx, bz, 600);
  }
  /** Fetch through the shared queue. */
  private queued<T>(kind: string, x: number, y: number, url: string, get: () => Promise<T>, host = hostOf(url), bias = 0) {
    return loads.add(`detail:${kind}:${x}/${y}`, host, () => { const p = this.prio(x, y); return p == null ? null : p + bias; }, get);
  }

  private fetchTile(x: number, y: number) {
    return this.cached('osm', x, y, () => this.url.then((u) => {
      const url = u.replace('{z}', String(Z)).replace('{x}', String(x)).replace('{y}', String(y));
      return this.queued('osm', x, y, url, () => fetch(url).then((r) => {
        if (r.ok) return r.arrayBuffer();
        if (r.status === 404 || r.status === 204) return null; // no tile: nothing mapped here
        throw new Transient(`${r.status} ${url}`);
      }));
    }));
  }

  /** Per-tile cache in front of a fetcher, capped like the vector tiles. A
   *  failure is kept a while (backing off) and then forgotten, so it's fetched
   *  again: one bad minute on a server must not leave a town bare all session. */
  private cached<T>(kind: Kind, x: number, y: number, get: () => Promise<T>): Promise<T> {
    const m = this.byKind[kind] as Map<string, Promise<T>>;
    const k = `${x}/${y}`, id = `${kind}:${k}`;
    let p = m.get(k);
    if (!p) {
      const q = get();
      p = q;
      m.set(k, q);
      const t0 = performance.now();
      this.started.set(id, t0);
      const took = () => { const dt = performance.now() - t0, l = this.latency[kind]; this.latency[kind] = l === undefined ? dt : l * 0.7 + dt * 0.3; };
      q.then(() => {
        this.ok.add(id); this.fails.delete(id);
        took();
      }, (e) => {
        if (!(e instanceof Cancelled)) took();
        const forget = () => { if (m.get(k) === q) m.delete(k); };
        if (e instanceof Cancelled) { forget(); return; } // dropped from the queue: fetch again when wanted
        const n = (this.fails.get(id) ?? 0) + 1;
        this.fails.set(id, n);
        setTimeout(forget, Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (n - 1)));
      });
      if (m.size > MAX_TILES) { const old = m.keys().next().value!; m.delete(old); this.ok.delete(`${kind}:${old}`); }
    }
    return p;
  }
  /** Whether data a tile was built without can now be had: it came in, or its failure was forgotten (fetch again). */
  private canFill(kind: Missing, k: string) {
    if (kind === 'ground') {
      const [x, y] = k.split('/').map(Number), far = this.scene.farField!;
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
        const [lx, lz] = far.toLocal(lonOf(x + (i + 0.5) / 4), latOf(y + (j + 0.5) / 4));
        if (this.scene.groundAt(lx, lz) == null) return false;
      }
      return true;
    }
    if (this.ok.has(`${kind}:${k}`)) return true;
    // Its failure was forgotten: fetch it again now and rebuild only once it's in
    // (not on every retry, which would rebuild the tile while a server is down).
    if (!this.byKind[kind].has(k)) { const [x, y] = k.split('/').map(Number); this.request(kind, x, y)?.catch(() => {}); }
    return false;
  }

  /** One tile's download of a kind, through the cache and the shared queue. */
  private request(kind: Kind, x: number, y: number): Promise<unknown> | null {
    switch (kind) {
      case 'osm': return this.fetchTile(x, y);
      case 'overture': return this.cached('overture', x, y, () => this.queued('overture', x, y, 'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/', () => overtureTile(x, y)));
      case 'canopy': return this.cached('canopy', x, y, () => this.queued('canopy', x, y, '/api/canopy', () => fetchCanopy(x, y)));
      case 'photo': return this.cached('photo', x, y, () => {
        if (!usgsTile(Z, x, y)) return Promise.resolve(null); // USGS has no photo here (imagery.ts)
        const url = roofPhotoUrl(x, y);
        // Slow (a rendered export): its own slots, after the ground imagery from the same server.
        return this.queued('photo', x, y, url, () => imageOrNull(url, 60000, ROOF_PX), 'usgs-export', -60);
      });
      case 'naip': return this.cached('naip', x, y, () => { if (!usgsTile(Z, x, y)) return Promise.resolve(null); const url = naipUrl(x, y); return this.queued('naip', x, y, url, () => imageOrNull(url, 25000, ROOF_PX_HI), 'naip-export', -60); });
    }
  }

  // Keep these long-lived hooks outside the tile builder. Capturing its scope
  // retains the entire worker output even after gpuOnly releases the arrays.
  private installTreeMirror(mesh: THREE.Mesh) {
    const mirror = this.scene.shared.uReflPass;
    const g = mesh.geometry;
    const full = g.userData.fullIndices;
    let swapped = false;
    mesh.onBeforeRender = () => {
      // The downsampled reflection needs only the coarse silhouette.
      swapped = mirror.value === 1 && g.drawRange.start === 0 && g.userData.coarseMirror;
      if (swapped) g.setDrawRange(full, g.index!.count - full);
    };
    mesh.onAfterRender = () => {
      if (swapped) g.setDrawRange(0, full);
    };
  }

  private material(vs: string, fs: string, side: THREE.Side, fadeR: THREE.IUniform) {
    return new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: vs, fragmentShader: fs, side,
      uniforms: { ...this.scene.shared, ...(this.scene.groundMap?.uniforms ?? NO_MAP), uFade: { value: 0 }, uFadeR: fadeR },
    });
  }

  /** The road surface, blended over the ground just drawn: in the opaque list, so before the cars and the water. */
  private roadMaterial() {
    const m = this.material(ROAD_VS, ROAD_FS, THREE.DoubleSide, this.buildR);
    m.depthWrite = false;
    m.blending = THREE.CustomBlending; // (three turns NormalBlending off for opaque materials)
    m.blendSrc = THREE.SrcAlphaFactor;
    m.blendDst = THREE.OneMinusSrcAlphaFactor;
    m.blendSrcAlpha = THREE.ZeroFactor;
    m.blendDstAlpha = THREE.OneFactor;
    return m;
  }

  /** Distances from the eye (m) over which buildings and trees fade out
   *  towards the edge of the loaded block; shared by every tile's material,
   *  eased towards their targets so a bigger or smaller block is no jump. */
  private buildR = { value: new THREE.Vector2(1500, 2000) };
  private treeR = { value: new THREE.Vector2(1000, 1500) };
  /** The block's radius (tiles): out to the farthest ground in view (the top
   *  of the screen; looking across, that's the haze: the whole block). Grows
   *  at once; shrinks only once the smaller size has held for RING_HOLD s, so
   *  tilting down and back doesn't drop buildings that were just on screen. */
  private ringFor(tileM: number, now: number) {
    const s = this.scene, cam = s.viewCamera, d = s.viewRange, pitch = s.camera.pitch;
    const half = (cam.fov * Math.PI) / 360;
    const down = pitch - half; // the top edge's angle below the horizon
    let want = MAX_RING;
    if (down > 0.03) {
      const h = d * Math.sin(pitch), behind = d * Math.cos(pitch);
      const far = h / Math.tan(down); // eye → ground at the top edge, horizontally
      const side = Math.hypot(far, h) * Math.tan(half) * cam.aspect;
      const need = Math.max(far - behind, side, d * 1.3) * 1.15 + tileM * 0.5;
      want = Math.max(1, Math.min(MAX_RING, Math.ceil(need / tileM)));
    }
    if (want >= this.ringR) { this.ringR = want; this.ringLow = 0; }
    else if (!this.ringLow) this.ringLow = now;
    else if (now - this.ringLow > RING_HOLD) { this.ringR = want; this.ringLow = 0; }
    return this.ringR;
  }
  private ringR = 0;
  private ringLow = 0;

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

  private bridgeHeight(x: number, y: number, u: number, v: number) {
    return this.scene.groundAt(...this.scene.farField!.toLocal(lonOf(x + u), latOf(y + v)));
  }

  /** GPU ground clamping can lift a deck but cannot lower a stale one.
   *  Refit it if the terrain has moved by more than the slab thickness. */
  private bridgeMoved(t: Tile, x: number, y: number) {
    return t.bridgeSamples?.some(({ u, v, h }) => {
      const now = this.bridgeHeight(x, y, u, v);
      return now != null && (h == null || Math.abs(now - h) * this.scene.exag > 1.4);
    });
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

  private async build(x: number, y: number, withTrees: boolean, hi: boolean, lite = false, log?: (typeof stats.tiles)[number]): Promise<Tile | null> {
    // The photos (rendered exports: seconds when warm, tens of seconds cold)
    // are started first but only waited for briefly. Buildings and trees go
    // up from the vector tiles and canopy as soon as those are in; roofs'
    // colours and texture and photo-placed trees follow in a rebuild when the
    // photos land. (Waiting for them was why a warm town like Santa Cruz
    // looked complete at once and a new one stayed bare for half a minute.)
    // No ground there yet: nothing to stand on, try again later (before taking a slot's worth of waiting).
    const sig = this.groundSig(x, y);
    if (sig.includes('-')) { if (log) log.end = 'noGround'; return null; }
    const photoP = lite ? Promise.resolve(null) : (this.request('photo', x, y) as Promise<ArrayBuffer | null>);
    const sharpP = hi ? (this.request('naip', x, y) as Promise<ArrayBuffer | null>) : null;
    const missing: Missing[] = [];
    const stillWanted = () => { if (!this.wantRing.has(`${x}/${y}`)) throw new Cancelled(); }; // flown past: free the slot
    const orMissing = <T>(kind: Kind, p: Promise<T> | null) => (p ? p.catch(() => { missing.push(kind); return null; }) : null);
    const t0 = performance.now();
    const timed = <T,>(name: string, p: Promise<T> | null) => p && p.finally(() => { if (log) (log.kinds ??= {})[name] = Math.round(performance.now() - t0); });
    // Tree cover is extra like the photos (its server can be slow or down for
    // minutes, and every tile waiting on it held every build slot): started now,
    // waited for after the map data only as long as it's likely to come.
    const coverP = withTrees ? timed('canopy', orMissing('canopy', this.request('canopy', x, y) as Promise<Uint8Array | null>)) : null;
    const marinaP = lite ? null : marinaTile(x, y).catch(() => null); // where boats moor (static, same origin)
    const [buf, extraBuf] = await Promise.all([
      timed('osm', this.fetchTile(x, y)), // without the map's own tile there's nothing to build: a failure retries the tile
      lite ? null : timed('overture', orMissing('overture', this.request('overture', x, y) as Promise<ArrayBuffer | null>)),
    ]);
    stillWanted();
    if (log) log.data = performance.now();
    timed('photo', photoP)?.catch(() => {}); timed('naip', sharpP)?.catch(() => {});
    // Wait for a photo only when it should land within PHOTO_WAIT_MS (going by how
    // long they've been taking): a wait that won't be rewarded holds a build slot,
    // and a cold town's photos take seconds. Otherwise build now, rebuild when it lands.
    const grace = (kind: Kind) => {
      if (this.ok.has(`${kind}:${x}/${y}`)) return PHOTO_WAIT_MS; // already in
      const est = this.latency[kind], since = this.started.get(`${kind}:${x}/${y}`);
      if (est === undefined || since === undefined) return PHOTO_WAIT_MS;
      const left = est - (performance.now() - since);
      return left > 0 && left <= PHOTO_WAIT_MS ? PHOTO_WAIT_MS : PHOTO_GRACE_MS;
    };
    const [photo, sharp, coverIn] = await Promise.all([within(photoP, grace('photo')), within(sharpP, grace('naip')), within(coverP, grace('canopy'))]);
    const cover = coverIn ?? null;
    if (coverIn === undefined && !missing.includes('canopy')) missing.push('canopy');
    stillWanted();
    if (log) log.photos = performance.now();
    if (!lite && (photo === undefined || (photo === null && !this.ok.has(`photo:${x}/${y}`)))) missing.push('photo');
    if (hi && (sharp === undefined || (sharp === null && !this.ok.has(`naip:${x}/${y}`)))) missing.push('naip');
    const far = this.scene.farField;
    if (!far) return null;
    const lon0 = lonOf(x), lat0 = latOf(y), lon1 = lonOf(x + 1), lat1 = latOf(y + 1);
    const sx = far.scale.x, sy = far.scale.y;
    const group = new THREE.Group();
    const mats: THREE.RawShaderMaterial[] = [];
    const probe: number[] = [];
    for (const fy of [0.1, 0.5, 0.9]) for (const fx of [0.1, 0.5, 0.9]) {
      const [lx, lz] = far.toLocal(lonOf(x + fx), latOf(y + fy));
      probe.push(this.scene.groundAt(lx, lz) ?? 0);
    }
    const treeMats: THREE.RawShaderMaterial[] = [];
    const tile: Tile = { group, scale: [sx, sy], sig, trees: withTrees, probe, fade: 0, treeFade: 0, used: this.frame, mats, treeMats, photoHi: hi, tex: null, missing, lite };
    if (!buf && !extraBuf && !(withTrees && cover)) return tile;
    // Parsing, triangulating and placing run in a worker; the ground it needs
    // is sampled here on a grid. Where it isn't drawn yet, buildings and trees
    // are left out: built again once it is (they'd be lost for good otherwise).
    // When the drawn ground follows the ground map on the GPU, the heights baked
    // in are only a fallback: a rebuild for the photo keeps the grid the tile was
    // built on, so its shape is unchanged and only roof colours go up (commit).
    const prev = this.tiles.get(`${x}/${y}`);
    const reuse = !!prev && !prev.lite && !lite && !!prev.ground && prev.exag === this.scene.exag && !prev.missing.includes('ground') && !!this.scene.groundMap?.on;
    const ground = reuse ? prev!.ground!.slice() : this.groundGrid(x, y);
    if (ground.some(Number.isNaN)) missing.push('ground');
    tile.ground = ground.slice();
    tile.exag = this.scene.exag;
    const bridgeSamples = prev?.bridgeSamples?.map(({ u, v, h }) => ({ u, v, h: this.bridgeHeight(x, y, u, v) ?? h }));
    // The worker takes ownership of the photo buffers. Keep the originals cached.
    const out = await buildOffThread({ x, y, bridgeSamples, osm: buf, overture: extraBuf, cover, withTrees, lite, roofDetail: hi, sx, sy, exag: this.scene.exag, ground, roofJpg: photo ? photo.slice(0) : null, atlasJpg: sharp ? sharp.slice(0) : null, marina: await marinaP });
    if (!this.scene.farField) return null;
    if (log) { log.buildMs = out.ms; log.stages = out.stages; }
    tile.bridgeSamples = out.bridgeSamples;
    // Preserve traffic on photo-only rebuilds. A refitted deck can change
    // lane heights without changing the number of road vertices.
    const old = prev?.roads, roads = out.roads;
    tile.roads = old && roads && old.length === roads.length && old.every((v, i) => Object.is(v, roads[i])) ? old : roads;
    tile.boats = out.boats ?? null;
    tile.solids = out.solids;
    // Bounds for the whole tile (computing them would need the data, which is freed after upload).
    const tw = (lonOf(x + 1) - lonOf(x)) * sx, th = (latOf(y) - latOf(y + 1)) * sy;
    const tileSphere = new THREE.Sphere(new THREE.Vector3(tw / 2, 0, th / 2), Math.hypot(tw, th, 2000) / 2);
    if (out.buildings) {
      const g = new THREE.BufferGeometry();
      const b = out.buildings;
      g.setIndex(new THREE.BufferAttribute(b.index, 1));
      g.setAttribute('position', new THREE.BufferAttribute(b.position, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(b.normal, 3, true));
      // (three's Float16BufferAttribute would copy the array first)
      g.setAttribute('color', Object.assign(new THREE.BufferAttribute(b.color, 3), { isFloat16BufferAttribute: true }));
      g.setAttribute('facade', new THREE.BufferAttribute(b.facade, 2));
      g.setAttribute('aStyle', new THREE.BufferAttribute(b.style, 4));
      g.setAttribute('aGround', new THREE.BufferAttribute(b.aGround, 1));
      g.setAttribute('aAnchor', new THREE.BufferAttribute(b.aAnchor, 2));
      g.setAttribute('aSize', new THREE.BufferAttribute(b.aSize, 1));
      g.setAttribute('aRoofUv', new THREE.BufferAttribute(b.roofUv, 2, true));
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
        tile.tex = gpuOnlyTex(tex); // up to 16 MB: don't keep a CPU copy per tile
      }
      m.uniforms.uRoofTex = { value: tile.tex };
      m.uniforms.uQ = { value: new THREE.Vector2(b.q[0], b.q[1]) };
      m.uniforms.uRoofOn = { value: tile.tex ? 1 : 0 };
      mats.push(m);
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      mesh.renderOrder = OCCLUDER_ORDER;
      mesh.userData.caster = 'tile'; // sun shadows (shadows.ts); bounds about the ground
      group.add(mesh);
      tile.bldg = { mesh, shape: b.shape };
    }
    if (out.surface && roadsWanted()) {
      const g = new THREE.BufferGeometry(), r = out.surface;
      g.setIndex(new THREE.BufferAttribute(r.index, 1));
      g.setAttribute('position', new THREE.BufferAttribute(r.position, 2));
      g.setAttribute('aRoad', new THREE.BufferAttribute(r.aRoad, 4));
      g.setAttribute('aKind', new THREE.BufferAttribute(r.aKind, 4));
      g.setAttribute('aGround', new THREE.BufferAttribute(r.aGround, 1));
      gpuOnly(g, tileSphere);
      const m = this.roadMaterial();
      mats.push(m);
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      mesh.renderOrder = ROAD_ORDER;
      mesh.userData.surface = true;
      group.add(mesh);
    }
    if (out.lamps && out.lampArm) {
      const shape = poleShape();
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', shape.getAttribute('position'));
      g.setAttribute('normal', shape.getAttribute('normal'));
      g.setAttribute('aLamp', new THREE.InstancedBufferAttribute(out.lamps.slice(), 4));
      g.setAttribute('aArm', new THREE.InstancedBufferAttribute(out.lampArm, 2));
      g.instanceCount = out.lamps.length / 4;
      gpuOnly(g, tileSphere);
      const m = this.material(POLE_VS, POLE_FS, THREE.FrontSide, this.treeR);
      mats.push(m);
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      mesh.userData.pole = true;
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
    // A forEach callback would capture out in the same scope as pending
    // photo and canopy callbacks, keeping its arrays until those settle.
    for (const [s, shape] of shapes().entries()) {
      const t = out.trees[s];
      if (!t) continue;
      const n = t.aRank.length;
      const g = new THREE.InstancedBufferGeometry();
      if (shape.index) g.setIndex(shape.index.clone()); // indexed (mergeTree): without it the vertices draw as a triangle soup
      for (const a of ['position', 'normal', 'color']) g.setAttribute(a, (shape.getAttribute(a) as THREE.BufferAttribute).clone());
      g.setAttribute('aInst', new THREE.InstancedBufferAttribute(t.aInst, 4));
      g.setAttribute('aShape', new THREE.InstancedBufferAttribute(t.aShape, 3));
      g.setAttribute('aTint', new THREE.InstancedBufferAttribute(t.aTint, 3));
      g.setAttribute('aRank', new THREE.InstancedBufferAttribute(t.aRank, 1));
      gpuOnly(g, tileSphere);
      g.instanceCount = n;
      g.userData.full = n;
      g.userData.fullIndices = shape.userData.fullIndices;
      g.setDrawRange(0, g.userData.fullIndices);
      // Waterfront tiles often extend far past the actual canopy.
      const bounds = new THREE.Box2();
      const point = new THREE.Vector2();
      for (let i = 0; i < n; i++) bounds.expandByPoint(point.set(t.aInst[i * 4], t.aInst[i * 4 + 2]));
      g.userData.canopy = bounds;
      (tile.planted ??= [null, null])[s] = { ...t, bounds: [bounds.min.x, bounds.min.y, bounds.max.x, bounds.max.y] };
      const m = this.material(TREE_VS, TREE_FS, THREE.FrontSide, this.treeR);
      treeMats.push(m);
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false;
      mesh.renderOrder = OCCLUDER_ORDER;
      this.installTreeMirror(mesh);
      mesh.userData.caster = 'tile';
      group.add(mesh);
    }
    return tile;
  }

  /** Every built tile's roads and where its frame is now: world = (ox + x·kx, oz + z·kz). */
  roadTiles() {
    const far = this.scene.farField;
    /** box: west, north, east, south (degrees); sx, sy: the tile's metres per degree (its roads' frame) */
    const out: Array<{ key: string; roads: Float32Array; ox: number; oz: number; kx: number; kz: number; box: [number, number, number, number]; sx: number; sy: number }> = [];
    if (!far) return out;
    for (const [key, t] of this.tiles) {
      if (!t.roads) continue;
      const [x, y] = key.split('/').map(Number);
      const [ox, oz] = far.toLocal(lonOf(x), latOf(y));
      out.push({ key, roads: t.roads, ox, oz, kx: far.scale.x / t.scale[0], kz: far.scale.y / t.scale[1], box: [lonOf(x), latOf(y), lonOf(x + 1), latOf(y + 1)], sx: t.scale[0], sy: t.scale[1] });
    }
    return out;
  }

  /** Every built tile's moored boats and pontoons, with its frame as roadTiles'. */
  boatTiles() {
    const far = this.scene.farField;
    const out: Array<{ key: string; boats: NonNullable<BuildOutput['boats']>; ox: number; oz: number; kx: number; kz: number; fade: number }> = [];
    if (!far || !this.enabled) return out;
    for (const [key, t] of this.tiles) {
      if (!t.boats) continue;
      const [x, y] = key.split('/').map(Number);
      const [ox, oz] = far.toLocal(lonOf(x), latOf(y));
      out.push({ key, boats: t.boats, ox, oz, kx: far.scale.x / t.scale[0], kz: far.scale.y / t.scale[1], fade: t.fade });
    }
    return out;
  }

  /** The tiles with something to fly into at a local point (a building can stand out past its tile's edge). */
  private solid<T>(x: number, z: number, ask: (s: Solids, tx: number, tz: number, ground: (px: number, pz: number) => number | null, treesReady: boolean) => T | null): T[] {
    const far = this.scene.farField, out: T[] = [];
    if (!far || !this.enabled) return out;
    // Only the tiles within 100 m.
    const [lon0, lat0] = far.lonLat(x - 100, z - 100), [lon1, lat1] = far.lonLat(x + 100, z + 100);
    for (let ty = tileY(lat0); ty <= tileY(lat1); ty++) for (let tx = tileX(lon0); tx <= tileX(lon1); tx++) {
      const t = this.tiles.get(`${tx}/${ty}`), s = t?.solids;
      if (!t || !s || t.fade < FULL_SIZE) continue;
      const [ox, oz] = far.toLocal(lonOf(tx), latOf(ty)), kx = far.scale.x / t.scale[0], kz = far.scale.y / t.scale[1];
      const px = (x - ox) / kx, pz = (z - oz) / kz;
      if (px < -100 || pz < -100 || px > s.w + 100 || pz > s.h + 100) continue;
      const a = ask(s, px, pz, (gx, gz) => this.scene.groundAt(ox + gx * kx, oz + gz * kz), t.treeFade >= FULL_SIZE);
      if (a != null) out.push(a);
    }
    return out;
  }

  /** What stands at a local point (y as drawn): a building, a big bridge, a tree or nothing. */
  hitAt(x: number, y: number, z: number, trees = true): Hit | null {
    return this.solid(x, z, (s, px, pz, ground, treesReady) => hitSolids(s, px, y, pz, ground, this.scene.exag, trees && treesReady))[0] ?? null;
  }

  /** Every full-grown tree within r metres of a local point; kind: 0 conifer, 1 broadleaf (nearTrees.ts). */
  nearTrees(x: number, z: number, r: number, each: (kind: number, t: NearTree) => void) {
    const far = this.scene.farField;
    if (!far || !this.enabled) return;
    for (const [key, t] of this.tiles) {
      if (!t.planted || t.treeFade < 1) continue;
      const [tx, ty] = key.split('/').map(Number), [ox, oz] = far.toLocal(lonOf(tx), latOf(ty));
      const kx = far.scale.x / t.scale[0], kz = far.scale.y / t.scale[1], px = (x - ox) / kx, pz = (z - oz) / kz;
      t.planted.forEach((p, kind) => {
        const b = p?.bounds;
        if (!p || !b || px < b[0] - r || pz < b[1] - r || px > b[2] + r || pz > b[3] + r) return;
        const { aInst: a, aShape: s, aTint: c, aRank } = p;
        for (let i = 0; i < aRank.length; i++) {
          const dx = a[i * 4] - px, dz = a[i * 4 + 2] - pz;
          if (dx * dx + dz * dz > r * r) continue;
          each(kind, { x: ox + a[i * 4] * kx, ground: a[i * 4 + 1], z: oz + a[i * 4 + 2] * kz, h: a[i * 4 + 3], cos: s[i * 3], sin: s[i * 3 + 1], wide: s[i * 3 + 2], r: c[i * 3], g: c[i * 3 + 1], b: c[i * 3 + 2], seed: aRank[i] });
        }
      });
    }
  }

  /** Whether a tree's trunk stands within r metres of a local point. */
  trunkAt(x: number, z: number, r: number) {
    return this.solid(x, z, (s, px, pz, _ground, treesReady) => (treesReady && trunkAt(s, px, pz, r) ? true : null)).length > 0;
  }

  /** The flat roof under a local point, no higher than y; null: none. */
  roofAt(x: number, z: number, y: number): number | null {
    const tops = this.solid(x, z, (s, px, pz, ground) => roofOf(s, px, pz, y, ground, this.scene.exag));
    return tops.length ? Math.max(...tops) : null;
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
    this.commit();
    const now = performance.now() / 1000;
    const dt = this.last ? Math.min(0.1, now - this.last) : 0;
    this.last = now;
    s.easeThin(dt);
    const d = s.viewRange;
    const show = this.enabled ? 1 - THREE.MathUtils.smoothstep(d, DETAIL_MAX - DETAIL_FADE, DETAIL_MAX) : 0;
    // Tile key → whether it gets trees, nearest first. The block grows with
    // the camera distance: looking across, buildings go out to the haze.
    const want = new Map<string, boolean>();
    /** far-ring tiles in view (lite unless already built in full), nearest first */
    const farWant: string[] = [];
    if (show <= 0) this.wantRing.clear();
    if (show > 0) {
      // Centred a little ahead when moving: the tiles you're heading for load first.
      const [lx, lz] = s.lead(1.2, 1200);
      const [lon, lat] = far.lonLat(lx, lz);
      const cx = tileX(lon), cy = tileY(lat);
      const tileM = (40_075_016 * Math.cos(lat * D)) / 2 ** Z;
      const r = this.ringFor(tileM, now);
      const tr = Math.min(TREE_RING, r);
      // The block is centred on the tile ahead of the eye, so everything
      // within about r tiles of the eye is in it: fade out just inside that.
      // Far ring: tiles past the block, out to FAR_RING, whose box is in view.
      if (FAR_RING > r) {
        const ey = s.eyePos();
        for (let ring = r + 1; ring <= FAR_RING; ring++)
          for (let dy = -ring; dy <= ring; dy++) for (let dx = -ring; dx <= ring; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
            const x = cx + dx, y = cy + dy;
            const [px, pz] = far.toLocal(lonOf(x), latOf(y)), [qx, qz] = far.toLocal(lonOf(x + 1), latOf(y + 1));
            const near = Math.hypot(Math.max(Math.min(px, qx) - ey.x, 0, ey.x - Math.max(px, qx)), Math.max(Math.min(pz, qz) - ey.z, 0, ey.z - Math.max(pz, qz)));
            if (near > FAR_RING * tileM) continue;
            if (!s.inView(Math.min(px, qx), -50, Math.min(pz, qz), Math.max(px, qx), 600 * s.exag, Math.max(pz, qz))) continue;
            farWant.push(`${x}/${y}`);
          }
      }
      this.easeR(this.buildR, (farWant.length ? FAR_RING : r) * tileM - 200, 0.5 * tileM, dt);
      this.easeR(this.treeR, tr * tileM - 200, 0.6 * tileM, dt);
      const offs: Array<[number, number]> = [];
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) offs.push([dx, dy]);
      offs.sort((a, b) => Math.max(Math.abs(a[0]), Math.abs(a[1])) - Math.max(Math.abs(b[0]), Math.abs(b[1])) || Math.hypot(...a) - Math.hypot(...b));
      this.wantRing.clear();
      for (const [dx, dy] of offs) {
        want.set(`${cx + dx}/${cy + dy}`, Math.max(Math.abs(dx), Math.abs(dy)) <= tr);
        this.wantRing.set(`${cx + dx}/${cy + dy}`, Math.max(Math.abs(dx), Math.abs(dy)));
      }
      for (const k of farWant) this.wantRing.set(k, FAR_RING);
      // The ground map covers every tile in the block.
      const [gx, gz] = far.toLocal(lonOf(cx + 0.5), latOf(cy + 0.5));
      s.groundMap?.place(gx, gz, (2 * r + 1.25) * tileM);
    }
    const farSet = new Set(farWant);
    for (const [k, t] of this.tiles) {
      const on = want.has(k) || farSet.has(k);
      t.group.visible = on;
      if (!on) continue;
      t.used = this.frame;
      const [x, y] = k.split('/').map(Number);
      const lon0 = lonOf(x), lat0 = latOf(y);
      const [px, pz] = far.toLocal(lon0, lat0);
      // Off screen: not drawn (still kept, and fading in as if it were).
      const [qx, qz] = far.toLocal(lonOf(x + 1), latOf(y + 1));
      const highest = Math.max(...t.probe);
      const top = (highest + 250) * s.exag;
      // Wholly past the fade: nothing of it would show.
      const ey = s.eyePos();
      const near = Math.hypot(Math.max(Math.min(px, qx) - ey.x, 0, ey.x - Math.max(px, qx)), Math.max(Math.min(pz, qz) - ey.z, 0, ey.z - Math.max(pz, qz)));
      t.group.visible = near < this.buildR.value.y && s.inView(px - 20, -50, pz - 20, qx + 20, top, qz + 20);
      const night = (s.shared.uNight.value as number) > 0.02;
      // TREE_VS fades ranks *below* share. At or above share they already
      // have zero size. Horizontal range also bounds the mirrored eye's
      // distance. Leave a margin at the tile edge for placement rounding.
      const range = Math.max(1, near - 20);
      // Retain the altitude estimate and its margin for high passes over
      // hills where the sparse height probes can miss a summit.
      const above = Math.max(0, ey.y - highest * s.exag);
      const share = Math.min(1, Math.max(THIN_MIN, s.thinD / range),
        Math.max(THIN_MIN, s.thinD / Math.max(1, Math.hypot(near, above))) + THIN_RAMP);
      for (const c of t.group.children) {
        const g = (c as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
        if (c.userData.lamp) c.visible = night;
        else if (c.userData.surface) c.visible = range < ROAD_FAR && above < ROAD_FAR;
        else if (c.userData.pole) c.visible = range < POLE_FAR && near < this.treeR.value.y;
        else if (g?.isInstancedBufferGeometry) {
          c.visible = near < this.treeR.value.y;
          if (!g.userData.full || !c.visible) continue;
          const bounds = g.userData.canopy as THREE.Box2;
          const sx = far.scale.x / t.scale[0], sz = far.scale.y / t.scale[1];
          const dx = Math.max(px + bounds.min.x * sx - ey.x, 0, ey.x - px - bounds.max.x * sx);
          const dz = Math.max(pz + bounds.min.y * sz - ey.z, 0, ey.z - pz - bounds.max.y * sz);
          const distance = Math.max(1, Math.hypot(dx, dz) - 1);
          g.instanceCount = Math.ceil(g.userData.full * Math.min(share, Math.max(THIN_MIN, s.thinD / distance)));
          const footprint = treeFootprint(distance, above, s.shared.uPixelAngle.value);
          g.userData.coarseMirror = footprint > (g.userData.coarseMirror ? 0.45 : 0.55);
          const coarse = coarseTrees(footprint, g.drawRange.start !== 0);
          const count = g.userData.fullIndices;
          g.setDrawRange(coarse ? count : 0, coarse ? g.index!.count - count : count);
        }
      }
      t.group.position.set(px, 0, pz);
      t.group.scale.set(far.scale.x / t.scale[0], 1, far.scale.y / t.scale[1]);
      t.fade = Math.min(1, t.fade + dt / FADE_S);
      t.treeFade = Math.min(t.fade, t.treeFade + dt / FADE_S);
      for (const m of t.mats) m.uniforms.uFade.value = t.fade * show;
      for (const m of t.treeMats) m.uniforms.uFade.value = t.treeFade * show;
    }
    this.leaving = this.leaving.filter((l) => {
      l.f -= dt / FADE_S;
      const [x, y] = l.k.split('/').map(Number);
      const [px, pz] = far.toLocal(lonOf(x), latOf(y));
      l.t.group.position.set(px, 0, pz);
      l.t.group.scale.set(far.scale.x / l.t.scale[0], 1, far.scale.y / l.t.scale[1]);
      l.t.group.visible = want.has(l.k);
      for (const m of l.t.treeMats) m.uniforms.uFade.value = Math.max(0, l.f) * show;
      if (l.f > 0) return true;
      this.scene.layers.remove(l.t.group);
      this.free(l.t);
      return false;
    });
    // New tiles first (nearest first), then rebuilds: trees now wanted, or a
    // different mesh drawing the ground (the window's tile came in or moved,
    // a sharper ring loaded).
    let missing = 0;
    const hiAt = (k: string) => (this.wantRing.get(k) ?? 9) <= 1;
    // Downloads start for every wanted tile at once (the queue orders them,
    // nearest first); only building is limited to a few at a time. Holding a
    // build slot through its downloads left most of a town waiting to start them.
    if (this.frame % 10 === 0) {
      for (const [k, trees] of want) if (!this.tiles.has(k)) this.prefetch(k, trees, hiAt(k), false);
      if (!missing) for (const k of farWant) if (!this.tiles.has(k)) this.prefetch(k, false, false, true);
    }
    for (const [k, trees] of want) if (!this.tiles.has(k)) { missing++; this.load(k, false, trees, hiAt(k)); }
    this.missing = missing;
    // Far tiles once the block is in (they share the download queue).
    if (!missing) for (const k of farWant) if (!this.tiles.has(k)) this.load(k, false, false, false, true);
    if (this.frame % 15 === 0)
      for (const [k, trees] of want) {
        const t = this.tiles.get(k);
        if (!t || this.pending.has(k)) continue;
        const [x, y] = k.split('/').map(Number);
        // With the ground map, buildings and trees follow the drawn ground
        // on the GPU: no rebuild when it changes.
        const followsGround = !!this.scene.groundMap?.on;
        // Near tiles built with the coarse photo get the sharp one (roofs).
        // Built without some of its data (photos not in yet, a failed download): again once it can be had.
        const fill = !t.lite && t.missing.some((kind) => (kind !== 'canopy' || trees) && this.canFill(kind, k));
        if (t.lite || fill || (trees && !t.trees) || (hiAt(k) && !t.photoHi) || this.bridgeMoved(t, x, y) || (!followsGround && this.groundSig(x, y) !== t.sig)) this.load(k, true, trees, hiAt(k) || t.photoHi);
      }
    if (this.tiles.size > MAX_TILES) {
      const old = [...this.tiles.entries()].sort((a, b) => a[1].used - b[1].used).slice(0, this.tiles.size - MAX_TILES);
      for (const [k] of old) if (!want.has(k) && !farSet.has(k)) this.drop(k);
    }
  }

  /** Starts (or joins: they're cached) a tile's downloads, without building it. */
  private prefetch(k: string, trees: boolean, hi: boolean, lite: boolean) {
    const [x, y] = k.split('/').map(Number);
    const kinds: Kind[] = lite ? ['osm'] : ['osm', 'overture', 'photo'];
    if (!lite && trees) kinds.push('canopy');
    if (hi) kinds.push('naip');
    for (const kind of kinds) this.request(kind, x, y)?.catch(() => {});
  }

  private load(k: string, replace: boolean, trees: boolean, hi: boolean, lite = false) {
    if (this.pending.has(k) || this.pending.size >= 5 + POOL || this.groundSig(...(k.split('/').map(Number) as [number, number])).includes('-') || this.arrivals.some((a) => a.k === k) || (this.retryAt.get(k) ?? 0) > performance.now()) return;
    this.pending.add(k);
    const [x, y] = k.split('/').map(Number);
    const log = { k, lite, replace, asked: performance.now() } as (typeof stats.tiles)[number];
    stats.tiles.push(log);
    if (stats.tiles.length > 2000) stats.tiles.splice(0, 500);
    this.build(x, y, trees, hi, lite, log).then((t) => {
      if (!t) return;
      if (this.disposed) { this.free(t); return; }
      log.built = performance.now();
      t.log = log;
      this.arrivals = this.arrivals.filter((a) => (a.k === k ? (this.free(a.t), false) : true)); // a newer build of it supersedes
      this.arrivals.push({ k, t, replace });
      this.retryAt.delete(k);
    }).catch((e) => {
      log.end = e instanceof Cancelled ? 'cancelled' : 'failed';
      if (e instanceof Cancelled) return;
      if (!this.retryAt.has(k)) console.warn('detail tile failed (will retry)', k, e);
      this.retryAt.set(k, performance.now() + RETRY_MS);
    }).finally(() => this.pending.delete(k));
  }

  /** Put the nearest built tile on screen (one a frame). */
  private commit() {
    if (!this.arrivals.length) return;
    let best = 0;
    for (let i = 1; i < this.arrivals.length; i++)
      if ((this.wantRing.get(this.arrivals[i].k) ?? 99) < (this.wantRing.get(this.arrivals[best].k) ?? 99)) best = i;
    const { k, t, replace } = this.arrivals.splice(best, 1)[0];
    // A rebuild that changed only the roofs' colours and texture (the photo came
    // in): keep the buildings already on the GPU and send just those two.
    const prev = this.tiles.get(k);
    if (replace && prev?.bldg && t.bldg && prev.bldg.shape === t.bldg.shape) {
      const og = prev.bldg.mesh.geometry, ng = t.bldg.mesh.geometry;
      if (og.getAttribute('position').count === ng.getAttribute('position').count) {
        for (const name of ['color', 'aRoofUv']) {
          const oa = og.getAttribute(name) as THREE.BufferAttribute, na = ng.getAttribute(name) as THREE.BufferAttribute;
          (oa as { array: unknown }).array = na.array;
          oa.needsUpdate = true;
        }
        t.bldg.mesh.geometry = og;
        prev.bldg.mesh.geometry = ng; // never uploaded: freed with the old tile
        if (t.log) t.log.patched = true;
      }
    }
    if (t.log) {
      t.log.shown = performance.now();
      // What this tile uploads on its first frame (by mesh name / kind).
      const by: Record<string, number> = {};
      const seen = new Set<unknown>();
      t.group.traverse((o) => {
        const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
        if (!g || seen.has(g)) return;
        seen.add(g);
        let n = g.index?.array ? g.index.array.byteLength : 0;
        for (const a of Object.values(g.attributes)) n += ((a as THREE.BufferAttribute).array as ArrayLike<number> | null)?.length ? (a as THREE.BufferAttribute).array.byteLength : 0; // (null: on the GPU already)
        const key = o.name || (g instanceof THREE.InstancedBufferGeometry ? 'inst:' : 'mesh:') + Object.keys(g.attributes).slice(0, 4).join(',') + (g.index ? '+idx' : '');
        by[key] = (by[key] ?? 0) + n;
      });
      t.log.bytes = by;
    }
    {
      const old = this.tiles.get(k);
      if (old) {
        t.fade = replace ? 1 : old.fade;
        // Trees already showing stay shown; newly added ones grow in, as do
        // all of them when the photo has just placed them anew.
        const replaced = old.missing.includes('photo') && !t.missing.includes('photo');
        t.treeFade = old.trees && !(replaced && t.trees) ? old.treeFade : 0;
        if (replaced && t.trees && old.trees && old.group.visible && old.treeFade > 0) {
          // Cross-fade rather than all vanishing and regrowing: the old trees shrink as the new grow.
          for (const c of old.group.children) c.visible = !!(c as THREE.Mesh).geometry?.userData.full;
          for (const m of old.mats) m.uniforms.uFade.value = 0;
          this.leaving.push({ k, t: old, f: old.treeFade });
          stats.note('detail-rebuild', 0);
          this.tiles.delete(k);
          this.tiles.set(k, t);
          this.scene.layers.add(t.group);
          return;
        }
        // How far things moved: nothing when they follow the ground map.
        const moved = this.scene.groundMap?.on ? 0 : Math.max(...t.probe.map((h, i) => Math.abs(h - old.probe[i]))) * this.scene.exag;
        if (old.group.visible) stats.note('detail-rebuild', moved);
        this.drop(k);
      } else stats.note('detail-new');
      this.tiles.set(k, t);
      this.scene.layers.add(t.group);
    }
  }

  /** GPU resources of a tile that never went on screen. */
  private free(t: Tile) {
    t.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    for (const m of [...t.mats, ...t.treeMats]) m.dispose();
    t.tex?.dispose();
  }

  dispose() {
    this.disposed = true;
    this.wantRing.clear();
    for (const program of this.programs) program.dispose();
    for (const a of this.arrivals) this.free(a.t);
    for (const l of this.leaving) { this.scene.layers.remove(l.t.group); this.free(l.t); }
    this.leaving = [];
    this.arrivals = [];
    for (const k of [...this.tiles.keys()]) this.drop(k);
  }
}
