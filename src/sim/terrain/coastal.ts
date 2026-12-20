import { HALO, surveyWeight } from '../../data/bathymetry';

// Conservative search bounds, not a claim of survey coverage. Include
// Alaska across the date line, Hawaii, Caribbean and Pacific territories.
const regions = [
  [-126, 23, -65, 50], [-180, 50, -129, 73], [170, 50, 180, 56],
  [-180, 18, -154, 30], [-69, 17, -64, 20], [143, 12, 147, 21],
  [-172, -15, -168, -10], [-179, 0, -155, 8], [165, 18, 168, 21],
];

export const COAST_MAX_M = 100;

export function coastalCandidate([w, s, e, n]: number[], heights?: Float32Array) {
  if (!regions.some(([l, b, r, t]) => w <= r && e >= l && s <= t && n >= b)) return false;
  return !heights || heights.some(h => h <= COAST_MAX_M);
}

/** Feather the last four cells into the same global surface on both sides
 * of a tile boundary or a hole. Keep measured depths in the interior. */
export function blendCoast(base: Float32Array, detail: Float32Array, width: number, edge?: Uint8Array) {
  const distance = new Uint8Array(detail.length);
  for (let i = 0; i < detail.length; i++) {
    if (Number.isFinite(detail[i])) distance[i] = Math.min(4, i % width,
      i < width ? 0 : distance[i - width] + 1, i ? distance[i - 1] + 1 : 0);
  }
  for (let i = detail.length - 1; i >= 0; i--) {
    const d = distance[i] = Math.min(distance[i], width - 1 - i % width,
      i + width < detail.length ? distance[i + width] + 1 : 0,
      i + 1 < detail.length ? distance[i + 1] + 1 : 0);
    // At depth use the survey's true edge, not this request's rectangle.
    // Preserve the original four-cell treatment for land and missing halos.
    if (edge && detail[i] < 0 && base[i] <= 0) {
      if (edge[i] < HALO) detail[i] = base[i] + (detail[i] - base[i]) * surveyWeight(edge[i]);
    } else if (d < 4) detail[i] = d ? base[i] + (detail[i] - base[i]) * d / 4 : base[i];
  }
  return detail;
}
