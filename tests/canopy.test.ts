import { describe, expect, it } from 'vitest';
import { canopySpots, canopyUrl } from '../src/sim/canopy';

describe('canopySpots', () => {
  it('puts trees only on covered pixels, in proportion to cover', () => {
    const size = 4, cover = new Uint8Array(16);
    cover[0] = 100; cover[15] = 50;
    const s = canopySpots(cover, size, 900, 90, 1000);
    const inPx = (i: number, j: number) => s.filter((_, k) => k % 2 === 0 && Math.floor(s[k] * size) === i && Math.floor(s[k + 1] * size) === j).length;
    expect(inPx(0, 0)).toBe(10);
    expect(inPx(3, 3)).toBe(5);
    expect(s.length / 2).toBe(15);
  });
  it('thins to the cap', () => {
    const cover = new Uint8Array(64 * 64).fill(80);
    const n = canopySpots(cover, 64, 900, 30, 5000).length / 2;
    expect(n).toBeLessThanOrEqual(5000);
    expect(n).toBeGreaterThan(4500);
  });
});

describe('canopyUrl', () => {
  it('asks for the tile bbox in web mercator', () => {
    const u = new URL(canopyUrl(0, 0, 1));
    expect(u.searchParams.get('bbox')).toBe('-20037508.34,0.00,0.00,20037508.34');
    expect(u.searchParams.get('size')).toBe('64,64');
  });
});
