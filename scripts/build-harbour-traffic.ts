// Builds public/harbour/<region>.json: the typical harbour traffic's data
// (src/sim/boats/harbourTraffic.ts), baked offline. Run: node scripts/build-harbour-traffic.ts [region]
//   ferries: GTFS schedules (route_type 4) from agencies that publish them:
//     SF Bay Ferry (WETA, via Trillium), Golden Gate Ferry, Washington State
//     Ferries, King County Water Taxi, Kitsap Transit, San Diego MTS (Coronado
//     Ferry) and Catalina Express. Kept: shapes (simplified), each trip's stop
//     times and its service: the weekdays and dates it runs, with the
//     calendar_dates exceptions (holidays run their own timetable, #95). A
//     sailing listed under several routes (WSF lists each pair of islands) is
//     kept once.
//   marinas: each baked marina area (public/boats, from OpenStreetMap) with
//     the way out to open water and a few places boats head once out: paths
//     found over the OpenMapTiles water layer (OpenFreeMap z14, the tiles the
//     app draws), keeping mid-channel. Never Overpass.
// Downloads are cached in data/harbour/ (not committed).
import { mkdir, readFile, writeFile, access, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';

const CACHE = 'data/harbour';
const OUT = 'public/harbour';
const UA = { 'user-agent': 'tideline-bake (open source; offline build)' };
const BOM = String.fromCharCode(0xfeff);

/** seeds: harbours to include even where no marina area is mapped (lon, lat, slips).
 *  gtfs len: the boat's length (m) by route (route_long_name, route_desc); under 25 m draws as a motor boat. */
type Gtfs = { id: string; url: string; len?: (name: string) => number };
type Region = { id: string; bbox: [number, number, number, number]; tz: string; gtfs: Gtfs[]; seeds?: Array<[number, number, number]> };
const REGIONS: Region[] = [
  {
    id: 'sfbay', bbox: [-122.62, 37.42, -121.98, 38.13], tz: 'America/Los_Angeles',
    gtfs: [
      // The OAS water shuttle is a small boat; the rest are 35-50 m catamarans and ferries.
      { id: 'sfbayferry', url: 'https://data.trilliumtransit.com/gtfs/sfbayferry-ca-us/sfbayferry-ca-us.zip', len: (n) => (/shuttle|water taxi/i.test(n) ? 16 : 40) },
      { id: 'goldengate', url: 'https://realtime.goldengate.org/gtfsstatic/GTFSTransitData.zip', len: () => 48 },
    ],
    seeds: [[-122.4835, 37.5015, 370]], // Pillar Point
  },
  {
    id: 'monterey', bbox: [-122.1, 36.55, -121.75, 37.0], tz: 'America/Los_Angeles', gtfs: [],
    // Santa Cruz, Moss Landing, Monterey.
    seeds: [[-122.0016, 36.9675, 900], [-121.787, 36.8075, 600], [-121.8935, 36.604, 400]],
  },
  {
    // San Diego Bay, Mission Bay and Oceanside; the Coronado Ferry (MTS, no shapes: straight across).
    id: 'sandiego', bbox: [-117.42, 32.55, -117.05, 33.25], tz: 'America/Los_Angeles',
    gtfs: [{ id: 'sdmts', url: 'https://www.sdmts.com/google_transit_files/google_transit.zip', len: () => 22 }],
  },
  {
    // Marina del Rey to Newport, the ports of LA and Long Beach, Avalon; Catalina Express (LA Metro's GitLab).
    id: 'lalb', bbox: [-118.62, 33.3, -117.85, 34.05], tz: 'America/Los_Angeles',
    gtfs: [{ id: 'catalina', url: 'https://gitlab.com/LACMTA/gtfs_lax/-/archive/master/gtfs_lax-master.zip?path=catalina_express', len: () => 45 }],
  },
  {
    // Puget Sound to the San Juans: Washington State Ferries, the King County water taxis, Kitsap fast and foot ferries.
    id: 'puget', bbox: [-123.1, 47.25, -122.2, 48.75], tz: 'America/Los_Angeles',
    gtfs: [
      { id: 'wsf', url: 'https://business.wsdot.wa.gov/Transit/csv_files/wsf/google_transit.zip', len: () => 120 },
      { id: 'kcm', url: 'https://metro.kingcounty.gov/GTFS/google_transit.zip', len: () => 32 },
      { id: 'kitsap', url: 'https://pride.kitsaptransit.com/gtfs/google_transit.zip', len: (n) => (/foot/i.test(n) ? 18 : 40) },
    ],
  },
];

const exists = (p: string) => access(p).then(() => true, () => false);
async function cached(path: string, url: string) {
  if (await exists(path)) return readFile(path);
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(url + ': ' + r.status);
  const b = Buffer.from(await r.arrayBuffer());
  await writeFile(path, b);
  return b;
}

// ---- small geometry ----
const R_E = 6371000;
const mPerDegLat = (Math.PI * R_E) / 180;
const round5 = (v: number) => Math.round(v * 1e5) / 1e5;
/** Douglas-Peucker on [x, y] points; ok(a, b): whether a straight cut from a to b is allowed. */
function simplify<T extends [number, number]>(p: T[], tol: number, ok: (a: T, b: T) => boolean = () => true): T[] {
  if (p.length < 3) return p;
  const keep = new Uint8Array(p.length); keep[0] = keep[p.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, p.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const [ax, ay] = p[i], [bx, by] = p[j], dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-12;
    let best = -1, k = -1;
    for (let m = i + 1; m < j; m++) {
      const t = Math.max(0, Math.min(1, ((p[m][0] - ax) * dx + (p[m][1] - ay) * dy) / L2));
      const d = Math.hypot(p[m][0] - ax - t * dx, p[m][1] - ay - t * dy);
      if (d > best) { best = d; k = m; }
    }
    if (k > 0 && (best > tol || !ok(p[i], p[j]))) { keep[k] = 1; stack.push([i, k], [k, j]); }
  }
  return p.filter((_, i) => keep[i]);
}

// ---- GTFS ----
function csv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; if (row.length > 1 || row[0]) rows.push(row); row = []; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const head = (rows.shift() ?? []).map((h) => h.replace(BOM, '').trim());
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
const secs = (s: string) => { const [h, m, x] = s.split(':').map(Number); return h * 3600 + m * 60 + (x || 0); };

type FerryOut = {
  /** per route: short name, long name, agency, boat length (m) */
  routes: Array<{ name: string; long: string; agency: string; len: number }>;
  /** shapes: lon, lat pairs (simplified) */
  shapes: number[][];
  /** patterns: route index, shape index, each stop's distance along the shape (m) */
  patterns: Array<{ r: number; s: number; d: number[] }>;
  /** trips: [pattern, service, then per stop arrival, departure (minutes from the service day's midnight)] */
  trips: number[][];
  /** services (GTFS calendar + calendar_dates): feed, weekday mask (bit 0 Sunday), first and last day it runs by
   *  the mask, days added and removed (day numbers: days since 1970-01-01). */
  services: Array<{ f: number; m: number; s: number; e: number; a?: number[]; x?: number[] }>;
  /** per feed: the days its timetable covers (first, last day number) */
  feeds: Array<{ id: string; r: [number, number] }>;
};

/** Day number (days since 1970-01-01) of a GTFS date (YYYYMMDD). */
const dayOf = (d: string) => Math.round(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) / 86400000);

