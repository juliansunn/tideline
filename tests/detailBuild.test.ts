import { describe, expect, it } from 'vitest';
import { buildTile, GROUND_N, MAX_TREES } from '../src/sim/detailBuild';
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
