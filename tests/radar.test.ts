import { describe, expect, it } from 'vitest';
import { RadarFeed, RequestGate, RADAR_BACKOFF_S, RADAR_GAP_S, RADAR_STEP_S, colourToDbz, dbzToRain, decodeRadar, radarReach, radarSpread, radarUrl, type RadarFrame } from '../src/data/radar';
import { packGrid } from '../src/data/weatherGrid';
import { FIELD_N, composeField, fieldCells, fieldScratch, frameAt, radarWeight, sampleField, sampleFrame, type FieldCell } from '../src/sim/weatherField';

const pt = (low: number, rain: number) => ({ hourly: { time: [0, 3600], cloud_cover_low: [low, low], cloud_cover_mid: [20, 20], cloud_cover_high: [50, 50], precipitation: [rain, rain] } });
// A grid off the Washington coast (in reach of the Langley Hill radar), raining 2 mm/h all over.
const grid = () => packGrid(46.5, -124.5, Array.from({ length: 25 }, () => pt(70, 2)));
const box = { lon0: -124.5, lat0: 46.5, lon1: -123.5, lat1: 47.5 };

function radarFrame(m: number, rainAt: (x: number, y: number) => number, cover = 1): RadarFrame {
  const rain = new Float32Array(m * m), c = new Float32Array(m * m).fill(cover);
  for (let y = 0; y < m; y++) for (let x = 0; x < m; x++) rain[y * m + x] = rainAt(x, y);
  return { ...box, w: m, h: m, time: 1000, rain, cover: c };
}

describe('radar decode', () => {
  it('reads the N0Q palette as dBZ, and Z-R as rain', () => {
    expect(colourToDbz(0, 0, 0)).toBeNaN();
    expect(colourToDbz(1, 2, 3)).toBeNaN();
    expect(colourToDbz(148, 155, 181)).toBe(0); // index 64
    expect(colourToDbz(255, 143, 0)).toBe(48); // index 160
    expect(dbzToRain(5)).toBe(0);
    expect(dbzToRain(30)).toBeGreaterThan(2);
    expect(dbzToRain(30)).toBeLessThan(4);
    expect(dbzToRain(70)).toBeCloseTo(dbzToRain(53));
  });
  it('knows where radar reaches', () => {
    expect(radarReach(47, -124)).toBe(1); // Washington coast
    expect(radarReach(51.5, -0.1)).toBe(0); // London
    expect(radarReach(21.3, -157.8)).toBe(0); // Honolulu: outside the lower-48 composite
    expect(radarReach(38, -135)).toBe(0); // far offshore
  });
  it('flips rows to the south-first order and drops no-echo pixels', () => {
    const w = 2, h = 2, px = new Uint8ClampedArray(w * h * 4);
    px.set([255, 143, 0, 255], 0); // north-west pixel: 48 dBZ
    const f = decodeRadar(px, w, h, box, 0);
    expect(f.rain[2]).toBeCloseTo(dbzToRain(48)); // row 1 (north), x 0
    expect(f.rain[0]).toBe(0);
    expect(f.cover[0]).toBe(1);
  });
  it('asks for pixels centred on the samples, at a fixed time', () => {
    const u = new URL(radarUrl(box, 3, 3, Date.UTC(2026, 11, 19, 21, 20) / 1000));
    expect(u.searchParams.get('BBOX')).toBe('-124.7500,46.2500,-123.2500,47.7500');
    expect(u.searchParams.get('TIME')).toBe('2026-12-19T21:20:00Z');
  });
});

