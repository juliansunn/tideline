import { describe, expect, it } from 'vitest';
import { colourToDbz, dbzToRain, decodeRadar, radarReach, radarUrl, type RadarFrame } from '../src/data/radar';
import { packGrid } from '../src/data/weatherGrid';
import { FIELD_N, composeField, fieldScratch, frameAt, radarWeight, sampleField, sampleFrame } from '../src/sim/weatherField';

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
