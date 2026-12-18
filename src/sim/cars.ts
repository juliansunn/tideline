// Road traffic for explore mode: cars and trucks driving the real roads
// (OpenStreetMap, from the detail tiles: detailBuild.ts roadsOf) at the
// density and speed typical for the local hour and weekday (data/roadDemand.ts),
// following the timeline, so scrubbing to 8 am fills the freeways. Not live
// traffic: a prediction from usual patterns. Each lane is a loop of cars that
// follow the one ahead and stop at junctions: at the traffic lights and stop
// signs mapped in OpenStreetMap (signals.ts) once they've loaded, and until
// then (or where none are mapped) guessed: lights where main roads cross, stop
// signs where side streets meet them. Headlights and tail lights
// (brighter when braking) at night.

import * as THREE from 'three';
import { COMMON } from './shaders';
import type { Scene } from './scene';
import type { Detail } from './detail';
import { ROAD_CLASSES, ROAD_HEAD } from './detailBuild';
import { demand, localTime, type RoadClass } from '../data/roadDemand';
import { controlsIn, toLocal, type LocalControl } from './signals';

const MAX_CARS = 5000, MAX_TRUCKS = 1200;
/** No cars with the camera farther than this (m): they'd be under a pixel. */
const CAR_FAR = 6000;
/** Smallest drawn length as a share of the distance from the eye. */
const MIN_CAR = 0.0035;
const CAR_LEN = 4.6, TRUCK_LEN = 16;
/** Trucks' share of vehicles by class. */
const TRUCKS = [0.07, 0.05, 0.03, 0.02, 0.01, 0.0, 0.04];
/** Share of the demand model's vehicles drawn, by class: side streets thinned hard (few cars, less to draw). */
const DENSITY = [1, 1, 1, 0.75, 0.4, 0.12, 1];
/** Car following (IDM): comfortable accel, braking (m/s²), standstill gap (m), time headway (s). */
const ACC = 1.6, BRAKE = 2.5, GAP0 = 2, HEADWAY = 1.2;
/** Signal cycle (s): green, then amber, then all-red, for each of two phases. */
const CYCLE = 60, GREEN = 26, AMBER = 3;
/** A mapped light this near a junction's centre is its (m: dual carriageways map one per approach). */
const SIGNAL_R = 30;
/** A mapped stop or give-way sign up to this far along a leg from the junction (m), this near its line, is that leg's. */
const SIGN_R = 25, SIGN_SIDE = 8;
/** Stop line this far before the junction's centre (m); a stop sign holds a car this long (s). */
const SETBACK = 7, STOP_HOLD = 1.5;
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
  fragColor = vec4(mix(col, hazeColor(vPos), hazeAt(vPos)), 1.0);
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

/** Junction control on a lane's approach: traffic light (phase 0 or 1 of the junction's cycle) or stop sign. */
type Stop = { s: number; kind: 'signal' | 'stop'; phase: number; offset: number };
/** Ground re-reads (Scene.groundAt) per frame, at most (reground): points, and ms. */
const REGROUND = 2000, REGROUND_MS = 2;
type Car = { s: number; v: number; h: number; /** last stop sign served (s along the lane) */ done: number; wait: number; brake: boolean };
type Lane = {
  cls: number;
  /** points (tile-local metres; y: ground in metres) and distance along at each */
  pts: Float32Array; cum: Float32Array; L: number;
  bridge: boolean; seed: number;
  /** demand multiplier: 1 in town, down to a quarter in open country (roadsOf) */
  busy: number;
  /** on a bridge: the deck's heights as built (pts' y is lifted from these, as the deck's drawing is: BUILDING_VS) */
  deck: Float32Array | null;
  /** bounds (tile-local) */
  x0: number; z0: number; x1: number; z1: number;
  /** cars on it now, how far the loop has slid (m), its speed (m/s) */
  n: number; v: number;
  /** stop lines in order along the lane; the cars on it, in order */
  stops: Stop[]; cars: Car[];
};
type RoadTile = {
  key: string; size: number; lanes: Lane[]; /** middle of its lanes (tile-local) */ mx: number; mz: number;
  /** mapped controls (tile-local), once fetched; next retry time after failure */
  ctl: LocalControl[] | null; retryAt: number; slot: string;
};

