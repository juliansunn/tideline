// The rides of Fly mode: original craft built in Blender (craft.ts), all
// flown one way (flightModel.ts): the stick banks, climbs and dives; let go and
// the craft flies straight and level. Speed is set apart and holds itself.
// Here: the keys, the ground, crashes, and the camera.
//
// The ground does one thing: it's there to hit. Nothing steers round hills or
// softens a descent. Touch down level and gently to land; anything harder, or
// water in a craft that can't float, is a crash, and a few seconds later
// you're back in the air a little way before it.
//
// Position is kept in lon/lat so it stays put when the detailed window
// re-centres under it. Heights are in drawn units (terrain × exaggeration).

import * as THREE from 'three';
import { COMMON } from './shaders';
import type { Scene } from './scene';
import { KIND, craftSpec, loadCraft, type CraftId, type CraftModel, type CraftSpec } from './craft';
import { Cockpit } from './cockpit';
import { Toot } from './toot';
import type { Hit } from './solids';
import { FlightModel, WARP_SPEED, clamp, ease, type Stick } from './flightModel';

/** Hardest touchdown (m/s into the ground) that is still a landing, and the steepest bank for one. */
const LAND = 9, LAND_HOVER = 11, LAND_BANK = 0.45;
/** Where the unicorn's toot comes out, in its own frame (m; forward is -z). */
const RUMP = new THREE.Vector3(0, 0.3, 1.6);
/** Seconds from a crash to flying again. */
const CRASH_S = 2.6;
/** How far down the seat behind a dash looks: 9° from the nose, which itself rides ~2° high in level flight. */
const TIP = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -9 * Math.PI / 180);

// The fireball of a crash: a ball that swells, reddens and thins into smoke.
const BOOM_VS = /* glsl */ `${COMMON}
in vec3 position;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform float uT;
out vec3 vPos;
out vec3 vDir;
void main() {
  vDir = position;
  float lump = 1.0 + 0.22 * sin(position.x * 5.0 + uT * 3.0) * sin(position.y * 6.0 - uT * 4.0) + 0.15 * sin(position.z * 9.0);
  vec4 w = modelMatrix * vec4(position * lump, 1.0);
  vPos = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const BOOM_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vDir;
uniform float uT;
out highp vec4 fragColor;
void main() {
  float facing = abs(dot(normalize(uEye - vPos), normalize(vDir)));
  float heat = exp(-uT * 2.6);
  vec3 smoke = vec3(0.13, 0.12, 0.11) * (uAmbient + uSunColor * 0.4);
  vec3 col = mix(smoke, mix(vec3(1.6, 0.25, 0.03), vec3(5.0, 2.6, 0.7), facing * heat), smoothstep(0.02, 0.5, heat));
  float a = smoothstep(0.0, 0.55, facing) * (1.0 - smoothstep(1.0, 2.5, uT)) * 0.92;
  fragColor = vec4(aerialPerspective(col, vPos, 0.0), a);
}`;

const VS = /* glsl */ `${COMMON}
in vec3 position;
in vec3 normal;
in vec3 color;
in float aKind;
in vec3 aPivot;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform mat4 modelMatrix;
uniform float uProp;
uniform float uSpin;
uniform float uFlap;
uniform float uSway;
uniform float uRotor;
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
out float vGlow;
vec3 rotZ(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(c * v.x - s * v.y, s * v.x + c * v.y, v.z); }
vec3 rotX(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(v.x, c * v.y - s * v.z, s * v.y + c * v.z); }
vec3 rotY(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(c * v.x + s * v.z, v.y, -s * v.x + c * v.z); }
bool is(float k, float kind) { return abs(k - kind) < 0.5; }
void main() {
  vec3 p = position;
  vec3 n = normal;
  float k = aKind;
  if (is(k, ${KIND.prop}.0)) { p = aPivot + rotZ(p - aPivot, uProp); n = rotZ(n, uProp); }
  else if (is(k, ${KIND.rotor}.0)) { p = aPivot + rotY(p - aPivot, uRotor); n = rotY(n, uRotor); }
  else if (is(k, ${KIND.trotor}.0)) { p = aPivot + rotX(p - aPivot, uProp * 1.7); n = rotX(n, uProp * 1.7); }
  else if (is(k, ${KIND.spin}.0)) { p = aPivot + rotY(p - aPivot, uSpin); n = rotY(n, uSpin); }
  else if (is(k, ${KIND.flapL}.0) || is(k, ${KIND.flapR}.0)) {
    // Outer wing swings further than the inner: the stroke bends the wing.
    float d = abs(p.x - aPivot.x);
    float a = uFlap * (is(k, ${KIND.flapR}.0) ? 1.0 : -1.0) * (0.55 + 0.2 * min(d, 5.0));
    p = aPivot + rotZ(p - aPivot, a);
    n = rotZ(n, a);
  }
  else if (is(k, ${KIND.tail}.0)) {
    // A wave runs down the tail: further back, later and wider.
    float d = max(0.0, p.z - aPivot.z);
    float a = 0.1 * sin(uSway - d * 0.8) * min(d, 3.0) / 3.0;
    p = aPivot + rotY(p - aPivot, a);
    n = rotY(n, a);
  }
  vGlow = is(k, ${KIND.glow}.0) ? 1.0 : is(k, ${KIND.spin}.0) ? 0.7 : 0.0;
  vec4 w = modelMatrix * vec4(p, 1.0);
  vPos = w.xyz;
  vN = mat3(modelMatrix) * n;
  vCol = color;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const LIGHT = /* glsl */ `
