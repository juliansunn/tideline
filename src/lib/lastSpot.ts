// The explore view remembers where you were (cookie, read by the home page
// on the server so it can send you straight back there).

export const LAST_SPOT_COOKIE = 'tl_last';
export const DEFAULT_SPOT = { lat: 36.9547, lon: -122.0251, name: 'Santa Cruz' };

/** A place name, minus junk an old link left on it (",tiles=google" and the like). */
export function cleanName(name?: string | null) {
  const n = (name ?? '').replace(/[,&?]\s*[a-z_]+=.*$/i, '').trim().slice(0, 80);
  return n || undefined;
}

/** Older links stored the starting coordinates as a permanent place name. */
export function explicitName(name?: string | null) {
  const n = cleanName(name);
  return n && /^\d{1,2}\.\d{3}°[NS] \d{1,3}\.\d{3}°[EW]$/.test(n) ? undefined : n;
}

export function exploreHref(lat: number, lon: number, name?: string) {
  const n = explicitName(name);
  return `/explore/${lat.toFixed(4)},${lon.toFixed(4)}${n ? `?name=${encodeURIComponent(n)}` : ''}`;
}

/** Cookie value "lat,lon,name" → spot, or null when missing or malformed. */
export function parseLastSpot(v: string | undefined | null) {
  if (!v) return null;
  const [a, b, ...rest] = decodeURIComponent(v).split(',');
  const lat = Number(a), lon = Number(b);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const name = explicitName(rest.join(','));
  return { lat, lon, name };
}

export function lastSpotCookie(lat: number, lon: number, name?: string) {
  const v = encodeURIComponent(`${lat.toFixed(4)},${lon.toFixed(4)},${explicitName(name) ?? ''}`);
  return `${LAST_SPOT_COOKIE}=${v}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
}