/** Offset a polyline (x, y, z triples) to the right of its direction by d metres. */
function offsetRight(p: Float32Array, d: number) {
  const n = p.length / 3, out = new Float32Array(p.length);
  for (let i = 0; i < n; i++) {
    let nx = 0, nz = 0;
    for (let a = Math.max(0, i - 1), b = a + 1; a <= i && b < n; a++, b++) {
      const dx = p[b * 3] - p[a * 3], dz = p[b * 3 + 2] - p[a * 3 + 2], l = Math.hypot(dx, dz) || 1;
      nx += -dz / l; nz += dx / l;
    }
    const l = Math.hypot(nx, nz) || 1;
    out[i * 3] = p[i * 3] + (nx / l) * d; out[i * 3 + 1] = p[i * 3 + 1]; out[i * 3 + 2] = p[i * 3 + 2] + (nz / l) * d;
  }
  return out;
}

type Leg = { road: number; dir: number; cls: number; hx: number; hz: number };
type Junction = {
  legs: Leg[]; /** a main road's axis there (unit) */ ax: number; az: number; signals: boolean; offset: number;
  /** mapped controls known for the tile (else guessed); roads with a stop or give-way sign here; an all-way stop */
  mapped: boolean; signed: Set<number>; allStop: boolean;
};
/** A point to 0.1 m as one number (a string each was most of junctionsOf's time). */
const KZ = 2 ** 22, vkey = (x: number, z: number) => (Math.round(x * 10) + KZ / 2) * KZ + Math.round(z * 10) + KZ / 2;
/** Main roads (they get lights where they cross): trunk to tertiary, ramps. */
const MAIN = (c: number) => (c >= 1 && c <= 4) || c === 6;

/** Where roads meet (OpenStreetMap ways sharing a node: same point): three or more legs out of one point. */
export function junctionsOf(a: Float32Array, ctl: LocalControl[] | null = null) {
  // How many legs each point has; only those with three or more are looked at again.
  const count = new Map<number, number>();
  for (let i = 0; i < a.length; ) {
    const n = a[i], o = i + ROAD_HEAD;
    i = o + n * 3;
    if (n < 2) continue;
    for (let k = 0; k < n; k++) {
      const key = vkey(a[o + k * 3], a[o + k * 3 + 2]);
      count.set(key, (count.get(key) ?? 0) + (k > 0 && k < n - 1 ? 2 : 1));
    }
  }
  const at = new Map<number, Leg[]>();
  for (let i = 0, road = 0; i < a.length; road++) {
    const n = a[i], code = a[i + 1];
    const p = a.subarray(i + ROAD_HEAD, i + ROAD_HEAD + n * 3);
    i += ROAD_HEAD + n * 3;
    for (let k = 0; k < n; k++) {
      const key = vkey(p[k * 3], p[k * 3 + 2]);
      if (!(count.get(key)! >= 3)) continue;
      let legs = at.get(key);
      for (const o of [k - 1, k + 1]) {
        if (o < 0 || o >= n) continue;
        const hx = p[o * 3] - p[k * 3], hz = p[o * 3 + 2] - p[k * 3 + 2], l = Math.hypot(hx, hz) || 1;
        if (!legs) at.set(key, (legs = []));
        legs.push({ road, dir: o < k ? 1 : -1, cls: code, hx: hx / l, hz: hz / l });
      }
    }
  }
  // Bin controls once so each junction checks only nearby signs.
  const nearby = new Map<number, LocalControl[]>();
  for (const c of ctl ?? []) {
    const x = Math.floor(c.x / SIGNAL_R), z = Math.floor(c.z / SIGNAL_R);
    for (let i = x - 1; i <= x + 1; i++) for (let j = z - 1; j <= z + 1; j++) {
      const key = i * KZ + j;
      let bin = nearby.get(key);
      if (!bin) nearby.set(key, bin = []);
      bin.push(c);
    }
  }
  const out = new Map<number, Junction>();
  for (const [key, legs] of at) {
    if (legs.length < 3) continue;
    const main = legs.filter((g) => MAIN(g.cls)).sort((p, q) => p.cls - q.cls);
    // Lights where main roads cross (main legs not all along one line); a main road through a side street has priority.
    const lead = main[0] ?? legs[0];
    let signals = !ctl && main.some((g) => Math.abs(g.hx * lead.hx + g.hz * lead.hz) < 0.8);
    const kx = Math.floor(key / KZ) - KZ / 2, kz = (key % KZ) - KZ / 2;
    const jx = kx / 10, jz = kz / 10, signed = new Set<number>();
    let allStop = false;
    if (ctl) {
      const bin = Math.floor(jx / SIGNAL_R) * KZ + Math.floor(jz / SIGNAL_R);
      for (const c of nearby.get(bin) ?? []) {
        const dx = c.x - jx, dz = c.z - jz, d = Math.hypot(dx, dz);
        if (c.kind === 'signal') { if (d < SIGNAL_R) signals = true; continue; }
        if (d > SIGN_R) continue;
        if (c.all) allStop = true;
        // The leg it stands on: along it from the junction, near its line.
        for (const g of legs) {
          const along = dx * g.hx + dz * g.hz, side = Math.abs(dx * g.hz - dz * g.hx);
          if (along > -2 && side < SIGN_SIDE) signed.add((g.road + 1) * g.dir);
        }
      }
    }
    out.set(key, { legs, ax: lead.hx, az: lead.hz, signals, offset: hash(kx * 0.013 + kz * 0.71) * CYCLE, mapped: !!ctl, signed, allStop });
  }
  return out;
}

