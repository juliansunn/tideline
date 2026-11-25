// Pure functions shared by the viewer and its tests. Heights in metres above MLLW.

export const FT = 0.3048;

/** Linear interpolation on a 6-minute tide curve [{t, h}] sorted by t (unix seconds). */
export function tideAt(curve, t) {
  if (!curve?.length) return null;
  if (t <= curve[0].t) return curve[0].h;
  if (t >= curve[curve.length - 1].t) return curve[curve.length - 1].h;
  let lo = 0;
  let hi = curve.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (curve[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = curve[lo];
  const b = curve[hi];
  return a.h + ((b.h - a.h) * (t - a.t)) / (b.t - a.t);
}

/** The next high or low after t, and whether the tide is rising at t. */
export function tideTrend(turns, t) {
  const i = turns.findIndex((x) => x.t > t);
  if (i < 0) return null;
  const prev = i > 0 ? turns[i - 1] : null;
  const next = turns[i];
  return { next, rising: next.kind ? next.kind === 'H' : prev ? next.h > prev.h : true };
}

/** Stockdon et al. (2006) runup; mirrors tideline/waves.py. Metres. */
export function stockdon(h0, period, slope) {
  if (!(h0 > 0 && period > 0 && slope > 0)) return { setup: 0, r2: 0, iribarren: null };
  const l0 = (9.81 * period * period) / (2 * Math.PI);
  const hl = Math.sqrt(h0 * l0);
  const iribarren = slope / Math.sqrt(h0 / l0);
  if (iribarren < 0.3) return { setup: 0.016 * hl, r2: 0.043 * hl, iribarren };
  const setup = 0.35 * slope * hl;
  const swash = Math.sqrt(hl * (0.563 * slope * slope + 0.004));
  return { setup: 1.1 * setup, r2: 1.1 * (setup + swash / 2), iribarren };
}

/**
 * Time spans within [start, end] when the water reaches a given elevation.
 * @returns {Array<[number, number]>} unix-second intervals
 */
export function wetSpans(curve, elevation, extra = 0) {
  const spans = [];
  let from = null;
  for (let i = 0; i < curve.length; i++) {
    const wet = curve[i].h + extra >= elevation;
    if (wet && from === null) {
      if (i === 0) from = curve[0].t;
      else {
        const a = curve[i - 1];
        const b = curve[i];
        const f = (elevation - extra - a.h) / (b.h - a.h);
        from = a.t + f * (b.t - a.t);
      }
    } else if (!wet && from !== null) {
      const a = curve[i - 1];
      const b = curve[i];
      const f = (elevation - extra - a.h) / (b.h - a.h);
      spans.push([from, a.t + f * (b.t - a.t)]);
      from = null;
    }
  }
  if (from !== null) spans.push([from, curve[curve.length - 1].t]);
  return spans;
}
