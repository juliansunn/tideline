// Live traffic for explore mode: real aircraft (adsb.lol) and ships
// (aisstream, via /api/traffic/sea) drawn as two instanced meshes. Fixes
// arrive every few seconds; between them each one is dead-reckoned along
// its velocity, and a new fix is eased into over a second or so instead of
// snapping. Models grow with distance so they stay visible from high up.

import * as THREE from 'three';
import { COMMON } from './shaders';
import type { Scene } from './scene';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { advance, type Plane, type Ship } from '../data/traffic';
import { aircraftKind, airlineOf, FAMILIES, privateColour, type Family } from '../data/aircraftTypes';

/** Instances per aircraft family (most traffic is narrow-body). */
const MAX_PER_FAMILY: Record<Family, number> = { narrow: 250, wide: 120, quad: 40, regional: 120, rearjet: 120, turboprop: 80, light: 150, heli: 60 };
/** Pick radius around a plane on screen (CSS px). */
const PICK_PX = 18;
const EARTH_R = 6_371_000;
const MAX_SHIPS = 600;
const AIR_MS = 5000;
const SEA_MS = 15000;
/** Planes not in a reply for this long are dropped (s). */
const PLANE_TTL = 30;
/** How fast a new fix's correction fades (s). */
const EASE = 1.2;
/** Farthest drawn (m from the eye). */
const FAR_M = 160_000;
/** Smallest drawn size as a share of the distance from the eye. */
const MIN_PLANE = 0.011, MIN_SHIP = 0.008;
/** The same with "Highlight planes" on. */
const MIN_PLANE_HI = 0.026;
/** Lights per plane: nav left (red), right (green), tail (white), beacons
 *  top and bottom (red), strobes left and right (white), and the highlight ring. */
const LIGHTS = 8;

const VS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 normal;
in vec3 color;
in float paint;
in vec4 spin;
in mat4 instanceMatrix;
in vec3 instanceColor;
in vec3 iBody;
in vec4 iBelly;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform float uClock;
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
void main() {
  vec3 p = position, nn = normal;
  // Propellers and rotors turn about their hub while the aircraft is moving
  // (spin.w: 1 nose axis, 2 vertical, 3 sideways).
  if (spin.w > 0.5 && iBelly.w > 0.5) {
    float a = uClock * (spin.w < 1.5 ? 29.0 : spin.w < 2.5 ? 11.0 : 41.0);
    mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a));
    vec3 q = p - spin.xyz;
    if (spin.w < 1.5) { q.xy = r * q.xy; nn.xy = r * nn.xy; }
    else if (spin.w < 2.5) { q.xz = r * q.xz; nn.xz = r * nn.xz; }
    else { q.yz = r * q.yz; nn.yz = r * nn.yz; }
    p = q + spin.xyz;
  }
  vec4 w = instanceMatrix * vec4(p, 1.0);
  // The earth's curve, as the terrain draws it: far traffic sinks with the ground.
  vec2 dc = w.xz - uEye.xz;
  w.y -= dot(dc, dc) / (2.0 * 6371000.0);
  vPos = w.xyz;
  vN = mat3(instanceMatrix) * nn;
  // paint: 0 the part's own colour, 1 tail (airline), 2 upper body, 3 belly.
  vCol = paint < 0.5 ? color : paint < 1.5 ? instanceColor : paint < 2.5 ? iBody : iBelly.rgb;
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
  float spec = pow(max(dot(reflect(-uSun, n), V), 0.0), 30.0) * 0.4;
  vec3 light = uAmbient * (0.75 + 0.35 * n.y) + uSunColor * lambert;
  // At night: a warm glow (cabin and deck lights) so traffic still reads.
  vec3 col = vCol * light + uSunColor * spec + vCol * vec3(1.0, 0.85, 0.6) * uNight * 0.35;
  fragColor = vec4(mix(col, hazeColor(vPos), hazeAt(vPos) * 0.7), 1.0);
}`;

// Navigation lights, beacons, strobes and the highlight ring, as points.
const LVS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 color;
in vec2 kind; // type (0 steady, 1 beacon, 2 strobe, 3 ring), phase
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform float uClock;
uniform float uPx;
out vec3 vC;
out float vA;
out float vRing;
void main() {
  vec3 w = position;
  vec2 dc = w.xz - uEye.xz;
  w.y -= dot(dc, dc) / (2.0 * 6371000.0);
  vec4 v = viewMatrix * vec4(w, 1.0);
  gl_Position = projectionMatrix * v;
  gl_Position.z -= 0.002 * gl_Position.w; // in front of the wingtip it sits on
  float d = max(1.0, -v.z), t = fract(uClock + kind.y);
  float a;
  if (kind.x < 0.5) a = 0.08 + 0.92 * uNight;                              // nav: hard to see by day
  else if (kind.x < 1.5) a = step(t, 0.1) * (0.35 + 0.65 * uNight);         // beacon: ~1 Hz blink
  else if (kind.x < 2.5) { float u = fract(t * 0.85); a = step(u, 0.04) + step(0.11, u) * step(u, 0.15); } // strobe: double flash
  else a = 1.0;
  vRing = step(2.5, kind.x);
  vC = color;
  vA = a * (1.0 - hazeAt(w) * 0.6);
  gl_PointSize = a < 0.01 ? 0.0 : uPx * (vRing > 0.5 ? 24.0 : clamp(3000.0 / d, 3.0, 7.0) * (kind.x > 0.5 ? 1.5 : 1.0));
}`;

