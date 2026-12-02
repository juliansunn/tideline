// The explore view remembers where you were (cookie, read by the home page
// on the server so it can send you straight back there).

export const LAST_SPOT_COOKIE = 'tl_last';
export const DEFAULT_SPOT = { lat: 36.9547, lon: -122.0251, name: 'Santa Cruz' };

export function exploreHref(lat: number, lon: number, name?: string) {
  return `/explore/${lat.toFixed(4)},${lon.toFixed(4)}${name ? `?name=${encodeURIComponent(name.slice(0, 80))}` : ''}`;
}

/** Cookie value "lat,lon,name" → spot, or null when missing or malformed. */
export function parseLastSpot(v: string | undefined | null) {
  if (!v) return null;
  const [a, b, ...rest] = decodeURIComponent(v).split(',');
  const lat = Number(a), lon = Number(b);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const name = rest.join(',').slice(0, 80) || undefined;
  return { lat, lon, name };
}

export function lastSpotCookie(lat: number, lon: number, name?: string) {
  const v = encodeURIComponent(`${lat.toFixed(4)},${lon.toFixed(4)},${(name ?? '').slice(0, 80)}`);
  return `${LAST_SPOT_COOKIE}=${v}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
}