/** What a lane of this class (on this road) meets at a junction: lights, a stop sign or nothing (it has priority, or a freeway). */
function control(jn: Junction, cls: number, road: number, dir: number): Stop['kind'] | null {
  if (cls === 0) return null;
  // The other roads' legs (a plain loop: this runs for every lane at every junction).
  let merging = true, best = 0;
  for (const g of jn.legs) {
    if (g.road === road) continue;
    if (g.cls !== 0 && g.cls !== 6) merging = false;
    if (MAIN(g.cls)) best = 1;
  }
  if (merging) return null; // merging on and off freeways
  if (jn.signals) return 'signal';
  if (jn.allStop || jn.signed.has((road + 1) * dir)) return 'stop';
  const mine = MAIN(cls) ? 1 : 0;
  if (mine < best) return 'stop';
  if (jn.mapped) return null;
  // Side streets meeting: half are all-way stops.
  return !mine && hash(jn.offset * 3.7) < 0.5 ? 'stop' : null;
}

/** A tile's packed roads (roadsOf) → lanes, keeping to the right (or left). */
export function lanesOf(a: Float32Array, leftHand: boolean, ctl: LocalControl[] | null = null): Lane[] {
  const lanes: Lane[] = [];
  const junctions = junctionsOf(a, ctl);
  for (let i = 0, road = 0; i < a.length; road++) {
    const n = a[i], code = a[i + 1], oneway = a[i + 2], w = a[i + 3], bridge = a[i + 4] === 1, seed = a[i + 5], mapped = a[i + 6], busy = a[i + 7];
    i += ROAD_HEAD;
    const raw = a.slice(i, i + n * 3);
    i += n * 3;
    const jns: Array<Junction | undefined> = [];
    for (let k = 0; k < n; k++) jns.push(junctions.get(vkey(raw[k * 3], raw[k * 3 + 2])));
    // Heights the worker couldn't sample: from the nearest that it could (bridges: between the ends).
    const ok: number[] = [];
    for (let k = 0; k < n; k++) if (Number.isFinite(raw[k * 3 + 1])) ok.push(k);
    for (let k = 0; k < n; k++) {
      if (Number.isFinite(raw[k * 3 + 1])) continue; // bridges: the deck's height (roadsOf)
      if (bridge && ok.length) {
        const h0 = raw[ok[0] * 3 + 1], h1 = raw[ok[ok.length - 1] * 3 + 1];
        raw[k * 3 + 1] = Math.max(raw[k * 3 + 1] || 0, h0 + ((h1 - h0) * k) / Math.max(1, n - 1));
      } else raw[k * 3 + 1] = ok.length ? raw[ok.reduce((b, j) => (Math.abs(j - k) < Math.abs(b - k) ? j : b), ok[0]) * 3 + 1] : 0;
    }
    const dirs = oneway === 0 ? [1, -1] : [oneway];
    const per = mapped || (oneway === 0 ? LANES_TWOWAY[code] : LANES_ONEWAY[code]);
    for (const dir of dirs) {
      const line = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) { const j = dir > 0 ? k : n - 1 - k; line[k * 3] = raw[j * 3]; line[k * 3 + 1] = raw[j * 3 + 1]; line[k * 3 + 2] = raw[j * 3 + 2]; }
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
        // Stop lines where this lane runs into a controlled junction (not where it leaves one).
        const stops: Stop[] = [];
        for (let k = 1; k < n; k++) {
          const jn = jns[dir > 0 ? k : n - 1 - k];
          if (!jn) continue;
          const kind = control(jn, code, road, dir);
          if (!kind) continue;
          const hx = pts[k * 3] - pts[k * 3 - 3], hz = pts[k * 3 + 2] - pts[k * 3 - 1];
          const ax = Math.abs(hx * jn.ax + hz * jn.az) / (Math.hypot(hx, hz) || 1);
          const s = cum[k] - SETBACK;
          if (s > 4 && (!stops.length || s > stops[stops.length - 1].s + 8)) stops.push({ s, kind, phase: ax > 0.707 ? 0 : 1, offset: jn.offset });
        }
        lanes.push({ cls: code, pts, cum, L: cum[n - 1], bridge, deck: bridge ? pts.filter((_, q) => q % 3 === 1) : null, seed: hash(seed * 97 + j * 13 + dir), busy, x0, z0, x1, z1, n: 0, v: 0, stops, cars: [] });
      }
    }
  }
  return lanes;
}

