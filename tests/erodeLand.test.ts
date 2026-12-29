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
  it('clips square windows and preserves untouched rows, including narrow grids', () => {
    for (const [w, h] of [[1, 1], [1, 9], [17, 1], [23, 13]]) {
      const cells = new Uint8Array(w * h);
      for (const pattern of ['land', 'shore', 'stripes', 'holes']) {
        for (let i = 0; i < cells.length; i++) {
          const x = i % w, y = Math.floor(i / w);
          if (pattern === 'land') cells[i] = 1;
          if (pattern === 'shore') cells[i] = x === 0 || y === h - 1 ? 2 : 1;
          if (pattern === 'stripes') cells[i] = x % 2 ? 1 : 3;
          if (pattern === 'holes') cells[i] = i % 37 === 0 ? 0 : 1;
        }
        for (const r of [0, 1, 5, 25]) {
          const expected = brute(cells, w, h, r);
          const out = new Uint8Array(w * h).fill(7);
          for (let y = h - 1; y >= 0; y--) {
            erodeLand(cells, w, h, r, out, y, y + 1);
            if (y) expect(out[y * w - 1]).toBe(7);
          }
          expect(out).toEqual(expected);
          expect(erodeLand(cells, w, h, r)).toEqual(expected);
        }
      }
    }
  });

  it('matches a cell scan as solid and mixed rows enter and leave the shore buffer', () => {
    const w = 24, h = 17;
    for (const offset of [0, 1, 4]) {
      const map = new Uint8Array(w * h + offset).subarray(offset).fill(1);
      map.fill(2, 3 * w, 4 * w);
      map.fill(0, 7 * w, 7 * w + 8);
      map.fill(3, 7 * w + 9, 7 * w + 13);
      map.fill(2, 7 * w + 16, 8 * w);
      map[12 * w + 21] = 0;
      for (const r of [0, 1, 2, 5]) {
        const expected = brute(map, w, h, r);
        expect(erodeLand(map, w, h, r)).toEqual(expected);
        const out = new Uint8Array(w * h).fill(7);
        erodeLand(map, w, h, r, out, 4, 15);
        expect(out.slice(4 * w, 15 * w)).toEqual(expected.slice(4 * w, 15 * w));
        expect(out[4 * w - 1]).toBe(7);
        expect(out[15 * w]).toBe(7);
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
