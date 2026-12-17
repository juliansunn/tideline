// The camera rig. Input and controllers (nav.ts, the aircraft) write the
// logical camera, scene.camera: where you asked to look.
// Once per frame the rig turns that into the pose that is drawn, scene.pose:
//
//  - moves: scripted camera motion (fly-to a place), stepped in the frame
//    loop so it never lands between frames, and cancelled by any input;
//  - eases: when one controller hands over to another (take-off, landing),
//    the drawn view glides from where it was instead of jumping.
//
// Streaming and LOD read the logical camera, so they work towards where the
// view is going, not where a glide currently has it.

import type { OrbitCamera, Scene } from './scene';

/** Scripted camera motion: step() moves scene.camera and returns false when done. */
export interface CameraMove {
  step(nowMs: number): boolean;
}

type Snapshot = { lon: number; lat: number; y: number; distance: number; yaw: number; pitch: number; roll: number };

const smoother = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class CameraRig {
  private move: CameraMove | null = null;
  private ease: { from: Snapshot; t0: number; ms: number } | null = null;
  private readonly drawn: OrbitCamera = { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 1 };

  constructor(private scene: Scene) {}

  /** Run a scripted move (replacing any other). */
  start(move: CameraMove) {
    this.move = move;
  }

  /** Stop a scripted move where it is (any user input does this). */
  cancelMove() {
    this.move = null;
  }

  /** Input takes the view as it's drawn now: scripted moves and glides end here. */
  takeOver() {
    this.move = null;
    const p = this.scene.pose, c = this.scene.camera;
    if (!this.ease || !p) return;
    this.ease = null;
    c.target = [...p.target];
    c.yaw = p.yaw;
    c.pitch = p.pitch;
    c.distance = p.distance;
  }

  get moving() {
    return this.move !== null;
  }

  /** A hand-over glide is under way. */
  get easing() {
    return this.ease !== null;
  }

  /** Glide the drawn view from where it is now to wherever the controllers
   *  put the camera from here on, over ms. */
  easeFromHere(ms: number) {
    const far = this.scene.farField;
    const p = this.scene.pose;
    if (!far || !p) return;
    const [lon, lat] = far.lonLat(p.target[0], p.target[2]);
    this.ease = { from: { lon, lat, y: p.target[1], distance: p.distance, yaw: p.yaw, pitch: p.pitch, roll: p.roll ?? 0 }, t0: performance.now(), ms };
  }

  /** Step the scripted move, if any. Call after input, before ground following. */
  stepMove(nowMs: number) {
    if (this.move && !this.move.step(nowMs)) this.move = null;
  }

  /** Write the drawn pose from the logical camera. Call last, before rendering. */
  apply(nowMs: number) {
    const s = this.scene, c = s.camera, d = this.drawn;
    d.target[0] = c.target[0];
    d.target[1] = c.target[1];
    d.target[2] = c.target[2];
    d.yaw = c.yaw;
    d.distance = c.distance;
    d.pitch = c.pitch;
    d.roll = c.roll ?? 0;
    const e = this.ease, far = s.farField;
    if (e && far) {
      const t = (nowMs - e.t0) / e.ms;
      if (t >= 1) this.ease = null;
      else {
        // Blend from the snapshot: position in lon/lat (the local frame moves
        // when the window re-centres), distance on a log scale, yaw the short way.
        const k = smoother(Math.max(0, t)), f = e.from;
        const [x, z] = far.toLocal(f.lon, f.lat);
        d.target[0] = x + (d.target[0] - x) * k;
        d.target[2] = z + (d.target[2] - z) * k;
        d.target[1] = f.y + (d.target[1] - f.y) * k;
        d.distance = Math.exp(Math.log(f.distance) + (Math.log(d.distance) - Math.log(f.distance)) * k);
        d.yaw = f.yaw + wrap(d.yaw - f.yaw) * k;
        d.pitch = f.pitch + (d.pitch - f.pitch) * k;
        d.roll = f.roll + wrap(d.roll - f.roll) * k;
      }
    }
    s.pose = d;
  }
}
