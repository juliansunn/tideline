import { describe, expect, it } from 'vitest';
import type { VectorTile } from '@mapbox/vector-tile';
import { BODIES, CAR_KINDS, carFar, carKind, carNear, MAT, truck } from '../src/sim/carModels';
import { MARK, SURF, surfaceOf } from '../src/sim/roadSurface';
import { trimOf, type TrimInput } from '../src/sim/buildingTrim';

describe('car models', () => {
  it('stand on the road, inside their own length, with finite unit normals', () => {
    for (const [g, L] of [...CAR_KINDS.map((k) => [carNear(k), BODIES[k].L] as const), [carFar(), 2.35] as const, [truck(true), 8.2] as const]) {
      const p = g.getAttribute('position').array, n = g.getAttribute('normal').array;
      expect([...p, ...n].every(Number.isFinite)).toBe(true);
      g.computeBoundingBox();
      expect(Math.abs(g.boundingBox!.min.y)).toBeLessThan(0.02);
      expect(Math.max(-g.boundingBox!.min.z, g.boundingBox!.max.z)).toBeLessThan(L + 0.06);
      for (let i = 0; i < n.length; i += 3) expect(Math.hypot(n[i], n[i + 1], n[i + 2])).toBeCloseTo(1, 1);
      const m = new Set(g.getAttribute('mat').array);
      expect(m.has(MAT.GLASS)).toBe(true);
    }
  });
  it('nothing hangs below the bumpers', () => {
    for (const k of CAR_KINDS) {
      const b = BODIES[k], p = carNear(k).getAttribute('position').array;
      for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i + 2]) > b.L - 0.01) expect(p[i + 1]).toBeGreaterThan(b.sill + 0.09);
    }
  });
  it('every share of traffic gets a body', () => {
    expect(new Set([0, 0.5, 0.8, 0.99].map(carKind))).toEqual(new Set(CAR_KINDS));
  });
});

/** A tile 1000 m across of straight lines. */
const tile = (roads: Array<{ line: Array<[number, number]>; p?: object }>) => ({ layers: { transportation: { extent: 1000, length: roads.length, feature: (i: number) => ({
  type: 2, properties: { class: 'secondary', ...roads[i].p }, loadGeometry: () => [roads[i].line.map(([x, y]) => ({ x, y }))] }) } } }) as unknown as VectorTile;
const lay = (t: VectorTile | null, town = true) => surfaceOf(t, (p) => p, (p) => p, () => 5, (l) => l.map(() => 20), town);

describe('road surface', () => {
  const cross = tile([{ line: [[100, 500], [500, 500], [900, 500]] }, { line: [[500, 100], [500, 500], [500, 900]] }]);
  it('lays nothing without roads', () => {
    expect(lay(null)).toBeNull();
    expect(lay(tile([]))).toBeNull();
  });
  it('measures the gap to a junction, and puts a plain disc on it', () => {
    const r = lay(cross)!;
    let discs = 0;
    for (let v = 0; v < r.aGround.length; v++) {
      const [x, z] = [r.position[2 * v], r.position[2 * v + 1]], surf = r.aKind[4 * v];
      if (surf === SURF.JUNCTION) { discs++; expect(Math.hypot(x - 500, z - 500)).toBeLessThan(r.aRoad[4 * v + 3]); continue; }
      const along = r.aRoad[4 * v + 1];
      expect(r.aRoad[4 * v + 2]).toBeCloseTo(Math.abs(along - 400) - r.aRoad[4 * v + 3] - 0.8, 2);
    }
    expect(discs).toBe(13);
    expect(Math.max(...r.index)).toBeLessThan(r.aGround.length);
  });
  it('a bend is not a junction', () => {
    const r = lay(tile([{ line: [[100, 500], [500, 500]] }, { line: [[500, 500], [500, 900]] }]))!;
    expect([...r.aKind].filter((_, i) => i % 4 === 0)).not.toContain(SURF.JUNCTION);
  });
  it('pavements only in town, never on bridges; bridges carry their own height', () => {
    const kinds = (r: ReturnType<typeof lay>) => new Set([...r!.aKind].filter((_, i) => i % 4 === 0));
    expect(kinds(lay(cross)).has(SURF.PAVEMENT)).toBe(true);
    expect(kinds(lay(cross, false)).has(SURF.PAVEMENT)).toBe(false);
    const b = lay(tile([{ line: [[100, 500], [900, 500]], p: { brunnel: 'bridge' } }]))!;
    expect(kinds(b).has(SURF.PAVEMENT)).toBe(false);
    expect([...b.aGround].every((h) => h === 20)).toBe(true);
    expect(b.aKind[1] & MARK.DECK).toBeTruthy();
  });
});

describe('building trim', () => {
  const box = (w: number, d: number): TrimInput['M'] => [{ x: 0, z: 0 }, { x: w, z: 0 }, { x: w, z: d }, { x: 0, z: d }, { x: 0, z: 0 }];
  const run = (b: Partial<TrimInput>, left = 1e5) => {
    const quads: number[][] = [], budget = { left };
    trimOf({ M: box(24, 14), area: 336, type: 1, material: 0, floor: 3, eaves: 15, ridge: 15, pitched: false, wall: [0.5, 0.5, 0.5], seed: 0.3, ...b }, budget, (q) => quads.push(q));
    return { quads, budget };
  };
  it('is repeatable, whole quads, and close to the building', () => {
    for (let type = 0; type < 6; type++) for (let s = 0; s < 1; s += 0.13) {
      const a = run({ type, seed: s }), all = a.quads.flat();
      expect(run({ type, seed: s }).quads).toEqual(a.quads);
      expect(all.length % 12).toBe(0);
      for (let i = 0; i < all.length; i += 3) {
        expect(all[i]).toBeGreaterThan(-4); expect(all[i]).toBeLessThan(28);
        expect(all[i + 1]).toBeLessThan(20);
      }
      expect(a.budget.left).toBe(1e5 - all.length / 3);
    }
  });
  it('stops when the budget is spent', () => expect(run({}, 0).quads).toEqual([]));
});
