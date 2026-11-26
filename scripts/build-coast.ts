// Builds public/catalog/coast.json: sample points every few km along the US
// coast with the direction the shore faces and how far open water reaches in
// 16 directions (fetch). The impact map uses these to judge which swells can
// reach each stretch of shore. Run with: npm run coast
// Source: Natural Earth 10m coastline + land + minor islands (public domain),
// cached in data/ne/.
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';

const NE_URL = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/';
const CACHE = 'data/ne';
const SPACING_KM = 4;
const RES = 0.01; // land raster cell, degrees
const MAX_FETCH = 600; // km
export const DIRS = 16;

type Ring = number[][];
type Region = { id: string; raster: [number, number, number, number]; keep: (lat: number, lon: number) => boolean };

// raster = [west, south, east, north]; keep() trims the coastline to US shores.
const REGIONS: Region[] = [
  {
    id: 'west', raster: [-134, 26, -112, 52],
    keep: (la, lo) => la > 32.53 && la < 49.0 && lo < -117 && !(la > 48.3 && lo < -123.25),
  },
  {
    id: 'east', raster: [-100, 17, -60, 48],
    keep: (la, lo) => la > 24.4 && la < 45.2 && lo > -97.6 && lo < -66.95 && !(la < 25.84 && lo < -96) && !(la < 27.5 && lo > -79.9) && !(la > 44.75 && lo > -67.05),
  },
  { id: 'hawaii', raster: [-166, 13, -149, 28], keep: (la, lo) => la > 18.8 && la < 22.4 && lo > -160.6 && lo < -154.6 },
  {
    id: 'caribbean', raster: [-71, 14, -60, 22],
    keep: (la, lo) => la > 17.6 && la < 18.6 && lo > -67.5 && lo < -64.5 && !(lo > -64.68 && la > 18.36),
  },
];

async function ne(name: string) {
  const path = CACHE + '/' + name + '.geojson';
  try { await access(path); } catch {
    await mkdir(CACHE, { recursive: true });
    const r = await fetch(NE_URL + name + '.geojson');
    if (!r.ok) throw new Error(name + ' ' + r.status);
    await writeFile(path, Buffer.from(await r.arrayBuffer()));
  }
  return JSON.parse(await readFile(path, 'utf8'));
}

function polygons(fc: { features: Array<{ geometry: { type: string; coordinates: unknown } }> }): Ring[][] {
  const out: Ring[][] = [];
  for (const f of fc.features) {
    if (f.geometry.type === 'Polygon') out.push(f.geometry.coordinates as Ring[]);
    else if (f.geometry.type === 'MultiPolygon') out.push(...(f.geometry.coordinates as Ring[][]));
  }
  return out;
}

class LandMask {
  w: number; h: number; data: Uint8Array; box: [number, number, number, number];
  constructor(box: [number, number, number, number], polys: Ring[][]) {
    this.box = box;
    const [w0, s0, e0, n0] = box;
    this.w = Math.round((e0 - w0) / RES);
    this.h = Math.round((n0 - s0) / RES);
    this.data = new Uint8Array(this.w * this.h);
    for (const poly of polys) {
      let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity;
      for (const ring of poly) for (const [x, y] of ring) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
      if (maxY < s0 || minY > n0 || maxX < w0 || minX > e0) continue;
      const rows = new Map<number, number[]>();
      for (const ring of poly) {
        for (let i = 0; i < ring.length - 1; i++) {
          const [x1, y1] = ring[i], [x2, y2] = ring[i + 1];
          if (y1 === y2) continue;
          const ya = Math.min(y1, y2), yb = Math.max(y1, y2);
          const r0 = Math.max(0, Math.ceil((ya - s0) / RES - 0.5)), r1 = Math.min(this.h - 1, Math.floor((yb - s0) / RES - 0.5));
          for (let r = r0; r <= r1; r++) {
            const yc = s0 + (r + 0.5) * RES;
            if (yc < ya || yc >= yb) continue;
            const x = x1 + ((yc - y1) / (y2 - y1)) * (x2 - x1);
            let list = rows.get(r);
            if (!list) rows.set(r, (list = []));
            list.push(x);
          }
        }
      }
      for (const [r, xs] of rows) {
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const c0 = Math.max(0, Math.ceil((xs[k] - w0) / RES - 0.5)), c1 = Math.min(this.w - 1, Math.floor((xs[k + 1] - w0) / RES - 0.5));
          for (let c = c0; c <= c1; c++) this.data[r * this.w + c] = 1;
        }
      }
    }
  }
  land(lat: number, lon: number) {
    const c = Math.floor((lon - this.box[0]) / RES), r = Math.floor((lat - this.box[1]) / RES);
    if (c < 0 || r < 0 || c >= this.w || r >= this.h) return false;
    return this.data[r * this.w + c] === 1;
  }
}

