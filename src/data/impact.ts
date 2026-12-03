// Coast impact model shared by the impact routes and the map: how big the surf
// gets on each stretch of shore, from offshore swell partitions and the
// coast's exposure (open-water fetch in 16 directions, scripts/build-coast.ts).

export const DIRS = 16;
const G = 9.81;

export type CoastPoint = { lat: number; lon: number; normal: number; start: boolean; fetch: number[] };
export type CoastFile = { rows: number[][]; tideStations: Array<[string, string, string, number, number]> };
export type Part = { h: number | null; p: number | null; d: number | null };

export function parseCoast(file: CoastFile): CoastPoint[] {
  return file.rows.map((r) => ({ lat: r[0], lon: r[1], normal: r[2], start: r[3] === 1, fetch: r.slice(4, 4 + DIRS) }));
}

/** 0 = land right there, 1 = open ocean beyond ~300 km, log scale between. */
export function openness(fetchKm: number): number {
  return Math.min(1, Math.max(0, Math.log(fetchKm / 3) / Math.log(100)));
}

/** Openness toward `fromDeg` (where waves come from), averaged over a +/-30°
 *  spread so partly blocked directions still let some energy wrap in. */
export function exposure(fetch: number[], fromDeg: number): number {
  const at = (az: number) => {
    const x = ((((az % 360) + 360) % 360) / 360) * DIRS;
    const i = Math.floor(x) % DIRS;
    const f = x - Math.floor(x);
    return openness(fetch[i]) * (1 - f) + openness(fetch[(i + 1) % DIRS]) * f;
  };
  const w = [0.45, 0.8, 1, 0.8, 0.45];
  let s = 0;
  for (let k = 0; k < 5; k++) s += w[k] * at(fromDeg + (k - 2) * 15);
  return s / 3.5;
}

/** Breaking height (Komar & Gaughan 1972): Hb = 0.39 g^0.2 (T H0^2)^0.4. */
export const breakingHeight = (h0: number, period: number) => (h0 > 0 && period > 0 ? 0.39 * G ** 0.2 * (period * h0 * h0) ** 0.4 : 0);

/** Offshore-equivalent height (m) for a breaking height and period: inverts breakingHeight. */
export const h0FromBreaking = (hb: number, period: number) => (hb > 0 && period > 0 ? (hb / (0.39 * G ** 0.2)) ** 1.25 / Math.sqrt(period) : 0);

/** Surf height (m) on a stretch of shore from the offshore partitions. */
export function surfHeight(pt: Pick<CoastPoint, 'normal' | 'fetch'>, parts: Part[]): number {
  let e2 = 0;
  for (const p of parts) {
    if (!p.h || !p.p || p.d == null || p.h < 0.05) continue;
    const delta = ((((p.d - pt.normal) % 360) + 540) % 360) - 180;
    const angle = Math.cos((Math.min(Math.abs(delta), 90) * Math.PI) / 180);
    // A little energy diffracts and wraps around headlands into sheltered
    // shores that face open water at all.
    const wrap = Math.abs(delta) < 120 ? 0.05 * exposure(pt.fetch, pt.normal) : 0;
    const e = exposure(pt.fetch, p.d) * Math.sqrt(angle) + wrap;
    const hb = breakingHeight(p.h * Math.sqrt(e), p.p);
    e2 += hb * hb;
  }
  return Math.sqrt(e2);
}

/** The partition that dominates the surf at a point: its period and direction. */
export function dominant(pt: Pick<CoastPoint, 'normal' | 'fetch'>, parts: Part[]): Part | null {
  let best: Part | null = null;
  let bestH = 0;
  for (const p of parts) {
    const h = surfHeight(pt, [p]);
    if (h > bestH) { bestH = h; best = p; }
  }
  return best;
}

/** Offshore point used to look up the wave model for a coast sample. */
export function offshore(pt: CoastPoint, km = 8): [number, number] {
  const a = (pt.normal * Math.PI) / 180;
  return [pt.lat + (Math.cos(a) * km) / 111.32, pt.lon + (Math.sin(a) * km) / (111.32 * Math.cos((pt.lat * Math.PI) / 180))];
}

// Offshore swell varies over tens of km; exposure handles the local detail. A
// 0.5° node grid keeps the whole coast to ~360 wave-model lookups.
export const NODE_GRID = 0.5;
export const nodeKey = (lat: number, lon: number) => Math.round(lat / NODE_GRID) + ',' + Math.round(lon / NODE_GRID);

/** Surf colour scale shared by the map key and the layer, in feet. */
export const SURF_STOPS: Array<[number, string]> = [
  [0, '#2b3a4a'], [1, '#2f6f8f'], [2, '#2fa7a0'], [4, '#7bd389'], [6, '#f2d649'], [10, '#f39237'], [15, '#e4483f'], [25, '#c03fbf'],
];
/** Daylight low tide scale in feet above MLLW (lower = better tidepooling). */
export const TIDEPOOL_STOPS: Array<[number, string]> = [
  [-2, '#c77dff'], [-1, '#7b5cff'], [0, '#3fa7ff'], [0.5, '#2f6f8f'], [1.5, '#2b3a4a'],
];

export type SurfHeader = { t0: number; step: number; steps: number; points: number; nodes: number; generated: number; failedNodes: number };
export type SurfData = ReturnType<typeof readSurf>;

/** Client-side reader for the packed surf forecast. */
export function readSurf(buf: ArrayBuffer) {
  const hl = new DataView(buf).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl))) as SurfHeader;
  let o = 4 + hl;
  const heights = new Uint8Array(buf, o, header.steps * header.points); o += heights.length;
  const node = new Uint16Array(buf.slice(o, o + header.points * 2)); o += header.points * 2;
  const period = new Uint8Array(buf, o, header.steps * header.nodes); o += period.length;
  const dir = new Uint8Array(buf, o, header.steps * header.nodes);
  return { header, heights, node, period, dir };
}
