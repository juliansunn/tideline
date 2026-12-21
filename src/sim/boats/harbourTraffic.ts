// Typical harbour traffic (issue #76): boats moving without a live feed, the
// way the road traffic is drawn from typical hours (cars.ts, roadDemand.ts).
// Regions: SF Bay, Monterey Bay, San Diego, LA/Long Beach, Puget Sound (#95).
//   Ferries: on their published schedules (GTFS: SF Bay Ferry, Golden Gate
//     Ferry, Washington State Ferries, King County Water Taxi, Kitsap
//     Transit, the Coronado Ferry, Catalina Express), along their routes,
//     docked a few minutes at each end; each day runs that date's timetable
//     (calendar_dates: holidays run theirs; harbourDemand.ts feedDay).
//   Leisure and fishing boats: a share of each marina's boats go out and come
//     back by time of day and weekday (data/harbourDemand.ts), down the
//     channel to open water and off to one of a few places, then home the
//     same way. Fewer in strong wind, rain or a big sea: a storm empties the
//     water. Each takes a real boat from its slip where the moored boats are
//     loaded (moored.ts): it backs out of that slip, and the slip stands
//     empty until it's back (#94). A public holiday sails like a Sunday.
//   Ships: container ships and tankers on the main shipping lanes
//     (data/shipLanes.ts), a typical day's transits.
// Everything is a function of the timeline's time: scrubbing to a Saturday
// morning fills the harbour mouth; nothing is simulated step by step.
// Baked offline (scripts/build-harbour-traffic.ts → public/harbour/).
// Drawn with the boat models (models.ts BoatFleet), a fleet of its own.
// Live ships (#77) can hide the typical ones near them: suppressNear().
// Cost: a loop over the day's trips (a few hundred) per frame, only the
// active ones placed; capped by the governor's rung, no setting of its own.

import type * as THREE from 'three';
import type { Scene } from '../scene';
import { BoatFleet, boatDetail, boatLook, loadBoatModels, type BoatInstance, type BoatType } from './models';
import { localTime } from '../../data/roadDemand';
import { SPEED, demandDay, feedDay, holidayOf, localDay, outingsPerDay, schedule, serviceRuns, weatherFactor, zoneOffset, RACE_DAY, RACE_HOUR, type Outing, type SeaState, type Service } from '../../data/harbourDemand';
import { SHIP_LANES, shipTransits, type ShipLane } from '../../data/shipLanes';

export const HARBOUR_URL = '/harbour';

type FerryData = {
  routes: Array<{ name: string; long: string; agency: string; len: number }>;
  shapes: number[][];
  patterns: Array<{ r: number; s: number; d: number[] }>;
  /** [pattern, service (v2; v1: weekday mask), then per stop arrival, departure (minutes)] */
  trips: number[][];
  services?: Service[];
  feeds?: Array<{ id: string; r: [number, number] }>;
};
type MarinaData = { c: [number, number]; slips: number; out: number[]; roam: number[][] };
export type HarbourRegion = { v: number; id: string; tz: string; ferries: FerryData | null; marinas: MarinaData[] };
type Index = { v: number; regions: Array<{ id: string; bbox: [number, number, number, number]; tz: string }> };

/** A path in lon/lat with its length (m) along it at each point. */
export type Path = { ll: Float64Array; cum: Float64Array; L: number };
const M_PER_DEG = (Math.PI * 6371000) / 180;
export function makePath(ll: number[]): Path {
  const n = ll.length / 2, cum = new Float64Array(n);
  const k = Math.cos(((ll[1] ?? 0) * Math.PI) / 180);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot((ll[i * 2] - ll[i * 2 - 2]) * k, ll[i * 2 + 1] - ll[i * 2 - 1]) * M_PER_DEG;
  return { ll: Float64Array.from(ll), cum, L: n ? cum[n - 1] : 0 };
}
/** Point (lon, lat) and heading (radians clockwise from north) at s metres along (clamped); reverse: travelling back. */
export function along(p: Path, s: number, out: { lon: number; lat: number; heading: number }, reverse = false) {
  const n = p.cum.length;
  if (n < 2) { out.lon = p.ll[0]; out.lat = p.ll[1]; return out; }
  s = Math.max(0, Math.min(p.L, s));
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p.cum[m] <= s) lo = m; else hi = m; }
  const seg = p.cum[hi] - p.cum[lo] || 1, f = (s - p.cum[lo]) / seg;
  const ax = p.ll[lo * 2], ay = p.ll[lo * 2 + 1], bx = p.ll[hi * 2], by = p.ll[hi * 2 + 1];
  out.lon = ax + (bx - ax) * f; out.lat = ay + (by - ay) * f;
  const k = Math.cos((ay * Math.PI) / 180);
  out.heading = Math.atan2((bx - ax) * k, by - ay) + (reverse ? Math.PI : 0);
  return out;
}

