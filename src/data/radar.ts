// Weather radar where you are: the Iowa Environmental Mesonet's NEXRAD
// base-reflectivity composite (N0Q: every US radar mosaicked each 5 min, about
// 1 km), as rain in mm/h on a lat/lon grid. Storm cells are 5-10 km, so the
// ~27 km forecast grid (weatherGrid.ts) smears them; this puts them where they
// are. weatherField.ts lays it over the forecast for the cloud deck and rain.
//
// Why IEM: its WMS cuts exactly the box we ask for in one request, any size,
// with CORS open (Access-Control-Allow-Origin: *) and a 5 min CDN cache, and
// the colours are its fixed N0Q palette (index = (dBZ + 32) * 2), so they
// decode exactly. RainViewer (also CORS-open, global) now serves only zoom <= 7
// tiles in one blended colour scheme with snow mixed in, rate-limited per IP.
// Its WMS is time-enabled: any 5 min time back to 2010 (N0Q), the same
// request with an earlier TIME, so the timeline can scrub through past radar
// (RadarFeed). Coverage is the lower 48: outside it, or within no radar's range, or when a
// fetch fails, there is no radar and the forecast stands.

const WMS = 'https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q-t.cgi';
const META = 'https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json';

/** The composite's extent (the lower 48). */
export const RADAR_BOUNDS = { lon0: -126, lat0: 23, lon1: -65, lat1: 50 };
/** Full trust within this range of a radar (km), none past RADAR_RANGE_KM[1] (the beam overshoots rain far out). */
export const RADAR_RANGE_KM: [number, number] = [200, 300];
/** Echoes weaker than this (dBZ) are clear-air returns, insects and clutter, not rain. */
export const MIN_DBZ = 12;

export type RadarFrame = {
  /** the box (degrees); sample k of w*h is at lon0 + (k % w) / (w - 1) * (lon1 - lon0), rows from the south */
  lon0: number; lat0: number; lon1: number; lat1: number;
  w: number; h: number;
  /** unix seconds the composite is valid for */
  time: number;
  /** rain rate (mm/h) per sample */
  rain: Float32Array;
  /** how far each sample can be trusted (0..1): 0 out of radar range */
  cover: Float32Array;
  /** rain spread out to the cloud around it (radarSpread), filled on first use */
  spread?: Float32Array;
};

// The N0Q palette (256 RGB triples), from the composite's own PNG.
const PAL_B64 =
  'AAAAhXGPhXKPhnONh3WLh3aLiHeJiXmHiXqHinuFi32Ei36EjH+CjYGAjYKAjoN+j4R8j4V8kId7kYh5kYl5kot3k411lpFTmJRX' +
  'm5dbnZpgoJ1ko6BopaNtqKZxqql2rax6sK9+srKDt7iMuruQvb6Uv8GZwsSdxMeix8qmys2qzNCv0tS0z9K0ycy0xsm0w8e0wMS0' +
  'vcG0ub60tru0s7m0sLa0rbO0qrC0pKu0oKi0naW0mqK0l6C0lJ20kZq0lJu1kJi0jJWziJKygIywfImveIaudIOscICrbH2qZ3mp' +
  'Y3aoX3OnW3CmV22kT2eiS2ShR2GgQ16fQVueQ2GiRWimSG+qSnauTX2yT4S2UYu7VpnDWZ/HW6bLXq3PYLTUYrvYZcLcZ8ngatDk' +
  'b9boaNbXWdazUtaiS9aQQ9Z+PNZtNdZbEdUYEdEXEM0XEMgWEMQWD7wVD7cUDrMUDq8TDqsTDaYSDaISDZ4RDJkRDJUQDJEQC4gP' +
  'C4QOCoAOCnwNCncNCXMMCW8MCWsLCGYLCGIKCV4JMnMIRn0IW4gHb5IHhJ0GmKgGrbIFwb0F1scE6tIE/+IA/9gA/9MA/84A/8kA' +
  '/8QA/8AA/7sA/7YA/7EA/6wA/6cA/6IA/5kA/5QA/48A/4oA/4UA/4AA/wAA+AAA8QAA6gAA4wAA1QAAzQAAxgAAvwAAuAAAsQAA' +
  'qgAAowAAmwAAlAAAjQAAfwAAeAAAcQAA//////X//+r//9///9T//8n//77//7P//53//5L//3X//Gv9+WD69lb380v08EDx7Tbv' +
  '6ivs5yDp4QvjsgD/rAD8pAD3mwD0kwDviADqgwDoeQDicgDdaQDbBezwBevwBerwBd3gBdzgBdvgBc3QBczQBL3ABLzABLvABK6w' +
  'BK2wBJ6gBJ2gBJygA46QA42QA4yQA36AA32AA29wA25wA21wAl9gAl5gAk9QAk5QAk1QAj9AAj5AAj1AATAwAS8wASAgAR8gAR4g' +
  'Ome1Oma1OmW1OmS1OmO1OmK1';

