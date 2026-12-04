'use client';

import { useEffect, useRef, useState } from 'react';
import { Engine, compass, type Snapshot } from '@/sim/engine';
import { autoFrame } from '@/sim/frame';
import { hasWebGpu } from '@/sim/gpu/detect';
import { FT } from '@/sim/physics';
import type { RegionInfo, TideWindow, WavesPayload } from '@/sim/types';
import type { MarineHourLike } from '@/sim/waves';
import { World } from '@/sim/world';
import { Scene } from '@/sim/scene';
import { Labels, flyTo, tilesUrl } from '@/sim/labels';
import { Clouds } from '@/sim/clouds';
import { Currents } from '@/sim/currents';
import { Detail } from '@/sim/detail';
import { CloseUp } from '@/sim/closeup';
import { Aircraft, POWERS, type FlightState } from '@/sim/aircraft';
import SearchBox from '@/components/SearchBox';
import { exploreHref, lastSpotCookie } from '@/lib/lastSpot';
import { stats } from '@/sim/stats';
import { blendedWindow, loadTideCatalog } from '@/lib/tidePredict';
import { GRID_DLAT, gridDLon, gridIndex } from '@/data/grid';

async function getJSON<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || body.error || `${url} failed (${res.status})`);
  return body as T;
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

export type SceneManifest = {
  id: string;
  name: string;
  bbox: [number, number, number, number];
  target: [number, number];
  width: number;
  height: number;
  cell_m: [number, number];
  tide_station: string;
  tide_station_name: string;
  datums: RegionInfo['region']['datums'];
  datum_source: string;
  buoys: string[];
  time_zone: string;
  terrain: string;
  imagery: string;
};

type Source = { regionId: string } | { spot: { lat: number; lon: number; name?: string } } | { explore: { lat: number; lon: number; name?: string } };
type Loaded = {
  info: RegionInfo; elev: Float32Array; tides: TideWindow; waves: WavesPayload | { error: string };
  imagery: HTMLImageElement | HTMLCanvasElement | null; world?: World; explore?: { waveFactor: number };
};

async function loadRegion(id: string, progress: (s: string) => void): Promise<Loaded> {
  const base = `/regions/${id}`;
  progress('Loading terrain…');
  const [info, terrainBuf, tides, waves] = await Promise.all([
    getJSON<RegionInfo>(`${base}/region.json`),
    fetch(`${base}/terrain.f32`).then((r) => {
      if (!r.ok) throw new Error('Terrain download failed');
      return r.arrayBuffer();
    }),
    getJSON<TideWindow>(`/api/tides?region=${id}`),
    getJSON<WavesPayload>(`/api/waves?region=${id}`).catch((err: Error) => ({ error: err.message })),
  ]);
  const imagery = info.terrain.imagery ? await loadImage(`${base}/imagery.jpg`) : null;
  return { info, elev: new Float32Array(terrainBuf), tides, waves, imagery };
}

