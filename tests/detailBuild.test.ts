import { PbfWriter } from 'pbf';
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

  it('shares wall corners within each face and keeps roof triangles separate', () => {
    const tile = new PbfWriter();
    tile.writeMessage(3, (_, layer) => {
      layer.writeVarintField(15, 2);
      layer.writeStringField(1, 'building');
      layer.writeMessage(2, (_, feature) => {
        feature.writeVarintField(3, 3); // polygon
        // Move to (100,100), then right, down, left by 100 and close.
        feature.writePackedVarint(4, [9, 200, 200, 26, 200, 0, 0, 200, 199, 0, 15]);
      }, null);
    }, null);
    const input = { ...base, osm: tile.finish().slice().buffer, ground: grid(() => 10), cover: null };
    const b = buildTile({ ...input, roofDetail: false }).buildings!;
    expect(b.index.length).toBe(30);
    expect(b.position.length / 3).toBe(22);
    for (let wall = 0; wall < 4; wall++) {
      const v = wall * 4;
      expect([...b.index.slice(wall * 6, wall * 6 + 6)]).toEqual([v, v + 1, v + 2, v, v + 2, v + 3]);
      expect(b.normal.slice(3 * v, 3 * v + 3)).toEqual(b.normal.slice(3 * v + 9, 3 * v + 12));
    }
    expect([...b.index.slice(24)]).toEqual([16, 17, 18, 19, 20, 21]);
    expect([...b.facade.slice(32)].every(x => x === -1 / b.q[1])).toBe(true);

    const detailed = buildTile(input).buildings!;
    // The two sides of the parapet follow the roof triangles, then its cap
    // uses independent triangles. A rooftop unit starts with another quad.
    expect([...detailed.index.slice(30, 36)]).toEqual([22, 23, 24, 22, 24, 25]);
    expect([...detailed.index.slice(78, 84)]).toEqual([54, 55, 56, 57, 58, 59]);
    expect([...detailed.index.slice(102, 108)]).toEqual([78, 79, 80, 78, 80, 81]);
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

it('resettles the deck, cars and collisions together when terrain drops under the approaches', () => {
  const tile = new PbfWriter();
  tile.writeMessage(3, (_, layer) => {
    layer.writeVarintField(15, 2);
    layer.writeStringField(1, 'transportation');
    layer.writeStringField(3, 'class');
    layer.writeStringField(3, 'brunnel');
    for (const value of ['tertiary', 'bridge']) layer.writeMessage(4, (_, msg) => msg.writeStringField(1, value), null);
    layer.writeMessage(2, (_, feature) => {
      feature.writeVarintField(3, 2);
      feature.writePackedVarint(2, [0, 0, 1, 1]);
      feature.writePackedVarint(4, [9, 2000, 2000, 18, 80, 0, 80, 0]);
    }, null);
  }, null);
  const input = { ...base, osm: tile.finish().slice().buffer, cover: null, ground: grid(() => 80) };
  const coarse = buildTile(input);
  expect(coarse.roads![9]).toBeCloseTo(80.3);
  // The approaches are at 5 m, with a channel between them.
  const samples = coarse.bridgeSamples.map(({ u, v }) => ({ u, v, h: u === 1040 / 4096 ? -2 : 5 }));
  const refined = buildTile({ ...input, bridgeSamples: samples });
  expect(refined.buildings!.aGround[0]).toBeCloseTo(5.3);
  expect(refined.roads![12]).toBeCloseTo(5.3);
  expect(refined.solids!.rec[2]).toBeCloseTo(5.3);
});
