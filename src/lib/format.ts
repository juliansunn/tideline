// Display helpers. US audience: feet, knots/mph, °F, with metric where it helps.

export const FT = 0.3048;
export const ft = (m: number | null | undefined, digits = 1) => (m == null ? '—' : `${(m / FT).toFixed(digits)} ft`);
export const kt = (ms: number | null | undefined) => (ms == null ? '—' : `${Math.round(ms * 1.94384)} kt`);
export const mph = (ms: number | null | undefined) => (ms == null ? '—' : `${Math.round(ms * 2.23694)} mph`);
export const degF = (c: number | null | undefined) => (c == null ? '—' : `${Math.round((c * 9) / 5 + 32)}°F`);
export const miles = (km: number | null | undefined) => (km == null ? '—' : `${km >= 16 ? '10+' : (km * 0.621371).toFixed(1)} mi`);

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (deg: number | null | undefined) => (deg == null ? '—' : POINTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]);

export function coordLabel(lat: number, lon: number) {
  return `${Math.abs(lat).toFixed(3)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(3)}°${lon >= 0 ? 'E' : 'W'}`;
}

/** WMO weather interpretation codes, as Open-Meteo reports them. */
export function sky(code: number | null | undefined, cloud: number | null | undefined): string {
  if (code == null) return cloud == null ? '—' : cloud < 20 ? 'Clear' : cloud < 60 ? 'Partly cloudy' : 'Cloudy';
  if (code === 0) return 'Clear';
  if (code <= 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code >= 61 && code <= 67) return 'Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Showers';
  if (code >= 85 && code <= 86) return 'Snow showers';
  if (code >= 95) return 'Thunderstorms';
  return '—';
}

/** A surf report style range: 4.6 ft -> "3–5 ft". */
export function surfRange(ft: number) {
  if (ft < 0) return 'No data';
  if (ft < 1) return 'Flat';
  if (ft < 2) return '1–2 ft';
  const hi = Math.round(ft * 1.1);
  return `${Math.max(1, Math.round(ft * 0.75))}–${hi} ft`;
}