async function ferries(reg: Region): Promise<FerryOut | null> {
  const out: FerryOut = { routes: [], shapes: [], patterns: [], trips: [], services: [], feeds: [] };
  for (const g of reg.gtfs) {
    const dir = CACHE + '/' + g.id;
    await mkdir(dir, { recursive: true });
    try { await cached(dir + '/feed.zip', g.url); } catch (e) { console.warn('  skip', g.id, String(e)); continue; }
    // Some feeds keep their tables a folder or two down (Catalina Express's GitLab export).
    const entries = execFileSync('unzip', ['-Z1', dir + '/feed.zip'], { maxBuffer: 1 << 26 }).toString('utf8').split('\n').filter(Boolean);
    const read = (f: string) => {
      const e = entries.filter((n) => n === f || n.endsWith('/' + f)).sort((a, b) => a.length - b.length)[0];
      if (!e) return [];
      try { return csv(execFileSync('unzip', ['-p', dir + '/feed.zip', e], { maxBuffer: 1 << 30 }).toString('utf8')); } catch { return []; }
    };
    const routes = read('routes.txt').filter((r) => r.route_type === '4' || r.route_type === '1200');
    if (!routes.length) { console.warn('  no ferry routes in', g.id); continue; }
    const agencies = new Map(read('agency.txt').map((a) => [a.agency_id, a.agency_name]));
    const rIdx = new Map<string, number>();
    for (const r of routes) {
      const name = r.route_short_name || r.route_long_name || r.route_desc;
      const len = g.len ? g.len(r.route_long_name + ' ' + r.route_desc) : 40;
      rIdx.set(r.route_id, out.routes.push({ name, long: r.route_long_name || r.route_desc, agency: agencies.get(r.agency_id) ?? [...agencies.values()][0] ?? g.id, len }) - 1);
    }
    // Services: the weekdays from calendar.txt between its dates, then calendar_dates' exceptions (1 added, 2 removed).
    const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    type Svc = { m: number; s: number; e: number; a: number[]; x: number[] };
    const svcs = new Map<string, Svc>();
    let r0 = Infinity, r1 = -Infinity;
    for (const c of read('calendar.txt')) {
      const v = { m: DAYS.reduce((m, d, i) => m | (c[d] === '1' ? 1 << i : 0), 0), s: dayOf(c.start_date), e: dayOf(c.end_date), a: [], x: [] };
      svcs.set(c.service_id, v);
      r0 = Math.min(r0, v.s); r1 = Math.max(r1, v.e);
    }
    for (const c of read('calendar_dates.txt')) {
      let v = svcs.get(c.service_id);
      if (!v) svcs.set(c.service_id, (v = { m: 0, s: 0, e: -1, a: [], x: [] }));
      const d = dayOf(c.date);
      (c.exception_type === '1' ? v.a : v.x).push(d);
      r0 = Math.min(r0, d); r1 = Math.max(r1, d);
    }
    const fi = out.feeds.push({ id: g.id, r: [r0, r1] }) - 1;
    // The days each service runs in the feed's span (WSF has a service per date: the same sailing on each
    // of its days is kept once, with the days it runs).
    const wdOf = (n: number) => (((n + 4) % 7) + 7) % 7;
    const daysOf = new Map<string, number[]>();
    const runs = (id: string) => {
      let l = daysOf.get(id);
      if (!l) {
        const v = svcs.get(id)!, add = new Set(v.a), drop = new Set(v.x);
        l = [];
        for (let n = r0; n <= r1; n++) if (!drop.has(n) && (add.has(n) || (n >= v.s && n <= v.e && v.m & (1 << wdOf(n))))) l.push(n);
        daysOf.set(id, l);
      }
      return l;
    };
    const sailings = new Map<string, { pi: number; times: number[]; days: Set<number> }>();
    const stops = new Map(read('stops.txt').map((s) => [s.stop_id, [Number(s.stop_lon), Number(s.stop_lat)] as [number, number]]));
    const shapePts = new Map<string, Array<[number, number, number]>>();
    for (const p of read('shapes.txt')) {
      const l = shapePts.get(p.shape_id) ?? [];
      l.push([Number(p.shape_pt_lon), Number(p.shape_pt_lat), Number(p.shape_pt_sequence)]);
      shapePts.set(p.shape_id, l);
    }
    const trips = read('trips.txt').filter((t) => rIdx.has(t.route_id));
    const tripSet = new Set(trips.map((t) => t.trip_id));
    const times = new Map<string, Array<{ seq: number; stop: string; a: number; d: number }>>();
    for (const st of read('stop_times.txt')) {
      if (!tripSet.has(st.trip_id) || !st.arrival_time) continue;
      const l = times.get(st.trip_id) ?? [];
      l.push({ seq: Number(st.stop_sequence), stop: st.stop_id, a: secs(st.arrival_time), d: secs(st.departure_time || st.arrival_time) });
      times.set(st.trip_id, l);
    }
    // One boat per sailing: a trip leaving the same stop at the same time on the same service as
    // another (or arriving at the same stop and time) is that sailing listed under another route; keep the longest.
    const cands = trips.map((t) => ({ t, st: (times.get(t.trip_id) ?? []).sort((a, b) => a.seq - b.seq) }))
      .filter(({ t, st }) => st.length >= 2 && svcs.has(t.service_id) && !st.some((s) => !stops.has(s.stop)))
      .map((c) => ({ ...c, dur: c.st[c.st.length - 1].a - c.st[0].d }))
      .sort((p, q) => q.dur - p.dur || q.st.length - p.st.length || (p.t.trip_id < q.t.trip_id ? -1 : 1));
    // The feed's span: the days its ferry services cover (a shared feed's buses can run far longer).
    r0 = Infinity; r1 = -Infinity;
    for (const { t } of cands) {
      const v = svcs.get(t.service_id)!;
      if (v.m && v.e >= v.s) { r0 = Math.min(r0, v.s); r1 = Math.max(r1, v.e); }
      for (const d of v.a) { r0 = Math.min(r0, d); r1 = Math.max(r1, d); }
    }
    if (!(r1 >= r0)) { console.warn('  no ferry service days in', g.id); continue; }
    out.feeds[fi].r = [r0, r1];
    const seen = new Set<string>();
    const shapeIdx = new Map<string, number>(), patIdx = new Map<string, number>();
    let kept = 0, dup = 0;
    for (const { t, st } of cands) {
      const v = svcs.get(t.service_id)!;
      if (!v.m && !v.a.length) continue;
      const k1 = t.service_id + '|d|' + st[0].stop + '|' + st[0].d, k2 = t.service_id + '|a|' + st[st.length - 1].stop + '|' + st[st.length - 1].a;
      if (seen.has(k1) || seen.has(k2)) { dup++; continue; }
      seen.add(k1); seen.add(k2);
      // The shape, or the stops in a straight line when there's none.
      const key = t.shape_id && shapePts.has(t.shape_id) ? g.id + ':' + t.shape_id : g.id + ':' + st.map((s) => s.stop).join('>');
      let si = shapeIdx.get(key);
      if (si === undefined) {
        let pts: Array<[number, number]> = t.shape_id && shapePts.has(t.shape_id)
          ? shapePts.get(t.shape_id)!.sort((a, b) => a[2] - b[2]).map((p) => [p[0], p[1]] as [number, number])
          : st.map((s) => stops.get(s.stop)!);
        const k = Math.cos((pts[0][1] * Math.PI) / 180);
        pts = simplify(pts.map((p) => [p[0] * k * mPerDegLat, p[1] * mPerDegLat] as [number, number]), 8).map((p) => [p[0] / k / mPerDegLat, p[1] / mPerDegLat] as [number, number]);
        si = out.shapes.push(pts.flatMap((p) => [round5(p[0]), round5(p[1])])) - 1;
        shapeIdx.set(key, si);
      }
      const pkey = si + '|' + st.map((s) => s.stop).join('>');
      let pi = patIdx.get(pkey);
      if (pi === undefined) {
        // Each stop's distance along the shape: its nearest point, in order.
        const sh = out.shapes[si], k = Math.cos((sh[1] * Math.PI) / 180);
        const P = [] as Array<[number, number]>;
        for (let i = 0; i < sh.length; i += 2) P.push([sh[i] * k * mPerDegLat, sh[i + 1] * mPerDegLat]);
        const cum = [0];
        for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
        let from = 0;
        const d = st.map((s, n) => {
          if (n === 0) return 0;
          if (n === st.length - 1) return Math.round(cum[cum.length - 1]);
          const [lo, la] = stops.get(s.stop)!, x = lo * k * mPerDegLat, y = la * mPerDegLat;
          let best = Infinity, at = from;
          for (let i = 1; i < P.length; i++) {
            const [ax, ay] = P[i - 1], [bx, by] = P[i], dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1e-9;
            const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2));
            const dd = Math.hypot(ax + u * dx - x, ay + u * dy - y), s2 = cum[i - 1] + u * Math.sqrt(L2);
            if (s2 >= from && dd < best) { best = dd; at = s2; }
          }
          from = at;
          return Math.round(at);
        });
        pi = out.patterns.push({ r: rIdx.get(t.route_id)!, s: si, d }) - 1;
        patIdx.set(pkey, pi);
      }
      const times = st.flatMap((s) => [Math.round(s.a / 60), Math.round(s.d / 60)]), skey = pi + '|' + times.join(',');
      let sa = sailings.get(skey);
      if (!sa) sailings.set(skey, (sa = { pi, times, days: new Set() }));
      for (const n of runs(t.service_id)) sa.days.add(n);
      kept++;
    }
    // Each sailing's days as a service: the weekdays it runs on most of, from r0 to r1, with the days added and dropped.
    const perWd = [0, 0, 0, 0, 0, 0, 0];
    for (let n = r0; n <= r1; n++) perWd[wdOf(n)]++;
    const sIdx = new Map<string, number>();
    for (const sa of sailings.values()) {
      if (!sa.days.size) continue;
      const c = [0, 0, 0, 0, 0, 0, 0];
      for (const n of sa.days) c[wdOf(n)]++;
      const m = c.reduce((mm, k, w) => (k * 2 > perWd[w] ? mm | (1 << w) : mm), 0);
      const a: number[] = [], x: number[] = [];
      for (let n = r0; n <= r1; n++) {
        const on = sa.days.has(n), byMask = !!(m & (1 << wdOf(n)));
        if (on && !byMask) a.push(n);
        else if (!on && byMask) x.push(n);
      }
      const v = { f: fi, m, s: r0, e: r1, ...(a.length ? { a } : {}), ...(x.length ? { x } : {}) }, key = JSON.stringify(v);
      let si = sIdx.get(key);
      if (si === undefined) sIdx.set(key, (si = out.services.push(v) - 1));
      out.trips.push([sa.pi, si, ...sa.times]);
    }
    const iso = (n: number) => new Date(n * 86400000).toISOString().slice(0, 10);
    console.log('  ' + g.id + ':', routes.length, 'ferry routes,', kept, 'trips (' + dup + ' duplicate sailings dropped) as', sailings.size, 'sailings,', sIdx.size, 'services,', iso(r0), 'to', iso(r1));
  }
  return out.trips.length ? out : null;
}