/** 0..1 from integers (deterministic). */
export function rand(a: number, b: number, c = 0) {
  let x = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d);
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/** One boat's day out from a marina: leaves at t0 (local s of the day), back at t1. */
export type Trip = {
  id: number; type: Outing; model: BoatType; length: number; seed: number; t0: number; t1: number; out: Path; roam: Path; tolerance: number;
  /** The slip it left (the moored boat's seed, #94), and what it was before it took a slip's boat. */
  slip?: number; base?: { out: Path; model: BoatType; length: number; seed: number };
};

const MODEL: Record<Outing, BoatType> = { sail: 'sail', motor: 'motor', runabout: 'runabout', fishing: 'fishing' };
const LENGTH: Record<Outing, [number, number]> = { sail: [8, 14], motor: [8, 16], runabout: [5, 8], fishing: [10, 18] };

/** The day's outings from a marina (weather not applied: each has a tolerance, out only while the weather's factor is above it). */
export function marinaTrips(mi: number, slips: number, out: Path, roams: Path[], dayN: number, day: number, fishShare: number): Trip[] {
  const trips: Trip[] = [];
  const mean = outingsPerDay(slips, day);
  const n = Math.floor(mean) + (rand(mi, dayN, 7) < mean % 1 ? 1 : 0);
  for (let i = 0; i < n; i++) {
    const u = (k: number) => rand(mi * 7919 + i, dayN, k);
    const type: Outing = u(1) < fishShare ? 'fishing' : u(2) < 0.5 ? 'sail' : u(2) < 0.8 ? 'motor' : 'runabout';
    let { leave, hours } = schedule(type, day, u(3), u(4));
    // Wednesday evening race: a good share of the sailboats.
    if (type === 'sail' && day === RACE_DAY && u(5) < 0.5) { leave = RACE_HOUR - 0.4 + 0.8 * u(6); hours = 2 + 0.5 * u(7); }
    const [a, b] = LENGTH[type];
    trips.push({
      id: mi * 100000 + i, type, model: MODEL[type], length: a + (b - a) * u(8), seed: (mi * 1000 + i) | 0,
      t0: leave * 3600, t1: (leave + hours) * 3600, out, roam: roams.length ? roams[Math.floor(u(9) * roams.length)] : makePath([]), tolerance: u(10),
    });
  }
  return trips;
}

const tmp = { lon: 0, lat: 0, heading: 0 };
/** Where a trip's boat is at local time s (seconds of the day): null when in its slip. */
export function tripAt(tr: Trip, s: number, o = tmp): typeof tmp | null {
  if (s < tr.t0 || s > tr.t1) return null;
  const v = SPEED[tr.type];
  const tOut = tr.out.L / v.channel;
  // Open-water leg: as far along the roam path as there's time for (half the day out, less the channel both ways).
  const half = (tr.t1 - tr.t0) / 2;
  const reach = Math.max(0, Math.min(tr.roam.L, (half - tOut) * v.open * 0.8));
  const tRoam = reach / v.open, tLinger = Math.max(0, tr.t1 - tr.t0 - 2 * (tOut + tRoam));
  let e = s - tr.t0;
  if (e < tOut) return along(tr.out, e * v.channel, o);
  e -= tOut;
  if (e < tRoam) return along(tr.roam, e * v.open, o);
  e -= tRoam;
  if (e < tLinger) {
    // Out there: sailing a long slow loop (fishing boats drift, turning slowly).
    along(tr.roam, reach, o);
    const k = Math.cos((o.lat * Math.PI) / 180);
    const r = tr.type === 'fishing' ? 25 : 180, w = (tr.type === 'fishing' ? 0.3 : 1) * (v.open / 180) * (tr.id % 2 ? 1 : -1);
    const a = e * w * 0.5;
    o.lon += (r * Math.sin(a)) / (M_PER_DEG * k);
    o.lat += (r * (Math.cos(a) - 1)) / M_PER_DEG;
    o.heading = a + (w > 0 ? Math.PI / 2 : -Math.PI / 2);
    return o;
  }
  e -= tLinger;
  if (e < tRoam) return along(tr.roam, reach - e * v.open, o, true);
  e -= tRoam;
  return along(tr.out, tr.out.L - e * v.channel, o, true);
}