describe('field with radar', () => {
  it('without radar is the grid, resampled', () => {
    const g = grid(), f = frameAt(g, 0, new Float32Array(100));
    const out = composeField(g, f, null, 0, fieldScratch(), new Float32Array(FIELD_N * FIELD_N * 4));
    const a = sampleField(g, FIELD_N, out, 46.9, -124.2), b = sampleFrame(g, f, 46.9, -124.2);
    expect(a.low).toBeCloseTo(b.low);
    expect(a.rainMm).toBeCloseTo(b.rainMm);
  });
  it('puts rain and cloud in cells, opens the deck between them', () => {
    const g = grid(), f = frameAt(g, 0, new Float32Array(100)), m = FIELD_N;
    // One storm cell (20 mm/h) in the middle, dry elsewhere.
    const r = radarFrame(m, (x, y) => (Math.hypot(x - m / 2, y - m / 2) < 6 ? 20 : 0));
    const out = composeField(g, f, r, 1, fieldScratch(), new Float32Array(m * m * 4));
    const mid = sampleField(g, m, out, 47, -124), edge = sampleField(g, m, out, 46.55, -124.45);
    expect(mid.rainMm).toBeCloseTo(20);
    expect(mid.low).toBeGreaterThan(0.9);
    expect(edge.rainMm).toBe(0);
    expect(edge.low).toBeLessThan(0.5); // the forecast's 70 % smear opens up
    // Half weight: halfway between forecast and radar.
    const half = composeField(g, f, r, 0.5, fieldScratch(), new Float32Array(m * m * 4));
    expect(sampleField(g, m, half, 46.55, -124.45).rainMm).toBeCloseTo(1);
  });
  it('ignores radar out of reach or for another box', () => {
    const g = grid(), f = frameAt(g, 0, new Float32Array(100)), m = FIELD_N;
    const none = composeField(g, f, radarFrame(m, () => 30, 0), 1, fieldScratch(), new Float32Array(m * m * 4));
    expect(sampleField(g, m, none, 47, -124).rainMm).toBeCloseTo(2);
    const other = { ...radarFrame(m, () => 30), lon0: -125 };
    const o = composeField(g, f, other, 1, fieldScratch(), new Float32Array(m * m * 4));
    expect(sampleField(g, m, o, 47, -124).rainMm).toBeCloseTo(2);
  });
  it('fades radar out away from its time', () => {
    expect(radarWeight(1000, 1000)).toBe(1);
    expect(radarWeight(1000 + 600, 1000)).toBe(1);
    expect(radarWeight(1000 + 3 * 3600, 1000)).toBe(0);
    const mid = radarWeight(1000 + 52.5 * 60, 1000);
    expect(mid).toBeGreaterThan(0.3);
    expect(mid).toBeLessThan(0.7);
  });
});

