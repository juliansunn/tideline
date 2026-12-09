import { describe, expect, it } from 'vitest';
import { lanesOf } from '../src/sim/cars';

// One straight road east 100 m along z = 50: [n, class, oneway, width, bridge, seed, then x, ground, z per point].
const road = (oneway: number, cls = 3, w = 12) => new Float32Array([2, cls, oneway, w, 0, 0.5, 0, 5, 50, 100, 5, 50]);

describe('lanesOf', () => {
  it('drives on the right of a two-way road, one lane each way', () => {
    const lanes = lanesOf(road(0), false);
    expect(lanes).toHaveLength(2);
    const [east, west] = lanes;
    // Heading east (+x) with z south: the right-hand side is +z.
    expect(east.pts[2]).toBeGreaterThan(50);
    expect(east.pts[0]).toBeLessThan(east.pts[3]);
    expect(west.pts[2]).toBeLessThan(50);
    expect(west.pts[0]).toBeGreaterThan(west.pts[3]);
    expect(east.L).toBeCloseTo(100);
  });
  it('keeps left where traffic does', () => {
    const [east] = lanesOf(road(0), true);
    expect(east.pts[2]).toBeLessThan(50);
  });
  it('spreads a one-way motorway over three lanes across its width', () => {
    const lanes = lanesOf(road(1, 0, 11.5), false);
    expect(lanes).toHaveLength(3);
    const zs = lanes.map((l) => l.pts[2]).sort((a, b) => a - b);
    expect(zs[0]).toBeGreaterThan(50 - 11.5 / 2);
    expect(zs[2]).toBeLessThan(50 + 11.5 / 2);
    expect(zs[1]).toBeCloseTo(50);
  });
  it('fills heights the worker could not sample', () => {
    const a = new Float32Array([3, 4, 1, 6, 0, 0.1, 0, 2, 0, 50, NaN, 0, 100, 4, 0]);
    const [l] = lanesOf(a, false);
    expect(Number.isFinite(l.pts[4])).toBe(true);
  });
});
