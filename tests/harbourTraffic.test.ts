import { describe, expect, it } from 'vitest';
import { demandDay, feedDay, holidayOf, localDay, outingsPerDay, schedule, serviceRuns, weatherFactor, zoneOffset } from '../src/data/harbourDemand';
import { shipTransits, SHIP_LANES } from '../src/data/shipLanes';
import { along, bindSlips, ferryAt, makePath, marinaTrips, tripAt } from '../src/sim/boats/harbourTraffic';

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

describe('holidays and timetables (#95)', () => {
  const dn = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86400000;
  it('names US holidays, observed days and the movable ones', () => {
    expect(holidayOf(dn(2026, 12, 25))).toBe('christmas');
    expect(holidayOf(dn(2026, 7, 3))).toBe('independence:obs'); // the 4th is a Saturday
    expect(holidayOf(dn(2026, 5, 25))).toBe('memorial');
    expect(holidayOf(dn(2026, 9, 7))).toBe('labor');
    expect(holidayOf(dn(2026, 11, 26))).toBe('thanksgiving');
    expect(holidayOf(dn(2026, 11, 27))).toBe('thanksgiving+1');
    expect(holidayOf(dn(2026, 12, 22))).toBeNull();
  });
  it('a holiday sails like a Sunday, but Christmas stays home', () => {
    expect(demandDay(1, 'memorial')).toBe(0);
    expect(demandDay(5, 'christmas')).toBe(5);
    expect(demandDay(3, null)).toBe(3);
  });
  it('calendar_dates: a holiday drops the weekday service and adds the holiday one', () => {
    const xmas = dn(2026, 12, 25); // a Friday
    const weekday = { f: 0, m: 0b0111110, s: dn(2026, 12, 1), e: dn(2027, 1, 31), x: [xmas] };
    const holiday = { f: 0, m: 0, s: 0, e: -1, a: [xmas] };
    expect(serviceRuns(weekday, xmas - 1)).toBe(true);
    expect(serviceRuns(weekday, xmas)).toBe(false);
    expect(serviceRuns(holiday, xmas)).toBe(true);
    expect(serviceRuns(holiday, xmas + 7)).toBe(false);
  });
  it('outside the feed, a day runs the same holiday or the same weekday inside it', () => {
    const r: [number, number] = [dn(2026, 12, 1), dn(2027, 2, 28)];
    expect(feedDay(r, dn(2026, 12, 10))).toBe(dn(2026, 12, 10));
    expect(feedDay(r, dn(2027, 12, 25))).toBe(dn(2026, 12, 25));
    const d = feedDay(r, dn(2027, 6, 9)); // a Wednesday
    expect(d).toBeLessThanOrEqual(r[1]);
    expect((((d + 4) % 7) + 7) % 7).toBe(3);
    expect(holidayOf(d)).toBeNull();
  });
});

describe('outings leave their slips (#94)', () => {
  const marina = { c: [-122.0, 36.97] as [number, number], slips: 400, out };
  const slip = (i: number, type: 'sail' | 'motor' | 'runabout' | 'fishing', swing = false) =>
    ({ lon: -122.0 + (i % 20) * 0.0001, lat: 36.9705 + Math.floor(i / 20) * 0.0001, heading: 0, length: 10, type, seed: 1000 + i, swing });
  it('binds outings to nearby slips of their type, one each, and backs out', () => {
    const trips = marinaTrips(0, 2000, out, [roam], 20000, 6, 0);
    const slips = Array.from({ length: 300 }, (_, i) => slip(i, i % 2 ? 'sail' : 'motor'));
    bindSlips(trips, [marina], slips, 20000, new Map());
    const bound = trips.filter((t) => t.slip !== undefined);
    expect(bound.length).toBe(Math.min(trips.length, 300));
    expect(new Set(bound.map((t) => t.slip)).size).toBe(bound.length);
    const sail = bound.find((t) => t.type === 'sail')!;
    expect(sail.model).toBe('sail');
    // Leaves from the slip, comes back to it.
    const a = tripAt(sail, sail.t0 + 0.01)!, s = slips.find((q) => q.seed === sail.slip)!;
    expect(Math.hypot(a.lon - s.lon, a.lat - s.lat)).toBeLessThan(1e-4);
    const b = tripAt(sail, sail.t1)!;
    expect(Math.hypot(b.lon - s.lon, b.lat - s.lat)).toBeLessThan(1e-4);
  });
  it('keeps a binding while its slip stays loaded; slips far off are not taken', () => {
    const trips = marinaTrips(0, 400, out, [roam], 20000, 6, 0);
    const slips = Array.from({ length: 60 }, (_, i) => slip(i, 'sail'));
    const prev = new Map<number, number>();
    bindSlips(trips, [marina], slips, 20000, prev);
    const before = new Map(prev);
    bindSlips(trips, [marina], [...slips, ...Array.from({ length: 60 }, (_, i) => slip(100 + i, 'sail'))], 20000, prev);
    for (const [id, seed] of before) expect(prev.get(id)).toBe(seed);
    const far = trips.map((t) => ({ ...t }));
    bindSlips(far, [marina], [{ ...slip(0, 'sail'), lat: 37.2 }], 20000, new Map());
    expect(far.every((t) => t.slip === undefined)).toBe(true);
  });
});