async function loadSpot(lat: number, lon: number, name: string | undefined, progress: (s: string) => void): Promise<Loaded> {
  progress('Finding the nearest tide station…');
  const m = await getJSON<SceneManifest>(`/api/scene?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
  progress('Building this coastline: land and seafloor elevation from NOAA (can take ~20 s the first time)…');
  const [buf, tides, waves, imagery] = await Promise.all([
    fetch(m.terrain).then(async (r) => {
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || 'No elevation data for this stretch of coast');
      return { buf: await r.arrayBuffer(), sources: r.headers.get('x-sources') ?? 'NOAA NCEI DEM' };
    }),
    getJSON<TideWindow>(`/api/tides?station=${m.tide_station}`),
    m.buoys.length
      ? getJSON<WavesPayload>(`/api/waves?buoys=${m.buoys.join(',')}`).catch((err: Error) => ({ error: err.message }))
      : Promise.resolve({ error: 'no buoy nearby' }),
    loadImage(m.imagery),
  ]);
  const elev = new Float32Array(buf.buf);
  for (let i = 0; i < elev.length; i++) elev[i] += m.datums.navd88; // NAVD88 -> metres above MLLW
  const extent: [number, number] = [m.cell_m[0] * (m.width - 1), m.cell_m[1] * (m.height - 1)];
  const [w, s, e, n] = m.bbox;
  const tx = ((m.target[0] - w) / (e - w)) * extent[0];
  const tz = ((n - m.target[1]) / (n - s)) * extent[1];
  const f = autoFrame(elev, m.width, m.height, m.cell_m, tx, tz);
  const shelter = 0.85;
  const info: RegionInfo = {
    region: {
      id: m.id, name: name || m.name, bbox: m.bbox, tide_station: m.tide_station, tide_station_name: m.tide_station_name,
      datums: m.datums, datum_source: m.datum_source, buoys: m.buoys, shelter, beach_slope: f.slope, time_zone: m.time_zone,
      camera: { target: m.target, heading: (-f.yaw * 180) / Math.PI, pitch: (f.pitch * 180) / Math.PI, distance: f.distance },
    },
    terrain: { width: m.width, height: m.height, cell_m: m.cell_m, sources: buf.sources.split('; '), imagery: !!imagery },
    demo: false,
  };
  const wv = 'error' in waves ? waves : { ...waves, shelter, beach_slope: f.slope };
  return { info, elev, tides, waves: wv, imagery };
}

/** Explore mode: a streamed 3×3 window of grid tiles around the point. */
async function loadExplore(lat: number, lon: number, name: string | undefined, progress: (s: string) => void): Promise<Loaded> {
  progress('Sketching the coast…');
  const { band, i, j } = gridIndex(lat, lon);
  const small = window.innerWidth < 720 || (navigator.hardwareConcurrency ?? 8) <= 4;
  const world = new World({
    band, dLon: gridDLon(band), dLat: GRID_DLAT, ci: i, cj: j, navd88: 0,
    res: small ? 2 : 1, imgW: small ? 1024 : 1536, latRef: (j + 0.5) * GRID_DLAT,
  });
  // The coarse sketch and the tide station lookup run side by side; full
  // tiles stream in after the first frame.
  const sketch = world.sketch();
  const m = await getJSON<SceneManifest>(`/api/scene?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
  const now = Date.now() / 1000;
  const [tides, waves] = await Promise.all([
    // Tides predicted here from NOAA harmonics, blended across nearby stations
    // (no API call); the station's NOAA window is the fallback.
    loadTideCatalog()
      .then((cat) => blendedWindow(cat, lat, lon, now - 24 * 3600, now + 7 * 86400)?.window ?? Promise.reject(new Error('no station')))
      .catch(() => getJSON<TideWindow>(`/api/tides?station=${m.tide_station}`)),
    m.buoys.length
      ? getJSON<WavesPayload>(`/api/waves?buoys=${m.buoys.join(',')}`).catch((err: Error) => ({ error: err.message }))
      : Promise.resolve({ error: 'no buoy nearby' }),
    sketch,
  ]);
  world.start(m.datums.navd88);
  const bbox = world.bbox();
  const cell = world.cell;
  const extent: [number, number] = [cell[0] * (world.W - 1), cell[1] * (world.H - 1)];
  const tx = ((lon - bbox[0]) / (bbox[2] - bbox[0])) * extent[0];
  const tz = ((bbox[3] - lat) / (bbox[3] - bbox[1])) * extent[1];
  const f = autoFrame(world.elev, world.W, world.H, cell, tx, tz);
  const shelter = 0.85;
  const info: RegionInfo = {
    region: {
      id: `explore-${band}-${i}-${j}`, name: name || m.name, bbox, tide_station: m.tide_station, tide_station_name: m.tide_station_name,
      datums: m.datums, datum_source: m.datum_source, buoys: m.buoys, shelter, beach_slope: f.slope, time_zone: m.time_zone,
      camera: { target: [lon, lat], heading: (-f.yaw * 180) / Math.PI, pitch: (f.pitch * 180) / Math.PI, distance: f.distance },
    },
    terrain: { width: world.W, height: world.H, cell_m: cell, sources: ['NOAA NCEI DEM mosaic'], imagery: true },
    demo: false,
  };
  const wv = 'error' in waves ? waves : { ...waves, shelter, beach_slope: f.slope };
  // With WebGPU bakes, refraction is solved on a 2× finer grid (desktop).
  const fine = !small && (await hasWebGpu());
  return { info, elev: world.elev, tides, waves: wv, imagery: world.canvas, world, explore: { waveFactor: small ? 2 : fine && !location.search.includes('coarse') ? 2 : 4 } };
}

/** Keeps the tile window centred on the camera and streams tiles into the engine. */
/** Camera distance to frame a picked place, by kind. */
const FRAME_M: Record<string, number> = { country: 1_500_000, state: 600_000, city: 30000, town: 9000, village: 5000, water: 20000, peak: 7000, volcano: 9000, airport: 6000, park: 8000 };
let cancelFlight: (() => void) | null = null;
function flyEngine(engine: Engine | null, lat: number, lon: number, kind: string) {
  if (!engine) return;
  cancelFlight?.();
  cancelFlight = flyTo(engine.scene, lon, lat, FRAME_M[kind] ?? 3500);
}

export type LayerKey = 'labels' | 'clouds' | 'currents' | 'detail';
const LAYER_NAMES: Array<[LayerKey, string, string]> = [
  ['labels', 'Names', 'Place names'],
  ['clouds', 'Clouds', 'Live satellite clouds (GOES-West), from high up'],
  ['currents', 'Currents', 'Surface currents from NOAA HF radar'],
  ['detail', '3D', 'Buildings and trees, close up'],
];
/** The explore view's toggleable layers, while a world is attached. */
let exploreLayers: Record<LayerKey, { enabled: boolean }> | null = null;
/** The explore view's aircraft, while a world is attached. */
let explorePlane: Aircraft | null = null;

function attachWorld(engine: Engine, world: World, onTiles: (s: string) => void, onPlace: (name: string) => void, layerOn: Record<LayerKey, boolean>) {
  const labels = new Labels(engine.scene, engine.scene.canvas.parentElement ?? document.body, (l) => { onPlace(l.name); flyEngine(engine, l.lat, l.lon, l.kind); });
  const clouds = new Clouds(engine.scene);
  const currents = new Currents(engine.scene);
  const detail = new Detail(engine.scene, tilesUrl());
  const closeup = new CloseUp(engine.scene, Math.min(window.innerWidth, window.innerHeight) < 700);
  exploreLayers = { labels, clouds, currents, detail };
  const plane = new Aircraft(engine.scene);
  explorePlane = plane;
  engine.onFrame = (dt) => plane.update(dt);
  for (const k of Object.keys(layerOn) as LayerKey[]) exploreLayers[k].enabled = layerOn[k];
  engine.scene.onRender = () => {
    labels.place();
    clouds.update();
    currents.update();
    detail.update();
    closeup.update();
  };
  // Grabbing the view stops a flight.
  const stopFlight = () => { cancelFlight?.(); cancelFlight = null; };
  engine.scene.canvas.addEventListener('pointerdown', stopFlight);
  engine.scene.canvas.addEventListener('wheel', stopFlight, { passive: true });
  if (process.env.NODE_ENV !== 'production') Object.assign(window, { __world: world, __closeup: closeup });
  let pending = { elev: false, image: false };
  let timer = 0;
  const flush = () => {
    timer = 0;
    if (pending.elev) engine.terrainChanged();
    if (pending.image) engine.imageryChanged();
    pending = { elev: false, image: false };
    engine.scene.setTileReady(world.tileReady());
    onTiles(`${world.loadedCount()}/9 tiles`);
  };
  engine.scene.setTileReady(world.tileReady(), true);
  world.onChange = (w) => {
    pending.elev ||= w.elev;
    pending.image ||= w.image;
    if (!timer) timer = window.setTimeout(flush, 350);
  };
  // Window tiles: fetch the way the camera looks and moves first (re-sorted each second).
  world.bias = (di, dj) => {
    const s = engine.scene, f = s.forwardXZ, v = s.velocity, sp = Math.hypot(v[0], v[1]);
    const len = Math.hypot(di, dj), x = di / len, z = -dj / len; // north is -z
    const look = (x * f[0] + z * f[1] + 1) / 2;
    const move = sp > 20 ? (x * v[0] + z * v[1]) / sp : 0;
    return Math.max(0, Math.min(1, 0.6 * look + 0.4 * Math.max(0, move)));
  };
  const resort = window.setInterval(() => world.schedule(), 1000);
  const check = window.setInterval(() => {
    // High up the window stays put (the horizon rings carry the view); once
    // back down it jumps to wherever the camera is now, however far.
    if (engine.scene.camera.distance > Scene.STREAM_MAX) return;
    const t = engine.scene.camera.target;
    const ext = engine.scene.extent;
    const fx = t[0] / ext[0], fz = t[2] / ext[1];
    const m = 0.08; // hysteresis: go a little past the tile edge before shifting
    const tiles = (f: number) => (f < 1 / 3 - m || f > 2 / 3 + m ? Math.floor(f * 3) - 1 : 0);
    const di = tiles(fx);
    const dj = -tiles(fz);
    if (!world.shift(di, dj)) return;
    engine.shiftWorld(di, dj, world.tileM, world.bbox());
    engine.scene.setTileReady(world.tileReady(), true, [di, dj]);
    engine.terrainChanged();
    engine.imageryChanged();
    onTiles(`${world.loadedCount()}/9 tiles`);
  }, 250);
  // Tide and forecast follow the camera: re-blend stations every few hundred
  // metres, refetch the wave/weather forecast every ~8 km.
  const geo = () => {
    const t = engine.scene.camera.target, ext = engine.scene.extent, [w, s, e, n] = world.bbox();
    return { lat: n - (t[2] / ext[1]) * (n - s), lon: w + (t[0] / ext[0]) * (e - w) };
  };
  let lastTide = geo(), lastFc = geo();
  const kmBetween = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) =>
    Math.hypot((a.lat - b.lat) * 111.3, (a.lon - b.lon) * 111.3 * Math.cos((a.lat * Math.PI) / 180));
  const follow = window.setInterval(async () => {
    if (engine.scene.camera.distance > Scene.STREAM_MAX) return; // not while flying high
    const p = geo();
    if (kmBetween(p, lastTide) > 0.3) {
      lastTide = p;
      const cat = await loadTideCatalog().catch(() => null);
      const now = Date.now() / 1000;
      const b = cat && blendedWindow(cat, p.lat, p.lon, now - 24 * 3600, now + 7 * 86400);
      if (b) engine.setTides(b.window, b.stations[0].name);
    }
    if (kmBetween(p, lastFc) > 8) {
      lastFc = p;
      getJSON<{ marine: { hourly: MarineHourLike[] } | null; weather: { hourly: Parameters<Engine['setWeather']>[0] } | null }>(`/api/conditions?lat=${p.lat.toFixed(4)}&lon=${p.lon.toFixed(4)}`)
        .then((c) => {
          if (c.marine) engine.setForecast(c.marine.hourly);
          if (c.weather) engine.setWeather(c.weather.hourly);
        })
        .catch(() => {});
    }
  }, 500);
  // WASD / arrow-free travel: glide the camera target along the view.
  const keys = new Set<string>();
  let raf = 0, prev = 0;
  const step = (now: number) => {
    const dt = Math.min(0.05, (now - prev) / 1000);
    prev = now;
    const cam = engine.scene.camera;
    const f = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
    const r = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    if (f || r) {
      const v = cam.distance * 0.45 * dt * (keys.has('ShiftLeft') ? 3 : 1);
      cam.target[0] += (Math.cos(cam.yaw) * r - Math.sin(cam.yaw) * f) * v;
      cam.target[2] += (-Math.sin(cam.yaw) * r - Math.cos(cam.yaw) * f) * v;
    }
    raf = keys.size ? requestAnimationFrame(step) : 0;
  };
  const down = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    if (engine.scene.flying) return; // the aircraft has the keys
    if (!['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft'].includes(e.code)) return;
    keys.add(e.code);
    if (!raf) { prev = performance.now(); raf = requestAnimationFrame(step); }
  };
  const up = (e: KeyboardEvent) => keys.delete(e.code);
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  return () => {
    window.clearInterval(check);
    window.clearInterval(follow);
    window.clearTimeout(timer);
    cancelAnimationFrame(raf);
    window.removeEventListener('keydown', down);
    window.removeEventListener('keyup', up);
    stopFlight();
    engine.scene.canvas.removeEventListener('pointerdown', stopFlight);
    engine.scene.canvas.removeEventListener('wheel', stopFlight);
    engine.scene.onRender = null;
    exploreLayers = null;
    engine.onFrame = null;
    plane.dispose();
    explorePlane = null;
    labels.dispose();
    clouds.dispose();
    currents.dispose();
    detail.dispose();
    closeup.dispose();
    window.clearInterval(resort);
    world.dispose();
  };
}

