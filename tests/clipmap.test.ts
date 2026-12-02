import { describe, expect, it } from 'vitest';
import { clipHeight, placeLevels, type ClipState } from '../src/sim/clipmap';

// A rough synthetic terrain on a 2048-texel grid.
const elev = (x: number, y: number) => {
  const cx = Math.min(2047, Math.max(0, Math.round(x))), cy = Math.min(2047, Math.max(0, Math.round(y)));
  return 40 * Math.sin(cx * 0.05) * Math.cos(cy * 0.031) + 25 * Math.sin((cx + cy) * 0.17) + ((cx * 7919 + cy * 104729) % 13);
};
const state = (eye: [number, number], hEye = 0): ClipState => {
  const st: ClipState = { n: 64, s0: 1, levels: 6, eye, hEye, centres: [] };
  placeLevels(st);
  return st;
};

describe('clipmap', () => {
  it('is exact at the texels next to the eye', () => {
    const st = state([1000, 1000]);
    for (const [x, y] of [[1000, 1000], [1003, 998], [990, 1012]]) expect(clipHeight(st, x, y, elev)).toBeCloseTo(elev(x, y), 6);
  });

  it('changes smoothly at a fixed point as the eye moves (no pops)', () => {
    let worst = 0;
    for (const p of [[1100, 1040], [1300, 900], [700, 1200]] as const) {
      let prev = clipHeight(state([1000, 1000]), p[0], p[1], elev);
      for (let k = 1; k <= 400; k++) {
        const h = clipHeight(state([1000 + k * 0.25, 1000 + k * 0.1]), p[0], p[1], elev);
        worst = Math.max(worst, Math.abs(h - prev));
        prev = h;
      }
    }
    // A quarter-texel step of the eye moves the ground a little, never a jump.
    expect(worst).toBeLessThan(3);
  });

  it('has no cracks: both sides of a level border agree', () => {
    const st = state([1000, 1000]);
    // just inside / outside level 0's kept area along x
    const edge = 1000 + 0.9 * 32;
    const a = clipHeight(st, edge - 1e-6, 1003.3, elev), b = clipHeight(st, edge + 1e-6, 1003.3, elev);
    expect(Math.abs(a - b)).toBeLessThan(1e-3);
  });

  it('flattens to coarse levels high up, continuously', () => {
    let prev = clipHeight(state([1000, 1000], 0), 1010, 1005, elev), worst = 0;
    for (let h = 1; h <= 3000; h += 2) {
      const v = clipHeight(state([1000, 1000], h), 1010, 1005, elev);
      worst = Math.max(worst, Math.abs(v - prev));
      prev = v;
    }
    expect(worst).toBeLessThan(3);
  });
});
