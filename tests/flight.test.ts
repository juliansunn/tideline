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
    rig: { cancelMove() {}, easeFromHere() {} }, flyLook: { yaw: 0, pitch: 0, held: false },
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

  it('diving into the ground is a crash, then it flies again above it', () => {
    for (const c of CRAFTS.filter((k) => k.stall)) {
      const a = new Aircraft(world());
      a.setCraft(c.id);
      a.start();
      a.stick = { pitch: -1, roll: 0, yaw: 0 };
      let t = 0;
      while (!a.state().crashed && t < 60) { a.update(1 / 60); t += 1 / 60; }
      expect(a.state().crashed, c.id).toBe(true);
      a.stick = { pitch: 0, roll: 0, yaw: 0 };
      fly(a, 4);
      const f = a.state();
      expect(f.crashed, c.id).toBe(false);
      expect(f.aglFt / 3.281, c.id).toBeGreaterThan(200);
      expect(f.knots / 1.944, c.id).toBeCloseTo(c.cruise, 0);
    }
  });

  it('a level, gentle touchdown lands, rolls to a stop, and takes off again', () => {
    const a = new Aircraft(world());
    a.start();
    a.nudgeSpeed(-1);
    a.stick = { pitch: -0.25, roll: 0, yaw: 0 };
    fly(a, 120);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 20);
    expect(a.state().onGround).toBe(true);
    expect(a.state().knots).toBeLessThan(2);
    a.nudgeSpeed(1);
    fly(a, 12);
    a.stick = { pitch: 0.6, roll: 0, yaw: 0 };
    fly(a, 5);
    expect(a.state().onGround).toBe(false);
    expect(a.state().crashed).toBe(false);
    expect(a.state().aglFt).toBeGreaterThan(100);
  });

  it('water: floats land on it, wheels crash', () => {
    for (const [id, crashed] of [['pelican', false], ['skylark', true]] as const) {
      const a = new Aircraft(world(-5));
      a.setCraft(id);
      a.start();
      a.nudgeSpeed(-1);
      a.stick = { pitch: -0.25, roll: 0, yaw: 0 };
      let t = 0;
      while (!a.state().crashed && !a.state().onGround && t < 120) { a.update(1 / 60); t += 1 / 60; }
      expect(a.state().crashed, id).toBe(crashed);
    }
  });

  it('holds its height over hills: the ground below never moves it', () => {
    const s = world(0);
    (s as unknown as { groundAt: (x: number, z: number) => number }).groundAt = (_x, z) => 200 + 190 * Math.sin(z / 300);
    const a = new Aircraft(s);
    a.start();
    const y0 = a.state().altFt;
    for (let t = 0; t < 60; t += 1 / 60) { a.update(1 / 60); expect(Math.abs(a.state().altFt - y0)).toBeLessThan(1); }
  });

  it('sharper ground loading in above the craft lifts it, without a crash', () => {
    let g = 0;
    const s = world(0);
    (s as unknown as { groundAt: () => number }).groundAt = () => g;
    const a = new Aircraft(s);
    a.start();
    g = 600;
    fly(a, 1);
    expect(a.state().crashed).toBe(false);
    expect(a.state().aglFt).toBeGreaterThan(0);
  });

  it('let go of a climb and it levels off', () => {
    const a = new Aircraft(world(0));
    a.start();
    a.stick = { pitch: 1, roll: 0, yaw: 0 };
    fly(a, 3);
    expect(a.state().climbFpm / 196.85).toBeGreaterThan(20);
    a.stick = { pitch: 0, roll: 0, yaw: 0 };
    fly(a, 3);
    expect(Math.abs(a.state().climbFpm / 196.85)).toBeLessThan(0.5);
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

  it('a full-stick circle takes 8-30 s for every craft', () => {
    for (const c of CRAFTS) {
      const a = new Aircraft(world(0));
      a.setCraft(c.id);
      a.start();
      a.stick = { pitch: 0, roll: 1, yaw: 0 };
      const h = a as unknown as { heading: number };
      const h0 = h.heading;
      let t = 0;
      while (t < 60 && Math.abs(h.heading - h0) < Math.PI * 2) { a.update(1 / 60); t += 1 / 60; }
      expect(t, c.id).toBeGreaterThan(8);
      expect(t, c.id).toBeLessThan(30);
    }
  });

  it('flying into a hill is a crash: nothing steers round it', () => {
    const s = world(0);
    (s as unknown as { groundAt: (x: number, z: number) => number }).groundAt = (_x, z) => (z < -6000 && z > -8000 ? 900 : 0);
    const a = new Aircraft(s);
    a.start(); // toward -z, clear of the first 5 km only
    let crashed = false;
    for (let t = 0; t < 150 && !crashed; t += 1 / 60) { a.update(1 / 60); crashed = a.state().crashed; }
    expect(crashed).toBe(true);
    fly(a, 3);
    expect(a.state().altFt / 3.281).toBeGreaterThan(1100); // back above the hill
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