/** A ferry trip on a pattern: per stop arrival, departure (local s of the service day); svc: its service's index (-1: every day). */
type Ferry = { path: Path; d: number[]; times: number[]; mask?: number; svc?: number; len: number; id: number };
/** Docked this long (s) before leaving the first stop and after reaching the last. */
const DOCK_BEFORE = 360, DOCK_AFTER = 240;
/** Where a ferry is at s seconds into its service day, or null when not running. */
export function ferryAt(f: Ferry, s: number, o = tmp): typeof tmp | null {
  const T = f.times, n = f.d.length;
  if (s < T[1] - DOCK_BEFORE || s > T[2 * n - 2] + DOCK_AFTER) return null;
  if (s <= T[1]) return along(f.path, f.d[0] + 1, o); // a metre in: faces the way out
  for (let i = 0; i + 1 < n; i++) {
    const dep = T[2 * i + 1], arr = T[2 * i + 2];
    if (s <= arr) {
      const D = f.d[i + 1] - f.d[i], dt = Math.max(60, arr - dep), x = Math.min(1, Math.max(0, (s - dep) / dt));
      // Speed up and slow down over the first and last tenth of the run.
      const a = 0.1, v = 1 / (1 - a);
      const fx = x < a ? (v * x * x) / (2 * a) : x > 1 - a ? 1 - (v * (1 - x) ** 2) / (2 * a) : v * (x - a / 2);
      return along(f.path, f.d[i] + Math.min(D - 1, Math.max(1, D * fx)), o);
    }
    if (s <= T[2 * i + 3]) return along(f.path, f.d[i + 1] - 1, o); // at a stop
  }
  return along(f.path, f.d[n - 1] - 1, o);
}

type Region = {
  id: string; tz: string; ferries: Ferry[];
  services: Service[]; feeds: Array<{ r: [number, number] }>;
  marinas: Array<{ out: Path; roams: Path[]; slips: number; fish: number; c: [number, number] }>;
};
/** Fishing boats' share by marina (more in working harbours: a bigger share for small marinas off the open sea). */
const FISH = 0.15;

/** The moored boats (moored.ts), whose boats the outings take out of their slips (#94). */
export type SlipSource = { readonly slips: readonly BoatInstance[]; readonly slipsVersion: number; setAway(seeds: readonly number[]): void };
type Slip = { lon: number; lat: number; heading: number; length: number; type: BoatType; seed: number; swing: boolean };

/** Which outings take which slip's boat (by its seed). A slip within reach of a marina (nearest marina
 *  wins) goes to one outing a day, of its own type where there's one; an outing keeps the slip it had
 *  (prev) while that slip is still loaded, so the binding holds as the view's moored boats change.
 *  A bound outing backs out of the slip, then takes the marina's way out. */
