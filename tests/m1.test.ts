import { describe, expect, test } from 'vitest';
import { approxMhhw } from '../src/data/coops';
import { distanceKm, nearest, parseLatLon, snap } from '../src/data/geo';
import { parseMarine, parseWeather } from '../src/data/openmeteo';
import { moonName, moonPhase, tideCycle } from '../src/sim/astro';
import { compass, ft } from '../src/lib/format';
import { parseCoords } from '../src/lib/places';

describe('geo', () => {
  test('distance, snapping and nearest', () => {
    expect(distanceKm(36.95, -122.02, 36.6089, -121.8914)).toBeCloseTo(39.7, 0); // Santa Cruz to Monterey
    expect(snap(36.962)).toBe(36.95);
    expect(snap(-122.024)).toBe(-122);
    const pts = [{ lat: 0, lon: 0, id: 'a' }, { lat: 1, lon: 1, id: 'b' }];
    expect(nearest(pts, 0.9, 0.9)[0].id).toBe('b');
    expect(parseLatLon('91', '0')).toBeNull();
    expect(parseLatLon('36.9', '-122')).toEqual({ lat: 36.9, lon: -122 });
  });
});

describe('Open-Meteo parsing', () => {
  test('marine partitions keep nulls and align with time', () => {
    const m = parseMarine({
      latitude: 36.96, longitude: -122.04,
      hourly: {
        time: [100, 3700], wave_height: [2.5, null], wave_period: [12, null], wave_direction: [280, null],
        swell_wave_height: [2.1, 2], swell_wave_period: [14, 13], swell_wave_direction: [285, 284],
        sea_surface_temperature: [14.5, 14.4],
      },
    });
    expect(m.hourly[0]).toMatchObject({ t: 100, sea: { h: 2.5, p: 12, d: 280 }, swell: { h: 2.1 }, sst: 14.5 });
    expect(m.hourly[1].sea.h).toBeNull();
    expect(m.hourly[0].swell2).toEqual({ h: null, p: null, d: null });
  });

  test('weather converts visibility to km and pairs sunrise with sunset', () => {
    const w = parseWeather({
      timezone: 'America/Los_Angeles',
      hourly: { time: [0], temperature_2m: [12], visibility: [24140], wind_speed_10m: [3], wind_direction_10m: [270] },
      daily: { sunrise: [1000], sunset: [40000] },
    });
    expect(w.hourly[0].visKm).toBeCloseTo(24.14, 2);
    expect(w.sun).toEqual([{ rise: 1000, set: 40000 }]);
    expect(w.tz).toBe('America/Los_Angeles');
  });
});

describe('tides and moon', () => {
  test('approximate MHHW averages each day\'s higher high', () => {
    const day = 86400;
    const turns = [
      { t: 0.2 * day, h: 1.0, kind: 'H' }, { t: 0.7 * day, h: 1.6, kind: 'H' }, { t: 0.5 * day, h: -0.2, kind: 'L' },
      { t: 1.2 * day, h: 1.8, kind: 'H' },
    ];
    expect(approxMhhw(turns)).toBeCloseTo(1.7, 10);
  });

  test('moon phase names and spring/neap', () => {
    const fullMoon = Date.UTC(2026, 10, 24, 14, 53) / 1000; // 24 Nov 2026 full moon
    expect(moonName(moonPhase(fullMoon))).toBe('Full moon');
    expect(tideCycle(0.5)).toBe('spring');
    expect(tideCycle(0.25)).toBe('neap');
    expect(tideCycle(0.12)).toBeNull();
  });
});

describe('formatting and search input', () => {
  test('units and compass', () => {
    expect(ft(1)).toBe('3.3 ft');
    expect(compass(0)).toBe('N');
    expect(compass(281)).toBe('W');
    expect(compass(-10)).toBe('N');
  });
  test('coordinates in the search box', () => {
    expect(parseCoords('36.96, -122.02')).toEqual({ lat: 36.96, lon: -122.02 });
    expect(parseCoords('Santa Cruz')).toBeNull();
  });
});
