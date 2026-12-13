// The rides of Fly mode: original craft built in Blender (craft.ts), each
// flown one of two ways.
//
//  - Easy (the default): steered, not piloted. Up climbs and down descends,
//    left and right bank into a turn that levels out when let go, speed holds
//    itself, the ground is met gently. Smooth by construction: every input
//    eases towards its target instead of setting a rate.
//  - Real: lift, drag and thrust on a velocity of its own, flown fly-by-wire:
//    the yoke sets a bank and a climb angle and the craft holds them when let
//    go (no drifting, no rolling over). Speed bleeds in climbs and steep
//    turns, too slow can't hold height, and a hard or wrong landing crashes.
//    The yoke is the right way round (forward: nose down).
//
// Position is kept in lon/lat so it stays put when the detailed window
// re-centres under it. Heights are in drawn units (terrain × exaggeration).

import * as THREE from 'three';
import { COMMON } from './shaders';
import type { Scene } from './scene';
import { KIND, craftSpec, loadCraft, type CraftId, type CraftModel, type CraftSpec } from './craft';

const G = 9.81;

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
out vec3 vPos;
out vec3 vN;
out vec3 vCol;
out float vGlow;
vec3 rotZ(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(c * v.x - s * v.y, s * v.x + c * v.y, v.z); }
vec3 rotY(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(c * v.x + s * v.z, v.y, -s * v.x + c * v.z); }
bool is(float k, float kind) { return abs(k - kind) < 0.5; }
void main() {
  vec3 p = position;
  vec3 n = normal;
  float k = aKind;
  if (is(k, ${KIND.prop}.0)) { p = aPivot + rotZ(p - aPivot, uProp); n = rotZ(n, uProp); }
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
  fragColor = vec4(mix(col, hazeColor(vPos), hazeAt(vPos)), 1.0);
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
  fragColor = vec4(mix(col, hazeColor(vPos), hazeAt(vPos)), mix(0.35, 0.9, fres));
}`;

export type FlightMode = 'easy' | 'real';

export type FlightState = {
  craft: CraftId; mode: FlightMode;
  knots: number; altFt: number; aglFt: number; climbFpm: number;
  /** Real: throttle; Easy: the speed asked for, both 0..1 */
  throttle: number;
  stalled: boolean; onGround: boolean; crashed: boolean; view: 'chase' | 'cockpit'; lat: number; lon: number;
};

const KEYS = new Set([...Array.from({ length: 10 }, (_, i) => `Digit${i}`), 'KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'Space', 'KeyC']);

const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const ease = (dt: number, tau: number) => 1 - Math.exp(-dt / tau);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export class Aircraft {
  private group = new THREE.Group();
  private body: THREE.Mesh;
  private glass: THREE.Mesh;
  private mat: THREE.RawShaderMaterial;
  private glassMat: THREE.RawShaderMaterial;
  private spec: CraftSpec = craftSpec('skylark');
  private model: CraftModel | null = null;
  private loading = 0;
  mode: FlightMode = 'easy';
  private lon = 0;
  private lat = 0;
  private y = 0;
  private q = new THREE.Quaternion();
  private vel = new THREE.Vector3();
  // Easy mode's own state: heading, bank, climb, speed and the speed asked for.
  private heading = 0;
  private bank = 0;
  private climbE = 0;
  private gamma = 0;
  /** Real: the bank and climb angle asked for, and the bank and angle of attack flown. */
  private bankCmd = 0;
  private gammaCmd = 0;
  private bankNow = 0;
  private alphaNow = 0.03;
  /** Smoothed stick, -1..1 (keys ease in and out). */
  private input = { pitch: 0, roll: 0, yaw: 0 };
  private speed = 0;
  private speedT = 0;
  /** Real mode, 0..1 */
  throttle = 0.6;
  private rates = new THREE.Vector3();
  private keys = new Set<string>();
  /** Touch or on-screen input, -1..1 (pitch: + stick pulled back / down; roll: + right). */
  stick = { pitch: 0, roll: 0, yaw: 0 };
  private onGround = false;
  private stalled = false;
  private crashed = 0; // seconds left showing the crash
  private camYaw = 0;
  private camPitch = 0.2;
  private prop = 0;
  private spin = 0;
  private flap = 0;
  private flapPhase = 0;
  private sway = 0;
  private climb = 0;
  view: 'chase' | 'cockpit' = 'chase';
  private abort = new AbortController();
  private prevDistance = 0;
  private tmp = new THREE.Vector3();
  private fwd = new THREE.Vector3();
  private upV = new THREE.Vector3();
  private right = new THREE.Vector3();
  private acc = new THREE.Vector3();
  private rot = new THREE.Quaternion();
  private euler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(private scene: Scene) {
    const uniforms = { ...scene.shared, uProp: { value: 0 }, uSpin: { value: 0 }, uFlap: { value: 0 }, uSway: { value: 0 } };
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
    this.group.visible = false;
    scene.layers.add(this.group);
    this.setCraft('skylark');
  }

  get active() {
    return this.scene.flying;
  }

  get craft(): CraftId {
    return this.spec.id;
  }

  /** Swap the ride (mid-flight too: it carries on at the new one's cruise). */
  setCraft(id: CraftId) {
    this.spec = craftSpec(id);
    const ticket = ++this.loading;
    loadCraft(this.spec.id).then((m) => {
      if (ticket !== this.loading) return;
      this.model = m;
      this.body.geometry = m.body;
      this.glass.geometry = m.glass ?? new THREE.BufferGeometry();
    }).catch(() => {});
    const sp = this.spec;
    this.speedT = sp.cruise;
    if (this.scene.flying) {
      this.speed = sp.cruise;
      this.vel.copy(this.forward()).multiplyScalar(sp.cruise);
      this.scene.camera.distance = sp.cam;
    }
  }

  setMode(mode: FlightMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    // Carry the motion across.
    if (this.easy()) this.fromAttitude();
    else {
      this.vel.copy(this.forward()).multiplyScalar(this.speed).setY(this.climbE);
      this.bankNow = this.bankCmd = clamp(this.bank, -1.15, 1.15);
      this.gammaCmd = this.gamma;
      this.throttle = this.trimThrottle();
    }
  }

  private easy() {
    return this.mode === 'easy' || !!this.spec.arcade;
  }

  private forward() {
    return this.fwd.set(0, 0, -1).applyQuaternion(this.q);
  }

  /** Easy mode's heading, bank, climb and speed from the current attitude and motion. */
  private fromAttitude() {
    this.euler.setFromQuaternion(this.q, 'YXZ');
    this.heading = this.euler.y;
    this.bank = clamp(-this.euler.z, -this.spec.bank, this.spec.bank);
    const h = Math.hypot(this.vel.x, this.vel.z);
    this.speed = h || this.spec.cruise;
    this.climbE = this.vel.y;
    this.gamma = clamp(Math.atan2(this.vel.y, Math.max(1, h)), -this.spec.gamma * 1.2, this.spec.gamma);
    this.speedT = clamp(this.speed, this.minSpeed(), this.spec.max);
  }

  /** Real: the throttle that holds level flight at cruise. */
  private trimThrottle() {
    const sp = this.spec;
    return clamp((sp.cruise / sp.max) ** 2 * (1 + 0.6 * 0.42 * 0.42) / 1.1, 0.15, 0.9);
  }

  private minSpeed() {
    return this.spec.stall ? this.spec.stall * 1.3 : 0;
  }

  /** Take off from where the camera looks: airborne, heading the way it faces. */
  start() {
    const s = this.scene, far = s.farField;
    if (!far || s.flying) return;
    const cam = s.camera;
    [this.lon, this.lat] = far.lonLat(cam.target[0], cam.target[2]);
    const g = Math.max(s.groundAt(cam.target[0], cam.target[2]) ?? 0, s.level) * s.exag;
    this.y = g + 450;
    this.heading = cam.yaw;
    this.q.setFromEuler(this.euler.set(0, cam.yaw, 0, 'YXZ'));
    this.speed = this.speedT = this.spec.cruise;
    this.vel.copy(this.forward()).multiplyScalar(this.speed);
    this.bank = this.climbE = this.gamma = 0;
    this.bankCmd = this.gammaCmd = this.bankNow = 0;
    this.alphaNow = 0.03;
    this.input = { pitch: 0, roll: 0, yaw: 0 };
    this.rates.set(0, 0, 0);
    this.throttle = this.trimThrottle();
    this.onGround = false;
    this.crashed = 0;
    this.camYaw = cam.yaw;
    this.camPitch = 0.2;
    this.prevDistance = cam.distance;
    cam.distance = this.spec.cam;
    // Swoop from the explore view into the chase view instead of cutting to it.
    s.rig.cancelMove();
    s.rig.easeFromHere(1600);
    s.flying = true;
    this.group.visible = true;
    const opts = { signal: this.abort.signal };
    window.addEventListener('keydown', this.down, opts);
    window.addEventListener('keyup', this.up, opts);
    window.addEventListener('blur', () => this.keys.clear(), opts);
  }

  /** Back to the orbit camera, looking down at where the plane was. */
  stop() {
    const s = this.scene;
    if (!s.flying) return;
    s.flying = false;
    this.group.visible = false;
    this.keys.clear();
    this.abort.abort();
    this.abort = new AbortController();
    const cam = s.camera;
    cam.distance = Math.max(2500, Math.min(this.prevDistance || 4000, 8000));
    cam.pitch = 0.6;
    // Pull back out to the explore view from where the chase camera was.
    s.rig.easeFromHere(1400);
  }

  private down = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest?.('input, select, textarea')) return;
    if (!KEYS.has(e.code)) return;
    e.preventDefault();
    if (e.code === 'KeyC' && !e.repeat) this.view = this.view === 'chase' ? 'cockpit' : 'chase';
    // 1-9, 0: 10-90 %, 100 % (Real: throttle; Easy: speed).
    const digit = /^Digit(\d)$/.exec(e.code);
    if (digit) {
      const f = digit[1] === '0' ? 1 : Number(digit[1]) / 10;
      this.throttle = f;
      this.speedT = this.minSpeed() + (this.spec.max - this.minSpeed()) * f;
    }
    this.keys.add(e.code);
  };
  private up = (e: KeyboardEvent) => this.keys.delete(e.code);

  private axis(neg: string[], pos: string[]) {
    return (pos.some((k) => this.keys.has(k)) ? 1 : 0) - (neg.some((k) => this.keys.has(k)) ? 1 : 0);
  }

  /** Easy: the speed asked for, 0..1 of the craft's range (the on-screen buttons). */
  nudgeSpeed(d: number) {
    if (this.easy()) {
      const lo = this.minSpeed();
      this.speedT = clamp(this.speedT + d * (this.spec.max - lo), lo, this.spec.max);
    } else this.throttle = clamp(this.throttle + d, 0, 1);
  }

  /** One step of flight; then the camera follows. */
  update(dt: number) {
    const s = this.scene, far = s.farField;
    if (!s.flying || !far || dt <= 0) return;
    dt = Math.min(dt, 0.05);
    if (this.crashed > 0) {
      this.crashed -= dt;
      if (this.crashed <= 0) this.respawn();
      this.follow(dt);
      return;
    }
    const prevY = this.y;
    if (this.easy()) this.stepEasy(dt);
    else this.stepReal(dt);
    if (this.crashed > 0) { this.follow(dt); return; }
    this.climb = (this.y - prevY) / dt;
    this.animate(dt);
    this.follow(dt);
  }

  /** The surface under a local point: height (drawn units) and whether it's water. */
  private surface(x: number, z: number) {
    const s = this.scene;
    const raw = s.groundAt(x, z);
    return { h: Math.max(raw ?? 0, s.level) * s.exag, water: (raw ?? 0) <= s.level };
  }

  private gear() {
    return this.model?.gear ?? 1.5;
  }

  private stepEasy(dt: number) {
    const far = this.scene.farField!, sp = this.spec;
    // Keys ease in (a tap is a nudge, a hold is full), like a stick moved by hand.
    const raw = this.input;
    raw.pitch += (clamp(this.axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']) - this.stick.pitch, -1, 1) - raw.pitch) * ease(dt, 0.18);
    raw.roll += (clamp(this.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']) + this.stick.roll, -1, 1) - raw.roll) * ease(dt, 0.12);
    raw.yaw += (clamp(this.axis(['KeyQ'], ['KeyE']) + this.stick.yaw, -1, 1) - raw.yaw) * ease(dt, 0.15);
    const lo = this.minSpeed();
    this.speedT = clamp(this.speedT + this.axis(['ControlLeft', 'KeyF'], ['ShiftLeft', 'ShiftRight', 'KeyR']) * dt * (sp.max - lo) / 3, lo, sp.max);
    const want = this.keys.has('Space') ? sp.max : this.speedT;
    // Wings: banking is what turns it. The bank eases to where the stick says
    // (at the craft's roll rate) and back to level when let go; the turn is the
    // coordinated one for that bank, at a brisk "turning speed" so a full bank
    // comes round in 12-25 s instead of a minute.
    const bankWant = raw.roll * sp.bank;
    const db = bankWant - this.bank;
    const bankRate = Math.max(1.2, sp.rollRate * 1.4);
    this.bank += clamp(db * ease(dt, 0.25) * 4, -bankRate * dt, bankRate * dt);
    const vTurn = Math.max(8, Math.min(this.speed, sp.cruise * 0.6, 60));
    const turn = sp.arcade
      ? (this.bank / sp.bank) * 1.1
      : (G * Math.tan(this.bank)) / vTurn;
    this.heading -= (turn + raw.yaw * 0.3) * dt;
    // Nose: up/down sets the climb angle (eased), flown at the current speed.
    // Climbing costs speed and diving gains it; the auto-throttle wins it back.
    // Near the slowest it can fly, it can't climb much (the nose drops gently).
    const lift = sp.stall ? clamp((this.speed - lo * 0.9) / (sp.cruise - lo * 0.9), 0, 1) : 1;
    const gMax = sp.gamma * (raw.pitch > 0 ? 0.25 + 0.75 * lift : 1.2);
    this.gamma += (raw.pitch * gMax - this.gamma) * ease(dt, 0.45);
    if (!sp.arcade) {
      const accel = Math.max(3, sp.max / 8);
      this.speed += (clamp((want - this.speed) * 0.6, -accel, accel) - G * Math.sin(this.gamma) * 0.7) * dt;
      this.speed = clamp(this.speed, lo * 0.85, sp.max * 1.15);
    } else {
      const accel = sp.max / 3;
      this.speed += clamp(want - this.speed, -accel * dt, accel * dt);
    }
    const [x, z] = far.toLocal(this.lon, this.lat);
    const h = this.speed * Math.cos(this.gamma);
    const fx = -Math.sin(this.heading), fz = -Math.cos(this.heading);
    const nx = x + fx * h * dt, nz = z + fz * h * dt;
    const ground = this.surface(nx, nz).h + this.gear();
    // Near the ground the descent flattens out: a touchdown, never a crash.
    const agl = this.y - ground;
    let climb = this.speed * Math.sin(this.gamma);
    if (climb < 0 && agl < 30) climb = Math.max(climb, -Math.max(0.8, agl * 0.35));
    this.y += climb * dt;
    if (this.y <= ground) {
      this.y = ground;
      this.onGround = true;
      this.gamma = Math.max(0, this.gamma);
      climb = 0;
    } else if (this.y > ground + 0.5) this.onGround = false;
    // A plane on the ground needs flying speed to lift off.
    if (this.onGround && sp.stall && this.speed < sp.stall && this.gamma > 0) { this.y = ground; this.gamma = 0; climb = 0; }
    this.climbE = climb;
    this.stalled = false;
    [this.lon, this.lat] = far.lonLat(nx, nz);
    // Drawn attitude: the nose a little above the path (more when slow), banked.
    const aoa = sp.arcade ? 0 : clamp(0.035 * (sp.cruise / Math.max(this.speed, 1)) ** 2, 0, 0.2);
    const pitch = Math.atan2(climb, Math.max(h, 6)) + aoa;
    const wobble = sp.arcade ? Math.sin(this.spin * 0.3) * 0.02 : 0;
    this.q.setFromEuler(this.euler.set(sp.arcade ? raw.pitch * 0.12 : pitch, this.heading, -this.bank + wobble - raw.yaw * 0.06, 'YXZ'));
    this.vel.set(fx * h, climb, fz * h);
    this.throttle = (this.speedT - lo) / Math.max(1, sp.max - lo);
  }

  private stepReal(dt: number) {
    const far = this.scene.farField!, sp = this.spec, k = this.keys;
    this.throttle = clamp(this.throttle + this.axis(['ControlLeft', 'KeyF'], ['ShiftLeft', 'ShiftRight', 'KeyR']) * dt * 0.6, 0, 1);
    // Keys ease in and out (a tap is a nudge), like a yoke moved by hand.
    const raw = this.input;
    raw.pitch += (clamp(this.axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']) + this.stick.pitch, -1, 1) - raw.pitch) * ease(dt, 0.15);
    raw.roll += (clamp(this.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']) + this.stick.roll, -1, 1) - raw.roll) * ease(dt, 0.12);
    raw.yaw += (clamp(this.axis(['KeyQ'], ['KeyE']) + this.stick.yaw, -1, 1) - raw.yaw) * ease(dt, 0.2);
    const dz = (v: number) => (Math.abs(v) < 0.02 ? 0 : v);
    const pitchIn = dz(raw.pitch), rollIn = dz(raw.roll), yawIn = dz(raw.yaw);
    // Fly-by-wire, the way airliners fly: the yoke asks for a change and the
    // aircraft holds whatever you leave it at. Roll sets the bank (held when
    // let go, never past 66°, so it can't go over on its back); pitch sets
    // the climb or dive angle (held too). Below 5° of bank it settles level.
    // Lift, drag, thrust and gravity still decide what it can do: too slow and
    // it can't hold a climb (the nose is kept short of the stall and it sinks),
    // a dive gains speed, a climb bleeds it, a steep turn costs height.
    const BANK = 1.15, CLIMB = 0.45, DIVE = 0.55;
    this.bankCmd = clamp(this.bankCmd + rollIn * sp.rollRate * 0.9 * dt, -BANK, BANK);
    if (rollIn === 0 && Math.abs(this.bankCmd) < 0.09) this.bankCmd *= 1 - ease(dt, 0.8);
    this.gammaCmd = clamp(this.gammaCmd + pitchIn * sp.pitchRate * 0.6 * dt, -DIVE, CLIMB);
    const vel = this.vel;
    const v = Math.max(0.1, vel.length());
    const hv = Math.hypot(vel.x, vel.z);
    const gammaNow = Math.atan2(vel.y, Math.max(0.1, hv));
    // Bank follows the command at the craft's roll rate.
    this.bankNow += clamp((this.bankCmd - this.bankNow) * 4, -sp.rollRate, sp.rollRate) * dt;
    // Lift needed: hold the climb angle in the bank, plus a pull towards the one asked for.
    const liftK = G / (sp.cruise * sp.cruise * 0.4);
    const aStall = (1.5 - 0.25) / 5.5;
    const want = (G * Math.cos(gammaNow) + v * 1.2 * (this.gammaCmd - gammaNow)) / Math.max(0.3, Math.cos(this.bankNow));
    const CLwant = want / (liftK * v * v);
    const aMax = this.onGround ? 0.25 : aStall * 0.9;
    let alpha = clamp((CLwant - 0.25) / 5.5, -0.15, aMax);
    this.stalled = !this.onGround && alpha >= aMax - 1e-3 && v < sp.stall * 1.25; // "too slow": warned, not spun
    this.alphaNow += (alpha - this.alphaNow) * ease(dt, 0.2);
    alpha = this.alphaNow;
    const CL = 0.25 + 5.5 * alpha;
    // Attitude: nose along the path (plus the angle of attack), rudder adds a little yaw.
    const heading = hv > 0.5 ? Math.atan2(-vel.x, -vel.z) : this.euler.setFromQuaternion(this.q, 'YXZ').y;
    this.q.setFromEuler(this.euler.set(gammaNow + alpha, heading - yawIn * 0.08, -this.bankNow, 'YXZ'));
    const fwd = this.forward(), up = this.upV.set(0, 1, 0).applyQuaternion(this.q);
    const cd = G / (13 * sp.cruise * sp.cruise);
    const thrustMax = cd * sp.max * sp.max * 1.1 * (k.has('Space') ? 1.5 : 1);
    const q2 = v * v;
    const liftDir = this.tmp.copy(up).addScaledVector(vel, -up.dot(vel) / q2).normalize();
    const acc = this.acc.set(0, -G, 0)
      .addScaledVector(fwd, this.throttle * thrustMax)
      .addScaledVector(vel, -(cd * q2 * (1 + 0.6 * CL * CL)) / v);
    if (!this.onGround || v > sp.stall) acc.addScaledVector(liftDir, liftK * q2 * Math.max(0, CL));
    if (this.onGround) acc.addScaledVector(vel, (-0.06 * G) / v); // rolling friction
    vel.addScaledVector(acc, dt);
    // Rudder: a gentle flat turn.
    if (yawIn) vel.applyAxisAngle(Y, -yawIn * 0.12 * dt);
    if (this.onGround && vel.y < 0) vel.y = 0;
    const [x, z] = far.toLocal(this.lon, this.lat);
    const nx = x + vel.x * dt, nz = z + vel.z * dt;
    this.y += vel.y * dt;
    const surf = this.surface(nx, nz), ground = surf.h + this.gear();
    if (this.y < ground) {
      const sink = -vel.y;
      this.fwd.set(0, 0, -1).applyQuaternion(this.q);
      const nose = Math.asin(clamp(this.fwd.y, -1, 1));
      this.right.set(1, 0, 0).applyQuaternion(this.q);
      const roll = Math.asin(clamp(this.right.y, -1, 1));
      // A touchdown: gentle, wings level, not nose first, somewhere it can land.
      if ((this.onGround || (sink < 4 && v < sp.cruise * 1.3 && Math.abs(roll) < 0.25 && nose > -0.15)) && (!surf.water || sp.water)) {
        this.y = ground;
        vel.y = Math.max(0, vel.y);
        this.onGround = true;
        // Settle onto the wheels: wings level, nose no lower than flat.
        this.euler.setFromQuaternion(this.q, 'YXZ');
        this.q.setFromEuler(this.euler.set(Math.max(0, Math.min(0.25, this.euler.x)), this.euler.y, 0, 'YXZ'));
        this.bankNow = this.bankCmd = 0;
        this.gammaCmd = Math.max(0, this.gammaCmd);
      } else {
        this.crash();
        return;
      }
    } else if (this.y > ground + 0.5) this.onGround = false;
    [this.lon, this.lat] = far.lonLat(nx, nz);
    this.speed = v;
  }

  /** Propellers turn, the saucer spins, wings flap harder when climbing or speeding up. */
  private animate(dt: number) {
    const sp = this.spec;
    const effort = this.easy()
      ? clamp(0.3 + (this.gamma / Math.max(0.05, sp.gamma)) * 0.7 + (this.speedT - this.speed) / 8 + (this.keys.has('Space') ? 0.6 : 0), 0, 1)
      : this.throttle;
    this.prop = (this.prop + dt * (10 + effort * 55)) % (Math.PI * 2);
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
    u.uFlap.value = this.flap;
    this.sway = (this.sway + dt * (1.6 + effort * 1.5)) % (Math.PI * 200);
    u.uSway.value = this.sway;
  }

  private crash() {
    this.crashed = 2.5;
    this.vel.set(0, 0, 0);
    this.speed = 0;
  }

  private respawn() {
    const far = this.scene.farField!;
    const [x, z] = far.toLocal(this.lon, this.lat);
    this.y = this.surface(x, z).h + 450;
    this.euler.setFromQuaternion(this.q, 'YXZ');
    this.heading = this.euler.y;
    this.q.setFromEuler(this.euler.set(0, this.heading, 0, 'YXZ'));
    this.speed = this.speedT = this.spec.cruise;
    this.vel.copy(this.forward()).multiplyScalar(this.speed);
    this.bank = this.climbE = this.gamma = 0;
    this.bankCmd = this.gammaCmd = this.bankNow = 0;
    this.alphaNow = 0.03;
    this.input = { pitch: 0, roll: 0, yaw: 0 };
    this.rates.set(0, 0, 0);
    this.throttle = this.trimThrottle();
    this.onGround = false;
  }

  /** Place the model and the camera. */
  private follow(dt: number) {
    const s = this.scene, far = s.farField!;
    const [x, z] = far.toLocal(this.lon, this.lat);
    const pos = new THREE.Vector3(x, this.y, z);
    for (const m of [this.body, this.glass]) {
      m.matrix.compose(pos, this.q, this.tmp.set(1, 1, 1));
      m.matrixWorld.copy(m.matrix);
    }
    this.group.visible = this.view === 'chase' && this.crashed <= 0 && !!this.model;
    const fwd = this.forward();
    const up = this.upV.set(0, 1, 0).applyQuaternion(this.q);
    const cam = s.camera;
    // The camera follows the way it's going (its velocity), not every wobble of the nose.
    const dir = this.vel.lengthSq() > 4 ? this.tmp.copy(this.vel).normalize() : fwd;
    const h = Math.hypot(dir.x, dir.z);
    const wantYaw = h > 0.05 ? Math.atan2(-dir.x, -dir.z) : this.camYaw;
    let dy = wantYaw - this.camYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const nose = Math.asin(clamp(dir.y, -1, 1));
    if (this.view === 'cockpit') {
      this.camYaw = Math.atan2(-fwd.x, -fwd.z);
      this.camPitch = -Math.asin(clamp(fwd.y, -1, 1));
      const ahead = 60;
      const eye = pos.clone().addScaledVector(up, this.spec.anim === 'wings' ? 2.2 : 0.9).addScaledVector(fwd, -0.6);
      cam.target[0] = eye.x + fwd.x * ahead;
      cam.target[1] = eye.y + fwd.y * ahead;
      cam.target[2] = eye.z + fwd.z * ahead;
      cam.distance = ahead;
    } else {
      const k = ease(dt, 0.35);
      this.camYaw += dy * k;
      this.camPitch += (clamp(0.22 - nose * 0.6, 0.03, 1.2) - this.camPitch) * k;
      cam.target[0] = pos.x + up.x * 2;
      cam.target[1] = pos.y + up.y * 2;
      cam.target[2] = pos.z + up.z * 2;
      if (cam.distance > 600 || cam.distance < 10) cam.distance = this.spec.cam;
    }
    cam.yaw = this.camYaw;
    cam.pitch = this.camPitch;
  }

  state(): FlightState {
    const s = this.scene, far = s.farField;
    let agl = 0;
    if (far) {
      const [x, z] = far.toLocal(this.lon, this.lat);
      agl = this.y - this.surface(x, z).h - this.gear();
    }
    const v = this.easy() ? this.speed : this.vel.length();
    return {
      craft: this.spec.id, mode: this.easy() ? 'easy' : 'real',
      knots: v * 1.944, altFt: (this.y / s.exag) * 3.281, aglFt: (Math.max(0, agl) / s.exag) * 3.281,
      throttle: this.throttle, climbFpm: (this.climb / s.exag) * 196.85,
      stalled: this.stalled, onGround: this.onGround, crashed: this.crashed > 0, view: this.view,
      lat: this.lat, lon: this.lon,
    };
  }

  dispose() {
    this.stop();
    this.scene.layers.remove(this.group);
    this.mat.dispose();
    this.glassMat.dispose();
  }
}
