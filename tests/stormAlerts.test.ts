import { describe, expect, it } from 'vitest';
import { probePoints, simplifyRing, stormRank, surgeFeet, toStormAlert } from '../src/data/coastAlerts';

describe('storm alerts (#72)', () => {
  it('reads the forecast surge from NWS text', () => {
    expect(surgeFeet('* WHAT...Life-threatening storm surge.\n- Peak Storm Surge Inundation: The potential for 4 to 7 feet above ground somewhere within surge prone areas.')).toBe(7);
    expect(surgeFeet('Storm surge could raise water levels by as much as 3 to 5 ft above ground level.')).toBe(5);
    expect(surgeFeet('Peak storm surge inundation of up to 2 feet above ground.')).toBe(2);
    // Seas and waves are not surge.
    expect(surgeFeet('Storm surge possible. Seas 12 to 18 feet.')).toBeNull();
    expect(surgeFeet('Gale force winds 35 kt, seas 10 to 14 ft.')).toBeNull();
    expect(surgeFeet('')).toBeNull();
  });

  it('ranks surge and hurricanes above gales', () => {
    expect(stormRank('Storm Surge Warning')).toBeGreaterThan(stormRank('Tropical Storm Warning'));
    expect(stormRank('Hurricane Warning')).toBeGreaterThan(stormRank('Hurricane Watch'));
    expect(stormRank('Storm Warning')).toBeGreaterThan(stormRank('Gale Warning'));
    expect(stormRank('Gale Warning')).toBeGreaterThan(stormRank('Gale Watch'));
  });

  it('simplifies rings and caps their size', () => {
    const ring = Array.from({ length: 2001 }, (_, i) => [Math.cos((i / 2000) * 2 * Math.PI), Math.sin((i / 2000) * 2 * Math.PI) + (i % 2) * 1e-5]);
    const s = simplifyRing(ring, 0.001, 300);
    expect(s.length).toBeLessThanOrEqual(300);
    expect(s.length).toBeGreaterThan(20);
    expect(s[0]).toEqual(ring[0]);
    expect(s.at(-1)).toEqual(ring.at(-1));
  });

  it('probes a 3x3 ring around the view', () => {
    const p = probePoints(37.8, -122.4, 11.13);
    expect(p).toHaveLength(9);
    expect(p[4]).toEqual([37.8, -122.4]);
    expect(p[0][0]).toBeCloseTo(37.7, 3);
  });

  it('builds an alert from zone shapes when it has no polygon', async () => {
    const square = { type: 'Polygon', coordinates: [[[-122.6, 37.6], [-122.3, 37.6], [-122.3, 37.9], [-122.6, 37.9], [-122.6, 37.6]]] };
    const a = await toStormAlert({
      id: 'https://api.weather.gov/alerts/x', geometry: null,
      properties: { event: 'Storm Surge Warning', headline: 'Storm Surge Warning issued', ends: '2026-12-20T12:00:00Z', expires: null,
        description: 'Peak Storm Surge Inundation: The potential for 2 to 4 feet above ground.', affectedZones: ['z1'] },
    }, async () => square);
    expect(a).not.toBeNull();
    expect(a!.surgeFt).toBe(4);
    expect(a!.bbox).toEqual([-122.6, 37.6, -122.3, 37.9]);
    expect(a!.rings[0].length).toBeGreaterThanOrEqual(4);
    expect(await toStormAlert({ id: 'y', geometry: null, properties: { event: 'Gale Warning', headline: null, ends: null, expires: null } }, async () => null)).toBeNull();
  });
});