// ---- marinas and their ways out ----
const TZ = 14;
const tileX = (lon: number) => ((lon + 180) / 360) * 2 ** TZ;
const tileY = (lat: number) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** TZ; };
let tileUrl = '';
async function waterTile(x: number, y: number) {
  if (!tileUrl) {
    const j = (await (await fetch('https://tiles.openfreemap.org/planet', { headers: UA })).json()) as { tiles: string[] };
    tileUrl = j.tiles[0];
  }
  await mkdir(CACHE + '/tiles', { recursive: true });
  const b = await cached(CACHE + '/tiles/' + TZ + '-' + x + '-' + y + '.pbf', tileUrl.replace('{z}', String(TZ)).replace('{x}', String(x)).replace('{y}', String(y)));
  return new VectorTile(new PbfReader(new Uint8Array(b)));
}

/** Water raster: 1 water, 0 land, over [lon0, lat0]..[lon1, lat1] at cell metres. */
async function waterRaster(lon0: number, lat0: number, lon1: number, lat1: number, cell: number) {
  const k = Math.cos((((lat0 + lat1) / 2) * Math.PI) / 180);
  const W = Math.ceil(((lon1 - lon0) * k * mPerDegLat) / cell), H = Math.ceil(((lat1 - lat0) * mPerDegLat) / cell);
  const grid = new Uint8Array(W * H);
  // Each polygon (all its rings) scan-filled even-odd, rows at cell centres.
  const fill = (rings: Array<Array<[number, number]>>) => {
    let y0 = Infinity, y1 = -Infinity;
    for (const r of rings) for (const p of r) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    const ys = Math.max(0, Math.floor(y0)), ye = Math.min(H - 1, Math.ceil(y1));
    const xs: number[] = [];
    for (let j = ys; j <= ye; j++) {
      const yc = j + 0.5;
      xs.length = 0;
      for (const r of rings) for (let i = 0, n = r.length; i < n; i++) {
        const a = r[i], b = r[(i + 1) % n];
        if ((a[1] <= yc) !== (b[1] <= yc)) xs.push(a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const a = Math.max(0, Math.ceil(xs[i] - 0.5)), b = Math.min(W - 1, Math.floor(xs[i + 1] - 0.5));
        for (let x = a; x <= b; x++) grid[j * W + x] = 1;
      }
    }
  };
  const tx0 = Math.floor(tileX(lon0)), tx1 = Math.floor(tileX(lon1)), ty0 = Math.floor(tileY(lat1)), ty1 = Math.floor(tileY(lat0));
  const yOfLat = (lat: number) => ((lat1 - lat) * mPerDegLat) / cell, xOfLon = (lon: number) => ((lon - lon0) * k * mPerDegLat) / cell;
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    const vt = await waterTile(tx, ty), L = vt.layers.water;
    if (!L) continue;
    const toXY = (px: number, py: number): [number, number] => {
      const lon = ((tx + px / L.extent) / 2 ** TZ) * 360 - 180;
      const n = Math.PI - (2 * Math.PI * (ty + py / L.extent)) / 2 ** TZ;
      return [xOfLon(lon), yOfLat((180 / Math.PI) * Math.atan(Math.sinh(n)))];
    };
    for (let i = 0; i < L.length; i++) {
      const f = L.feature(i);
      if (f.type !== 3) continue;
      const cls = String((f.properties as Record<string, unknown>).class ?? 'ocean');
      if (cls === 'swimming_pool') continue;
      fill(f.loadGeometry().map((ring) => ring.map((p) => toXY(p.x, p.y))));
    }
  }
  return { grid, W, H, k, cell, lon0, lat1 };
}
type Raster = Awaited<ReturnType<typeof waterRaster>>;

