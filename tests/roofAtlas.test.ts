import { describe, expect, it } from 'vitest';
import { RoofAtlas } from '../src/sim/roofAtlas';

describe('RoofAtlas', () => {
  it('cuts each roof out of the photo and points its vertices at it', () => {
    const w = 64, data = new Uint8ClampedArray(w * w * 4);
    for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) { const o = (j * w + i) * 4; data[o] = i < 32 ? 200 : 10; data[o + 1] = 50; data[o + 2] = 50; data[o + 3] = 255; }
    const img = { data, w, h: w };
    const a = new RoofAtlas();
    // Two buildings: one in the red half, one in the dark half; one vertex each (pos is x,y,z in "metres" = pixels here).
    a.add(4 / w, 4 / w, 12 / w, 12 / w, 0, 1, img);
    a.add(40 / w, 40 / w, 50 / w, 50 / w, 1, 2, img);
    const pos = [8, 0, 8, 45, 0, 45];
    const uv = new Float32Array(4).fill(-1);
    const at = a.build(img, pos, uv, (x, z) => [x / w, z / w], 64)!;
    expect(at.data.length).toBe(at.w * at.h * 4);
    for (const v of uv) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
    const red = (k: number) => at.data[(Math.floor(uv[k * 2 + 1] * at.h) * at.w + Math.floor(uv[k * 2] * at.w)) * 4];
    expect(red(0)).toBeGreaterThan(150);
    expect(red(1)).toBeLessThan(50);
  });

  it('gives nothing without roofs', () => {
    expect(new RoofAtlas().build({ data: new Uint8ClampedArray(16), w: 2, h: 2 }, [], new Float32Array(0), () => [0, 0], 64)).toBeNull();
  });
});
