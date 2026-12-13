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
  it('easy: hands off, every craft flies straight and level at its cruise', () => {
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
      expect(f.crashed, c.id).toBe(false);
    }
  });

  it('easy: diving at the ground lands gently, never crashes', () => {
    const a = new Aircraft(world());
    a.start();
    a.stick = { pitch: 1, roll: 0, yaw: 0 }; // stick down: descend
    fly(a, 90);
    const f = a.state();
    expect(f.crashed).toBe(false);
    expect(f.onGround).toBe(true);
    expect(f.aglFt).toBeLessThan(1);
  });

  it('easy: a held turn comes back level when let go', () => {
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

  it('real: hands off, the trainer flies on without crashing or stalling', () => {
    const a = new Aircraft(world());
    a.setMode('real');
    a.start();
    const f0 = a.state();
    fly(a, 30);
    const f = a.state();
    expect(f.crashed).toBe(false);
    expect(f.stalled).toBe(false);
    expect(Math.abs(f.altFt - f0.altFt)).toBeLessThan(600);
  });

  it('easy: a full-bank circle takes 6-25 s for every craft', () => {
    for (const c of CRAFTS) {
      const a = new Aircraft(world(0));
      a.setCraft(c.id);
      a.start();
      a.stick = { pitch: 0, roll: 1, yaw: 0 };
      const h = a as unknown as { heading: number };
      const h0 = h.heading;
      let t = 0;
      while (t < 60 && Math.abs(h.heading - h0) < Math.PI * 2) { a.update(1 / 60); t += 1 / 60; }
      expect(t, c.id).toBeGreaterThan(5);
      expect(t, c.id).toBeLessThan(25);
    }
  });

  it('real: what you set is held when you let go (bank and climb)', () => {
    const a = new Aircraft(world());
    a.setMode('real');
    a.start();
    const bankOf = () => -new THREE.Euler().setFromQuaternion((a as unknown as { q: THREE.Quaternion }).q, 'YXZ').z;
    a.stick = { pitch: 0, roll: 1, yaw: 0 };
    fly(a, 0.7);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 1);
    const b0 = bankOf();
    fly(a, 5);
    expect(b0).toBeGreaterThan(0.25);
    expect(Math.abs(bankOf() - b0)).toBeLessThan(0.03);
    expect(Math.abs(a.state().climbFpm)).toBeLessThan(150); // a level turn
  });

  it('real: it never goes over on its back, and never spins, even at idle with the stick held', () => {
    const a = new Aircraft(world());
    a.setMode('real');
    a.start();
    a.throttle = 0;
    a.stick = { pitch: 1, roll: 1, yaw: 0 };
    for (let t = 0; t < 10; t += 1 / 60) {
      a.update(1 / 60);
      const e = new THREE.Euler().setFromQuaternion((a as unknown as { q: THREE.Quaternion }).q, 'YXZ');
      expect(Math.abs(e.z)).toBeLessThan(1.2);
    }
    expect(a.state().crashed).toBe(false);
  });

});