const LFS = /* glsl */ `
precision highp float;
in vec3 vC;
in float vA;
in float vRing;
out highp vec4 fragColor;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  if (vRing > 0.5) {
    // A white ring with a dark edge reads over sea, sky and city alike.
    float ring = smoothstep(0.62, 0.7, r) * (1.0 - smoothstep(0.86, 0.94, r));
    float edge = smoothstep(0.5, 0.62, r) * (1.0 - smoothstep(0.94, 1.0, r));
    float a = max(ring, edge * 0.45);
    if (a < 0.01) discard;
    fragColor = vec4(mix(vec3(0.05), vC, ring / max(a, 1e-3)), a * vA);
    return;
  }
  float a = exp(-r * r * 4.0) * vA;
  if (a < 0.01) discard;
  fragColor = vec4(mix(vC, vec3(1.0), exp(-r * r * 30.0) * 0.6), a);
}`;

/** A model part: its geometry, a fixed colour or a paint channel (1 tail,
 *  2 body, 3 belly), and how it spins (0 not, 1 nose axis, 2 vertical, 3 sideways). */
type Part = { g: THREE.BufferGeometry; col?: THREE.Color; ch?: number; spin?: number };

/** Merge parts into one geometry with colour, paint channel and spin hub per vertex. */
function merge(parts: Part[], normals = true) {
  const pos: number[] = [], nrm: number[] = [], col: number[] = [], paint: number[] = [], spin: number[] = [];
  for (const { g: g0, col: c, ch = 0, spin: sp = 0 } of parts) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    if (normals || !g.attributes.normal) g.computeVertexNormals();
    const hub = new THREE.Vector3();
    if (sp) { g.computeBoundingBox(); g.boundingBox!.getCenter(hub); }
    pos.push(...(g.attributes.position.array as Float32Array));
    nrm.push(...(g.attributes.normal.array as Float32Array));
    for (let k = 0; k < g.attributes.position.count; k++) {
      col.push(c?.r ?? 1, c?.g ?? 1, c?.b ?? 1);
      paint.push(c ? 0 : ch || 1);
      spin.push(hub.x, hub.y, hub.z, sp);
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  out.setAttribute('paint', new THREE.Float32BufferAttribute(paint, 1));
  out.setAttribute('spin', new THREE.Float32BufferAttribute(spin, 4));
  return out;
}

/** A ship 1 unit long: pointed bow toward -z, hull painted per instance, white superstructure aft. */
function shipGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, -0.5); s.lineTo(0.08, -0.32); s.lineTo(0.08, 0.46); s.lineTo(0.06, 0.5); s.lineTo(-0.06, 0.5); s.lineTo(-0.08, 0.46); s.lineTo(-0.08, -0.32); s.closePath();
  const hull = new THREE.ExtrudeGeometry(s, { depth: 0.07, bevelEnabled: false }).rotateX(Math.PI / 2).translate(0, 0.05, 0);
  const white = new THREE.Color(0.9, 0.9, 0.88);
  return merge([
    { g: hull, ch: 1 },
    { g: new THREE.BoxGeometry(0.13, 0.08, 0.14).translate(0, 0.09, 0.32), col: white },
    { g: new THREE.BoxGeometry(0.1, 0.05, 0.08).translate(0, 0.15, 0.34), col: white },
  ]);
}

/** Part colours of the Blender models by material name; a number is a paint channel (1 tail, 2 body, 3 belly). */
const PART: Record<string, [number, number, number] | number> = {
  body: 2, belly: 3, paint: 1, dark: [0.1, 0.1, 0.12], glass: [0.05, 0.07, 0.11], metal: [0.55, 0.56, 0.58],
};
const BODY = new THREE.Color(0.93, 0.94, 0.96), BELLY = new THREE.Color(0.66, 0.69, 0.73);
const WHITE = new THREE.Color(1, 1, 1);
const SPIN: Record<string, number> = { spinp: 1, spinr: 2, spint: 3 };

/** Where a model's lights go (model units): right wingtip, tail, top and bottom of the fuselage. */
function lightSpots(g: THREE.BufferGeometry) {
  const p = g.attributes.position, sp = g.attributes.spin;
  const tip = new THREE.Vector3(-1, 0, 0), tail = new THREE.Vector3(0, 0, -1), top = new THREE.Vector3(0, -1, 0), bot = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < p.count; i++) {
    if (sp.getW(i) > 0) continue; // not on a rotor
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    if (x > tip.x) tip.set(x, y, z);
    if (z > tail.z && Math.abs(x) < 0.02) tail.set(x, y, z);
    if (Math.abs(x) < 0.03 && Math.abs(z) < 0.12) { if (y > top.y) top.set(x, y, z); if (y < bot.y) bot.set(x, y, z); }
  }
  return { tip, tail, top, bot };
}

/** A GLB from scripts/build-aircraft.py → one geometry with colour and paint attributes. */
async function loadModel(loader: GLTFLoader, family: Family) {
  const gltf = await loader.loadAsync(`/models/aircraft/${family}.glb`);
  gltf.scene.updateMatrixWorld(true);
  const parts: Part[] = [];
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const name = (Array.isArray(m.material) ? m.material[0] : m.material).name.split('.')[0];
    const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    const spin = SPIN[name.slice(0, 5)] ?? 0;
    const c = spin ? PART.dark : name in PART ? PART[name] : PART.body;
    parts.push(typeof c === 'number' ? { g, ch: c } : { g, col: new THREE.Color(...c), spin });
  });
  const geo = merge(parts, false);
  return { geo, spots: lightSpots(geo) };
}