/** Instruments, controls help and a touch stick while flying. */
function FlightHud({ f, onExit }: { f: FlightState; onExit: () => void }) {
  const stick = useRef<HTMLDivElement>(null);
  const [knob, setKnob] = useState<[number, number]>([0, 0]);
  const move = (e: React.PointerEvent) => {
    const r = stick.current!.getBoundingClientRect();
    const x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
    const y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
    setKnob([x, y]);
    if (explorePlane) explorePlane.stick = { pitch: y, roll: x, yaw: 0 }; // pull back (down) = nose up
  };
  const release = () => { setKnob([0, 0]); if (explorePlane) explorePlane.stick = { pitch: 0, roll: 0, yaw: 0 }; };
  const thr = (d: number) => { if (explorePlane) explorePlane.throttle = Math.max(0, Math.min(1, explorePlane.throttle + d)); };
  const status = f.crashed ? 'CRASHED' : f.stalled ? 'STALL' : f.onGround ? 'ON GROUND' : null;
  return (
    <div className="flight-hud" role="region" aria-label="Flight">
      <div className="flight-inst">
        <div><span>{Math.round(f.knots)}</span><small>kt</small></div>
        <div><span>{Math.round(f.altFt).toLocaleString()}</span><small>ft alt</small></div>
        <div><span>{Math.round(f.aglFt).toLocaleString()}</span><small>ft above ground</small></div>
        <div><span>{f.climbFpm > 0 ? '+' : ''}{Math.round(f.climbFpm / 50) * 50}</span><small>ft/min</small></div>
        <div className="thr"><i style={{ height: `${f.throttle * 100}%` }} /><small>thr</small></div>
        <div className="power" role="group" aria-label="Engine power">
          <button type="button" aria-label="Less power" onClick={() => explorePlane?.setPower(f.power - 1)}>−</button>
          <span>{POWERS[f.power]}×</span>
          <button type="button" aria-label="More power" onClick={() => explorePlane?.setPower(f.power + 1)}>+</button>
          <small>power</small>
        </div>
      </div>
      {status && <div className={`flight-status${f.crashed ? ' bad' : ''}`}>{status}</div>}
      <p className="flight-keys">
        <kbd>W</kbd>/<kbd>S</kbd> nose down/up · <kbd>A</kbd>/<kbd>D</kbd> roll · <kbd>Q</kbd>/<kbd>E</kbd> rudder · <kbd>Shift</kbd>/<kbd>Ctrl</kbd> or <kbd>1</kbd>–<kbd>0</kbd> throttle · <kbd>[</kbd>/<kbd>]</kbd> power · <kbd>Space</kbd> boost · <kbd>C</kbd> cockpit · scroll to zoom · <kbd>Esc</kbd> land here
      </p>
      <div className="flight-touch">
        <div className="stick" ref={stick} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); move(e); }} onPointerMove={(e) => e.buttons && move(e)} onPointerUp={release} onPointerCancel={release}>
          <b style={{ transform: `translate(${knob[0] * 34}px, ${knob[1] * 34}px)` }} />
        </div>
        <div className="thr-btns"><button type="button" onClick={() => thr(0.15)}>Thr +</button><button type="button" onClick={() => thr(-0.15)}>Thr −</button></div>
      </div>
      <button type="button" className="flight-exit" onClick={onExit}>Stop flying</button>
    </div>
  );
}

