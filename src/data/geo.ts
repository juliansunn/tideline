export const toRad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in km. */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Rounds to a 0.05° grid (about 5 km): the cache key for per-spot data. */
export const snap = (x: number) => Math.round(x * 20) / 20;

export function parseLatLon(lat: string | null, lon: string | null): { lat: number; lon: number } | null {
  const a = Number(lat);
  const b = Number(lon);
  if (lat === null || lon === null || !Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) return null;
  return { lat: a, lon: b };
}

export function nearest<T extends { lat: number; lon: number }>(items: T[], lat: number, lon: number, k = 1): Array<T & { distanceKm: number }> {
  return items
    .map((it) => ({ ...it, distanceKm: distanceKm(lat, lon, it.lat, it.lon) }))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, k);
}
