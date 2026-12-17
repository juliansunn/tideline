// The rides of Fly mode: original craft built in Blender (craft.ts), all
// flown one way. The stick sets the attitude: hold it and the craft climbs,
// dives or banks; let go and it flies straight and level. Speed is set apart
// and holds itself, give or take what a dive adds and a climb costs. Hovering
// craft (helicopter, air taxi, saucer) rise and sink, and stop in the air (H).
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

const G = 9.81;
/** Steepest climb or dive, full stick (rad, ~45°). */
const STEEP = 0.8;
/** Hardest touchdown (m/s into the ground) that is still a landing, and the steepest bank for one. */
const LAND = 9, LAND_HOVER = 11, LAND_BANK = 0.45;
/** Seconds from a crash to flying again. */
const CRASH_S = 2.6;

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
  fragColor = vec4(mix(col, hazeColor(vPos), hazeAt(vPos)), a);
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

export type FlightState = {
  craft: CraftId;
  knots: number; altFt: number; aglFt: number; climbFpm: number;
  /** the speed asked for, 0..1 of the craft's range */
  throttle: number;
  onGround: boolean; crashed: boolean; view: 'chase' | 'cockpit'; lat: number; lon: number;
};

const KEYS = new Set([...Array.from({ length: 10 }, (_, i) => `Digit${i}`), 'KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'Space', 'KeyC', 'KeyH']);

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
  private lon = 0;
  private lat = 0;
  private y = 0;
  private q = new THREE.Quaternion();
  private vel = new THREE.Vector3();
  private heading = 0;
  private bank = 0;
  /** Climb angle (rad; planes) and climb rate (m/s). */
  private gamma = 0;
  private rise = 0;
  /** Turn rate (rad/s), and the lean into speed changes. */
  private turn = 0;
  private exagSeen = 0;
  private prevSpeed = 0;
  private lean = 0;
  private rotor = 0;
  private rotorRate = 0;
  /** Seconds since the crash, or -1; and where it flew safely of late, to carry on from. */
  private crashT = -1;
  private trail: { lon: number; lat: number; y: number; heading: number }[] = [];
  private trailT = 0;
  private boom: THREE.Mesh;
  /** Smoothed stick, -1..1 (keys ease in and out). */
  private input = { pitch: 0, roll: 0, yaw: 0 };
  private speed = 0;
  private speedT = 0;
  /** The speed asked for, 0..1 of the craft's range (for the HUD). */
  throttle = 0.6;
  private keys = new Set<string>();
  /** Touch or on-screen input, -1..1 (pitch: + stick pulled back / down; roll: + right). */
  stick = { pitch: 0, roll: 0, yaw: 0 };
  private onGround = false;
  private camYaw = 0;
  private camPitch = 0.2;
  private camLift = 0;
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
    this.setCraft('skylark');
    scene.warmCasters?.(this.group); // (test scenes have none)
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
    this.speedT = this.onGround ? 0 : sp.cruise;
    if (this.scene.flying && !this.onGround) {
      this.speed = sp.cruise;
      this.vel.copy(this.forward()).multiplyScalar(sp.cruise);
    }
    if (this.scene.flying) this.scene.camera.distance = sp.cam;
  }

  private forward() {
    return this.fwd.set(0, 0, -1).applyQuaternion(this.q);
  }

  /** The speed asked for as 0..1 of the craft's range. */
  private speedRange() {
    const lo = this.minSpeed();
    return (this.speedT - lo) / Math.max(1, this.spec.max - lo);
  }

  private minSpeed() {
    if (this.onGround) return 0;
    return this.spec.stall ? this.spec.stall * 1.3 : 0;
  }

  /** Take off from where the camera looks: airborne, heading the way it faces. */
  start() {
    const s = this.scene, far = s.farField;
    if (!far || s.flying) return;
    const cam = s.camera;
    [this.lon, this.lat] = far.lonLat(cam.target[0], cam.target[2]);
    this.heading = cam.yaw;
    this.y = this.clearAhead(cam.target[0], cam.target[2]);
    this.q.setFromEuler(this.euler.set(0, cam.yaw, 0, 'YXZ'));
    this.speed = this.speedT = this.spec.cruise;
    this.vel.copy(this.forward()).multiplyScalar(this.speed);
    this.bank = this.gamma = this.rise = this.turn = this.lean = 0;
    this.crashT = -1;
    this.trail = [];
    this.trailT = 0;
    this.exagSeen = s.exag;
    Object.assign(s.flyLook, { yaw: 0, pitch: 0, held: false });
    this.prevSpeed = this.speed;
    this.input = { pitch: 0, roll: 0, yaw: 0 };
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
    // H: as slow as it goes (hovering craft stop and hover).
    if (e.code === 'KeyH') this.speedT = this.minSpeed();
    // 1-9, 0: 10-90 %, 100 % of the speed range.
    const digit = /^Digit(\d)$/.exec(e.code);
    if (digit) {
      const f = digit[1] === '0' ? 1 : Number(digit[1]) / 10;
      this.speedT = this.minSpeed() + (this.spec.max - this.minSpeed()) * f;
    }
    this.keys.add(e.code);
  };
  private up = (e: KeyboardEvent) => this.keys.delete(e.code);

  private axis(neg: string[], pos: string[]) {
    return (pos.some((k) => this.keys.has(k)) ? 1 : 0) - (neg.some((k) => this.keys.has(k)) ? 1 : 0);
  }

  /** The speed asked for, by a share of the craft's range (the on-screen buttons). */
  nudgeSpeed(d: number) {
    const lo = this.minSpeed();
    this.speedT = clamp(this.speedT + d * (this.spec.max - lo), lo, this.spec.max);
  }

  /** One step of flight; then the camera follows. */
  update(dt: number) {
    const s = this.scene, far = s.farField;
    if (!s.flying || !far || dt <= 0) return;
    dt = Math.min(dt, 0.05);
    // Exaggeration eased (auto, by the land): the same height in metres, the drawn one rescaled.
    const ex = this.scene.exag;
    if (this.exagSeen && ex !== this.exagSeen) this.y *= ex / this.exagSeen;
    this.exagSeen = ex;
    if (this.crashT >= 0) {
      this.crashT += dt;
      this.climb = 0;
      if (this.crashT > CRASH_S) this.again();
    } else {
      const prevY = this.y;
      this.step(dt);
      this.climb = (this.y - prevY) / dt;
    }
    this.animate(dt);
    this.follow(dt);
  }

  /** The surface under a local point: height (drawn units) and whether it's water. */
  private surface(x: number, z: number) {
    const s = this.scene;
    // The quadtree only knows the tiles in view, and from high up the ground
    // under the craft isn't: the simulation's heights there.
    const raw = s.groundAt(x, z) ?? s.elevationAtWorld(x, z);
    return { h: Math.max(raw ?? 0, s.level) * s.exag, water: (raw ?? 0) <= s.level };
  }

  private gear() {
    return this.model?.gear ?? 1.5;
  }

  private step(dt: number) {
    const far = this.scene.farField!, sp = this.spec, hover = !sp.stall;
    // Keys ease in (a tap is a nudge, a hold is full), like a stick moved by hand.
    const raw = this.input;
    // W / ↑ push the nose down, S / ↓ pull it up (as does the touch stick, pulled back).
    raw.pitch += (clamp(this.axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']) + this.stick.pitch, -1, 1) - raw.pitch) * ease(dt, 0.1);
    raw.roll += (clamp(this.axis(['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']) + this.stick.roll, -1, 1) - raw.roll) * ease(dt, 0.1);
    raw.yaw += (clamp(this.axis(['KeyQ'], ['KeyE']) + this.stick.yaw, -1, 1) - raw.yaw) * ease(dt, 0.15);
    const lo = this.minSpeed();
    this.speedT = clamp(this.speedT + this.axis(['ControlLeft', 'KeyF'], ['ShiftLeft', 'ShiftRight', 'KeyR']) * dt * (sp.max - lo) / 3, lo, sp.max);
    const want = this.keys.has('Space') ? sp.max : this.speedT;
    // Speed goes to what's asked; a dive adds to it and a climb costs some.
    const accel = sp.arcade ? sp.max / 3 : Math.max(5, sp.max / 8);
    this.speed += (clamp((want - this.speed) * 0.8, -accel, accel) - (hover ? 0 : G * 0.6 * Math.sin(this.gamma))) * dt;
    this.speed = clamp(this.speed, lo, sp.max * 1.15);
    // Left / right: a turn, with the bank that goes with it.
    const vTurn = Math.max(8, Math.min(this.speed, sp.cruise * 0.6, 60));
    const turnMax = sp.arcade ? 0.55 : Math.min(0.7, (G * Math.tan(sp.bank)) / vTurn);
    this.turn += (raw.roll * turnMax * (this.onGround ? 0.5 : 1) - this.turn) * ease(dt, 0.25);
    this.heading -= (this.turn + raw.yaw * 0.3) * dt;
    this.bank = this.onGround ? 0 : clamp(Math.atan((this.turn * Math.max(this.speed, 1)) / G), -sp.bank, sp.bank);
    // Up / down: planes climb or dive at an angle, hovering craft rise or sink at a rate.
    if (hover) {
      this.rise += (raw.pitch * Math.max(sp.climb, 10) - this.rise) * ease(dt, 0.3);
      this.gamma = Math.atan2(this.rise, Math.max(this.speed, 1));
    } else {
      this.gamma += (raw.pitch * STEEP - this.gamma) * ease(dt, 0.35);
      this.rise = this.speed * Math.sin(this.gamma);
    }
    const [x, z] = far.toLocal(this.lon, this.lat);
    const h = hover ? this.speed : this.speed * Math.cos(this.gamma);
    const fx = -Math.sin(this.heading), fz = -Math.cos(this.heading);
    const nx = x + fx * h * dt, nz = z + fz * h * dt, gear = this.gear();
    // Sharper ground loaded in above us: not something we flew into.
    const here = this.surface(x, z).h + gear;
    if (!this.onGround && this.y < here) this.y = here + 1;
    const below = this.surface(nx, nz), ground = below.h + gear;
    const slope = (this.surface(nx + fx * 30, nz + fz * 30).h - below.h) / 30;
    if (this.onGround) {
      // Rolling (or standing). Pull up with enough speed to fly again.
      const lift = raw.pitch > 0.2 && (hover || this.speed > sp.stall);
      if (slope > 0.5 && this.speed > 12) { this.crash(); return; }
      if (lift) {
        this.onGround = false;
        this.y = ground + 0.5;
        this.speedT = Math.max(this.speedT, hover ? 0 : sp.cruise);
      } else {
        this.y = ground;
        this.gamma = this.rise = 0;
      }
    } else {
      this.y += this.rise * dt;
      if (this.y <= ground) {
        const face = Math.max(slope, (below.h - this.surface(nx - fx * 30, nz - fz * 30).h) / 30);
        const into = face * h - this.rise; // how fast the ground and the craft meet
        if ((below.water && !sp.water) || into > (hover ? LAND_HOVER : LAND) || Math.abs(this.bank) > LAND_BANK) { this.crash(); return; }
        this.y = ground;
        this.onGround = true;
        this.gamma = this.rise = 0;
        this.speedT = 0; // roll out to a stop
      }
    }
    const climb = this.rise;
    [this.lon, this.lat] = far.lonLat(nx, nz);
    // Where it was each second while well clear of the ground: where a crash puts it back.
    this.trailT += dt;
    if (this.trailT > 1 && this.y - ground > 60) {
      this.trailT = 0;
      this.trail.push({ lon: this.lon, lat: this.lat, y: this.y / this.scene.exag, heading: this.heading });
      if (this.trail.length > 8) this.trail.shift();
    }
    // Drawn attitude. Planes: the nose a little above the path (more when slow).
    // Hovering craft lean into where they're going: nose down speeding up or fast
    // (the helicopter more, the air taxi's lift rotors give way to its pusher).
    const accNow = (this.speed - this.prevSpeed) / dt;
    this.prevSpeed = this.speed;
    this.lean += (clamp(accNow / 12, -1, 1) - this.lean) * ease(dt, 0.4);
    let pitch: number;
    if (sp.anim === 'heli') pitch = -0.22 * this.speed / sp.max - 0.12 * this.lean + raw.pitch * 0.03;
    else if (sp.anim === 'evtol') pitch = -0.05 * this.lean + 0.03 * clamp(1 - this.speed / 25, 0, 1);
    else if (sp.arcade) pitch = raw.pitch * 0.12;
    else pitch = Math.atan2(climb, Math.max(h, 6)) + clamp(0.035 * (sp.cruise / Math.max(this.speed, 1)) ** 2, 0, 0.2);
    const wobble = sp.anim === 'saucer' ? Math.sin(this.spin * 0.3) * 0.02 : 0;
    this.q.setFromEuler(this.euler.set(pitch, this.heading, -this.bank + wobble - raw.yaw * 0.06, 'YXZ'));
    this.vel.set(fx * h, climb, fz * h);
    this.throttle = this.speedRange();
  }

  private crash() {
    this.crashT = 0;
    this.speed = this.turn = this.gamma = this.rise = 0;
    this.vel.set(0, 0, 0);
  }

  /** A height to start at: 300 m over the highest ground in the first 5 km. */
  private clearAhead(x: number, z: number) {
    let top = -Infinity;
    for (let d = 0; d <= 5000; d += 100) top = Math.max(top, this.surface(x - Math.sin(this.heading) * d, z - Math.cos(this.heading) * d).h);
    return top + 300;
  }

  /** Back in the air after a crash: where it was some seconds before, high enough to clear what's ahead. */
  private again() {
    const s = this.scene, far = s.farField!, p = this.trail[0];
    if (p) { this.lon = p.lon; this.lat = p.lat; this.heading = p.heading; }
    const [x, z] = far.toLocal(this.lon, this.lat);
    this.y = Math.max((p?.y ?? 0) * s.exag, this.clearAhead(x, z));
    s.camera.distance = this.spec.cam;
    this.crashT = -1;
    this.trail = [];
    this.onGround = false;
    this.input = { pitch: 0, roll: 0, yaw: 0 };
    this.bank = 0;
    this.speed = this.speedT = this.prevSpeed = this.spec.cruise;
    this.camYaw = this.heading;
    s.rig.easeFromHere(900);
  }

  /** Propellers turn, the saucer spins, wings flap harder when climbing or speeding up. */
  private animate(dt: number) {
    const sp = this.spec;
    const effort = clamp(0.3 + (this.gamma / Math.max(0.05, sp.gamma)) * 0.7 + (this.speedT - this.speed) / 8 + (this.keys.has('Space') ? 0.6 : 0), 0, 1)
    this.prop = (this.prop + dt * (10 + effort * 55)) % (Math.PI * 2);
    // Rotors: a helicopter's always turn (fast enough to read as a blur); an air
    // taxi's lift rotors spin down to a stop once its wing carries it.
    const rotorWant = sp.anim === 'heli' ? 26 : sp.anim === 'evtol' ? 30 * clamp(1 - (this.speed - 18) / 22, 0, 1) : 0;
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
    const pos = new THREE.Vector3(x, this.y, z);
    for (const m of [this.body, this.glass]) {
      m.matrix.compose(pos, this.q, this.tmp.set(1, 1, 1));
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
    // The camera follows the way it's going (its velocity), not every wobble of the nose.
    const dir = this.vel.lengthSq() > 4 ? this.tmp.copy(this.vel).normalize() : fwd;
    const h = Math.hypot(dir.x, dir.z);
    const wantYaw = h > 0.05 ? Math.atan2(-dir.x, -dir.z) : this.camYaw;
    let dy = wantYaw - this.camYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const nose = Math.asin(clamp(dir.y, -1, 1));
    const look = s.flyLook;
    if (!look.held) { const k = 1 - ease(dt, 0.35); look.yaw = Math.atan2(Math.sin(look.yaw), Math.cos(look.yaw)) * k; look.pitch *= k; }
    if (this.view === 'cockpit' && !down) {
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
      this.camPitch += (down ? 0.35 : clamp(0.2 - nose * 0.5, -0.12, 1.2) - this.camPitch) * k;
      cam.target[0] = pos.x + up.x * 2;
      cam.target[1] = pos.y + up.y * 2;
      cam.target[2] = pos.z + up.z * 2;
      if (cam.distance > 600 || cam.distance < 10) cam.distance = this.spec.cam;
      // A crash is watched from further back.
      if (down) cam.distance += (Math.max(cam.distance, this.spec.cam * 2.4) - cam.distance) * ease(dt, 0.25);
    }
    cam.yaw = this.camYaw;
    cam.pitch = this.camPitch;
    if (this.view === 'chase' || down) {
      cam.yaw += look.yaw;
      cam.pitch = clamp(cam.pitch + look.pitch, -0.4, 1.45);
      // Low down, the camera looks over a rise behind instead of from inside it.
      const r = cam.distance * Math.cos(cam.pitch);
      const floor = this.surface(cam.target[0] + r * Math.sin(cam.yaw), cam.target[2] + r * Math.cos(cam.yaw)).h + 3;
      const need = Math.asin(clamp((floor - cam.target[1]) / cam.distance, -1, 1));
      this.camLift += (Math.max(0, need - cam.pitch) - this.camLift) * ease(dt, need - cam.pitch > this.camLift ? 0.06 : 0.5);
      cam.pitch = Math.min(1.45, cam.pitch + this.camLift);
    }
  }

  state(): FlightState {
    const s = this.scene, far = s.farField;
    let agl = 0;
    if (far) {
      const [x, z] = far.toLocal(this.lon, this.lat);
      agl = this.y - this.surface(x, z).h - this.gear();
    }
    const v = this.speed;
    return {
      craft: this.spec.id,
      knots: v * 1.944, altFt: (this.y / s.exag) * 3.281, aglFt: (Math.max(0, agl) / s.exag) * 3.281,
      throttle: this.throttle, climbFpm: (this.climb / s.exag) * 196.85,
      onGround: this.onGround, crashed: this.crashT >= 0, view: this.view,
      lat: this.lat, lon: this.lon,
    };
  }

  dispose() {
    this.stop();
    this.scene.layers.remove(this.group);
    this.mat.dispose();
    this.glassMat.dispose();
    this.boom.geometry.dispose();
    (this.boom.material as THREE.Material).dispose();
  }
}
