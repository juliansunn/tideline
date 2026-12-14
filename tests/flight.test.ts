import { describe, expect, it, vi, beforeAll } from 'vitest';
import * as THREE from 'three';

// No models in node: the loader fails quietly and the craft flies without one.
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({ GLTFLoader: class { loadAsync() { return Promise.reject(new Error('no models in tests')); } } }));

import { Aircraft } from '../src/sim/aircraft';
import { CRAFTS } from '../src/sim/craft';
import type { Scene } from '../src/sim/scene';

beforeAll(() => {
  (globalThis as unknown as { window: unknown }).window ??= { addEventListener() {}, removeEventListener() {} };
});

/** A flat world: ground at 'ground' m, sea at 0, local x/z = lon/lat. */
function world(ground = 50) {
  const s = {
    shared: {}, layers: new THREE.Group(), flying: false, exag: 1, level: 0,
    camera: { target: [0, 0, 0] as [number, number, number], yaw: 0, pitch: 0.4, distance: 3000 },
    rig: { cancelMove() {}, easeFromHere() {} },
    farField: { lonLat: (x: number, z: number) => [x, z], toLocal: (lon: number, lat: number) => [lon, lat] },
    groundAt: () => ground,
  };
  return s as unknown as Scene;
}

const fly = (a: Aircraft, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 60) a.update(1 / 60); };

describe('flight', () => {
  it('hands off, every craft flies straight and level at its cruise', () => {
    for (const c of CRAFTS) {
      const s = world();
      const a = new Aircraft(s);
      a.setCraft(c.id);
      a.start();
      const f0 = a.state();
      fly(a, 20);
      const f = a.state();
      expect(Math.abs(f.altFt - f0.altFt), c.id).toBeLessThan(5);
      expect(f.knots / 1.944, c.id).toBeCloseTo(c.cruise, 0);
    }
  });

  it('diving at the ground lands gently', () => {
    const a = new Aircraft(world());
    a.start();
    a.stick = { pitch: -1, roll: 0, yaw: 0 }; // pushed: descend
    fly(a, 90);
    const f = a.state();
    expect(f.onGround).toBe(true);
    expect(f.aglFt).toBeLessThan(1);
  });

  it('up / down is held where it is left, steep, and taps back to level', () => {
    const a = new Aircraft(world(0));
    a.start();
    const up = () => { const f0 = a.state(); fly(a, 2); return (a.state().altFt - f0.altFt) / 3.281 / 2; };
    a.stick = { pitch: 1, roll: 0, yaw: 0 }; // pulled back: up
    fly(a, 2);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 2);
    const climbing = up();
    expect(climbing).toBeGreaterThan(15); // still climbing hands off, and steeply (m/s)
    a.stick = { pitch: -1, roll: 0, yaw: 0 }; // pushed: back towards level
    fly(a, 0.6);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 2);
    expect(Math.abs(up())).toBeLessThan(1);
  });

  it('a held turn comes back level when let go', () => {
    const a = new Aircraft(world());
    a.start();
    a.stick = { pitch: 0, roll: 1, yaw: 0 };
    fly(a, 3);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 4);
    const q = (a as unknown as { q: THREE.Quaternion }).q;
    const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
    expect(Math.abs(e.z)).toBeLessThan(0.03);
  });

  it('a full-stick circle takes 10-40 s for every craft (gentle, never sluggish)', () => {
    for (const c of CRAFTS) {
      const a = new Aircraft(world(0));
      a.setCraft(c.id);
      a.start();
      a.stick = { pitch: 0, roll: 1, yaw: 0 };
      const h = a as unknown as { heading: number };
      const h0 = h.heading;
      let t = 0;
      while (t < 60 && Math.abs(h.heading - h0) < Math.PI * 2) { a.update(1 / 60); t += 1 / 60; }
      expect(t, c.id).toBeGreaterThan(10);
      expect(t, c.id).toBeLessThan(40);
    }
  });

  it('hands off toward a hill, it climbs over it on its own', () => {
    for (const id of ['skylark', 'swift', 'chopper'] as const) {
      // A 400 m ridge 3-4 km ahead along the start heading (-z).
      const s = world(0);
      (s as unknown as { groundAt: (x: number, z: number) => number }).groundAt = (_x, z) => (z < -3000 && z > -4000 ? 400 : 0);
      const a = new Aircraft(s);
      a.setCraft(id);
      a.start(); // 450 m up
      let lowest = Infinity;
      for (let t = 0; t < 120; t += 1 / 60) {
        a.update(1 / 60);
        const f = a.state();
        lowest = Math.min(lowest, f.aglFt / 3.281);
      }
      expect(lowest, id).toBeGreaterThan(20);
    }
  });

  it('the hovering craft stop, hover in place, and set down gently', () => {
    for (const id of ['chopper', 'airtaxi'] as const) {
      const a = new Aircraft(world(50));
      a.setCraft(id);
      a.start();
      a.nudgeSpeed(-1); // as slow as it goes: zero
      fly(a, 15);
      const p0 = a.state();
      fly(a, 5);
      const p1 = a.state();
      expect(p1.knots, id).toBeLessThan(0.5);
      expect(Math.hypot(p1.lat - p0.lat, p1.lon - p0.lon), id).toBeLessThan(2); // metres in the flat test world
      expect(Math.abs(p1.altFt - p0.altFt), id).toBeLessThan(3);
      a.stick = { pitch: -1, roll: 0, yaw: 0 }; // pushed: descend
      fly(a, 120);
      const f = a.state();
      expect(f.onGround, id).toBe(true);
    }
  });

});