describe('radar on the timeline', () => {
  const m = 8, LATEST = 1_800_000_000 - (1_800_000_000 % 300);
  // A cell at column x = (time - LATEST) / 300 + 4: it moves one column per 5 min.
  const fake = () => {
    const asked: number[] = [];
    const fetchFrame = async (b: typeof box, w: number, h: number, t: number) => {
      asked.push(t);
      return { ...radarFrame(w, (x) => (x === (t - LATEST) / RADAR_STEP_S + 4 ? 20 : 0)), time: t };
    };
    const feed = new RadarFeed(m, 150, fetchFrame as never, async () => LATEST);
    return { feed, asked };
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  /** n calls, RADAR_GAP_S of wall time apart, settling each. */
  const run = async (feed: RadarFeed, wall: number, sim: number, n: number) => {
    for (let i = 0; i < n; i++) { feed.want(box, wall + i * RADAR_GAP_S, sim); await settle(); }
    return wall + n * RADAR_GAP_S;
  };

  it('holds the latest frame while the timeline is at or past now', async () => {
    const { feed, asked } = fake();
    await run(feed, LATEST + 400, LATEST + 400, 4);
    expect(asked).toEqual([LATEST]);
    expect(feed.at(LATEST + 3 * 3600)?.time).toBe(LATEST); // radarWeight fades it out
  });

  it('fetches past composites for a scrubbed-back timeline and cross-fades between them', async () => {
    const { feed, asked } = fake();
    let w = await run(feed, LATEST + 400, LATEST + 400, 2);
    const near = LATEST - 600 + 150; // between two frames
    feed.want(box, w, near); // a jump of under an hour, but paused afterwards
    w = await run(feed, w, near, 4);
    expect(asked).toContain(LATEST - 600);
    expect(asked).toContain(LATEST - 300);
    const g = feed.at(near)!;
    expect(g.time).toBe(near);
    // Halfway between the cell at column 2 (-600 s) and column 3 (-300 s).
    expect(g.rain[2]).toBeCloseTo(10);
    expect(g.rain[3]).toBeCloseTo(10);
    expect(radarSpread(g)[2]).toBeCloseTo((radarSpread(feed.at(LATEST - 600)!)[2] + radarSpread(feed.at(LATEST - 300)!)[2]) / 2);
  });

  it('prefetches one frame ahead of playback, sparser when playing fast', async () => {
    const { feed } = fake();
    feed.want(box, 1000, LATEST);
    await settle();
    let s = LATEST - 7200;
    feed.want(box, 1000, s);
    for (let i = 1; i <= 20; i++) { s += 60; feed.want(box, 1000 + i, s); }
    expect(feed.step()).toBe(RADAR_STEP_S);
    const a = Math.floor(s / 300) * 300;
    expect(feed.wanted(s, 1020)).toEqual([a, a + 300, a + 600]);
    // 1 h/s: one frame per RADAR_GAP_S of wall time is 2 h apart.
    for (let i = 21; i <= 60; i++) { s += 3600 / 10; feed.want(box, 1000 + i / 10 + 2, s); }
    expect(feed.step()).toBeGreaterThanOrEqual(6000);
    expect(feed.step()).toBeLessThanOrEqual(6 * 3600);
  });

  it('forgets everything for a new box, and leaves a missing time alone', async () => {
    const calls: number[] = [];
    const feed = new RadarFeed(m, 150, (async (_b: unknown, _w: number, _h: number, t: number) => { calls.push(t); return null; }) as never, async () => LATEST);
    let w = await run(feed, 1000, LATEST, 2);
    expect(calls).toEqual([LATEST]);
    // A failure backs the whole feed off for a minute, then the time stays left alone.
    w = await run(feed, w + 60, LATEST, 5);
    expect(calls).toEqual([LATEST]);
    expect(feed.at(LATEST)).toBeNull();
    // (the live poll comes due first, then the frame)
    for (let i = 0; i < 2; i++) { feed.want({ ...box, lon0: -124.6 }, w + 120 + i * RADAR_GAP_S, LATEST); await settle(); }
    expect(calls).toEqual([LATEST, LATEST]);
  });

  it('sends at most one request per gap, one at a time, across polls and frames', async () => {
    let inFlight = 0, most = 0;
    const times: number[] = [];
    let wall = 0;
    const slow = <T,>(v: T) => async () => {
      times.push(wall);
      most = Math.max(most, ++inFlight);
      await settle(); await settle();
      inFlight--;
      return v;
    };
    const feed = new RadarFeed(m, 150,
      (async (_b: unknown, w: number, _h: number, t: number) => slow({ ...radarFrame(w, () => 0), time: t })()) as never,
      () => slow(LATEST)());
    // Scrubbing about every 16 ms for 10 s of wall time.
    for (wall = 0; wall < 10; wall += 0.016) {
      feed.want(box, wall, LATEST - 3600 - Math.floor(wall) * 300);
      await settle();
    }
    expect(most).toBe(1);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(RADAR_GAP_S - 1e-9);
    expect(times.length).toBeLessThanOrEqual(6);
  });
});

describe('request gate', () => {
  it('backs off exponentially on failure, capped, and resets on success', async () => {
    const g = new RequestGate();
    const fail = async () => { throw new Error('timeout'); };
    let t = 0;
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      expect(g.ready(t)).toBe(true);
      await g.run(t, fail);
      let w = t;
      while (!g.ready(w)) w += 1;
      waits.push(w - t);
      t = w;
    }
    expect(waits).toEqual([60, 120, 240, 480, 900, 900, 900].map((s) => Math.max(s, RADAR_BACKOFF_S[0])));
    expect(g.failures).toBe(7);
    await g.run(t, async () => 1);
    expect(g.failures).toBe(0);
    expect(g.ready(t + RADAR_GAP_S - 0.1)).toBe(false);
    expect(g.ready(t + RADAR_GAP_S)).toBe(true);
    // A null answer (not an image) counts as a failure too.
    await g.run(t + 2, async () => null);
    expect(g.ready(t + 2 + 59)).toBe(false);
    expect(g.ready(t + 2 + 60)).toBe(true);
  });
});

describe('field cells', () => {
  it('puts a cell on the rain-weighted core of each wet block', () => {
    const g = grid(), f = frameAt(g, 0, new Float32Array(100)), m = FIELD_N;
    const r = radarFrame(m, (x, y) => (Math.hypot(x - 21, y - 50) < 3 ? 30 : 0));
    const out = composeField(g, f, r, 1, fieldScratch(), new Float32Array(m * m * 4));
    const cells = fieldCells(g, m, out, [] as FieldCell[]);
    expect(cells.length).toBeGreaterThan(0);
    const best = cells.reduce((a, b) => (b.peakMm > a.peakMm ? b : a));
    const d = 1 / (m - 1);
    expect(best.lon).toBeCloseTo(g.lon0 + 21 * d, 1);
    expect(best.lat).toBeCloseTo(g.lat0 + 50 * d, 1);
    expect(best.peakMm).toBeCloseTo(30);
    // The forecast's 2 mm/h is laid over by radar's dry: no other cells.
    expect(cells.every((c) => c.peakMm > 2)).toBe(true);
    expect(cells.length).toBeLessThanOrEqual(4);
  });
});