let inverse: Map<number, number> | null = null;
/** RGB → palette index (0 = no echo). */
function paletteIndex() {
  if (inverse) return inverse;
  const s = atob(PAL_B64);
  inverse = new Map();
  for (let i = 1; i < 256; i++) inverse.set((s.charCodeAt(i * 3) << 16) | (s.charCodeAt(i * 3 + 1) << 8) | s.charCodeAt(i * 3 + 2), i);
  return inverse;
}

/** Reflectivity (dBZ) → rain rate (mm/h), the WSR-88D's convective Z = 300 R^1.4,
 *  hail-capped at 53 dBZ (above that it's ice, not more rain). */
export function dbzToRain(dbz: number) {
  if (dbz < MIN_DBZ) return 0;
  const z = 10 ** (Math.min(dbz, 53) / 10);
  return (z / 300) ** (1 / 1.4);
}

/** A palette colour → dBZ (NaN for no echo or a colour not in the palette). */
export function colourToDbz(r: number, g: number, b: number) {
  const i = paletteIndex().get((r << 16) | (g << 8) | b);
  return i ? i / 2 - 32 : NaN;
}

// NEXRAD sites in the composite (lat, lon), for the range mask.
const SITES =
  '45.46,-98.41 35.15,-106.82 36.98,-77.01 35.23,-101.71 25.61,-80.41 44.91,-84.72 43.82,-91.19 48.2,-122.5 ' +
  '39.5,-121.63 42.2,-75.98 40.5,-124.29 46.77,-100.76 45.85,-108.61 33.17,-86.77 41.96,-71.14 25.92,-97.42 ' +
  '42.95,-78.74 24.6,-81.7 33.95,-81.12 46.04,-67.81 43.49,-116.24 40.92,-78 41.41,-81.86 32.66,-81.04 ' +
  '27.78,-97.51 44.51,-73.17 41.15,-104.81 38.5,-121.68 37.76,-99.97 29.27,-100.28 32.28,-89.98 ' +
  '39.95,-74.41 46.84,-92.21 41.73,-93.72 38.83,-75.44 42.7,-83.47 41.61,-90.58 32.54,-99.25 38.81,-94.26 ' +
  '31.89,-110.63 42.59,-74.06 31.46,-85.46 31.87,-106.7 35.7,-114.89 30.57,-85.92 29.7,-98.03 35.1,-117.56 ' +
  '37.02,-80.27 34.36,-98.98 34.63,-103.62 33.36,-84.57 43.59,-96.73 34.57,-111.2 39.79,-104.55 32.57,-97.3 ' +
  '48.21,-106.63 39.06,-108.21 39.37,-101.7 44.5,-88.11 30.72,-97.38 42.89,-85.55 34.88,-82.22 33.9,-88.33 ' +
  '43.89,-70.26 30.52,-90.41 33.08,-106.12 29.47,-95.08 36.31,-119.63 36.74,-87.28 34.93,-86.08 ' +
  '37.65,-97.44 37.59,-112.86 39.42,-83.82 40.15,-89.34 39.71,-86.28 36.17,-95.56 33.29,-111.67 41.36,-85.7 ' +
  '30.48,-81.7 32.67,-83.35 37.59,-83.31 33.65,-101.81 30.13,-93.22 47.12,-124.11 30.34,-89.83 ' +
  '41.96,-100.58 41.6,-88.08 40.74,-116.8 38.7,-90.68 33.99,-78.43 37.98,-85.94 38.98,-77.49 34.84,-92.26 ' +
  '31.94,-102.19 42.08,-122.72 48.39,-100.86 34.78,-76.88 42.97,-88.55 28.11,-80.65 30.68,-88.24 ' +
  '44.85,-93.56 46.53,-87.55 36.17,-83.4 47.04,-113.99 41.26,-112.45 37.16,-121.9 47.53,-97.33 32.54,-85.79 ' +
  '32.92,-117.04 35.34,-89.87 41.32,-96.37 36.25,-86.56 40.87,-72.86 47.68,-117.63 37.07,-88.77 ' +
  '40.53,-80.22 45.69,-118.85 31.16,-92.98 38.46,-104.18 35.66,-78.49 39.75,-119.46 43.07,-108.48 ' +
  '38.31,-81.72 45.72,-122.97 43.11,-112.69 37.23,-93.4 32.45,-93.84 31.37,-100.49 33.82,-117.64 ' +
  '35.29,-94.36 27.7,-82.4 47.46,-111.39 30.4,-84.33 35.33,-97.28 39,-96.23 43.76,-75.68 44.13,-102.83 ' +
  '40.32,-98.44 30.89,-83 34.84,-120.4 36.74,-98.13 34.41,-119.18 38.26,-87.72 32.49,-114.66';
