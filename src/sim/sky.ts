// Sun and moon positions (low-precision almanac formulas, ~1°), and the sky
// state they imply together with the weather: light colours, sky gradient,
// fog distance, clouds, rain and wind. Everything the renderer needs to turn
// a time and a forecast hour into a look.

const RAD = Math.PI / 180;
const sin = (d: number) => Math.sin(d * RAD);
const cos = (d: number) => Math.cos(d * RAD);

export type AltAz = { alt: number; az: number }; // degrees; az from north, clockwise

function daysJ2000(t: number) {
  return t / 86400 + 2440587.5 - 2451545.0;
}

function equatorialToHorizontal(ra: number, dec: number, t: number, lat: number, lon: number): AltAz {
  const d = daysJ2000(t);
  const gmst = (280.46061837 + 360.98564736629 * d) % 360;
  const H = gmst + lon - ra;
  const alt = Math.asin(sin(lat) * sin(dec) + cos(lat) * cos(dec) * cos(H)) / RAD;
  const az = Math.atan2(-cos(dec) * sin(H), sin(dec) * cos(lat) - cos(dec) * cos(H) * sin(lat)) / RAD;
  return { alt, az: (az + 360) % 360 };
}

function eclipticToEquatorial(lambda: number, beta: number, d: number) {
  const e = 23.439 - 0.00000036 * d;
  const x = cos(beta) * cos(lambda);
  const y = cos(e) * cos(beta) * sin(lambda) - sin(e) * sin(beta);
  const z = sin(e) * cos(beta) * sin(lambda) + cos(e) * sin(beta);
  return { ra: Math.atan2(y, x) / RAD, dec: Math.asin(z) / RAD };
}

export function sunEquatorial(t: number) {
  const d = daysJ2000(t);
  const g = 357.529 + 0.98560028 * d;
  const q = 280.459 + 0.98564736 * d;
  const L = q + 1.915 * sin(g) + 0.02 * sin(2 * g);
  return eclipticToEquatorial(L, 0, d);
}

export function moonEquatorial(t: number) {
  const d = daysJ2000(t);
  const T = d / 36525;
  const lambda = 218.32 + 481267.881 * T
    + 6.29 * sin(135.0 + 477198.87 * T) - 1.27 * sin(259.3 - 413335.36 * T)
    + 0.66 * sin(235.7 + 890534.22 * T) + 0.21 * sin(269.9 + 954397.74 * T)
    - 0.19 * sin(357.5 + 35999.05 * T) - 0.11 * sin(186.5 + 966404.03 * T);
  const beta = 5.13 * sin(93.3 + 483202.02 * T) + 0.28 * sin(228.2 + 960400.89 * T)
    - 0.28 * sin(318.3 + 6003.15 * T) - 0.17 * sin(217.6 - 407332.21 * T);
  return eclipticToEquatorial(lambda, beta, d);
}

export function sunPosition(t: number, lat: number, lon: number): AltAz {
  const { ra, dec } = sunEquatorial(t);
  return equatorialToHorizontal(ra, dec, t, lat, lon);
}

/** Bracket the next sunrise or sunset, then refine to the first second
 * across the horizon. A rolling ten-minute search alone drifts as time plays. */
export function nextSunEvent(from: number, lat: number, lon: number) {
  const above = (t: number) => sunPosition(t, lat, lon).alt > -0.83;
  const up = above(from);
  for (let dt = 600; dt <= 26 * 3600; dt += 600) {
    let hi = Math.ceil(from + dt);
    if (above(hi) === up) continue;
    let lo = hi - 600;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (above(mid) === up) lo = mid;
      else hi = mid;
    }
    return { from, up, at: hi };
  }
  return { from, up, at: null };
}

export function moonPosition(t: number, lat: number, lon: number): AltAz {
  const { ra, dec } = moonEquatorial(t);
  return equatorialToHorizontal(ra, dec, t, lat, lon);
}

/** World direction (x east, y up, z south) toward an alt/az. */
export function toWorld({ alt, az }: AltAz): [number, number, number] {
  return [sin(az) * cos(alt), sin(alt), -cos(az) * cos(alt)];
}

/** Wind-driven surface travel in metres. xy is displacement in world space,
 *  z is distance for the wind-aligned bands. Integrate the mean wind so a
 *  gust or forecast update never moves the whole history of the surface. */
export function advanceWaterTravel(travel: { x: number; y: number; z: number }, wind: [number, number], dt: number) {
  const speed = Math.hypot(...wind);
  const scale = Math.min(0.03, 1 / Math.max(1, speed)) * dt;
  travel.x += wind[0] * scale;
  travel.y += wind[1] * scale;
  travel.z += speed * scale;
}

/** Gust factor (peak gust over mean wind, 1..2). A gust under the wind (a
 *  sandbox wind over the forecast's gusts) or none: a typical 1.35. */
