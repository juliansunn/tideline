// Road traffic for explore mode: cars and trucks driving the real roads
// (OpenStreetMap, from the detail tiles: detailBuild.ts roadsOf) at the
// density and speed typical for the local hour and weekday (data/roadDemand.ts),
// following the timeline, so scrubbing to 8 am fills the freeways. Not live
// traffic: a prediction from usual patterns. Each lane is a loop of evenly
// spaced cars sliding along it; headlights and tail lights at night.

import * as THREE from 'three';
import { COMMON } from './shaders';
import type { Scene } from './scene';
import type { Detail } from './detail';
import { ROAD_CLASSES } from './detailBuild';
import { demand, localTime, type RoadClass } from '../data/roadDemand';

const MAX_CARS = 5000, MAX_TRUCKS = 1200;
/** No cars with the camera farther than this (m): they'd be under a pixel. */
const CAR_FAR = 6000;
/** Smallest drawn length as a share of the distance from the eye. */
const MIN_CAR = 0.0035;
const CAR_LEN = 4.6, TRUCK_LEN = 16;
/** Trucks' share of vehicles by class. */
const TRUCKS = [0.07, 0.05, 0.03, 0.02, 0.01, 0.0, 0.04];
/** Lanes each way: one-way carriageways, two-way roads (by class code). */
const LANES_ONEWAY = [3, 2, 2, 1, 1, 1, 1], LANES_TWOWAY = [2, 2, 2, 1, 1, 1, 1];
/** Where traffic keeps left (lon0, lat0, lon1, lat1). */
const LEFT_HAND: Array<[number, number, number, number]> = [
  [-11, 49.8, 2, 61], [129, 30, 146, 46], [112, -44, 154, -10], [166, -48, 179, -34], [68, 6, 90, 36], [16, -35, 33, -22],
];
/** Car colours as people buy them (white, black, greys and silver lead). */
const COLOURS: Array<[number, string]> = [
  [0.24, '#e9eaec'], [0.43, '#141518'], [0.58, '#5d6168'], [0.71, '#a9adb3'], [0.8, '#1f3d78'], [0.88, '#8f1d1d'],
  [0.92, '#2c4a3a'], [0.95, '#6b4a2b'], [0.98, '#c9b27c'], [1, '#d8a21b'],
];

