// Compact wire format for float32 elevation grids (/api/scene/terrain, /api/dem).
// Raw float32 barely compresses (~10%), and those tiles were nearly all of
// Tideline's Vercel origin transfer. Heights are rounded to 1 cm (±5 mm, far
// below the source DEMs' accuracy), predicted from the left, upper and
// upper-left cells, and the residuals gzipped: ~4× smaller, same picture.
// Layout before gzip: u32 width, then one i32 residual per cell. NaN is a
// sentinel; int32 wrap-around keeps the transform exactly invertible.

/** Query parameter clients add to ask for this format (a new URL, so caches
 *  holding raw float32 for the old one can't hand it to a new client). */
export const GRID_ENC = 'q1';
const SCALE = 100;
const NAN = -2147483648;

function predict(v: Int32Array, w: number, i: number) {
  const x = i % w;
  if (i < w) return x ? v[i - 1] : 0;
  if (!x) return v[i - w];
  return (v[i - 1] + v[i - w] - v[i - w - 1]) | 0;
}

async function pipe(bytes: Uint8Array, s: CompressionStream | DecompressionStream) {
  return new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(s)).arrayBuffer());
}

export async function encodeGrid(grid: Float32Array, w: number): Promise<Uint8Array> {
  const n = grid.length, v = new Int32Array(n), out = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) v[i] = Number.isNaN(grid[i]) ? NAN : Math.round(grid[i] * SCALE);
  out[0] = w;
  for (let i = 0; i < n; i++) out[i + 1] = (v[i] - predict(v, w, i)) | 0;
  return pipe(new Uint8Array(out.buffer), new CompressionStream('gzip'));
}

export async function decodeGrid(buf: ArrayBuffer): Promise<Float32Array> {
  const raw = await pipe(new Uint8Array(buf), new DecompressionStream('gzip'));
  const r = new Int32Array(raw.buffer, raw.byteOffset, raw.byteLength >> 2);
  const w = r[0], n = r.length - 1, v = new Int32Array(n), grid = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    v[i] = (r[i + 1] + predict(v, w, i)) | 0;
    grid[i] = v[i] === NAN ? NaN : v[i] / SCALE;
  }
  return grid;
}

/** Server: the encoded body and headers when the client asked for it, else raw float32. */
export async function gridBody(request: Request, grid: Float32Array, w: number): Promise<{ body: BodyInit; headers: Record<string, string> }> {
  if (new URL(request.url).searchParams.get('enc') !== GRID_ENC) return { body: grid.buffer as ArrayBuffer, headers: {} };
  return { body: (await encodeGrid(grid, w)) as BodyInit, headers: { 'X-Encoding': GRID_ENC } };
}

/** Client: the grid from a response, whichever format it came in. */
export async function readGrid(r: Response): Promise<Float32Array> {
  const buf = await r.arrayBuffer();
  return r.headers.get('x-encoding') === GRID_ENC ? decodeGrid(buf) : new Float32Array(buf);
}