/** Add cars into the widest gaps, or take some out, to reach the lane's count; kept in order along it. */
function fill(l: Lane) {
  const cs = l.cars;
  if (!cs.length && l.n > 0) {
    for (let k = 0; k < l.n; k++) cs.push({ s: ((k + 0.35 * hash(l.seed * 1000 + k)) * l.L) / l.n, v: l.v, h: hash(l.seed * 1000 + k), done: -1, wait: 0, brake: false });
    return;
  }
  while (cs.length > l.n) cs.splice(Math.floor(hash(l.seed + cs.length) * cs.length), 1);
  while (cs.length < l.n) {
    let at = 0, wide = -1;
    for (let k = 0; k < cs.length; k++) {
      const g = (k + 1 < cs.length ? cs[k + 1].s : cs[0].s + l.L) - cs[k].s;
      if (g > wide) { wide = g; at = k; }
    }
    const s = cs.length ? (cs[at].s + wide / 2) % l.L : hash(l.seed) * l.L;
    const car: Car = { s, v: l.v, h: hash(l.seed * 1000 + cs.length * 7.3 + s), done: -1, wait: 0, brake: false };
    const i = cs.findIndex((c) => c.s > s);
    cs.splice(i < 0 ? cs.length : i, 0, car);
  }
}

/** Is a light red for this approach (amber counts if the car can still stop)? */
function red(st: Stop, T: number, dist: number, v: number) {
  const u = (T + st.offset + st.phase * (CYCLE / 2)) % CYCLE;
  if (u < GREEN) return false;
  // Too close to stop (it went on amber): carry on through.
  return dist > (v * v) / (2 * (u < GREEN + AMBER ? 4 : 7));
}

