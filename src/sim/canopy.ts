// Tree canopy cover (percent, 30 m) from the USFS NLCD Tree Canopy Cover
// image service, fetched per z14 tile (through /api/canopy) as a small
// grayscale PNG of raw values.
// Covers the conterminous US; elsewhere the request yields nothing useful and
// trees fall back to mapped woods.

const SERVICE = 'https://imagery.geoplatform.gov/iipp/rest/services/Vegetation/USFS_EDW_NLCD_TCC_CONUS/ImageServer/exportImage';
export const CANOPY_PX = 64;
const R = 6378137;

/** exportImage URL for z14 tile (x, y): Web Mercator bbox, newest year first, nearest-neighbour. */
export function canopyUrl(x: number, y: number, z = 14, size = CANOPY_PX) {
  const w = (2 * Math.PI * R) / 2 ** z, o = Math.PI * R;
  const bbox = [-o + x * w, o - (y + 1) * w, -o + (x + 1) * w, o - y * w].map((v) => v.toFixed(2)).join(',');
  const mosaic = JSON.stringify({ mosaicMethod: 'esriMosaicAttribute', sortField: 'beginyear', sortValue: '3000', ascending: true });
  const q = new URLSearchParams({
    bbox, bboxSR: '3857', imageSR: '3857', size: `${size},${size}`, format: 'png', pixelType: 'U8',
    interpolation: 'RSP_NearestNeighbor', renderingRule: JSON.stringify({ rasterFunction: 'None' }), mosaicRule: mosaic, f: 'image',
  });
  return `${SERVICE}?${q}`;
}

/** Cover percent per pixel (row-major from the north-west), or null when there is no data. */
export async function fetchCanopy(x: number, y: number): Promise<Uint8Array | null> {
  try {
    const r = await fetch(`/api/canopy?x=${x}&y=${y}`);
    if (r.status >= 500 || r.status === 429) throw new Error(`canopy ${r.status}`); // retried later
    if (!r.ok || !(r.headers.get('content-type') ?? '').startsWith('image/')) return null;
    const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(bmp, 0, 0);
    const px = g.getImageData(0, 0, bmp.width, bmp.height).data;
    const out = new Uint8Array(bmp.width * bmp.height);
    let any = false;
    for (let i = 0; i < out.length; i++) {
      const v = px[i * 4];
      out[i] = v <= 100 ? v : 0; // 254/255: outside the mapped area
      if (out[i]) any = true;
    }
    return any ? out : null;
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e)); // network: retried later (see Detail.cached)
  }
}

const hash = (n: number) => { const s = Math.sin(n * 12.9898) * 43758.5453; return s - Math.floor(s); };

/**
 * Tree positions as tile fractions (u east, v south, pairs), one tree per
 * m2PerTree of canopy, thinned evenly to at most maxTrees. Deterministic.
 */
export function canopySpots(cover: Uint8Array, size: number, pixelM2: number, m2PerTree: number, maxTrees: number, seed = 0) {
  let total = 0;
  for (const c of cover) total += c;
  total = (total / 100) * pixelM2 / m2PerTree;
  const k = total > maxTrees ? maxTrees / total : 1;
  const out: number[] = [];
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const c = cover[j * size + i];
      if (!c) continue;
      const want = (c / 100) * (pixelM2 / m2PerTree) * k;
      const p = j * size + i + seed * 7919;
      const n = Math.floor(want) + (hash(p * 1.37) < want - Math.floor(want) ? 1 : 0);
      for (let t = 0; t < n && out.length < maxTrees * 2; t++)
        out.push((i + hash(p * 3.1 + t * 17.3)) / size, (j + hash(p * 5.7 + t * 11.9 + 0.5)) / size);
    }
  return out;
}
