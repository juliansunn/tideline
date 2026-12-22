import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({ GLTFLoader: class { loadAsync() { return Promise.reject(new Error('no models in tests')); } } }));

import { Aircraft } from '../src/sim/aircraft';
import type { Scene } from '../src/sim/scene';
import { ROUND, StarTrail } from '../src/sim/starTrail';

beforeAll(() => {
  (globalThis as unknown as { window: unknown }).window ??= { addEventListener() {}, removeEventListener() {} };
});

const RIDES = ['unicorn', 'dragon', 'roc', 'saucer'] as const;
type Ground = (x: number, z: number) => number;

function game(craft: (typeof RIDES)[number], ground: Ground = () => 50) {
  const s = {
    shared: {}, layers: new THREE.Group(), flying: false, exag: 1, level: 0,
    camera: { target: [0, 0, 0] as [number, number, number], yaw: 0, pitch: 0.4, distance: 3000 },
    rig: { cancelMove() {}, easeFromHere() {} }, flyLook: { yaw: 0, pitch: 0, held: false },
    farField: { lonLat: (x: number, z: number) => [x, z], toLocal: (lon: number, lat: number) => [lon, lat] },
    groundAt: ground,
  } as unknown as Scene;
  const plane = new Aircraft(s);
  plane.setCraft(craft);
  plane.easy = { x: 0, y: 0, aim: null };
  plane.start();
  let seed = 7;
  const trail = new StarTrail(s, plane, () => (seed = (seed * 16807) % 2147483647) / 2147483647);
  const caught: number[] = [];
  trail.onStar = (n) => caught.push(n);
  /** Fly, with something looked at every frame. */
  const run = (seconds: number, each?: () => void) => {
    for (let t = 0; t < seconds; t += 1 / 30) { plane.update(1 / 30); trail.update(1 / 30); each?.(); }
  };
  return { plane, trail, caught, run };
}

describe('Star Trail', () => {
  it('hands off, every ride drifts through the stars and starts a new round', () => {
    for (const ride of RIDES) {
      const g = game(ride);
      g.run(130);
      expect(g.caught.slice(0, ROUND + 1), ride).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1]);
      expect(g.trail.rounds, ride).toBeGreaterThan(0);
    }
  });

  it('flying the wrong way is fine: the stars come round in front again', () => {
    for (const ride of RIDES) {
      const g = game(ride);
      g.plane.easy!.x = 1;
      g.run(40);
      g.plane.easy!.x = 0;
      const n = g.caught.length;
      g.run(30);
      expect(g.caught.length, ride).toBeGreaterThan(n + 1);
    }
  });

  it('held down over mountains, it never crashes or goes underground', () => {
    const hills: Ground = (x, z) => 400 + 380 * Math.sin(x / 300) * Math.cos(z / 260);
    for (const ride of RIDES) {
      const g = game(ride, hills);
      g.plane.easy!.y = -1;
      let lowest = Infinity;
      g.run(120, () => { const p = g.plane.where(); lowest = Math.min(lowest, p.y - hills(p.x, p.z)); expect(g.plane.state().crashed).toBe(false); });
      expect(lowest, ride).toBeGreaterThan(0);
    }
  });

  it('starts level with the stars, even with a mountain further on, and meets them on the way down from one', () => {
    for (const ride of RIDES) {
      const g = game(ride, (_x, z) => 10 + 490 * Math.exp(-(((z + 2000) / 700) ** 2)));
      expect(g.plane.where().y, ride).toBeLessThan(200);
      let worst = 0;
      g.trail.onStar = () => { worst = Math.max(worst, Math.abs(g.plane.where().y - g.plane.easy!.aim!.y)); };
      g.run(150);
      expect(worst, ride).toBeLessThan(120);
    }
  });

  it('left and right turn that way, and up is up', () => {
    for (const ride of RIDES) {
      const g = game(ride), h = g.plane.where().heading, y = g.plane.where().y;
      g.plane.easy!.x = 1;
      g.run(1.5);
      expect(g.plane.where().heading, ride).toBeLessThan(h - 0.2); // heading grows to the left
      g.plane.easy!.x = 0;
      g.plane.easy!.y = 1;
      g.run(4);
      expect(g.plane.where().y, ride).toBeGreaterThan(y + 20);
    }
  });

  it('afterwards the ordinary controls are back', () => {
    const g = game('dragon');
    g.run(5);
    g.plane.stop();
    g.plane.endEasy();
    g.plane.start();
    const y = g.plane.where().y;
    g.plane.stick = { pitch: 1, roll: 0, yaw: 0 };
    for (let i = 0; i < 90; i++) g.plane.update(1 / 30);
    expect(g.plane.where().y).toBeGreaterThan(y + 10);
  });
});