/** Distance to the nearest land cell, in cells (chamfer 3-4). */
function distToLand(r: Raster) {
  const { grid, W, H } = r, D = new Float32Array(W * H);
  for (let i = 0; i < D.length; i++) D[i] = grid[i] ? 1e9 : 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; let v = D[i];
    if (x) v = Math.min(v, D[i - 1] + 3);
    if (y) { v = Math.min(v, D[i - W] + 3); if (x) v = Math.min(v, D[i - W - 1] + 4); if (x < W - 1) v = Math.min(v, D[i - W + 1] + 4); }
    D[i] = v;
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const i = y * W + x; let v = D[i];
    if (x < W - 1) v = Math.min(v, D[i + 1] + 3);
    if (y < H - 1) { v = Math.min(v, D[i + W] + 3); if (x < W - 1) v = Math.min(v, D[i + W + 1] + 4); if (x) v = Math.min(v, D[i + W - 1] + 4); }
    D[i] = v;
  }
  for (let i = 0; i < D.length; i++) D[i] /= 3;
  return D;
}

/** Dijkstra over water from a cell: the cost per metre grows near land (keeps mid-channel). */
function dijkstra(r: Raster, D: Float32Array, start: number, minD: number, stop?: (i: number) => boolean, maxCost = Infinity) {
  const { W, H } = r, n = W * H;
  const dist = new Float32Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
  // A binary heap on typed arrays (grown as needed).
  let heap = new Int32Array(1 << 16), hd = new Float32Array(1 << 16), size = 0;
  const push = (i: number, d: number) => {
    if (size === heap.length) {
      const h2 = new Int32Array(size * 2), d2 = new Float32Array(size * 2);
      h2.set(heap); d2.set(hd); heap = h2; hd = d2;
    }
    let c = size++;
    while (c) {
      const p = (c - 1) >> 1;
      if (hd[p] <= d) break;
      heap[c] = heap[p]; hd[c] = hd[p]; c = p;
    }
    heap[c] = i; hd[c] = d;
  };
  const pop = () => {
    const top = heap[0], td = hd[0];
    const li = heap[--size], ld = hd[size];
    let c = 0;
    for (;;) {
      const a = 2 * c + 1, b = a + 1;
      if (a >= size) break;
      const m = b < size && hd[b] < hd[a] ? b : a;
      if (hd[m] >= ld) break;
      heap[c] = heap[m]; hd[c] = hd[m]; c = m;
    }
    heap[c] = li; hd[c] = ld;
    popped = top; poppedD = td;
  };
  let popped = 0, poppedD = 0;
  dist[start] = 0; push(start, 0);
  const NB = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
  const near = 60 / r.cell; // within ~60 m of land costs more
  while (size) {
    pop();
    const i = popped, d = poppedD;
    if (d > dist[i]) continue;
    if (d > maxCost) break;
    if (stop?.(i)) return { dist, prev, end: i };
    const x = i % W, y = (i / W) | 0;
    for (const [dx, dy, l] of NB) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const j = ny * W + nx;
      if (D[j] < minD) continue;
      const nd = d + l * (1 + (3 * Math.max(0, near - D[j])) / near);
      if (nd < dist[j]) { dist[j] = nd; prev[j] = i; push(j, nd); }
    }
  }
  return { dist, prev, end: -1 };
}

