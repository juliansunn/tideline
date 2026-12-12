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
const PENDING = 'tl-area-pending';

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

/** A build that has to reload the page first (the worker wasn't in control yet). */
export function setPending(p: { name: string; lat: number; lon: number; sizeKm: number; id: string } | null) {
  try { if (p) sessionStorage.setItem(PENDING, JSON.stringify(p)); else sessionStorage.removeItem(PENDING); } catch {}
}
export function takePending(): { name: string; lat: number; lon: number; sizeKm: number; id: string } | null {
  try { const v = sessionStorage.getItem(PENDING); sessionStorage.removeItem(PENDING); return v ? JSON.parse(v) : null; } catch { return null; }
}

export const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