const SPEEDS = [
  { value: 1800, label: '30 min/s' },
  { value: 3600, label: '1 h/s' },
  { value: 10800, label: '3 h/s' },
];

const ftLabel = (m: number) => `${(m / FT).toFixed(1)} ft`;

/** Sea level what-if: raise the sea by any height (the slider covers 0–200 ft;
 *  type a number for more). Raise only: offshore depths aren't known well
 *  enough everywhere to lower it. */
const RISE_SLIDER_FT = 200;
const RISE_MAX_FT = 10_000;
function SeaLevel({ rise, onChange }: { rise: number; onChange: (m: number) => void }) {
  const ftNow = Math.round(rise / FT);
  const [text, setText] = useState(String(ftNow));
  useEffect(() => setText(String(ftNow)), [ftNow]);
  const set = (f: number) => { if (Number.isFinite(f)) onChange(Math.min(RISE_MAX_FT, Math.max(0, f)) * FT); };
  return (
    <>
      <label className="range" htmlFor="sim-rise">Sea level rise <span>+{ftNow} ft ({rise.toFixed(1)} m)</span></label>
      <div className="rise-row">
        <input type="range" id="sim-rise" min={0} max={RISE_SLIDER_FT} step={1} value={Math.min(RISE_SLIDER_FT, ftNow)}
          onChange={(e) => set(Number(e.target.value))} />
        <input type="number" aria-label="Sea level rise in feet" min={0} max={RISE_MAX_FT} step={1} value={text}
          onChange={(e) => { setText(e.target.value); if (e.target.value !== '') set(Number(e.target.value)); }} /> ft
      </div>
    </>
  );
}

