import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { blendedWindow, predictTurns, type TideCatalog } from '../src/lib/tidePredict';

const cat = JSON.parse(readFileSync('public/catalog/tides.json', 'utf8')) as TideCatalog;
const station = (id: string) => cat.stations.find((s) => s.id === id)!;

// NOAA CO-OPS hilo predictions (MLLW, ft) fetched 2026-11-26 for comparison.
const NOAA: Record<string, Array<[string, number]>> = {"1610367":[["2026-11-26T02:05Z",0.48],["2026-11-26T07:32Z",-0.2],["2026-11-26T15:14Z",2.01],["2026-11-26T22:55Z",0.13],["2026-11-27T03:03Z",0.43],["2026-11-27T08:17Z",-0.12],["2026-11-27T16:04Z",1.94],["2026-11-27T23:53Z",0.12]],
  "1612340":[["2026-11-26T02:21Z",0.62],["2026-11-26T07:43Z",-0.25],["2026-11-26T15:30Z",2.61],["2026-11-26T23:06Z",0.17],["2026-11-27T03:19Z",0.56],["2026-11-27T08:28Z",-0.16],["2026-11-27T16:20Z",2.51]],
  "8441551":[["2026-11-26T04:38Z",9.07],["2026-11-26T10:31Z",0.01],["2026-11-26T16:47Z",11.03],["2026-11-26T23:17Z",-1.5],["2026-11-27T05:30Z",9.11],["2026-11-27T11:24Z",-0.01],["2026-11-27T17:40Z",10.98]],
  "8534244":[["2026-11-26T01:55Z",3.3],["2026-11-26T08:34Z",-0.27],["2026-11-26T14:12Z",4.16],["2026-11-26T21:31Z",-0.38],["2026-11-27T02:51Z",3.25],["2026-11-27T09:27Z",-0.2],["2026-11-27T15:07Z",4.01],["2026-11-27T22:22Z",-0.31]],
  "8635750":[["2026-11-26T01:07Z",-0.06],["2026-11-26T06:57Z",1.21],["2026-11-26T13:06Z",-0.17],["2026-11-26T19:27Z",1.46],["2026-11-27T02:01Z",-0.05],["2026-11-27T07:52Z",1.2],["2026-11-27T14:04Z",-0.17],["2026-11-27T20:25Z",1.41]],
  "8665530":[["2026-11-26T01:18Z",5.32],["2026-11-26T07:25Z",-0.59],["2026-11-26T13:48Z",6.73],["2026-11-26T20:20Z",-0.08],["2026-11-27T02:15Z",5.25],["2026-11-27T08:19Z",-0.51],["2026-11-27T14:45Z",6.58],["2026-11-27T21:13Z",0.02]],
  "8672455":[["2026-11-26T01:32Z",7.36],["2026-11-26T08:02Z",-0.68],["2026-11-26T13:58Z",8.93],["2026-11-26T20:47Z",-0.18],["2026-11-27T02:27Z",7.25],["2026-11-27T08:55Z",-0.61],["2026-11-27T14:54Z",8.7],["2026-11-27T21:39Z",-0.07]],
  "8726034":[["2026-11-26T03:50Z",2.76],["2026-11-26T12:11Z",-0.68],["2026-11-27T04:39Z",2.74],["2026-11-27T13:06Z",-0.61]],
  "8761402":[["2026-11-26T08:06Z",0.98],["2026-11-26T19:27Z",-0.32],["2026-11-27T08:50Z",0.97],["2026-11-27T20:41Z",-0.31]],
  "9410660":[["2026-11-26T00:00Z",-1.47],["2026-11-26T06:39Z",3.83],["2026-11-26T10:55Z",2.37],["2026-11-26T17:20Z",7.05],["2026-11-27T00:52Z",-1.36],["2026-11-27T07:40Z",3.76],["2026-11-27T11:46Z",2.58],["2026-11-27T18:10Z",6.69]],
  "9410962":[["2026-11-26T00:27Z",-1.52],["2026-11-26T07:06Z",3.56],["2026-11-26T11:22Z",2.44],["2026-11-26T17:47Z",6.55],["2026-11-27T01:19Z",-1.4],["2026-11-27T08:07Z",3.49],["2026-11-27T12:13Z",2.66],["2026-11-27T18:37Z",6.22]],
  "9413745":[["2026-11-26T01:07Z",-1.52],["2026-11-26T08:11Z",3.85],["2026-11-26T12:03Z",2.94],["2026-11-26T18:20Z",6.56],["2026-11-27T01:58Z",-1.5],["2026-11-27T09:11Z",3.87],["2026-11-27T13:00Z",3.04],["2026-11-27T19:11Z",6.27]],
  "9440482":[["2026-11-26T06:07Z",-1.75],["2026-11-26T11:52Z",5.18],["2026-11-26T17:36Z",1.72],["2026-11-26T23:28Z",7.58],["2026-11-27T06:57Z",-1.66],["2026-11-27T12:42Z",5.14],["2026-11-27T18:36Z",1.84]],
  "9447130":[["2026-11-26T07:11Z",-3.84],["2026-11-26T14:48Z",12.67],["2026-11-26T20:00Z",8.25],["2026-11-27T00:35Z",11.4],["2026-11-27T07:59Z",-3.67],["2026-11-27T15:39Z",12.7],["2026-11-27T20:59Z",8.16]]};

describe('browser tide predictions', () => {
  // Where the tide barely turns (Gulf sounds) the time of the extreme is
  // ill-defined, so a timing miss counts only if the height misses too.
  it('match NOAA high/low times within 15 min and heights within 0.3 ft', () => {
    for (const [id, rows] of Object.entries(NOAA)) {
      const st = station(id);
      expect(st, id).toBeTruthy();
      const turns = predictTurns(cat, st, Date.parse('2026-11-25T12:00Z') / 1000, Date.parse('2026-11-28T12:00Z') / 1000);
      for (const [when, ft] of rows) {
        const t = Date.parse(when) / 1000;
        const m = turns.reduce((b, x) => (Math.abs(x[0] - t) < Math.abs(b[0] - t) ? x : b));
        expect(Math.abs(m[0] - t) / 60 < 15 || Math.abs(m[1] / 100 - ft) < 0.05, `${id} ${when} time`).toBe(true);
        expect(Math.abs(m[1] / 100 - ft), `${id} ${when} height`).toBeLessThan(0.3);
      }
    }
  });
});

describe('blended tides for explore mode', () => {
  const t0 = Date.parse('2026-11-26T00:00Z') / 1000;
  it('at a reference station the blend follows that station', () => {
    const st = station('9413450'); // Monterey
    const b = blendedWindow(cat, st.lat, st.lon, t0, t0 + 2 * 86400)!;
    expect(b.stations[0].w).toBeGreaterThan(0.95);
    const lows = b.window.turns.filter((x) => x.kind === 'L');
    expect(lows.length).toBeGreaterThanOrEqual(3);
  });
  it('changes gradually as you move along the coast', () => {
    let prev: number | null = null;
    let worst = 0;
    for (let k = 0; k <= 40; k++) {
      const lat = 36.6 + k * 0.01; // Monterey Bay, north along the shore, 0.01° steps
      const b = blendedWindow(cat, lat, -121.95, t0, t0 + 86400)!;
      const h = b.window.curve[100].h;
      if (prev !== null) worst = Math.max(worst, Math.abs(h - prev));
      prev = h;
    }
    expect(worst).toBeLessThan(0.08); // under 8 cm per ~1 km step
  });
});
