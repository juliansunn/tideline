// Which aerial imagery to use for a map tile. USGS (its imagery basemap and
// NAIP) covers only the United States: elsewhere it answers 404 or a blank
// tile. Outside that, Sentinel-2 cloudless by EOX: a global ~10 m mosaic,
// free XYZ tiles with CORS, CC BY-NC-SA 4.0 (attribution in Viewer.tsx).

/** USGS no-data exports are black JPEGs. Even a solid colour costs about
 *  one byte per 8×8 block, plus headers (24 KB at Kona, 67 KB for roofs). */
export function minPhotoBytes(w: number, h: number) {
  return 1024 + Math.ceil(w * h / 50);
}

const USGS_TILE = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/';
const EOX_TILE = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/';
/** Every tile host whose responses the stream cache may keep (staticTiles.ts). */
export const CACHEABLE_IMAGERY = [USGS_TILE, EOX_TILE];
/** EOX's mosaic is ~10 m per pixel: past z15 its tiles are only upscaled, so
 *  callers that can show the parent tile ask for nothing deeper. */
export const EOX_MAX_Z = 15;
export const EOX_ATTRIBUTION = 'Sentinel-2 cloudless (s2maps.eu) by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2024)';

// The lower 48 with its coastal waters, as a coarse outline that follows the
// Canadian and Mexican borders (lon, lat). Off by a few km at most: a tile
// on the wrong side gets a 404 from USGS and falls back to EOX (fallback).
const CONUS: [number, number][] = [
  [-124.8, 48.45], [-123.3, 48.25], [-123.2, 48.7], [-123.0, 49.0], [-95.15, 49.0], [-95.15, 49.38],
  [-94.8, 49.38], [-94.6, 48.7], [-93.0, 48.6], [-89.6, 48.0], [-86.5, 47.4], [-84.8, 46.5],
  [-83.5, 45.9], [-82.4, 45.3], [-82.4, 43.0], [-83.1, 42.3], [-81.0, 42.2], [-79.0, 42.8],
  [-79.0, 43.4], [-76.4, 43.6], [-76.0, 44.2], [-74.7, 45.0], [-71.5, 45.0], [-71.1, 45.3],
  [-70.3, 45.9], [-70.0, 46.7], [-69.2, 47.45], [-68.2, 47.35], [-67.8, 47.07], [-67.8, 45.7],
  [-67.4, 45.6], [-67.0, 44.9], [-66.6, 44.4], [-67.0, 42.0], [-69.0, 39.5], [-74.0, 35.0],
  [-79.2, 27.0], [-79.6, 24.3], [-83.5, 24.2], [-88.0, 25.5], [-96.8, 25.9], [-97.15, 25.95],
  [-99.1, 26.4], [-99.5, 27.5], [-100.3, 28.3], [-101.4, 29.77], [-102.4, 29.8], [-103.0, 29.0],
  [-104.5, 29.6], [-104.7, 30.2], [-106.5, 31.77], [-108.2, 31.78], [-108.2, 31.33], [-111.07, 31.33],
  [-114.8, 32.49], [-114.72, 32.72], [-117.12, 32.53], [-119.0, 32.3], [-121.5, 34.3], [-123.5, 37.5],
  [-124.5, 40.3], [-125.0, 43.0], [-125.0, 48.0],
];
// Alaska (with the Aleutians across 180°), Hawaii to Kure, Puerto Rico and the USVI.
const BOXES: [number, number, number, number][] = [
  [-180, 51, -141, 71.6], [-141, 54.6, -129.9, 60.35], [172, 51, 180, 53.5],
  [-178.5, 18.5, -154.5, 28.5], [-67.95, 17.6, -64.4, 18.8],
];

