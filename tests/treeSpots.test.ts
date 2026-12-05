import { describe, expect, it } from 'vitest';
import { OpenMask, photoTrees, treeLike } from '../src/sim/treeSpots';

describe('treeLike', () => {
  it('tells canopy from lawn, asphalt, track and roof (pixels measured from the USGS photo)', () => {
    expect(treeLike(50, 71, 53)).toBeGreaterThan(0.8); // tree line
    expect(treeLike(38, 57, 48)).toBeGreaterThan(0.5); // shaded canopy
    expect(treeLike(109, 133, 78)).toBe(0); // sunny lawn
    expect(treeLike(88, 93, 77)).toBeLessThan(0.3); // road
    expect(treeLike(170, 76, 58)).toBe(0); // running track
    expect(treeLike(144, 150, 138)).toBe(0); // grey roof
  });
});

describe('photoTrees', () => {
  // A 64 px photo: canopy (lumpy dark green) on the west half, lawn on the east.
  const w = 64, data = new Uint8ClampedArray(w * w * 4);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
    const o = (j * w + i) * 4, shade = (i * 7 + j * 13) % 5 < 2 ? 0.6 : 1;
    data.set(i < 32 ? [50 * shade, 72 * shade, 50 * shade, 255] : [109, 133, 78, 255], o);
  }
  const img = { data, w, h: w };
  it('puts trees on canopy only, and none where masked', () => {
    const t = photoTrees(img, new OpenMask(), 640, 40, 1);
    expect(t.length).toBeGreaterThan(5);
    for (const p of t) expect(p.u).toBeLessThan(0.5);
    const mask = new OpenMask();
    mask.ring([{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 0.5, y: 1 }, { x: 0, y: 1 }, { x: 0, y: 0 }]);
    expect(photoTrees(img, mask, 640, 40, 1)).toEqual([]);
  });
  it('masks along a road', () => {
    const m = new OpenMask();
    m.line([{ x: 0.1, y: 0.5 }, { x: 0.9, y: 0.5 }], 0.01);
    expect(m.has(0.5, 0.5)).toBe(true);
    expect(m.has(0.5, 0.53)).toBe(false);
  });
});
