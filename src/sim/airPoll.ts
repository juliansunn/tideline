// When to ask for live planes, and how far to carry one between answers.
// adsb.lol allows 500 requests a day per address, so this asks seldom and
// dead reckoning fills the gaps.

/** Between requests while you stay around one place (ms): about 4 hours on 500 a day. */
export const AIR_MS = 30_000;
/** Sooner, but never faster than this, once you've left the area last asked about. */
export const AIR_MOVED_MS = 10_000;
/** After a failure that isn't the limit. */
export const AIR_RETRY_MS = 30_000;
/** While the limit is reached, check with our own server at least this often. */
const AIR_REST_MAX_MS = 300_000;

export type AirAsk = { at: number; lat: number; lon: number; nm: number };

/** Is it time to ask? last: the previous request; blockedUntil: from wait(). */
export function airDue(now: number, last: AirAsk | null, blockedUntil: number, lat: number, lon: number, nm: number): boolean {
  if (now < blockedUntil) return false;
  if (!last) return true;
  const since = now - last.at;
  if (since >= AIR_MS) return true;
  if (since < AIR_MOVED_MS) return false;
  const dLon = ((lon - last.lon + 540) % 360) - 180;
  const moved = Math.hypot(lat - last.lat, dLon * Math.cos((lat * Math.PI) / 180)) * 60; // nautical miles
  return moved > last.nm / 2 || nm > last.nm * 1.5;
}

/** How long (ms) to leave it when told the limit resets in restS seconds. */
export const airRestMs = (restS: number) => Math.max(AIR_MOVED_MS, Math.min(AIR_REST_MAX_MS, restS * 1000));

/** Seconds to carry a plane on from a fix this old: along its track, and up or
 *  down. Climbs level off sooner than courses change, and a taxiing plane soon turns. */
export function coast(age: number, onGround: boolean): { along: number; climb: number } {
  const a = Math.max(0, age);
  return onGround ? { along: Math.min(a, 10), climb: 0 } : { along: Math.min(a, 90), climb: Math.min(a, 30) };
}
