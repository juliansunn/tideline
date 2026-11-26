// Tide predictions in the browser from NOAA harmonic constants
// (public/catalog/tides.json, baked by scripts/build-coast.ts). No API calls:
// the tidepool map predicts ~560 stations for the week on the client.

import { createTidePredictor } from '@neaps/tide-predictor';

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
