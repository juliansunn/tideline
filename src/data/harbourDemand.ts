// Typical harbour traffic by hour, weekday and weather: how many of a
// marina's boats go out on a day, when they leave and come back, and how the
// weather keeps them in. A prediction from usual patterns (busy weekend
// mornings, a few weekday outings, an evening race on Wednesdays, fishing
// boats out before dawn), not live data; like the road traffic's
// typical-hour model (roadDemand.ts). Pure functions: the sim
// (src/sim/boats/harbourTraffic.ts) turns them into trips.

export type Outing = 'sail' | 'motor' | 'runabout' | 'fishing';

/** Share of a marina's boats that go out on a day, by weekday (0 Sunday). Most boats sit in their slips most days. */
const DAILY = [0.085, 0.025, 0.022, 0.03, 0.025, 0.035, 0.1];

/** When leisure boats leave, hour by hour from midnight (relative weights). */
const LEAVE_WEEKDAY = [0, 0, 0, 0, 0, 0, 0.2, 0.5, 0.8, 1, 1, 1, 1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.3, 0.1, 0, 0, 0, 0];
const LEAVE_WEEKEND = [0, 0, 0, 0, 0, 0, 0.3, 1.2, 2, 2.2, 2, 1.5, 1.2, 1, 0.8, 0.6, 0.4, 0.25, 0.1, 0, 0, 0, 0, 0];
/** Fishing boats: out before dawn, any day. */
const LEAVE_FISHING = [0, 0, 0, 0.3, 1, 1.5, 1.2, 0.6, 0.3, 0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/** Wednesday evening: the beer-can race (sailboats out 17-18, back by dark). */
export const RACE_DAY = 3, RACE_HOUR = 17.5;

function pickHour(w: number[], u: number) {
  let total = 0;
  for (const x of w) total += x;
  let t = u * total;
  for (let h = 0; h < 24; h++) {
    if (t < w[h]) return h + t / w[h];
    t -= w[h];
  }
  return 12;
}

/** Outings on a day from a marina with this many boats (expected count; weather not applied). */
export function outingsPerDay(slips: number, day: number) {
  return slips * DAILY[((day % 7) + 7) % 7];
}

/** When an outing leaves (local hour, fractional) and how long it lasts (h), from uniform randoms u1, u2. */
export function schedule(type: Outing, day: number, u1: number, u2: number): { leave: number; hours: number } {
  if (type === 'fishing') return { leave: pickHour(LEAVE_FISHING, u1), hours: 6 + 4 * u2 };
  const weekend = day === 0 || day === 6;
  const leave = pickHour(weekend ? LEAVE_WEEKEND : LEAVE_WEEKDAY, u1);
  // Back before dark for most: a short sail late in the day.
  const hours = Math.min(1.5 + 4.5 * u2 * u2 + 1, Math.max(1, 20 - leave));
  return { leave, hours };
}

/** Weather now: wind (m/s), rain (0..1, the sky's intensity), combined significant wave height (m) where the boats go. */
export type SeaState = { windMs: number; rain: number; hs: number };

const ramp = (x: number, a: number, b: number) => Math.min(1, Math.max(0, (x - a) / (b - a)));

/** Share of the usual boats that still go out in this weather (0..1): fewer in
 *  strong wind, rain or a big sea; fishing boats are the hardiest, small open
 *  boats the least. */
export function weatherFactor(type: Outing, w: SeaState) {
  const [w0, w1, s0, s1] = type === 'fishing' ? [10, 17, 2.5, 4.5] : type === 'sail' ? [9, 15, 2, 3.5] : type === 'motor' ? [8, 14, 1.8, 3.2] : [6, 11, 1.2, 2.5];
  const wind = 1 - ramp(w.windMs, w0, w1);
  const sea = 1 - ramp(w.hs, s0, s1);
  const rain = 1 - (type === 'fishing' ? 0.4 : 0.85) * Math.min(1, Math.max(0, w.rain));
  return wind * sea * rain;
}

/** Speeds (m/s): in a channel or marina (no wake) and in open water. */
export const SPEED: Record<Outing, { channel: number; open: number }> = {
  sail: { channel: 2.4, open: 3.2 }, motor: { channel: 2.6, open: 8 }, runabout: { channel: 2.6, open: 10 }, fishing: { channel: 2.6, open: 4.5 },
};

/** Local hour (fractional), weekday (0 Sunday) and day number (days since 1970-01-01 local) at time t (s), given the zone's offset (s). */
export function localDay(t: number, offset: number) {
  const lt = t + offset, n = Math.floor(lt / 86400);
  return { n, day: (((n + 4) % 7) + 7) % 7, hour: (lt - n * 86400) / 3600 };
}

/** A zone's offset from UTC (s) at time t, from a local clock reading (hour, fractional; to the minute). */
export function zoneOffset(t: number, localHour: number) {
  const utc = ((t % 86400) + 86400) % 86400, loc = localHour * 3600 + (((t % 60) + 60) % 60);
  let off = loc - utc;
  off -= Math.round(off / 86400) * 86400; // to (-12 h, 12 h]
  return Math.round(off / 900) * 900; // zones are whole quarter-hours
}

// ---- holidays (#95) ----

/** US public holidays and the days around them that timetables treat specially, by day number (days since
 *  1970-01-01): a name, or null. A fixed-date holiday on a weekend also names its observed weekday
 *  (name + ':obs': the Friday before a Saturday, the Monday after a Sunday). */
export function holidayOf(n: number): string | null {
  const d = new Date(n * 86400000), m = d.getUTCMonth() + 1, day = d.getUTCDate(), wd = d.getUTCDay();
  const fixed = (mm: number, dd: number) => FIXED.find((f) => f[0] === mm && f[1] === dd)?.[2] ?? null;
  const at = (k: number) => { const e = new Date((n + k) * 86400000); return fixed(e.getUTCMonth() + 1, e.getUTCDate()); };
  const f = fixed(m, day);
  if (f) return f;
  if (wd === 5 && at(1) && OBSERVED.has(at(1)!)) return at(1) + ':obs';
  if (wd === 1 && at(-1) && OBSERVED.has(at(-1)!)) return at(-1) + ':obs';
  const nth = Math.ceil(day / 7), last = new Date(Date.UTC(d.getUTCFullYear(), m, 0)).getUTCDate() - day < 7;
  if (wd === 1 && m === 1 && nth === 3) return 'mlk';
  if (wd === 1 && m === 2 && nth === 3) return 'presidents';
  if (wd === 1 && m === 5 && last) return 'memorial';
  if (wd === 1 && m === 9 && nth === 1) return 'labor';
  if (wd === 1 && m === 10 && nth === 2) return 'indigenous';
  if (wd === 4 && m === 11 && nth === 4) return 'thanksgiving';
  if (wd === 5 && m === 11 && Math.ceil((day - 1) / 7) === 4) return 'thanksgiving+1';
  return null;
}
const FIXED: Array<[number, number, string]> = [[1, 1, 'newyear'], [6, 19, 'juneteenth'], [7, 4, 'independence'], [11, 11, 'veterans'], [12, 24, 'christmaseve'], [12, 25, 'christmas'], [12, 31, 'newyearseve']];
const OBSERVED = new Set(['newyear', 'juneteenth', 'independence', 'veterans', 'christmas']);
/** Days people are at home with family rather than out on the water. */
const HOME = new Set(['thanksgiving', 'christmaseve', 'christmas', 'christmas:obs']);

/** The weekday whose boating a day follows: a public holiday is a Sunday on the water (but for the family ones). */
export function demandDay(day: number, holiday: string | null) {
  return holiday && !HOME.has(holiday) ? 0 : day;
}

/** A ferry feed's service (baked by scripts/build-harbour-traffic.ts): weekday mask (bit 0 Sunday) between
 *  days s and e, days added (a) and removed (x), days as day numbers. */
export type Service = { f: number; m: number; s: number; e: number; a?: number[]; x?: number[] };
/** Whether a service runs on day n (its calendar, then calendar_dates' exceptions). */
export function serviceRuns(v: Service, n: number) {
  if (v.x?.includes(n)) return false;
  if (v.a?.includes(n)) return true;
  return n >= v.s && n <= v.e && !!(v.m & (1 << ((((n + 4) % 7) + 7) % 7)));
}
/** The day of a feed's timetable to run on day n: n itself inside the feed's days [r0, r1]; outside, the
 *  same holiday in the feed (a holiday runs its holiday timetable), else the nearest same weekday that
 *  isn't a holiday. */
export function feedDay(r: [number, number], n: number) {
  if (n >= r[0] && n <= r[1]) return n;
  const h = holidayOf(n);
  if (h) {
    let best = -1;
    for (let d = r[0]; d <= r[1]; d++) if (holidayOf(d) === h && (best < 0 || Math.abs(d - n) < Math.abs(best - n))) best = d;
    if (best >= 0) return best;
  }
  const step = n > r[1] ? -7 : 7;
  let d = n + step * Math.ceil((n > r[1] ? n - r[1] : r[0] - n) / 7);
  for (let i = 0; i < 6 && holidayOf(d) && d + step >= r[0] && d + step <= r[1]; i++) d += step;
  return d;
}
