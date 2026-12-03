// Coast-wide surf forecast: one Open-Meteo marine lookup per offshore node,
// then the impact model per coast sample. Packed as binary for the map:
//   u32 header length, header JSON, then
//   heights  Uint8[steps * points]  surf height in decimetres (255 = no data)
//   node     Uint16[points]         node index per point
//   period   Uint8[steps * nodes]   dominant period, s
//   dir      Uint8[steps * nodes]   dominant direction / 2, degrees from

import coastFile from '../../public/catalog/coast.json';
import { breakingHeight, nodeKey, offshore, parseCoast, surfHeight, type CoastFile, type Part, type SurfHeader } from './impact';
import { getJSON } from './net';

export const STEP_S = 3 * 3600;
const CHUNK = 60;
const POINTS = parseCoast(coastFile as unknown as CoastFile);


function nodes() {
  const index = new Map<string, number>();
  const sums: Array<[number, number, number]> = [];
  const of = new Uint16Array(POINTS.length);
  POINTS.forEach((p, i) => {
    const [la, lo] = offshore(p);
    const k = nodeKey(la, lo);
    let n = index.get(k);
    if (n === undefined) { n = sums.length; index.set(k, n); sums.push([0, 0, 0]); }
    sums[n][0] += la; sums[n][1] += lo; sums[n][2]++;
    of[i] = n;
  });
  return { of, at: sums.map(([a, b, c]) => [a / c, b / c] as [number, number]) };
}

type Body = { hourly?: Record<string, Array<number | null>> };
const VARS = ['swell_wave_height', 'swell_wave_period', 'swell_wave_direction', 'secondary_swell_wave_height', 'secondary_swell_wave_period', 'secondary_swell_wave_direction', 'wind_wave_height', 'wind_wave_period', 'wind_wave_direction'];

async function fetchNodes(at: Array<[number, number]>): Promise<Array<Body | null>> {
  const out: Array<Body | null> = new Array(at.length).fill(null);
  for (let i = 0; i < at.length; i += CHUNK) {
    const part = at.slice(i, i + CHUNK);
    const params = new URLSearchParams({
      latitude: part.map((p) => p[0].toFixed(3)).join(','),
      longitude: part.map((p) => p[1].toFixed(3)).join(','),
      hourly: VARS.join(','), forecast_days: '7', cell_selection: 'sea', timeformat: 'unixtime', length_unit: 'metric',
    });
    try {
      const body = (await getJSON(`https://marine-api.open-meteo.com/v1/marine?${params}`, { retries: 1, timeoutMs: 30000 })) as Body | Body[];
      const list = Array.isArray(body) ? body : [body];
      list.forEach((b, j) => (out[i + j] = b));
    } catch {
      // leave this chunk as no data
    }
  }
  return out;
}

export async function coastSurf(now = Date.now() / 1000): Promise<Uint8Array> {
  const { of, at } = nodes();
  const bodies = await fetchNodes(at);
  const t0 = Math.floor(now / STEP_S) * STEP_S;
  const steps = 56;
  const P = POINTS.length, N = at.length;
  const heights = new Uint8Array(steps * P).fill(255);
  const period = new Uint8Array(steps * N);
  const dir = new Uint8Array(steps * N);
  let failed = 0;
  const partsAt: Array<Array<Part[] | null>> = bodies.map((b, n) => {
    const h = b?.hourly;
    const times = h?.time as number[] | undefined;
    if (!h || !times) { failed++; return new Array(steps).fill(null); }
    return Array.from({ length: steps }, (_, s) => {
      const i = times.indexOf(t0 + s * STEP_S);
      if (i < 0) return null;
      const g = (k: string) => h[k]?.[i] ?? null;
      const parts: Part[] = [
        { h: g('swell_wave_height'), p: g('swell_wave_period'), d: g('swell_wave_direction') },
        { h: g('secondary_swell_wave_height'), p: g('secondary_swell_wave_period'), d: g('secondary_swell_wave_direction') },
        { h: g('wind_wave_height'), p: g('wind_wave_period'), d: g('wind_wave_direction') },
      ];
      if (parts.every((p) => p.h == null)) return null;
      let best = parts[0], bh = -1;
      for (const p of parts) { const x = breakingHeight(p.h ?? 0, p.p ?? 0); if (x > bh) { bh = x; best = p; } }
      period[s * N + n] = Math.round(best.p ?? 0);
      dir[s * N + n] = Math.round((best.d ?? 0) / 2) % 180;
      return parts;
    });
  });
  for (let i = 0; i < P; i++) {
    const series = partsAt[of[i]];
    for (let s = 0; s < steps; s++) {
      const parts = series[s];
      if (parts) heights[s * P + i] = Math.min(254, Math.round(surfHeight(POINTS[i], parts) * 10));
    }
  }
  const header: SurfHeader = { t0, step: STEP_S, steps, points: P, nodes: N, generated: Math.round(now), failedNodes: failed };
  const hj = new TextEncoder().encode(JSON.stringify(header));
  const pad = (4 - ((4 + hj.length) % 4)) % 4;
  const total = 4 + hj.length + pad + heights.length + of.byteLength + period.length + dir.length;
  const buf = new Uint8Array(total + ((4 - (total % 4)) % 4));
  new DataView(buf.buffer).setUint32(0, hj.length + pad, true);
  buf.set(hj, 4);
  buf.fill(32, 4 + hj.length, 4 + hj.length + pad);
  let o = 4 + hj.length + pad;
  buf.set(heights, o); o += heights.length;
  // Uint16 node indices need 2-byte alignment
  if (o % 2) throw new Error('alignment');
  buf.set(new Uint8Array(of.buffer), o); o += of.byteLength;
  buf.set(period, o); o += period.length;
  buf.set(dir, o);
  return buf;
}