vec3 craftLit(vec3 albedo, vec3 n, vec3 V, float shine) {
  float lambert = max(dot(n, uSun), 0.0);
  float spec = pow(max(dot(reflect(-uSun, n), V), 0.0), 30.0 + 60.0 * shine) * (0.15 + 0.6 * shine);
  vec3 light = uAmbient * (0.75 + 0.45 * (0.5 + 0.5 * n.y)) * 0.9 + uSunColor * lambert;
  return albedo * light + uSunColor * spec;
}`;

const FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec3 vCol;
in float vGlow;
out highp vec4 fragColor;
${LIGHT}
void main() {
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 V = normalize(uEye - vPos);
  vec3 col = craftLit(vCol, n, V, 0.4);
  // A soft sky-lit rim, so shapes read against the ground below.
  col += skyColor(normalize(n + vec3(0.0, 0.3, 0.0))) * pow(1.0 - max(dot(n, V), 0.0), 3.0) * 0.18;
  // Lights glow (more by night), enough for the bloom to catch.
  col = mix(col, vCol * (2.0 + 4.0 * uNight), vGlow);
  fragColor = vec4(aerialPerspective(col, vPos, 0.0), 1.0);
}`;

// Glazing: the sky mirrored at a glance, and seen through face on.
const GLASS_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec3 vCol;
in float vGlow;
out highp vec4 fragColor;
${LIGHT}
void main() {
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 V = normalize(uEye - vPos);
  float fres = 0.08 + 0.92 * pow(1.0 - max(dot(n, V), 0.0), 4.0);
  vec3 col = mix(craftLit(vCol, n, V, 1.0), skyColor(reflect(-V, n)), fres * 0.7);
  fragColor = vec4(aerialPerspective(col, vPos, 0.0), mix(0.35, 0.9, fres));
}`;

export type FlightState = {
  craft: CraftId;
  warp: boolean;
  knots: number; altFt: number; aglFt: number; climbFpm: number;
  /** the speed asked for, 0..1 of the craft's range */
  throttle: number;
  /** the stick as felt: pitch + pulled back, roll + right */
  stick: Stick;
  onGround: boolean; crashed: boolean; view: 'chase' | 'cockpit'; lat: number; lon: number;
  /** keeping its course with the stick let go */
  holding: boolean;
  /** what it crashed into, if not the ground */
  struck: Hit | null;
};

const KEYS = new Set([...Array.from({ length: 10 }, (_, i) => `Digit${i}`), 'KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space', 'KeyC', 'KeyH', 'KeyT']);

/** Flying for little pilots (starTrail.ts). x, y: where to go, + right and + up, -1..1. aim: the spot it drifts to with the controls let go (local metres, drawn height). */
export type EasyFlight = { x: number; y: number; aim: { x: number; y: number; z: number } | null };
/** Easy flight: height kept over the ground ahead, the most it can climb above that, and seconds let go before it steers itself. */
const EASY_CLEAR = 60, EASY_TOP = 300, EASY_IDLE = 1.5;
/** Somewhere to put the craft: y is the drawn height. */
export type Spot = { lon: number; lat: number; y: number; heading: number };
/** Boost that runs out (the games): a full tank lasts this long (s). */
const BOOST_S = 5;
const EASY_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export class Aircraft {
  private group = new THREE.Group();
  private body: THREE.Mesh;
  private glass: THREE.Mesh;
  private mat: THREE.RawShaderMaterial;
  private glassMat: THREE.RawShaderMaterial;
  private fm = new FlightModel(craftSpec('skylark'));
  private model: CraftModel | null = null;
  private loading = 0;
  private lon = 0;
  private lat = 0;
  private y = 0;
  private q = new THREE.Quaternion();
  private exagSeen = 0;
  private rotor = 0;
  private rotorRate = 0;
  /** Seconds since the crash, or -1; and where it flew safely of late, to carry on from. */
  private crashT = -1;
  private trail: { lon: number; lat: number; y: number; heading: number }[] = [];
  private trailT = 0;
  private boom: THREE.Mesh;
  /** The speed asked for, 0..1 of the craft's range (for the HUD). */
  throttle = 0.6;
  private keys = new Set<string>();
  private cheat = '';
  private lastLetter = 0;
  /** Touch or on-screen input, -1..1 (pitch: + stick pulled back / down; roll: + right). */
  stick: Stick = { pitch: 0, roll: 0, yaw: 0 };
  /** Set: anyone can fly it. Up is up, it keeps clear of the ground by itself, and nothing is a crash. */
  easy: EasyFlight | null = null;
  private easyIdle = 0;
  /** For the games (sim/games): a craft's numbers changed, so every ride is a fair pick; boost from a tank (0..1) instead of for free;
   *  where a crash puts it back, and how soon (s); and who to tell of one. All off outside them (endGame). */
  tune: ((s: CraftSpec) => CraftSpec) | null = null;
  boost: { fuel: number; on: boolean } | null = null;
  respawn: (() => Spot) | null = null;
  crashS = CRASH_S;
  onCrash: (() => void) | null = null;
  /** The unicorn's rainbow toot (F), and who to tell, for the sound. */
  private puffs: Toot;
  onToot: (() => void) | null = null;
  private onGround = false;
  /** Standing on a building. */
  private onRoof = false;
  /** Buildings, bridges and trees (detail.ts); null: none to hit. */
  solids: { hitAt(x: number, y: number, z: number, trees?: boolean): Hit | null; roofAt(x: number, z: number, y: number): number | null } | null = null;
  private struck: Hit | null = null;
  /** The craft's middle, nose and wing tips, in its own frame: what can touch something. */
  private tips = [new THREE.Vector3(), new THREE.Vector3(0, 0, -4), new THREE.Vector3(-5, 0, 0), new THREE.Vector3(5, 0, 0)];
  private tip = new THREE.Vector3();
  /** The stick was let go since the course was held: the next touch of it lets go of the course. */
  private holdSet = false;
  /** Rise over run of the ground ahead. */
  private slope = 0;
  private camYaw = 0;
  private camPitch = 0.2;
  private camLift = 0;
  /** The chase camera pulled in front of a building between it and the craft: how far out it may be, and the distance it was pulled in from. */
  private camNear = Infinity;
  private camCut: { from: number; to: number } | null = null;
  private prop = 0;
  private spin = 0;
  private flap = 0;
  private flapPhase = 0;
  private sway = 0;
  private climb = 0;
  view: 'chase' | 'cockpit' = 'chase';
  /** The cabin round the rider's view, for craft that have one (built on the first take-off). */
  private cockpit: Cockpit | null = null;
  private abort = new AbortController();
  private prevDistance = 0;
  private pos = new THREE.Vector3();
  private one = new THREE.Vector3(1, 1, 1);
  private fwd = new THREE.Vector3();
  private upV = new THREE.Vector3();
  /** Which way the rider faces: the craft's attitude, tipped down a little behind a dash. */
  private seat = new THREE.Quaternion();
  private side = new THREE.Vector3();
  private velocity = new THREE.Vector3();
  private rump = new THREE.Vector3();
  private back = new THREE.Vector3();

  constructor(private scene: Scene) {
    const uniforms = { ...scene.shared, uProp: { value: 0 }, uSpin: { value: 0 }, uFlap: { value: 0 }, uSway: { value: 0 }, uRotor: { value: 0 } };
    this.mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: FS, side: THREE.DoubleSide, uniforms });
    this.glassMat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VS, fragmentShader: GLASS_FS, side: THREE.DoubleSide, uniforms, transparent: true, depthWrite: false });
    this.body = new THREE.Mesh(new THREE.BufferGeometry(), this.mat);
    this.glass = new THREE.Mesh(new THREE.BufferGeometry(), this.glassMat);
    this.glass.renderOrder = 3;
    this.body.userData.caster = true; // its shadow on the ground (shadows.ts)
    for (const m of [this.body, this.glass]) {
      m.frustumCulled = false;
      m.matrixAutoUpdate = false;
      this.group.add(m);
    }
    this.boom = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 4), new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: BOOM_VS, fragmentShader: BOOM_FS, transparent: true, depthWrite: false, uniforms: { ...scene.shared, uT: { value: 0 } },
    }));
    this.boom.frustumCulled = false;
    this.boom.renderOrder = 4;
    this.boom.visible = false;
    this.group.add(this.boom);
    this.group.visible = false;
    scene.layers.add(this.group);
    this.puffs = new Toot(scene);
    this.setCraft('skylark');
    scene.warmCasters?.(this.group); // (test scenes have none)
  }

  get active() {
    return this.scene.flying;
  }

  private get spec() {
    return this.fm.spec;
  }

  get craft(): CraftId {
    return this.spec.id;
  }

  /** Swap the ride (mid-flight too: it carries on at the new one's cruise). */
  setCraft(id: CraftId) {
    const fm = this.fm;
    fm.spec = this.tune ? this.tune(craftSpec(id)) : craftSpec(id);
    fm.hold = null;
    fm.warp = false;
    this.cheat = '';
    const ticket = ++this.loading;
    loadCraft(this.spec.id).then((m) => {
      if (ticket !== this.loading) return;
      this.model = m;
      this.body.geometry = m.body;
      if (!m.body.boundingBox) m.body.computeBoundingBox();
      const b = m.body.boundingBox!;
      this.tips[1].set(0, 0, b.min.z * 0.9);
      this.tips[2].set(b.min.x * 0.85, 0, 0);
      this.tips[3].set(b.max.x * 0.85, 0, 0);
      this.glass.geometry = m.glass ?? new THREE.BufferGeometry();
    }).catch(() => {});
    fm.speedT = this.onGround ? 0 : fm.spec.cruise;
    if (this.scene.flying && !this.onGround) fm.speed = fm.spec.cruise;
    if (this.scene.flying) this.scene.camera.distance = fm.spec.cam;
  }

  private forward() {
    return this.fwd.set(0, 0, -1).applyQuaternion(this.q);
  }

  /** The speed asked for as 0..1 of the craft's range. */
  private speedRange() {
    const lo = this.minSpeed();
    return (this.fm.speedT - lo) / Math.max(1, this.spec.max - lo);
  }

  private minSpeed() {
    return this.onGround ? 0 : this.fm.minSpeed;
  }

  /** Take off from where the camera looks: airborne, heading the way it faces. */
  start() {
    const s = this.scene, far = s.farField;
    if (!far || s.flying) return;
    const cam = s.camera;
    [this.lon, this.lat] = far.lonLat(cam.target[0], cam.target[2]);
    this.fm.reset(cam.yaw);
    // (Easy flight climbs over hills by itself: it starts down where the stars are.)
    this.y = this.easy ? this.clearAhead(cam.target[0], cam.target[2], 300, 110) : this.clearAhead(cam.target[0], cam.target[2]);
    this.easyIdle = 0;
    this.fm.attitude(this.q);
    this.crashT = -1;
    this.trail = [];
    this.trailT = 0;
    this.exagSeen = s.exag;
    Object.assign(s.flyLook, { yaw: 0, pitch: 0, held: false });
    this.onGround = false;
    this.throttle = this.speedRange();
    this.camYaw = cam.yaw;
    this.camPitch = 0.2;
    this.prevDistance = cam.distance;
    cam.distance = this.spec.cam;
    // Swoop from the explore view into the chase view instead of cutting to it.
    s.rig.cancelMove();
    s.rig.easeFromHere(1600);
    s.flying = true;
    this.group.visible = true;
    if (!this.cockpit && typeof document !== 'undefined') {
      this.cockpit = new Cockpit(s.shared);
      this.group.add(this.cockpit.group);
      s.warm(this.cockpit.group);
    }
    const opts = { signal: this.abort.signal };
    window.addEventListener('keydown', this.down, opts);
    window.addEventListener('keyup', this.up, opts);
    window.addEventListener('blur', () => { this.keys.clear(); this.cheat = ''; }, opts);
  }

  /** Back to the orbit camera, looking down at where the plane was. */
  stop() {
    const s = this.scene;
    if (!s.flying) return;
    s.flying = false;
    this.group.visible = false;
    this.keys.clear();
    this.cheat = '';
    this.fm.warp = false;
    this.puffs.clear();
    this.stick = { pitch: 0, roll: 0, yaw: 0 };
    this.abort.abort();
    this.abort = new AbortController();
    const cam = s.camera;
    cam.distance = Math.max(2500, Math.min(this.prevDistance || 4000, 8000));
    cam.pitch = 0.6;
    cam.roll = 0;
    // Pull back out to the explore view from where the chase camera was.
    s.rig.easeFromHere(1400);
  }

  private down = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest?.('input, select, textarea, [contenteditable]')) return;
    // Browser shortcuts (Cmd+R, Ctrl+W) stay the browser's.
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.code === 'KeyF' && this.canToot) {
      e.preventDefault();
      if (!e.repeat) this.toot();
      return;
    }
    if (this.easy) {
      if (!EASY_KEYS.has(e.code)) return;
      e.preventDefault();
      this.keys.add(e.code);
      return;
    }
    // ZOOM uses no flight keys, so entering it never steers the saucer.
    if (this.craft === 'saucer' && !this.boost && !this.onGround && this.crashT < 0 && !e.repeat) {
      if (e.timeStamp - this.lastLetter > 1500) this.cheat = '';
      this.lastLetter = e.timeStamp;
      this.cheat = (this.cheat + e.key.toLowerCase()).slice(-4);
      if (this.cheat === 'zoom') this.fm.warp = !this.fm.warp;
    }
    if (!KEYS.has(e.code)) return;
    e.preventDefault();
    if (e.code === 'KeyC' && !e.repeat) this.view = this.view === 'chase' ? 'cockpit' : 'chase';
    if (e.code === 'KeyT' && !e.repeat) this.toggleHold();
    // H: as slow as it goes (hovering craft stop and hover).
    if (e.code === 'KeyH') {
      if (this.fm.warp) {
        this.fm.warp = false;
        this.fm.speed = 0;
      }
      this.fm.speedT = this.minSpeed();
    }
    // 1-9, 0: 10-90 %, 100 % of the speed range.
    const digit = /^Digit(\d)$/.exec(e.code);
    if (digit) {
      const f = digit[1] === '0' ? 1 : Number(digit[1]) / 10;
      this.fm.speedT = this.minSpeed() + (this.spec.max - this.minSpeed()) * f;
    }
    this.keys.add(e.code);
  };
  private up = (e: KeyboardEvent) => {
    // macOS never sends the keyup of a key let go while Cmd is down: let go of them all.
    if (e.key === 'Meta') this.keys.clear();
    else this.keys.delete(e.code);
  };

  private axis(neg: string[], pos: string[]) {
    return (pos.some((k) => this.keys.has(k)) ? 1 : 0) - (neg.some((k) => this.keys.has(k)) ? 1 : 0);
  }

  /** Hold course (T): keep this bank and climb with the stick let go, until it's touched again. */
  toggleHold() {
    const fm = this.fm;
    fm.hold = fm.hold || this.onGround || this.crashT >= 0 ? null : { bank: fm.bank, gamma: fm.gamma, rise: fm.rise };
    this.holdSet = false;
  }

  /** Boost asked for, and some to be had. */
  get boosting() {
    return this.boost ? this.boost.on && this.boost.fuel > 0 : !this.easy && this.keys.has('Space');
  }

  private burn(dt: number) {
    const on = this.boosting;
    if (on && this.boost) this.boost.fuel = Math.max(0, this.boost.fuel - dt / BOOST_S);
    return on;
  }

  /** Put it somewhere, flying straight and level. */
  place(p: Spot) {
    const s = this.scene;
    this.lon = p.lon;
    this.lat = p.lat;
    this.y = p.y;
    this.fm.reset(p.heading);
    this.crashT = -1;
    this.struck = null;
    this.trail = [];
    this.onGround = this.onRoof = false;
    this.exagSeen = s.exag;
    this.fm.attitude(this.q);
    this.camYaw = p.heading;
    s.camera.distance = this.spec.cam;
  }

  /** A game is over: the ordinary rules again. */
  endGame() {
    this.endEasy();
    this.boost = this.respawn = this.onCrash = this.onToot = null;
    this.crashS = CRASH_S;
    if (this.tune) { this.tune = null; this.setCraft(this.craft); }
  }

  get canToot() {
    return this.craft === 'unicorn';
  }

  /** A rainbow out of the back end, and a little push from it. */
  toot() {
    if (!this.canToot || !this.active || this.crashT >= 0) return;
    this.puffs.start();
    if (!this.onGround) this.fm.speed = Math.min(this.spec.max, this.fm.speed + 12);
    this.onToot?.();
  }

  /** The speed asked for, by a share of the craft's range (the on-screen buttons). */
  nudgeSpeed(d: number) {
    const lo = this.minSpeed();
    this.fm.speedT = clamp(this.fm.speedT + d * (this.spec.max - lo), lo, this.spec.max);
  }

  /** One step of flight; then the camera follows. */
  update(dt: number) {
    const s = this.scene, far = s.farField;
    if (!s.flying || !far || dt <= 0) return;
    dt = Math.min(dt, 0.1);
    // Exaggeration eased (auto, by the land): the same height in metres, the drawn one rescaled.
    const ex = this.scene.exag;
    if (this.exagSeen && ex !== this.exagSeen) this.y *= ex / this.exagSeen;
    this.exagSeen = ex;
    if (this.easy) this.easyFly(dt, this.easy);
    else if (this.crashT >= 0) {
      this.crashT += dt;
      this.climb = 0;
      if (this.crashT > this.crashS) this.again();
    } else {
      const prevY = this.y;
      // Small steps, so it flies the same at any frame rate.
      // At warp, sample terrain at least every 10 m to catch narrow ridges.
      const n = Math.ceil(this.fm.warp ? dt * WARP_SPEED / 10 : dt / 0.0168);
      for (let i = 0; i < n && this.crashT < 0; i++) this.step(dt / n);
      this.climb = (this.y - prevY) / dt;
    }
    this.animate(dt);
    this.follow(dt);
    const f = this.forward(), v = this.velocity.set(-Math.sin(this.fm.heading) * this.fm.along, this.climb, -Math.cos(this.fm.heading) * this.fm.along);
    const [x, z] = far.toLocal(this.lon, this.lat);
    this.puffs.update(dt, this.rump.copy(RUMP).applyQuaternion(this.q).add(this.pos.set(x, this.y, z)), this.back.copy(f).negate(), v);
  }

  /** Easy flight: the controls pick a bank and a climb, and the course hold flies them. */
  private easyFly(dt: number, easy: EasyFlight) {
    const far = this.scene.farField!, fm = this.fm, sp = fm.spec, y0 = this.y;
    let [x, z] = far.toLocal(this.lon, this.lat);
    const kx = clamp(this.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']) + easy.x, -1, 1);
    const ky = clamp(this.axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']) + easy.y, -1, 1);
    this.easyIdle = Math.abs(kx) > 0.1 || Math.abs(ky) > 0.1 ? 0 : this.easyIdle + dt;
    this.crashT = -1;
    this.onGround = this.onRoof = false;
    fm.warp = false;
    fm.speedT = sp.cruise;

    // Which way: as steered; let go for a moment, gently round to the aim.
    let bank = kx * 0.85 * sp.bank;
    if (easy.aim && this.easyIdle > EASY_IDLE) {
      const off = Math.atan2(x - easy.aim.x, z - easy.aim.z) - fm.heading;
      bank = -clamp(Math.atan2(Math.sin(off), Math.cos(off)) * 1.2, -0.6, 0.6) * sp.bank;
    }
    // How high: over the ground (and any building) for the next few seconds, and level with the aim.
    const fx = -Math.sin(fm.heading), fz = -Math.cos(fm.heading);
    let low = -Infinity;
    for (let i = 0; i <= 8; i++) {
      const d = i * fm.speed;
      low = Math.max(low, this.surface(x + fx * d, z + fz * d).h + EASY_CLEAR);
      if (i <= 4 && this.solids?.hitAt(x + fx * d, this.y, z + fz * d)) low = Math.max(low, this.y + 50);
    }
    const want = Math.abs(ky) > 0.1 ? clamp(this.y + ky * 90, low, low + EASY_TOP) : Math.max(low, easy.aim?.y ?? low + 40);
    const rise = (want - this.y) / 1.5;
    fm.hold = { bank, gamma: clamp(rise / Math.max(1, fm.speed), -0.35, 0.6), rise: clamp(rise, -12, 20) };

    const n = Math.ceil(dt / 0.0168), h = dt / n;
    for (let i = 0; i < n; i++) {
      fm.step(h, { pitch: 0, roll: 0, yaw: 0 }, this.burn(h), null);
      x -= Math.sin(fm.heading) * fm.along * h;
      z -= Math.cos(fm.heading) * fm.along * h;
      this.y += fm.rise * h;
    }
    // Too steep to climb over in time, or a building in the way: lifted clear.
    const floor = this.surface(x, z).h + this.gear() + 15;
    if (this.y < floor) this.y += (floor - this.y) * ease(dt, 0.15);
    if (this.touching(x, this.y, z)) this.y += 40 * dt;
    [this.lon, this.lat] = far.lonLat(x, z);
    fm.attitude(this.q, sp.anim === 'saucer' ? Math.sin(this.spin * 0.3) * 0.02 : 0);
    this.throttle = this.speedRange();
    this.climb = (this.y - y0) / dt;
  }

  /** Leave easy flight: the ordinary controls again, from straight and level. */
  endEasy() {
    this.easy = null;
    this.fm.hold = null;
    this.keys.clear();
  }

  /** Where it is (local metres, drawn height), which way it's heading, and how fast. */
  where() {
    const [x, z] = this.scene.farField!.toLocal(this.lon, this.lat);
    return { x, y: this.y, z, heading: this.fm.heading, speed: this.fm.speed, gamma: this.fm.gamma, bank: this.fm.bank, down: this.crashT >= 0, onGround: this.onGround };
  }

  /** The surface under a local point: height (drawn units) and whether it's water. */
  surface(x: number, z: number) {
    const s = this.scene;
    // The quadtree only knows the tiles in view, and from high up the ground
    // under the craft isn't: the simulation's heights there.
    const raw = s.groundAt(x, z) ?? s.elevationAtWorld(x, z);
    return { h: Math.max(raw ?? 0, s.level) * s.exag, water: (raw ?? 0) <= s.level };
  }

  /** The surface to land on under a craft whose wheels are at y: the ground, or a flat roof it's over. */
  private floor(x: number, z: number, y: number) {
    const g = this.surface(x, z), roof = this.solids?.roofAt(x, z, y + 1) ?? null;
    return roof !== null && roof > g.h ? { h: roof, water: false, roof: true } : { ...g, roof: false };
  }

  /** What the craft touches with its middle at a point. */
  private touching(x: number, y: number, z: number): Hit | null {
    if (!this.solids) return null;
    for (const t of this.tips) {
      const p = this.tip.copy(t).applyQuaternion(this.q), h = this.solids.hitAt(x + p.x, y + p.y, z + p.z);
      if (h) return h;
    }
    return null;
  }

  /** Flew into something between two points? (Not if it was already in it: it loaded in around the craft.) */
  private struckOn(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): Hit | null {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2.5));
    for (let i = 1; i <= n; i++) {
      const f = i / n, h = this.touching(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f, z0 + (z1 - z0) * f);
      if (h) return this.touching(x0, y0, z0) ? null : h;
    }
    return null;
  }

  /** How far the camera can be from its target, out to d, before something solid is in the way. */
  private clearBehind(t: readonly number[], yaw: number, pitch: number, d: number) {
    if (!this.solids) return d;
    const cx = Math.cos(pitch) * Math.sin(yaw), cy = Math.sin(pitch), cz = Math.cos(pitch) * Math.cos(yaw);
    for (let r = 3; r <= d + 2; r += 2)
      if (this.solids.hitAt(t[0] + cx * r, t[1] + cy * r, t[2] + cz * r, false)) return Math.max(3, r - 2.5);
    return d;
  }

  private gear() {
    return this.model?.gear ?? 1.5;
  }

  private step(dt: number) {
    const far = this.scene.farField!, fm = this.fm, sp = fm.spec, hover = fm.hovers;
    const lo = this.minSpeed();
    // (In a game speed is what boost is for.)
    if (this.boost) fm.speedT = sp.cruise;
    else fm.speedT = clamp(fm.speedT + this.axis(['KeyF'], ['ShiftLeft', 'ShiftRight', 'KeyR']) * dt * (sp.max - lo) / 3, lo, sp.max);
    const [x, z] = far.toLocal(this.lon, this.lat);
    // W / ↑ push the nose down, S / ↓ pull it up (as does the touch stick, pulled back).
    const stick = {
      pitch: this.axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']) + this.stick.pitch,
      roll: this.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']) + this.stick.roll,
      yaw: this.axis(['KeyQ'], ['KeyE']) + this.stick.yaw,
    };
    if (fm.hold) {
      const touched = Math.max(Math.abs(stick.pitch), Math.abs(stick.roll)) > 0.15;
      if (!touched) this.holdSet = true;
      else if (this.holdSet) fm.hold = null;
    }
    fm.step(dt, stick, this.burn(dt), this.onGround ? this.slope : null);
    const h = fm.along, fx = -Math.sin(fm.heading), fz = -Math.cos(fm.heading);
    const nx = x + fx * h * dt, nz = z + fz * h * dt, gear = this.gear();
    // Sharper ground loaded in above us: not something we flew into.
    const here = this.surface(x, z).h + gear;
    if (!this.onGround && this.y < here) this.y = here + 1;
    const y0 = this.y, wheels = y0 - gear, below = this.floor(nx, nz, wheels), ground = below.h + gear;
    const slope = this.slope = below.roof ? 0 : (this.surface(nx + fx * 30, nz + fz * 30).h - below.h) / 30;
    const pulling = fm.input.pitch > 0.2;
    if (this.onGround) {
      // Rolling (or standing). Pull up with enough speed to fly again.
      if (slope > 0.5 && fm.speed > 12) { this.crash(); return; }
      if (this.onRoof && ground < this.y - 2) {
        this.onGround = false; // off the edge of a roof: flying again
        if (!hover) fm.speedT = Math.max(fm.speedT, sp.cruise);
      } else if (pulling && (hover || fm.speed > sp.stall)) {
        this.onGround = false;
        this.y = ground + 0.5;
        if (!hover) fm.speedT = Math.max(fm.speedT, sp.cruise);
      } else this.y = ground;
    } else {
      this.y += fm.rise * dt;
      if (this.y <= ground) {
        const face = Math.max(slope, (below.h - this.floor(nx - fx * 30, nz - fz * 30, wheels).h) / 30);
        const into = face * h - fm.rise; // how fast the ground and the craft meet
        // (No landing in the middle of a game: it's a crash, and straight back in.)
        if (this.respawn || (below.water && !sp.water) || into > (hover ? LAND_HOVER : LAND) || Math.abs(fm.bank) > LAND_BANK) { this.crash(); return; }
        this.y = ground;
        this.onGround = true;
        fm.settle();
        fm.hold = null;
        if (!pulling) fm.speedT = 0; // roll out to a stop (a bounce while taking off carries on)
      }
    }
    this.onRoof = this.onGround && below.roof;
    // (Nudging something at walking pace on the ground does no harm.)
    const hit = this.onGround && fm.speed < 4 ? null : this.struckOn(x, y0, z, nx, this.y, nz);
    if (hit) { this.crash(hit); return; }
    [this.lon, this.lat] = far.lonLat(nx, nz);
    // Where it was each second while well clear of the ground: where a crash puts it back.
    this.trailT += dt;
    if (this.trailT > 1 && this.y - ground > 60) {
      this.trailT = 0;
      this.trail.push({ lon: this.lon, lat: this.lat, y: this.y / this.scene.exag, heading: fm.heading });
      if (this.trail.length > 8) this.trail.shift();
    }
    fm.attitude(this.q, sp.anim === 'saucer' ? Math.sin(this.spin * 0.3) * 0.02 : 0);
    this.throttle = fm.warp ? 1 : this.speedRange();
  }

  private crash(into: Hit | null = null) {
    this.struck = into;
    this.crashT = 0;
    this.fm.halt();
    this.onCrash?.();
  }

  /** A height to start at: 300 m over the highest ground in the first 5 km. */
  private clearAhead(x: number, z: number, far = 5000, over = 300) {
    let top = -Infinity;
    for (let d = 0; d <= far; d += 100) top = Math.max(top, this.surface(x - Math.sin(this.fm.heading) * d, z - Math.cos(this.fm.heading) * d).h);
    return top + over;
  }

  /** Back in the air after a crash: where it was some seconds before, high enough to clear what's ahead. */
  private again() {
    const s = this.scene, far = s.farField!, p = this.trail[0];
    if (this.respawn) {
      this.place(this.respawn());
      s.rig.easeFromHere(500);
      return;
    }
    if (p) { this.lon = p.lon; this.lat = p.lat; }
    this.fm.reset(p?.heading ?? this.fm.heading);
    const [x, z] = far.toLocal(this.lon, this.lat);
    this.y = Math.max((p?.y ?? 0) * s.exag, this.clearAhead(x, z));
    s.camera.distance = this.spec.cam;
    this.crashT = -1;
    this.trail = [];
    this.onGround = false;
    this.fm.attitude(this.q);
    this.camYaw = this.fm.heading;
    s.rig.easeFromHere(900);
  }

  /** Propellers turn, the saucer spins, wings flap harder when climbing or speeding up. */
  private animate(dt: number) {
    const fm = this.fm, sp = fm.spec;
    const effort = fm.warp ? 1 : clamp(0.3 + (fm.gamma / Math.max(0.05, sp.gamma)) * 0.7 + (fm.speedT - fm.speed) / 8 + (this.boosting ? 0.6 : 0), 0, 1);
    this.prop = (this.prop + dt * (10 + effort * 55)) % (Math.PI * 2);
    // Rotors: a helicopter's always turn (fast enough to read as a blur); an air
    // taxi's lift rotors spin down to a stop once its wing carries it.
    const rotorWant = sp.anim === 'heli' ? 26 : sp.anim === 'evtol' ? 30 * clamp(1 - (fm.speed - 18) / 22, 0, 1) : 0;
    this.rotorRate += (rotorWant - this.rotorRate) * ease(dt, 0.8);
    this.rotor = (this.rotor + dt * this.rotorRate) % (Math.PI * 2);
    this.spin = (this.spin + dt * (1.5 + effort * 3)) % (Math.PI * 200);
    if (sp.anim === 'wings' && !this.onGround) {
      const big = sp.id === 'dragon' ? 0.8 : sp.id === 'roc' ? 0.75 : 1;
      this.flapPhase += dt * (2.2 + effort * 2.6) * big;
      const amp = 0.05 + effort * 0.4;
      this.flap = Math.sin(this.flapPhase) * amp + 0.1;
    } else this.flap += (0.15 - this.flap) * ease(dt, 0.3);
    const u = this.mat.uniforms;
    u.uProp.value = this.prop;
    u.uSpin.value = this.spin;
    u.uRotor.value = this.rotor;
    u.uFlap.value = this.flap;
    this.sway = (this.sway + dt * (1.6 + effort * 1.5)) % (Math.PI * 200);
    u.uSway.value = this.sway;
  }

  /** Place the model and the camera. */
  private follow(dt: number) {
    const s = this.scene, far = s.farField!;
    const [x, z] = far.toLocal(this.lon, this.lat);
    const pos = this.pos.set(x, this.y, z);
    for (const m of [this.body, this.glass]) {
      m.matrix.compose(pos, this.q, this.one);
      m.matrixWorld.copy(m.matrix);
    }
    const down = this.crashT >= 0;
    this.body.visible = this.glass.visible = this.view === 'chase' && !!this.model && !down;
    this.boom.visible = down;
    if (down) {
      const t = this.crashT;
      (this.boom.material as THREE.RawShaderMaterial).uniforms.uT.value = t;
      this.boom.position.set(x, this.y + 2 + t * 5, z);
      this.boom.scale.setScalar(this.spec.cam * (0.08 + 0.24 * (1 - Math.exp(-t * 3.5))));
      this.boom.updateMatrixWorld();
    }
    const fwd = this.forward();
    const up = this.upV.set(0, 1, 0).applyQuaternion(this.q);
    const cam = s.camera;
    // The camera follows the way it's going, not every wobble of the nose.
    // (A hover's straight up or down isn't a way to look.)
    const fm = this.fm, nose = fm.hovers ? clamp(fm.gamma, -0.3, 0.3) : fm.gamma;
    let dy = fm.heading - this.camYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    cam.roll = 0;
    const look = s.flyLook;
    // Last frame's pull-in, undone (unless the distance was changed since).
    if (this.camCut && cam.distance === this.camCut.to) cam.distance = this.camCut.from;
    this.camCut = null;
    if (!look.held) { const k = 1 - ease(dt, 0.35); look.yaw = Math.atan2(Math.sin(look.yaw), Math.cos(look.yaw)) * k; look.pitch *= k; }
    if (this.view === 'cockpit' && !down) {
      // Behind the dash the seat looks down a few degrees, cabin and all, so there's ground to see over it.
      const dash = this.spec.id === 'skylark';
      this.seat.copy(this.q);
      if (dash) this.seat.multiply(TIP);
      const ahd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.seat);
      this.camYaw = Math.atan2(-ahd.x, -ahd.z);
      this.camPitch = -Math.asin(clamp(ahd.y, -1, 1));
      // Sat in it, the horizon tips as the craft banks; drag to look about.
      const ahead = 60, yaw = this.camYaw + look.yaw, pitch = clamp(this.camPitch + look.pitch, -1.4, 1.4);
      cam.roll = Math.atan2(this.side.set(1, 0, 0).applyQuaternion(this.seat).y, new THREE.Vector3(0, 1, 0).applyQuaternion(this.seat).y) * Math.cos(look.yaw);
      const eye = pos.addScaledVector(up, this.spec.anim === 'wings' ? 2.2 : 0.9).addScaledVector(fwd, -0.6);
      cam.target[0] = eye.x - Math.sin(yaw) * Math.cos(pitch) * ahead;
      cam.target[1] = eye.y - Math.sin(pitch) * ahead;
      cam.target[2] = eye.z - Math.cos(yaw) * Math.cos(pitch) * ahead;
      cam.distance = ahead;
      cam.yaw = yaw;
      cam.pitch = pitch;
      // (Not while the view swoops in: the eye isn't in the seat yet.)
      if (dash && !s.rig.easing) {
        this.cockpit?.update(dt, eye, this.seat, {
          ...this.state(), bank: fm.bank, pitch: Math.asin(clamp(fwd.y, -1, 1)), turn: fm.turn,
          shake: this.onGround ? clamp(fm.speed / 20, 0, 1) : this.boosting ? 0.6 : 0.12,
        }, s.viewCamera.aspect);
      } else this.cockpit?.hide();
    } else {
      this.cockpit?.hide();
      const k = ease(dt, 0.35);
      this.camYaw += dy * k;
      this.camPitch += (down ? 0.35 : clamp(0.2 - nose * 0.5, -0.12, 1.2) - this.camPitch) * k;
      cam.target[0] = pos.x + up.x * 2;
      cam.target[1] = pos.y + up.y * 2;
      cam.target[2] = pos.z + up.z * 2;
      if (cam.distance > 600 || cam.distance < 10) cam.distance = this.spec.cam;
      // A crash is watched from further back.
      if (down) cam.distance += (Math.max(cam.distance, this.spec.cam * 2.4) - cam.distance) * ease(dt, 0.25);
    }
    if (this.view === 'chase' || down) {
      cam.yaw = this.camYaw + look.yaw;
      cam.pitch = clamp(this.camPitch + look.pitch, -0.4, 1.45);
      // Low down, the camera looks over a rise behind instead of from inside it.
      const r = cam.distance * Math.cos(cam.pitch);
      const floor = this.surface(cam.target[0] + r * Math.sin(cam.yaw), cam.target[2] + r * Math.cos(cam.yaw)).h + 3;
      const need = Math.asin(clamp((floor - cam.target[1]) / cam.distance, -1, 1));
      this.camLift += (Math.max(0, need - cam.pitch) - this.camLift) * ease(dt, need - cam.pitch > this.camLift ? 0.06 : 0.5);
      cam.pitch = Math.min(1.45, cam.pitch + this.camLift);
      // In front of any building, bridge or pier in the way (trees it looks through): in at once, out gently.
      const clear = this.clearBehind(cam.target, cam.yaw, cam.pitch, cam.distance);
      this.camNear = clear < this.camNear ? clear : this.camNear + (clear - this.camNear) * ease(dt, 0.5);
      if (this.camNear < cam.distance) {
        this.camCut = { from: cam.distance, to: this.camNear };
        cam.distance = this.camNear;
      }
    } else this.camNear = Infinity;
  }

  state(): FlightState {
    const s = this.scene, far = s.farField;
    let agl = 0;
    if (far) {
      const [x, z] = far.toLocal(this.lon, this.lat);
      agl = this.y - this.floor(x, z, this.y - this.gear()).h - this.gear();
    }
    const v = this.fm.speed;
    return {
      craft: this.spec.id, warp: this.fm.warp,
      knots: v * 1.944, altFt: (this.y / s.exag) * 3.281, aglFt: (Math.max(0, agl) / s.exag) * 3.281,
      throttle: this.throttle, stick: this.fm.input, climbFpm: (this.climb / s.exag) * 196.85,
      onGround: this.onGround, crashed: this.crashT >= 0, view: this.view,
      lat: this.lat, lon: this.lon, holding: !!this.fm.hold, struck: this.crashT >= 0 ? this.struck : null,
    };
  }

  dispose() {
    this.stop();
    this.cockpit?.dispose();
    this.puffs.dispose();
    this.scene.layers.remove(this.group);
    this.mat.dispose();
    this.glassMat.dispose();
    this.boom.geometry.dispose();
    (this.boom.material as THREE.Material).dispose();
  }
}