export function bindSlips(trips: Trip[], marinas: ReadonlyArray<{ c: [number, number]; slips: number; out: Path }>, slips: readonly Slip[], dayN: number, prev: Map<number, number>) {
  const byMarina: Slip[][] = marinas.map(() => []), home = new Map<number, number>();
  // Marinas on a grid of ~2.4 km cells (twice the farthest reach): a slip looks in its cell and the next.
  const G = 0.022, grid = new Map<string, number[]>();
  marinas.forEach((m, mi) => {
    const key = Math.floor(m.c[0] / G) + ',' + Math.floor(m.c[1] / G);
    grid.get(key)?.push(mi) ?? grid.set(key, [mi]);
  });
  for (const s of slips) {
    const k = Math.cos((s.lat * Math.PI) / 180), gx = Math.floor(s.lon / G), gy = Math.floor(s.lat / G);
    let best = -1, bd = Infinity;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const mi of grid.get(gx + i + ',' + (gy + j)) ?? []) {
      const m = marinas[mi], d = Math.hypot((s.lon - m.c[0]) * k, s.lat - m.c[1]) * M_PER_DEG;
      if (d < reachOf(m.slips) && d < bd) { bd = d; best = mi; }
    }
    if (best >= 0) { byMarina[best].push(s); home.set(s.seed, best); }
  }
  for (const l of byMarina) l.sort((a, b) => rand(a.seed, dayN, 3) - rand(b.seed, dayN, 3));
  const used = new Set<number>(), bySeed = new Map(slips.map((s) => [s.seed, s]));
  const free = (tr: Trip) => {
    if (tr.slip === undefined) return;
    if (tr.base) Object.assign(tr, { out: tr.base.out, model: tr.base.model, length: tr.base.length, seed: tr.base.seed });
    tr.slip = undefined;
  };
  // Keep last binding first, so a new slip can't take one an outing already holds.
  const open: Trip[] = [];
  for (const tr of trips) {
    const had = prev.get(tr.id), s = had === undefined ? undefined : bySeed.get(had);
    const mi = Math.floor(tr.id / 100000);
    if (s && !used.has(s.seed) && home.get(s.seed) === mi) { used.add(s.seed); take(tr, s, marinas[mi].out); } else { free(tr); if (byMarina[mi]?.length) open.push(tr); }
  }
  // The rest in order: each marina's slips by type, a cursor per list (used only grows).
  const cursors = new Map<string, number>();
  const next = (mi: number, types: readonly BoatType[] | null) => {
    const list = byMarina[mi], key = mi + ':' + (types ? types.join() : '*');
    let i = cursors.get(key) ?? 0;
    while (i < list.length && (used.has(list[i].seed) || (types && !types.includes(list[i].type)))) i++;
    cursors.set(key, i);
    return list[i];
  };
  for (const tr of open) {
    const mi = Math.floor(tr.id / 100000);
    const s = next(mi, SLIP_TYPES[tr.type]) ?? next(mi, null);
    if (!s) continue;
    used.add(s.seed);
    take(tr, s, marinas[mi].out);
  }
  prev.clear();
  for (const tr of trips) if (tr.slip !== undefined) prev.set(tr.id, tr.slip);
}
const SLIP_TYPES: Record<Outing, BoatType[]> = { sail: ['sail'], motor: ['motor'], runabout: ['runabout', 'dinghy'], fishing: ['fishing', 'motor'] };
/** How far from a marina's middle (m) its slips are taken from: about its size. */
const reachOf = (slips: number) => Math.min(1200, Math.max(250, Math.sqrt(slips * 260) * 0.75 + 150));
function take(tr: Trip, s: Slip, out: Path) {
  if (tr.slip === s.seed) return; // already backing out of this one
  tr.base ??= { out: tr.out, model: tr.model, length: tr.length, seed: tr.seed };
  tr.slip = s.seed; tr.model = s.type; tr.length = s.length; tr.seed = s.seed;
  const k = Math.cos((s.lat * Math.PI) / 180), m = M_PER_DEG;
  const ll = [s.lon, s.lat];
  if (!s.swing) {
    // Out of the slip the way that's away from the dock: of bow and stern, the end nearer the way out.
    const r = s.length * 0.5 + Math.max(6, s.length * 0.8), e = Math.sin(s.heading), n = Math.cos(s.heading);
    const ax = out.ll[0], ay = out.ll[1];
    const p = [s.lon + (e * r) / (m * k), s.lat + (n * r) / m], q = [s.lon - (e * r) / (m * k), s.lat - (n * r) / m];
    ll.push(...(Math.hypot((p[0] - ax) * k, p[1] - ay) < Math.hypot((q[0] - ax) * k, q[1] - ay) ? p : q));
  }
  tr.out = makePath([...ll, ...out.ll]);
}