export function gustRatio(windMs: number, gustMs?: number | null) {
  if (gustMs == null || !(windMs > 0.5) || gustMs < windMs) return 1.35;
  return Math.min(2, gustMs / windMs);
}

export type Weather = { humidityPct?: number; cloud: number; rainMm: number; windMs: number; windFrom: number; visKm: number; gustMs?: number };
export const CLEAR: Weather = { cloud: 0.15, rainMm: 0, windMs: 4, windFrom: 270, visKm: 30 };

/** Measured wind folded into the forecast's: the measurement at its time,
 *  easing back to the forecast a couple of hours away. Calm keeps the forecast's direction. */
export function blendWind(w: Weather, obs: { ms: number; from: number | null; observed: number } | null | undefined, t: number): Weather {
  if (!obs) return w;
  const k = Math.exp(-Math.abs(t - obs.observed) / (2 * 3600));
  const from = obs.from ?? w.windFrom;
  const dd = ((((from - w.windFrom) % 360) + 540) % 360) - 180;
  return { ...w, windMs: w.windMs + (obs.ms - w.windMs) * k, windFrom: (w.windFrom + dd * k + 360) % 360 };
}

type RGB = [number, number, number];
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const scale = (a: RGB, k: number): RGB => [a[0] * k, a[1] * k, a[2] * k];
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export type SkyState = {
  key: [number, number, number]; // key light direction (sun by day, moon by night)
  keyColor: RGB;
  sunDir: [number, number, number];
  moonDir: [number, number, number];
  moonLit: number; // illuminated fraction 0..1
  zenith: RGB;
  horizon: RGB;
  ambient: RGB;
  /** twilight glow low in the sky toward the sun, after sunset and before sunrise */
  glow: RGB;
  /** how much the key light glitters on water: 1 for the sun; the moon's lit share at night (its readable-night floor doesn't) */
  keyGlint: number;
  night: number; // 0 day .. 1 full night (stars)
  cloud: number;
  rain: number; // 0..1 intensity
  wind: [number, number]; // m/s toward x, z
  gust: number; // gusts over the mean wind (gustRatio), for the sea's gusty patches
  fogNear: number;
  fogFar: number;
  rayleigh: number; // clear-air share of optical depth
  marine: number; // extra low-level mist
  mieGlow: number; // forward scatter at the sun
};

export function skyState(sun: AltAz, moon: AltAz, moonPhase: number, w: Weather, coastal = false): SkyState {
  const el = sun.alt;
  const day = smooth(-4, 8, el);
  const golden = Math.exp(-(((el - 3) / 7) ** 2)); // low sun: warm light and sky
  const cloud = Math.min(1, Math.max(0, w.cloud));
  const overcast = smooth(0.55, 1, cloud);
  const moonLit = (1 - Math.cos(2 * Math.PI * moonPhase)) / 2;
  const moonUp = smooth(-2, 6, moon.alt);

  let sunColor: RGB = mix([1.0, 0.95, 0.88], [1.0, 0.56, 0.3], golden);
  sunColor = scale(sunColor, smooth(-1.5, 2.5, el) * (1 - 0.8 * overcast) * (1.05 + 0.25 * golden));
  // Night is lifted well above physical darkness so the coast stays readable:
  // a faint blue key even with no moon, brighter with a high, full one.
  const moonColor = scale([0.55, 0.64, 0.85], (0.16 + 0.34 * moonLit * moonUp) * (1 - 0.6 * overcast));
  const useSun = el > -3;

  // Twilight: with the sun just down the sky stays blue for a while (the
  // blue hour), darkening through nautical twilight.
  const tw = smooth(-10, -0.5, el);
  const clearZen = mix(mix([0.035, 0.055, 0.11], [0.08, 0.13, 0.3], tw), mix([0.17, 0.37, 0.66], [0.12, 0.2, 0.4], golden), day);
  const clearHor = mix(mix([0.09, 0.12, 0.19], [0.3, 0.31, 0.44], tw), mix([0.62, 0.72, 0.8], [0.95, 0.6, 0.38], golden), day);
  const grey = scale([0.56, 0.6, 0.64], 0.15 + 0.85 * Math.max(day, 0.45 * tw));
  // The afterglow on the sun's side: strongest a couple of degrees down.
  const glowK = Math.exp(-(((el + 2.5) / 3.5) ** 2)) * (1 - smooth(-1, 4, el)) * (1 - 0.85 * overcast);
  const glow = scale([1.0, 0.42, 0.18], 0.6 * glowK);
  const zenith = mix(clearZen, scale(grey, 0.85), overcast * 0.9);
  const horizon = mix(clearHor, grey, overcast * 0.85);
  const ambient = mix(scale(mix(zenith, horizon, 0.5), 0.9 + 0.35 * golden * day), scale(grey, 0.9), overcast * 0.5);

  const nightLift = (1 - day) * (1 - 0.5 * tw); // ambient floor at dusk and night
  const rain = smooth(0, 6, w.rainMm);
  const visM = Math.min(40000, Math.max(600, w.visKm * 1000)) * (1 - 0.25 * rain);
  // Forecast visibility already includes aerosol extinction. Estimate its
  // share instead of adding a second column of haze on top of that forecast.
  const humid = smooth(72, 98, w.humidityPct ?? 60);
  const clear = smooth(3000, 32000, visM) * (1 - 0.65 * humid);
  const morning = smooth(-5, 4, el) * (1 - smooth(9, 26, el)) * smooth(-0.1, 0.25, sin(sun.az));
  const marine = coastal ? morning * humid * (1 - rain) * (1 - smooth(18000, 40000, visM)) : 0;
  const to = (w.windFrom + 180) * RAD; // wind blows toward
  return {
    key: useSun ? toWorld({ alt: Math.max(el, 1.5), az: sun.az }) : toWorld({ alt: Math.max(moon.alt, 5), az: moon.az }),
    keyColor: useSun ? sunColor : moonColor,
    sunDir: toWorld(sun),
    moonDir: toWorld(moon),
    moonLit,
    zenith,
    horizon,
    ambient: [0, 1, 2].map((i) => ambient[i] + moonColor[i] * 0.3 + [0.13, 0.16, 0.24][i] * nightLift) as RGB,
    glow,
    keyGlint: useSun ? 1 : moonLit * moonUp * (1 - 0.6 * overcast),
    night: 1 - smooth(-13, -5, el),
    cloud,
    rain,
    wind: [Math.sin(to) * w.windMs, -Math.cos(to) * w.windMs],
    gust: gustRatio(w.windMs, w.gustMs),
    fogNear: Math.min(400, visM * 0.1),
    fogFar: visM,
    rayleigh: clear * (1 - overcast) * day,
    marine,
    mieGlow: (0.62 + 0.48 * (1 - clear)) * (1 - 0.7 * cloud) * smooth(-3, 1, el),
  };
}

