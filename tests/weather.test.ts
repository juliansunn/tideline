import { describe, expect, it } from 'vitest';
import { gridPoints, packGrid, snapCentre } from '../src/data/weatherGrid';
import { frameAt, sampleFrame, totalCover } from '../src/sim/weatherField';

const pt = (low: number, rain: number) => ({ hourly: { time: [0, 3600], cloud_cover_low: [low, 100], cloud_cover_mid: [0, 0], cloud_cover_high: [50, 50], precipitation: [rain, 0] } });

describe('weather grid', () => {
  it('lays out 5 x 5 points from the south-west, snapped centres', () => {
    const g = gridPoints(36.75, -122);
    expect(g.lats.length).toBe(25);
    expect(g.lat0).toBe(36.25);
    expect(g.lons[4]).toBe(-121.5);
    expect(snapCentre(36.97)).toBe(37);
  });
  it('packs cover and rain into bytes, and interpolates hours', () => {
    const points = Array.from({ length: 25 }, (_, i) => pt(i === 0 ? 0 : 40, i === 0 ? 30 : 1.2));
    const g = packGrid(36, -123, points);
    expect(g.data[0].slice(0, 4)).toEqual([0, 0, 50, 255]); // rain capped at 25.5 mm/h
    const f = frameAt(g, 1800, new Float32Array(100));
    expect(f[0]).toBeCloseTo(0.5); // halfway to 100 %
    expect(f[3]).toBeCloseTo(12.75);
    const w = sampleFrame(g, f, 36 + 0.125, -123 + 0.125);
    expect(w.low).toBeGreaterThan(0.5);
    expect(w.high).toBeCloseTo(0.5);
    expect(totalCover({ low: 0.5, mid: 0, high: 0.5, rainMm: 0 })).toBeCloseTo(0.75);
  });
  it('clamps samples to the grid edge', () => {
    const g = packGrid(36, -123, Array.from({ length: 25 }, () => pt(80, 0)));
    const f = frameAt(g, 0, new Float32Array(100));
    expect(sampleFrame(g, f, 10, 10).low).toBeCloseTo(0.8);
  });
});

it('requires thunder or wet convection and interpolates only diagnosed cells', () => {
  const points = Array.from({ length: 25 }, (_, i) => ({
    hourly: {
      time: [0, 3600], precipitation: [i === 0 ? 0 : 6, 0],
      cape: [i === 0 || i === 2 ? 1500 : 0, 0],
      lightning_potential: [i === 3 ? 2 : null, null],
      weather_code: [i === 4 ? 95 : 61, 0],
    },
  }));
  const grid = packGrid(36, -123, points);
  const storms = new Float32Array(25);
  frameAt(grid, 1800, new Float32Array(100), storms);
  expect([...storms.slice(0, 2)]).toEqual([0, 0]);
  for (const i of [2, 3, 4]) {
    expect(storms[i]).toBeGreaterThan(0);
    expect(storms[i]).toBeCloseTo(grid.storms[0][i] / 510);
  }
  frameAt(grid, 7200, new Float32Array(100), storms);
  expect(storms.every(v => v === 0)).toBe(true);
});
