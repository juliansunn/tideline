import { describe, expect, test } from 'vitest';
import { MapNav, rayDir, reach } from '../src/sim/nav';
import { CameraRig } from '../src/sim/camera';
import type { OrbitCamera, Scene } from '../src/sim/scene';

const FOV = 40, W = 1200, H = 750;

/** A scene of bare ground: height (m) by place, local x/z. */
function scene(ground: (x: number, z: number) => number, cam: Partial<OrbitCamera> = {}) {
  const s = {
    camera: { target: [0, 0, 0], yaw: 0.4, pitch: 0.5, distance: 3500, ...cam } as OrbitCamera,
    pose: null as OrbitCamera | null, explore: true, flying: false, followY: null as number | null, exag: 1, level: 0,
    extent: [1e4, 1e4], maxDistance: 2_500_000, viewCamera: { fov: FOV }, cssW: W, cssH: H, farField: null,
    groundAt: ground, canvas: { dispatchEvent() {}, style: {} },
  };
  Object.assign(s, { rig: new CameraRig(s as unknown as Scene) });
  return s as unknown as Scene;
}
const eye = (s: Scene) => {
  const c = s.camera, k = Math.cos(c.pitch);
  return [c.target[0] + c.distance * k * Math.sin(c.yaw), c.target[1] + c.distance * Math.sin(c.pitch), c.target[2] + c.distance * k * Math.cos(c.yaw)];
};
/** Where a point in the world is on screen, -1..1. */
function onScreen(s: Scene, p: number[]) {
  const e = eye(s), c = s.camera, v = [p[0] - e[0], p[1] - e[1], p[2] - e[2]], t = Math.tan((FOV * Math.PI) / 360);
  const dot = (a: number[]) => a[0] * v[0] + a[1] * v[1] + a[2] * v[2];
  const sy = Math.sin(c.yaw), cy = Math.cos(c.yaw), sp = Math.sin(c.pitch), cp = Math.cos(c.pitch);
  const f = dot([-cp * sy, -sp, -cp * cy]);
  return [dot([cy, 0, -sy]) / f / t / (W / H), dot([-sp * sy, cp, -sp * cy]) / f / t];
}
const run = (n: MapNav, seconds: number, each?: () => void) => {
  for (let t = 0; t < seconds; t += 1 / 60) { n.update(1 / 60); n.settle(1 / 60, t * 1000 + 1e6); each?.(); }
};
const hills = (x: number, z: number) => 300 + 250 * Math.sin(x / 700) * Math.cos(z / 900);
type Inside = { grab(nx: number, ny: number): number; spot(nx: number, ny: number): [number, number, number] };

describe('moving around the map', () => {
  test('a drag keeps the spot under the pointer and the height, over hills', () => {
    const s = scene(hills), n = new MapNav(s);
    run(n, 1);
    n.placing = false;
    const at: [number, number] = [0.1, 0.2], e = eye(s);
    const to = (n as unknown as Inside).spot(...at), h = (n as unknown as Inside).grab(...at);
    const P = [e[0] + to[0], e[1] + to[1], e[2] + to[2]];
    let p = at;
    for (let i = 1; i <= 60; i++) {
      const q: [number, number] = [0.1 - i * 0.008, 0.2 - i * 0.01];
      n.pan(p, q, h);
      p = q;
      run(n, 0.05); // the view re-centres its target meanwhile, unseen
      const on = onScreen(s, P);
      expect(Math.hypot(on[0] - q[0], on[1] - q[1])).toBeLessThan(0.003);
    }
    expect(eye(s)[1]).toBeCloseTo(e[1], 3);
  });

  test('the local frame moving mid-drag does not move the view', () => {
    const go = (shift: boolean) => {
      let ox = 0;
      const s = scene((x, z) => hills(x + ox, z)), n = new MapNav(s);
      run(n, 1);
      n.placing = false;
      const h = (n as unknown as Inside).grab(0, 0);
      n.pan([0, 0], [0.3, -0.2], h);
      if (shift) { ox = 4000; s.camera.target[0] -= 4000; } // as Engine.shiftWorld does
      run(n, 0.3);
      n.pan([0.3, -0.2], [0.5, -0.4], h);
      return eye(s)[0] + ox;
    };
    expect(go(true)).toBeCloseTo(go(false), 3);
  });

  test('no pixel is worth a leap, up to the horizon and over it', () => {
    const t = Math.tan((FOV * Math.PI) / 360);
    let last = reach(rayDir(0, 0.1, 0, -1, t, W / H), 400);
    for (let y = 1; y <= H; y++) {
      const r = reach(rayDir(0, 0.1, 0, -1 + (2 * y) / H, t, W / H), 400);
      const step = Math.hypot(r[0] - last[0], r[1] - last[1]);
      expect(step).toBeGreaterThan(0);
      expect(step).toBeLessThan(15);
      last = r;
    }
  });

  test('scrolling goes toward the spot under the pointer, which stays there; a flick is bounded', () => {
    const s = scene(hills), n = new MapNav(s);
    run(n, 1);
    const e = eye(s), at: [number, number] = [-0.3, 0.3], to = (n as unknown as Inside).spot(...at);
    const P = [e[0] + to[0], e[1] + to[1], e[2] + to[2]];
    for (let i = 0; i < 30; i++) n.scroll(-0.25, ...at); // all at once
    run(n, 2);
    const on = onScreen(s, P), e2 = eye(s);
    expect(Math.hypot(on[0] - at[0], on[1] - at[1])).toBeLessThan(0.01);
    const left = Math.hypot(P[0] - e2[0], P[1] - e2[1], P[2] - e2[2]) / Math.hypot(...to);
    expect(left).toBeGreaterThan(0.44);
    expect(left).toBeLessThan(0.47);
  });

  test('a ridge pushes the eye up, and it stays there after', () => {
    const s = scene((x) => (x > 2000 && x < 3000 ? 800 : 0), { yaw: 0, pitch: 0.2, distance: 1500 }), n = new MapNav(s);
    run(n, 1);
    n.placing = false;
    const y0 = eye(s)[1];
    expect(y0).toBeLessThan(400);
    run(n, 10, () => {
      s.camera.target[0] += 10;
      const e = eye(s);
      n.settle(0, 0);
      expect(eye(s)[1]).toBeGreaterThan(s.groundAt(e[0], e[2])!);
    });
    expect(eye(s)[0]).toBeGreaterThan(3500);
    expect(eye(s)[1]).toBeGreaterThan(800);
  });
});