/** The typical boats, drawn. Call update() once a frame. */
export class HarbourTraffic {
  enabled = true;
  /** The moored boats: outings take theirs (#94). Set by the viewer. */
  slips: SlipSource | null = null;
  private slipsSeen = -1;
  private bound = new Map<number, number>();
  private boundAt = 0;
  private away: number[] = [];
  private fleet: BoatFleet | null = null;
  private loading = false;
  private index: Index | null = null;
  private region: Region | null = null;
  private regionId = '';
  private list: BoatInstance[] = [];
  private ids: number[] = [];
  private looks = new Map<number, { beam: number; height: number }>();
  /** The day's trips per marina, for the day number they were made for. */
  private dayTrips: { n: number; trips: Trip[] } = { n: -1, trips: [] };
  private shipDay: { n: number; list: ReturnType<typeof shipTransits> } = { n: -1, list: [] };
  private offset: { at: number; off: number } = { at: -1e12, off: 0 };
  private suppress: Array<{ x: number; z: number }> = [];
  private suppressR2 = 300 ** 2;
  /** What the last frame drew (benches, debugging). */
  stats = { ferries: 0, boats: 0, ships: 0, drawn: 0 };

  constructor(private scene: Scene, private clock: () => { t: number }, private rung: () => number = () => 0, private base = HARBOUR_URL) {}

  /** Live ships (local x, z) that stand for real traffic: typical boats within r metres of one are hidden (#77). */
  suppressNear(positions: Array<{ x: number; z: number }>, r = 300) {
    this.suppress = positions;
    this.suppressR2 = r * r;
  }

  private async load(lon: number, lat: number) {
    this.loading = true;
    try {
      this.index ??= (await (await fetch(this.base + '/index.json')).json()) as Index;
      const m = 0.15;
      const hit = this.index.regions.find((r) => lon >= r.bbox[0] - m && lon <= r.bbox[2] + m && lat >= r.bbox[1] - m && lat <= r.bbox[3] + m);
      if (!hit) { this.region = null; this.regionId = ''; return; }
      if (hit.id === this.regionId) return;
      const [data, models] = await Promise.all([
        fetch(this.base + '/' + hit.id + '.json').then((r) => (r.ok ? (r.json() as Promise<HarbourRegion>) : null)),
        loadBoatModels(),
      ]);
      if (!data) return;
      this.region = parseRegion(data);
      this.regionId = hit.id;
      this.dayTrips = { n: -1, trips: [] };
      this.shipDay = { n: -1, list: [] };
      this.svcDay = -1;
      if (!this.fleet) {
        this.fleet = new BoatFleet(models, this.scene.shared);
        this.fleet.name = 'harbour-traffic';
        this.scene.layers.add(this.fleet);
      }
    } catch (e) {
      console.warn('harbour traffic:', e);
    } finally {
      this.loading = false;
    }
  }

