// Builds the static catalogs the app ships with: every NOAA tide-prediction
// station, every water-level gauge (for the Great Lakes), and NDBC/CDIP buoys
// in US waters. Run: node scripts/build-catalog.ts  (Node 24 strips the types.)
// Output: public/catalog/{stations,gauges,buoys}.json, committed.

import { mkdir, writeFile } from 'node:fs/promises';

const UA = 'tideline/0.2 (coastal tide simulator; catalog build)';
const MDAPI = 'https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json';

async function get(url: string): Promise<string> {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

// US waters, including Alaska across the antimeridian, Hawaii, PR/USVI, Guam/CNMI and American Samoa.
function inUS(lat: number, lon: number): boolean {
  if (lat >= 15 && lat <= 72 && lon >= -180 && lon <= -60) return true; // CONUS, AK, HI, Caribbean
  if (lat >= 50 && lat <= 56 && lon >= 170) return true; // western Aleutians
  if (lat >= 13 && lat <= 21 && lon >= 144 && lon <= 147) return true; // Guam, CNMI
  if (lat >= -15 && lat <= -10 && lon >= -172 && lon <= -168) return true; // American Samoa
  return false;
}

const round = (x: number) => Math.round(x * 1e4) / 1e4;

type MdStation = { id: string; name: string; state: string; lat: number; lng: number; type?: string; reference_id?: string; greatlakes?: boolean; tidal?: boolean };

const tide = JSON.parse(await get(`${MDAPI}?type=tidepredictions`)).stations as MdStation[];
const stations = tide
  .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng))
  .map((s) => [s.id, s.name.trim(), s.state ?? '', round(s.lat), round(s.lng), s.type === 'R' ? 'R' : 'S', s.reference_id ?? '']);

const wl = JSON.parse(await get(`${MDAPI}?type=waterlevels`)).stations as MdStation[];
const gauges = wl.map((s) => [s.id, s.name.trim(), s.state ?? '', round(s.lat), round(s.lng), s.greatlakes ? 1 : 0]);

const xml = await get('https://www.ndbc.noaa.gov/activestations.xml');
const attr = (tag: string, k: string) => tag.match(new RegExp(`\\b${k}="([^"]*)"`))?.[1] ?? '';
const buoys = [...xml.matchAll(/<station [^>]*>/g)]
  .map((m) => m[0])
  .filter((t) => attr(t, 'type') === 'buoy' && attr(t, 'dart') !== 'y')
  .map((t) => [attr(t, 'id').toUpperCase(), attr(t, 'name').replace(/&amp;/g, '&').trim(), round(+attr(t, 'lat')), round(+attr(t, 'lon'))] as const)
  .filter(([, , lat, lon]) => inUS(lat, lon));

await mkdir('public/catalog', { recursive: true });
const note = (fields: string[]) => ({ fields, generated: new Date().toISOString().slice(0, 10) });
await writeFile('public/catalog/stations.json', JSON.stringify({ ...note(['id', 'name', 'state', 'lat', 'lon', 'type', 'ref']), rows: stations }));
await writeFile('public/catalog/gauges.json', JSON.stringify({ ...note(['id', 'name', 'state', 'lat', 'lon', 'greatlakes']), rows: gauges }));
await writeFile('public/catalog/buoys.json', JSON.stringify({ ...note(['id', 'name', 'lat', 'lon']), rows: buoys }));
console.log(`stations ${stations.length}, gauges ${gauges.length}, buoys ${buoys.length}`);
