import { describe, expect, it } from 'vitest';
import { buildTile, GROUND_N, MAX_TREES, minRect, pitchedRoof, roofColour } from '../src/sim/detailBuild';
import { CANOPY_PX } from '../src/sim/canopy';

// Santa Cruz z14 tile; metres per degree as the local frame has them.
const base = { x: 2623, y: 6345, osm: null, overture: null, withTrees: true, sx: 89000, sy: 111000, exag: 1 };
const grid = (f: (u: number, v: number) => number) => {
  const g = new Float32Array(GROUND_N * GROUND_N);
  for (let j = 0; j < GROUND_N; j++) for (let i = 0; i < GROUND_N; i++) g[j * GROUND_N + i] = f(i / (GROUND_N - 1), j / (GROUND_N - 1));
  return g;
};

describe('buildTile', () => {
  it('builds nothing from nothing', () => {
    const o = buildTile({ ...base, cover: null, ground: grid(() => 10) });
    expect(o.buildings).toBeNull();
    expect(o.trees).toEqual([]);
  });

  it('places canopy trees on land only, ranked for thinning', () => {
    const cover = new Uint8Array(CANOPY_PX * CANOPY_PX).fill(60);
    // West half sea (below 0.5 m), east half land at 20 m.
    const o = buildTile({ ...base, cover, ground: grid((u) => (u < 0.5 ? -5 : 20)) });
    const all = o.trees.filter((t) => t !== null);
    expect(all.length).toBe(2);
    let n = 0;
    const tileW = (360 / 2 ** 14) * base.sx;
    for (const t of all) {
      const k = t.aRank.length;
      n += k;
      expect(t.aInst.length).toBe(k * 4);
      for (let j = 0; j < k; j++) {
        expect(t.aInst[j * 4]).toBeGreaterThan(tileW * 0.45); // east of the shore
        expect(t.aInst[j * 4 + 1]).toBeGreaterThanOrEqual(0.5);
      }
      expect(t.aRank[0]).toBe(0);
      expect(t.aRank[k - 1]).toBeLessThan(1);
    }
    expect(n).toBeGreaterThan(100);
    expect(n).toBeLessThanOrEqual(MAX_TREES);
  });

  it('places no trees where the ground is unknown', () => {
    const cover = new Uint8Array(CANOPY_PX * CANOPY_PX).fill(60);
    const o = buildTile({ ...base, cover, ground: grid(() => NaN) });
    expect(o.trees).toEqual([]);
  });
});

describe('house roofs', () => {
  // A 20 × 10 m rectangle turned 30°.
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
  const rect = [[-10, -5], [10, -5], [10, 5], [-10, 5], [-10, -5]].map(([x, z]) => ({ x: 50 + x * c - z * s, z: 80 + x * s + z * c }));

  it('finds the rectangle a footprint fills, long side first', () => {
    const r = minRect(rect);
    expect(r.a).toBeCloseTo(10, 6);
    expect(r.b).toBeCloseTo(5, 6);
    expect(r.cx).toBeCloseTo(50, 6);
    expect(r.cz).toBeCloseTo(80, 6);
    expect(Math.abs(r.ux * c + r.uz * s)).toBeCloseTo(1, 6);
  });

  it('pitches the roof from the eaves to a ridge along the long side', () => {
    const r = minRect(rect);
    for (const hip of [true, false]) {
      const { roof, gable } = pitchedRoof(r, 3, 0.5, hip, 0);
      const ys = roof.filter((_, k) => k % 3 === 1);
      expect(Math.min(...ys)).toBeCloseTo(3, 6);
      expect(Math.max(...ys)).toBeCloseTo(3 + 5 * 0.5, 6); // half the width × slope
      expect(roof.length % 9).toBe(0);
      expect(gable.length).toBe(hip ? 0 : 18);
    }
  });

  it('colours a roof from the photo inside its footprint, not the yard round it', () => {
    const w = 64, data = new Uint8ClampedArray(w * w * 4);
    for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
      const roof = i >= 16 && i < 48 && j >= 16 && j < 48;
      data.set(roof ? [180, 60, 40, 255] : [40, 120, 40, 255], (j * w + i) * 4);
    }
    const ring = [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75], [0.25, 0.25]].map(([x, y]) => ({ x, y }));
    const col = roofColour({ data, w, h: w }, ring)!;
    expect(col[0]).toBeGreaterThan(col[1] * 4); // red tile, not green lawn
    expect(roofColour({ data: new Uint8ClampedArray(w * w * 4), w, h: w }, ring)).toBeNull(); // no photo
  });
});
