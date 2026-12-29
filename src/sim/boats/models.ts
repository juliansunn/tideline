// Boats: the models built by scripts/build-boats.py (public/models/boats/boats.glb,
// Draco-compressed) and a fleet that draws thousands of them as instances.
// - Types: sailboat (mast, furled main under its cover), motor cruiser,
//   runabout (centre console), dinghy, fishing boat, ferry, tug, container
//   ship, tanker. Each is 1 unit long, bow toward -z, waterline at y = 0.
// - Four levels of detail per type, picked per boat by its size on screen:
//   ~500-750 triangles close up down to a 30-75 triangle silhouette far away.
// - Masts are kept at every level and never thinner than about a pixel: a
//   forest of masts is what a marina looks like from a distance.
// - Per boat: hull and accent colours, beam and height vary with its seed.
// - No settings: the governor's rung (engine.ts LADDER) sets `detail`, which
//   moves the switch distances in (see boatDetail).
// Placement (src/sim/boats/placement.ts) and live ships (src/sim/traffic.ts,
// by AIS type and length: boatForAis) hand the fleet BoatInstances.

import * as THREE from 'three';
import { depthMaterial } from '../shadows';
import { COMMON, WAVES, WATER_EDGE } from '../shaders';

export const BOAT_TYPES = ['sail', 'motor', 'runabout', 'dinghy', 'fishing', 'ferry', 'tug', 'container', 'tanker'] as const;
export type BoatType = (typeof BOAT_TYPES)[number];

/** One boat to draw.
 *  x, z: local metres (x east, z south, as the rest of the scene);
 *  heading: where the bow points, radians clockwise from north (0 north, π/2 east);
 *  length: overall length in metres (the model is scaled to it);
 *  type: which model; seed: any integer, picks its colours and proportions;
 *  y: height of the waterline in metres, when not the fleet's water level
 *  (a boat at a fixed pier at low tide, one hauled out). */
export type BoatInstance = { x: number; z: number; heading: number; length: number; type: BoatType; seed: number; speed?: number; swing?: boolean; y?: number };

/** Typical overall lengths (m) per type: for placement and for live ships with no length. */
export const BOAT_LENGTHS: Record<BoatType, [min: number, max: number]> = {
  sail: [7, 16], motor: [8, 20], runabout: [5, 9], dinghy: [2.5, 4.5], fishing: [10, 25],
  ferry: [30, 90], tug: [20, 35], container: [150, 400], tanker: [120, 330],
};

export const BOATS_URL = '/models/boats/boats.glb';
export const LODS = 4;

// ---- per-boat looks -------------------------------------------------------

