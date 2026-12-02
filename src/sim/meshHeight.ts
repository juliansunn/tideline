// Height on a regular grid mesh exactly as the GPU draws it: each cell is
// split into triangles (a, c, b) and (b, c, d) along the b–c diagonal (see
// the gridGeometry functions), and heights between vertices are linear.
// Objects placed with this sit on the drawn surface, not on a smoother or
// sharper version of it.

/** u, v in [0, 1]; vert(i, j) is the height of vertex column i, row j. */
export function gridMeshHeight(u: number, v: number, cols: number, rows: number, vert: (i: number, j: number) => number): number {
  const fx = Math.min(Math.max(u, 0), 1) * (cols - 1), fy = Math.min(Math.max(v, 0), 1) * (rows - 1);
  const i = Math.min(cols - 2, Math.floor(fx)), j = Math.min(rows - 2, Math.floor(fy));
  const tx = fx - i, ty = fy - j;
  const hb = vert(i + 1, j), hc = vert(i, j + 1);
  if (tx + ty <= 1) {
    const ha = vert(i, j);
    return ha + tx * (hb - ha) + ty * (hc - ha);
  }
  const hd = vert(i + 1, j + 1);
  return hd + (1 - tx) * (hc - hd) + (1 - ty) * (hb - hd);
}
