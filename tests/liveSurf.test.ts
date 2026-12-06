import { describe, expect, it } from 'vitest';
import { parseNdbcWind, parseSpec } from '../src/data/ndbc';
import { nwsWind } from '../src/data/wind';
import { blendWind, CLEAR } from '../src/sim/sky';
import { blendBuoy } from '../src/sim/waves';

const SPEC = `#YY  MM DD hh mm WVHT  SwH  SwP  WWH  WWP SwD WWD  STEEPNESS  APD MWD
#yr  mo dy hr mn    m    m  sec    m  sec  -  degT     -      sec degT
2026 12 06 15 30  2.1  1.7 14.3  1.2  9.5 WNW  NW      SWELL  8.6 288
2026 12 06 15 00  2.2  1.7 14.3  1.4  9.5 WNW WNW      SWELL  8.5 288`;

const TXT = `#YY  MM DD hh mm WDIR WSPD GST  WVHT   DPD   APD MWD   PRES  ATMP  WTMP  DEWP  VIS PTDY  TIDE
#yr  mo dy hr mn degT m/s  m/s     m   sec   sec degT   hPa  degC  degC  degC  nmi  hPa    ft
2026 12 06 15 00  MM   MM   MM   2.2    14   8.5 288     MM  10.8  18.6    MM   MM   MM    MM
2026 12 06 14 50  80  4.0  6.0   3.6    15   9.7 289 1020.0  13.7  19.1  10.6   MM   MM    MM`;

describe('buoy files', () => {
  it('reads swell and wind sea apart from the spectral summary', () => {
    const s = parseSpec(SPEC)!;
    expect(s.observed).toBe(Date.UTC(2026, 11, 6, 15, 30) / 1000);
    expect(s.swell).toEqual({ h: 1.7, period: 14.3, from: 292.5 });
    expect(s.wind_sea).toEqual({ h: 1.2, period: 9.5, from: 315 });
  });
  it('takes wind from the latest row that has it', () => {
    expect(parseNdbcWind(TXT)).toEqual({ observed: Date.UTC(2026, 11, 6, 14, 50) / 1000, ms: 4, from: 80 });
  });
  it('reads NWS wind in km/h, calm with no direction', () => {
    const o = (v: number | null, unitCode = 'wmoUnit:km_h-1') => ({ properties: { timestamp: '2026-12-06T15:00:00+00:00', windSpeed: { value: v, unitCode }, windDirection: { value: 300 } } });
    expect(nwsWind(o(36))!.ms).toBeCloseTo(10);
    expect(nwsWind(o(0))!.from).toBeNull();
    expect(nwsWind(o(null))).toBeNull();
  });
});

describe('live into forecast', () => {
  const fc = [{ h: 3, period: 16, from: 300 }, { h: 1, period: 12, from: 200 }, { h: 0.5, period: 6, from: 280 }];
  const sw = { h: 1.7, period: 14, from: 290 }, ws = { h: 1.2, period: 9, from: 300 };
  it('is the buoy at its own time', () => {
    const [a, b, c] = blendBuoy(fc, sw, ws, 1000, 1000);
    expect(a).toEqual(sw);
    expect(b).toBeNull(); // the buoy's swell already holds all swell
    expect(c).toEqual(ws);
  });
  it('is the forecast a day away', () => {
    const [a, b] = blendBuoy(fc, sw, ws, 0, 86400);
    expect(a!.h).toBeCloseTo(3, 2);
    expect(b!.h).toBeCloseTo(1, 2);
  });
  it('turns directions the short way round', () => {
    const [a] = blendBuoy([{ h: 1, period: 10, from: 350 }, null, null], { h: 1, period: 10, from: 10 }, null, 0, 3 * 3600 * Math.LN2);
    expect(a!.from).toBeCloseTo(0, 0);
  });
  it('blends measured wind the same way', () => {
    const w = blendWind({ ...CLEAR, windMs: 8, windFrom: 300 }, { ms: 2, from: null, observed: 0 }, 0);
    expect(w.windMs).toBe(2);
    expect(w.windFrom).toBe(300);
    expect(blendWind(CLEAR, { ms: 20, from: 90, observed: 0 }, 86400).windMs).toBeCloseTo(CLEAR.windMs, 2);
  });
});
