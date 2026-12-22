import { it, expect, vi } from 'vitest';
import { fallbackTileUrl, inUsgsCoverage, photoTileUrl } from '../src/data/imagery';
import { focusTile } from '../src/stream/tiles';

it('uses USGS inside the US and EOX Sentinel-2 elsewhere', () => {
  for (const [lat, lon] of [[36.96, -122.02], [21.3, -157.86], [61.2, -149.9], [18.47, -66.1], [32.55, -117.05], [25.77, -80.19], [44.39, -68.2]])
    expect(inUsgsCoverage(lat, lon), `${lat},${lon}`).toBe(true);
  for (const [lat, lon] of [[39.6, -9.07], [49.28, -123.12], [48.43, -123.37], [43.65, -79.38], [31.85, -116.62], [-33.9, 151.2], [45.5, -73.57]])
    expect(inUsgsCoverage(lat, lon), `${lat},${lon}`).toBe(false);
});

it('picks the tile source per tile and stops EOX past its detail', () => {
  expect(focusTile(36.9593, -122.019, 11).photo.endsWith('/11/797/329')).toBe(true);
  const nazare = focusTile(39.6, -9.07, 14);
  expect(nazare.photo).toBe(`https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/14/${nazare.y}/${nazare.x}.jpg`);
  expect(photoTileUrl(16, nazare.x * 4, nazare.y * 4, 15)).toBeNull();
  const usgs = photoTileUrl(16, 10600, 25400)!;
  expect(fallbackTileUrl(usgs, 16, 10600, 25400)).toContain('eox.at');
  expect(fallbackTileUrl(nazare.photo, 14, nazare.x, nazare.y)).toBeUndefined();
});

it('falls back to the basemap for a full-sized black Kona NAIP export', async () => {
  const { sceneImagery, gridTile } = await import('../src/data/elevation');
  const fetch = vi.fn(async (url: string) => new Response(
    new Uint8Array(url.includes('NAIP') ? 24256 : 525367), { headers: { 'content-type': 'image/jpeg' } },
  ));
  vi.stubGlobal('fetch', fetch);
  try {
    const photo = await sceneImagery(gridTile(20, -2713, 545), 1536);
    expect(photo?.byteLength).toBe(525367);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});
