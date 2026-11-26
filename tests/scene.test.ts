import { describe, expect, test } from 'vitest';
import { fillGaps, sceneTile, SCENE } from '../src/data/scene';
import { autoFrame } from '../src/sim/frame';
import { bakeLight } from '../src/sim/lighting';

describe('on-demand scenes', () => {
  test('tiles snap to a 0.005° grid and span the scene size', () => {
    const a = sceneTile(33.6553, -118.003);
    const b = sceneTile(33.6561, -118.0041);
    expect(a.bbox).toEqual(b.bbox); // nearby picks share a cached tile
    expect(a.lat).toBe(33.655);
    expect(a.cell[0] * (SCENE.width - 1)).toBeCloseTo(2 * SCENE.halfX, 6);
  });
  test('gaps fill from the nearest valid cell', () => {
    const a = new Float32Array([1, NaN, NaN, 4, NaN, NaN, NaN, NaN, NaN]);
    fillGaps(a, 3, 3);
    expect(a.every(Number.isFinite)).toBe(true);
    expect(a[0]).toBe(1);
  });
  test('camera looks from the sea toward the shore', () => {
    // Sea in the south half (larger z), land in the north.
    const w = 100, h = 100;
    const elev = new Float32Array(w * h).map((_, i) => (Math.floor(i / w) > 50 ? -10 : 5));
    const f = autoFrame(elev, w, h, [20, 20], 1000, 1000);
    expect(Math.cos(f.yaw)).toBeGreaterThan(0.9); // eye toward +z (south, the sea)
  });
});

describe('terrain lighting', () => {
  test('a wall shades the ground on its far side from the sun', () => {
    const w = 60, h = 20;
    const elev = new Float32Array(w * h);
    for (let y = 0; y < h; y++) elev[y * w + 30] = 50; // north-south wall at x = 30
    const map = bakeLight(elev, w, h, [10, 10], 1, [-1, 0.4, 0], 1); // sun low in the west
    const vis = (x: number) => map.data[(10 * w + x) * 2] / 255;
    expect(vis(35)).toBeLessThan(0.3); // east of the wall: in shadow
    expect(vis(20)).toBeGreaterThan(0.9); // west of it: lit
  });
});
