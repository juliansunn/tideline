import { readFileSync } from 'node:fs';
import metadata from '../tests/fixtures/santa-cruz/region.json' with { type: 'json' };

// NOAA exports are in NAVD88. The checked-in Santa Cruz patch is in MLLW
// and covers EPSG:4326 requests only. Other pixels retain NOAA's nodata.
export function surveyReplay(empty = false) {
  const bytes = empty ? null : readFileSync(new URL('../tests/fixtures/santa-cruz/terrain.f32', import.meta.url));
  const fixture = bytes && new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  const { region, terrain } = metadata;
  const [w, s, e, n] = region.bbox;
  const { width, height } = terrain;
  return route => {
    const params = new URL(route.request().url()).searchParams;
    const [cols, rows] = params.get('size').split(',').map(Number);
    const grid = new Float32Array(cols * rows).fill(-99999);
    if (fixture && params.get('bboxSR') === '4326') {
      const [west, south, east, north] = params.get('bbox').split(',').map(Number);
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        const lon = west + (east - west) * (x + 0.5) / cols;
        const lat = north - (north - south) * (y + 0.5) / rows;
        const i = Math.floor((lon - w) / (e - w) * width);
        const j = Math.floor((n - lat) / (n - s) * height);
        if (i >= 0 && i < width && j >= 0 && j < height)
          grid[y * cols + x] = fixture[j * width + i] - region.datums.navd88;
      }
    }
    return route.fulfill({ body: Buffer.from(grid.buffer), headers: { 'Access-Control-Allow-Origin': '*' } });
  };
}
