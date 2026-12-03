import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { surfFocus } from '../src/sim/focus';
import { bakeWaveField, downsample } from '../src/sim/waves';

// Santa Cruz baked region: does a WNW groundswell light up Steamer Lane?
const region = JSON.parse(readFileSync('public/regions/santa-cruz/region.json', 'utf8'));
const buf = readFileSync('public/regions/santa-cruz/terrain.f32');
const elev = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const { width, height, cell_m } = region.terrain;
const [w, s, e, n] = region.region.bbox;
const toLatLon = (u: number, v: number) => [n - v * (n - s), w + u * (e - w)];
const km = (a: number[], b: number[]) => Math.hypot((a[0] - b[0]) * 111.3, (a[1] - b[1]) * 111.3 * Math.cos((a[0] * Math.PI) / 180));

describe('surf focus', () => {
  it('finds Steamer Lane on a WNW swell', () => {
    const grid = downsample(elev, width, height, cell_m, 2);
    const level = 1.0;
    const swell = { h: 1.6, period: 15, from: 285 };
    const field = bakeWaveField(grid, level, swell.period, swell.from);
    const f = surfFocus(grid, level, [field, null, null], [swell, null, null]);
    const peaks = f.peaks.map((p) => ({ at: toLatLon(p.u, p.v), h: +p.h.toFixed(2), prom: +p.prominence.toFixed(2) }));
    console.log('median', f.median.toFixed(2), JSON.stringify(peaks));
    expect(f.points.length).toBeGreaterThan(300);
    const steamer = [36.9505, -122.0255];
    expect(Math.min(...peaks.map((p) => km(p.at, steamer)))).toBeLessThan(0.5);
  });
});
