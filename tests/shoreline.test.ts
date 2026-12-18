import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { coastalGrid, type Tile } from '../src/data/elevation';

const { terrain, region } = JSON.parse(readFileSync('tests/fixtures/santa-cruz/region.json', 'utf8'));
const { width, height } = terrain;
const bytes = readFileSync('tests/fixtures/santa-cruz/terrain.f32');
const baseline = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);

// Compare the MSL crossing from open water toward land on each north-south
// transect. Interpolate between cell centres and ignore gaps and dry columns.
function crossings(grid: Float32Array, level: number) {
  const rows = new Float64Array(width).fill(NaN);
  for (let x = 0; x < width; x++) {
    for (let y = height - 1; y > 0; y--) {
      const lo = grid[y * width + x], hi = grid[(y - 1) * width + x];
      if (lo < level && hi >= level) {
        rows[x] = y - (level - lo) / (hi - lo);
        break;
      }
    }
  }
  return rows;
}

function compare(navd88: Float32Array) {
  const ref = crossings(baseline, region.datums.msl);
  const current = crossings(navd88, region.datums.msl - region.datums.navd88);
  const shifts = current.map((y, i) => Math.abs(y - ref[i])).filter(Number.isFinite).sort();
  const matched = shifts.length, expected = ref.filter(Number.isFinite).length;
  return { matched, expected, p95Cells: shifts[Math.ceil(matched * .95) - 1] };
}

test('Santa Cruz shoreline comparison catches a two-row shift after datum conversion', () => {
  const replay = baseline.map(h => h - region.datums.navd88);
  const same = compare(replay);
  expect(same.matched).toBeGreaterThan(width / 2);
  expect(same.p95Cells).toBeLessThan(.001);
  replay.copyWithin(0, 2 * width);
  replay.fill(NaN, -2 * width);
  expect(compare(replay).p95Cells).toBeCloseTo(2);
});

if (process.env.LIVE_NOAA === '1') test('live Santa Cruz export matches the archived shoreline', async () => {
  const { grid, sources } = await coastalGrid(region.bbox as Tile['bbox'], width, height);
  const result = compare(grid);
  console.log(sources, result);
  expect(result.matched).toBeGreaterThanOrEqual(.95 * result.expected);
  expect(result.p95Cells).toBeLessThanOrEqual(1);
}, 190000);