  private lastLook = 0;
  update() {
    const sc = this.scene, far = sc.farField;
    if (!far) return;
    const now = performance.now();
    if (!this.loading && now - this.lastLook > 3000) {
      this.lastLook = now;
      const [lon, lat] = far.lonLat(sc.camera.target[0], sc.camera.target[2]);
      void this.load(lon, lat);
    }
    const fleet = this.fleet, reg = this.region;
    if (!fleet) return;
    const eye = sc.shared.uEye.value as THREE.Vector3;
    const height = eye.y - sc.level * sc.exag;
    fleet.visible = this.enabled && !!reg && height < 30000;
    if (!fleet.visible || !reg) { this.stats = { ferries: 0, boats: 0, ships: 0, drawn: 0 }; this.setAway([]); return; }
    const t = this.clock().t;
    // The zone's offset, re-read every few hours of timeline (DST).
    if (Math.abs(t - this.offset.at) > 3 * 3600) this.offset = { at: t, off: zoneOffset(t, localTime(t, reg.tz).hour) };
    const { n, day, hour } = localDay(t, this.offset.off);
    const s = hour * 3600;
    // Which services run today and ran yesterday (a sailing past midnight): each feed's timetable for the day.
    if (this.svcDay !== n) {
      this.svcDay = n;
      this.svcOn = [n, n - 1].map((dn) => reg.services.map((v) => serviceRuns(v, feedDay(reg.feeds[v.f].r, dn))));
    }
    const rung = this.rung();
    const cap = rung <= 4 ? 400 : rung <= 7 ? 200 : 80;
    const wx = this.seaState();
    const out: Array<{ d: number; lon: number; lat: number; heading: number; type: BoatType; length: number; id: number; seed: number }> = [];
    const ex = eye.x, ez = eye.z;
    const keep = (id: number, p: typeof tmp, type: BoatType, length: number, farM: number, seed = id) => {
      const [x, z] = far.toLocal(p.lon, p.lat);
      const d = Math.hypot(x - ex, z - ez);
      if (d > farM || (sc.rise < 0 && !sc.seaAt(x, z))) return false;
      for (const q of this.suppress) if ((q.x - x) ** 2 + (q.z - z) ** 2 < this.suppressR2) return false;
      out.push({ d, lon: x, lat: z, heading: p.heading, type, length, id, seed });
      return true;
    };
    const stats = { ferries: 0, boats: 0, ships: 0, drawn: 0 };
    // Ferries: today's service, and yesterday's running past midnight.
    const p = { lon: 0, lat: 0, heading: 0 };
    for (const f of reg.ferries) {
      for (const [bit, ss, k] of [[day, s, 0], [(day + 6) % 7, s + 86400, 1]] as const) {
        if (f.svc !== undefined ? !this.svcOn[k][f.svc] : !((f.mask ?? 0) & (1 << bit))) continue;
        if (ferryAt(f, ss, p) && keep(f.id * 2 + k, p, f.len < 25 ? 'motor' : 'ferry', f.len, 30000)) stats.ferries++;
      }
    }
    // Leisure and fishing boats: today's outings.
    if (this.dayTrips.n !== n) {
      const trips: Trip[] = [];
      const bday = demandDay(day, holidayOf(n));
      reg.marinas.forEach((m, mi) => trips.push(...marinaTrips(mi, m.slips, m.out, m.roams, n, bday, m.fish)));
      this.dayTrips = { n, trips };
      this.bound.clear();
      this.slipsSeen = -1;
    }
    // Outings take the boats in the loaded slips (re-bound as the moored boats round the view change).
    const src = this.slips;
    if (src && src.slipsVersion !== this.slipsSeen && (this.slipsSeen < 0 || now - this.boundAt > 1000)) {
      this.slipsSeen = src.slipsVersion;
      this.boundAt = now;
      const sl: Slip[] = src.slips.map((b) => {
        const [lon, lat] = far.lonLat(b.x, b.z);
        return { lon, lat, heading: b.heading, length: b.length, type: b.type, seed: b.seed, swing: !!b.swing };
      });
      bindSlips(this.dayTrips.trips, reg.marinas, sl, n, this.bound);
    }
    const wf: Record<Outing, number> = { sail: weatherFactor('sail', wx), motor: weatherFactor('motor', wx), runabout: weatherFactor('runabout', wx), fishing: weatherFactor('fishing', wx) };
    const away: number[] = [];
    for (const tr of this.dayTrips.trips) {
      if (s < tr.t0 || s > tr.t1 || tr.tolerance >= wf[tr.type]) continue;
      if (tr.slip !== undefined) away.push(tr.slip);
      if (tripAt(tr, s, p) && keep(tr.id, p, tr.model, tr.length, 15000, tr.seed)) stats.boats++;
    }
    this.setAway(away);
    // Ships on the lanes (fewer turn back for weather: only a real storm holds them).
    if (this.shipDay.n !== n) this.shipDay = { n, list: shipTransits(reg.id, n) };
    if (wx.windMs < 25) for (const sh of this.shipDay.list) {
      const lane = SHIP_LANE_PATHS.get(sh.lane);
      if (!lane) continue;
      const e = s - sh.t0;
      if (e < 0 || e * sh.speed > lane.L) continue;
      const pos = along(lane, sh.inbound ? e * sh.speed : lane.L - e * sh.speed, p, !sh.inbound);
      if (keep(sh.id, pos, sh.type, sh.length, 40000)) stats.ships++;
    }
    if (out.length > cap) { out.sort((a, b) => a.d - b.d); out.length = cap; }
    this.write(out);
    fleet.detail = boatDetail(rung);
    fleet.level = sc.level;
    fleet.exag = sc.exag;
    fleet.maxDistance = 40000;
    const pxAngle = (sc.shared.uPixelAngle?.value as number | undefined) ?? 0.001;
    fleet.update(sc.viewCamera, pxAngle);
    stats.drawn = fleet.stats.drawn;
    this.stats = stats;
  }