let siteList: Float64Array | null = null;
const sitesLatLon = () => (siteList ??= Float64Array.from(SITES.split(/[ ,]/).map(Number)));

/** Radar sites (flat lat, lon pairs) within range of a box: a handful, so a whole frame's range mask is cheap. */
function sitesNear(box: { lon0: number; lat0: number; lon1: number; lat1: number }) {
  const s = sitesLatLon(), out: number[] = [];
  const pad = RADAR_RANGE_KM[1] / 111.2, k = Math.cos((Math.min(Math.abs(box.lat0), Math.abs(box.lat1)) * Math.PI) / 180);
  for (let i = 0; i < s.length; i += 2)
    if (s[i] > box.lat0 - pad && s[i] < box.lat1 + pad && s[i + 1] > box.lon0 - pad / k && s[i + 1] < box.lon1 + pad / k) out.push(s[i], s[i + 1]);
  return out;
}

/** Trust in radar at a place (0..1): inside the lower 48 and within range of a radar. */
export function radarReach(lat: number, lon: number, s: ArrayLike<number> = sitesLatLon()) {
  const b = RADAR_BOUNDS;
  if (lat < b.lat0 || lat > b.lat1 || lon < b.lon0 || lon > b.lon1) return 0;
  const k = Math.cos((lat * Math.PI) / 180);
  let best = Infinity;
  for (let i = 0; i < s.length; i += 2) {
    const dy = (s[i] - lat) * 111.2, dx = (s[i + 1] - lon) * 111.2 * k;
    best = Math.min(best, dx * dx + dy * dy);
  }
  const d = Math.sqrt(best), [r0, r1] = RADAR_RANGE_KM;
  return d <= r0 ? 1 : d >= r1 ? 0 : 1 - (d - r0) / (r1 - r0);
}

/** Does any of the box get radar? (cheap: corners and centre) */
export function boxHasRadar(lon0: number, lat0: number, lon1: number, lat1: number) {
  const pts = [[lat0, lon0], [lat0, lon1], [lat1, lon0], [lat1, lon1], [(lat0 + lat1) / 2, (lon0 + lon1) / 2]];
  return pts.some(([la, lo]) => radarReach(la, lo) > 0);
}

/** RGBA pixels of a WMS answer (rows from the north, w*h) → a RadarFrame (rows from the south).
 *  `cover` from an earlier frame of the same box is shared rather than worked out again. */
export function decodeRadar(px: Uint8ClampedArray | Uint8Array, w: number, h: number,
  box: { lon0: number; lat0: number; lon1: number; lat1: number }, time: number, reuse?: Float32Array): RadarFrame {
  const rain = new Float32Array(w * h), have = reuse?.length === w * h;
  const cover = have ? reuse! : new Float32Array(w * h);
  const near = have ? [] : sitesNear(box);
  for (let y = 0; y < h; y++) {
    const lat = box.lat0 + (y / (h - 1)) * (box.lat1 - box.lat0);
    for (let x = 0; x < w; x++) {
      const k = y * w + x, p = ((h - 1 - y) * w + x) * 4;
      if (!have) cover[k] = radarReach(lat, box.lon0 + (x / (w - 1)) * (box.lon1 - box.lon0), near);
      if (px[p + 3] < 128) continue;
      const dbz = colourToDbz(px[p], px[p + 1], px[p + 2]);
      if (dbz === dbz) rain[k] = dbzToRain(dbz);
    }
  }
  return { ...box, w, h, time, rain, cover };
}

