// Builds src/data/bridges.json: the world's big suspension and cable-stayed
// bridges, so the detail tiles can draw their towers, cables and decks as
// they are (OpenMapTiles has the deck but not the structure).
//   Wikidata: which bridges, their type, main span, tower height, clearance.
//   OpenStreetMap (Overpass): the deck's line, and the towers where mapped.
// Run: node scripts/build-bridges.ts   (Node 24 strips the types.)
// Hand corrections live in OVERRIDES below.

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const UA = 'tideline/0.2 (coastal tide simulator; bridge build)';
const OVERPASS = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const MIN_SPAN = 300;
/** Wikidata calls these cable-stayed (Brooklyn: both); they read as suspension bridges. */
const TYPE_FIX: Record<string, 'suspension' | 'cable-stayed'> = { 'Ōnaruto Bridge': 'suspension', 'Brăila Bridge': 'suspension', 'Brooklyn Bridge': 'suspension' };

type Kind = 'suspension' | 'cable-stayed';
type LL = [number, number];
export type Bridge = { name: string; wd?: string; type: Kind; a: LL; towers: LL[]; b: LL; top: number; deck: number; width: number; colour?: string };

async function post(url: string, body: string, accept: string): Promise<string> {
  const res = await fetch(url, { method: 'POST', body, headers: { 'User-Agent': UA, Accept: accept, 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(240_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}
async function overpass(q: string): Promise<{ elements: OsmEl[] }> {
  // OVERPASS_CACHE=dir: keep responses, so re-runs after editing OVERRIDES don't hit the servers again
  const dir = process.env.OVERPASS_CACHE;
  const key = dir ? `${dir}/${createHash('sha1').update(q).digest('hex')}.json` : '';
  if (dir) { try { return JSON.parse(await readFile(key, 'utf8')); } catch { /* not cached */ } }
  const res = await overpassLive(q);
  if (dir) await writeFile(key, JSON.stringify(res));
  return res;
}
async function overpassLive(q: string): Promise<{ elements: OsmEl[] }> {
  for (const u of OVERPASS) {
    for (let i = 0; i < 3; i++) {
      try { return JSON.parse(await post(u, 'data=' + encodeURIComponent(q), 'application/json')); }
      catch (e) { console.warn(String(e).slice(0, 120)); await new Promise((r) => setTimeout(r, 5000 * (i + 1))); }
    }
  }
  throw new Error('every Overpass server failed');
}
type OsmEl = { type: string; id: number; tags?: Record<string, string>; geometry?: { lat: number; lon: number }[]; center?: { lat: number; lon: number }; lat?: number; lon?: number };

// --- Wikidata
const UNIT: Record<string, number> = { Q11573: 1, Q3710: 0.3048, Q828224: 1000 };
const TYPE: Record<string, string> = { Q12570: 'suspension', Q7448015: 'suspension', Q158555: 'cable-stayed', Q1429218: 'cantilever', Q158438: 'arch' };
const sparql = `SELECT ?b ?bLabel ?type ?span ?su ?h ?hu ?c ?cu ?coord WHERE {
  VALUES ?type { wd:Q12570 wd:Q7448015 wd:Q158555 wd:Q1429218 wd:Q158438 }
  ?b wdt:P31 ?type; p:P2787/psv:P2787 [wikibase:quantityAmount ?span; wikibase:quantityUnit ?su]; wdt:P625 ?coord.
  OPTIONAL { ?b p:P2048/psv:P2048 [wikibase:quantityAmount ?h; wikibase:quantityUnit ?hu] }
  OPTIONAL { ?b p:P2793/psv:P2793 [wikibase:quantityAmount ?c; wikibase:quantityUnit ?cu] }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}`;
const sjKey = process.env.OVERPASS_CACHE ? `${process.env.OVERPASS_CACHE}/wikidata.json` : '';
const sj = JSON.parse(await readFile(sjKey, 'utf8').catch(async () => {
  const t = await post('https://query.wikidata.org/sparql', 'query=' + encodeURIComponent(sparql), 'application/sparql-results+json');
  if (sjKey) await writeFile(sjKey, t);
  return t;
}));
type Wd = { id: string; name: string; types: Set<string>; span: number; h: number | null; c: number | null; lat: number; lon: number };
const wds = new Map<string, Wd>();
const qty = (v: { value: string } | undefined, u: { value: string } | undefined) => (v ? Number(v.value) * (UNIT[u?.value.split('/').pop() ?? ''] ?? NaN) : NaN);
for (const r of sj.results.bindings) {
  const id = r.b.value.split('/').pop();
  const [lon, lat] = r.coord.value.match(/-?[\d.]+/g).map(Number);
  const e = wds.get(id) ?? { id, name: r.bLabel.value, types: new Set(), span: 0, h: null, c: null, lat, lon };
  e.types.add(TYPE[r.type.value.split('/').pop()]);
  const s = qty(r.span, r.su), h = qty(r.h, r.hu), c = qty(r.c, r.cu);
  if (s > e.span) e.span = s;
  if (h > 0) e.h = Math.max(e.h ?? 0, h);
  if (c > 0) e.c = Math.max(e.c ?? 0, c);
  wds.set(id, e);
}
const cands = [...wds.values()].filter((e) => e.span >= MIN_SPAN && (e.types.has('suspension') || e.types.has('cable-stayed')) && !/former|old /i.test(e.name));
console.log(`wikidata: ${cands.length} candidates`);

// --- OpenStreetMap: decks by wikidata tag, else by name near the coordinate; towers near the decks.
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const q = `[out:json][timeout:200];
(way["wikidata"~"^(${cands.map((e) => e.id).join('|')})$"]["bridge"];
${cands.map((e) => `way(around:3000,${e.lat},${e.lon})["bridge"]["name"="${esc(e.name)}"];`).join('\n')}
)->.b;
.b out tags geom;
(nwr(around.b:80)["tower:type"="bridge"];nwr(around.b:80)["bridge:support"~"pylon|tower"];way(around.b:80)["building:part"]["height"];)->.t;
.t out tags center;`;
const osm = await overpass(q);
let decks = osm.elements.filter((e) => e.geometry && e.tags?.bridge);
// Names differ between the two (scripts, dashes, "Bridge" in another language): for the rest, the
// big road and rail bridges near Wikidata's coordinate. fit() keeps the run that is a span long.
const unmatched = cands.filter((w) => !decks.some((d) => d.tags!.wikidata === w.id || (d.tags!.name === w.name && near(d, w))));
const q2 = `[out:json][timeout:200];
(${unmatched.map((e) => `way(around:1500,${e.lat},${e.lon})["bridge"]["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"];way(around:1500,${e.lat},${e.lon})["bridge"]["railway"="rail"];`).join('\n')})->.b;
.b out tags geom;
(nwr(around.b:80)["tower:type"="bridge"];nwr(around.b:80)["bridge:support"~"pylon|tower"];way(around.b:80)["building:part"]["height"];)->.t;
.t out tags center;`;
const osm2 = await overpass(q2);
const nearby = osm2.elements.filter((e) => e.geometry && e.tags?.bridge);
osm.elements.push(...osm2.elements.filter((e) => !e.geometry || !e.tags?.bridge));
console.log(`osm: ${unmatched.length} found by place, ${nearby.length} ways`);
let towersCache: { lat: number; lon: number; h: number; tag: Record<string, string> }[] | null = null;
const towersOsm = () => towersCache ??= osm.elements.filter((e) => !e.geometry || !e.tags?.bridge).map((e) => ({ lat: e.center?.lat ?? e.lat!, lon: e.center?.lon ?? e.lon!, h: Number.parseFloat(e.tags?.height ?? '') || 0, tag: e.tags ?? {} }));
console.log(`osm: ${decks.length} deck ways`);

const round = (x: number) => Math.round(x * 1e6) / 1e6;
const out: Bridge[] = [];
const skipped: string[] = [];
for (const w of cands) {
  let mine = decks.filter((d) => d.tags!.wikidata === w.id || (d.tags!.name === w.name && near(d, w)));
  if (!mine.length) mine = byPlace(w);
  if (!mine.length) { skipped.push(`${w.name}: no deck in OSM`); continue; }
  // type: OSM's bridge:structure when it says, else Wikidata's
  const st = new Set(mine.map((d) => d.tags!['bridge:structure']).filter(Boolean));
  let type: Kind | null = st.has('suspension') ? 'suspension' : st.has('cable-stayed') ? 'cable-stayed' : null;
  if (!type && st.size) { skipped.push(`${w.name}: OSM says ${[...st]}`); continue; }
  if (!type) {
    if (!TYPE_FIX[w.name] && (w.types.has('cantilever') || w.types.has('arch') || (w.types.has('suspension') && w.types.has('cable-stayed')))) { skipped.push(`${w.name}: ambiguous type ${[...w.types]}`); continue; }
    type = w.types.has('suspension') ? 'suspension' : 'cable-stayed';
  }
  type = TYPE_FIX[w.name] ?? type;
  const b = fit(w, mine, type);
  if (typeof b === 'string') { skipped.push(`${w.name}: ${b}`); continue; }
  out.push(b);
}

/** The longest straight run of bridge ways near the coordinate, with the ways beside it. */
function byPlace(w: Wd): OsmEl[] {
  const kx = 111320 * Math.cos((w.lat * Math.PI) / 180), ky = 110540;
  const xy = (p: { lat: number; lon: number }) => ({ x: (p.lon - w.lon) * kx, y: (p.lat - w.lat) * ky });
  const ways = nearby.filter((d) => d.geometry!.some((p) => Math.hypot(xy(p).x, xy(p).y) < 1500));
  let best: OsmEl[] = [], bestLen = 0;
  for (const seed of ways) {
    const g = seed.geometry!, A = xy(g[0]), B = xy(g[g.length - 1]);
    const L = Math.hypot(B.x - A.x, B.y - A.y);
    if (L < 50) continue;
    const ux = (B.x - A.x) / L, uy = (B.y - A.y) / L;
    // ways on this line (within 45 m of it, roughly parallel)
    const on = ways.filter((d) => d.geometry!.every((p) => { const q = xy(p); return Math.abs(-(q.x - A.x) * uy + (q.y - A.y) * ux) < 45; }));
    const s = on.flatMap((d) => d.geometry!.map((p) => { const q = xy(p); return (q.x - A.x) * ux + (q.y - A.y) * uy; }));
    const len = Math.max(...s) - Math.min(...s);
    const dc = Math.abs(-(0 - A.x) * uy + (0 - A.y) * ux); // the coordinate's distance from the line
    if (dc < 300 && len > bestLen) { bestLen = len; best = on; }
  }
  return best;
}

function near(d: OsmEl, w: Wd) {
  return d.geometry!.some((p) => Math.abs(p.lat - w.lat) < 0.04 && Math.abs(p.lon - w.lon) < 0.05);
}

/** The straight run of the bridge: towers on the deck's axis, anchors past them. */
function fit(w: Wd, ways: OsmEl[], type: Kind): Bridge | string {
  const pts = ways.flatMap((d) => d.geometry!);
  const lat0 = pts.reduce((s, p) => s + p.lat, 0) / pts.length, lon0 = pts.reduce((s, p) => s + p.lon, 0) / pts.length;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110540;
  const xy = (p: { lat: number; lon: number }) => ({ x: (p.lon - lon0) * kx, y: (p.lat - lat0) * ky });
  const P = pts.map(xy);
  // principal axis
  let sxx = 0, syy = 0, sxy = 0;
  for (const p of P) { sxx += p.x * p.x; syy += p.y * p.y; sxy += p.x * p.y; }
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(ang), uy = Math.sin(ang);
  const S = (p: { x: number; y: number }) => p.x * ux + p.y * uy, Tn = (p: { x: number; y: number }) => -p.x * uy + p.y * ux;
  const ss = P.map(S), smin = Math.min(...ss), smax = Math.max(...ss);
  if (smax - smin < w.span * 0.95) return `deck in OSM (${(smax - smin) | 0} m) shorter than the span (${w.span | 0} m)`;
  // towers mapped near the deck, clustered along it (the two legs of one tower share s)
  const cl: { s: number; h: number; n: number }[] = [];
  for (const t of towersOsm()) {
    const q = xy(t);
    const tall = t.h >= 30 || t.tag['tower:type'] === 'bridge' || /pylon|tower/.test(t.tag['bridge:support'] ?? '');
    if (!tall || !P.some((p) => Math.hypot(p.x - q.x, p.y - q.y) < 90) || S(q) < smin - 20 || S(q) > smax + 20) continue;
    const c = cl.find((c) => Math.abs(c.s - S(q)) < 45);
    if (c) { c.h = Math.max(c.h, t.h); c.n++; } else cl.push({ s: S(q), h: t.h, n: 1 });
  }
  let ts: number[] = [], osmTop = 0;
  if (type === 'suspension') {
    let best: [number, number] | null = null, err = Infinity;
    for (let i = 0; i < cl.length; i++) for (let j = i + 1; j < cl.length; j++) {
      const e = Math.abs(Math.abs(cl[i].s - cl[j].s) - w.span);
      if (e < err) { err = e; best = [i, j]; }
    }
    if (best && err < w.span * 0.15) { ts = [cl[best[0]].s, cl[best[1]].s].sort((a, b) => a - b); osmTop = Math.max(cl[best[0]].h, cl[best[1]].h); }
  } else {
    // cable-stayed: two pylons a span apart, or a single pylon
    let best: [number, number] | null = null, err = Infinity;
    for (let i = 0; i < cl.length; i++) for (let j = i + 1; j < cl.length; j++) {
      const e = Math.abs(Math.abs(cl[i].s - cl[j].s) - w.span);
      if (e < err) { err = e; best = [i, j]; }
    }
    if (best && err < w.span * 0.15) { ts = [cl[best[0]].s, cl[best[1]].s].sort((a, b) => a - b); osmTop = Math.max(cl[best[0]].h, cl[best[1]].h); }
  }
  if (!ts.length) {
    // not mapped: the span centred where Wikidata puts the bridge
    const c = Math.min(smax - w.span / 2, Math.max(smin + w.span / 2, S(xy(w))));
    ts = [c - w.span / 2, c + w.span / 2];
  }
  // the deck's offset from the axis near each point along it
  const tAt = (s: number) => {
    const near = P.filter((p) => Math.abs(S(p) - s) < 120).map(Tn).sort((a, b) => a - b);
    return near.length ? near[near.length >> 1] : 0;
  };
  const side = type === 'suspension' ? 0.36 * w.span : 0.45 * w.span;
  const sa = Math.max(smin + 5, ts[0] - side), sb = Math.min(smax - 5, ts[ts.length - 1] + side);
  const ll = (s: number): LL => { const t = tAt(s); const x = s * ux - t * uy, y = s * uy + t * ux; return [round(lat0 + y / ky), round(lon0 + x / kx)]; };
  // Tower height: OSM's, else Wikidata's, if it's a tower's (some give the deck's). Clearance:
  // Wikidata's, else about a third of the tower (suspension) or two fifths (cable-stayed).
  const susp = type === 'suspension';
  const plausible = (h: number) => h > w.span / (susp ? 14 : 7) && h < 400;
  const known = osmTop && plausible(osmTop) ? osmTop : w.h && plausible(w.h) ? w.h : 0;
  const deck = w.c && w.c > 10 && w.c < 120 ? w.c : known ? Math.min(75, Math.max(20, known * (susp ? 0.3 : 0.4))) : Math.min(70, Math.max(25, w.span / 18));
  const top = Math.round(known || (susp ? deck + w.span / 10 + 5 : deck + w.span / 4.5));
  const lanes = ways.reduce((n, d) => n + (Number.parseInt(d.tags!.lanes ?? '') || 0), 0) / Math.max(1, new Set(ways.map((d) => d.tags!.name ?? '')).size);
  const width = Math.round(Math.min(40, Math.max(14, lanes ? lanes * 3.7 + 6 : 24)));
  return { name: w.name, wd: w.id, type, a: ll(sa), towers: ts.map(ll), b: ll(sb), top, deck: Math.round(deck), width };
}

// --- hand corrections and bridges Wikidata doesn't describe well
const OVERRIDES: Record<string, Partial<Bridge>> = {
  'Golden Gate Bridge': { colour: '#c0362c', width: 27 },
};
for (const b of out) Object.assign(b, OVERRIDES[b.name] ?? {});

// The Bay Bridge's western crossing is two suspension bridges end to end, sharing a central
// anchorage (where Wikidata's coordinate is). Its towers aren't in OSM, so they're placed by
// the published spans: 354 m side spans, 704 m main spans.
const bay = out.findIndex((b) => b.name === 'Willie L. Brown Jr. Bridge');
if (bay >= 0) {
  const b = out[bay], [t0, t1] = b.towers;
  const c: LL = [(t0[0] + t1[0]) / 2, (t0[1] + t1[1]) / 2];
  const kx = 111320 * Math.cos((c[0] * Math.PI) / 180), ky = 110540;
  const dx = (t1[1] - t0[1]) * kx, dy = (t1[0] - t0[0]) * ky, L = Math.hypot(dx, dy);
  const at = (s: number): LL => [round(c[0] + ((dy / L) * s) / ky), round(c[1] + ((dx / L) * s) / kx)];
  const common = { type: 'suspension' as const, top: 160, deck: 58, width: 24, wd: b.wd };
  out.splice(bay, 1,
    { name: 'Bay Bridge (west)', ...common, a: at(-1412), towers: [at(-1058), at(-354)], b: c },
    { name: 'Bay Bridge (east of the anchorage)', ...common, a: c, towers: [at(354), at(1058)], b: at(1412) });
}

out.sort((a, b) => a.name.localeCompare(b.name));
await writeFile('src/data/bridges.json', JSON.stringify(out, null, 0).replace(/\},\{/g, '},\n{') + '\n');
console.log(`wrote ${out.length} bridges; skipped ${skipped.length}:\n  ${skipped.join('\n  ')}`);