function inside(poly: [number, number][], lon: number, lat: number) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** Whether USGS imagery (basemap and NAIP) covers this point. */
export function inUsgsCoverage(lat: number, lon: number) {
  return BOXES.some(([w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n) || inside(CONUS, lon, lat);
}

const tileCentre = (z: number, x: number, y: number) => {
  const n = 2 ** z;
  const lon = ((x + 0.5) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI;
  return { lat, lon };
};

/** Whether USGS covers the centre of Web Mercator tile z/x/y. */
export function usgsTile(z: number, x: number, y: number) {
  const { lat, lon } = tileCentre(z, x, y);
  return inUsgsCoverage(lat, lon);
}

export const usgsTileUrl = (z: number, x: number, y: number) => `${USGS_TILE}${z}/${y}/${x}`;
export const eoxTileUrl = (z: number, x: number, y: number) => `${EOX_TILE}${z}/${y}/${x}.jpg`;

/** The imagery tile for z/x/y: USGS in its coverage, EOX elsewhere. With
 *  maxEox, null past that zoom outside USGS (the caller shows the parent). */
export function photoTileUrl(z: number, x: number, y: number, maxEox = Infinity): string | null {
  if (usgsTile(z, x, y)) return usgsTileUrl(z, x, y);
  return z <= maxEox ? eoxTileUrl(z, x, y) : null;
}

/**
 * EOX Sentinel-2 for a lon/lat box (west, south, east, north) as a JPEG of
 * w × h, rows evenly spaced in latitude like the ArcGIS exports it stands in
 * for. Needs OffscreenCanvas (a page or worker); null on the server or when
 * tiles are missing.
 */
export async function eoxMosaic(bbox: [number, number, number, number], w: number, h: number): Promise<ArrayBuffer | null> {
  if (typeof OffscreenCanvas === 'undefined') return null;
  const [west, south, east, north] = bbox;
  // Tiles no finer than the output needs (256 px across 360/2^z degrees).
  const z = Math.max(0, Math.min(EOX_MAX_Z, Math.floor(Math.log2((360 * w) / (256 * (east - west))))));
  const n = 2 ** z;
  const gx = (lon: number) => ((lon + 180) / 360) * n * 256;
  const gy = (lat: number) => ((1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2) * n * 256;
  const x0 = Math.floor(gx(west) / 256), x1 = Math.floor((gx(east) - 1e-6) / 256);
  const y0 = Math.floor(gy(north) / 256), y1 = Math.floor((gy(south) - 1e-6) / 256);
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > 100) return null;
  const mosaic = new OffscreenCanvas((x1 - x0 + 1) * 256, (y1 - y0 + 1) * 256);
  const mctx = mosaic.getContext('2d')!;
  const jobs: Promise<void>[] = [];
  for (let ty = y0; ty <= y1; ty++)
    for (let tx = x0; tx <= x1; tx++)
      jobs.push((async () => {
        const r = await fetch(eoxTileUrl(z, ((tx % n) + n) % n, ty), { signal: AbortSignal.timeout(30_000) });
        if (!r.ok) throw new Error(`EOX ${r.status}`);
        const img = await createImageBitmap(await r.blob());
        mctx.drawImage(img, (tx - x0) * 256, (ty - y0) * 256);
        img.close();
      })());
  try {
    await Promise.all(jobs);
  } catch {
    return null;
  }
  // Longitude is linear in both; latitude is not: copy one output row at a time.
  const out = new OffscreenCanvas(w, h);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  const sx = gx(west) - x0 * 256, sw = gx(east) - gx(west);
  for (let r = 0; r < h; r++) {
    const lat = north - ((r + 0.5) / h) * (north - south);
    const sy = gy(lat) - y0 * 256 - 0.5;
    ctx.drawImage(mosaic, sx, Math.max(0, sy), sw, 1, 0, r, w, 1);
  }
  return (await out.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer();
}

/** What to fetch when a USGS tile comes back missing (near a border). */
export function fallbackTileUrl(url: string, z: number, x: number, y: number) {
  return url.startsWith(USGS_TILE) ? eoxTileUrl(z, x, y) : undefined;
}
