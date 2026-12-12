import { describe, expect, it } from 'vitest';
import { tourStops } from '../src/sim/areaBuild';
import { areaBox } from '../src/lib/areas';

describe('area build', () => {
  it('tours high first, then a serpentine grid inside the area', () => {
    const s = tourStops(36.97, -122.03, 8);
    expect(s[0].distance).toBeGreaterThan(s[1].distance);
    const near = s.slice(2);
    expect(near).toHaveLength(16);
    const [w, so, e, n] = areaBox({ lat: 36.97, lon: -122.03, sizeKm: 8 });
    for (const p of near) {
      expect(p.lon).toBeGreaterThan(w); expect(p.lon).toBeLessThan(e);
      expect(p.lat).toBeGreaterThan(so); expect(p.lat).toBeLessThan(n);
    }
    // serpentine: consecutive stops are neighbours (≤ one step apart)
    for (let i = 1; i < near.length; i++) {
      const dkm = Math.hypot((near[i].lat - near[i - 1].lat) * 111.32, (near[i].lon - near[i - 1].lon) * 111.32 * Math.cos(0.645));
      expect(dkm).toBeLessThan(2.1);
    }
  });
  it('area box is the size asked for', () => {
    const [w, s, e, n] = areaBox({ lat: 36.97, lon: -122.03, sizeKm: 4 });
    expect((n - s) * 111.32).toBeCloseTo(4, 3);
    expect((e - w) * 111.32 * Math.cos((36.97 * Math.PI) / 180)).toBeCloseTo(4, 3);
  });
});