/** Hull colour by AIS ship type. */
function shipColour(kind: number, c: THREE.Color) {
  if (kind >= 60 && kind < 70) return c.setRGB(0.92, 0.92, 0.95); // passenger
  if (kind >= 70 && kind < 80) return c.setRGB(0.55, 0.12, 0.1); // cargo
  if (kind >= 80 && kind < 90) return c.setRGB(0.12, 0.12, 0.14); // tanker
  if (kind === 30) return c.setRGB(0.85, 0.45, 0.1); // fishing
  if (kind === 36 || kind === 37) return c.setRGB(0.95, 0.95, 0.95); // sailing, pleasure
  if (kind >= 50 && kind < 60) return c.setRGB(0.95, 0.75, 0.15); // tugs, pilots, SAR
  if (kind === 35) return c.setRGB(0.4, 0.45, 0.5); // military
  return c.setRGB(0.25, 0.32, 0.45);
}

/** One mover: the last fix, its velocity and the correction still easing out. */
type Track = {
  lat: number; lon: number; t: number;
  vN: number; vE: number; vy: number;
  alt: number | null; heading: number; pitch: number;
  len: number; kind: number;
  /** Planes: model family, turn rate (rad/s, + right) and the bank drawn. */
  family: Family; turn: number; bank: number; colour: string; body: string; belly: string;
  /** Planes: what the card shows. */
  info?: Plane;
  /** Where it was drawn last frame (world, before the earth's curve), for picking. */
  wx: number; wy: number; wz: number; visible: boolean;
  ox: number; oz: number; oy: number;
  /** Last frame's drawn position (local metres, height in metres), for the correction. */
  px: number; pz: number; py: number; drawn: boolean;
  seen: number;
  /** Cached per track: the ground under it (m) and when it was read (ms); its lights' blink phase. */
  g?: number; gAt?: number; phase?: number;
};

/** Parsed colours by CSS string (liveries are few): no parsing per plane per frame. */
const colours = new Map<string, THREE.Color>();
const colourOf = (s: string) => {
  let c = colours.get(s);
  if (!c) colours.set(s, (c = new THREE.Color(s)));
  return c;
};
/** How often (ms) a plane's ground is re-read. */
const GROUND_EVERY = 1000;

export class Traffic {
  private planes = new Map<string, Track>();
  private ships = new Map<string, Track>();
  private planeMeshes = new Map<Family, THREE.InstancedMesh>();
  private spots = new Map<Family, ReturnType<typeof lightSpots>>();
  private lights: THREE.Points;
  private lightMat: THREE.RawShaderMaterial;
  private lightN = 0;
  private l = new THREE.Vector3();
  private c2 = new THREE.Color();
  private shipMesh: THREE.InstancedMesh;
  private card: PlaneCard;
  private mat: THREE.RawShaderMaterial;
  private lastAir = -Infinity;
  private lastSea = -Infinity;
  private busy = { air: false, sea: false };
  private prev = 0;
  private abort = new AbortController();
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler(0, 0, 0, 'YXZ');
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();
  private c = new THREE.Color();
  enabled = true;
  /** Draw planes larger, each in a ring ("Highlight planes" in the settings). */
  highlight = false;
  /** Why ships aren't showing ('' when they are, or none are near). */
  seaNote = '';

