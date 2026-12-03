// Framing for scenes built on demand: where the sea is relative to the
// picked point (so the camera looks from the sea toward the shore), and the
// typical foreshore slope for wave runup.

export type Framing = { yaw: number; pitch: number; distance: number; slope: number };

export function autoFrame(elev: Float32Array, width: number, height: number, cell: [number, number], tx: number, tz: number): Framing {
  const [cx, cz] = cell;
  const R = 1800;
  let sx = 0;
  let sz = 0;
  const step = Math.max(1, Math.round(40 / Math.min(cx, cz)));
  const gx = Math.round(tx / cx);
  const gz = Math.round(tz / cz);
  const rx = Math.round(R / cx);
  const rz = Math.round(R / cz);
  for (let y = Math.max(0, gz - rz); y < Math.min(height, gz + rz); y += step)
    for (let x = Math.max(0, gx - rx); x < Math.min(width, gx + rx); x += step) {
      const dx = (x - gx) * cx;
      const dz = (y - gz) * cz;
      const d = Math.hypot(dx, dz);
      if (d < 1 || d > R) continue;
      const e = elev[y * width + x];
      const wgt = e < -1 ? 1 : e > 1 ? -0.6 : 0;
      sx += (wgt * dx) / d;
      sz += (wgt * dz) / d;
    }
  if (Math.hypot(sx, sz) < 1e-6) sz = 1;
  const yaw = Math.atan2(sx, sz); // eye toward the sea, looking at the shore

  // Foreshore slope: median gradient where the ground is between -0.5 and +2.5 m.
  const slopes: number[] = [];
  for (let y = 1; y < height - 1; y += 2)
    for (let x = 1; x < width - 1; x += 2) {
      const i = y * width + x;
      const e = elev[i];
      if (e < -0.5 || e > 2.5) continue;
      if (Math.hypot((x - gx) * cx, (y - gz) * cz) > 2500) continue;
      const ddx = (elev[i + 1] - elev[i - 1]) / (2 * cx);
      const ddz = (elev[i + width] - elev[i - width]) / (2 * cz);
      slopes.push(Math.hypot(ddx, ddz));
    }
  slopes.sort((a, b) => a - b);
  const median = slopes.length ? slopes[Math.floor(slopes.length / 2)] : 0.05;
  return { yaw, pitch: 0.42, distance: 2300, slope: Math.min(0.12, Math.max(0.015, median)) };
}
