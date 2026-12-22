// How a craft moves through the air, apart from the ground, the keys and the
// camera (aircraft.ts). The stick asks; the craft rolls and pitches towards it
// at the rates it can manage, and the turn comes from the bank.
//
//  - Roll: banks, and the bank turns the craft. Let go and the wings level.
//  - Pull, wings level: climb. Pull, banked: the lift points into the turn, so
//    the craft banks harder and turns tighter instead of climbing. Keep
//    pulling and the turn holds, even with the roll let go.
//  - Push: nose down, banked or not.
//  - Let go of everything: straight and level, unless the course is held.
//
// Angles in rad, speeds in m/s. Right bank and right turns are positive;
// heading grows to the left (three's yaw).

import * as THREE from 'three';
import type { CraftSpec } from './craft';

const G = 9.81;
/** Steepest climb or dive, full stick (~45°). */
const STEEP = 0.8;
/** How much tighter a full pull makes a full turn. */
const HARD = 2;
/** Turn rate of a hovering craft at full roll (rad/s). */
const SPIN = 0.55;
/** Saucer cheat, in m/s. */
export const WARP_SPEED = 5000;

export const ease = (dt: number, tau: number) => 1 - Math.exp(-dt / tau);
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const ramp = (v: number, a: number, b: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** -1..1 each. pitch: + pulled back; roll, yaw: + right. */
export type Stick = { pitch: number; roll: number; yaw: number };

export class FlightModel {
  /** The stick as felt: keys ease in and out. */
  readonly input: Stick = { pitch: 0, roll: 0, yaw: 0 };
  /** Warp overrides forward speed without disturbing the normal throttle. */
  warp = false;
  private normalSpeed = 0;
  get speed() { return this.warp ? WARP_SPEED : this.normalSpeed; }
  set speed(value: number) { this.normalSpeed = value; }
  /** The speed asked for. */
  speedT = 0;
  heading = 0;
  bank = 0;
  private bankRate = 0;
  /** Climb angle, how fast it's changing, and climb rate. */
  gamma = 0;
  private gammaRate = 0;
  rise = 0;
  /** Turn rate, rudder aside. */
  turn = 0;
  /** Speeding up (+) or slowing (-), smoothed, -1..1. */
  private lean = 0;
  /** Nose above the path: more when slow or pulling hard. */
  private aoa = 0;
  private tilt = 0;
  /** Course held with the stick let go: this bank, and this climb (an angle, or a rate for hovering craft). */
  hold: { bank: number; gamma: number; rise: number } | null = null;

  constructor(public spec: CraftSpec) {}

  get hovers() { return !this.spec.stall; }

  /** Slowest it flies. */
  get minSpeed() { return this.spec.stall * 1.3; }

  /** Straight and level at cruise. */
  reset(heading: number) {
    Object.assign(this.input, { pitch: 0, roll: 0, yaw: 0 });
    this.hold = null;
    this.heading = heading;
    this.warp = false;
    this.speed = this.speedT = this.spec.cruise;
    this.bank = this.bankRate = this.gamma = this.gammaRate = this.rise = this.turn = this.lean = this.aoa = this.tilt = 0;
  }

  /** Dead stop (a crash). */
  halt() {
    this.hold = null;
    this.speed = this.turn = this.bankRate = 0;
    this.settle();
  }

  /** No climb or descent left: on the ground. */
  settle() {
    this.warp = false;
    this.gamma = this.gammaRate = this.rise = 0;
  }

  /** One step (keep it under ~20 ms). slope: the ground's, under a craft standing on it; null in the air. */
  step(dt: number, stick: Stick, boost: boolean, slope: number | null) {
    const sp = this.spec, i = this.input, ground = slope !== null, hover = this.hovers;
    i.pitch += (clamp(stick.pitch, -1, 1) - i.pitch) * ease(dt, 0.1);
    i.yaw += (clamp(stick.yaw, -1, 1) - i.yaw) * ease(dt, 0.15);
    const pull = Math.max(0, i.pitch);
    // How far this is a turn, not a climb: what a pull does goes by it. Hovering craft turn like planes only at speed.
    const wing = hover ? ramp(this.speed / sp.cruise, 0.3, 0.8) : 1;
    const turning = () => ramp(Math.max(Math.abs(i.roll), Math.abs(Math.tan(this.bank) / Math.tan(sp.bank))), 0.3, 0.85) * wing;
    if (Math.abs(stick.roll) > 0.05) i.roll += (clamp(stick.roll, -1, 1) - i.roll) * ease(dt, 0.1);
    else i.roll *= Math.exp((-dt / 0.15) * (1 - pull * turning())); // let go: level out, unless still pulling round
    const into = ground ? 0 : turning();

    if (!this.warp) this.throttle(dt, boost, ground);

    // Roll: towards the bank asked for, no faster than the craft rolls.
    const bankT = ground ? 0 : this.hold ? this.hold.bank : Math.atan(Math.tan(sp.bank) * i.roll * (1 + (HARD - 1) * pull * into));
    this.bankRate += (clamp((bankT - this.bank) * 3.5, -sp.roll, sp.roll) - this.bankRate) * ease(dt, 0.08);
    this.bank += this.bankRate * dt;
    this.turn = ground ? i.roll * 0.6 * clamp(this.speed / 8, 0, 1) : Math.tan(this.bank) * this.turnPerBank();
    const rudder = i.yaw * (hover ? 0.9 : 0.3) * (ground ? clamp(this.speed / 8, 0, 1) : 1);
    this.heading -= (this.turn + rudder) * dt;

    // Pitch: planes climb or dive at an angle, hovering craft rise or sink at a rate.
    const up = i.pitch - 0.95 * pull * into;
    if (ground) this.settle();
    else if (hover) {
      this.rise += ((this.hold ? this.hold.rise : up * Math.max(sp.climb, 10)) - this.rise) * ease(dt, 0.3);
      this.gamma = Math.atan2(this.rise, Math.max(this.speed, 1));
    } else {
      const most = Math.min(0.7, (7 * G) / this.speed); // quick jets can't swap ends like a biplane
      this.gammaRate += (clamp(((this.hold ? this.hold.gamma : up * STEEP) - this.gamma) * 3, -most, most) - this.gammaRate) * ease(dt, 0.1);
      this.gamma += this.gammaRate * dt;
      this.rise = this.speed * Math.sin(this.gamma);
    }

    const aoaT = hover || ground ? 0 : clamp((0.035 * (sp.cruise / Math.max(this.speed, 1)) ** 2) / Math.cos(this.bank), 0, 0.2);
    this.aoa += (aoaT - this.aoa) * ease(dt, 0.2);
    this.tilt += ((ground ? clamp(Math.atan(slope), -0.4, 0.4) : 0) - this.tilt) * ease(dt, 0.2);
  }

  /** Speed goes to what's asked; a dive adds to it, a climb or a hard turn costs some. */
  private throttle(dt: number, boost: boolean, ground: boolean) {
    const sp = this.spec, was = this.speed;
    const accel = sp.arcade ? sp.max / 3 : Math.max(5, sp.max / 8);
    let a = clamp(((boost ? sp.max : this.speedT) - was) * 0.8, -accel, accel);
    if (!this.hovers) a -= G * (0.6 * Math.sin(this.gamma) + 0.5 * Math.max(0, 1 / Math.cos(this.bank) - 1 / Math.cos(sp.bank)));
    // Just off the runway it's below its slowest: it works up to it, it doesn't jump.
    const lo = ground ? 0 : Math.min(was, this.minSpeed);
    this.speed = clamp(was + a * dt, lo, Math.max(was - accel * dt, sp.max * 1.15));
    this.lean += (clamp((this.speed - was) / dt / 12, -1, 1) - this.lean) * ease(dt, 0.4);
  }

  /** Turn rate per tan(bank). Tighter when slow; brisker than life, so a circle takes seconds, not a minute. */
  private turnPerBank() {
    const sp = this.spec, t = Math.tan(sp.bank);
    if (this.hovers) return SPIN / t;
    const v = Math.max(0.6 * Math.min(sp.cruise, 100), (G * t) / 0.6);
    return G / (v * Math.sqrt(Math.max(this.speed, sp.stall) / sp.cruise));
  }

  /** Speed over the ground. */
  get along() { return this.hovers ? this.speed : this.speed * Math.cos(this.gamma); }

  /** The attitude to draw. wobble: extra roll (the saucer's). */
  attitude(q: THREE.Quaternion, wobble = 0) {
    const sp = this.spec, i = this.input, air = this.hovers ? clamp(this.speed / sp.cruise, 0.15, 1) : 1;
    let pitch = this.gamma;
    // Hovering craft lean into where they're going: nose down speeding up or fast
    // (the helicopter more, the air taxi's lift rotors give way to its pusher).
    if (sp.anim === 'heli') pitch = (-0.22 * this.speed) / sp.max - 0.12 * this.lean + i.pitch * 0.03;
    else if (sp.anim === 'evtol') pitch = -0.05 * this.lean + 0.03 * clamp(1 - this.speed / 25, 0, 1) + this.gamma * 0.5 * ramp(this.speed, 20, 45);
    else if (sp.arcade) pitch = (this.rise / Math.max(sp.climb, 10)) * 0.12;
    euler.set(pitch + this.tilt, this.heading - i.yaw * 0.08, -this.bank * air + wobble - i.yaw * 0.06, 'YXZ');
    // The nose rides above the path in the craft's own frame: banked, it points into the turn.
    return q.setFromEuler(euler).multiply(nose.setFromAxisAngle(X, this.aoa));
  }
}

const euler = new THREE.Euler(), nose = new THREE.Quaternion(), X = new THREE.Vector3(1, 0, 0);
