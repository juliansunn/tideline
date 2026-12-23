// Kraken!: a giant, silly sea monster comes up out of the real sea (or, far
// from any, out of the ground). Pop the glowing bulb on every tentacle, then
// the jewel on its head, and dodge the slime it throws. Beaten, it comes back
// with more arms, until it gives up and puts on a party hat: it only wanted
// to play.
//
// One rule for the eye: gold is what you shoot, red is what you keep away
// from, and your own shots are blue. Nothing else in the fight is gold or red,
// and nothing is gold until it can be hit.
//
// Everything is in metres from the monster's own spot, which is kept in
// lon/lat, so nothing jumps when the detailed window re-centres.

import * as THREE from 'three';
import { COMMON } from '../shaders';
import { clamp, ease } from '../flightModel';
import type { Aircraft, Spot } from '../aircraft';
import type { Scene } from '../scene';
import { Bursts, CRUISE, LIT, glow, material, matte, sideOf, wrap, type Level } from './kit';

/** A tentacle's height, how far from the middle it stands, and its radius at the root and the tip (m). */
const TALL = 125, STAND = 95, THICK = 10, THIN = 0.8;
/** How far up it the bulb sits (0..1), and the bulb's and the jewel's radius (m). */
const BULB_AT = 0.86, BULB = 9, JEWEL = 11;
/** The jewel's place over the sea with the head right up (m). */
const JEWEL_Y = 96, JEWEL_Z = -30;
const BOLT_V = 260, BOLT_S = 3.2, BOLTS = 40, BLOBS = 14, BLOB_R = 7;
/** Seconds the head stays silly after a rainbow toot. */
const GIGGLE_S = 5;

type Rules = {
  waves: number; hearts: number; bulb: number; jewel: number;
  /** aim help: how far off (rad) a shot still finds the target, and how hard it bends (1/s) */
  cone: number; bend: number;
  /** seconds between shots */
  reload: number;
  /** slime: seconds between throws, speed (m/s), and how well it leads its aim (0..1) */
  every: number; speed: number; lead: number;
};
export const KRAKEN_RULES: Record<Level, Rules> = {
  little: { waves: 2, hearts: 0, bulb: 3, jewel: 6, cone: 0.7, bend: 6, reload: 0.28, every: 4, speed: 38, lead: 0 },
  big: { waves: 3, hearts: 5, bulb: 5, jewel: 14, cone: 0.24, bend: 3, reload: 0.17, every: 2.3, speed: 75, lead: 0.55 },
  ace: { waves: 5, hearts: 3, bulb: 7, jewel: 22, cone: 0.1, bend: 1.6, reload: 0.13, every: 1.25, speed: 105, lead: 0.95 },
};
export const KRAKEN_MEDALS: Record<Level, [number, number, number, number]> = {
  little: [500, 2500, 5000, 6900], big: [2000, 6000, 12000, 18000], ace: [2500, 9000, 22000, 40000],
};
/** Shoot this; keep away from this; not yet. */
const GOLD = 0xffe838, RED = 0xff2a1a, DULL = 0x5a5470;
/** What to do now: pop the bulbs (done of total), hit the jewel (0..total), or nothing for a moment. */
export type Goal = { kind: 'wait' | 'bulbs' | 'jewel' | 'beaten'; done: number; total: number };
export type KrakenEvent = { by?: 'slime' | 'arm' | 'head'; kind: 'rise' | 'shot' | 'hit' | 'pop' | 'jewel' | 'wave' | 'hurt' | 'crash' | 'dodge' | 'giggle' | 'over'; points: number; wave: number; won?: boolean };

