// How the car and the boat move over a surface, apart from the world, the keys
// and the camera (groundRide.ts). Both keep a velocity over the ground and a
// heading; what differs is how hard the tyres, or the keel, pull one into line
// with the other. Tuned to be fun, not to be right.
//
// Speeds in m/s, angles in rad. yaw grows to the left (three's), as in
// flightModel.ts; steer and throttle are -1..1, + right and + ahead.

export const G = 9.81;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const ease = (dt: number, tau: number) => 1 - Math.exp(-dt / tau);

export type Controls = { throttle: number; steer: number; /** handbrake */ brake: boolean };

/** Shared: position is the caller's; this holds the velocity (world x, z) and the heading. */
abstract class Body {
  vx = 0; vz = 0; yaw = 0; steer = 0;
  /** Forward and sideways (+ right) speed. */
  get ahead() { return -Math.sin(this.yaw) * this.vx - Math.cos(this.yaw) * this.vz; }
  get side() { return Math.cos(this.yaw) * this.vx - Math.sin(this.yaw) * this.vz; }
  get speed() { return Math.hypot(this.vx, this.vz); }
  protected set(ahead: number, side: number) {
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw);
    this.vx = -s * ahead + c * side;
    this.vz = -c * ahead - s * side;
  }
  halt() { this.vx = this.vz = 0; }
}

/** What's under the car: grip and top speed as shares of dry asphalt's, and the climb ahead (rise over run). */
export type Surface = { grip: number; pace: number; slope: number };
const WHEELBASE = 2.7, CAR_MAX = 50, REVERSE = 9;

export class CarModel extends Body {
  step(dt: number, c: Controls, on: Surface) {
    this.steer += (clamp(c.steer, -1, 1) - this.steer) * ease(dt, 0.12);
    let u = this.ahead;
    // Less lock at speed; never more turn than the tyres can hold.
    const lock = 0.6 / (1 + (Math.abs(u) / 14) ** 2);
    const most = (9.5 * on.grip) / Math.max(2, Math.abs(u));
    this.yaw -= clamp((u * Math.tan(this.steer * lock)) / WHEELBASE, -most, most) * (c.brake ? 1.5 : 1) * dt;
    // The velocity stays where it was: some of it is now sideways, and the tyres take that off.
    u = this.ahead;
    let w = this.side;
    const hold = (c.brake ? 4 : 14) * on.grip * dt;
    w -= clamp(w, -hold, hold);
    const top = CAR_MAX * on.pace, t = clamp(c.throttle, -1, 1);
    let a = 0;
    if (t > 0) a = u < 0 ? 10 * t : 7 * t * on.grip * Math.max(0, 1 - (u / top) ** 2);
    else if (t < 0) a = u > 0.3 ? 11 * t * on.grip : 4 * t * Math.max(0, 1 + u / REVERSE);
    a -= G * (on.slope / Math.hypot(1, on.slope));
    u += a * dt;
    // Rolling and air drag, off-road drag past its pace, and the handbrake: they stop it, never push it back.
    const drag = (0.35 + 0.0012 * u * u + (Math.abs(u) > top ? 5 : 0) + (c.brake ? 7 * on.grip : 0) + (t === 0 ? 0.8 : 0) + (t === 0 && Math.abs(u) < 1.5 ? 4 : 0)) * dt;
    u -= clamp(u, -drag, drag);
    this.set(u, w);
  }
}

const BOAT_MAX = 22;

export class BoatModel extends Body {
  /** Bow up (+) and heel to the right (+). */
  trim = 0; heel = 0;
  private turn = 0;
  step(dt: number, c: Controls) {
    this.steer += (clamp(c.steer, -1, 1) - this.steer) * ease(dt, 0.2);
    let u = this.ahead;
    // An outboard steers with its thrust: some turn from the throttle, more from way on.
    const push = clamp(Math.abs(u) / 5, 0, 1) * Math.sign(u || 1) + 0.25 * clamp(c.throttle, -1, 1);
    const turnT = this.steer * clamp(push, -1, 1) * 0.75 / (1 + Math.max(0, Math.abs(u) - 8) / 16);
    this.turn += (turnT - this.turn) * ease(dt, 0.35);
    this.yaw -= this.turn * dt;
    u = this.ahead;
    // It skids: the hull takes a second or so to follow where it points.
    const w = this.side * Math.exp(-dt / 0.9);
    const t = clamp(c.throttle, -1, 1);
    const a = t >= 0 ? 4.6 * t : 2.6 * t;
    // Drag rises to a hump, eases as the hull planes, then rises again: tops out at BOAT_MAX.
    const v = Math.abs(u), hump = 1.1 * Math.exp(-(((v - 5.5) / 2.2) ** 2));
    const drag = (4.6 * (v / BOAT_MAX) ** 2 + 0.14 * v * Math.exp(-v / 9) + hump) * (u < 0 ? 2.2 : 1);
    u += a * dt;
    u -= clamp(u, -drag * dt, drag * dt);
    this.set(u, w);
    const trimT = clamp(0.15 * Math.exp(-(((v - 7) / 4) ** 2)) + 0.045 * clamp(v / 12, 0, 1) + 0.03 * t, -0.05, 0.2);
    this.trim += (trimT - this.trim) * ease(dt, 0.45);
    this.heel += (clamp(this.turn * v * 0.045, -0.4, 0.4) - this.heel) * ease(dt, 0.3);
  }
}