function pathTo(r: Raster, D: Float32Array, prev: Int32Array, end: number) {
  const pts: Array<[number, number]> = [];
  for (let i = end; i >= 0; i = prev[i]) pts.push([(i % r.W) + 0.5, ((i / r.W) | 0) + 0.5]);
  pts.reverse();
  // Simplify, keeping every straight cut over water clear of land.
  const clear = (a: [number, number], b: [number, number]) => {
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]));
    for (let s = 0; s <= n; s++) {
      const x = Math.floor(a[0] + ((b[0] - a[0]) * s) / Math.max(1, n)), y = Math.floor(a[1] + ((b[1] - a[1]) * s) / Math.max(1, n));
      if (D[y * r.W + x] < 0.7) return false;
    }
    return true;
  };
  const simple = simplify(pts, 12 / r.cell, clear);
  return simple.flatMap(([x, y]) => [round5(r.lon0 + (x * r.cell) / (r.k * mPerDegLat)), round5(r.lat1 - (y * r.cell) / mPerDegLat)]);
}

type MarinaOut = { c: [number, number]; slips: number; out: number[]; roam: number[][] };

async function marinas(reg: Region): Promise<MarinaOut[]> {
  const [w, s, e, n] = reg.bbox;
  const files = (await readdir('public/boats')).filter((f) => /^\d+-\d+\.json$/.test(f));
  const seenP = new Set<string>(), polys: number[][] = [];
  for (const f of files) {
    const j = JSON.parse(await readFile('public/boats/' + f, 'utf8')) as { areas: Array<{ k: string; p: number[] }> };
    for (const a of j.areas) if (a.k === 'marina') {
      let cx = 0, cy = 0;
      for (let i = 0; i < a.p.length; i += 2) { cx += a.p[i]; cy += a.p[i + 1]; }
      cx /= a.p.length / 2; cy /= a.p.length / 2;
      const key = a.p.slice(0, 4).join(',');
      if (cx >= w && cx <= e && cy >= s && cy <= n && !seenP.has(key)) { seenP.add(key); polys.push(a.p); }
    }
  }
  // Area (m²) and centroid; drop tiny ones (a yacht club's lawn) and merge neighbours.
  const items = polys.map((p) => {
    const k = Math.cos((p[1] * Math.PI) / 180);
    let A = 0, cx = 0, cy = 0;
    for (let i = 0; i < p.length; i += 2) {
      const j = (i + 2) % p.length;
      const x0 = p[i] * k * mPerDegLat, y0 = p[i + 1] * mPerDegLat, x1 = p[j] * k * mPerDegLat, y1 = p[j + 1] * mPerDegLat, c = x0 * y1 - x1 * y0;
      A += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    }
    return { A: Math.abs(A / 2), c: [cx / (3 * A) / k / mPerDegLat, cy / (3 * A) / mPerDegLat] as [number, number], p };
  }).filter((m) => m.A > 4000) as Array<{ A: number; c: [number, number]; p: number[]; slips?: number }>;
  // Seeded harbours with no mapped marina near: a 150 m square round the point.
  for (const [lon, lat, slips] of reg.seeds ?? []) {
    const k = Math.cos((lat * Math.PI) / 180);
    if (items.some((m) => Math.hypot((m.c[0] - lon) * k, m.c[1] - lat) * mPerDegLat < 300)) continue;
    const dx = 150 / (k * mPerDegLat), dy = 150 / mPerDegLat;
    items.push({ A: slips * 260, c: [lon, lat], p: [lon - dx, lat - dy, lon + dx, lat - dy, lon + dx, lat + dy, lon - dx, lat + dy], slips });
  }
  items.sort((a, b) => b.A - a.A);
  const kept: typeof items = [];
  for (const m of items) {
    const k = Math.cos((m.c[1] * Math.PI) / 180);
    const twin = kept.find((q) => Math.hypot((q.c[0] - m.c[0]) * k, q.c[1] - m.c[1]) * mPerDegLat < 350);
    if (twin) twin.A += m.A; else kept.push({ ...m });
  }
  console.log('  ' + kept.length + ' marinas');
  const out: MarinaOut[] = [];
  for (const m of kept) {
    const span = 0.05, k = Math.cos((m.c[1] * Math.PI) / 180);
    const r = await waterRaster(m.c[0] - span / k, m.c[1] - span, m.c[0] + span / k, m.c[1] + span, 10);
    const D = distToLand(r);
    // Start: the water cell in the marina's polygon farthest from land (its basin).
    const X = (lon: number) => ((lon - r.lon0) * r.k * mPerDegLat) / r.cell, Y = (lat: number) => ((r.lat1 - lat) * mPerDegLat) / r.cell;
    let start = -1, best = -1;
    const p = m.p, ring = [] as Array<[number, number]>;
    for (let i = 0; i < p.length; i += 2) ring.push([X(p[i]), Y(p[i + 1])]);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of ring) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
    const inside = (x: number, y: number) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = ring[i], b = ring[j]; if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
    for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(r.H - 1, y1); y++) for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(r.W - 1, x1); x++)
      if (inside(x + 0.5, y + 0.5) && D[y * r.W + x] > best) { best = D[y * r.W + x]; start = y * r.W + x; }
    if (best < 1.5) { console.warn('   no water in marina at', m.c); continue; }
    // Out: to the first cell with open water round it (250 m from land).
    const OPEN = 250 / r.cell;
    // Keep 15 m off land where the channel allows; squeeze through narrower gaps (a bridge's piers) if not.
    let go = dijkstra(r, D, start, Math.min(1.5, best * 0.6), (i) => D[i] >= OPEN, 15000 / r.cell);
    if (go.end < 0) go = dijkstra(r, D, start, 0.7, (i) => D[i] >= OPEN, 15000 / r.cell);
    if (go.end < 0) { console.warn('   no way out from', m.c); continue; }
    const exit = pathTo(r, D, go.prev, go.end);
    // Roam: from the mouth, places 1.5-5 km off in open water, spread round.
    const fan = dijkstra(r, D, go.end, 150 / r.cell, undefined, 5000 / r.cell);
    const angles: number[] = [], roam: number[][] = [];
    const ex = go.end % r.W, ey = (go.end / r.W) | 0;
    const cand: number[] = [];
    for (let i = 0; i < fan.dist.length; i += 7) {
      const d = fan.dist[i] * r.cell;
      if (d > 1500 && d < 4800 && D[i] > 300 / r.cell) cand.push(i);
    }
    let seed = Math.floor(Math.abs(m.c[0] * 1e5 + m.c[1] * 1e7)) % 2147483647 || 1;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let tries = 0; tries < 300 && roam.length < 6 && cand.length; tries++) {
      const i = cand[Math.floor(rnd() * cand.length)];
      const ang = Math.atan2(((i / r.W) | 0) - ey, (i % r.W) - ex);
      if (angles.some((a) => Math.abs((((ang - a + 3 * Math.PI) % (2 * Math.PI)) - Math.PI)) < 0.35)) continue;
      angles.push(ang);
      roam.push(pathTo(r, D, fan.prev, i).slice(2)); // from the mouth (the exit's last point)
    }
    const slips = m.slips ?? Math.max(10, Math.min(1500, Math.round(m.A / 260)));
    out.push({ c: [round5(m.c[0]), round5(m.c[1])], slips, out: exit, roam });
    console.log('   marina', m.c.map((v) => v.toFixed(4)).join(','), 'slips', slips, 'exit pts', exit.length / 2, 'roam', roam.length);
  }
  return out;
}