/** A small, fast integer hash (lowbias32): seed → well-mixed 32 bits. */
export function hash32(n: number) {
  let x = n | 0;
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15; x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

type RGB = [number, number, number];
/** Hull colours by type, with weights (most yachts are white). */
const HULLS: Record<BoatType, [RGB, number][]> = {
  sail: [[[0.92, 0.92, 0.9], 6], [[0.06, 0.12, 0.3], 1], [[0.1, 0.22, 0.16], 0.6], [[0.86, 0.8, 0.66], 0.8], [[0.55, 0.08, 0.08], 0.4], [[0.15, 0.15, 0.17], 0.3]],
  motor: [[[0.94, 0.94, 0.93], 7], [[0.12, 0.13, 0.16], 0.7], [[0.06, 0.12, 0.3], 0.6], [[0.6, 0.62, 0.64], 0.6]],
  runabout: [[[0.94, 0.94, 0.93], 5], [[0.1, 0.25, 0.5], 1], [[0.55, 0.62, 0.66], 0.8], [[0.12, 0.12, 0.14], 0.6], [[0.7, 0.12, 0.1], 0.4]],
  dinghy: [[[0.55, 0.56, 0.58], 3], [[0.9, 0.9, 0.88], 2], [[0.75, 0.2, 0.12], 0.8], [[0.12, 0.13, 0.16], 0.8]],
  fishing: [[[0.92, 0.92, 0.9], 3], [[0.1, 0.25, 0.5], 1.5], [[0.12, 0.35, 0.22], 1], [[0.6, 0.1, 0.08], 1], [[0.12, 0.12, 0.14], 1]],
  ferry: [[[0.94, 0.94, 0.94], 4], [[0.06, 0.16, 0.36], 2], [[0.1, 0.35, 0.3], 0.6]],
  tug: [[[0.12, 0.12, 0.13], 3], [[0.6, 0.1, 0.08], 2], [[0.1, 0.3, 0.2], 1], [[0.08, 0.16, 0.35], 1]],
  container: [[[0.06, 0.12, 0.3], 3], [[0.1, 0.1, 0.11], 3], [[0.55, 0.1, 0.08], 2], [[0.14, 0.32, 0.22], 1], [[0.5, 0.52, 0.55], 1]],
  tanker: [[[0.1, 0.1, 0.11], 3], [[0.55, 0.1, 0.08], 2], [[0.06, 0.12, 0.3], 2], [[0.14, 0.3, 0.2], 1]],
};
/** Accent colours (sail covers, biminis, funnels, stripes). */
const ACCENTS: Record<BoatType, [RGB, number][]> = {
  sail: [[[0.05, 0.1, 0.32], 4], [[0.45, 0.06, 0.08], 1.5], [[0.08, 0.24, 0.14], 1.2], [[0.62, 0.55, 0.42], 1.5], [[0.06, 0.25, 0.55], 1.2], [[0.5, 0.5, 0.52], 0.8]],
  motor: [[[0.05, 0.08, 0.2], 3], [[0.15, 0.15, 0.16], 2], [[0.62, 0.56, 0.45], 1.5], [[0.4, 0.42, 0.45], 1]],
  runabout: [[[0.9, 0.9, 0.88], 3], [[0.05, 0.08, 0.22], 2], [[0.15, 0.15, 0.16], 1.5], [[0.62, 0.56, 0.45], 1]],
  dinghy: [[[0.15, 0.15, 0.16], 2], [[0.55, 0.45, 0.3], 1]],
  fishing: [[[0.85, 0.35, 0.08], 2], [[0.08, 0.2, 0.45], 2], [[0.6, 0.1, 0.08], 1.5], [[0.9, 0.9, 0.88], 1.5], [[0.12, 0.35, 0.22], 1]],
  ferry: [[[0.8, 0.12, 0.1], 2], [[0.06, 0.16, 0.4], 2], [[0.95, 0.7, 0.1], 1], [[0.1, 0.45, 0.4], 1]],
  tug: [[[0.95, 0.7, 0.1], 2], [[0.12, 0.12, 0.13], 2], [[0.8, 0.12, 0.1], 1.5], [[0.9, 0.9, 0.88], 1]],
  container: [[[0.9, 0.55, 0.1], 1], [[0.12, 0.3, 0.6], 1], [[0.8, 0.12, 0.1], 1], [[0.1, 0.1, 0.1], 1], [[0.9, 0.9, 0.9], 1], [[0.15, 0.45, 0.25], 1]],
  tanker: [[[0.9, 0.9, 0.88], 2], [[0.8, 0.12, 0.1], 1], [[0.1, 0.1, 0.1], 1], [[0.95, 0.7, 0.1], 1]],
};
function pick(list: [RGB, number][], u: number): RGB {
  let total = 0;
  for (const [, w] of list) total += w;
  let t = u * total;
  for (const [c, w] of list) if ((t -= w) < 0) return c;
  return list[list.length - 1][0];
}

/** How one boat looks: colours, and beam and height as shares of the model's (about ±8%). */
export type BoatLook = { hull: RGB; accent: RGB; beam: number; height: number };
export function boatLook(type: BoatType, seed: number): BoatLook {
  const h = hash32(seed ^ (BOAT_TYPES.indexOf(type) * 0x9e3779b1));
  const u = (shift: number) => ((h >>> shift) & 0xff) / 256;
  const hull = pick(HULLS[type], u(0)), accent = pick(ACCENTS[type], u(8));
  // A little weathering: the same white is never quite the same twice.
  const shade = 0.94 + 0.08 * u(16);
  return {
    hull: [hull[0] * shade, hull[1] * shade, hull[2] * shade],
    accent,
    beam: 0.92 + 0.16 * u(24),
    height: 0.95 + 0.1 * (((h >>> 4) & 0xff) / 256),
  };
}

/** The model for a live ship, by AIS ship type (ITU-R M.1371) and length (m; 0 unknown). */
export function boatForAis(kind: number, lenM: number): BoatType {
  if (kind === 30) return 'fishing';
  if (kind === 31 || kind === 32 || kind === 52) return 'tug';
  if (kind === 36) return lenM > 0 && lenM < 5 ? 'dinghy' : 'sail';
  if (kind >= 60 && kind < 70) return lenM > 0 && lenM < 25 ? 'motor' : 'ferry';
  if (kind >= 70 && kind < 80) return 'container';
  if (kind >= 80 && kind < 90) return 'tanker';
  if (kind === 37 || (kind >= 50 && kind < 60)) return lenM > 0 && lenM < 5 ? 'dinghy' : lenM > 0 && lenM < 9 ? 'runabout' : 'motor';
  // Unknown type: by size.
  if (lenM <= 0) return 'motor';
  return lenM < 5 ? 'dinghy' : lenM < 9 ? 'runabout' : lenM < 25 ? 'motor' : lenM < 45 ? 'tug' : lenM < 110 ? 'ferry' : 'container';
}

// ---- level of detail ------------------------------------------------------

/** Switch to a finer level when the boat's length covers more than this many CSS px. */
const LOD_PX = [220, 70, 18];
/** Hysteresis: a level is kept until the size is this share past its threshold. */
const HYST = 0.15;

/** The level (0 finest .. 3) for a boat px CSS pixels long, given the level
 *  it had (-1: none) and the governor's detail (1 full; lower switches to
 *  coarser levels nearer the eye). */
export function pickLod(px: number, prev: number, detail = 1) {
  const d = Math.max(0.2, detail);
  for (let l = 0; l < LOD_PX.length; l++) {
    let t = LOD_PX[l] / d;
    if (prev >= 0) t *= prev <= l ? 1 - HYST : 1 + HYST; // keep finer levels a little longer, take them a little later
    if (px > t) return l;
  }
  return LOD_PX.length;
}

/** The fleet's detail for a governor rung (engine.ts LADDER, 0 best .. 9):
 *  full on the top half of the ladder, then switching nearer each rung down. */
export function boatDetail(rung: number) {
  return rung <= 4 ? 1 : Math.max(0.4, 1 - 0.12 * (rung - 4));
}

// ---- models -----------------------------------------------------------------

/** Paint channels: 0 the part's own colour, 1 the boat's hull colour, 2 its accent. */
const PART: Record<string, RGB | number> = {
  hull: 1, accent: 2,
  deck: [0.78, 0.76, 0.7], white: [0.93, 0.93, 0.91], teak: [0.55, 0.38, 0.22], glass: [0.05, 0.07, 0.1],
  dark: [0.08, 0.08, 0.09], metal: [0.62, 0.63, 0.65], mast: [0.8, 0.8, 0.82], rig: [0.35, 0.35, 0.37],
  red: [0.55, 0.12, 0.1], rust: [0.38, 0.17, 0.12],
  cont0: [0.68, 0.2, 0.12], cont1: [0.12, 0.3, 0.55], cont2: [0.2, 0.45, 0.25], cont3: [0.8, 0.58, 0.15], cont4: [0.55, 0.56, 0.58],
};

/** Per type, its four levels' geometries (position, normal, color, paint, mast). */
export type BoatModels = Map<BoatType, THREE.BufferGeometry[]>;

/** One mesh of the GLB → its parts with colour, paint channel and mast axis per vertex. */
export function boatGeometry(parts: { geo: THREE.BufferGeometry; material: string }[]) {
  let nV = 0, nI = 0;
  const geos = parts.map(({ geo, material }) => {
    const g = geo.index ? geo : geo.setIndex([...Array(geo.attributes.position.count).keys()]);
    nV += g.attributes.position.count; nI += g.index!.count;
    return { g, material: material.split('.')[0] };
  });
  const pos = new Float32Array(nV * 3), nrm = new Float32Array(nV * 3), col = new Float32Array(nV * 3), paint = new Float32Array(nV), mast = new Float32Array(nV * 3);
  const idx = new Uint32Array(nI);
  let v = 0, i = 0;
  const box = new THREE.Box3();
  for (const { g, material } of geos) {
    const p = g.attributes.position, n = g.attributes.normal;
    const part = PART[material] ?? PART.white;
    // Masts: the vertical axis (x, z) and radius, for the shader's minimum width.
    let mx = 0, mz = 0, mr = 0;
    if (material === 'mast') {
      box.setFromBufferAttribute(p as THREE.BufferAttribute);
      mx = (box.min.x + box.max.x) / 2; mz = (box.min.z + box.max.z) / 2;
      mr = Math.max(1e-4, Math.min(box.max.x - box.min.x, box.max.z - box.min.z) / 2);
    }
    for (let k = 0; k < p.count; k++, v++) {
      pos[v * 3] = p.getX(k); pos[v * 3 + 1] = p.getY(k); pos[v * 3 + 2] = p.getZ(k);
      if (n) { nrm[v * 3] = n.getX(k); nrm[v * 3 + 1] = n.getY(k); nrm[v * 3 + 2] = n.getZ(k); }
      if (typeof part === 'number') { col[v * 3] = col[v * 3 + 1] = col[v * 3 + 2] = 1; paint[v] = part; }
      else { col[v * 3] = part[0]; col[v * 3 + 1] = part[1]; col[v * 3 + 2] = part[2]; }
      mast[v * 3] = mx; mast[v * 3 + 1] = mz; mast[v * 3 + 2] = mr;
    }
    const base = v - p.count, ix = g.index!;
    for (let k = 0; k < ix.count; k++) idx[i++] = base + ix.getX(k);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setAttribute('paint', new THREE.BufferAttribute(paint, 1));
  out.setAttribute('mast', new THREE.BufferAttribute(mast, 3));
  out.setIndex(new THREE.BufferAttribute(nV > 65535 ? idx : Uint16Array.from(idx), 1));
  out.computeBoundingSphere();
  return out;
}

let models: Promise<BoatModels> | null = null;
/** Loads (once) and unpacks the boat models: one GLB, Draco-compressed (decoder in /draco/). */
export function loadBoatModels(url = BOATS_URL): Promise<BoatModels> {
  return (models ??= (async () => {
    const [{ GLTFLoader }, { DRACOLoader }] = await Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('three/examples/jsm/loaders/DRACOLoader.js'),
    ]);
    const draco = new DRACOLoader().setDecoderPath('/draco/');
    const gltf = await new GLTFLoader().setDRACOLoader(draco).loadAsync(url);
    draco.dispose();
    gltf.scene.updateMatrixWorld(true);
    const byName = new Map<string, { geo: THREE.BufferGeometry; material: string }[]>();
    gltf.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      // A multi-material mesh loads as a group of meshes, one per material.
      let named: THREE.Object3D = m;
      while (named.parent && !/_lod\d$/.test(named.name)) named = named.parent;
      const material = (Array.isArray(m.material) ? m.material[0] : m.material).name;
      const list = byName.get(named.name) ?? [];
      list.push({ geo: m.geometry.clone().applyMatrix4(m.matrixWorld), material });
      byName.set(named.name, list);
    });
    const out: BoatModels = new Map();
    for (const t of BOAT_TYPES) {
      const lods: THREE.BufferGeometry[] = [];
      for (let l = 0; l < LODS; l++) {
        const parts = byName.get(t + '_lod' + l);
        if (!parts) throw new Error('boats.glb has no ' + t + '_lod' + l);
        lods.push(boatGeometry(parts));
      }
      out.set(t, lods);
    }
    return out;
  })().catch((e) => { models = null; throw e; }));
}

