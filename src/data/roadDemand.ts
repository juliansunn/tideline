// Typical road traffic by class, hour and weekday: a prediction from usual
// daily patterns (twin commute peaks on weekdays, one broad midday hump at
// weekends), not live data. Speeds follow volume over capacity with a
// steep fall-off past capacity, so freeways crawl at rush hour while side
// streets stay quiet.

export type RoadClass = 'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'minor' | 'ramp';

/** Free-flow speed (m/s). */
const FREE: Record<RoadClass, number> = { motorway: 29, trunk: 24, primary: 16, secondary: 14, tertiary: 12, minor: 9, ramp: 16 };
/** Effective capacity per lane (vehicles/h, signals included). */
const CAP: Record<RoadClass, number> = { motorway: 2000, trunk: 1700, primary: 800, secondary: 650, tertiary: 450, minor: 220, ramp: 1200 };
/** Volume over capacity in the busiest hour. */
const PEAK: Record<RoadClass, number> = { motorway: 1.15, trunk: 1.0, primary: 0.88, secondary: 0.78, tertiary: 0.62, minor: 0.35, ramp: 0.95 };
/** Share of the busiest hour's volume, hour by hour from midnight. */
// Early morning builds late and fast (few cars before 6, the rush at 7-9),
// nights are nearly empty, midday a steady half of the peak.
const WEEKDAY = [0.06, 0.04, 0.03, 0.03, 0.05, 0.12, 0.3, 0.7, 1.0, 0.72, 0.52, 0.52, 0.58, 0.56, 0.6, 0.78, 0.95, 1.0, 0.88, 0.55, 0.38, 0.3, 0.2, 0.11];
const WEEKEND = [0.14, 0.1, 0.07, 0.05, 0.04, 0.06, 0.1, 0.18, 0.3, 0.45, 0.58, 0.65, 0.68, 0.68, 0.66, 0.64, 0.62, 0.58, 0.5, 0.42, 0.36, 0.3, 0.24, 0.18];
/** Jam density (one car per this many metres of lane). */
const JAM_M = 7.5;

export type Demand = {
  /** volume over capacity */
  vc: number;
  /** m/s */
  speed: number;
  /** metres from one car to the next in a lane */
  gap: number;
  /** how fast it moves (the traffic-map colour: green to dark red) */
  level: 'light' | 'moderate' | 'heavy' | 'jammed';
  /** how many cars there are: free-flowing at 2 am is a near-empty road, at 4 pm a steady stream */
  volume: 'almost none' | 'a few cars' | 'steady' | 'busy';
};

/** Share of the busiest hour at a local time (hour 0-24, fractional; day 0 = Sunday). */
export function profile(hour: number, day: number) {
  const P = day === 0 || day === 6 ? WEEKEND : WEEKDAY;
  const h = ((hour % 24) + 24) % 24, i = Math.floor(h), f = h - i;
  return P[i] * (1 - f) + P[(i + 1) % 24] * f;
}

/** Typical traffic on a road class at a local time; mult scales demand (busier or quieter roads of the class). */
export function demand(cls: RoadClass, hour: number, day: number, mult = 1): Demand {
  const vc = PEAK[cls] * profile(hour, day) * mult;
  const speed = Math.max(2, FREE[cls] / (1 + 0.6 * vc ** 6));
  const flow = (Math.min(vc, 1.6) * CAP[cls]) / 3600; // vehicles/s/lane wanting through
  const gap = Math.max(JAM_M, speed / Math.max(flow, 1e-4));
  const r = speed / FREE[cls];
  return {
    vc, speed, gap,
    level: r > 0.85 ? 'light' : r > 0.6 ? 'moderate' : r > 0.3 ? 'heavy' : 'jammed',
    volume: vc < 0.1 ? 'almost none' : vc < 0.3 ? 'a few cars' : vc < 0.7 ? 'steady' : 'busy',
  };
}

/** One formatter per time zone: building an Intl.DateTimeFormat costs far more than using one. */
const zoneFmt = new Map<string, Intl.DateTimeFormat>();
/** A cached formatter for a time zone (made once per zone and options key). */
export function zoneFormat(timeZone: string, opts: Intl.DateTimeFormatOptions, key = JSON.stringify(opts)) {
  const k = timeZone + '|' + key;
  let f = zoneFmt.get(k);
  if (!f) zoneFmt.set(k, (f = new Intl.DateTimeFormat('en-US', { timeZone, ...opts })));
  return f;
}

/** Local hour (fractional) and weekday at a time (s) in a time zone. */
export function localTime(t: number, timeZone: string): { hour: number; day: number } {
  try {
    const parts = zoneFormat(timeZone, { hourCycle: 'h23', hour: 'numeric', minute: 'numeric', weekday: 'short' }, 'hm-wd').formatToParts(new Date(t * 1000));
    const get = (k: string) => parts.find((p) => p.type === k)?.value ?? '';
    const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
    return { hour: Number(get('hour')) + Number(get('minute')) / 60, day: Math.max(0, day) };
  } catch {
    const d = new Date(t * 1000);
    return { hour: d.getHours() + d.getMinutes() / 60, day: d.getDay() };
  }
}
