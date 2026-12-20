// Sample past the tile boundary. Otherwise every tile edge looks like the
// end of the survey and the coarse global grid cuts grooves into channels.
export const HALO = 16;

/** Manhattan distance to the nearest hole, capped at the overlap width.
 * Outside the buffer is unknown, not a hole. */
export function coverage(grid: Float32Array, width: number) {
  const d = new Uint8Array(grid.length);
  for (let i = 0; i < grid.length; i++) {
    if (Number.isFinite(grid[i])) d[i] = Math.min(HALO,
      i % width ? d[i - 1] + 1 : HALO, i >= width ? d[i - width] + 1 : HALO);
  }
  for (let i = grid.length - 1; i >= 0; i--) {
    d[i] = Math.min(d[i], (i + 1) % width ? d[i + 1] + 1 : HALO,
      i + width < d.length ? d[i + width] + 1 : HALO);
  }
  return d;
}

export function surveyWeight(distance: number) {
  const t = distance / HALO;
  return t * t * (3 - 2 * t);
}

/** Keep uplands and the lidar shoreline. Only crossfade where both
 * sources actually have a bed, never extrapolate into an unsurveyed gap. */
export function mergeSurveys(primary: Float32Array, backup: Float32Array, width: number) {
  const d = coverage(primary, width);
  let used = false;
  for (let i = 0; i < primary.length; i++) {
    const b = backup[i];
    if (!Number.isFinite(b)) continue;
    if (!d[i]) primary[i] = b;
    else if (d[i] < HALO && primary[i] < 0 && b < 0)
      primary[i] = b + (primary[i] - b) * surveyWeight(d[i]);
    else continue;
    used = true;
  }
  return used;
}