// ---- drawing ----------------------------------------------------------------

const VS = /* glsl */ `${COMMON}${WAVES}${WATER_EDGE}
in vec3 position;
in vec3 normal;
in vec3 color;
in float paint;
in vec3 mast;
in mat4 instanceMatrix;
in vec3 instanceColor;
in vec4 iAccent; // w: negative for fixed height, zero in slips, positive mooring phase
uniform float uMoorHeading;
uniform vec2 uTrim; // bow up, heel to the right (rad): the boat being driven (groundRide.ts)
uniform float uBoatDetail;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform float uPxAngle;
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
void main() {
  vec3 p = position;
  // Masts never thinner than about a pixel: widen about the mast's axis.
  if (mast.z > 0.0) {
    vec3 o = (instanceMatrix * vec4(mast.x, p.y, mast.y, 1.0)).xyz;
    float d = length(o - uEye);
    float r = mast.z * length(instanceMatrix[0].xyz);
    float k = clamp(0.6 * d * uPxAngle / r, 1.0, 60.0);
    p.xz = mast.xy + (p.xz - mast.xy) * k;
  }
  vec3 origin = instanceMatrix[3].xyz;
  mat3 basis = mat3(instanceMatrix);
  if (iAccent.w > 0.0) {
    float yaw = uMoorHeading + 0.14 * sin(uTime * 0.041 + iAccent.w);
    float c = cos(yaw), s = sin(yaw);
    basis = mat3(c, 0., s, 0., 1., 0., -s, 0., c) * basis;
  }
  // One rigid pose per instance. Sample WATER_VS at the waterline centre,
  // including horizontal Gerstner drift, refraction, LOD and bake crossfade.
  vec2 uv = origin.xz / uExtent;
  float L = length(basis[2]), d = distance(origin, uEye);
  float amount = 1.0 - smoothstep(850.0, 1800.0, d / uBoatDetail);
  if (amount > 0.0 && uAerial < 1.0 && iAccent.w >= 0.0 &&
      all(greaterThanEqual(uv, vec2(0.0))) && all(lessThanEqual(uv, vec2(1.0)))) {
    float depth = uLevel - softElev(uv);
    if (depth > 0.0) {
      Surf surf = waves(uv, origin.xz, depth, gridAt(origin));
      amount *= windowEdgeK(origin.xz);
      origin += surf.disp * amount;
      // Pitch and roll follow the tangent plane. Limit heel on a plunging
      // lip and damp the slope on long ships spanning several wave faces.
      vec3 up = normalize(cross(surf.tz, surf.tx));
      vec2 tilt = up.xz * amount / (max(0.85, up.y) + L * 0.012);
      vec3 y = normalize(vec3(tilt.x, 1.0, tilt.y));
      vec3 x = normalize(cross(y, basis[2]));
      basis = mat3(x * length(basis[0]), y * length(basis[1]), cross(x, y) * L);
    }
  }
  if (uTrim != vec2(0.0)) {
    // About the stern quarter, in metres: the hull's scales differ by axis.
    vec3 size = vec3(length(basis[0]), length(basis[1]), length(basis[2])), q = p * size;
    float cp = cos(uTrim.x), sp = sin(uTrim.x), cr = cos(uTrim.y), sr = sin(uTrim.y), aft = 0.3 * size.z;
    q.z -= aft;
    q = vec3(q.x, cp * q.y - sp * q.z, sp * q.y + cp * q.z);
    q.z += aft;
    p = vec3(cr * q.x + sr * q.y, cr * q.y - sr * q.x, q.z) / size;
  }
  vec4 w = vec4(origin + basis * p, 1.0);
  // The earth's curve, as the terrain draws it.
  vec2 dc = w.xz - uEye.xz;
  w.y -= dot(dc, dc) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vN = basis * normal;
  vCol = paint < 0.5 ? color : paint < 1.5 ? instanceColor : iAccent.rgb;
  // Below the waterline: antifouling, darker.
  if (position.y < -0.004) vCol *= 0.45;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec3 vCol;
out highp vec4 fragColor;
void main() {
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  float lambert = max(dot(n, uSun), 0.0);
  vec3 V = normalize(uEye - vPos);
  float spec = pow(max(dot(reflect(-uSun, n), V), 0.0), 40.0) * 0.25;
  vec3 direct = uSunColor * sunShadow(vPos, n);
  vec3 light = uAmbient * (0.75 + 0.35 * n.y) + direct * lambert;
  // At night: a faint warm glow (cabin and deck lights) so boats still read.
  vec3 col = vCol * light + direct * spec + vCol * vec3(1.0, 0.85, 0.6) * uNight * 0.2;
  fragColor = vec4(mix(col, hazeColor(vPos), hazeAt(vPos) * 0.7), 1.0);
}`;

