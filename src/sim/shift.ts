// Moving a row-major grid by whole cells, in place: used when the explore
// window shifts by a tile, so arrays keep their content without a rebuild.

type Grid = Float32Array | Uint8Array | Uint16Array | Int32Array;

/** a[y][x] = a[y + dy][x + dx] for every cell, with `fill` where the source falls
 *  outside the grid. `ch` values per cell. Returns `a`. */
export function shiftGrid<T extends Grid>(a: T, w: number, h: number, ch: number, dx: number, dy: number, fill: number): T {
  if (!dx && !dy) return a;
  const row = w * ch;
  const x0 = Math.max(0, -dx), x1 = Math.min(w, w - dx);
  const step = (y: number) => {
    const o = y * row, sy = y + dy;
    if (sy < 0 || sy >= h || x1 <= x0) return void a.fill(fill, o, o + row);
    a.copyWithin(o + x0 * ch, sy * row + (x0 + dx) * ch, sy * row + (x1 + dx) * ch);
    if (x0 > 0) a.fill(fill, o, o + x0 * ch);
    if (x1 < w) a.fill(fill, o + x1 * ch, o + row);
  };
  // Read rows before they are overwritten.
  if (dy >= 0) for (let y = 0; y < h; y++) step(y);
  else for (let y = h - 1; y >= 0; y--) step(y);
  return a;
}
