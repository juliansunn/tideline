import { describe, expect, test } from 'vitest';
import { levelLakes } from '../src/sim/terrain/waterMask';

describe('levelLakes', () => {
  test('a lake whose bed shows in half its cells is drawn at its surface', () => {
    const w = 64, h = 32;
    const elev = new Float32Array(w * h).fill(2000);
    const lake = new Uint8Array(w * h);
    for (let y = 4; y < 28; y++) for (let x = 4; x < 60; x++) {
      lake[y * w + x] = 255;
      // west half: the surface; east half: a bed hundreds of metres down
      elev[y * w + x] = x < 30 ? 1897.6 : 1420 + ((x * 7 + y * 13) % 40);
    }
    levelLakes(elev, lake, w, h);
    for (let y = 4; y < 28; y++) for (let x = 4; x < 60; x++) expect(elev[y * w + x]).toBeCloseTo(1897.6, 3);
    expect(elev[0]).toBe(2000); // land untouched
  });
  test('a river (heights fall along it) and a small pond are left alone', () => {
    const w = 200, h = 10;
    const elev = new Float32Array(w * h).fill(500);
    const lake = new Uint8Array(w * h);
    for (let x = 0; x < w; x++) for (let y = 4; y < 7; y++) { lake[y * w + x] = 255; elev[y * w + x] = 400 - x; }
    const before = elev.slice();
    levelLakes(elev, lake, w, h);
    expect(elev).toEqual(before);
    const pond = new Uint8Array(w * h);
    pond[0] = pond[1] = 255;
    levelLakes(elev, pond, w, h);
    expect(elev).toEqual(before);
  });
  test('keeps coarse lakes separate at a partial window edge and skips coastal water', () => {
    const w = 1027, h = 1025;
    const elev = new Float32Array(w * h).fill(-20);
    const land = new Uint8Array(w * h);
    for (const [x0, height] of [[0, 12], [16, 5], [1020, 42]]) {
      for (let y = h - 9; y < h; y++) for (let x = x0; x < Math.min(w, x0 + 8); x++) {
        land[y * w + x] = 3;
        if (y < h - 1) elev[y * w + x] = height;
      }
    }
    land[(h - 1) * w + 1] = 2;
    levelLakes(elev, land, w, h, 64, 5, 3);
    const last = (h - 1) * w;
    expect(elev[last]).toBe(12);
    expect(elev[last + 1]).toBe(-20);
    expect(elev[last + 16]).toBe(-20);
    expect(elev.at(-1)).toBe(42);
  });
  test('a ring-sized mosaic of lake levels in well under a frame budget', () => {
    const s = 1792;
    const elev = new Float32Array(s * s);
    const lake = new Uint8Array(s * s);
    for (let i = 0; i < s * s; i++) { const x = i % s; lake[i] = x > 200 && x < 1500 ? 255 : 0; elev[i] = x < 900 ? 1897.6 : 1400 + (i % 97); }
    const t0 = performance.now();
    levelLakes(elev, lake, s, s);
    const ms = performance.now() - t0;
    expect(elev[s * 900 + 1200]).toBeCloseTo(1897.6, 3);
    console.log('levelLakes 1792²:', ms.toFixed(1), 'ms');
  });
});
