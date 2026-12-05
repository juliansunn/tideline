import { describe, expect, it } from 'vitest';
import { enhance } from '../src/sim/groundPaint';
import { enrich, hull, insetRing, ringArea } from '../src/sim/sports';

describe('enhance', () => {
  it('makes an edge crisper and a dull colour livelier, leaves grey grey', () => {
    const w = 8, h = 1, d = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w; i++) d.set(i < 4 ? [100, 100, 100, 255] : [150, 130, 120, 255], i * 4);
    const before = Uint8ClampedArray.from(d);
    enhance(d, w, h);
    expect(d[3 * 4]).toBeLessThan(before[3 * 4]); // dark side of the edge darker
    expect(d[4 * 4]).toBeGreaterThan(before[4 * 4]); // light side lighter
    expect(d[0]).toBe(100); expect(d[1]).toBe(100); expect(d[2]).toBe(100); // flat grey untouched
    const sat = (o: number, a: Uint8ClampedArray) => Math.max(a[o], a[o + 1], a[o + 2]) - Math.min(a[o], a[o + 1], a[o + 2]);
    expect(sat(7 * 4, d)).toBeGreaterThan(sat(7 * 4, before));
  });
});

describe('sports grounds', () => {
  const sq = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }, { x: 0, y: 0 }];
  it('insets a ring inwards whichever way it winds', () => {
    for (const r of [sq, [...sq].reverse()]) {
      const a = insetRing(r, 5);
      expect(Math.abs(ringArea(a))).toBeCloseTo(90 * 40, 3);
    }
  });
  it('hulls a notched outline', () => {
    const notched = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 20 }, { x: 0, y: 20 }, { x: 0, y: 0 }];
    expect(Math.abs(ringArea(hull(notched)))).toBeCloseTo(50 * 20 - 50, 6);
  });
  it('enriches a dull track towards its red', () => {
    const [r, g, b] = enrich([130, 110, 100], 'track');
    expect(r - g).toBeGreaterThan(40);
    expect(r).toBeGreaterThan(b);
  });
});