/** The WMS GetMap for a box at a time: w*h pixels centred on the samples. */
export function radarUrl(box: { lon0: number; lat0: number; lon1: number; lat1: number }, w: number, h: number, time: number) {
  const hx = (box.lon1 - box.lon0) / (w - 1) / 2, hy = (box.lat1 - box.lat0) / (h - 1) / 2;
  const f = (v: number) => v.toFixed(4);
  const p = new URLSearchParams({
    SERVICE: 'WMS', REQUEST: 'GetMap', VERSION: '1.1.1', LAYERS: 'nexrad-n0q-wmst', STYLES: '',
    SRS: 'EPSG:4326', BBOX: [box.lon0 - hx, box.lat0 - hy, box.lon1 + hx, box.lat1 + hy].map(f).join(','),
    WIDTH: String(w), HEIGHT: String(h), FORMAT: 'image/png', TRANSPARENT: 'true',
    TIME: new Date(time * 1000).toISOString().replace('.000', ''),
  });
  return `${WMS}?${p}`;
}

/** When the latest composite is valid (unix s), or null. */
export async function latestRadarTime(): Promise<number | null> {
  const r = await fetch(META, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) return null;
  const j = (await r.json()) as { meta?: { valid?: string } };
  const t = Date.parse(j.meta?.valid ?? '');
  return Number.isFinite(t) ? t / 1000 : null;
}

let scratch: OffscreenCanvas | null = null;

/** The composite over a box at a time, w*h samples; null on failure. The PNG
 *  decodes off the main thread (createImageBitmap); reading back a 128² canvas
 *  and decoding it is about a millisecond. */
export async function fetchRadar(box: { lon0: number; lat0: number; lon1: number; lat1: number }, w: number, h: number, time: number,
  cover?: Float32Array): Promise<RadarFrame | null> {
  const r = await fetch(radarUrl(box, w, h, time), { signal: AbortSignal.timeout(15000) });
  if (!r.ok || !(r.headers.get('content-type') ?? '').startsWith('image/')) return null;
  const bm = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    if (!scratch || scratch.width !== w || scratch.height !== h) scratch = new OffscreenCanvas(w, h);
    const g = scratch.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' })!;
    g.clearRect(0, 0, w, h);
    g.drawImage(bm, 0, 0, w, h);
    return decodeRadar(g.getImageData(0, 0, w, h).data, w, h, box, time, cover);
  } finally {
    bm.close();
  }
}

type Box = { lon0: number; lat0: number; lon1: number; lat1: number };

/** A separable box blur (radius r) of an m*m field, into out. */
function blur(src: Float32Array, m: number, r: number, tmp: Float32Array, out: Float32Array) {
  for (let pass = 0; pass < 2; pass++) {
    const a = pass ? tmp : src, b = pass ? out : tmp;
    for (let j = 0; j < m; j++) {
      for (let i = 0; i < m; i++) {
        let s = 0, n = 0;
        for (let d = -r; d <= r; d++) {
          const q = i + d;
          if (q < 0 || q >= m) continue;
          s += pass ? a[q * m + j] : a[j * m + q];
          n++;
        }
        b[pass ? i * m + j : j * m + i] = s / n;
      }
    }
  }
  return out;
}
let blurTmp = new Float32Array(0);

/** The frame's rain spread to the cloud around it (cloud reaches a little past
 *  the rain it drops: anvils, ragged edges): ~4 km, blurred twice (near
 *  Gaussian) so ~1 km radar pixels don't show as steps. Worked out once per
 *  frame and kept on it. Linear in the rain, so a blend of two frames' spreads
 *  is the spread of their blend. */
export function radarSpread(f: RadarFrame) {
  if (f.spread) return f.spread;
  const m = f.w;
  if (blurTmp.length !== m * m) blurTmp = new Float32Array(m * m);
  const out = new Float32Array(m * m);
  blur(blur(f.rain, m, 3, blurTmp, out), m, 2, blurTmp, out);
  return (f.spread = out);
}

/** IEM composites come every 5 min (on the 5 min). */
export const RADAR_STEP_S = 300;
/** How far back the timeline asks for past composites. IEM keeps N0Q since
 *  2010; the timeline (the forecast's window) goes back only days. */
