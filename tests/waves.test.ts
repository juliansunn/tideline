import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { bakeWaveField, combinedHs, downsample, localHeight, shoaling, swellsAt, travelVector, wavenumber } from '../src/sim/waves';

describe('dispersion and shoaling', () => {
  test('wavenumber matches deep and shallow limits', () => {
    const T = 12;
    const k0 = (2 * Math.PI / T) ** 2 / 9.81;
    expect(wavenumber(T, 1000) / k0).toBeCloseTo(1, 2);
    // Shallow: k = w / sqrt(g d)
    expect(wavenumber(T, 0.5) / ((2 * Math.PI / T) / Math.sqrt(9.81 * 0.5))).toBeCloseTo(1, 1);
  });
  test('shoaling dips below 1 then grows; breaking caps at 0.78 d', () => {
    expect(shoaling(12, 1000)).toBeCloseTo(1, 2);
    expect(shoaling(12, 40)).toBeLessThan(1);
    expect(shoaling(12, 1)).toBeGreaterThan(1.3);
    const lh = localHeight(2, 12, 1.5);
    expect(lh.breaking).toBe(true);
    expect(lh.h).toBeCloseTo(0.78 * 1.5, 6);
  });
  test('travel vector points away from where the swell comes from', () => {
    const [x, z] = travelVector(270); // from the west: travels east
    expect(x).toBeCloseTo(1, 6);
    expect(z).toBeCloseTo(0, 6);
    const [, zs] = travelVector(180); // from the south: travels north (-z)
    expect(zs).toBeCloseTo(-1, 6);
  });
});

function flatGrid(w: number, h: number, depth: number) {
  return { elev: new Float32Array(w * h).fill(-depth), width: w, height: h, cell: [10, 10] as [number, number] };
}

describe('refraction bake', () => {
  test('flat bottom gives a plane wave with Kr = 1', () => {
    const g = flatGrid(60, 40, 10);
    const f = bakeWaveField(g, 0, 10, 270);
    const k = wavenumber(10, 10);
    const at = (x: number, y: number, ch: number) => f[(y * 60 + x) * 4 + ch];
    expect((at(50, 20, 0) - at(10, 20, 0)) / 400).toBeCloseTo(k, 3);
    expect(Math.abs(at(30, 5, 0) - at(30, 35, 0))).toBeLessThan(0.05); // crests run north-south
    expect(at(30, 20, 1)).toBeCloseTo(1, 1);
    expect(at(30, 20, 2)).toBeCloseTo(1, 2);
  });
  test('a breakwater casts a shadow and crests wrap behind it', () => {
    const g = flatGrid(80, 80, 10);
    // Wall across the middle, x 0..49 at row 40; swell from the north travels south.
    for (let x = 0; x < 50; x++) g.elev[40 * 80 + x] = 5;
    const f = bakeWaveField(g, 0, 10, 0);
    const kr = (x: number, y: number) => f[(y * 80 + x) * 4 + 1];
    expect(kr(15, 60)).toBeLessThan(0.6 * kr(70, 60)); // lee of the wall
    expect(kr(15, 60)).toBeGreaterThan(0); // reached by wrapping round the end
    expect(kr(15, 20)).toBeCloseTo(1, 1); // open water up-wave
  });
  test('Santa Cruz terrain bakes quickly and reaches the beaches', () => {
    const buf = readFileSync('public/regions/santa-cruz/terrain.f32');
    const elev = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    const grid = downsample(elev, 1280, 601, [5.55, 5.547], 2);
    const t0 = performance.now();
    const f = bakeWaveField(grid, 1, 14, 290);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(1500);
    let wet = 0, reached = 0;
    for (let c = 0; c < grid.width * grid.height; c++) {
      if (1 - grid.elev[c] > 0.05) { wet++; if (f[c * 4 + 1] > 0) reached++; }
    }
    expect(reached / wet).toBeGreaterThan(0.9);
  });
});

describe('partitions over time', () => {
  const p = (h: number, per: number, d: number) => ({ h, p: per, d });
  const none = { h: null, p: null, d: null };
  test('interpolates height, period and direction the short way', () => {
    const hours = [
      { t: 0, sea: p(2, 12, 0), swell: p(2, 12, 350), swell2: none, wind: p(0.5, 5, 270) },
      { t: 3600, sea: p(3, 13, 0), swell: p(3, 14, 10), swell2: none, wind: p(0.02, 5, 270) },
    ];
    const s = swellsAt(hours, 1800);
    expect(s).toHaveLength(3);
    expect(s[1]).toBeNull();
    expect(s[2]!.h).toBeCloseTo(0.5, 6); // too small at the end hour: holds the last valid value
    expect(s[0]!.h).toBeCloseTo(2.5, 6);
    expect(s[0]!.period).toBeCloseTo(13, 6);
    expect(s[0]!.from).toBeCloseTo(0, 6);
    expect(combinedHs([{ h: 3, period: 1, from: 0 }, { h: 4, period: 1, from: 0 }])).toBeCloseTo(5, 6);
  });
});
