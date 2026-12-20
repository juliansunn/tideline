import { describe, expect, it } from 'vitest';
import { localDay, outingsPerDay, schedule, weatherFactor, zoneOffset } from '../src/data/harbourDemand';
import { shipTransits, SHIP_LANES } from '../src/data/shipLanes';
import { along, ferryAt, makePath, marinaTrips, tripAt } from '../src/sim/boats/harbourTraffic';

const out = makePath([-122.0, 36.97, -122.0, 36.96]); // ~1.1 km south
const roam = makePath([-122.0, 36.96, -122.0, 36.93]);

describe('harbour demand', () => {
  it('weekends send more boats out than weekdays', () => {
    expect(outingsPerDay(500, 6)).toBeGreaterThan(2.5 * outingsPerDay(500, 2));
  });
  it('fishing boats leave before dawn, weekend leisure in the morning', () => {
    for (let u = 0.05; u < 1; u += 0.1) {
      const f = schedule('fishing', 3, u, 0.5);
      expect(f.leave).toBeGreaterThanOrEqual(3);
      expect(f.leave).toBeLessThan(10);
      const s = schedule('sail', 6, u, 0.5);
      expect(s.leave).toBeGreaterThanOrEqual(6);
      expect(s.leave + s.hours).toBeLessThanOrEqual(21);
    }
  });
  it('a storm keeps everyone in; a calm day sends everyone', () => {
    const calm = { windMs: 3, rain: 0, hs: 1 }, storm = { windMs: 18, rain: 0.8, hs: 4.8 };
    for (const t of ['sail', 'motor', 'runabout', 'fishing'] as const) {
      expect(weatherFactor(t, calm)).toBeCloseTo(1);
      expect(weatherFactor(t, storm)).toBe(0);
    }
    expect(weatherFactor('fishing', { windMs: 11, rain: 0.3, hs: 2.2 })).toBeGreaterThan(weatherFactor('runabout', { windMs: 11, rain: 0.3, hs: 2.2 }));
  });
  it('reads local time from a zone offset', () => {
    const t = Date.UTC(2026, 11, 19, 17, 30) / 1000; // Sat 09:30 PST
    const off = zoneOffset(t, 9.5);
    expect(off).toBe(-8 * 3600);
    const d = localDay(t, off);
    expect(d.day).toBe(6);
    expect(d.hour).toBeCloseTo(9.5);
  });
});

describe('harbour trips', () => {
  it('a trip leaves down the channel and comes back the same way', () => {
    const trips = marinaTrips(0, 2000, out, [roam], 20000, 6, 0.2);
    expect(trips.length).toBeGreaterThan(100);
    const tr = trips.find((t) => t.type !== 'fishing')!;
    expect(tripAt(tr, tr.t0 - 1)).toBeNull();
    const a = tripAt(tr, tr.t0 + 10)!;
    expect(a.lat).toBeLessThan(36.97);
    expect(Math.abs(a.heading - Math.PI)).toBeLessThan(0.01); // heading south
    const b = { ...tripAt(tr, tr.t1 - 10)! };
    expect(b.lat).toBeGreaterThan(36.965);
    expect(Math.abs(Math.abs(b.heading) % (2 * Math.PI))).toBeLessThan(0.01); // back north
    expect(tripAt(tr, tr.t1 + 1)).toBeNull();
  });
  it('is the same every time (scrubbing the timeline)', () => {
    const a = marinaTrips(3, 400, out, [roam], 20001, 0, 0.2), b = marinaTrips(3, 400, out, [roam], 20001, 0, 0.2);
    expect(a.map((t) => t.t0)).toEqual(b.map((t) => t.t0));
  });
  it('a ferry docks, runs and arrives on schedule', () => {
    const path = makePath([-122.39, 37.79, -122.3, 37.79]);
    const f = { path, d: [0, path.L], times: [600 * 60, 600 * 60, 630 * 60, 630 * 60], mask: 127, len: 40, id: 1 };
    expect(ferryAt(f, 590 * 60 - 1000)).toBeNull();
    expect(ferryAt(f, 598 * 60)!.lon).toBeCloseTo(-122.39, 3);
    expect(ferryAt(f, 615 * 60)!.lon).toBeCloseTo(-122.345, 2);
    expect(ferryAt(f, 631 * 60)!.lon).toBeCloseTo(-122.3, 3);
    expect(ferryAt(f, 640 * 60)).toBeNull();
  });
  it('paths measure in metres', () => {
    const p = makePath([-122.0, 37.0, -122.0, 37.01]);
    expect(p.L).toBeCloseTo(1112, -1);
    expect(along(p, 556, { lon: 0, lat: 0, heading: 0 }).lat).toBeCloseTo(37.005, 4);
  });
});

describe('ship lanes', () => {
  it('a typical day has a handful of ships each way', () => {
    const list = shipTransits('sfbay', 20000).filter((s) => s.t0 >= 0);
    expect(list.length).toBeGreaterThanOrEqual(5);
    expect(list.length).toBeLessThan(20);
    expect(SHIP_LANES.every((l) => l.ll.length % 2 === 0)).toBe(true);
  });
});
