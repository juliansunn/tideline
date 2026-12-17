/** Cells per side before the noise texture repeats (a power of two: the shader wraps with a mask). */
export const NOISE_N = 512;

/**
 * Random values for the shaders' value noise (vnoise under NOISE_TEX in
 * shaders.ts). Each RGBA texel holds one cell's four corners, (x, y), (x+1, y),
 * (x, y+1), (x+1, y+1), so a noise sample is one fetch instead of four sin
 * hashes. Wraps at the edges.
 */
export function noiseLattice(n = NOISE_N): Uint8Array<ArrayBuffer> {
  const v = new Uint8Array(n * n), out = new Uint8Array(n * n * 4);
  let s = 1;
  for (let i = 0; i < v.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    v[i] = s >>> 24;
  }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const o = (y * n + x) * 4, x1 = (x + 1) % n, y1 = (y + 1) % n;
      out[o] = v[y * n + x];
      out[o + 1] = v[y * n + x1];
      out[o + 2] = v[y1 * n + x];
      out[o + 3] = v[y1 * n + x1];
    }
  return out;
}