/** What the last update drew: boats per level, and in all. */
export type FleetStats = { drawn: number; lods: number[]; triangles: number };

/** Draws a set of boats: one instanced mesh per type and level, each boat
 *  in the level its size on screen calls for. Add it to the scene's layers
 *  and call update() once a frame. Static boats cost a loop over them when
 *  the camera moves, and no uploads when it doesn't. */
export class BoatFleet extends THREE.Group {
  /** Governor detail (boatDetail): 1 full, lower switches to coarser levels nearer. */
  detail = 1;
  /** Water level (m) for boats without their own y, and the scene's vertical exaggeration. */
  level = 0;
  exag = 1;
  /** Farthest drawn (m from the eye). */
  maxDistance = 40_000;
  readonly material: THREE.RawShaderMaterial;
  readonly depth: THREE.RawShaderMaterial;
  private meshes = new Map<BoatType, THREE.InstancedMesh[]>();
  private list: BoatInstance[] = [];
  get instances(): readonly BoatInstance[] { return this.list; }
  /** Per boat: its matrix at the water level 0 (y added per frame), colours, last level. */
  private mats = new Float32Array(0);
  private cols = new Float32Array(0);
  private lod = new Int8Array(0);
  private frustum = new THREE.Frustum();
  private pv = new THREE.Matrix4();
  private sphere = new THREE.Sphere();
  private lastKey: number[] = [];
  private dirty = true;
  stats: FleetStats = { drawn: 0, lods: [0, 0, 0, 0], triangles: 0 };