  private svcDay = -1;
  private svcOn: boolean[][] = [[], []];
  /** Slips whose boat is out: handed to the moored boats when it changes. */
  private setAway(away: number[]) {
    if (away.length === this.away.length && away.every((x, i) => x === this.away[i])) return;
    this.away = away;
    this.slips?.setAway(away);
  }

  /** The weather the boats see: the sky's wind and rain, the swell's combined height. */
  private seaState(): SeaState {
    const sk = this.scene.sky;
    const hs = Math.sqrt(this.scene.swells.reduce((a, sw) => a + (sw ? sw.h * sw.h : 0), 0));
    return { windMs: sk ? Math.hypot(sk.wind[0], sk.wind[1]) : 0, rain: sk?.rain ?? 0, hs };
  }

  /** Hand the fleet this frame's boats: the same roster moves in place; a new one is set afresh. */
  private write(out: Array<{ lon: number; lat: number; heading: number; type: BoatType; length: number; id: number; seed: number }>) {
    const fleet = this.fleet!;
    out.sort((a, b) => a.id - b.id);
    const same = out.length === this.ids.length && out.every((b, i) => b.id === this.ids[i] && b.seed === this.list[i].seed && b.type === this.list[i].type);
    if (!same) {
      this.ids = out.map((b) => b.id);
      this.list = out.map((b) => ({ x: b.lon, z: b.lat, heading: b.heading, length: b.length, type: b.type, seed: b.seed }));
      fleet.set(this.list);
      return;
    }
    // In place: the fleet keeps a matrix per boat (models.ts set()); rewrite them as set() makes them.
    const mats = fleet['mats'] as Float32Array;
    for (let i = 0; i < out.length; i++) {
      const b = out[i], inst = this.list[i];
      inst.x = b.lon; inst.z = b.lat; inst.heading = b.heading;
      let look = this.looks.get(b.seed);
      if (!look) { look = boatLook(b.type, b.seed); this.looks.set(b.seed, look); if (this.looks.size > 4000) this.looks.clear(); }
      const sx = b.length * look.beam, sy = b.length * look.height, sz = b.length;
      const c = Math.cos(-b.heading), sn = Math.sin(-b.heading), o = i * 16;
      // Rotation about y by -heading, scaled, translated (column-major, as Matrix4.compose).
      mats[o] = c * sx; mats[o + 1] = 0; mats[o + 2] = -sn * sx; mats[o + 3] = 0;
      mats[o + 4] = 0; mats[o + 5] = sy; mats[o + 6] = 0; mats[o + 7] = 0;
      mats[o + 8] = sn * sz; mats[o + 9] = 0; mats[o + 10] = c * sz; mats[o + 11] = 0;
      mats[o + 12] = b.lon; mats[o + 13] = 0; mats[o + 14] = b.lat; mats[o + 15] = 1;
    }
    fleet['dirty'] = true;
  }

  dispose() {
    this.setAway([]);
    this.fleet?.dispose();
    this.fleet = null;
  }
}

const SHIP_LANE_PATHS = new Map<string, Path>(SHIP_LANES.map((l: ShipLane) => [l.id, makePath(l.ll)]));

function parseRegion(d: HarbourRegion): Region {
  const ferries: Ferry[] = [];
  const f = d.ferries;
  if (f) {
    const shapes = f.shapes.map(makePath);
    f.trips.forEach((tr, i) => {
      const pat = f.patterns[tr[0]], path = shapes[pat.s];
      // Stop distances baked on the raw shape; rescale to this path's length.
      const last = pat.d[pat.d.length - 1] || 1, k = path.L / last;
      ferries.push({ path, d: pat.d.map((x) => x * k), ...(d.v >= 2 ? { svc: tr[1] } : { mask: tr[1] }), times: tr.slice(2).map((m) => m * 60), len: f.routes[pat.r].len, id: 5e8 + i });
    });
  }
  return {
    id: d.id, tz: d.tz, ferries, services: f?.services ?? [], feeds: f?.feeds ?? [],
    marinas: d.marinas.map((m, i) => ({
      c: m.c, slips: m.slips, out: makePath(m.out), roams: m.roam.map(makePath),
      fish: FISH * (0.5 + rand(i, 99)),
    })),
  };
}
