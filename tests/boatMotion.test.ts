import { expect, test } from 'vitest';
import { Vector2, Vector3 } from 'three';
import { mooringHeading, placedBoat } from '../src/sim/boats/moored';
import { Wakes, MAX_WAKES, type Vessel } from '../src/sim/boats/wakes';

test('packed fishing and skiff types map to models, preserving distinct seeds', () => {
  const packed = Float32Array.of(1, 2, 0, 12, 2, 0.875, 1, 1, 2, 0, 4, 3, 0.125, 0);
  const a = placedBoat(packed, 0, 10, 20), b = placedBoat(packed, 7, 10, 20);
  expect(a).toMatchObject({ type: 'fishing', x: 10, z: 20, swing: true });
  expect(b).toMatchObject({ type: 'dinghy', swing: false });
  expect(a.seed | 0).not.toBe(b.seed | 0);
});

test('moorings take the short way across a wind shift and hold in calm', () => {
  const wind = new Vector2(0.1, -1);
  const h = Math.PI - 0.1, next = mooringHeading(h, wind, 1);
  expect(next).toBeGreaterThan(h);
  expect(next - h).toBeLessThan(0.01);
  expect(mooringHeading(h, wind, 180)).toBeCloseTo(Math.PI + 0.1, 2);
  expect(mooringHeading(h, new Vector2(), 30)).toBe(h);
});

test('wakes start at the bow, prioritize nearby traffic and clear on stop', () => {
  const w = new Wakes(), eye = new Vector3();
  const boats: Vessel[] = Array.from({ length: 12 }, (_, seed) => ({
    x: 12 - seed, z: 4, type: 'tug', heading: Math.PI / 2, length: 20, speed: 2, seed,
  }));
  const { uWakeCount, uWakeBow, uWakeSize } = w.uniforms;
  w.update(boats, eye, 1);
  expect(uWakeCount.value).toBe(MAX_WAKES);
  expect(uWakeBow.value[0].x).toBeCloseTo(11);
  expect(uWakeBow.value[0].y).toBeCloseTo(4);
  expect(uWakeSize.value[0].z).toBeGreaterThan(20);
  w.update(boats, eye, 0.4);
  expect(uWakeCount.value).toBeLessThan(MAX_WAKES);
  w.update([{ ...boats[0], speed: 0.5 }], eye, 1);
  expect(uWakeCount.value).toBe(0);
});

test('schedule-driven fleets can produce wakes without a live feed', () => {
  const wakes = new Wakes(), out: Vessel[] = [];
  const b = { x: 0, z: 0, type: 'ferry' as const, length: 50, heading: 0, seed: 3 };
  wakes.track([b], 0, out);
  wakes.track([{ ...b, z: -12 }], 2, out);
  wakes.track([{ ...b, z: -4012 }], 3, out); // window moved
  wakes.track([b], 300, out); // timeline scrub
  expect(out.map(v => v.speed)).toEqual([6]);
});
