// Built areas: map data saved in the browser by public/sw.js so a place loads
// with no network wait (docs/area-build-plan.md). This keeps the list and
// talks to the service worker.

export type Area = {
  id: string;
  name: string;
  lat: number;
  lon: number;
  /** Side of the square, km. */
  sizeKm: number;
  builtAt: number;
  files: number;
  bytes: number;
};

const KEY = 'tl-areas';

export function listAreas(): Area[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Area[]; } catch { return []; }
}
function saveAreas(a: Area[]) {
  try { localStorage.setItem(KEY, JSON.stringify(a)); } catch {}
}
export function putArea(a: Area) {
  saveAreas([a, ...listAreas().filter((x) => x.id !== a.id)]);
}

/** Lon/lat box of an area (w s e n). */
export function areaBox(a: Pick<Area, 'lat' | 'lon' | 'sizeKm'>): [number, number, number, number] {
  const dLat = a.sizeKm / 2 / 111.32, dLon = dLat / Math.cos((a.lat * Math.PI) / 180);
  return [a.lon - dLon, a.lat - dLat, a.lon + dLon, a.lat + dLat];
}
export function areaAt(lat: number, lon: number): Area | null {
  return listAreas().find((a) => { const [w, s, e, n] = areaBox(a); return lon >= w && lon <= e && lat >= s && lat <= n; }) ?? null;
}

export const supported = () => typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof caches !== 'undefined';

/** Register the worker (every load: serving built areas needs it). */
export async function startAreaWorker() {
  if (!supported()) return;
  try { await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }); } catch (e) { console.warn('area cache unavailable', e); }
}

/** True when this page's requests (workers included) go through the worker. */
export const controlled = () => supported() && !!navigator.serviceWorker.controller;

async function ask<T = Record<string, unknown>>(msg: object): Promise<T & { ok?: boolean }> {
  const reg = await navigator.serviceWorker.ready;
  const sw = navigator.serviceWorker.controller ?? reg.active;
  if (!sw) throw new Error('no service worker');
  return new Promise((resolve, reject) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => reject(new Error('service worker did not answer')), 60_000);
    ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data); };
    sw.postMessage(msg, [ch.port2]);
  });
}

/** Save map data into area id until stopped (or 20 min). */
export const record = (id: string) => ask({ type: 'record', id });
export const stopRecording = (id?: string) => ask<{ files?: number; bytes?: number }>({ type: 'stop', id });

export async function deleteArea(id: string) {
  saveAreas(listAreas().filter((a) => a.id !== id));
  if (supported()) await caches.delete('tl-area-' + id);
}

/** Ask the browser not to evict built areas when space runs low. */
export async function keepStorage() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}
export async function storageUse(): Promise<{ used: number; quota: number } | null> {
  try { const e = await navigator.storage.estimate(); return { used: e.usage ?? 0, quota: e.quota ?? 0 }; } catch { return null; }
}

// --- The build queue: areas waiting to build, one at a time (each from a fresh page load). ---

export type Job = {
  id: string;
  name: string;
  lat: number;
  lon: number;
  sizeKm: number;
  status: 'waiting' | 'building' | 'failed';
  error?: string;
  /** Rebuild: the area this one replaces once it's done. */
  replaces?: string;
};
/** Where to come back to when the queue is done. */
export type Run = { lat: number; lon: number; name?: string };

const QUEUE = 'tl-area-queue';
const RUN = 'tl-area-run';
const read = <T,>(k: string, d: T): T => { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } };
const write = (k: string, v: unknown) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch {} };

export const listQueue = () => read<Job[]>(QUEUE, []);
const saveQueue = (q: Job[]) => write(QUEUE, q);
export function newAreaId(name: string) {
  return `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'area'}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}
export function enqueue(j: Omit<Job, 'status' | 'id'> & { id?: string }) {
  const job: Job = { ...j, id: j.id ?? newAreaId(j.name), status: 'waiting' };
  saveQueue([...listQueue(), job]);
  return job;
}
export const updateJob = (id: string, patch: Partial<Job>) => saveQueue(listQueue().map((j) => (j.id === id ? { ...j, ...patch } : j)));
export const removeJob = (id: string) => saveQueue(listQueue().filter((j) => j.id !== id));
/** Failed jobs back to waiting. */
export const retryFailed = () => saveQueue(listQueue().map((j) => (j.status === 'failed' ? { ...j, status: 'waiting', error: undefined } : j)));
export const nextJob = () => listQueue().find((j) => j.status === 'waiting') ?? null;
export const buildingJob = () => listQueue().find((j) => j.status === 'building') ?? null;

export const getRun = () => read<Run | null>(RUN, null);
export const setRun = (r: Run | null) => write(RUN, r);

/** Tour stops for a size, and a rough build time (s): ~6 s a stop plus the load. */
export const buildSeconds = (sizeKm: number) => 20 + 6 * (2 + Math.max(1, Math.round(sizeKm / 2)) ** 2);

/** The area the worker is recording now, if any. */
export const recordingNow = async () => (await ask<{ rec?: string | null }>({ type: 'ping' })).rec ?? null;

export const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