// ---- ship lanes (src/data/shipLanes.ts): warn where one crosses land ----
/** Whether a point is on the OpenMapTiles water layer (z14). */
const tileRings = new Map<string, Array<Array<Array<[number, number]>>>>();
async function isWater(lon: number, lat: number) {
  const fx = tileX(lon), fy = tileY(lat), tx = Math.floor(fx), ty = Math.floor(fy), key = tx + '-' + ty;
  let polys = tileRings.get(key);
  if (!polys) {
    const L = (await waterTile(tx, ty)).layers.water;
    polys = [];
    if (L) for (let i = 0; i < L.length; i++) {
      const f = L.feature(i);
      if (f.type === 3 && (f.properties as Record<string, unknown>).class !== 'swimming_pool')
        polys.push(f.loadGeometry().map((r) => r.map((p) => [p.x / L.extent, p.y / L.extent] as [number, number])));
    }
    tileRings.set(key, polys);
  }
  const x = fx - tx, y = fy - ty;
  for (const rings of polys) {
    let c = false;
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[i], b = r[j];
      if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
    }
    if (c) return true;
  }
  return false;
}
async function checkLanes(reg: Region) {
  // A plain .ts import is fine for node; the path is built so the type checker doesn't follow it.
  const { SHIP_LANES } = (await import('../src/data/' + 'shipLanes.ts')) as { SHIP_LANES: Array<{ id: string; region: string; ll: number[] }> };
  for (const l of SHIP_LANES) {
    if (l.region !== reg.id) continue;
    const dry: string[] = [];
    for (let i = 2; i < l.ll.length; i += 2) {
      const [ax, ay, bx, by] = [l.ll[i - 2], l.ll[i - 1], l.ll[i], l.ll[i + 1]];
      const n = Math.ceil((Math.hypot((bx - ax) * Math.cos((ay * Math.PI) / 180), by - ay) * mPerDegLat) / 150);
      for (let s = 0; s <= n; s++) {
        const lon = ax + ((bx - ax) * s) / n, lat = ay + ((by - ay) * s) / n;
        if (!(await isWater(lon, lat))) dry.push(lon.toFixed(4) + ',' + lat.toFixed(4) + ' (leg ' + (i / 2) + ')');
      }
    }
    console.log('  lane', l.id, dry.length ? 'crosses land at ' + dry.slice(0, 8).join('; ') + (dry.length > 8 ? ' …' : '') : 'all water');
  }
}

