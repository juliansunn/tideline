import { describe, it, expect } from 'vitest';
import { changedRows, erodeLand } from '../src/sim/flood';

describe('erodeLand', () => {
  // Brute force: a cell stays when every cell within r (a square, edges as land) is land.
  const brute = (land: Uint8Array, W: number, H: number, r: number) => {
    const out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      let ok = land[y * W + x] === 1;
      for (let dy = -r; ok && dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const X = x + dx, Y = y + dy;
        if (X >= 0 && X < W && Y >= 0 && Y < H && land[Y * W + X] !== 1) { ok = false; break; }
      }
      out[y * W + x] = ok ? 1 : 0;
    }
    return out;
  };
  const W = 90, H = 70, land = new Uint8Array(W * H);
  let s = 1; const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) land[y * W + x] = x - 40 - Math.sin(y / 9) * 15 + rnd() * 4 > 0 ? (rnd() < 0.01 ? 0 : 1) : 3;
  it('matches brute force, whole and by row bands', () => {
    for (const r of [1, 3, 8]) {
      const full = brute(land, W, H, r);
      expect(Array.from(erodeLand(land, W, H, r))).toEqual(Array.from(full));
      for (const [a, b] of [[0, 4], [20, 45], [66, 70], [33, 34]]) {
        const out = full.slice(); out.fill(7, a * W, b * W);
        expect(Array.from(erodeLand(land, W, H, r, out, a, b))).toEqual(Array.from(full));
      }
    }
  });
  it('changedRows finds the band', () => {
    const a = new Uint8Array(12 * 5), b = a.slice();
    expect(changedRows(a, b, 12, 5)).toBe(null);
    b[2 * 12 + 11] = 1; b[3 * 12] = 2;
    expect(changedRows(a, b, 12, 5)).toEqual([2, 4]);
    const c = new Uint8Array(7 * 5), d = c.slice(); d[34] = 1;
    expect(changedRows(c, d, 7, 5)).toEqual([4, 5]);
  });
});