export default function Viewer(props: Source) {
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [meta, setMeta] = useState<{ name: string; demo: boolean; sources: string; spot: boolean; exploreHref: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState('Loading…');
  const [viewOpen, setViewOpen] = useState(false);
  const [simOpen, setSimOpen] = useState(false);
  const [tiles, setTiles] = useState<string | null>(null);
  const [touch, setTouch] = useState(false);
  // Phones: details, the tide chart and the panels start folded so the scene
  // stays visible; the eye button hides all of it.
  const [hudOpen, setHudOpen] = useState(true);
  const [chartOpen, setChartOpen] = useState(true);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [layerOn, setLayerOn] = useState<Record<LayerKey, boolean>>({ labels: true, clouds: true, currents: true, detail: true });
  const layerOnRef = useRef(layerOn);
  layerOnRef.current = layerOn;
  const [flight, setFlight] = useState<FlightState | null>(null);
  const toggleFlight = () => {
    const p = explorePlane;
    if (!p) return;
    if (p.active) { p.stop(); setFlight(null); setChromeHidden(false); }
    else { cancelFlight?.(); p.start(); setFlight(p.state()); setChromeHidden(true); }
  };
  useEffect(() => {
    if (!flight) return;
    const id = window.setInterval(() => { const p = explorePlane; if (p?.active) setFlight(p.state()); }, 120);
    const esc = (e: KeyboardEvent) => { if (e.code === 'Escape' && explorePlane?.active) { explorePlane.stop(); setFlight(null); setChromeHidden(false); } };
    window.addEventListener('keydown', esc);
    return () => { window.clearInterval(id); window.removeEventListener('keydown', esc); };
  }, [flight !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleLayer = (k: LayerKey) => setLayerOn((l) => {
    const next = { ...l, [k]: !l[k] };
    if (exploreLayers) exploreLayers[k].enabled = next[k];
    return next;
  });
  useEffect(() => setTouch(matchMedia('(pointer: coarse)').matches), []);
  // Explore: the address bar and the remembered spot follow where you look.
  const metaName = useRef<string | undefined>(undefined);
  metaName.current = meta?.name;
  useEffect(() => {
    if (!('explore' in props)) return;
    let lastHref = '';
    const id = window.setInterval(() => {
      const s = engineRef.current?.scene, far = s?.farField;
      if (!s || !far) return;
      const [lon, lat] = far.lonLat(s.camera.target[0], s.camera.target[2]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      const href = exploreHref(lat, lon, metaName.current);
      if (href === lastHref) return;
      lastHref = href;
      window.history.replaceState(window.history.state, '', href);
      document.cookie = lastSpotCookie(lat, lon, metaName.current);
    }, 2000);
    return () => window.clearInterval(id);
  }, ['explore' in props]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = 'regionId' in props ? props.regionId : 'spot' in props ? `${props.spot.lat},${props.spot.lon}` : `x${props.explore.lat},${props.explore.lon}`;

  useEffect(() => {
    let cancelled = false;
    let cleanupWorld: (() => void) | null = null;
    (async () => {
      const data = 'regionId' in props
        ? await loadRegion(props.regionId, setProgress)
        : 'spot' in props
          ? await loadSpot(props.spot.lat, props.spot.lon, props.spot.name, setProgress)
          : await loadExplore(props.explore.lat, props.explore.lon, props.explore.name, setProgress);
      if (cancelled || !sceneRef.current || !chartRef.current) return;
      const { region, terrain } = data.info;
      setMeta({
        name: region.name,
        demo: data.info.demo,
        spot: !('regionId' in props),
        exploreHref: 'explore' in props ? null : `/explore/${region.camera.target[1].toFixed(4)},${region.camera.target[0].toFixed(4)}?name=${encodeURIComponent(region.name)}`,
        sources:
          `Elevation: ${terrain.sources.join('; ')}. Tides: ${data.tides.method}, station ${data.tides.station} (${region.tide_station_name}). ` +
          `Datums: ${region.datum_source}.` + (terrain.imagery ? ' Imagery: USGS NAIP.' : ''),
      });
      const fineWaves = 'explore' in props || location.search.includes('coarse') ? false : await hasWebGpu();
      if (cancelled || !sceneRef.current || !chartRef.current) return;
      // The engine reports 5×/s; re-render only when something shown changed.
      const onSnap = (s: Snapshot) => setSnap((prev) => (prev && JSON.stringify(prev) === JSON.stringify(s) ? prev : s));
      // Let the loading screen paint before the engine's setup (one long task otherwise).
      await new Promise((r) => setTimeout(r, 0));
      if (cancelled || !sceneRef.current || !chartRef.current) return;
      const engine = new Engine(sceneRef.current, chartRef.current, { ...data, fineWaves }, onSnap);
      engineRef.current = engine;
      if (data.world) {
        const detach = attachWorld(engine, data.world, setTiles, (name) => setMeta((m) => (m ? { ...m, name } : m)), layerOnRef.current);
        cleanupWorld = detach;
        setTiles(`${data.world.loadedCount()}/9 tiles`);
      }
      if (process.env.NODE_ENV !== 'production') Object.assign(window, { __tideline: engine, __tlStats: stats });
      // Swell partitions over time (Open-Meteo) for the scene's centre. Optional.
      const [w, s, e, n] = region.bbox;
      getJSON<{ marine: { hourly: MarineHourLike[] } | null; weather: { hourly: Parameters<Engine['setWeather']>[0] } | null }>(`/api/conditions?lat=${((s + n) / 2).toFixed(4)}&lon=${((w + e) / 2).toFixed(4)}`)
        .then((c) => {
          if (cancelled) return;
          if (c.marine) engine.setForecast(c.marine.hourly);
          if (c.weather) engine.setWeather(c.weather.hourly);
        })
        .catch((err: Error) => console.warn('wave forecast unavailable:', err.message));
    })().catch((err: Error) => {
      console.error(err);
      if (!cancelled) setError(`Couldn't build this scene: ${err.message}`);
    });
    const wide = window.innerWidth > 720;
    setViewOpen(wide);
    setSimOpen(wide);
    setHudOpen(wide);
    setChartOpen(wide);
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        engineRef.current?.togglePlay();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelled = true;
      cleanupWorld?.();
      window.removeEventListener('keydown', onKey);
      engineRef.current?.dispose();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const engine = () => engineRef.current;
  const s = snap;
  const playing = s?.mode === 'playing';
  const wave = s?.wave;
  const presets = s ? [
    { label: 'Flat calm', apply: () => engine()?.setSim({ waves: { h: 0.4, period: 9, from: wave!.from } }) },
    { label: 'Big winter swell', apply: () => engine()?.setSim({ waves: { h: 6, period: 18, from: 290 } }) },
    { label: 'Storm surge', apply: () => engine()?.setSim({ surge: 1.5, waves: { h: 5, period: 11, from: 200 }, weather: { cloud: 1, rainMm: 8, windMs: 20, windFrom: 190, visKm: 4 } }) },
    { label: 'King tide', apply: () => engine()?.setSim({ tide: s.datums.mhhw + 0.45 }) },
    { label: 'Sea fog', apply: () => engine()?.setSim({ weather: { cloud: 0.9, rainMm: 0, windMs: 2, visKm: 1.5 } }) },
    { label: 'Clear skies', apply: () => engine()?.setSim({ weather: { cloud: 0, rainMm: 0, visKm: 40 } }) },
  ] : [];

  return (
    <>
      <canvas id="scene" ref={sceneRef} aria-label="3D coastline with water level and waves" />
      {'explore' in props && !chromeHidden && (
        <div className="world-top">
          <SearchBox onPick={(p) => { setMeta((m) => (m ? { ...m, name: p.name } : m)); flyEngine(engineRef.current, p.lat, p.lon, p.kind === 'place' ? 'town' : 'spot'); }} />
          <div className="layer-chips" role="group" aria-label="Layers">
            {LAYER_NAMES.map(([k, label, title]) => (
              <button key={k} type="button" aria-pressed={layerOn[k]} title={title} onClick={() => toggleLayer(k)}>{label}</button>
            ))}
            <button type="button" className="fly" title="Fly a small plane from here" onClick={toggleFlight}>✈ Fly</button>
          </div>
        </div>
      )}

      {flight && <FlightHud f={flight} onExit={toggleFlight} />}

      <button type="button" className="chrome-toggle" aria-pressed={chromeHidden}
        aria-label={chromeHidden ? 'Show controls' : 'Hide controls'} title={chromeHidden ? 'Show controls' : 'Hide controls'}
        onClick={() => setChromeHidden((h) => !h)}>{chromeHidden ? '◱' : '◰'}</button>

      <header className={`hud${hudOpen ? '' : ' folded'}${chromeHidden ? ' hidden' : ''}`} aria-live="polite">
        <div className="brand">
          <h1><a href="/map" title="National map">Tideline</a></h1>
          <span className="place">{meta?.name ?? 'Loading…'}</span>
          {meta?.demo && <span className="badge">DEMO DATA</span>}
          {s?.simulated && <span className="badge sim">WHAT-IF</span>}
          <button type="button" className="fold" aria-expanded={hudOpen} aria-label={hudOpen ? 'Fewer details' : 'More details'}
            onClick={() => setHudOpen((o) => !o)}>{hudOpen ? '−' : '+'}</button>
        </div>
        <dl className="readouts">
          <div><dt>Tide</dt><dd>{s?.tide ?? '—'}</dd><dd className="sub">{s?.trend}</dd></div>
          <div><dt>Waves</dt><dd>{s?.waves ?? '—'}</dd><dd className="sub">{s?.swells}</dd><dd className="sub">{s?.buoy}</dd></div>
          <div><dt>Runup</dt><dd>{s?.runup ?? '—'}</dd><dd className="sub">{s?.reach}</dd></div>
        </dl>
        <p className="sky-line">{s ? `${s.weather} · ${s.sunText}` : ''}</p>
        {tiles && (
          <p className="explore-line">
            Exploring · {tiles} loaded ·{' '}
            {touch ? 'drag to travel · two fingers to turn' : <><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or drag to travel · Ctrl-drag to turn</>}
          </p>
        )}
        {meta?.exploreHref && <p className="explore-line"><a href={meta.exploreHref}>Explore along the coast →</a></p>}
        <p className="status" data-tone={s?.status.tone ?? ''}>{s?.status.text}</p>
        <ul className="legend" aria-label="Map key">
          <li><i className="sw water" />Sea at this tide</li>
          <li><i className="sw swash" />Wave runup</li>
          <li><i className="sw tidal" />Exposed intertidal</li>
          <li><i className="sw cut" />Low but cut off from the sea</li>
        </ul>
      </header>

      <div className={`panels${chromeHidden ? ' hidden' : ''}`}>
        <details className="settings" open={simOpen} onToggle={(e) => setSimOpen(e.currentTarget.open)}>
          <summary>What if…</summary>
          <div className="settings-body">
            <p className="fine">Change the sea yourself and watch the coast respond.</p>
            <div className="presets">
              {presets.map((p) => <button type="button" key={p.label} onClick={p.apply}>{p.label}</button>)}
            </div>
            <label className="check">
              <input type="checkbox" checked={s?.sim.tide != null}
                onChange={(e) => engine()?.setSim({ tide: e.target.checked ? s!.level - s!.sim.rise : null })} /> Set the tide myself
            </label>
            <label className="range" htmlFor="sim-tide">Tide level <span>{s ? ftLabel(s.level - s.sim.rise) : ''}</span></label>
            <input type="range" id="sim-tide" min={-0.8} max={s ? s.datums.mhhw + 2.5 : 4} step={0.02}
              value={s ? s.level - s.sim.rise : 0} onChange={(e) => engine()?.setSim({ tide: Number(e.target.value) })} />
            <label className="range" htmlFor="sim-surge">Storm surge <span>{s ? `+${ftLabel(s.sim.surge)}` : ''}</span></label>
            <input type="range" id="sim-surge" min={0} max={3} step={0.05} value={s?.sim.surge ?? 0}
              disabled={s?.sim.tide != null} onChange={(e) => engine()?.setSim({ surge: Number(e.target.value) })} />
            <SeaLevel rise={s?.sim.rise ?? 0} onChange={(m) => engine()?.setSim({ rise: m })} />
            <label className="range" htmlFor="sim-h">Wave height <span>{wave ? `${wave.h.toFixed(1)} m · ${(wave.h / FT).toFixed(0)} ft` : ''}</span></label>
            <input type="range" id="sim-h" min={0} max={10} step={0.1} value={wave?.h ?? 2}
              onChange={(e) => engine()?.setSimWave({ h: Number(e.target.value) })} />
            <label className="range" htmlFor="sim-p">Wave period <span>{wave ? `${Math.round(wave.period)} s` : ''}</span></label>
            <input type="range" id="sim-p" min={4} max={22} step={1} value={wave ? Math.round(wave.period) : 12}
              onChange={(e) => engine()?.setSimWave({ period: Number(e.target.value) })} />
            <label className="range" htmlFor="sim-d">Coming from <span>{wave ? `${compass(wave.from)} · ${Math.round(wave.from)}°` : ''}</span></label>
            <input type="range" id="sim-d" min={0} max={359} step={1} value={wave ? Math.round(wave.from) : 270}
              onChange={(e) => engine()?.setSimWave({ from: Number(e.target.value) })} />
            <label className="range" htmlFor="sim-cloud">Cloud cover <span>{s ? `${Math.round(s.wx.cloud * 100)}%` : ''}</span></label>
            <input type="range" id="sim-cloud" min={0} max={1} step={0.05} value={s?.wx.cloud ?? 0}
              onChange={(e) => engine()?.setSimWeather({ cloud: Number(e.target.value) })} />
            <label className="range" htmlFor="sim-rain">Rain <span>{s ? `${s.wx.rainMm.toFixed(1)} mm/h` : ''}</span></label>
            <input type="range" id="sim-rain" min={0} max={10} step={0.5} value={s?.wx.rainMm ?? 0}
              onChange={(e) => engine()?.setSimWeather({ rainMm: Number(e.target.value) })} />
            <label className="range" htmlFor="sim-wind">Wind <span>{s ? `${Math.round(s.wx.windMs * 1.944)} kt ${compass(s.wx.windFrom)}` : ''}</span></label>
            <input type="range" id="sim-wind" min={0} max={30} step={0.5} value={s?.wx.windMs ?? 4}
              onChange={(e) => engine()?.setSimWeather({ windMs: Number(e.target.value) })} />
            <label className="range" htmlFor="sim-vis">Visibility <span>{s ? `${s.wx.visKm.toFixed(1)} km` : ''}</span></label>
            <input type="range" id="sim-vis" min={0.5} max={40} step={0.5} value={s?.wx.visKm ?? 30}
              onChange={(e) => engine()?.setSimWeather({ visKm: Number(e.target.value) })} />
            <button type="button" className="primary" disabled={!s?.simulated} onClick={() => engine()?.resetSim()}>Back to live data</button>
          </div>
        </details>

        <details className="settings" open={viewOpen} onToggle={(e) => setViewOpen(e.currentTarget.open)}>
          <summary>View &amp; layers</summary>
          <div className="settings-body">
            <label className="check">
              <input type="checkbox" checked={s?.layers.imagery ?? true} disabled={!s?.hasImagery}
                onChange={(e) => engine()?.setLayers({ imagery: e.target.checked })} /> Aerial imagery
            </label>
            <label className="check">
              <input type="checkbox" checked={s?.layers.intertidal ?? true}
                onChange={(e) => engine()?.setLayers({ intertidal: e.target.checked })} /> Intertidal zone
            </label>
            <label className="check">
              <input type="checkbox" checked={s?.layers.swash ?? true}
                onChange={(e) => engine()?.setLayers({ swash: e.target.checked })} /> Wave runup
            </label>
            <label className="check" title="Breaking height along the waterline from refraction and shoaling; labels mark where waves focus">
              <input type="checkbox" checked={s?.layers.focus ?? false}
                onChange={(e) => engine()?.setLayers({ focus: e.target.checked })} /> Surf peaks
            </label>
            <label className="range" htmlFor="opt-exag">Vertical exaggeration <span>{s?.exag ?? 2}×</span></label>
            <input type="range" id="opt-exag" min="1" max="6" step="0.5" value={s?.exag ?? 2}
              onChange={(e) => engine()?.setExag(Number(e.target.value))} />
            <label className="range" htmlFor="opt-wexag">Wave exaggeration <span>{s?.waveExag ?? 3}×</span></label>
            <input type="range" id="opt-wexag" min="1" max="5" step="0.5" value={s?.waveExag ?? 3}
              onChange={(e) => engine()?.setWaveExag(Number(e.target.value))} />
            <div className="row">
              <label className="inline" htmlFor="opt-wspeed">Wave motion</label>
              <select id="opt-wspeed" value={s?.waveSpeed ?? 1} onChange={(e) => engine()?.setWaveSpeed(Number(e.target.value))}>
                <option value={1}>Real time</option>
                <option value={0.5}>Slow ½×</option>
                <option value={0.25}>Slow ¼×</option>
              </select>
              <button type="button" onClick={() => engine()?.trueScale()}>True scale</button>
            </div>
            <label className="range" htmlFor="opt-shelter">
              Shelter from the open sea <span>{s ? `${Math.round(s.shelter * 100)}% reaches shore` : ''}</span>
            </label>
            <input type="range" id="opt-shelter" min="0.1" max="1" step="0.05" value={s?.shelter ?? 0.85}
              onChange={(e) => engine()?.setShelter(Number(e.target.value))} />
            <div className="row">
              <label className="inline" htmlFor="opt-quality">Quality</label>
              <select id="opt-quality" value={String(s?.quality.mode ?? 'auto')}
                onChange={(e) => engine()?.setQualityMode(e.target.value === 'auto' ? 'auto' : (Number(e.target.value) as 0 | 1 | 2))}>
                <option value="auto">Auto{s && s.quality.mode === 'auto' ? ` (${s.quality.level})` : ''}</option>
                <option value="0">High</option>
                <option value="1">Medium</option>
                <option value="2">Low</option>
              </select>
              <span className="fine">{s ? `${s.quality.fps} fps` : ''}</span>
            </div>
            <p className="fine">{meta?.sources} Weather: Open-Meteo (CC BY 4.0). Sun and moon computed for this place and time.</p>
          </div>
        </details>
      </div>

      <section className={`timeline${chartOpen ? '' : ' folded'}${chromeHidden ? ' hidden' : ''}`} aria-label="Time">
        <div className="timebar">
          <div className="when"><span id="when">{s?.when ?? '—'}</span><span className="rel">{s?.rel}</span></div>
          <div className="buttons">
            <button type="button" disabled={!s || s.mode === 'live'} onClick={() => engine()?.goLive()}>Now</button>
            <button type="button" aria-pressed={playing} onClick={() => engine()?.togglePlay()}>{playing ? 'Pause' : 'Play'}</button>
            <select aria-label="Playback speed" defaultValue={3600} onChange={(e) => engine()?.setSpeed(Number(e.target.value))}>
              {SPEEDS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <button type="button" className="chart-toggle" aria-expanded={chartOpen}
              onClick={() => { setChartOpen((o) => !o); requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))); }}>
              {chartOpen ? 'Hide chart' : 'Chart'}
            </button>
          </div>
        </div>
        <canvas id="chart" ref={chartRef} tabIndex={0} aria-label="Tide curve; drag or use arrow keys to move through time" />
      </section>

      {s?.probe && (
        <div className="probe" role="dialog" aria-label="Spot details" style={{ left: s.probe.left, top: s.probe.top }}>
          <button type="button" className="close" aria-label="Close" onClick={() => engine()?.closeProbe()}>×</button>
          <div className="probe-elev">{s.probe.elev}</div>
          <div className="probe-state">{s.probe.state}</div>
          <div className="probe-spans">{s.probe.spans}</div>
          {s.probe.surf && <div className="probe-spans">{s.probe.surf}</div>}
        </div>
      )}

      <div className={`overlay${s ? ' done' : ''}`}>
        <p>{error ?? progress}</p>
        {error && <a className="back" href="/map">← Back to the map</a>}
      </div>
    </>
  );
}
