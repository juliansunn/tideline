import { describe, expect, it } from 'vitest';
import { shiftGrid } from '../src/sim/shift';

const ref = (a: number[], w: number, h: number, ch: number, dx: number, dy: number, fill: number) => {
  const out: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < ch; c++) {
    const sx = x + dx, sy = y + dy;
    out.push(sx < 0 || sx >= w || sy < 0 || sy >= h ? fill : a[(sy * w + sx) * ch + c]);
  }
  return out;
};

describe('shiftGrid', () => {
  it('matches a naive copy for every direction', () => {
    const w = 7, h = 5, ch = 2;
    const base = Array.from({ length: w * h * ch }, (_, i) => i + 1);
    for (const dx of [-3, -1, 0, 2, 7]) for (const dy of [-2, 0, 1, 5]) {
      const a = Float32Array.from(base);
      shiftGrid(a, w, h, ch, dx, dy, -9);
      expect(Array.from(a)).toEqual(ref(base, w, h, ch, dx, dy, -9));
    }
  });
});
