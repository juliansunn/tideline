import { describe, expect, it } from 'vitest';
import { junctionsOf, lanesOf, step } from '../src/sim/cars';

// One straight road east 100 m along z = 50: [n, class, oneway, width, bridge, seed, lanes, busy, then x, ground, z per point].
const road = (oneway: number, cls = 3, w = 12, lanes = 0) => new Float32Array([2, cls, oneway, w, 0, 0.5, lanes, 1, 0, 5, 50, 100, 5, 50]);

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
  it('drives an undivided highway out of town one lane each way', () => {
    expect(lanesOf(road(0, 1, 17), false)).toHaveLength(4); // the class's usual: 2 each way
    expect(lanesOf(road(0, 1, 17, 1), false)).toHaveLength(2);
  });
  it('fills heights the worker could not sample', () => {
    const a = new Float32Array([3, 4, 1, 6, 0, 0.1, 0, 1, 0, 2, 0, 50, NaN, 0, 100, 4, 0]);
    const [l] = lanesOf(a, false);
    expect(Number.isFinite(l.pts[4])).toBe(true);
  });
});

// Two roads crossing at (100, 100): one east-west, one north-south, each through the shared point.
const cross = (a: number, b: number) =>
  new Float32Array([3, a, 0, 12, 0, 0.2, 0, 1, 0, 0, 100, 100, 0, 100, 200, 0, 100, 3, b, 0, 12, 0, 0.7, 0, 1, 100, 0, 0, 100, 0, 100, 100, 0, 200]);

describe('junctions', () => {
  it('finds where roads cross', () => {
    const j = junctionsOf(cross(2, 3));
    expect(j.size).toBe(1);
    expect([...j.values()][0].signals).toBe(true);
  });
  it('puts lights on both main roads where they cross, in opposite phases', () => {
    const lanes = lanesOf(cross(2, 3), false);
    const into = lanes.filter((l) => l.stops.length);
    expect(into).toHaveLength(6); // primary: 2 lanes each way; secondary: 1
    expect(into.every((l) => l.stops[0].kind === 'signal')).toBe(true);
    expect(new Set(into.map((l) => l.stops[0].phase)).size).toBe(2);
    expect(into[0].stops[0].s).toBeLessThan(100);
  });
  it('gives the main road priority over a side street, which stops', () => {
    const lanes = lanesOf(cross(2, 5), false);
    expect(lanes.filter((l) => l.cls === 2).every((l) => !l.stops.length)).toBe(true);
    const side = lanes.filter((l) => l.cls === 5 && l.stops.length);
    expect(side.length).toBe(2);
    expect(side.every((l) => l.stops[0].kind === 'stop')).toBe(true);
  });
  it('uses mapped lights where known, and none where the map has none', () => {
    // Primary × secondary: guessed lights. Mapped with no light there: none.
    expect([...junctionsOf(cross(2, 3), []).values()][0].signals).toBe(false);
    // Side streets meeting: a mapped light 12 m off the centre is the junction's.
    const lanes = lanesOf(cross(5, 5), false, [{ x: 112, z: 100, kind: 'signal', all: false }]);
    const into = lanes.filter((l) => l.stops.length);
    expect(into).toHaveLength(4);
    expect(into.every((l) => l.stops[0].kind === 'signal')).toBe(true);
  });
  it('stops the leg with a mapped stop sign; mapped side streets otherwise flow', () => {
    // A stop sign on the north-south road 10 m north of the junction.
    const lanes = lanesOf(cross(5, 5), false, [{ x: 100, z: 90, kind: 'stop', all: false }]);
    const ns = lanes.filter((l) => l.pts[0] > 50 && l.pts[0] < 150 && l.stops.length);
    expect(ns).toHaveLength(1);
    expect(ns[0].pts[2]).toBe(0); // Only the approach from the north.
    expect(lanes.filter(l => l.stops.length)).toHaveLength(1);
    expect(lanes.filter((l) => l.pts[2] > 50 && l.pts[2] < 150 && l.pts[0] < 1 && l.stops.length)).toHaveLength(0);
    // Mapped, nothing there: no all-way stop guessed.
    expect(lanesOf(cross(5, 5), false, []).some((l) => l.stops.length)).toBe(false);
  });
  it('an all-way stop stops everyone', () => {
    const lanes = lanesOf(cross(5, 5), false, [{ x: 105, z: 104, kind: 'stop', all: true }]);
    expect(lanes.filter((l) => l.stops.length)).toHaveLength(4);
  });
  it('no stops along a freeway', () => {
    const lanes = lanesOf(cross(0, 6), false);
    expect(lanes.filter((l) => l.cls === 0).every((l) => !l.stops.length)).toBe(true);
  });
});

describe('driving', () => {
  it('waits at a red light, then goes on green', () => {
    const [l] = lanesOf(cross(2, 3), false).filter((x) => x.stops.length);
    const st = l.stops[0];
    l.v = 14;
    l.cars = [{ s: 20, v: 14, h: 0.9, done: -1, wait: 0, brake: false }];
    // Red for this approach from the start of its red to well before it ends.
    const redAt = (GREEN_END: number) => (GREEN_END - st.offset - st.phase * 30 + 600) % 60;
    let T = redAt(29.5);
    for (let i = 0; i < 200; i++) { step(l, 0.05, T); T += 0.05; }
    const c = l.cars[0];
    expect(c.v).toBeLessThan(0.3);
    expect(c.s).toBeLessThan(st.s);
    expect(c.s).toBeGreaterThan(st.s - 8);
    for (let i = 0; i < 600; i++) { step(l, 0.05, T); T += 0.05; }
    expect(l.cars[0].s + (l.cars[0].s < c.s ? l.L : 0)).toBeGreaterThan(st.s);
  });
  it('stops at a stop sign, then pulls away', () => {
    const side = lanesOf(cross(2, 5), false).find((l) => l.cls === 5 && l.stops.length)!;
    side.v = 9;
    side.cars = [{ s: 10, v: 9, h: 0.9, done: -1, wait: 0, brake: false }];
    let minV = 9, T = 0;
    for (let i = 0; i < 400; i++) { step(side, 0.05, T); T += 0.05; if (side.cars[0].s < side.stops[0].s + 1) minV = Math.min(minV, side.cars[0].v); }
    expect(minV).toBeLessThan(0.4);
    expect(side.cars[0].done).toBe(side.stops[0].s);
  });
});