const KM_LAT = 111.32;
const move = (lat: number, lon: number, az: number, km: number): [number, number] => {
  const a = (az * Math.PI) / 180;
  return [lat + (Math.cos(a) * km) / KM_LAT, lon + (Math.sin(a) * km) / (KM_LAT * Math.cos((lat * Math.PI) / 180))];
};
const dist = (a: number[], b: number[]) => {
  const dx = (b[0] - a[0]) * KM_LAT * Math.cos((((a[1] + b[1]) / 2) * Math.PI) / 180), dy = (b[1] - a[1]) * KM_LAT;
  return Math.hypot(dx, dy);
};

function resample(line: number[][], step: number): number[][] {
  const out = [line[0]];
  let carry = 0;
  for (let i = 0; i < line.length - 1; i++) {
    const d = dist(line[i], line[i + 1]);
    let s = step - carry;
    while (s <= d) {
      const f = s / d;
      out.push([line[i][0] + f * (line[i + 1][0] - line[i][0]), line[i][1] + f * (line[i + 1][1] - line[i][1])]);
      s += step;
    }
    carry = d - (s - step);
  }
  return out;
}

function fetchKm(mask: LandMask, lat: number, lon: number, az: number) {
  let s = 1;
  while (s < MAX_FETCH) {
    const [la, lo] = move(lat, lon, az, s);
    if (mask.land(la, lo)) return s;
    s += s < 40 ? 0.5 : s < 150 ? 2 : 5;
  }
  return MAX_FETCH;
}

