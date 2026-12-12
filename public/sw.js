// Tideline area cache (docs/area-build-plan.md).
// Serve: a map-data request that a built area saved is answered from it.
// Record: while an area builds, map-data responses are saved into its cache.
// Live data (weather, tides, buoys, aircraft, clouds, search) is never touched.

const AREA = 'tl-area-';
const META = 'tl-meta';
const REC_KEY = '/__tl/recording';
/** Static map data only. */
const HOSTS = new Set([
  's3.amazonaws.com', // Terrarium elevation
  'gis.ngdc.noaa.gov', // NOAA DEM
  'basemap.nationalmap.gov', // USGS imagery
  'imagery.nationalmap.gov', // NAIP
  'imagery.geoplatform.gov', // tree canopy
  'tiles.openfreemap.org', // vector tiles
  'stac.overturemaps.org',
  'overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com',
]);

/** Area being recorded ({id, until}); undefined until read back after a restart. */
let rec;
async function recording() {
  if (rec === undefined) {
    const r = await (await caches.open(META)).match(REC_KEY);
    rec = r ? await r.json().catch(() => null) : null;
  }
  // A build left running (tab closed mid-way) stops recording on its own.
  return rec && Date.now() < rec.until ? rec.id : null;
}

const wanted = (url) =>
  url.origin === self.location.origin ? url.pathname.startsWith('/api/canopy') : HOSTS.has(url.host);

// PMTiles reads byte ranges: Cache API stores no 206s, so a range is saved as
// a 200 under its own key and handed back as the 206 it was.
const keyOf = (req) => {
  const range = req.headers.get('range');
  return range ? req.url + '#' + range.replace(/\s/g, '') : req.url;
};
const KEEP = ['content-type', 'content-range', 'etag', 'last-modified', 'content-encoding'];

async function save(id, req, res) {
  const h = new Headers();
  for (const k of KEEP) { const v = res.headers.get(k); if (v) h.set(k, v); }
  if (res.status === 206) h.set('x-tl-partial', '1');
  const body = await res.arrayBuffer();
  await (await caches.open(AREA + id)).put(keyOf(req), new Response(body, { status: 200, headers: h }));
}

function revive(hit) {
  if (!hit.headers.get('x-tl-partial')) return hit;
  const h = new Headers(hit.headers);
  h.delete('x-tl-partial');
  return new Response(hit.body, { status: 206, headers: h });
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (!wanted(url)) return;
  e.respondWith((async () => {
    const id = await recording();
    const hit = await caches.match(keyOf(req), { ignoreVary: true });
    if (hit) {
      // Saved by another area: this one keeps its own copy (deleting either leaves no holes).
      if (id) e.waitUntil(caches.open(AREA + id).then(async (c) => { if (!(await c.match(keyOf(req)))) await c.put(keyOf(req), hit.clone()); }).catch(() => {}));
      return revive(hit);
    }
    const res = await fetch(req);
    if (id && (res.status === 200 || res.status === 206) && (res.type === 'basic' || res.type === 'cors')) {
      e.waitUntil(save(id, req, res.clone()).catch(() => {}));
    }
    return res;
  })());
});

async function sizeOf(id) {
  const c = await caches.open(AREA + id);
  const keys = await c.keys();
  let bytes = 0;
  for (const k of keys) {
    const r = await c.match(k);
    if (r) bytes += (await r.blob()).size;
  }
  return { files: keys.length, bytes };
}

self.addEventListener('message', (e) => {
  const { type, id } = e.data || {};
  const reply = (v) => e.ports[0] && e.ports[0].postMessage(v);
  e.waitUntil((async () => {
    const meta = await caches.open(META);
    if (type === 'record') { rec = { id, until: Date.now() + (e.data.ms || 20 * 60_000) }; await meta.put(REC_KEY, new Response(JSON.stringify(rec))); reply({ ok: true }); }
    else if (type === 'stop') { rec = null; await meta.delete(REC_KEY); reply({ ok: true, ...(id ? await sizeOf(id) : {}) }); }
    else if (type === 'size') reply({ ok: true, ...(await sizeOf(id)) });
    else if (type === 'ping') reply({ ok: true, rec: await recording() });
  })());
});