/** One step of the lane's cars: each follows the one ahead (IDM) and stops for red lights and stop signs. */
/** step()'s accelerations, reused (grown as needed). */
let accBuf = new Float32Array(64);
export function step(l: Lane, dt: number, T: number) {
  const cs = l.cars, n = cs.length;
  if (!n) return;
  const v0 = l.v * 1.12;
  if (accBuf.length < n) accBuf = new Float32Array(n * 2);
  const acc = accBuf;
  for (let i = 0; i < n; i++) {
    const c = cs[i], half = (c.h < TRUCKS[l.cls] ? TRUCK_LEN : CAR_LEN) / 2;
    const ahead = i + 1 < n ? cs[i + 1] : cs[0];
    const aheadS = i + 1 < n ? ahead.s : ahead.s + l.L;
    let gap = n > 1 ? aheadS - (ahead.h < TRUCKS[l.cls] ? TRUCK_LEN : CAR_LEN) / 2 - (c.s + half) : 1e9, dv = n > 1 ? c.v - ahead.v : 0;
    // The next stop line, if it holds this car: a still obstacle nearer than the car ahead.
    for (const st of l.stops) {
      if (st.s < c.s + half - 0.5) continue;
      const d = st.s - (c.s + half);
      const hold = st.kind === 'signal' ? red(st, T, d, c.v) : c.done !== st.s;
      if (hold && d < gap) { gap = d; dv = c.v; }
      if (st.kind === 'stop' && hold && d < GAP0 + 1 && c.v < 0.4 && (c.wait += dt) > STOP_HOLD) { c.done = st.s; c.wait = 0; }
      break;
    }
    const want = GAP0 + Math.max(0, c.v * HEADWAY + (c.v * dv) / (2 * Math.sqrt(ACC * BRAKE)));
    acc[i] = ACC * (1 - (c.v / v0) ** 4 - (want / Math.max(0.1, gap)) ** 2);
  }
  for (let i = 0; i < n; i++) {
    const c = cs[i];
    c.brake = acc[i] < -0.8;
    c.v = Math.max(0, c.v + Math.max(-9, acc[i]) * dt);
    c.s += c.v * dt;
  }
  // Off the end: round to the start (the lane is a loop), keeping the order.
  while (cs.length && cs[cs.length - 1].s >= l.L) {
    const c = cs.pop()!;
    c.s -= l.L; c.done = -1; c.wait = 0;
    cs.unshift(c);
  }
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
  /** seconds driven (the lights' clock) */
  private T = 0;
  private palette = COLOURS.map(([p, h]) => [p, new THREE.Color(h)] as const);
  private cabs = ['#e9eaec', '#8f1d1d', '#1f3d78', '#141518'].map((h) => new THREE.Color(h));
  /** refresh(): the clock it last read (s, zone); the local time is re-read only when it moves. */
  private clockAt = NaN;
  private clockTz = '';
  private hour = 0;
  private day = 0;
  /** reground(): the tile being re-read and where in it (lane, point). */
  private regrounding: { key: string; lane: number; k: number } | null = null;
  /** update()'s nearest-first order: tile distances, reused. */
  private order: Array<{ r: ReturnType<Detail['roadTiles']>[number]; d: number }> = [];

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

  private asking = false;
  private nextAsk = 0;

  /** Fetch a tile's mapped controls, then rebuild its lanes' stop lines (the cars stay where they are). */
  private ask(r: ReturnType<Detail['roadTiles']>[number]) {
    const tile = this.tiles.get(r.key)!;
    this.asking = true;
    this.nextAsk = Date.now() + 5000; // Pace lookups while flying across new tiles.
    const [w, n, e, s] = r.box;
    controlsIn(s, w, n, e, () => this.tiles.get(r.key) === tile)
      .then((cs) => {
        const t = this.tiles.get(r.key);
        if (t !== tile) return;
        if (!cs) { t.retryAt = Date.now() + 30_000; return; }
        t.ctl = toLocal(cs, w, n, r.sx, r.sy);
        const fresh = lanesOf(r.roads, this.leftHand(), t.ctl);
        if (fresh.length === t.lanes.length) {
          // Preserve regrounded heights, live car positions and demand state.
          fresh.forEach((l, i) => { t.lanes[i].stops = l.stops; });
        }
      })
      .finally(() => { this.asking = false; });
  }

  /** Keep a lane set per detail tile (rebuilt tiles with the same roads keep
   *  theirs). One new tile's a frame: a dense one's lanes take tens of ms. */
  private sync(list: ReturnType<Detail['roadTiles']>) {
    const seen = new Set<string>();
    let built = false;
    for (const r of list) {
      seen.add(r.key);
      const had = this.tiles.get(r.key);
      if (built || (had && had.size === r.roads.length)) continue;
      built = true;
      const ctl = had?.ctl ?? null;
      const lanes = lanesOf(r.roads, this.leftHand(), ctl);
      let mx = 0, mz = 0;
      for (const l of lanes) { mx += (l.x0 + l.x1) / 2; mz += (l.z0 + l.z1) / 2; }
      this.tiles.set(r.key, { key: r.key, size: r.roads.length, lanes, mx: mx / Math.max(1, lanes.length), mz: mz / Math.max(1, lanes.length), slot: '', ctl, retryAt: had?.retryAt ?? 0 });
    }
    for (const k of this.tiles.keys()) if (!seen.has(k)) this.tiles.delete(k);
  }

  /** Counts and speeds for the local quarter hour; recomputed when it changes, and for new tiles. */
  private refresh() {
    const { t, tz } = this.clock();
    // Slots are a quarter hour: no need to read the zone's clock more than every 30 s of it.
    if (!this.slot || tz !== this.clockTz || Math.abs(t - this.clockAt) >= 30) {
      this.clockAt = t;
      this.clockTz = tz;
      ({ hour: this.hour, day: this.day } = localTime(t, tz));
      this.slot = `${this.day}:${Math.floor(this.hour * 4)}`;
    }
    const { hour, day } = this;
    for (const tile of this.tiles.values()) {
      if (tile.slot === this.slot) continue;
      tile.slot = this.slot;
      for (const l of tile.lanes) {
        const mult = (0.7 + 0.6 * l.seed) * l.busy;
        const d = demand(ROAD_CLASSES[l.cls] as RoadClass, hour, day, mult);
        l.v = d.speed * (0.92 + 0.16 * hash(l.seed * 31));
        l.n = Math.floor((l.L / d.gap) * DENSITY[l.cls] + hash(l.seed * 17));
        fill(l);
      }
    }
  }

  /** Re-read the drawn ground under lanes near the view, a tile at a time
   *  (the terrain sharpens as it loads), at most REGROUND points a frame. */
  private reground(list: ReturnType<Detail['roadTiles']>, cx: number, cz: number) {
    const now = performance.now();
    let job = this.regrounding;
    if (!job) {
      if (now - this.resample < 400 || !list.length) return;
      let best: (typeof list)[number] | null = null, bd = Infinity;
      for (const r of list) {
        const tile = this.tiles.get(r.key);
        if (!tile || (tile as RoadTile & { grounded?: number }).grounded! > now - 8000) continue;
        const d = Math.hypot(r.ox + 1200 - cx, r.oz + 1200 - cz);
        if (d < bd) { bd = d; best = r; }
      }
      if (!best) return;
      (this.tiles.get(best.key)! as RoadTile & { grounded?: number }).grounded = now;
      job = this.regrounding = { key: best.key, lane: 0, k: 0 };
    }
    const tile = this.tiles.get(job.key), r = list.find((x) => x.key === job.key);
    if (!tile || !r) { this.regrounding = null; return; }
    const sc = this.scene;
    let budget = REGROUND;
    const until = performance.now() + REGROUND_MS;
    for (; job.lane < tile.lanes.length; job.lane++, job.k = 0) {
      const l = tile.lanes[job.lane], n = l.pts.length / 3;
      for (; job.k < n; job.k++) {
        if (budget-- <= 0 || (budget % 16 === 0 && performance.now() > until)) return;
        const k = job.k;
        const g = sc.groundAt(r.ox + l.pts[k * 3] * r.kx, r.oz + l.pts[k * 3 + 2] * r.kz);
        if (g === null || !Number.isFinite(g)) continue;
        // A deck is drawn never under the drawn ground (BUILDING_VS): its cars likewise, so they stay on it, not inside.
        l.pts[k * 3 + 1] = l.deck ? Math.max(l.deck[k], g + 0.25) : g;
      }
    }
    this.regrounding = null;
    this.resample = now;
  }

  update() {
    const sc = this.scene, far = sc.farField;
    const nowMs = performance.now();
    const dt = this.prev ? Math.min(0.1, (nowMs - this.prev) / 1000) : 0;
    this.prev = nowMs;
    this.T += dt;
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
    this.lightMat.uniforms.uPx.value = sc.canvas.width / Math.max(1, sc.cssW);
    const cm = this.carMesh.instanceMatrix.array as Float32Array, tm = this.truckMesh.instanceMatrix.array as Float32Array;
    const cc = this.carMesh.instanceColor!.array as Float32Array, tc = this.truckMesh.instanceColor!.array as Float32Array;
    const LP = this.lights.geometry.attributes.position.array as Float32Array, LC = this.lights.geometry.attributes.color.array as Float32Array;
    let nc = 0, nt = 0, nl = 0;
    const light = (x: number, y: number, z: number, r: number, g: number, b: number) => {
      LP[nl * 3] = x; LP[nl * 3 + 1] = y; LP[nl * 3 + 2] = z; LC[nl * 3] = r; LC[nl * 3 + 1] = g; LC[nl * 3 + 2] = b; nl++;
    };
    // Nearest tiles first, so the vehicle budget goes where you're looking.
    const order = this.order;
    order.length = 0;
    for (const r of list) { const t = this.tiles.get(r.key); order.push({ r, d: t ? Math.hypot(r.ox + t.mx * r.kx - cx, r.oz + t.mz * r.kz - cz) : Infinity }); }
    order.sort((a, b) => a.d - b.d);
    // Reuse the render order. Request only the nearest missing tile in range.
    if (!this.asking && Date.now() >= this.nextAsk) {
      const now = Date.now();
      for (const { r, d } of order) {
        if (d > R + 1500) break;
        const t = this.tiles.get(r.key);
        if (t && !t.ctl && t.retryAt <= now && t.lanes.length) { this.ask(r); break; }
      }
    }
    outer: for (const { r } of order) {
      const tile = this.tiles.get(r.key);
      if (!tile) continue;
      for (const l of tile.lanes) {
        if (!l.cars.length) continue;
        // Lanes out of reach: wait there, drawn and driven again when near.
        const bx0 = r.ox + l.x0 * r.kx, bx1 = r.ox + l.x1 * r.kx, bz0 = r.oz + l.z0 * r.kz, bz1 = r.oz + l.z1 * r.kz;
        const dx = Math.max(bx0 - cx, 0, cx - bx1), dz = Math.max(bz0 - cz, 0, cz - bz1);
        if (dx * dx + dz * dz > R2) continue;
        if (dt > 0) { const k = dt > 0.05 ? 2 : 1; for (let j = 0; j < k; j++) step(l, dt / k, this.T); }
        const P = l.pts, C = l.cum;
        let seg = 0;
        for (const car of l.cars) {
          const hk = car.h, s = Math.min(car.s, l.L - 0.01);
          if (C[seg] > s) seg = 0;
          while (seg < C.length - 2 && C[seg + 1] < s) seg++;
          const sl = C[seg + 1] - C[seg] || 1, f = Math.max(0, (s - C[seg]) / sl);
          const ax = P[seg * 3], az = P[seg * 3 + 2], bx = P[seg * 3 + 3], bz = P[seg * 3 + 5];
          const x = r.ox + (ax + (bx - ax) * f) * r.kx, z = r.oz + (az + (bz - az) * f) * r.kz;
          const gy = P[seg * 3 + 1] + (P[seg * 3 + 4] - P[seg * 3 + 1]) * f;
          if ((x - cx) ** 2 + (z - cz) ** 2 > R2) continue;
          const y = gy * exag;
          const truck = hk < TRUCKS[l.cls];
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
            const col = this.cabs[cab < 0.4 ? 0 : cab < 0.6 ? 1 : cab < 0.8 ? 2 : 3];
            tc[nt * 3] = col.r; tc[nt * 3 + 1] = col.g; tc[nt * 3 + 2] = col.b;
            nt++;
          } else {
            const p = hash(hk * 5.3);
            const pal = this.palette;
            let ci = 0;
            while (ci < pal.length - 1 && p > pal[ci][0]) ci++;
            const col = pal[ci][1];
            cc[nc * 3] = col.r; cc[nc * 3 + 1] = col.g; cc[nc * 3 + 2] = col.b;
            nc++;
          }
          if (night) {
            // A pair each end: headlights (brighter, drawn bigger) and tail lights.
            const h = (len / 2) * sz, ly = y + 0.7 * sz, sx = -hz * 0.7 * sz, sz2 = hx * 0.7 * sz;
            const tr = car.brake ? 1 : 0.55;
            light(x + hx * h - sx, ly, z + hz * h - sz2, 1.6, 1.5, 1.25);
            light(x - hx * h - sx, ly, z - hz * h - sz2, tr, 0.06 * tr, 0.04 * tr);
            light(x + hx * h + sx, ly, z + hz * h + sz2, 1.6, 1.5, 1.25);
            light(x - hx * h + sx, ly, z - hz * h + sz2, tr, 0.06 * tr, 0.04 * tr);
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
    this.tiles.clear();
    for (const m of [this.carMesh, this.truckMesh]) { this.scene.layers.remove(m); m.geometry.dispose(); m.dispose(); }
    this.scene.layers.remove(this.lights);
    this.lights.geometry.dispose();
    this.lightMat.dispose();
    this.mat.dispose();
  }
}