const ARM_VS = /* glsl */ `${COMMON}
in vec3 position; // round the arm (x, z, unit), and how far along it (y, 0..1)
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform vec3 uRoot;
uniform vec4 uArm;  // time, phase, how far up it is, wobble
uniform vec2 uLean;
out vec3 vPos;
out vec3 vN;
out vec2 vAt;
vec3 mid(float s) {
  float t = uArm.x, h = s * ${TALL.toFixed(1)};
  return uRoot + vec3(uLean.x * s * h + sin(t * 1.7 + uArm.y + s * 3.2) * 0.13 * h * uArm.w,
    h - (1.0 - uArm.z) * ${TALL.toFixed(1)},
    uLean.y * s * h + cos(t * 1.3 + uArm.y * 1.7 + s * 2.6) * 0.1 * h * uArm.w);
}
void main() {
  float s = position.y, r = mix(${THICK.toFixed(1)}, ${THIN.toFixed(1)}, s);
  vec3 up = normalize(mid(s + 0.02) - mid(s - 0.02));
  vec3 a = normalize(cross(up, vec3(0.0, 0.0, 1.0))), b = cross(a, up);
  vN = a * position.x + b * position.z;
  vPos = mid(s) + vN * r;
  vAt = vec2(atan(position.z, position.x), s);
  gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
}`;
const ARM_FS = /* glsl */ `${COMMON}
in vec3 vPos;
in vec3 vN;
in vec2 vAt;
uniform vec3 uTint;
out highp vec4 fragColor;
${LIT}
void main() {
  vec3 n = normalize(vN), V = normalize(uEye - vPos);
  // Pale suckers in two rows up one side, darker bands round the rest.
  vec2 c = vec2((abs(vAt.x) - 0.45) * 2.2, fract(vAt.y * 22.0) * 2.0 - 1.0);
  float sucker = smoothstep(0.75, 0.55, length(c));
  vec3 col = mix(uTint * (0.8 + 0.25 * sin(vAt.y * 40.0)), vec3(1.0, 0.72, 0.82), sucker);
  fragColor = vec4(lit(col, n, V, vPos), 1.0);
}`;
const BOLT_VS = /* glsl */ `${COMMON}
in vec3 position;
in float aHue;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
out float vHue;
void main() {
  vHue = aHue;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  gl_PointSize = aHue < 0.0 ? 0.0 : clamp(3200.0 / max(gl_Position.w, 1.0), 6.0, 64.0);
}`;
const BOLT_FS = /* glsl */ `${COMMON}
in float vHue;
out highp vec4 fragColor;
void main() {
  if (vHue < 0.0) discard;
  vec2 p = abs(gl_PointCoord - 0.5) * 2.0;
  vec3 col = clamp(abs(mod(vHue * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  fragColor = vec4(mix(col * 2.2, vec3(2.5), smoothstep(0.5, 0.0, length(p))), smoothstep(1.0, 0.3, sqrt(p.x) + sqrt(p.y)) + smoothstep(0.55, 0.2, length(p)));
}`;

type Arm = { a: number; phase: number; hp: number; up: number; flash: number; lx: number; lz: number; mesh: THREE.Mesh; bulb: THREE.Mesh };
type Bolt = { p: THREE.Vector3; v: THREE.Vector3; t: number; hue: number; at: Arm | 'jewel' | null };
type Blob = { p: THREE.Vector3; v: THREE.Vector3; t: number; near: boolean; mesh: THREE.Mesh };

/** Somewhere for it to come up: the nearest open sea to a point, else the flattest ground ahead. */
export function findLair(plane: Aircraft, x: number, z: number, heading: number): { x: number; z: number; sea: boolean } {
  const wet = (px: number, pz: number) => plane.surface(px, pz).water;
  for (let r = 600; r <= 6000; r += 200)
    for (let i = 0; i < 24; i++) {
      // Ahead first, then to either side.
      const a = heading + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (Math.PI / 12), px = x - Math.sin(a) * r, pz = z - Math.cos(a) * r;
      if (!wet(px, pz)) continue;
      let open = true;
      for (let k = 0; k < 10 && open; k++) for (const d of [90, 190]) open &&= wet(px + Math.cos(k * 0.628) * d, pz + Math.sin(k * 0.628) * d);
      if (open) return { x: px, z: pz, sea: true };
    }
  let best = { x, z, sea: false }, least = Infinity;
  for (let i = 0; i < 24; i++) {
    const a = heading + (i / 24) * Math.PI * 2, px = x - Math.sin(a) * 900, pz = z - Math.cos(a) * 900;
    let lo = Infinity, hi = -Infinity;
    for (let k = 0; k < 8; k++) { const h = plane.surface(px + Math.cos(k * 0.785) * 130, pz + Math.sin(k * 0.785) * 130).h; lo = Math.min(lo, h); hi = Math.max(hi, h); }
    if (hi - lo < least - 1) { least = hi - lo; best = { x: px, z: pz, sea: false }; }
  }
  return best;
}