  constructor(private scene: Scene) {
    const clock = { value: 0 };
    this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide, uniforms: { ...scene.shared, uClock: clock } });
    this.shipMesh = this.mesh(shipGeometry(), MAX_SHIPS);
    const loader = new GLTFLoader();
    for (const f of FAMILIES)
      loadModel(loader, f).then(({ geo, spots }) => {
        if (this.disposed) return;
        this.planeMeshes.set(f, this.mesh(geo, MAX_PER_FAMILY[f]));
        this.spots.set(f, spots);
      }).catch(() => {});
    // Lights: one point each, rewritten every frame.
    const nL = Object.values(MAX_PER_FAMILY).reduce((a, b) => a + b, 0) * LIGHTS;
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nL * 3), 3).setUsage(THREE.DynamicDrawUsage));
    lg.setAttribute('color', new THREE.BufferAttribute(new Float32Array(nL * 3), 3).setUsage(THREE.DynamicDrawUsage));
    lg.setAttribute('kind', new THREE.BufferAttribute(new Float32Array(nL * 2), 2).setUsage(THREE.DynamicDrawUsage));
    lg.setDrawRange(0, 0);
    this.lightMat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: LVS, fragmentShader: LFS, transparent: true, depthWrite: false,
      uniforms: { ...scene.shared, uClock: clock, uPx: { value: 1 } },
    });
    this.lights = new THREE.Points(lg, this.lightMat);
    this.lights.frustumCulled = false;
    this.lights.matrixAutoUpdate = false;
    this.lights.renderOrder = 2;
    scene.layers.add(this.lights);
    this.card = new PlaneCard(scene, this);
  }
  private disposed = false;

  private mesh(g: THREE.BufferGeometry, n: number) {
    const m = new THREE.InstancedMesh(g, this.mat, n);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.setColorAt(0, new THREE.Color(1, 1, 1));
    m.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('iBody', new THREE.InstancedBufferAttribute(new Float32Array(n * 3).fill(1), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('iBelly', new THREE.InstancedBufferAttribute(new Float32Array(n * 4).fill(1), 4).setUsage(THREE.DynamicDrawUsage));
    m.count = 0;
    m.frustumCulled = false;
    m.matrixAutoUpdate = false;
    this.scene.layers.add(m);
    return m;
  }

  /** Where the camera looks (lon, lat), or null before the world is up. */
  private centre(): [number, number] | null {
    const far = this.scene.farField;
    if (!far) return null;
    const [lon, lat] = far.lonLat(this.scene.camera.target[0], this.scene.camera.target[2]);
    return Number.isFinite(lat) && Number.isFinite(lon) ? [lon, lat] : null;
  }

  private async poll(nowMs: number) {
    if (document.hidden) return;
    const c = this.centre();
    if (!c) return;
    const [lon, lat] = c;
    const q = `lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`;
    if (!this.busy.air && nowMs - this.lastAir > AIR_MS) {
      this.lastAir = nowMs;
      this.busy.air = true;
      // Wider from higher up: about twice the view distance, 20-100 nm.
      const nm = Math.max(20, Math.min(100, (this.scene.camera.distance * 2) / 1852));
      fetch(`/api/traffic/air?${q}&r=${Math.round(nm)}`, { signal: this.abort.signal })
        .then((r) => {
          // Unavailable (rate limited upstream): ask again in 20 s, keep what's drawn.
          if (!r.ok) { this.lastAir = performance.now() + 15000; return null; }
          return r.json() as Promise<{ planes?: Plane[] }>;
        })
        .then((b) => { if (b) this.takePlanes(b.planes ?? []); })
        .catch(() => {})
        .finally(() => { this.busy.air = false; });
    }
    if (!this.busy.sea && nowMs - this.lastSea > SEA_MS && this.seaNote !== 'no_key') {
      this.lastSea = nowMs;
      this.busy.sea = true;
      fetch(`/api/traffic/sea?${q}`, { signal: this.abort.signal })
        .then((r) => r.json() as Promise<{ ships?: Ship[]; error?: string }>)
        .then((b) => { this.seaNote = b.error ?? ''; this.takeShips(b.ships ?? []); })
        .catch(() => {})
        .finally(() => { this.busy.sea = false; });
    }
  }

  /** Fold new fixes in. A track already drawn keeps where it was drawn: the
   *  gap to the new fix becomes a correction that eases out. */
  private take(map: Map<string, Track>, id: string, fix: Omit<Track, 'ox' | 'oz' | 'oy' | 'px' | 'pz' | 'py' | 'drawn' | 'seen' | 'turn' | 'bank' | 'wx' | 'wy' | 'wz' | 'visible'>) {
    const far = this.scene.farField!;
    const had = map.get(id);
    const now = Date.now() / 1000;
    const t: Track = { ...fix, ox: 0, oz: 0, oy: 0, px: 0, pz: 0, py: 0, drawn: false, seen: now, turn: 0, bank: had?.bank ?? 0, wx: 0, wy: 0, wz: 0, visible: false };
    // Turn rate from the change in track between fixes (a few seconds apart).
    if (had && t.t - had.t > 0.8 && t.t - had.t < 30) {
      const d = Math.atan2(Math.sin(t.heading - had.heading), Math.cos(t.heading - had.heading));
      t.turn = Math.max(-0.1, Math.min(0.1, d / (t.t - had.t)));
    } else if (had) t.turn = had.turn;
    if (had?.drawn) {
      const [la, lo] = advance(t.lat, t.lon, t.vN, t.vE, Math.max(0, Math.min(30, now - t.t)));
      const [x, z] = far.toLocal(lo, la);
      t.ox = had.px - x;
      t.oz = had.pz - z;
      if (t.alt !== null && had.alt !== null) t.oy = had.py - (t.alt + t.vy * Math.max(0, Math.min(30, now - t.t)));
      t.px = had.px; t.pz = had.pz; t.py = had.py; t.drawn = true;
      // A jump this big is a different fix stream, not drift: snap.
      if (Math.hypot(t.ox, t.oz) > 3000) { t.ox = t.oz = t.oy = 0; }
    }
    map.set(id, t);
  }

  private takePlanes(list: Plane[]) {
    if (!this.scene.farField) return;
    for (const p of list) {
      const tr = (p.track * Math.PI) / 180;
      const kind = aircraftKind(p.type, p.cat), al = airlineOf(p.call);
      this.take(this.planes, p.id, {
        lat: p.lat, lon: p.lon, t: p.t, alt: p.altM,
        vN: p.gsMs * Math.cos(tr), vE: p.gsMs * Math.sin(tr), vy: p.altM === null ? 0 : p.vsMs,
        heading: tr, pitch: p.gsMs > 20 ? Math.atan2(p.vsMs, p.gsMs) : 0,
        len: kind.len, kind: 0, family: kind.family, colour: al?.colour ?? privateColour(p.id), body: al?.body ?? '', belly: al?.belly ?? '', info: p,
      });
    }
  }

  private takeShips(list: Ship[]) {
    if (!this.scene.farField) return;
    const seen = new Set<string>();
    for (const s of list) {
      seen.add(s.id);
      const old = this.ships.get(s.id);
      if (old && old.t === s.t) { old.seen = Date.now() / 1000; continue; } // nothing new
      // Under a knot: moored or drifting, hold still (AIS courses are noise then).
      const moving = s.sogMs > 0.5, cog = (s.cog * Math.PI) / 180;
      this.take(this.ships, s.id, {
        lat: s.lat, lon: s.lon, t: s.t, alt: null,
        vN: moving ? s.sogMs * Math.cos(cog) : 0, vE: moving ? s.sogMs * Math.sin(cog) : 0, vy: 0,
        heading: (s.heading * Math.PI) / 180, pitch: 0,
        len: s.lenM || (s.kind >= 70 && s.kind < 90 ? 180 : 25), kind: s.kind, family: 'narrow', colour: '', body: '', belly: '',
      });
    }
    for (const id of this.ships.keys()) if (!seen.has(id)) this.ships.delete(id);
  }

  /** Per frame (from the scene's render): poll, then place every mover. */
  update() {
    const nowMs = performance.now();
    const dt = this.prev ? Math.min(0.1, (nowMs - this.prev) / 1000) : 0;
    this.prev = nowMs;
    const show = this.enabled && !!this.scene.farField;
    this.shipMesh.visible = this.lights.visible = show;
    for (const m of this.planeMeshes.values()) m.visible = show;
    if (!show) { this.card.hide(); return; }
    (this.mat.uniforms.uClock.value as number) = nowMs / 1000;
    this.lightMat.uniforms.uPx.value = this.scene.canvas.width / Math.max(1, this.scene.cssW);
    this.lightN = 0;
    void this.poll(nowMs);
    const now = Date.now() / 1000;
    for (const [id, p] of this.planes) if (now - p.seen > PLANE_TTL) this.planes.delete(id);
    this.placePlanes(dt, now);
    this.shipMesh.count = this.place(this.ships.values(), this.shipMesh, MAX_SHIPS, dt, now, MIN_SHIP, false);
    const lg = this.lights.geometry;
    lg.setDrawRange(0, this.lightN);
    for (const k of ['position', 'color', 'kind']) {
      const a = lg.attributes[k] as THREE.BufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.lightN * a.itemSize);
      a.needsUpdate = true;
    }
    this.card.update();
  }

  /** Planes go to their family's mesh. */
  private placePlanes(dt: number, now: number) {
    const by = this.byFamily;
    for (const list of by.values()) list.length = 0;
    for (const t of this.planes.values()) {
      t.visible = false;
      let list = by.get(t.family);
      if (!list) by.set(t.family, (list = []));
      list.push(t);
    }
    for (const [f, mesh] of this.planeMeshes) mesh.count = this.place(by.get(f) ?? [], mesh, MAX_PER_FAMILY[f], dt, now, this.highlight ? MIN_PLANE_HI : MIN_PLANE, true);
  }
  /** placePlanes' per-family lists, reused. */
  private byFamily = new Map<Family, Track[]>();

  /** The plane nearest a screen point (CSS px), within PICK_PX. */
  pick(cx: number, cy: number): string | null {
    const cam = this.scene.viewCamera, eye = this.scene.shared.uEye.value as THREE.Vector3;
    const w = this.scene.cssW, h = this.scene.cssH;
    let best: string | null = null, bestD = PICK_PX;
    for (const [id, t] of this.planes) {
      if (!t.visible) continue;
      const p = this.screenOf(t, cam, eye, w, h);
      if (!p) continue;
      const d = Math.hypot(p[0] - cx, p[1] - cy);
      if (d < bestD) { bestD = d; best = id; }
    }
    return best;
  }

  /** Where a track is on screen (CSS px), or null behind the camera. */
  screenOf(t: Track, cam = this.scene.viewCamera, eye = this.scene.shared.uEye.value as THREE.Vector3, w = this.scene.cssW, h = this.scene.cssH): [number, number] | null {
    const dx = t.wx - eye.x, dz = t.wz - eye.z;
    this.v.set(t.wx, t.wy - (dx * dx + dz * dz) / (2 * EARTH_R), t.wz).project(cam);
    if (this.v.z > 1 || this.v.z < -1) return null;
    return [((this.v.x + 1) / 2) * w, ((1 - this.v.y) / 2) * h];
  }

  track(id: string) {
    return this.planes.get(id);
  }

  private place(tracks: Iterable<Track>, mesh: THREE.InstancedMesh, max: number, dt: number, now: number, minSize: number, air: boolean) {
    const sc = this.scene, far = sc.farField!, exag = sc.exag, eye = sc.shared.uEye.value as THREE.Vector3;
    const fade = Math.exp(-dt / EASE);
    const ms = performance.now();
    let n = 0;
    for (const t of tracks) {
      if (n >= max) break;
      const age = Math.max(0, Math.min(air ? 30 : 600, now - t.t));
      const [lat, lon] = advance(t.lat, t.lon, t.vN, t.vE, age);
      t.ox *= fade; t.oz *= fade; t.oy *= fade;
      const [lx, lz] = far.toLocal(lon, lat);
      const x = lx + t.ox, z = lz + t.oz;
      // Ships ride the sea; planes need the ground below, re-read about once a second.
      // (Every frame for planes on or near the ground: a cached height there shows as hops.)
      const low = t.alt === null || t.alt < (t.g ?? 0) + 600;
      if (air && (low || t.gAt === undefined || ms - t.gAt > GROUND_EVERY)) { t.g = sc.groundAt(x, z) ?? 0; t.gAt = ms; }
      const g = Math.max(air ? t.g ?? 0 : 0, sc.level);
      let y: number;
      if (!air) y = sc.level;
      else if (t.alt === null) y = g + 2;
      else y = Math.max(t.alt + t.vy * age + t.oy, g + 30);
      t.px = x; t.pz = z; t.py = y; t.drawn = true;
      const wy = y * exag;
      const d = Math.hypot(x - eye.x, wy - eye.y, z - eye.z);
      if (d > FAR_M) continue;
      // Parked and taxiing planes crowd together: let them grow half as much.
      const size = Math.max(t.len, d * minSize * (air && t.alt === null ? 0.5 : 1));
      // Keep big hulls' keels at the waterline and low planes off the ground.
      this.v.set(x, air ? Math.max(wy, g * exag + size * 0.12) : wy, z);
      t.wx = this.v.x; t.wy = this.v.y; t.wz = this.v.z; t.visible = true;
      // Turning: swing the nose on with the turn rate, and bank as a
      // coordinated turn would (tan bank = v·ω / g), eased.
      const speed = Math.hypot(t.vN, t.vE);
      const heading = t.heading + (air ? t.turn * Math.min(age, 15) : 0);
      const wantBank = air && t.alt !== null ? Math.max(-0.5, Math.min(0.5, Math.atan((speed * t.turn) / 9.81))) : 0;
      t.bank += (wantBank - t.bank) * (1 - fade);
      this.e.set(air ? t.pitch : 0, -heading, air ? -t.bank : 0);
      this.q.setFromEuler(this.e);
      this.s.setScalar(size);
      mesh.setMatrixAt(n, this.m.compose(this.v, this.q, this.s));
      mesh.setColorAt(n, air ? colourOf(t.colour) : shipColour(t.kind, this.c));
      const body = mesh.geometry.attributes.iBody as THREE.InstancedBufferAttribute, belly = mesh.geometry.attributes.iBelly as THREE.InstancedBufferAttribute;
      const b = t.body ? colourOf(t.body) : BODY;
      body.setXYZ(n, b.r, b.g, b.b);
      const moving = air && (t.alt !== null || speed > 1);
      const e = t.belly ? colourOf(t.belly) : BELLY;
      belly.setXYZW(n, e.r, e.g, e.b, moving ? 1 : 0);
      if (air) this.addLights(t, this.m, moving, t.alt !== null);
      n++;
    }
    // Upload only the instances drawn.
    for (const a of [mesh.instanceMatrix, mesh.instanceColor!, mesh.geometry.attributes.iBody as THREE.BufferAttribute, mesh.geometry.attributes.iBelly as THREE.BufferAttribute]) {
      a.clearUpdateRanges();
      if (n) { a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
    }
    return n;
  }

  /** A plane's lights, from its model's light spots and this frame's matrix.
   *  Parked: none. Taxiing: nav and beacons. Flying: strobes too. */
  private addLights(t: Track, m: THREE.Matrix4, moving: boolean, flying: boolean) {
    const sp = this.spots.get(t.family);
    if (!sp) return;
    const g = this.lights.geometry, P = g.attributes.position.array as Float32Array, C = g.attributes.color.array as Float32Array, K = g.attributes.kind.array as Float32Array;
    if (t.phase === undefined) {
      let h = 0;
      for (const ch of t.info?.id ?? '') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      t.phase = (h % 1000) / 1000;
    }
    const phase = t.phase;
    const put = (x: number, y: number, z: number, r: number, gg: number, b: number, type: number) => {
      const i = this.lightN++;
      this.l.set(x, y, z).applyMatrix4(m);
      P[i * 3] = this.l.x; P[i * 3 + 1] = this.l.y; P[i * 3 + 2] = this.l.z;
      C[i * 3] = r; C[i * 3 + 1] = gg; C[i * 3 + 2] = b;
      K[i * 2] = type; K[i * 2 + 1] = phase;
    };
    if (this.highlight) { this.c2.set(t.colour).lerp(WHITE, 0.55); put(0, 0, 0, this.c2.r, this.c2.g, this.c2.b, 3); }
    if (!moving) return;
    const { tip, tail, top, bot } = sp;
    put(-tip.x * 1.01, tip.y, tip.z, 1, 0.12, 0.08, 0);
    put(tip.x * 1.01, tip.y, tip.z, 0.1, 1, 0.25, 0);
    put(tail.x, tail.y, tail.z * 1.01, 1, 1, 0.95, 0);
    put(top.x, top.y * 1.05, top.z, 1, 0.1, 0.05, 1);
    put(bot.x, bot.y * 1.05, bot.z, 1, 0.1, 0.05, 1);
    if (!flying) return;
    put(-tip.x * 1.01, tip.y, tip.z + 0.005, 1, 1, 1, 2);
    put(tip.x * 1.01, tip.y, tip.z + 0.005, 1, 1, 1, 2);
  }

  /** Counts for the HUD. */
  get counts() {
    let planes = 0;
    for (const m of this.planeMeshes.values()) planes += m.count;
    return { planes, ships: this.shipMesh.count };
  }

  dispose() {
    this.disposed = true;
    this.abort.abort();
    this.card.dispose();
    for (const m of [...this.planeMeshes.values(), this.shipMesh]) {
      this.scene.layers.remove(m);
      m.geometry.dispose();
      m.dispose();
    }
    this.scene.layers.remove(this.lights);
    this.lights.geometry.dispose();
    this.lightMat.dispose();
    this.mat.dispose();
  }
}

type Info = {
  aircraft: { type: string; manufacturer: string; owner: string; reg: string; thumb: string | null } | null;
  route: { airline: string; origin: Airport; destination: Airport } | null;
};
type Airport = { code: string; name: string; city: string; lat: number; lon: number };

const kmBetween = (a: number, b: number, c: number, d: number) => {
  const r = Math.PI / 180, h = Math.sin(((c - a) * r) / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(((d - b) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

/** Owners shown on the card: companies and agencies only, never a private person's name. */
const ORG = /\b(INC|LLC|L L C|CORP|CORPORATION|CO|COMPANY|LTD|LP|AIRLINES?|AIRWAYS|AIR|AVIATION|AVIONICS|LEASING|JETS?|CHARTER|TRUST CO|BANK|UNIVERSITY|COLLEGE|COUNTY|STATE|CITY|POLICE|SHERIFF|DEPT|DEPARTMENT|AGENCY|NASA|NAVY|ARMY|COAST GUARD|FEDEX|UPS)\b/i;

/** A route by flight number is only shown when the plane is plausibly on it. */
export function routeFits(lat: number, lon: number, o: Airport, d: Airport) {
  if (![o.lat, o.lon, d.lat, d.lon].every(Number.isFinite)) return false;
  const direct = kmBetween(o.lat, o.lon, d.lat, d.lon);
  return kmBetween(lat, lon, o.lat, o.lon) + kmBetween(lat, lon, d.lat, d.lon) < direct * 1.15 + 150;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: HTMLElement, text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
}

/** Hover tip, the selected plane's ring and its card. DOM over the canvas,
 *  placed every frame; all text goes in as textContent. */
/** Write a transform only when it changed (a style write per frame invalidates style). */
function setTransform(e: HTMLElement, v: string) {
  if (e.dataset.tf !== v) { e.style.transform = v; e.dataset.tf = v; }
}

class PlaneCard {
  private root: HTMLElement;
  private sizes: ResizeObserver;
  private rootSize: [number, number] = [0, 0];
  private cardSize: [number, number] = [0, 0];
  private cursor = '';
  private tip: HTMLDivElement;
  private ring: HTMLDivElement;
  private card: HTMLDivElement;
  private hover: string | null = null;
  private selected: string | null = null;
  private following = false;
  private pointer: [number, number] | null = null;
  private down: [number, number, number] | null = null;
  private info = new Map<string, Info | 'loading'>();
  private lastFill = 0;
  private off = new AbortController();

  constructor(private scene: Scene, private traffic: Traffic) {
    this.root = scene.canvas.parentElement ?? document.body;
    this.tip = el('div', 'tl-plane-tip', this.root);
    this.ring = el('div', 'tl-plane-ring', this.root);
    this.card = el('div', 'tl-plane-card', this.root);
    this.sizes = new ResizeObserver(() => {
      this.rootSize = [this.root.clientWidth, this.root.clientHeight];
      this.cardSize = [this.card.offsetWidth, this.card.offsetHeight];
    });
    this.sizes.observe(this.root);
    this.sizes.observe(this.card);
    this.rootSize = [this.root.clientWidth, this.root.clientHeight];
    this.tip.hidden = this.ring.hidden = this.card.hidden = true;
    const c = scene.canvas, o = { signal: this.off.signal };
    c.addEventListener('pointermove', (e) => { this.pointer = e.pointerType === 'mouse' ? [e.clientX, e.clientY] : null; }, o);
    c.addEventListener('pointerleave', () => { this.pointer = null; }, o);
    c.addEventListener('pointerdown', (e) => { this.down = [e.clientX, e.clientY, performance.now()]; }, o);
    c.addEventListener('pointerup', (e) => {
      const d = this.down;
      this.down = null;
      if (!d) return;
      const moved = Math.hypot(e.clientX - d[0], e.clientY - d[1]);
      if (moved > 6 && this.following) { this.following = false; this.fill(true); } // a drag: the view is yours again
    }, o);
    // Taps (orbit.ts): a plane under the finger takes the tap, before the
    // ground probe sees it (a capture listener on the target runs first).
    c.addEventListener('tap', (e) => {
      const { x, y } = (e as CustomEvent<{ x: number; y: number }>).detail;
      const id = traffic.pick(x, y);
      if (id) { e.stopImmediatePropagation(); this.select(id); }
      else if (this.selected) this.close();
    }, { capture: true, signal: this.off.signal });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.selected) this.close(); }, o);
  }

  private select(id: string) {
    if (this.selected !== id) this.following = false;
    this.selected = id;
    const t = this.traffic.track(id);
    const p = t?.info;
    if (p && !this.info.has(id)) {
      this.info.set(id, 'loading');
      // adsbdb straight from the browser (src/data/aircraftInfo.ts).
      import('../data/aircraftInfo').then((m) => m.aircraftInfo(p.id, /^[A-Za-z0-9]{2,8}$/.test(p.call) ? p.call : null) as Promise<Info | null>)
        .then((i) => (this.off.signal.aborted ? Promise.reject(new Error('closed')) : i))
        .then((i) => { this.info.set(id, i ?? { aircraft: null, route: null }); if (this.selected === id) this.fill(true); })
        .catch(() => { this.info.set(id, { aircraft: null, route: null }); if (this.selected === id) this.fill(true); });
    }
    this.fill(true);
  }

  private close() {
    this.selected = null;
    this.following = false;
    this.scene.followY = null;
    this.card.hidden = this.ring.hidden = true;
  }

  hide() {
    this.tip.hidden = this.ring.hidden = this.card.hidden = true;
  }

  /** Per frame: hover, follow, and keep the tip, ring and card on their plane. */
  update() {
    const tr = this.traffic;
    // Hover (mouse only): the nearest plane under the pointer.
    this.hover = this.pointer && !this.down ? tr.pick(this.pointer[0], this.pointer[1]) : null;
    const cursor = this.hover ? 'pointer' : '';
    if (cursor !== this.cursor) this.scene.canvas.style.cursor = this.cursor = cursor;
    const h = this.hover && this.hover !== this.selected ? tr.track(this.hover) : null;
    const hp = h?.visible ? tr.screenOf(h) : null;
    if (h?.info && hp) {
      const p = h.info, k = aircraftKind(p.type, p.cat), al = airlineOf(p.call);
      const text = [p.call || p.reg || p.id.toUpperCase(), al?.name, k.name].filter(Boolean).join(' · ');
      if (text !== this.tip.textContent) this.tip.textContent = text;
      setTransform(this.tip, `translate(${Math.round(hp[0] + 14)}px, ${Math.round(hp[1] - 30)}px)`);
      this.tip.hidden = false;
    } else this.tip.hidden = true;

    if (!this.selected) return;
    const t = tr.track(this.selected);
    if (!t) { this.close(); return; } // out of range or signal lost
    if (this.following) {
      const cam = this.scene.camera;
      cam.target[0] = t.px;
      cam.target[2] = t.pz;
      this.scene.followY = t.wy;
    } else this.scene.followY = null;
    const p = t.visible ? tr.screenOf(t) : null;
    this.ring.hidden = !p;
    if (p) {
      setTransform(this.ring, `translate(${Math.round(p[0])}px, ${Math.round(p[1])}px)`);
      // The card sits beside the plane, kept on screen (sizes from the observer: no layout read per frame).
      const [W, H] = this.rootSize, cw = this.cardSize[0] || 280, ch = this.cardSize[1] || 200;
      let x = p[0] + 28, y = p[1] - ch / 2;
      if (x + cw > W - 12) x = p[0] - 28 - cw;
      x = Math.max(12, Math.min(W - cw - 12, x));
      y = Math.max(70, Math.min(H - ch - 90, y));
      setTransform(this.card, `translate(${Math.round(x)}px, ${Math.round(y)}px)`);
    }
    this.card.hidden = false;
    if (performance.now() - this.lastFill > 500) this.fill(false);
  }

  /** (Re)build the card: everything at a rebuild, the live figures twice a second. */
  private fill(rebuild: boolean) {
    this.lastFill = performance.now();
    const id = this.selected, t = id ? this.traffic.track(id) : null, p = t?.info;
    if (!id || !t || !p) return;
    const k = aircraftKind(p.type, p.cat), al = airlineOf(p.call), inf = this.info.get(id);
    const ac = inf && inf !== 'loading' ? inf.aircraft : null;
    const age = Math.max(0, Date.now() / 1000 - p.t);
    const alt = p.altM === null ? 'On ground' : `${Math.max(0, Math.round((t.py * 3.281) / 25) * 25).toLocaleString()} ft`;
    const fpm = Math.round((p.vsMs * 196.85) / 50) * 50;
    const live: Array<[string, string]> = [
      ['Altitude', alt],
      ['Speed', `${Math.round(p.gsMs / 0.514444)} kt`],
      ['Heading', `${Math.round(p.track).toString().padStart(3, '0')}°`],
      ['Climb', p.altM === null ? '—' : `${fpm > 0 ? '+' : ''}${fpm.toLocaleString()} fpm`],
    ];
    if (!rebuild) {
      this.card.querySelectorAll<HTMLElement>('[data-live]').forEach((e, i) => { e.textContent = live[i][1]; });
      const a = this.card.querySelector<HTMLElement>('.tl-plane-age');
      if (a) a.textContent = age < 3 ? 'live' : `${Math.round(age)} s ago`;
      return;
    }
    const c = this.card;
    c.replaceChildren();
    const head = el('div', 'tl-plane-head', c);
    const swatch = el('span', 'tl-plane-swatch', head);
    swatch.style.background = t.colour;
    const ttl = el('div', '', head);
    el('div', 'tl-plane-call', ttl, p.call || p.reg || p.id.toUpperCase());
    el('div', 'tl-plane-sub', ttl, al?.name || (inf && inf !== 'loading' && inf.route?.airline) || (ac?.owner && ORG.test(ac.owner) ? ac.owner : al ? al.icao : 'Private'));
    const x = el('button', 'tl-plane-x', head, '×');
    x.type = 'button';
    x.title = 'Close';
    x.onclick = () => this.close();
    if (ac?.thumb) {
      const img = el('img', 'tl-plane-photo', c);
      img.src = ac.thumb;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => img.remove();
    }
    el('div', 'tl-plane-type', c, [ac?.manufacturer && !k.known ? `${ac.manufacturer} ${ac.type}` : k.name, p.reg || ac?.reg].filter(Boolean).join(' · '));
    const route = inf && inf !== 'loading' ? inf.route : null;
    const lat = p.lat, lon = p.lon;
    if (route && routeFits(lat, lon, route.origin, route.destination)) {
      const r = el('div', 'tl-plane-route', c);
      const end = (a: Airport) => { const s = el('div', '', r); el('b', '', s, a.code); el('span', '', s, a.city || a.name); };
      end(route.origin);
      el('div', 'tl-plane-arrow', r, '→');
      end(route.destination);
    } else if (inf === 'loading') el('div', 'tl-plane-note', c, 'Looking up route…');
    const dl = el('dl', 'tl-plane-grid', c);
    for (const [kk, v] of live) {
      const d = el('div', '', dl);
      el('dt', '', d, kk);
      el('dd', '', d, v).dataset.live = '1';
    }
    const foot = el('div', 'tl-plane-foot', c);
    const follow = el('button', '', foot, this.following ? 'Stop following' : 'Follow');
    follow.type = 'button';
    follow.setAttribute('aria-pressed', String(this.following));
    follow.onclick = () => {
      this.following = !this.following;
      this.scene.rig.cancelMove();
      if (this.following) {
        // Frame it: a few lengths away, a little above, then ease in from here.
        const cam = this.scene.camera;
        cam.distance = Math.max(250, t.len * 9);
        cam.pitch = 0.22;
        this.scene.rig.easeFromHere(1200);
      }
      this.fill(true);
    };
    el('span', 'tl-plane-age', foot, age < 3 ? 'live' : `${Math.round(age)} s ago`);
    el('span', 'tl-plane-src', foot, ac?.thumb ? 'ADS-B: adsb.lol · photo: airport-data.com' : 'ADS-B: adsb.lol · info: adsbdb');
  }

  dispose() {
    this.off.abort();
    this.sizes.disconnect();
    this.scene.followY = null;
    this.tip.remove();
    this.ring.remove();
    this.card.remove();
    this.scene.canvas.style.cursor = '';
  }
}
