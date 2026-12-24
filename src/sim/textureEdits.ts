/** Half-open texel bounds, in texture row order. */
export type Rect = { x0: number; y0: number; x1: number; y1: number };

/** Find changed pixels in two equal, tightly packed R8, RG8 or R32F grids.
 * Compare whole words where aligned. Once a row differs, only look outside
 * the horizontal extent already found (the whole rectangle is uploaded). */
export function changedRect(cur: Uint8Array, prev: Uint8Array, width: number, height: number): Rect | null {
  const stride = cur.length / height;
  const words = (stride | cur.byteOffset | prev.byteOffset) % 4 === 0;
  const view = (v: Uint8Array) => words ? new Uint32Array(v.buffer, v.byteOffset, v.length / 4) : v;
  const a = view(cur), b = view(prev), n = a.length / height;
  let left = n, right = 0, y0 = height, y1 = 0;
  for (let y = 0, start = 0; y < height; y++, start += n) {
    let i = 0;
    while (i < n && a[start + i] === b[start + i]) i++;
    if (i === n) continue;
    left = Math.min(left, i);
    let end = n;
    while (end > right && a[start + end - 1] === b[start + end - 1]) end--;
    right = end;
    y0 = Math.min(y0, y);
    y1 = y + 1;
  }
  return y1 ? { x0: Math.floor(left * width / n), x1: Math.ceil(right * width / n), y0, y1 } : null;
}

/** The rectangle around both (either may be missing). */
export function joinRects(a: Rect | null, b: Rect | null): Rect | null {
  if (!a || !b) return a ?? b;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

/** Central differences in ELEV_GRAD_FS reach one texel outside the edit. */
export function paddedRect(edit: Rect, width: number, height: number, x = 1, y = 1): Rect {
  return { x0: Math.max(0, edit.x0 - x), y0: Math.max(0, edit.y0 - y),
    x1: Math.min(width, edit.x1 + x), y1: Math.min(height, edit.y1 + y) };
}

/** Include all outputs whose 7×7 tent in SOFT_ELEV_FS can read an edit.
 * Round outward even when the GPU rounds a half-cell tap up. */
export function seabedRect(edit: Rect, width: number, height: number, extent: readonly number[]): Rect {
  const pad = (n: number, metres: number) => Math.max(3, Math.ceil(8.1 * (n - 1) / metres + 0.001));
  return paddedRect(edit, width, height, pad(width, extent[0]), pad(height, extent[1]));
}

/** Pack a transferable copy without detaching the live window. */
export function packHeights(src: Float32Array, width: number, r: Rect) {
  const w = r.x1 - r.x0;
  if (w === width) return src.slice(r.y0 * width, r.y1 * width);
  const patch = new Float32Array(w * (r.y1 - r.y0));
  for (let y = r.y0; y < r.y1; y++) {
    const i = y * width + r.x0;
    patch.set(src.subarray(i, i + w), (y - r.y0) * w);
  }
  return patch;
}

/** Worker messages arrive in order. Each patch refers to the preceding grid. */
export function applyHeights(dst: Float32Array, width: number, r: Rect, patch: Float32Array) {
  const w = r.x1 - r.x0;
  for (let y = r.y0; y < r.y1; y++) {
    const i = (y - r.y0) * w;
    dst.set(patch.subarray(i, i + w), y * width + r.x0);
  }
}
