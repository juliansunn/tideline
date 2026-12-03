import { afterEach, describe, expect, test, vi } from 'vitest';
import { parseNdbc } from '../src/data/ndbc';
import { FetchError } from '../src/data/net';
import { curveFromTurns, heightBetweenTurns, parsePredictions, tideWindow } from '../src/data/tides';

afterEach(() => vi.unstubAllGlobals());

describe('NOAA tides', () => {
  test('parses rows, sorts them and keeps high/low kinds', () => {
    const rows = parsePredictions({
      predictions: [
        { t: '2026-11-25 06:00', v: '1.5', type: 'H' },
        { t: '2026-11-25 00:00', v: '0.2', type: 'L' },
      ],
    });
    expect(rows).toEqual([
      { t: Date.UTC(2026, 10, 25, 0) / 1000, h: 0.2, kind: 'L' },
      { t: Date.UTC(2026, 10, 25, 6) / 1000, h: 1.5, kind: 'H' },
    ]);
  });

  test('NOAA error bodies raise FetchError', () => {
    expect(() => parsePredictions({ error: { message: 'No Predictions data was found' } })).toThrow(FetchError);
  });

  test('half-cosine between turns', () => {
    const turns = [{ t: 0, h: 0, kind: 'L' as const }, { t: 600, h: 2, kind: 'H' as const }];
    expect(heightBetweenTurns(turns, 300)).toBeCloseTo(1, 10);
    expect(heightBetweenTurns(turns, 150)).toBeCloseTo(1 - Math.SQRT1_2, 10);
    expect(curveFromTurns(turns).map((p) => p.t)).toEqual([0, 360]);
  });

  test('subordinate station falls back to the cosine curve', async () => {
    const now = new Date(Date.UTC(2026, 10, 25, 12));
    const fmt = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ');
    const hilo = Array.from({ length: 24 }, (_, i) => ({
      t: fmt(new Date(now.getTime() + (i - 10) * 6.2 * 3600e3)),
      v: String(i % 2 ? 1.6 : 0.1),
      type: i % 2 ? 'H' : 'L',
    }));
    vi.stubGlobal('fetch', async (url: string) => {
      const body = url.includes('interval=hilo')
        ? { predictions: hilo }
        : { error: { message: 'No Predictions data was found. Please make sure the Datum input is valid.' } };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const w = await tideWindow('9413745', now);
    expect(w.method).toMatch(/cosine/);
    expect(w.curve.length).toBeGreaterThan(100);
    expect(w.curve.every((p) => p.t >= w.start - 3600 && p.t <= w.end + 3600)).toBe(true);
  });
});

describe('NDBC buoys', () => {
  const file = [
    '#YY  MM DD hh mm WDIR WSPD GST  WVHT   DPD   APD MWD   PRES  ATMP  WTMP  DEWP  VIS PTDY  TIDE',
    '#yr  mo dy hr mn degT m/s  m/s     m   sec   sec degT   hPa  degC  degC  degC  nmi  hPa    ft',
    '2026 11 25 18 40 300  5.0  7.0    MM    MM    MM  MM 1016.0  13.0  14.1   MM   MM   MM    MM',
    '2026 11 25 18 10 290  4.0  6.0   1.8    14   9.1 285 1016.1  13.1  14.2   MM   MM   MM    MM',
  ].join('\n');

  test('skips rows without waves and reads the latest wave row', () => {
    expect(parseNdbc(file)).toEqual({
      observed: Date.UTC(2026, 10, 25, 18, 10) / 1000,
      hs: 1.8,
      period: 14,
      direction: 285,
      water_temp_c: 14.2,
      wind_speed: 4,
      wind_dir: 290,
    });
  });

  test('rejects files without a header', () => {
    expect(() => parseNdbc('<html>oops</html>')).toThrow(FetchError);
  });
});