type HourLike = { t: number; humidityPct?: number | null; gustMs?: number | null; cloud: number | null; visKm: number | null; precipMm: number | null; windMs: number | null; windDir: number | null };

/** Weather at time t from hourly forecast rows (linear between hours). */
export function weatherAt(hours: HourLike[], t: number): Weather | null {
  if (!hours.length) return null;
  let i = hours.findIndex((h) => h.t > t);
  if (i === -1) i = hours.length - 1;
  const b = hours[i];
  const a = hours[Math.max(0, i - 1)];
  const f = b.t === a.t ? 0 : Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
  const lerp = (x: number | null, y: number | null, dflt: number) => (x ?? y ?? dflt) + ((y ?? x ?? dflt) - (x ?? y ?? dflt)) * f;
  const da = a.windDir ?? b.windDir ?? 270;
  const db = b.windDir ?? da;
  const dd = ((((db - da) % 360) + 540) % 360) - 180;
  return {
    cloud: lerp(a.cloud, b.cloud, 20) / 100,
    rainMm: lerp(a.precipMm, b.precipMm, 0),
    windMs: lerp(a.windMs, b.windMs, 4),
    ...(a.gustMs != null || b.gustMs != null ? { gustMs: lerp(a.gustMs ?? null, b.gustMs ?? null, 0) } : {}),
    windFrom: (da + dd * f + 360) % 360,
    humidityPct: lerp(a.humidityPct ?? null, b.humidityPct ?? null, 60),
    visKm: lerp(a.visKm, b.visKm, 30),
  };
}

/** Phase (0 new, 0.5 full) as a name and the lit percentage, e.g. "Waxing gibbous, 78% lit". */
export function moonPhaseName(phase: number): string {
  const p = ((phase % 1) + 1) % 1;
  const lit = Math.round(((1 - Math.cos(2 * Math.PI * p)) / 2) * 100);
  const names = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];
  return `${names[Math.round(p * 8) % 8]}, ${lit}% lit`;
}

/** Share of windows lit at night by local (solar) time: most in the evening,
 *  few in the small hours. t: unix seconds; lon: degrees east. */
export function litShare(t: number, lon: number) {
  const h = ((((t / 3600 + lon / 15) % 24) + 24) % 24);
  // hour → share, linear between (wraps at 24)
  const K: Array<[number, number]> = [[0, 0.12], [2, 0.05], [4.5, 0.04], [6, 0.12], [8, 0.1], [17, 0.22], [19, 0.3], [22, 0.24], [24, 0.12]];
  for (let i = 1; i < K.length; i++) {
    const [h0, s0] = K[i - 1], [h1, s1] = K[i];
    if (h <= h1) return s0 + ((s1 - s0) * (h - h0)) / (h1 - h0);
  }
  return K[0][1];
}
