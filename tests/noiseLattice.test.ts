import { expect, test } from 'vitest';
import { noiseLattice } from '../src/sim/noiseLattice';

const N = 64, tex = noiseLattice(N);
const at = (x: number, y: number, c: number) => tex[(((y + N) % N) * N + ((x + N) % N)) * 4 + c];

test('neighbouring cells share their corners, also across the wrap (no seams)', () => {
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      expect(at(x, y, 1)).toBe(at(x + 1, y, 0));
      expect(at(x, y, 2)).toBe(at(x, y + 1, 0));
      expect(at(x, y, 3)).toBe(at(x + 1, y + 1, 0));
    }
});

test('values are spread evenly and neighbours are unrelated', () => {
  let sum = 0, sq = 0, dx = 0, dy = 0;
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const a = at(x, y, 0) / 255 - 0.5;
      sum += a; sq += a * a;
      dx += a * (at(x, y, 1) / 255 - 0.5);
      dy += a * (at(x, y, 2) / 255 - 0.5);
    }
  expect(Math.abs(sum / (N * N))).toBeLessThan(0.02);
  expect(sq / (N * N)).toBeCloseTo(1 / 12, 2);
  expect(Math.abs(dx / sq)).toBeLessThan(0.06);
  expect(Math.abs(dy / sq)).toBeLessThan(0.06);
});