  constructor(private models: BoatModels, shared: Record<string, THREE.IUniform>) {
    super();
    this.name = 'boats';
    this.material = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide,
      uniforms: { ...shared, uPxAngle: { value: 0.001 }, uMoorHeading: { value: 0 }, uBoatDetail: { value: 1 }, uTrim: { value: new THREE.Vector2() } },
    });
    this.depth = depthMaterial(this.material);
  }

  /** The boats to draw (replaces the last set). */
  set(list: BoatInstance[]) {
    this.list = list;
    const n = list.length;
    this.mats = new Float32Array(n * 16);
    this.cols = new Float32Array(n * 6);
    this.lod = new Int8Array(n).fill(-1);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), o = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const count = new Map<BoatType, number>();
    for (let i = 0; i < n; i++) {
      const b = list[i], look = boatLook(b.type, b.seed);
      q.setFromAxisAngle(up, -b.heading);
      s.set(b.length * look.beam, b.length * look.height, b.length);
      m.compose(o.set(b.x, 0, b.z), q, s).toArray(this.mats, i * 16);
      this.cols.set(look.hull, i * 6);
      this.cols.set(look.accent, i * 6 + 3);
      count.set(b.type, (count.get(b.type) ?? 0) + 1);
    }
    // Meshes sized for this set: each level could hold every boat of its type.
    for (const t of BOAT_TYPES) {
      const want = count.get(t) ?? 0, have = this.meshes.get(t);
      if (have && have[0].instanceMatrix.count >= want && want > 0) continue;
      if (have) for (const mesh of have) { this.remove(mesh); mesh.geometry.dispose(); mesh.dispose(); }
      this.meshes.delete(t);
      if (!want) continue;
      const cap = Math.ceil(want * 1.25);
      this.meshes.set(t, this.models.get(t)!.map((g, l) => {
        const mesh = new THREE.InstancedMesh(g, this.material, cap);
        mesh.name = t + '_lod' + l;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
        // The accent colour rides on its own instanced attribute, per mesh (the geometry is shared between meshes of a level only).
        mesh.geometry = g.clone();
        mesh.geometry.setAttribute('iAccent', new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage));
        mesh.userData.caster = 'boat';
        mesh.boundingSphere = new THREE.Sphere();
        mesh.count = 0;
        mesh.visible = false;
        mesh.frustumCulled = false; // culled per boat in update()
        mesh.matrixAutoUpdate = false;
        this.add(mesh);
        return mesh;
      }));
    }
    this.dirty = true;
  }

  /** Live fixes usually move the same roster. Keep the palettes, LOD
   * history and buffer allocations until a hull arrives or leaves. */
  move(list: BoatInstance[]) {
    if (list.length !== this.list.length || list.some((b, i) =>
      this.list[i].seed !== b.seed || this.list[i].type !== b.type)) {
      this.set(list.slice());
      return;
    }
    for (let i = 0; i < list.length; i++) {
      const b = list[i], prev = this.list[i], m = this.mats, j = i * 16;
      if (b.heading !== prev.heading || b.length !== prev.length) {
        const c = Math.cos(b.heading), s = Math.sin(b.heading);
        const ratio = b.length / prev.length;
        const beam = Math.hypot(m[j], m[j + 2]) * ratio;
        m[j] = c * beam; m[j + 2] = s * beam; m[j + 5] *= ratio;
        m[j + 8] = -s * b.length; m[j + 10] = c * b.length;
      }
      m[j + 12] = b.x; m[j + 14] = b.z;
      this.list[i] = b;
    }
    this.dirty = true;
  }

  /** Re-buckets the boats by level for this camera (skipped when nothing moved).
   *  pxAngle: radians per CSS pixel (vertical field of view / CSS height). */
  update(camera: THREE.Camera, pxAngle: number) {
    const key = [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, pxAngle, this.detail, this.level, this.exag, this.maxDistance];
    if (!this.dirty && key.length === this.lastKey.length && key.every((v, i) => v === this.lastKey[i])) return this.stats;
    this.lastKey = key;
    this.dirty = false;
    this.material.uniforms.uBoatDetail.value = this.detail;
    (this.material.uniforms.uPxAngle.value as number) = pxAngle;
    this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    const ex = camera.matrixWorld.elements[12], ey = camera.matrixWorld.elements[13], ez = camera.matrixWorld.elements[14];
    const counts = new Map<THREE.InstancedMesh, number>();
    for (const list of this.meshes.values()) for (const mesh of list) {
      counts.set(mesh, 0);
      mesh.boundingSphere!.makeEmpty();
      mesh.userData.pose = 0;
      mesh.userData.floating = false;
    }
    const stats: FleetStats = { drawn: 0, lods: [0, 0, 0, 0], triangles: 0 };
    const { mats, cols, lod, list } = this;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      const y = (b.y ?? this.level) * this.exag;
      const dx = b.x - ex, dy = y - ey, dz = b.z - ez;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      // Bound: the hull and (sailboats) the mast above it.
      this.sphere.center.set(b.x, y + b.length * 0.4, b.z);
      this.sphere.radius = b.length;
      if (d > this.maxDistance || !this.frustum.intersectsSphere(this.sphere)) { lod[i] = -1; continue; }
      const px = b.length / Math.max(1e-3, d * pxAngle);
      const l = (lod[i] = pickLod(px, lod[i], this.detail));
      const mesh = this.meshes.get(b.type)![l];
      // Reuse the visible instances for the near depth pass. The model's
      // unit sphere alone says nothing about where these boats are.
      const data = mesh.userData;
      const floating = b.y === undefined && (b.swing || d < 1800 * this.detail);
      if (floating) {
        data.floating = true;
        this.sphere.radius += 8 * this.exag; // wave displacement
      }
      mesh.boundingSphere!.union(this.sphere);
      // Camera drift and repeated AIS fixes can repack identical matrices.
      // Hash actual poses at decimetre precision to retain the map then.
      const position = Math.imul(Math.round(b.x * 10), 73856093)
        ^ Math.imul(Math.round(b.z * 10), 19349663) ^ Math.imul(Math.round(y * 10), 83492791);
      data.pose = Math.imul(data.pose ^ position ^ b.seed, 16777619)
        ^ Math.round(b.heading * 1000) ^ (Math.round(b.length * 10) << 16);
      const k = counts.get(mesh)!;
      const M = mesh.instanceMatrix.array as Float32Array;
      M.set(mats.subarray(i * 16, i * 16 + 16), k * 16);
      M[k * 16 + 13] = y;
      (mesh.instanceColor!.array as Float32Array).set(cols.subarray(i * 6, i * 6 + 3), k * 3);
      const phase = b.y !== undefined ? -1 : b.swing ? 0.01 + (b.seed & 1023) * (Math.PI / 512) : 0;
      mesh.geometry.attributes.iAccent.setXYZW(k, cols[i * 6 + 3], cols[i * 6 + 4], cols[i * 6 + 5], phase);
      counts.set(mesh, k + 1);
      stats.drawn++; stats.lods[l]++;
      stats.triangles += (mesh.geometry.index!.count / 3);
    }
    for (const [mesh, n] of counts) {
      mesh.count = n;
      // Three uploads geometry and binds the material before it checks
      // instance count. Keep unused LODs out of all render lists.
      mesh.visible = n > 0;
      for (const a of [mesh.instanceMatrix, mesh.instanceColor!, mesh.geometry.attributes.iAccent as THREE.InstancedBufferAttribute]) {
        a.clearUpdateRanges();
        if (n) { a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
      }
    }
    return (this.stats = stats);
  }

  dispose() {
    for (const list of this.meshes.values()) for (const mesh of list) { mesh.geometry.dispose(); mesh.dispose(); }
    this.meshes.clear();
    this.depth.dispose();
    this.material.dispose();
    this.removeFromParent();
  }
}
