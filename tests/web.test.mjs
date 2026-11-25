import test from 'node:test';
import assert from 'node:assert/strict';
import { findOceanSeeds, flood } from '../web/flood.js';
import { stockdon, tideAt, tideTrend, wetSpans } from '../web/physics.js';

// 6 x 5 grid, row 0 = north. Sea along the south edge, a beach, and a
// pond (row 1, col 1) that is low but walled off from the sea.
const W = 6, H = 5;
const grid = Float32Array.from([
  5, 5, 5, 5, 5, 5,
  5, -1, 5, 1.5, 1.2, 5,
  5, 5, 5, 1.0, 0.8, 5,
  2, 1.4, 0.6, 0.4, 0.2, 1,
  -3, -3, -3, -3, -3, -3,
]);

test('ocean seeds are only edge cells below the sea threshold', () => {
  const seeds = Array.from(findOceanSeeds(grid, W, H));
  assert.deepEqual(seeds.sort((a, b) => a - b), [24, 25, 26, 27, 28, 29]);
});

test('water floods only cells connected to the sea', () => {
  const seeds = findOceanSeeds(grid, W, H);
  const { mask, wet } = flood(grid, W, H, seeds, 0.7, 0, 0);
  const water = (x, y) => mask[(y * W + x) * 2] > 0;
  assert.ok(water(2, 3) && water(3, 3) && water(4, 3));
  assert.ok(!water(1, 1), 'the walled-off pond stays dry');
  assert.ok(!water(4, 2), 'cells above the level stay dry');
  assert.equal(wet, 9);
});

test('runup reaches up to level + runup, limited in distance', () => {
  const seeds = findOceanSeeds(grid, W, H);
  const swashAt = (m, x, y) => m[(y * W + x) * 2 + 1] > 0;
  const near = flood(grid, W, H, seeds, 0.7, 0.9, 1).mask;
  assert.ok(swashAt(near, 4, 2), '0.8 m cell next to the water is in the swash zone');
  assert.ok(!swashAt(near, 4, 1), 'one cell is as far as runup may travel here');
  const far = flood(grid, W, H, seeds, 0.7, 0.9, 5).mask;
  assert.ok(swashAt(far, 4, 1), '1.2 m is under 1.6 m when allowed further');
  assert.ok(swashAt(far, 3, 1), '1.5 m is under the 1.6 m runup limit');
  assert.ok(!swashAt(far, 1, 1), 'runup cannot jump the wall into the pond');
});

test('tide interpolation, trend and wet spans', () => {
  const curve = [
    { t: 0, h: 0 }, { t: 100, h: 1 }, { t: 200, h: 2 }, { t: 300, h: 1 }, { t: 400, h: 0 },
  ];
  assert.equal(tideAt(curve, 150), 1.5);
  assert.equal(tideAt(curve, -5), 0);
  const trend = tideTrend([{ t: 200, h: 2, kind: 'H' }, { t: 400, h: 0, kind: 'L' }], 250);
  assert.equal(trend.rising, false);
  assert.deepEqual(wetSpans(curve, 1.5), [[150, 250]]);
  assert.deepEqual(wetSpans(curve, 1.5, 0.5), [[100, 300]]);
  assert.deepEqual(wetSpans(curve, 3), []);
});

test('Stockdon runup matches the Python implementation', () => {
  const r = stockdon(1.3, 10, 0.045);
  const l0 = (9.81 * 100) / (2 * Math.PI);
  const hl = Math.sqrt(1.3 * l0);
  const expected = 1.1 * (0.35 * 0.045 * hl + Math.sqrt(hl * (0.563 * 0.045 ** 2 + 0.004)) / 2);
  assert.ok(Math.abs(r.r2 - expected) < 1e-12);
  assert.equal(stockdon(0, 10, 0.05).r2, 0);
});
