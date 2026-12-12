// Fallback heights from AWS Terrain Tiles (Terrarium PNG, global, free, no
// key) for explore tiles the NOAA coastal DEM doesn't cover (inland, or
// offshore gaps), so the world never turns into a fake sea where data is
// missing. ~15 m per pixel at z13.

const URL_ = (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const T = 256;
const cache = new Map<string, Promise<Float32Array | null>>();

function tile(z: number, x: number, y: number): Promise<Float32Array | null> {
  const k = `${z}/${x}/${y}`;
  let p = cache.get(k);
  if (!p) {
    p = (async () => {
      try {
        const r = await fetch(URL_(z, x, y));
        if (!r.ok) return null;
        const bm = await createImageBitmap(await r.blob());
        const c = new OffscreenCanvas(T, T);
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(bm, 0, 0);
        bm.close();
        const d = ctx.getImageData(0, 0, T, T).data;
        const out = new Float32Array(T * T);
        for (let i = 0; i < T * T; i++) out[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
        return out;
      } catch {
        return null;
      }
    })();
    cache.set(k, p);
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
  }
  return p;
}

/** Heights (m) on a w×h grid over a lon/lat box (w, s, e, n), row 0 north,
 *  cell centres at the box corners like the DEM grids. Null if nothing loaded. */
export async function terrariumGrid(bbox: [number, number, number, number], w: number, h: number, z = 13): Promise<Float32Array | null> {
  const [W, S, E, N] = bbox;
  const n = 2 ** z;
  const mx = (lon: number) => ((lon + 180) / 360) * n * T;
  const my = (lat: number) => {
    const r = (lat * Math.PI) / 180;
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n * T;
  };
  // A pixel's margin: the edge rows and columns interpolate with the pixel
  // past them, and a tile that wasn't fetched reads as 0 (Lake Tahoe showed
  // a trench along every tile's last row).
  const x0 = Math.floor((mx(W) - 1) / T), x1 = Math.floor((mx(E) + 1) / T), y0 = Math.floor((my(N) - 1) / T), y1 = Math.floor((my(S) + 1) / T);
  const tiles = new Map<string, Float32Array | null>();
  await Promise.all(
    Array.from({ length: (x1 - x0 + 1) * (y1 - y0 + 1) }, (_, k) => {
      const x = x0 + (k % (x1 - x0 + 1)), y = y0 + Math.floor(k / (x1 - x0 + 1));
      return tile(z, x, y).then((t) => void tiles.set(x + ',' + y, t));
    }),
  );
  if (![...tiles.values()].some(Boolean)) return null;
  const at = (px: number, py: number) => {
    const tx = Math.floor(px / T), ty = Math.floor(py / T);
    const t = tiles.get(tx + ',' + ty);
    if (!t) return 0;
    const v = t[Math.min(T - 1, Math.floor(py - ty * T)) * T + Math.min(T - 1, Math.floor(px - tx * T))];
    return v <= 0.5 ? -15 : v; // the source stores open sea as ~0 m
  };
  const out = new Float32Array(w * h);
  for (let j = 0; j < h; j++) {
    const py = my(N - ((N - S) * j) / (h - 1)) - 0.5;
    for (let i = 0; i < w; i++) {
      const px = mx(W + ((E - W) * i) / (w - 1)) - 0.5;
      const fx = Math.floor(px), fy = Math.floor(py), tx = px - fx, ty = py - fy;
      out[j * w + i] = (at(fx, fy) * (1 - tx) + at(fx + 1, fy) * tx) * (1 - ty) + (at(fx, fy + 1) * (1 - tx) + at(fx + 1, fy + 1) * tx) * ty;
    }
  }
  return out;
}
