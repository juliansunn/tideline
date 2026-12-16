// Private to the opt-in stream viewer. Never touch the saved-area namespace.
// Only store fixed XYZ tiles whose response explicitly permits reuse.
export function expires(headers: Headers, now: number) {
  const cc = headers.get('cache-control') ?? '';
  if (/no-store|no-cache|private/i.test(cc)) return 0;
  const seconds = Number(cc.match(/(?:^|,)\s*max-age=(\d+)/i)?.[1] ?? 0);
  const age = Number(headers.get('age') ?? 0);
  const date = Date.parse(headers.get('date') ?? '');
  return Math.min(Number.isFinite(date) ? date : now, now - age * 1000) + Math.min(seconds, 3600) * 1000;
}

const MB = 1024 * 1024;
let connection: Promise<IDBDatabase> | undefined;
function open() {
  return (connection ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('tl-stream-xyz-v1', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('tiles');
      req.result.createObjectStore('sizes');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}
type Entry = { blob: Blob; until: number };
async function read(url: string) {
  const db = await open();
  return new Promise<Entry | undefined>((resolve, reject) => {
    const req = db.transaction('tiles').objectStore('tiles').get(url);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function write(url: string, entry: Entry) {
  const { quota, usage } = await navigator.storage.estimate();
  if (!quota || quota - (usage ?? 0) < 128 * MB) return;
  const limit = Math.min(96 * MB, quota * 0.02);
  if (entry.blob.size > limit) return;
  const db = await open();
  // Serialize admission across workers. Scan only metadata, never tile bodies.
  const tx = db.transaction(['tiles', 'sizes'], 'readwrite');
  const tiles = tx.objectStore('tiles'),
    sizes = tx.objectStore('sizes');
  const req = sizes.getAll();
  req.onsuccess = () => {
    const now = Date.now();
    let bytes = entry.blob.size;
    const rows = req.result.sort((a, b) => b.at - a.at);
    for (const row of rows) {
      if (row.url === url) continue;
      if (row.until <= now || row.size + bytes > limit) {
        sizes.delete(row.url);
        tiles.delete(row.url);
      } else bytes += row.size;
    }
    tiles.put(entry, url);
    sizes.put({ url, at: now, size: entry.blob.size, until: entry.until }, url);
  };
}

export async function staticTile(url: string, signal: AbortSignal, cache: boolean) {
  const start = performance.now();
  const eligible =
    cache &&
    (url.startsWith('https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/') ||
      url.startsWith('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/'));
  const hit = eligible ? await read(url).catch(() => undefined) : undefined;
  signal.throwIfAborted();
  if (hit && hit.until > Date.now()) return { blob: hit.blob, hit: true, ms: performance.now() - start };
  const r = await fetch(url, { signal });
  if (!r.ok) return null;
  const blob = await r.blob();
  const until = expires(r.headers, Date.now());
  if (eligible && until > Date.now() && blob.type.startsWith('image/'))
    void write(url, { blob, until }).catch(() => {});
  return { blob, hit: false, ms: performance.now() - start };
}
