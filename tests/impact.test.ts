import { describe, expect, it } from 'vitest';
import { breakingHeight, exposure, h0FromBreaking, openness, readSurf, surfHeight } from '../src/data/impact';
import { daylightLow, runupFt, surfRange, type SurfData } from '../src/lib/impactMap';
import type { Turn } from '../src/lib/tidePredict';

const open = new Array(16).fill(600);
// A south-facing beach: land from WNW round to E (Santa Cruz-like).
const southFacing = [1, 1, 1, 1, 1, 21, 30, 42, 600, 600, 600, 600, 1, 1, 1, 1];

describe('coast impact model', () => {
  it('h0FromBreaking inverts breakingHeight', () => {
    for (const [h, t] of [[1, 8], [2.5, 14], [6, 18]]) expect(h0FromBreaking(breakingHeight(h, t), t)).toBeCloseTo(h, 6);
    expect(h0FromBreaking(0, 10)).toBe(0);
  });

  it('local runup is higher where the surf is bigger', () => {
    // Two coast samples on one wave node: 2 ft and 8 ft surf, 14 s.
    const s = { header: { t0: 0, step: 10800, steps: 1, points: 2, nodes: 1, generated: 0, failedNodes: 0 },
      heights: Uint8Array.from([6, 24]), node: Uint16Array.from([0, 0]), period: Uint8Array.from([14]), dir: Uint8Array.from([140]) } as unknown as SurfData;
    const small = runupFt(s, 0, 0), big = runupFt(s, 0, 1);
    expect(small).toBeGreaterThan(0);
    expect(big).toBeGreaterThan(small * 1.5);
    expect(big).toBeLessThan(20);
  });

  it('openness runs from blocked to open ocean', () => {
    expect(openness(1)).toBe(0);
    expect(openness(600)).toBe(1);
    expect(openness(46)).toBeGreaterThan(0.4);
    expect(openness(46)).toBeLessThan(0.8);
  });

  it('exposure follows the open directions', () => {
    expect(exposure(open, 270)).toBeCloseTo(1, 5);
    expect(exposure(southFacing, 200)).toBeGreaterThan(0.8);
    expect(exposure(southFacing, 0)).toBe(0);
    expect(exposure(southFacing, 300)).toBeLessThan(0.3);
  });

  it('Komar-Gaughan breaking height grows with period', () => {
    expect(breakingHeight(2, 8)).toBeCloseTo(0.39 * 9.81 ** 0.2 * (8 * 4) ** 0.4, 6);
    expect(breakingHeight(2, 16)).toBeGreaterThan(breakingHeight(2, 8));
    expect(breakingHeight(0, 10)).toBe(0);
  });

  it('surf is big on an exposed shore and small when the swell is blocked', () => {
    const swell = [{ h: 2.5, p: 14, d: 290 }];
    const exposed = surfHeight({ normal: 270, fetch: open }, swell);
    const sheltered = surfHeight({ normal: 180, fetch: southFacing }, swell);
    expect(exposed).toBeGreaterThan(2.5);
    expect(sheltered).toBeLessThan(exposed * 0.5);
    expect(sheltered).toBeGreaterThan(0); // some energy wraps in
    expect(surfHeight({ normal: 270, fetch: open }, [{ h: null, p: null, d: null }])).toBe(0);
  });

  it('packs and reads the binary surf forecast', () => {
    const header = { t0: 1000, step: 10800, steps: 2, points: 3, nodes: 1, generated: 1000, failedNodes: 0 };
    const hj = new TextEncoder().encode(JSON.stringify(header));
    const pad = (4 - ((4 + hj.length) % 4)) % 4;
    const buf = new Uint8Array(4 + hj.length + pad + 6 + 6 + 2 + 2);
    new DataView(buf.buffer).setUint32(0, hj.length + pad, true);
    buf.set(hj, 4);
    buf.fill(32, 4 + hj.length, 4 + hj.length + pad);
    let o = 4 + hj.length + pad;
    buf.set([10, 20, 255, 11, 21, 255], o);
    o += 6;
    buf.set(new Uint8Array(new Uint16Array([0, 0, 0]).buffer), o);
    o += 6;
    buf.set([12, 13], o);
    buf.set([135, 140], o + 2);
    const s = readSurf(buf.buffer);
    expect(s.header.points).toBe(3);
    expect(Array.from(s.heights)).toEqual([10, 20, 255, 11, 21, 255]);
    expect(Array.from(s.period)).toEqual([12, 13]);
    expect(Array.from(s.dir)).toEqual([135, 140]);
  });

  it('labels surf like a surf report', () => {
    expect(surfRange(-1)).toBe('No data');
    expect(surfRange(0.5)).toBe('Flat');
    expect(surfRange(5)).toBe('4–6 ft');
  });
});

describe('daylight low tide', () => {
  // Santa Cruz, 26 Nov 2026 (UTC): the -1.5 ft low comes after sunset.
  const turns: Turn[] = [
    [Date.UTC(2026, 10, 26, 8, 11) / 1000, 385, 1],
    [Date.UTC(2026, 10, 26, 12, 3) / 1000, 294, 0],
    [Date.UTC(2026, 10, 26, 18, 20) / 1000, 656, 1],
    [Date.UTC(2026, 10, 27, 1, 58) / 1000, -150, 0],
    [Date.UTC(2026, 10, 27, 9, 11) / 1000, 387, 1],
  ];
  it('finds the lowest water while it is light, and the low in the dark', () => {
    const noon = Date.UTC(2026, 10, 26, 20) / 1000;
    const d = daylightLow(turns, noon, 36.96, -122.02);
    expect(d).not.toBeNull();
    // falls toward the evening low; lowest light is around sunset, above the low itself
    expect(d!.ft).toBeLessThan(2.5);
    expect(d!.ft).toBeGreaterThan(-1.5);
    expect(d!.low?.[1]).toBe(-150);
  });
});
