// Tide predictions in the browser from NOAA harmonic constants
// (public/catalog/tides.json, baked by scripts/build-coast.ts). No API calls:
// the tidepool map predicts ~560 stations for the week on the client.

import { createTidePredictor } from '@neaps/tide-predictor';
import type { TideWindow } from '../sim/types';

export type TideStation = { id: string; name: string; state: string; lat: number; lon: number; z0: number; ref: string; off?: [number, number, number, number, 0 | 1] };
export type TideCatalog = { stations: TideStation[]; harmonics: Record<string, Array<[string, number, number]>> };
/** Turn = [unix t, hundredths of a foot above MLLW, 1 high / 0 low]. */
export type Turn = [number, number, 0 | 1];

const FT = 0.3048;

export function predictTurns(cat: TideCatalog, st: TideStation, start: number, end: number): Turn[] {
  const h = cat.harmonics[st.ref];
  if (!h) return [];
  const predictor = createTidePredictor(h.map(([name, amplitude, phase]) => ({ name, amplitude, phase })), { offset: st.z0 });
  const offsets = st.off
    ? { time: { high: st.off[0], low: st.off[1] }, height: { high: st.off[2], low: st.off[3], type: st.off[4] ? ('ratio' as const) : ('fixed' as const) } }
    : undefined;
  return predictor
    .getExtremesPrediction({ start: new Date(start * 1000), end: new Date(end * 1000), offsets })
    .map((e) => [Math.round(e.time.getTime() / 1000), Math.round((e.level / FT) * 100), e.high ? 1 : 0] as Turn);
}

let catP: Promise<TideCatalog> | null = null;
export const loadTideCatalog = () => (catP ??= fetch('/catalog/tides.json').then((r) => r.json() as Promise<TideCatalog>));

/** Every station's turns for [start, end]. ~560 stations, a few hundred ms. */
export async function predictAll(start: number, end: number): Promise<{ stations: TideStation[]; turns: Turn[][] }> {
  const cat = await loadTideCatalog();
  return { stations: cat.stations, turns: cat.stations.map((s) => predictTurns(cat, s, start, end)) };
}

// --- Blended tides for explore mode ---------------------------------------
// The tide changes phase and range along a coast. Explore mode blends the
// nearest stations' predicted curves by inverse distance squared, so the
// water level drifts smoothly as you travel instead of stepping at a tile.


const STEP_S = 360;
const curves = new Map<string, Float32Array>();

function stationCurve(cat: TideCatalog, st: TideStation, start: number, n: number): Float32Array {
  const k = st.id + ':' + start;
  let c = curves.get(k);
  if (c) return c;
  const h = cat.harmonics[st.ref] ?? [];
  const p = createTidePredictor(h.map(([name, amplitude, phase]) => ({ name, amplitude, phase })), { offset: st.z0 });
  c = new Float32Array(n);
  const tl = p.getTimelinePrediction({ start: new Date(start * 1000), end: new Date((start + (n - 1) * STEP_S) * 1000), timeFidelity: STEP_S });
  for (let i = 0; i < n && i < tl.length; i++) c[i] = tl[i].level;
  // Subordinate stations: scale the reference curve about mean level by the
  // average of the high/low ratios, and shift by the average time offset.
  if (st.off) {
    const ratio = st.off[4] ? (st.off[2] + st.off[3]) / 2 : 1;
    const lag = Math.round(((st.off[0] + st.off[1]) / 2) * 60 / STEP_S);
    const src = Float32Array.from(c);
    for (let i = 0; i < n; i++) c[i] = st.z0 + (src[Math.min(n - 1, Math.max(0, i - lag))] - st.z0) * ratio;
  }
  curves.set(k, c);
  return c;
}

export type Blend = { window: TideWindow; stations: Array<{ id: string; name: string; km: number; w: number }> };

/** Tide window at (lat, lon) from up to 3 stations within maxKm, or null. */
export function blendedWindow(cat: TideCatalog, lat: number, lon: number, start: number, end: number, maxKm = 60): Blend | null {
  const km = (s: TideStation) => Math.hypot((s.lat - lat) * 111.3, (s.lon - lon) * 111.3 * Math.cos((lat * Math.PI) / 180));
  const near = cat.stations.map((s) => ({ s, d: km(s) })).filter((x) => x.d <= maxKm).sort((a, b) => a.d - b.d).slice(0, 3);
  if (!near.length) return null;
  const t0 = Math.floor(start / STEP_S) * STEP_S;
  const n = Math.ceil((end - t0) / STEP_S) + 1;
  let wsum = 0;
  const ws = near.map((x) => 1 / Math.max(x.d, 0.5) ** 2);
  ws.forEach((w) => (wsum += w));
  const out = new Float32Array(n);
  near.forEach((x, k) => {
    const c = stationCurve(cat, x.s, t0, n);
    const w = ws[k] / wsum;
    for (let i = 0; i < n; i++) out[i] += c[i] * w;
  });
  const curve = Array.from(out, (h, i) => ({ t: t0 + i * STEP_S, h: Math.round(h * 1e4) / 1e4 }));
  const turns: TideWindow['turns'] = [];
  for (let i = 1; i < n - 1; i++) {
    if (out[i] > out[i - 1] && out[i] >= out[i + 1]) turns.push({ t: curve[i].t, h: curve[i].h, kind: 'H' });
    else if (out[i] < out[i - 1] && out[i] <= out[i + 1]) turns.push({ t: curve[i].t, h: curve[i].h, kind: 'L' });
  }
  return {
    window: { station: near[0].s.id, datum: 'MLLW', units: 'm', method: `Blended NOAA harmonic predictions (${near.map((x) => x.s.name).join(', ')})`, start, end, turns, curve },
    stations: near.map((x, k) => ({ id: x.s.id, name: x.s.name, km: x.d, w: ws[k] / wsum })),
  };
}