async function main() {
  const [coast, land, minor] = await Promise.all([ne('ne_10m_coastline'), ne('ne_10m_land'), ne('ne_10m_minor_islands')]);
  const polys = [...polygons(land), ...polygons(minor)];
  const lines: number[][][] = [];
  for (const f of coast.features) {
    if (f.geometry.type === 'LineString') lines.push(f.geometry.coordinates);
    else if (f.geometry.type === 'MultiLineString') lines.push(...f.geometry.coordinates);
  }
  // also use minor island outlines as coastline
  for (const p of polygons(minor)) lines.push(p[0]);
  const rows: number[][] = [];
  for (const reg of REGIONS) {
    const mask = new LandMask(reg.raster, polys);
    let n = 0;
    for (const line of lines) {
      const pts = resample(line, SPACING_KM);
      let run = false;
      for (let i = 0; i < pts.length; i++) {
        const [lon, lat] = pts[i];
        if (!reg.keep(lat, lon)) { run = false; continue; }
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        const tx = (b[0] - a[0]) * Math.cos((lat * Math.PI) / 180), ty = b[1] - a[1];
        const tang = (Math.atan2(tx, ty) * 180) / Math.PI; // azimuth along the line
        const fetch = [] as number[];
        for (let k = 0; k < DIRS; k++) fetch.push(fetchKm(mask, lat, lon, (k * 360) / DIRS));
        // seaward normal: the side of the line with more open water
        const side = (az: number) => { let o = 0; for (let k = -2; k <= 2; k++) o += fetch[(((Math.round((az + k * 22.5) / 22.5)) % DIRS) + DIRS) % DIRS]; return o; };
        const nA = (tang + 90 + 360) % 360, nB = (tang + 270) % 360;
        const normal = side(nA) >= side(nB) ? nA : nB;
        if (Math.max(...fetch) < 2) continue; // landlocked artefact
        rows.push([+lat.toFixed(4), +lon.toFixed(4), Math.round(normal), run ? 0 : 1, ...fetch.map((f) => Math.round(f))]);
        run = true;
        n++;
      }
    }
    console.log(reg.id, n, 'samples');
  }
  // Tide stations for the tidepool view: NOAA stations on the coast (within
  // 3 km of a sample), one per ~0.25° cell, reference stations preferred.
  // Harmonic constants come from @neaps/tide-database (NOAA, public domain),
  // so the map predicts tides in the browser with no API calls.
  const { stations } = await import('@neaps/tide-database');
  const cell = new Map<string, number[]>();
  for (const r of rows) {
    const k = Math.floor(r[0] * 10) + ',' + Math.floor(r[1] * 10);
    let l = cell.get(k);
    if (!l) cell.set(k, (l = []));
    l.push(r[0], r[1]);
  }
  const onCoast = (lat: number, lon: number) => {
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const l = cell.get((Math.floor(lat * 10) + a) + ',' + (Math.floor(lon * 10) + b));
      if (l) for (let i = 0; i < l.length; i += 2) if (dist([lon, lat], [l[i + 1], l[i]]) < 3) return true;
    }
    return false;
  };
  type DbStation = { id: string; name: string; latitude: number; longitude: number; type: string; region_code?: string; datums?: Record<string, number>; harmonic_constituents?: Array<{ name: string; amplitude: number; phase: number }>; offsets?: { reference: string; time: { high: number; low: number }; height: { high: number; low: number; type: string } } };
  const picked = new Map<string, DbStation>();
  for (const s of stations as unknown as DbStation[]) {
    if (!s.id.startsWith('noaa/') || !s.datums || s.datums.MSL == null || s.datums.MLLW == null || !s.harmonic_constituents?.length) continue;
    if (!onCoast(s.latitude, s.longitude)) continue;
    const k = Math.round(s.latitude / 0.25) + ',' + Math.round(s.longitude / 0.25);
    const cur = picked.get(k);
    if (!cur || (cur.type !== 'reference' && s.type === 'reference')) picked.set(k, s);
  }
  const harmonics: Record<string, Array<[string, number, number]>> = {};
  const tideStations = [...picked.values()].map((s) => {
    const ref = s.offsets?.reference ?? s.id;
    harmonics[ref] ??= s.harmonic_constituents!.filter((c) => c.amplitude >= 0.003).map((c) => [c.name, +c.amplitude.toFixed(3), +c.phase.toFixed(1)]);
    const o = s.offsets;
    return {
      id: s.id.slice(5), name: s.name, state: (s.region_code ?? '').replace('US-', ''), lat: +s.latitude.toFixed(4), lon: +s.longitude.toFixed(4),
      z0: +(s.datums!.MSL - s.datums!.MLLW).toFixed(3), ref,
      ...(o ? { off: [o.time.high, o.time.low, +o.height.high.toFixed(3), +o.height.low.toFixed(3), o.height.type === 'ratio' ? 1 : 0] } : {}),
    };
  });
  console.log('tide stations', tideStations.length, 'harmonic sets', Object.keys(harmonics).length);
  await writeFile('public/catalog/tides.json', JSON.stringify({ source: 'NOAA CO-OPS harmonic constants via @neaps/tide-database', generated: new Date().toISOString().slice(0, 10), stations: tideStations, harmonics }));
  const out = { fields: ['lat', 'lon', 'normal', 'start', 'fetch16'], spacingKm: SPACING_KM, maxFetchKm: MAX_FETCH, generated: new Date().toISOString().slice(0, 10), rows };
  await writeFile('public/catalog/coast.json', JSON.stringify(out));
  console.log('total', rows.length);
}

await main();