await mkdir(CACHE, { recursive: true });
await mkdir(OUT, { recursive: true });
// node scripts/build-harbour-traffic.ts [region] [--ferries: keep the baked marinas, rebuild the timetables] [--lanes: only check the ship lanes]
const args = process.argv.slice(2), only = args.find((a) => !a.startsWith('--'));
const index: Array<{ id: string; bbox: number[]; tz: string }> = [];
for (const reg of REGIONS) {
  index.push({ id: reg.id, bbox: reg.bbox, tz: reg.tz });
  if (only && only !== reg.id) continue;
  console.log(reg.id);
  await checkLanes(reg);
  if (args.includes('--lanes')) continue;
  const path = OUT + '/' + reg.id + '.json';
  const old = args.includes('--ferries') && (await exists(path)) ? (JSON.parse(await readFile(path, 'utf8')) as { marinas: MarinaOut[] }) : null;
  const data = { v: 2, id: reg.id, tz: reg.tz, ferries: await ferries(reg), marinas: old ? old.marinas : await marinas(reg) };
  const json = JSON.stringify(data);
  await writeFile(path, json);
  console.log('  wrote', path, (json.length / 1024).toFixed(1), 'KB');
}
await writeFile(OUT + '/index.json', JSON.stringify({ v: 2, regions: index }));