export class Kraken {
  score = 0;
  wave = 0;
  hearts: number;
  t = 0;
  over = false;
  won = false;
  /** Fire held down. */
  firing = false;
  readonly sea: boolean;
  best = { dodges: 0, giggles: 0, hurts: 0 };
  onEvent: ((e: KrakenEvent) => void) | null = null;
  private rules: Rules;
  private lon: number;
  private lat: number;
  /** Which way from the monster the craft came from, and comes back from. */
  private side: number;
  private group = new THREE.Group();
  private head = new THREE.Group();
  private pupils: THREE.Mesh[] = [];
  private hat: THREE.Mesh;
  private jewel: THREE.Mesh;
  private skins: THREE.RawShaderMaterial[] = [];
  private jewelHp = 0;
  private headUp = 0;
  private headFlash = 0;
  private yaw = 0;
  private arms: Arm[] = [];
  private mark: THREE.Mesh;
  private lock: Arm | 'jewel' | null = null;
  private bolts: Bolt[] = [];
  private boltPoints: THREE.Points;
  private blobs: Blob[] = [];
  private blobPool: THREE.Mesh[] = [];
  private bursts: Bursts;
  private reload = 0;
  private throwT = 4;
  private giggle = 0;
  private safe = 0;
  /** Seconds till the next wave (or the end), once this one's beaten. */
  private rest = 0;
  private hue = 0;
  /** Little pilots: flying out before turning back in. */
  private out = false;
  private made: { dispose(): void }[] = [];
  private tmp = new THREE.Vector3();
  private aim = new THREE.Vector3();