const VS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 normal;
in vec3 color;
in float paint;
in mat4 instanceMatrix;
in vec3 instanceColor;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
void main() {
  vec4 w = instanceMatrix * vec4(position, 1.0);
  vec2 dc = w.xz - uEye.xz;
  w.y -= dot(dc, dc) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vN = mat3(instanceMatrix) * normal;
  vCol = mix(color, instanceColor, paint);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec3 vCol;
out highp vec4 fragColor;
void main() {
  vec3 n = normalize(vN);
  float lambert = max(dot(n, uSun), 0.0);
  vec3 V = normalize(uEye - vPos);
  float spec = pow(max(dot(reflect(-uSun, n), V), 0.0), 40.0) * 0.5;
  vec3 col = vCol * (uAmbient * (0.75 + 0.35 * n.y) + uSunColor * lambert) + uSunColor * spec;
  fragColor = vec4(mix(col, uFogColor, hazeAt(vPos)), 1.0);
}`;

const LVS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 color;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform float uPx;
out vec3 vC;
out float vA;
void main() {
  vec3 w = position;
  vec2 dc = w.xz - uEye.xz;
  w.y -= dot(dc, dc) / (2.0 * 6371000.0);
  vec4 v = viewMatrix * vec4(w, 1.0);
  gl_Position = projectionMatrix * v;
  gl_Position.z -= 0.001 * gl_Position.w;
  float d = max(1.0, -v.z);
  vC = color;
  vA = smoothstep(0.05, 0.5, uNight) * (1.0 - hazeAt(w) * 0.7);
  gl_PointSize = vA < 0.01 ? 0.0 : uPx * clamp(1600.0 / d, 2.2, 6.0) * (color.g > 1.0 ? 1.5 : 1.0);
}`;

const LFS = /* glsl */ `
precision highp float;
in vec3 vC;
in float vA;
out highp vec4 fragColor;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = exp(-r * r * 4.0) * vA;
  if (a < 0.01) discard;
  fragColor = vec4(min(vC, vec3(1.0)) + vec3(exp(-r * r * 25.0) * 0.4), min(1.0, a * max(1.0, vC.g)));
}`;

/** Boxes into one geometry: [w, h, l, x, y, z, colour or null (painted)]. Nose toward -z, wheels on y = 0. */
function boxes(parts: Array<[number, number, number, number, number, number, [number, number, number] | null]>) {
  const pos: number[] = [], nrm: number[] = [], col: number[] = [], paint: number[] = [];
  for (const [w, h, l, x, y, z, c] of parts) {
    const g = new THREE.BoxGeometry(w, h, l).translate(x, y + h / 2, z).toNonIndexed();
    pos.push(...(g.attributes.position.array as Float32Array));
    nrm.push(...(g.attributes.normal.array as Float32Array));
    for (let k = 0; k < g.attributes.position.count; k++) { col.push(...(c ?? [1, 1, 1])); paint.push(c ? 0 : 1); }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.setAttribute('paint', new THREE.Float32BufferAttribute(paint, 1));
  return out;
}
const GLASS: [number, number, number] = [0.05, 0.06, 0.08], TYRE: [number, number, number] = [0.04, 0.04, 0.04];
const carGeometry = () => boxes([
  [1.8, 0.75, 4.5, 0, 0.3, 0, null],            // body
  [1.62, 0.5, 2.3, 0, 1.05, 0.25, GLASS],       // cabin glass
  [1.58, 0.06, 2.0, 0, 1.55, 0.3, null],        // roof
  [1.9, 0.5, 0.75, 0, 0.0, -1.35, TYRE],        // front wheels
  [1.9, 0.5, 0.75, 0, 0.0, 1.35, TYRE],         // rear wheels
]);
const truckGeometry = () => boxes([
  [2.5, 2.2, 2.4, 0, 0.9, -6.6, null],           // cab
  [2.3, 0.7, 0.4, 0, 2.0, -7.62, GLASS],         // windscreen
  [2.6, 3.0, 12.8, 0, 1.1, 1.4, [0.86, 0.87, 0.88]], // trailer
  [2.6, 0.9, 15.6, 0, 0.0, 0.0, TYRE],           // wheels and chassis
]);

const hash = (n: number) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

type Lane = {
  cls: number;
  /** points (tile-local metres; y: ground in metres) and distance along at each */
  pts: Float32Array; cum: Float32Array; L: number;
  bridge: boolean; seed: number;
  /** bounds (tile-local) */
  x0: number; z0: number; x1: number; z1: number;
  /** cars on it now, how far the loop has slid (m), its speed (m/s) */
  n: number; off: number; v: number;
};
type RoadTile = { key: string; size: number; lanes: Lane[]; /** middle of its lanes (tile-local) */ mx: number; mz: number };

/** Offset a polyline (x, y, z triples) to the right of its direction by d metres. */
function offsetRight(p: number[], d: number) {
  const n = p.length / 3, out = new Float32Array(p.length);
  for (let i = 0; i < n; i++) {
    let nx = 0, nz = 0;
    for (const [a, b] of [[i - 1, i], [i, i + 1]]) {
      if (a < 0 || b >= n) continue;
      const dx = p[b * 3] - p[a * 3], dz = p[b * 3 + 2] - p[a * 3 + 2], l = Math.hypot(dx, dz) || 1;
      nx += -dz / l; nz += dx / l;
    }
    const l = Math.hypot(nx, nz) || 1;
    out[i * 3] = p[i * 3] + (nx / l) * d; out[i * 3 + 1] = p[i * 3 + 1]; out[i * 3 + 2] = p[i * 3 + 2] + (nz / l) * d;
  }
  return out;
}

/** A tile's packed roads (roadsOf) → lanes, keeping to the right (or left). */
export function lanesOf(a: Float32Array, leftHand: boolean): Lane[] {
  const lanes: Lane[] = [];
  for (let i = 0; i < a.length;) {
    const n = a[i], code = a[i + 1], oneway = a[i + 2], w = a[i + 3], bridge = a[i + 4] === 1, seed = a[i + 5];
    i += 6;
    const raw = Array.from(a.subarray(i, i + n * 3));
    i += n * 3;
    // Heights the worker couldn't sample: from the nearest that it could (bridges: between the ends).
    const ok = [...Array(n).keys()].filter((k) => Number.isFinite(raw[k * 3 + 1]));
    for (let k = 0; k < n; k++) {
      if (Number.isFinite(raw[k * 3 + 1]) && !bridge) continue;
      if (bridge && ok.length) {
        const h0 = raw[ok[0] * 3 + 1], h1 = raw[ok[ok.length - 1] * 3 + 1];
        raw[k * 3 + 1] = Math.max(raw[k * 3 + 1] || 0, h0 + ((h1 - h0) * k) / Math.max(1, n - 1));
      } else raw[k * 3 + 1] = ok.length ? raw[ok.reduce((b, j) => (Math.abs(j - k) < Math.abs(b - k) ? j : b), ok[0]) * 3 + 1] : 0;
    }
    const dirs = oneway === 0 ? [1, -1] : [oneway];
    const per = oneway === 0 ? LANES_TWOWAY[code] : LANES_ONEWAY[code];
    for (const dir of dirs) {
      const line: number[] = [];
      for (let k = 0; k < n; k++) { const j = dir > 0 ? k : n - 1 - k; line.push(raw[j * 3], raw[j * 3 + 1], raw[j * 3 + 2]); }
      for (let j = 0; j < per; j++) {
        let d = oneway === 0 ? ((j + 0.5) * (w / 2)) / per : -w / 2 + ((j + 0.5) * w) / per;
        if (leftHand) d = -d;
        const pts = offsetRight(line, d), cum = new Float32Array(n);
        let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
        for (let k = 0; k < n; k++) {
          if (k) cum[k] = cum[k - 1] + Math.hypot(pts[k * 3] - pts[k * 3 - 3], pts[k * 3 + 2] - pts[k * 3 - 1]);
          x0 = Math.min(x0, pts[k * 3]); x1 = Math.max(x1, pts[k * 3]); z0 = Math.min(z0, pts[k * 3 + 2]); z1 = Math.max(z1, pts[k * 3 + 2]);
        }
        if (cum[n - 1] < 15) continue;
        lanes.push({ cls: code, pts, cum, L: cum[n - 1], bridge, seed: hash(seed * 97 + j * 13 + dir), x0, z0, x1, z1, n: 0, off: 0, v: 0 });
      }
    }
  }
  return lanes;
}

export class Cars {
  enabled = true;
  private tiles = new Map<string, RoadTile>();
  private carMesh: THREE.InstancedMesh;
  private truckMesh: THREE.InstancedMesh;
  private mat: THREE.RawShaderMaterial;
  private lights: THREE.Points;
  private lightMat: THREE.RawShaderMaterial;
  private slot = '';
  private prev = 0;
  private resample = 0;
  private c = new THREE.Color();
  private palette = COLOURS.map(([p, h]) => [p, new THREE.Color(h)] as const);

  constructor(private scene: Scene, private detail: Detail, private clock: () => { t: number; tz: string }) {
    this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, uniforms: { ...scene.shared } });
    this.carMesh = this.mesh(carGeometry(), MAX_CARS);
    this.truckMesh = this.mesh(truckGeometry(), MAX_TRUCKS);
    const nL = (MAX_CARS + MAX_TRUCKS) * 4;
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nL * 3), 3).setUsage(THREE.DynamicDrawUsage));
    lg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(nL * 3), 3).setUsage(THREE.DynamicDrawUsage));
    lg.setDrawRange(0, 0);
    this.lightMat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: LVS, fragmentShader: LFS, transparent: true, depthWrite: false, uniforms: { ...scene.shared, uPx: { value: 1 } } });
    this.lights = new THREE.Points(lg, this.lightMat);
    this.lights.frustumCulled = false;
    this.lights.matrixAutoUpdate = false;
    this.lights.renderOrder = 2;
    scene.layers.add(this.lights);
  }

  private mesh(g: THREE.BufferGeometry, n: number) {
    const m = new THREE.InstancedMesh(g, this.mat, n);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.setColorAt(0, new THREE.Color(1, 1, 1));
    m.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    this.scene.layers.add(m);
    return m;
  }

  private leftHand() {
    const far = this.scene.farField;
    if (!far) return false;
    const [lon, lat] = far.lonLat(this.scene.camera.target[0], this.scene.camera.target[2]);
    return LEFT_HAND.some(([a, b, c, d]) => lon >= a && lon <= c && lat >= b && lat <= d);
  }

  /** Keep a lane set per detail tile (rebuilt tiles with the same roads keep theirs). */
  private sync(list: ReturnType<Detail['roadTiles']>) {
    const seen = new Set<string>();
    for (const r of list) {
      seen.add(r.key);
      const had = this.tiles.get(r.key);
      if (had && had.size === r.roads.length) continue;
      const lanes = lanesOf(r.roads, this.leftHand());
      let mx = 0, mz = 0;
      for (const l of lanes) { mx += (l.x0 + l.x1) / 2; mz += (l.z0 + l.z1) / 2; }
      this.tiles.set(r.key, { key: r.key, size: r.roads.length, lanes, mx: mx / Math.max(1, lanes.length), mz: mz / Math.max(1, lanes.length) });
      this.slot = ''; // new lanes need their counts
    }
    for (const k of this.tiles.keys()) if (!seen.has(k)) this.tiles.delete(k);
  }

  /** Counts and speeds for the local quarter hour; recomputed when it changes. */
  private refresh() {
    const { t, tz } = this.clock();
    const { hour, day } = localTime(t, tz);
    const slot = `${day}:${Math.floor(hour * 4)}`;
    if (slot === this.slot) return;
    this.slot = slot;
    for (const tile of this.tiles.values())
      for (const l of tile.lanes) {
        const mult = 0.7 + 0.6 * l.seed;
        const d = demand(ROAD_CLASSES[l.cls] as RoadClass, hour, day, mult);
        l.v = d.speed * (0.92 + 0.16 * hash(l.seed * 31));
        l.n = Math.floor(l.L / d.gap + hash(l.seed * 17));
      }
  }

  /** Re-read the drawn ground under lanes near the view, a few tiles a second (the terrain sharpens as it loads). */
  private reground(list: ReturnType<Detail['roadTiles']>, cx: number, cz: number) {
    if (performance.now() - this.resample < 400 || !list.length) return;
    this.resample = performance.now();
    const sc = this.scene;
    let best: (typeof list)[number] | null = null, bd = Infinity;
    for (const r of list) {
      const tile = this.tiles.get(r.key);
      if (!tile || (tile as RoadTile & { grounded?: number }).grounded! > performance.now() - 8000) continue;
      const d = Math.hypot(r.ox + 1200 - cx, r.oz + 1200 - cz);
      if (d < bd) { bd = d; best = r; }
    }
    if (!best) return;
    const tile = this.tiles.get(best.key)! as RoadTile & { grounded?: number };
    tile.grounded = performance.now();
    for (const l of tile.lanes) {
      if (l.bridge) continue;
      for (let k = 0; k < l.pts.length / 3; k++) {
        const g = sc.groundAt(best.ox + l.pts[k * 3] * best.kx, best.oz + l.pts[k * 3 + 2] * best.kz);
        if (g !== null && Number.isFinite(g)) l.pts[k * 3 + 1] = g;
      }
    }
  }

  update() {
    const sc = this.scene, far = sc.farField;
    const nowMs = performance.now();
    const dt = this.prev ? Math.min(0.1, (nowMs - this.prev) / 1000) : 0;
    this.prev = nowMs;
    const on = this.enabled && !!far && sc.camera.distance < CAR_FAR;
    this.carMesh.visible = this.truckMesh.visible = this.lights.visible = on;
    if (!on) return;
    const list = this.detail.roadTiles();
    this.sync(list);
    this.refresh();
    const cx = sc.camera.target[0], cz = sc.camera.target[2];
    this.reground(list, cx, cz);
    const eye = sc.shared.uEye.value as THREE.Vector3, exag = sc.exag;
    const R = Math.max(1200, Math.min(5000, sc.camera.distance * 2.2)), R2 = R * R;
    const night = (sc.shared.uNight.value as number) > 0.05;
    this.lightMat.uniforms.uPx.value = sc.canvas.width / Math.max(1, sc.canvas.clientWidth);
    const cm = this.carMesh.instanceMatrix.array as Float32Array, tm = this.truckMesh.instanceMatrix.array as Float32Array;
    const cc = this.carMesh.instanceColor!.array as Float32Array, tc = this.truckMesh.instanceColor!.array as Float32Array;
    const LP = this.lights.geometry.attributes.position.array as Float32Array, LC = this.lights.geometry.attributes.color.array as Float32Array;
    let nc = 0, nt = 0, nl = 0;
    const light = (x: number, y: number, z: number, r: number, g: number, b: number) => {
      LP[nl * 3] = x; LP[nl * 3 + 1] = y; LP[nl * 3 + 2] = z; LC[nl * 3] = r; LC[nl * 3 + 1] = g; LC[nl * 3 + 2] = b; nl++;
    };
    // Nearest tiles first, so the vehicle budget goes where you're looking.
    const dist = (r: (typeof list)[number]) => { const t = this.tiles.get(r.key); return t ? Math.hypot(r.ox + t.mx * r.kx - cx, r.oz + t.mz * r.kz - cz) : Infinity; };
    list.sort((a, b) => dist(a) - dist(b));
    outer: for (const r of list) {
      const tile = this.tiles.get(r.key);
      if (!tile) continue;
      for (const l of tile.lanes) {
        if (l.n <= 0) continue;
        l.off = (l.off + l.v * dt) % l.L;
        // Lanes out of reach: slide on, draw nothing.
        const bx0 = r.ox + l.x0 * r.kx, bx1 = r.ox + l.x1 * r.kx, bz0 = r.oz + l.z0 * r.kz, bz1 = r.oz + l.z1 * r.kz;
        const dx = Math.max(bx0 - cx, 0, cx - bx1), dz = Math.max(bz0 - cz, 0, cz - bz1);
        if (dx * dx + dz * dz > R2) continue;
        const step = l.L / l.n, P = l.pts, C = l.cum;
        let seg = 0;
        for (let k = 0; k < l.n; k++) {
          const hk = hash(l.seed * 1000 + k);
          let s = (k + 0.35 * hk) * step + l.off;
          if (s >= l.L) s -= l.L;
          // Segment: lanes are short, a walk from the last one or a restart.
          if (C[seg] > s) seg = 0;
          while (seg < C.length - 2 && C[seg + 1] < s) seg++;
          const sl = C[seg + 1] - C[seg] || 1, f = (s - C[seg]) / sl;
          const ax = P[seg * 3], az = P[seg * 3 + 2], bx = P[seg * 3 + 3], bz = P[seg * 3 + 5];
          const x = r.ox + (ax + (bx - ax) * f) * r.kx, z = r.oz + (az + (bz - az) * f) * r.kz;
          const gy = P[seg * 3 + 1] + (P[seg * 3 + 4] - P[seg * 3 + 1]) * f;
          if ((x - cx) ** 2 + (z - cz) ** 2 > R2) continue;
          const y = gy * exag;
          const truck = hash(hk * 7.7) < TRUCKS[l.cls];
          if (truck ? nt >= MAX_TRUCKS : nc >= MAX_CARS) { if (nc >= MAX_CARS && nt >= MAX_TRUCKS) break outer; continue; }
          let hx = (bx - ax) * r.kx, hz = (bz - az) * r.kz;
          const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
          const d = Math.hypot(x - eye.x, y - eye.y, z - eye.z);
          const len = truck ? TRUCK_LEN : CAR_LEN;
          const sz = Math.max(1, (d * MIN_CAR) / len);
          // Nose (-z) along the lane: a turn about y with sin = -hx, cos = -hz, scaled.
          const sn = -hx * sz, cs = -hz * sz, M = truck ? tm : cm, o = (truck ? nt : nc) * 16;
          M[o] = cs; M[o + 1] = 0; M[o + 2] = -sn; M[o + 3] = 0;
          M[o + 4] = 0; M[o + 5] = sz; M[o + 6] = 0; M[o + 7] = 0;
          M[o + 8] = sn; M[o + 9] = 0; M[o + 10] = cs; M[o + 11] = 0;
          M[o + 12] = x; M[o + 13] = y + 0.05; M[o + 14] = z; M[o + 15] = 1;
          if (truck) {
            const cab = hash(hk * 3.1);
            this.c.set(cab < 0.4 ? '#e9eaec' : cab < 0.6 ? '#8f1d1d' : cab < 0.8 ? '#1f3d78' : '#141518');
            tc[nt * 3] = this.c.r; tc[nt * 3 + 1] = this.c.g; tc[nt * 3 + 2] = this.c.b;
            nt++;
          } else {
            const p = hash(hk * 5.3);
            const col = this.palette.find(([q]) => p <= q)![1];
            cc[nc * 3] = col.r; cc[nc * 3 + 1] = col.g; cc[nc * 3 + 2] = col.b;
            nc++;
          }
          if (night) {
            // A pair each end: headlights (brighter, drawn bigger) and tail lights.
            const h = (len / 2) * sz, ly = y + 0.7 * sz, sx = -hz * 0.7 * sz, sz2 = hx * 0.7 * sz;
            for (const s of [-1, 1]) {
              light(x + hx * h + sx * s, ly, z + hz * h + sz2 * s, 1.6, 1.5, 1.25);
              light(x - hx * h + sx * s, ly, z - hz * h + sz2 * s, 1, 0.06, 0.04);
            }
          }
        }
      }
    }
    for (const [m, n] of [[this.carMesh, nc], [this.truckMesh, nt]] as const) {
      m.count = n;
      m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, n * 16); m.instanceMatrix.needsUpdate = true;
      m.instanceColor!.clearUpdateRanges(); m.instanceColor!.addUpdateRange(0, n * 3); m.instanceColor!.needsUpdate = true;
    }
    const lg = this.lights.geometry;
    lg.setDrawRange(0, nl);
    for (const k of ['position', 'color']) {
      const a = lg.attributes[k] as THREE.BufferAttribute;
      a.clearUpdateRanges(); a.addUpdateRange(0, nl * 3); a.needsUpdate = true;
    }
  }

  /** Vehicles drawn now. */
  get counts() {
    return { cars: this.carMesh.count, trucks: this.truckMesh.count };
  }

  dispose() {
    for (const m of [this.carMesh, this.truckMesh]) { this.scene.layers.remove(m); m.geometry.dispose(); m.dispose(); }
    this.scene.layers.remove(this.lights);
    this.lights.geometry.dispose();
    this.lightMat.dispose();
    this.mat.dispose();
  }
}
