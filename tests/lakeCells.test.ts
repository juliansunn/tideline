import { expect, test } from 'vitest';
import { FloodCells, LakeCells } from '../src/sim/lakeCells';

test('finds inland water in and next to a block, and follows edits', () => {
  const w = 100, h = 70, land = new Uint8Array(w * h).fill(1);
  land[40 * w + 64] = 3;
  const c = new LakeCells(land, w, h);
  expect(c.any(60, 35, 70, 45)).toBe(true);
  expect(c.any(64, 32, 99, 69)).toBe(true);
  expect(c.any(40, 33, 62, 60)).toBe(true); // two cells away: the shader blends between cells
  expect(c.any(0, 0, 61, 29)).toBe(false);
  expect(c.any(-500, -500, 2000, 2000)).toBe(true);
  land[40 * w + 64] = 1;
  land[69 * w + 99] = 3;
  c.refresh(60, 38, 100, 70);
  expect(c.any(60, 35, 70, 45)).toBe(false);
  expect(c.any(97, 66, 99, 69)).toBe(true);
});

test('agrees with a direct search over random maps', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const w = 130, h = 97, land = new Uint8Array(w * h);
  for (let i = 0; i < land.length; i++) land[i] = rnd() < 0.0006 ? 3 : 2;
  const c = new LakeCells(land, w, h);
  for (let n = 0; n < 300; n++) {
    const x0 = Math.floor(rnd() * w), y0 = Math.floor(rnd() * h), x1 = Math.min(w - 1, x0 + Math.floor(rnd() * 40)), y1 = Math.min(h - 1, y0 + Math.floor(rnd() * 40));
    let direct = false;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) direct ||= land[y * w + x] === 3;
    if (direct) expect(c.any(x0, y0, x1, y1)).toBe(true); // never misses one
  }
});

test('the filtered block includes both flood channels and follows partial edits', () => {
  const w = 97, h = 73, mask = new Uint8Array(w * h * 2);
  const cells = new FloodCells(mask, w, h);
  expect(cells.any(0, 0, w, h)).toBe(false);
  // Swash-only and intertidal cells on opposite edges of a coarse square.
  mask[2 * (32 * w + 64) + 1] = 1;
  mask[2 * (63 * w + 95)] = 96;
  mask[2 * (72 * w + 96)] = 255;
  cells.refresh(64, 32, w, h);
  expect(cells.any(10, 10, 62, 30)).toBe(true); // padded across the corner
  expect(cells.any(10, 10, 61, 29)).toBe(false);
  mask[2 * (63 * w + 95)] = 0;
  cells.refresh(95, 63, 96, 64);
  expect(cells.any(64, 32, 75, 45)).toBe(true); // swash still present
  mask[2 * (32 * w + 64) + 1] = 0;
  cells.refresh(64, 32, 65, 33);
  expect(cells.any(64, 32, 75, 45)).toBe(false);
  expect(cells.any(96, 72, 128, 128)).toBe(true); // partial edge block
});