  constructor(private scene: Scene, private plane: Aircraft, private level: Level, from: { x: number; z: number; heading: number }, private random: () => number = Math.random) {
    this.rules = KRAKEN_RULES[level];
    this.hearts = this.rules.hearts;
    const far = scene.farField!, lair = findLair(plane, from.x, from.z, from.heading);
    this.sea = lair.sea;
    [this.lon, this.lat] = far.lonLat(lair.x, lair.z);
    this.side = Math.atan2(from.x - lair.x, from.z - lair.z);
    this.yaw = this.side + Math.PI;

    const keep = <T extends { dispose(): void }>(x: T) => { this.made.push(x); return x; };
    const ball = keep(new THREE.SphereGeometry(1, 32, 20));
    const add = (to: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, sx = 1, sy = sx, sz = sx) => {
      const m = new THREE.Mesh(geo, keep(mat));
      m.position.set(x, y, z);
      m.scale.set(sx, sy, sz);
      m.frustumCulled = false;
      to.add(m);
      return m;
    };
    // The head looks along -z, like the craft.
    const skin = () => { const m = matte(scene, 0xc873ff); this.skins.push(m); return m; };
    add(this.head, ball, skin(), 0, 34, 0, 46, 58, 44);
    add(this.head, ball, skin(), 0, 8, 0, 56, 26, 54);
    for (const s of [-1, 1]) {
      add(this.head, ball, matte(scene, 0xffffff), s * 19, 50, -34, 14);
      this.pupils.push(add(this.head, ball, matte(scene, 0x14101c), s * 19, 50, -46, 6.5));
      add(this.head, ball, matte(scene, 0xff6fae), s * 34, 28, -33, 8, 5, 4);
    }
    add(this.head, keep(new THREE.TorusGeometry(12, 2, 10, 24, Math.PI)), matte(scene, 0x3a1258), 0, 33, -53).rotation.z = Math.PI;
    this.jewel = add(this.head, ball, glow(scene, DULL), 0, JEWEL_Y - 12, JEWEL_Z, JEWEL);
    this.hat = add(this.head, keep(new THREE.ConeGeometry(17, 44, 24)), glow(scene, 0xff6fd0), 0, 112, 0);
    this.hat.visible = false;
    this.group.add(this.head);

    this.mark = add(this.group, keep(new THREE.TorusGeometry(1, 0.07, 8, 32)), glow(scene, 0xffffff));
    const spiky = keep(spikes());
    for (let i = 0; i < BLOBS; i++) {
      const m = add(this.group, spiky, glow(scene, RED), 0, 0, 0, BLOB_R);
      m.visible = false;
      this.blobPool.push(m);
    }
    const shots = keep(new THREE.BufferGeometry());
    shots.setAttribute('position', new THREE.BufferAttribute(new Float32Array(BOLTS * 3), 3).setUsage(THREE.DynamicDrawUsage));
    shots.setAttribute('aHue', new THREE.BufferAttribute(new Float32Array(BOLTS).fill(-1), 1).setUsage(THREE.DynamicDrawUsage));
    this.boltPoints = new THREE.Points(shots, keep(material(scene, BOLT_VS, BOLT_FS, {}, true)));
    this.boltPoints.frustumCulled = false;
    this.boltPoints.renderOrder = 4;
    this.group.add(this.boltPoints);
    this.bursts = keep(new Bursts(scene));
    this.group.add(this.bursts.group);

    // Every arm it will ever have, so none is built mid-fight.
    const tube = keep(this.tube());
    for (let i = 0; i < this.armsIn(this.rules.waves); i++) {
      const mat = keep(material(scene, ARM_VS, ARM_FS, { uTint: { value: new THREE.Color(0xc873ff) }, uFlash: { value: 0 }, uRoot: { value: new THREE.Vector3() }, uArm: { value: new THREE.Vector4() }, uLean: { value: new THREE.Vector2() } }));
      const mesh = new THREE.Mesh(tube, mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.group.add(mesh);
      const bulb = add(this.group, ball, glow(scene, GOLD), 0, 0, 0, BULB);
      bulb.visible = false;
      this.arms.push({ a: 0, phase: i * 2.1, hp: 0, up: 0, flash: 0, lx: 0, lz: 0, mesh, bulb });
    }
    scene.layers.add(this.group);
    scene.warm?.(this.group); // (test scenes have none)
  }

  private armsIn(wave: number) {
    return Math.min(8, (this.level === 'little' ? 2 : 3) + wave);
  }

  private tube() {
    const round = 14, along = 44, pos: number[] = [], index: number[] = [];
    for (let j = 0; j <= along; j++) for (let i = 0; i <= round; i++) {
      const a = (i / round) * Math.PI * 2;
      pos.push(Math.cos(a), j / along, Math.sin(a));
      if (i && j) { const k = j * (round + 1) + i, below = k - round - 1; index.push(below - 1, below, k, below - 1, k, k - 1); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(index);
    return g;
  }

  /** The monster's spot (local metres, drawn height of the sea there). */
  private lair() {
    const [x, z] = this.scene.farField!.toLocal(this.lon, this.lat);
    return { x, y: this.plane.surface(x, z).h, z };
  }

  /** Where the craft comes in from, at the start and after a crash. */
  spot(): Spot {
    const o = this.lair(), back = this.wave ? 480 : 760, x = o.x + Math.sin(this.side) * back, z = o.z + Math.cos(this.side) * back;
    const [lon, lat] = this.scene.farField!.lonLat(x, z);
    let y = Math.max(o.y + 95, this.plane.surface(x, z).h + 70);
    for (let i = 0; i < 30 && this.plane.solids?.hitAt(x, y - 10, z); i++) y += 10;
    return { lon, lat, y, heading: this.side };
  }

  /** The middle of an arm, s of the way up (from the lair): the same curve as ARM_VS. */
  private mid(arm: Arm, s: number, out: THREE.Vector3) {
    const h = s * TALL, w = this.wobble();
    return out.set(
      Math.cos(arm.a) * STAND + arm.lx * s * h + Math.sin(this.t * 1.7 + arm.phase + s * 3.2) * 0.13 * h * w,
      h - (1 - arm.up) * TALL,
      Math.sin(arm.a) * STAND + arm.lz * s * h + Math.cos(this.t * 1.3 + arm.phase * 1.7 + s * 2.6) * 0.1 * h * w);
  }

  private wobble() { return this.giggle > 0 ? 1.8 : 1; }

  private targetAt(t: Arm | 'jewel', out: THREE.Vector3) {
    if (t !== 'jewel') return this.mid(t, BULB_AT, out);
    return out.copy(this.jewel.position).applyAxisAngle(Y, this.head.rotation.y).add(this.head.position);
  }

  /** What can be hit now. */
  private targets(): (Arm | 'jewel')[] {
    const arms = this.arms.filter((a) => a.hp > 0 && a.up > 0.6);
    return arms.length ? arms : this.jewelHp > 0 && this.headUp > 0.85 && !this.arms.some((a) => a.hp > 0) ? ['jewel'] : [];
  }

  /** How much of this wave's monster is left, 0..1. */
  get health() {
    const { bulb, jewel } = this.rules, n = this.armsIn(this.wave || 1);
    return (this.arms.reduce((s, a) => s + Math.max(0, a.hp), 0) + Math.max(0, this.jewelHp)) / (n * bulb + jewel);
  }

  get goal(): Goal {
    const { bulb, jewel } = this.rules;
    if (this.rest > 0 || this.won) return { kind: 'beaten', done: 0, total: 0 };
    if (!this.wave) return { kind: 'wait', done: 0, total: 0 };
    const total = this.armsIn(this.wave), left = this.arms.filter((a) => a.hp > 0).length;
    return left ? { kind: 'bulbs', done: total - left, total } : { kind: 'jewel', done: jewel - Math.max(0, this.jewelHp), total: jewel };
  }

  get waves() { return this.rules.waves; }

  hint() {
    if (this.over) return 0;
    const o = this.lair(), t = this.targets()[0];
    if (t) this.targetAt(t, this.tmp); else this.tmp.set(0, 0, 0);
    return sideOf(this.plane, o.x + this.tmp.x, o.z + this.tmp.z);
  }

  private emit(kind: KrakenEvent['kind'], points = 0, by?: KrakenEvent['by']) {
    this.score += points;
    this.onEvent?.({ kind, points, by, wave: this.wave, won: this.won });
  }

  private rise() {
    this.wave++;
    const n = this.armsIn(this.wave), turn = this.random() * 6.28;
    this.arms.forEach((a, i) => { if (i < n) Object.assign(a, { a: turn + (i / n) * Math.PI * 2, hp: this.rules.bulb, up: 0, flash: 0 }); });
    this.jewelHp = this.rules.jewel;
    this.throwT = 4;
    this.hat.visible = false;
    this.emit('rise');
  }

  /** A rainbow toot, close by: it can't fight for giggling. */
  toot() {
    const p = this.plane.where(), o = this.lair();
    if (this.over || this.rest || !this.wave || Math.hypot(p.x - o.x, p.z - o.z) > 450) return;
    if (this.giggle <= 0) { this.best.giggles++; this.emit('giggle', 250); }
    this.giggle = GIGGLE_S;
  }

  crashed() {
    this.hurt('crash');
  }

  private hurt(kind: 'hurt' | 'crash', by?: KrakenEvent['by']) {
    if (this.over || (kind === 'hurt' && this.safe > 0)) return;
    this.safe = kind === 'crash' ? 4 : 2;
    if (!this.rest) { // (a bump during the party is free)
      this.best.hurts++;
      if (this.rules.hearts) this.hearts--;
    }
    this.emit(kind, 0, by);
    if (this.rules.hearts && this.hearts <= 0) this.finish(false);
  }

  private finish(won: boolean) {
    this.over = true;
    this.won = won;
    this.firing = false;
    this.emit('over', won ? this.hearts * 500 + Math.max(0, Math.round((this.rules.waves * 75 - this.t) * 10)) : 0);
  }

  update(dt: number) {
    if (!this.scene.farField || dt <= 0 || !this.plane.active) return;
    dt = Math.min(dt, 0.1);
    this.t += dt;
    const o = this.lair(), w = this.plane.where(), p = this.tmp.set(w.x - o.x, w.y - o.y, w.z - o.z).clone();
    this.safe = Math.max(0, this.safe - dt);
    this.giggle = Math.max(0, this.giggle - dt);
    if (!this.wave && this.t > 1.2) this.rise();
    if (this.rest > 0 && !this.over) {
      this.rest -= dt;
      if (this.rest <= 0) {
        this.rest = 0;
        if (this.wave >= this.rules.waves) this.finish(true);
        else this.rise();
      }
    }
    this.body(dt, p);
    if (!this.over && this.wave && !w.down) {
      this.shoot(dt, w, p);
      this.fight(dt, w, p);
    }
    this.fly(dt, p, w.down);
    if (this.plane.easy) this.steer(o, p);
    this.group.position.set(o.x, o.y, o.z);
    this.draw(dt, o, w);
  }

  /** Arms and head come up, sway towards the craft, and go under when they're done. */
  private body(dt: number, p: THREE.Vector3) {
    for (const a of this.arms) {
      const up = a.hp > 0 ? 1 : 0;
      a.up += clamp(up - a.up, -dt / 1.6, dt / 2.2);
      a.flash = Math.max(0, a.flash - dt * 5);
      const dx = p.x - Math.cos(a.a) * STAND, dz = p.z - Math.sin(a.a) * STAND, d = Math.hypot(dx, dz) || 1, far = clamp(1 - (d - 60) / 500, 0.1, 1);
      const lean = this.level === 'little' ? 0.15 : 0.5 * far;
      a.lx += ((dx / d) * lean - a.lx) * ease(dt, 0.9);
      a.lz += ((dz / d) * lean - a.lz) * ease(dt, 0.9);
    }
    // Half out while it has arms; right up when the jewel's all that's left, or it's made friends.
    const armed = this.arms.some((a) => a.hp > 0), friend = this.won || (this.rest > 0 && this.wave >= this.rules.waves);
    const up = friend || (this.jewelHp > 0 && !armed) ? 1 : armed ? 0.55 : 0;
    this.headUp += clamp(up - this.headUp, -dt / 2, dt / 2);
    this.headFlash = Math.max(0, this.headFlash - dt * 5);
    this.yaw += wrap(Math.atan2(-p.x, -p.z) - this.yaw) * ease(dt, 0.7);
    this.hat.visible = friend;
  }

  /** The nearest thing to straight ahead gets the marker, and the shots. */
  private shoot(dt: number, w: ReturnType<Aircraft['where']>, p: THREE.Vector3) {
    const dir = this.aim.set(-Math.sin(w.heading) * Math.cos(w.gamma), Math.sin(w.gamma), -Math.cos(w.heading) * Math.cos(w.gamma));
    this.lock = null;
    let least = this.rules.cone;
    for (const t of this.targets()) {
      const to = this.targetAt(t, new THREE.Vector3()).sub(p), d = to.length();
      if (d > 750 || d < 15) continue;
      // Close by, being off by a little is being off by a lot of angle.
      const off = to.angleTo(dir) - Math.atan(12 / d);
      if (off < least) { least = off; this.lock = t; }
    }
    this.reload -= dt;
    const auto = !!this.plane.easy && this.lock;
    if (this.reload > 0 || !(this.firing || auto) || this.bolts.length >= BOLTS) return;
    this.reload = this.rules.reload;
    this.hue = 0.5 + ((this.hue + 0.03) % 0.08); // blue: yours
    this.bolts.push({ p: p.clone().addScaledVector(dir, 6), v: dir.clone().multiplyScalar(BOLT_V + w.speed), t: 0, hue: this.hue, at: this.lock });
    this.emit('shot');
  }

  /** The craft against the monster: slime thrown at it, and arms in the way. */
  private fight(dt: number, w: ReturnType<Aircraft['where']>, p: THREE.Vector3) {
    if (this.giggle > 0 || this.rest) return;
    const armed = this.arms.filter((a) => a.hp > 0 && a.up > 0.9), k = 1 / (1 + 0.18 * (this.wave - 1));
    this.throwT -= dt;
    if (this.throwT <= 0 && (armed.length || this.jewelHp > 0)) {
      this.throwT = this.rules.every * k * (0.7 + 0.6 * this.random());
      const from = armed.length ? this.mid(armed[Math.floor(this.random() * armed.length)], 1, new THREE.Vector3()) : new THREE.Vector3(0, 60, 0);
      const vy = w.speed * Math.sin(w.gamma), flat = w.speed * Math.cos(w.gamma), speed = this.rules.speed / Math.sqrt(k);
      const n = armed.length || this.level === 'little' ? 1 : 3; // down to its head it throws a handful
      for (let i = 0; i < n && this.blobs.length < BLOBS; i++) {
        const secs = (from.distanceTo(p) / speed) * this.rules.lead;
        const to = p.clone().add(new THREE.Vector3(-Math.sin(w.heading) * flat, vy, -Math.cos(w.heading) * flat).multiplyScalar(secs));
        if (this.level === 'little') to.add(new THREE.Vector3(60 * (this.random() < 0.5 ? -1 : 1), 45, 0)); // it's a rotten shot
        const v = to.sub(from).normalize().applyAxisAngle(Y, (i - (n - 1) / 2) * 0.16).multiplyScalar(speed);
        this.blobs.push({ p: from.clone(), v, t: 0, near: false, mesh: this.blobPool.pop()! });
      }
    }
    if (this.level === 'little') return;
    const q = new THREE.Vector3();
    for (const a of armed) for (let s = 0.1; s <= 1; s += 0.08) if (this.mid(a, s, q).distanceTo(p) < THICK + (THIN - THICK) * s + 3) { this.hurt('hurt', 'arm'); return; }
    if (this.headUp > 0.4 && Math.hypot(p.x, p.z) < 46 && p.y < this.head.position.y + 84) this.hurt('hurt', 'head');
  }

  /** Shots and slime on their way. */
  private fly(dt: number, p: THREE.Vector3, down: boolean) {
    const q = new THREE.Vector3(), n = new THREE.Vector3();
    this.bolts = this.bolts.filter((b) => {
      b.t += dt;
      const speed = b.v.length();
      if (b.at) {
        n.copy(this.targetAt(b.at, q)).sub(b.p).normalize();
        b.v.normalize().lerp(n, ease(dt, 1 / this.rules.bend)).normalize().multiplyScalar(speed);
      }
      const from = b.p.clone();
      b.p.addScaledVector(b.v, dt);
      for (const t of this.targets()) {
        if (near(from, b.p, this.targetAt(t, q)) > (t === 'jewel' ? JEWEL : BULB) + 4) continue;
        this.hit(t, q);
        return false;
      }
      return b.t < BOLT_S && b.p.y > -5;
    });
    this.blobs = this.blobs.filter((b) => {
      b.t += dt;
      b.p.addScaledVector(b.v, dt);
      const d = b.p.distanceTo(p);
      if (!down && !this.over && d < BLOB_R + 4 && this.level !== 'little') {
        this.bursts.at(b.p.x, b.p.y, b.p.z, RED, 20);
        this.hurt('hurt', 'slime');
      } else if (b.t < 9 && b.p.y > -8 && !this.over && !this.rest) {
        // Close, then going away: dodged.
        if (d < 34) b.near = true;
        else if (b.near && b.v.dot(q.copy(p).sub(b.p)) < 0) {
          b.near = false;
          if (this.safe <= 0 && !down) { this.best.dodges++; this.emit('dodge', 100 * this.wave); }
        }
        return true;
      }
      b.mesh.visible = false;
      this.blobPool.push(b.mesh);
      return false;
    });
  }

  private hit(t: Arm | 'jewel', at: THREE.Vector3) {
    const last = t === 'jewel' ? --this.jewelHp <= 0 : --t.hp <= 0;
    if (t === 'jewel') this.headFlash = 1; else t.flash = 1;
    this.bursts.at(at.x, at.y, at.z, GOLD, last ? 70 : 16);
    if (!last) { this.emit('hit', 10); return; }
    if (t !== 'jewel') {
      this.emit('pop', 200 * this.wave);
      if (!this.arms.some((a) => a.hp > 0)) this.emit('jewel');
      return;
    }
    for (const [dx, c] of [[-50, 0xffc21a], [50, 0x59d0ff], [0, 0xff5fa2]]) this.bursts.at(dx, 90, 0, c, 120);
    this.rest = 5;
    this.emit('wave', 1000 * this.wave);
  }

  /** Little pilots with the controls let go: at the next target, past it, round and back. */
  private steer(o: { x: number; y: number; z: number }, p: THREE.Vector3) {
    const t = this.targets()[0], d = Math.hypot(p.x, p.z), q = new THREE.Vector3();
    if (d < 190) this.out = true;
    else if (d > 480) this.out = false;
    if (t) this.targetAt(t, q); else q.set(0, 60, 0);
    if (this.out) { const w = this.plane.where(); q.set(p.x - Math.sin(w.heading) * 400, 110, p.z - Math.cos(w.heading) * 400); }
    this.plane.easy!.aim = { x: o.x + q.x, y: o.y + q.y, z: o.z + q.z };
  }

  private draw(dt: number, o: { x: number; y: number; z: number }, w: ReturnType<Aircraft['where']>) {
    const beat = 1 + 0.12 * Math.sin(this.t * 7);
    for (const a of this.arms) {
      const u = (a.mesh.material as THREE.RawShaderMaterial).uniforms;
      a.mesh.visible = a.up > 0.02;
      a.bulb.visible = a.hp > 0 && a.up > 0.2;
      u.uRoot.value.set(o.x + Math.cos(a.a) * STAND, o.y, o.z + Math.sin(a.a) * STAND);
      u.uArm.value.set(this.t, a.phase, a.up, this.wobble());
      u.uLean.value.set(a.lx, a.lz);
      u.uFlash.value = a.flash * 0.7;
      this.mid(a, BULB_AT, a.bulb.position);
      a.bulb.scale.setScalar(BULB * beat * (1 + a.flash * 0.3));
    }
    const shake = this.giggle > 0 ? Math.sin(this.t * 30) * 2.5 : 0;
    this.head.visible = this.headUp > 0.02;
    this.head.position.set(shake, (this.headUp - 1) * 125 + 12 + 3 * Math.sin(this.t * 1.4), 0);
    this.head.rotation.set(0, this.yaw + (this.giggle > 0 ? Math.sin(this.t * 9) * 0.15 : 0), 0);
    for (const m of this.skins) m.uniforms.uFlash.value = this.headFlash * 0.5;
    this.jewel.visible = this.jewelHp > 0;
    const open = this.targets()[0] === 'jewel';
    (this.jewel.material as THREE.RawShaderMaterial).uniforms.uTint.value.set(open ? GOLD : DULL);
    this.jewel.scale.setScalar(JEWEL * (open ? beat * 1.25 : 0.8));
    // Googly: each looks at you, and rolls about when it's giggling.
    this.pupils.forEach((m, i) => {
      const roll = this.giggle > 0 ? this.t * 14 : 0, rise = clamp((w.y - o.y - 60) / 200, -0.6, 0.6);
      m.position.set((i ? 19 : -19) + Math.sin(roll) * 7, 50 + rise * 9 + (roll ? Math.cos(roll) * 7 : 0), -44);
    });
    this.mark.visible = !!this.lock && !this.over && !w.down && !this.rest;
    if (this.lock) {
      this.targetAt(this.lock, this.mark.position);
      this.mark.scale.setScalar((this.lock === 'jewel' ? 23 : 16) + 2 * Math.sin(this.t * 10));
      this.mark.rotation.set(0, Math.atan2(w.x - o.x - this.mark.position.x, w.z - o.z - this.mark.position.z), 0);
    }
    const g = this.boltPoints.geometry, pos = g.attributes.position as THREE.BufferAttribute, hue = g.attributes.aHue as THREE.BufferAttribute;
    for (let i = 0; i < BOLTS; i++) {
      const b = this.bolts[i];
      if (b) pos.setXYZ(i, b.p.x + o.x, b.p.y + o.y, b.p.z + o.z);
      hue.setX(i, b ? b.hue : -1);
    }
    pos.needsUpdate = hue.needsUpdate = true;
    for (const b of this.blobs) {
      b.mesh.visible = true;
      b.mesh.position.copy(b.p);
      b.mesh.scale.setScalar(BLOB_R * (1 + 0.12 * Math.sin(b.t * 14)));
      b.mesh.rotation.set(b.t * 3, b.t * 4, 0);
    }
    this.bursts.update(dt, o.x, o.y, o.z);
    this.group.updateMatrixWorld(true);
  }

  dispose() {
    this.scene.layers.remove(this.group);
    for (const m of this.made) m.dispose();
  }
}

/** A ball with spikes: plainly not something to touch. */
function spikes() {
  const g = new THREE.IcosahedronGeometry(1, 1), pos = g.attributes.position as THREE.BufferAttribute, v = new THREE.Vector3();
  const tips = new THREE.IcosahedronGeometry(1, 0).attributes.position as THREE.BufferAttribute, t = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    let tip = false;
    for (let k = 0; k < tips.count && !tip; k++) tip = t.fromBufferAttribute(tips, k).normalize().dot(v) > 0.999;
    v.multiplyScalar(tip ? 1.7 : 0.8);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

const Y = new THREE.Vector3(0, 1, 0);
/** How near a step from a to b comes to a point. */
function near(a: THREE.Vector3, b: THREE.Vector3, p: THREE.Vector3) {
  const d = b.clone().sub(a), f = clamp(p.clone().sub(a).dot(d) / Math.max(1e-6, d.lengthSq()), 0, 1);
  return a.clone().addScaledVector(d, f).distanceTo(p);
}
/** For the tests. */
export const KRAKEN = { TALL, STAND, CRUISE };