export const RADAR_PAST_S = 14 * 86400;
/** Two frames further apart than this aren't blended (a storm moves too far): the nearer stands. */
export const RADAR_BLEND_MAX_S = 3600;
/** Frames kept (each ~130 kB at 128²), and how long a time IEM had no picture for is left alone (s). */
const CACHE = 24, RETRY_S = 600;
/** Politeness towards IEM (a free service; Overpass banned us once): at most
 *  one request every RADAR_GAP_S, one at a time, and after failures back off
 *  RADAR_BACKOFF_S[0] doubling up to RADAR_BACKOFF_S[1]. */
export const RADAR_GAP_S = 2;
export const RADAR_BACKOFF_S: [number, number] = [60, 900];

/** One shared budget for every IEM request (live polls, scrubbing, playback). */
export class RequestGate {
  private busy = false;
  private nextAt = -Infinity;
  private fails = 0;
  constructor(private gapS = RADAR_GAP_S, private backoff = RADAR_BACKOFF_S) {}
  /** May a request start now (wall s)? */
  ready(nowS: number) { return !this.busy && nowS >= this.nextAt; }
  /** Run one request through the gate (call only when ready). ok(result) says whether it worked. */
  async run<T>(nowS: number, req: () => Promise<T>, ok: (r: T) => boolean = (r) => r !== null): Promise<T | null> {
    this.busy = true;
    this.nextAt = nowS + this.gapS;
    let good = false, r: T | null = null;
    try {
      r = await req();
      good = ok(r);
    } catch {
      r = null;
    } finally {
      this.busy = false;
      if (good) this.fails = 0;
      else {
        this.fails++;
        const [b0, b1] = this.backoff;
        this.nextAt = Math.max(this.nextAt, nowS + Math.min(b1, b0 * 2 ** (this.fails - 1)));
      }
    }
    return r;
  }
  /** Failures in a row (0 after a success). */
  get failures() { return this.fails; }
}

/** Radar for the timeline: the latest composite while the timeline is at (or
 *  past) now, and IEM's past composites (its WMS takes any 5 min time) when
 *  it's scrubbed or played back, cached, one frame ahead of playback
 *  prefetched. Between two frames it cross-fades their rain, so cells glide
 *  rather than jump. Polls IEM for the latest time every couple of minutes
 *  (two small requests per 5 min while you stay at now). Every request goes
 *  through one RequestGate (one at a time, one per 2 s, backing off on
 *  failure); meanwhile the forecast stands. Nothing at all outside the
 *  radar's reach. */
export class RadarFeed {
  /** bumped on each new frame (or when they're dropped) */
  version = 0;
  /** when the latest composite is valid (unix s), null until known */
  latest: number | null = null;
  /** playback rate (sim s per wall s), smoothed */
  rate = 0;
  private frames = new Map<number, RadarFrame>();
  private missing = new Map<number, number>();
  private pending = new Set<number>();
  readonly gate: RequestGate;
  private box: Box | null = null;
  private reach = false;
  private cover: Float32Array | null = null;
  private checkedAt = -Infinity;
  private last: [sim: number, wall: number] | null = null;
  private mix: RadarFrame | null = null;

  constructor(private size = 128, private pollS = 150,
    private fetchFrame: typeof fetchRadar = fetchRadar, private latestTime: typeof latestRadarTime = latestRadarTime,
    gate?: RequestGate) {
    this.gate = gate ?? new RequestGate();
  }

  /** Call often (cheap): the box the field covers, wall-clock unix seconds, and the timeline's time. */
  want(box: Box, nowS: number, simT = nowS) {
    const b = this.box;
    if (!b || b.lon0 !== box.lon0 || b.lat0 !== box.lat0 || b.lon1 !== box.lon1 || b.lat1 !== box.lat1) {
      this.box = { ...box };
      this.reach = boxHasRadar(box.lon0, box.lat0, box.lon1, box.lat1);
      this.cover = null;
      this.missing.clear();
      this.pending = new Set();
      if (this.frames.size) { this.frames.clear(); this.version++; }
    }
    if (this.last) {
      const [s, w] = this.last, dw = nowS - w;
      // A jump of over an hour in one call is a scrub, not playback.
      if (Math.abs(simT - s) > 3600) this.rate = 0;
      else if (dw > 0) this.rate += ((simT - s) / dw - this.rate) * Math.min(1, dw * 2);
    }
    this.last = [simT, nowS];
    if (!this.reach || !this.gate.ready(nowS)) return;
    if (nowS - this.checkedAt >= this.pollS) {
      this.checkedAt = nowS;
      void this.poll(nowS);
      return;
    }
    for (const t of this.wanted(simT, nowS)) {
      if (this.frames.has(t) || this.pending.has(t) || (this.missing.get(t) ?? -Infinity) > nowS) continue;
      void this.load(this.box!, t, nowS);
      return;
    }
  }

