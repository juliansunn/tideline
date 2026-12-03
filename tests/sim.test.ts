import { describe, expect, test } from 'vitest';
import { findOceanSeeds, flood } from '../src/sim/flood';
import { stockdon, tideAt, tideTrend, wetSpans } from '../src/sim/physics';

// 6 x 5 grid, row 0 = north. Sea along the south edge, a beach, and a
// pond (row 1, col 1) that is low but walled off from the sea.
const W = 6;
const H = 5;
const grid = Float32Array.from([
  5, 5, 5, 5, 5, 5,
  5, -1, 5, 1.5, 1.2, 5,
  5, 5, 5, 1.0, 0.8, 5,
  2, 1.4, 0.6, 0.4, 0.2, 1,
  -3, -3, -3, -3, -3, -3,
]);

describe('flood', () => {
  test('ocean seeds are only edge cells below the sea threshold', () => {
    expect(Array.from(findOceanSeeds(grid, W, H)).sort((a, b) => a - b)).toEqual([24, 25, 26, 27, 28, 29]);
  });

  test('water floods only cells connected to the sea', () => {
    const { mask, wet } = flood(grid, W, H, findOceanSeeds(grid, W, H), 0.7, 0, 0);
    const water = (x: number, y: number) => mask[(y * W + x) * 2] > 0;
    expect(water(2, 3) && water(3, 3) && water(4, 3)).toBe(true);
    expect(water(1, 1)).toBe(false); // the walled-off pond stays dry
    expect(water(4, 2)).toBe(false); // cells above the level stay dry
    expect(wet).toBe(9);
  });

  test('a raised sea seeds from low edge land too and floods over the wall', () => {
    const rise = 6;
    const seeds = findOceanSeeds(grid, W, H, -0.5 + rise);
    expect(seeds.length).toBe(18); // every edge cell is now below the raised sea
    const { wet } = flood(grid, W, H, seeds, 0.7 + rise, 0, 0);
    expect(wet).toBe(W * H); // the pond behind the 5 m wall floods at +6 m
  });

  test('runup reaches up to level + runup, limited in distance', () => {
    const seeds = findOceanSeeds(grid, W, H);
    const swashAt = (m: Uint8Array, x: number, y: number) => m[(y * W + x) * 2 + 1] > 0;
    const near = flood(grid, W, H, seeds, 0.7, 0.9, 1).mask;
    expect(swashAt(near, 4, 2)).toBe(true);
    expect(swashAt(near, 4, 1)).toBe(false);
    const far = flood(grid, W, H, seeds, 0.7, 0.9, 5).mask;
    expect(swashAt(far, 4, 1)).toBe(true);
    expect(swashAt(far, 3, 1)).toBe(true);
    expect(swashAt(far, 1, 1)).toBe(false); // runup cannot jump the wall into the pond
  });
});

describe('physics', () => {
  test('tide interpolation, trend and wet spans', () => {
    const curve = [{ t: 0, h: 0 }, { t: 100, h: 1 }, { t: 200, h: 2 }, { t: 300, h: 1 }, { t: 400, h: 0 }];
    expect(tideAt(curve, 150)).toBe(1.5);
    expect(tideAt(curve, -5)).toBe(0);
    expect(tideTrend([{ t: 200, h: 2, kind: 'H' }, { t: 400, h: 0, kind: 'L' }], 250)?.rising).toBe(false);
    expect(wetSpans(curve, 1.5)).toEqual([[150, 250]]);
    expect(wetSpans(curve, 1.5, 0.5)).toEqual([[100, 300]]);
    expect(wetSpans(curve, 3)).toEqual([]);
  });

  test('Stockdon runup matches the Python implementation', () => {
    const r = stockdon(1.3, 10, 0.045);
    const l0 = (9.81 * 100) / (2 * Math.PI);
    const hl = Math.sqrt(1.3 * l0);
    const expected = 1.1 * (0.35 * 0.045 * hl + Math.sqrt(1.3 * l0 * (0.563 * 0.045 ** 2 + 0.004)) / 2);
    expect(Math.abs(r.r2 - expected)).toBeLessThan(1e-12);
    expect(r.r2).toBeGreaterThan(0.7); // ~0.8 m for a 1.3 m, 10 s swell on a 1:22 beach
    expect(r.r2).toBeLessThan(0.9);
    expect(stockdon(0, 10, 0.05).r2).toBe(0);
  });
});
