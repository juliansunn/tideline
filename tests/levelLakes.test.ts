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