  /** Spacing of the frames asked for: every 5 min while slow, sparser while
   *  playing fast so playback needs no more than the gate allows (one frame
   *  per RADAR_GAP_S of wall time), at most 6 h. Past RADAR_BLEND_MAX_S apart
   *  frames aren't blended: the nearer stands and fades. */
  step() {
    const s = Math.ceil((Math.abs(this.rate) * RADAR_GAP_S) / RADAR_STEP_S) * RADAR_STEP_S;
    return Math.min(6 * 3600, Math.max(RADAR_STEP_S, s));
  }

  /** Frame times to have for the timeline at simT, most needed first. */
  wanted(simT: number, nowS: number): number[] {
    const L = this.latest;
    if (L === null) return [];
    // At or past the latest: it stands (radarWeight fades it into the forecast).
    if (simT >= L) return [L];
    if (simT < nowS - RADAR_PAST_S) return [];
    const step = this.step(), a = Math.floor(simT / step) * step, b = Math.min(L, a + step);
    const out = [a, b], dir = Math.sign(this.rate);
    // One frame ahead of playback; none when paused.
    if (dir > 0 && b + step <= L) out.push(b + step);
    if (dir < 0) out.push(a - step);
    return out;
  }

  /** The radar for the timeline at t: the frames either side cross-faded,
   *  or the nearest (radarWeight fades it by its distance from t). The
   *  returned frame is reused by the next call. */
  at(t: number): RadarFrame | null {
    let lo: RadarFrame | null = null, hi: RadarFrame | null = null;
    for (const f of this.frames.values()) {
      if (f.time <= t && (!lo || f.time > lo.time)) lo = f;
      if (f.time >= t && (!hi || f.time < hi.time)) hi = f;
    }
    if (!lo || !hi || lo === hi) return lo ?? hi;
    const gap = hi.time - lo.time, k = (t - lo.time) / gap;
    if (gap > RADAR_BLEND_MAX_S) return k <= 0.5 ? lo : hi;
    const n = lo.rain.length;
    const mix = this.mix?.rain.length === n ? this.mix : (this.mix = { ...lo, rain: new Float32Array(n), spread: new Float32Array(n) });
    const sl = radarSpread(lo), sh = radarSpread(hi), ms = mix.spread!;
    for (let i = 0; i < n; i++) {
      mix.rain[i] = lo.rain[i] + (hi.rain[i] - lo.rain[i]) * k;
      ms[i] = sl[i] + (sh[i] - sl[i]) * k;
    }
    mix.lon0 = lo.lon0; mix.lat0 = lo.lat0; mix.lon1 = lo.lon1; mix.lat1 = lo.lat1;
    mix.w = lo.w; mix.h = lo.h; mix.cover = lo.cover; mix.time = t;
    return mix;
  }

  /** Times held (for tests and the debug overlay). */
  held() { return [...this.frames.keys()].sort((a, b) => a - b); }

  private async poll(nowS: number) {
    // Offline, blocked or slow: the gate backs off, and the poll comes round again.
    const t = await this.gate.run(nowS, () => this.latestTime());
    if (t !== null) this.latest = t;
  }

  private async load(box: Box, t: number, nowS: number) {
    const pending = this.pending;
    pending.add(t);
    try {
      const f = await this.gate.run(nowS, () => this.fetchFrame(box, this.size, this.size, t, this.cover ?? undefined));
      if (this.box !== box) return;
      if (!f) { this.missing.set(t, nowS + RETRY_S); return; }
      this.cover ??= f.cover;
      this.frames.set(t, f);
      this.evict();
      this.version++;
    } finally {
      pending.delete(t);
    }
  }

  /** Over the cache size: drop the frames furthest from the timeline (never the latest). */
  private evict() {
    if (this.frames.size <= CACHE) return;
    const t = this.last?.[0] ?? 0;
    const order = [...this.frames.keys()].filter((k) => k !== this.latest).sort((a, b) => Math.abs(b - t) - Math.abs(a - t));
    for (const k of order.slice(0, this.frames.size - CACHE)) this.frames.delete(k);
  }
}
