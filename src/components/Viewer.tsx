'use client';

import { Fragment, memo, useEffect, useRef, useState } from 'react';
import { Engine, compass, stillWater, type Snapshot } from '@/sim/engine';
import { autoFrame } from '@/sim/frame';
import { hasWebGpu } from '@/sim/gpu/detect';
import { FT } from '@/sim/physics';
import type { Datums, RegionInfo, TideWindow, WavesPayload } from '@/sim/types';
import type { MarineHourLike } from '@/sim/waves';
import { World } from '@/sim/world';
import { Scene } from '@/sim/scene';
import { Labels, flyTo, tilesUrl } from '@/sim/labels';
import { Clouds } from '@/sim/clouds';
import { CloudDeck } from '@/sim/cloudDeck';
import { Detail } from '@/sim/detail';
import { CloseUp } from '@/sim/closeup';
import { Aircraft, type FlightState } from '@/sim/aircraft';
import { CRAFTS, craftSpec, type CraftId } from '@/sim/craft';
import { Traffic } from '@/sim/traffic';
import { Cars } from '@/sim/cars';
import { demand, localTime, zoneFormat } from '@/data/roadDemand';
import SearchBox from '@/components/SearchBox';
import { DEFAULT_SPOT, exploreHref, lastSpotCookie } from '@/lib/lastSpot';
import { stats } from '@/sim/stats';
import { loads } from '@/sim/loadQueue';
import { Workers } from '@/sim/terrain/workers';
import { SwellExposure } from '@/sim/exposure';
import { blendedWindow, loadTideCatalog } from '@/lib/tidePredict';
import { GRID_DLAT, gridDLon, gridIndex } from '@/data/grid';
import { approxMhhw } from '@/data/coops';
import { coordLabel } from '@/lib/format';
import {
  areaAt, buildSeconds, buildingJob, controlled, deleteArea, enqueue, getRun, keepStorage, listAreas, listQueue, mb, nextJob, putArea, record, recordingNow,
  removeJob, retryFailed, setRun, startAreaWorker, stopRecording, storageUse, supported, updateJob, type Area, type Job,
} from '@/lib/areas';
import { runTour, tourStops, type TourProgress } from '@/sim/areaBuild';
import { snap as snapGrid } from '@/data/geo';
import { diag } from '@/lib/diagnostics';
import PerfPanel from '@/components/PerfPanel';
import { LoadProgress, TileBar } from '@/components/LoadProgress';
import { EOX_ATTRIBUTION, inUsgsCoverage } from '@/data/imagery';

/** Weather and swell over time (Open-Meteo), tide context: fetched by the
 *  browser itself (src/data/conditions.ts), snapped to a ~5 km grid as before. */
function conditionsAt<T>(lat: number, lon: number): Promise<T> {
  return import('@/data/conditions').then((c) => c.conditions(snapGrid(+lat.toFixed(4)), snapGrid(+lon.toFixed(4)))) as Promise<T>;
}

/** sceneManifest (src/data/scene.ts): the nearest tide station's datums, buoys and time zone. */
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

type Loaded = { info: RegionInfo; tides: TideWindow; world: World; waveFactor: number };

/** Datums estimated from a predicted tide curve: good enough to draw the
 *  first frame; the tide station's own datum sheet replaces them later. */
function estimateDatums(w: TideWindow): Datums {
  if (!w.turns.length) return { mhhw: 0, mhw: 0, msl: 0, mlw: 0, navd88: 0 };
  const msl = w.curve.reduce((a, p) => a + p.h, 0) / w.curve.length;
  const mhhw = approxMhhw(w.turns);
  // NAVD88 sits near mean sea level along most US coasts.
  return { mhhw, mhw: mhhw * 0.9, msl, mlw: msl * 0.3, navd88: msl };
}

/** Tides at a point from NOAA harmonics blended across nearby stations (no
 *  API call), or still water at mean sea level when there is none. */
async function tidesAt(lat: number, lon: number) {
  const now = Date.now() / 1000, start = now - 24 * 3600, end = now + 7 * 86400;
  const cat = await loadTideCatalog().catch(() => null);
  const b = cat && blendedWindow(cat, lat, lon, start, end);
  return b ? { window: b.window, station: b.stations[0] } : { window: stillWater(start, end), station: null };
}

/** The world: a streamed 3×3 window of grid tiles around the point. Nothing
 *  here waits on a tide station: the first frame needs only the coarse
 *  terrain sketch and the (local) tide catalogue. */
async function loadWorld(lat: number, lon: number, name: string | undefined, progress: (s: string) => void): Promise<Loaded> {
  progress('Sketching the land…');
  const { band, i, j } = gridIndex(lat, lon);
  const small = window.innerWidth < 720 || (navigator.hardwareConcurrency ?? 8) <= 4;
  const world = new World({
    band, dLon: gridDLon(band), dLat: GRID_DLAT, ci: i, cj: j, navd88: 0,
    res: small ? 2 : 1, imgW: small ? 1024 : 1536, latRef: (j + 0.5) * GRID_DLAT,
  });
  world.simulationOnly = new URLSearchParams(location.search).get('runtime') === 'stream';
  const [tides, fine] = await Promise.all([tidesAt(lat, lon), small ? false : hasWebGpu(), world.sketch()]);
  const datums = estimateDatums(tides.window);
  world.start(datums.navd88, false); // Schedule after the water source is attached, even for cached DEMs.
  const bbox = world.bbox();
  const cell = world.cell;
  const extent: [number, number] = [cell[0] * (world.W - 1), cell[1] * (world.H - 1)];
  const tx = ((lon - bbox[0]) / (bbox[2] - bbox[0])) * extent[0];
  const tz = ((bbox[3] - lat) / (bbox[3] - bbox[1])) * extent[1];
  const f = autoFrame(world.elev, world.W, world.H, cell, tx, tz);
  const info: RegionInfo = {
    region: {
      id: `world-${band}-${i}-${j}`, name: name || coordLabel(lat, lon), bbox,
      tide_station: tides.station?.id ?? '', tide_station_name: tides.station?.name ?? '',
      datums, datum_source: tides.station ? 'estimated from predicted tides' : 'none (no tide station nearby)',
      buoys: [], shelter: 0.85, beach_slope: f.slope,
      // The browser's own zone until the place's arrives (setPlace).
      time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      camera: { target: [lon, lat], heading: (-f.yaw * 180) / Math.PI, pitch: (f.pitch * 180) / Math.PI, distance: f.distance },
    },
    terrain: { width: world.W, height: world.H, cell_m: cell, sources: ['AWS Terrain Tiles', 'NOAA NCEI DEM mosaic where available'], imagery: true },
    demo: false,
  };
  // With WebGPU bakes, refraction is solved on a 2× finer grid (desktop).
  return { info, tides: tides.window, world, waveFactor: small ? 2 : fine && !location.search.includes('coarse') ? 2 : 4 };
}

/** After first paint, near a coast: the tide station's datums, time zone and
 *  buoys, then the latest buoy reading. Inland there is nothing to fetch. */
async function refinePlace(engine: Engine, world: World, lat: number, lon: number, isCancelled: () => boolean) {
  if (!engine.coastal) return null;
  const m = (await import('@/data/scene').then((s) => s.sceneManifest(+lat.toFixed(4), +lon.toFixed(4))).catch(() => null)) as SceneManifest | null;
  if (!m || isCancelled()) return null;
  world.setDatum(m.datums.navd88);
  engine.scene.datum = m.datums.navd88;
  engine.setPlace({ time_zone: m.time_zone, datums: m.datums, datum_source: m.datum_source, buoys: m.buoys });
  if (m.buoys.length) {
    // Live swell and wind; refreshed while the place is open (buoys report every 30–60 min).
    const pull = () => import('@/data/waves').then((w) => w.wavesNear(m.buoys, +lat.toFixed(4), +lon.toFixed(4)) as Promise<WavesPayload>)
      .then((w) => !isCancelled() && engine.setWaves(w))
      .catch(() => {});
    void pull();
    const timer = window.setInterval(() => (isCancelled() ? window.clearInterval(timer) : void pull()), 10 * 60 * 1000);
  }
  return m;
}

/** Which way the view faces: a compass card that turns with the camera (its
 *  N points to true north on screen) under a fixed mark, and the bearing.
 *  Click to face north (exploring; while flying it follows the plane). */
function Compass({ engineRef, flying, label }: { engineRef: { current: Engine | null }; flying: boolean; label: { current: HTMLSpanElement | null } }) {
  const card = useRef<SVGGElement>(null);
  useEffect(() => {
    let raf = 0, last = NaN;
    const tick = () => {
      const yaw = engineRef.current?.scene.camera.yaw;
      if (yaw != null) {
        // yaw 0 faces north; positive turns west (camera.ts), so the bearing is −yaw.
        const h = (((-yaw * 180) / Math.PI) % 360 + 360) % 360;
        if (!(Math.abs(h - last) < 0.2)) {
          last = h;
          card.current?.setAttribute('transform', `rotate(${-h})`);
          if (label.current) label.current.textContent = `${Math.round(h) % 360}° ${compass(h)}`;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [engineRef, label]);
  const faceNorth = () => {
    const e = engineRef.current;
    if (!e || flying) return;
    e.scene.rig.easeFromHere(700);
    e.scene.camera.yaw = 0;
  };
  const ticks = Array.from({ length: 24 }, (_, i) => i * 15);
  return (
    <button type="button" className={`compass${flying ? ' flying' : ''}`} onClick={faceNorth}
      title={flying ? 'Heading' : 'Face north'} aria-label={flying ? 'Compass heading' : 'Compass (click to face north)'}>
      <svg viewBox="-30 -30 60 60" aria-hidden="true">
        <circle r="28" className="compass-face" />
        <g ref={card}>
          {ticks.map((d) => (
            <line key={d} y1={-26} y2={d % 90 === 0 ? -21 : d % 45 === 0 ? -23 : -24.5} transform={`rotate(${d})`}
              className={d === 0 ? 'compass-tick n' : 'compass-tick'} />
          ))}
          {(['N', 'E', 'S', 'W'] as const).map((c, i) => (
            <text key={c} transform={`rotate(${i * 90}) translate(0 -14) rotate(${-i * 90})`} textAnchor="middle" dominantBaseline="central"
              className={c === 'N' ? 'compass-letter n' : 'compass-letter'}>{c}</text>
          ))}
        </g>
        <path d="M0 -29 L3.5 -22 L-3.5 -22 Z" className="compass-mark" />
      </svg>
    </button>
  );
}

/** Camera distance to frame a picked place, by kind. */
const FRAME_M: Record<string, number> = { country: 1_500_000, state: 600_000, city: 30000, town: 9000, village: 5000, water: 20000, peak: 7000, volcano: 9000, airport: 6000, park: 8000 };

export type LayerKey = 'labels' | 'clouds' | 'detail' | 'traffic' | 'roads';
const LAYER_NAMES: Array<[LayerKey, string, string]> = [
  ['labels', 'Place names', 'Towns, peaks, beaches and landmarks'],
  ['clouds', 'Live clouds', 'Clouds and rain from the forecast around you (Open-Meteo); satellite clouds (GOES-West) from high up'],
  ['detail', 'Buildings and trees', '3D buildings and trees, close up'],
  ['roads', 'Road traffic', 'Cars and trucks on the mapped roads, as busy as they usually are at this hour and weekday (a prediction from typical patterns, not live data); follows the timeline'],
  ['traffic', 'Live planes and ships', 'Aircraft from ADS-B (adsb.lol, ODbL) and ships from AIS (aisstream.io), a few seconds behind real time'],
];
/** What road traffic is drawn like now: the typical level for the local hour. */
function roadNote(t: number, tz: string | undefined) {
  if (!tz) return '';
  const { hour, day } = localTime(t, tz);
  const when = zoneFormat(tz, { weekday: 'short', hour: 'numeric', minute: '2-digit' }, 'wd-hm').format(new Date(t * 1000));
  const SPEED = { light: 'flowing', moderate: 'slowing', heavy: 'slow', jammed: 'stop-and-go' } as const;
  const say = (cls: 'motorway' | 'primary') => { const d = demand(cls, hour, day); return d.volume === 'almost none' ? 'almost empty' : `${d.volume}, ${SPEED[d.level]}`; };
  return `Typical for ${when}: freeways ${say('motorway')}; main roads ${say('primary')}`;
}
/** What the UI drives in a running world: its layers, the aircraft and camera flights. */
type Session = {
  deck: CloudDeck;
  layers: Record<LayerKey, { enabled: boolean }> & { traffic: Traffic };
  plane: Aircraft;
  /** Glide the camera to a place (cancels any flight in progress). */
  flyTo(lat: number, lon: number, kind: string): void;
  /** Glide the camera to a point at an eye distance (m); moving() while it's under way. */
  goTo(lat: number, lon: number, distance: number): void;
  moving(): boolean;
  stopFlight(): void;
  detach(): void;
};

/** Keeps the tile window centred on the camera, streams tiles into the
 *  engine and wires up the world's layers. Everything periodic runs from the
 *  engine's frame loop (Engine.every / addFrameHook), not from timers. */
function attachWorld(engine: Engine, world: World, on: {
  tiles: (s: string) => void;
  conditions: (s: string) => void;
  place: (name: string) => void;
  /** Where the camera looks now, every couple of seconds. */
  moved: (lat: number, lon: number) => void;
}, layerOn: Record<LayerKey, boolean>): Session {
  const scene = engine.scene, rig = scene.rig;
  const flyCam = (lat: number, lon: number, kind: string) => {
    scene.quadTerrain?.anticipate(lon,lat);
    rig.start(flyTo(scene, lon, lat, FRAME_M[kind] ?? 3500));
  };
  const labels = new Labels(scene, scene.canvas.parentElement ?? document.body, (l) => { on.place(l.name); flyCam(l.lat, l.lon, l.kind); });
  const clouds = new Clouds(scene);
  // Forecast clouds and rain around the view (Open-Meteo grid); toggled with the satellite clouds.
  const deck = new CloudDeck(scene, () => engine.t);
  engine.weatherLocal = (t) => deck.local(t);
  const detail = new Detail(scene, tilesUrl());
  const closeup = new CloseUp(scene, Math.min(window.innerWidth, window.innerHeight) < 700);
  const traffic = new Traffic(scene);
  const roads = new Cars(scene, detail, () => ({ t: engine.t, tz: engine.timeZone }));
  const layers: Session['layers'] = { labels, clouds, detail, traffic, roads };
  const plane = new Aircraft(scene);
  plane.solids = detail;
  // The last ride and way of flying.
  try {
    const c = localStorage.getItem('tl-craft');
    if (c && CRAFTS.some((k) => k.id === c)) plane.setCraft(c as CraftId);
    if (localStorage.getItem('tl-fly-view') === 'cockpit') plane.view = 'cockpit';
  } catch {}
  const offs: Array<() => void> = [];
  // The water map for the window's land grid (keeps sunken land behind levees dry; see flood.ts).
  const waterWorkers = new Workers(2), vectorTiles = tilesUrl();
  world.landFrom = (z, x, y) => loads.add(`win:w:${z}/${x}/${y}`, 'tiles.openfreemap.org', () => 320, async () => (await waterWorkers.run({ kind: 'water', url: await vectorTiles, z, x, y })).water ?? null);
  // The same map, coarse, for whether the ocean swell has a way in (exposure.ts).
  engine.setExposureSource(new SwellExposure(world.landFrom));
  offs.push(() => { world.landFrom = null; engine.setExposureSource(null); waterWorkers.dispose(); });
  offs.push(engine.addFrameHook((dt) => plane.update(dt)));
  for (const k of Object.keys(layerOn) as LayerKey[]) layers[k].enabled = layerOn[k];
  scene.onRender = () => {
    labels.place();
    deck.enabled = clouds.enabled;
    clouds.update();
    deck.update();
    detail.update();
    closeup.update();
    traffic.update();
    roads.update();
  };
  const stopFlight = () => rig.cancelMove();
  if (process.env.NODE_ENV !== 'production' || new URLSearchParams(location.search).has('debug')) Object.assign(window, { __world: world, __closeup: closeup, __traffic: traffic, __roads: roads, __plane: plane, __detail: detail });

  // What's still loading, for the HUD ('' once everything is in): the
  // quadtree's wanted tiles, or the window's nine.
  function progress() {
    const q = scene.quadTerrain;
    if (q) return q.pending ? `${q.pending} tiles` : '';
    const n = world.loadedCount();
    return n === 9 ? '' : `${n}/9 tiles`;
  }
  // Tile arrivals: gathered, then handed to the engine at most every 350 ms.
  world.takePaintedSlots(); // initial canvas is already bound to the scene
  let pending = { elev: false, image: false };
  const flush = () => {
    if (!pending.elev && !pending.image) return;
    if (pending.elev) engine.terrainChanged();
    if (pending.image) engine.imageryChanged(world.takePaintedSlots());
    pending = { elev: false, image: false };
    scene.setTileReady(world.tileReady());
    on.tiles(progress());
  };
  scene.setTileReady(world.tileReady(), true);
  on.tiles(progress());
  world.onChange = (w) => {
    pending.elev ||= w.elev;
    pending.image ||= w.image;
  };
  offs.push(engine.every(350, flush));
  // Window tiles: fetch the way the camera looks and moves first (re-sorted each second).
  world.bias = (di, dj) => {
    const f = scene.forwardXZ, v = scene.velocity, sp = Math.hypot(v[0], v[1]);
    const len = Math.hypot(di, dj), x = di / len, z = -dj / len; // north is -z
    const look = (x * f[0] + z * f[1] + 1) / 2;
    const move = sp > 20 ? (x * v[0] + z * v[1]) / sp : 0;
    return Math.max(0, Math.min(1, 0.6 * look + 0.4 * Math.max(0, move)));
  };
  // With the quadtree terrain on, the window is only the coast simulation's
  // grid, and takes its heights from the tiles around the camera.
  let heightsFrom: unknown = null;
  const linkHeights = () => {
    // Stream uses the original full-resolution DEM and flood window, independent of visual LOD.
    const q = scene.streaming ? null : scene.quadTerrain;
    world.simulationOnly = scene.streaming && !!scene.quadTerrain;
    if (q === heightsFrom) return;
    heightsFrom = q;
    world.setSource(q && { ready: (b) => q.simReady(b), want: (b) => q.setSimArea(b), sample: (b, w, h) => q.sampleHeights(b, w, h) });
  };
  linkHeights();
  if (!heightsFrom) world.schedule();
  offs.push(engine.every(1000, () => {
    linkHeights();
    if (heightsFrom || scene.streaming) on.tiles(progress());
    // High up, the window stays put and the simulation isn't shown: don't
    // hold its tiles. Coming back down, it asks for them again.
    if ((heightsFrom || scene.streaming) && scene.camera.distance > Scene.STREAM_MAX) { scene.quadTerrain?.setSimArea([]); return; }
    world.schedule();
  }));
  offs.push(engine.every(250, () => {
    // High up the window stays put (the horizon rings carry the view); once
    // back down it jumps to wherever the camera is now, however far.
    if (scene.camera.distance > Scene.STREAM_MAX) return;
    const t = scene.camera.target;
    const ext = scene.extent;
    const fx = t[0] / ext[0], fz = t[2] / ext[1];
    const m = 0.08; // hysteresis: go a little past the tile edge before shifting
    const tiles = (f: number) => (f < 1 / 3 - m || f > 2 / 3 + m ? Math.floor(f * 3) - 1 : 0);
    const di = tiles(fx);
    const dj = -tiles(fz);
    if (!world.shift(di, dj)) return;
    engine.shiftWorld(di, dj, world.tileM, world.bbox());
    scene.setTileReady(world.tileReady(), true, [di, dj]);
    engine.terrainChanged();
    engine.imageryChanged(world.takePaintedSlots());
    on.tiles(progress());
  }));
  // Tide and forecast follow the camera: re-blend stations every few hundred
  // metres, refetch the wave/weather forecast every ~8 km.
  const geo = () => {
    const t = scene.camera.target, ext = scene.extent, [w, s, e, n] = world.bbox();
    return { lat: n - (t[2] / ext[1]) * (n - s), lon: w + (t[0] / ext[0]) * (e - w) };
  };
  let lastTide = geo(), lastFc = geo();
  let forecastGeneration=0;
  const kmBetween = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) =>
    Math.hypot((a.lat - b.lat) * 111.3, (a.lon - b.lon) * 111.3 * Math.cos((a.lat * Math.PI) / 180));
  offs.push(engine.every(500, async () => {
    if (scene.camera.distance > Scene.STREAM_MAX) return; // not while flying high
    const p = geo();
    if (kmBetween(p, lastTide) > 0.3) {
      lastTide = p;
      const cat = await loadTideCatalog().catch(() => null);
      const now = Date.now() / 1000;
      const b = cat && blendedWindow(cat, p.lat, p.lon, now - 24 * 3600, now + 7 * 86400);
      if (b) engine.setTides(b.window, b.stations[0].name);
      else if (engine.coastal) engine.setTides(stillWater(now - 24 * 3600, now + 7 * 86400), '');
    }
    if (kmBetween(p, lastFc) > 8) {
      lastFc = p;
      const generation=++forecastGeneration;
      on.conditions('Forecast pending');
      conditionsAt<{ marine: { hourly: MarineHourLike[] } | null; weather: { hourly: Parameters<Engine['setWeather']>[0] } | null }>(p.lat, p.lon)
        .then((c) => {
          if (generation!==forecastGeneration) return;
          on.conditions(c.weather ? '' : 'Forecast unavailable');
          if (c.marine) engine.setForecast(c.marine.hourly);
          if (c.weather) engine.setWeather(c.weather.hourly);
        })
        .catch(() => { if(generation===forecastGeneration) on.conditions('Forecast unavailable'); });
    }
  }));
  offs.push(engine.every(2000, () => {
    const far = scene.farField;
    if (!far) return;
    const [lon, lat] = far.lonLat(scene.camera.target[0], scene.camera.target[2]);
    if (Number.isFinite(lat) && Number.isFinite(lon)) on.moved(lat, lon);
  }));
  const detach = () => {
    forecastGeneration++;
    for (const off of offs) off();
    stopFlight();
    scene.onRender = null;
    plane.dispose();
    labels.dispose();
    clouds.dispose();
    engine.weatherLocal = null;
    deck.dispose();
    detail.dispose();
    closeup.dispose();
    traffic.dispose();
    roads.dispose();
    world.dispose();
  };
  return { layers, deck, plane, flyTo: flyCam, goTo: (lat, lon, d) => rig.start(flyTo(scene, lon, lat, d)), moving: () => rig.moving, stopFlight, detach };
}

/** Instruments, the ride picker, controls help and a touch stick while flying. */
// Poll only the mounted instruments. Camera coordinates and sub-display
// changes must not rebuild the viewer and its panels on every tick.
function instruments(plane: Aircraft) {
  const f = plane.state();
  return {
    craft: f.craft, onGround: f.onGround, crashed: f.crashed, throttle: Math.round(f.throttle * 100),
    knots: Math.round(f.knots), alt: Math.round(f.altFt), agl: Math.round(f.aglFt),
    climb: Math.round(f.climbFpm / 50) * 50, view: f.view, holding: f.holding, struck: f.struck,
  };
}

/** The first flight, one thing to try at a time. Each ticks itself off once done. */
const LESSONS = [
  { keys: ['D'], say: 'to turn right', touch: 'Push the stick right to turn', hold: 0.8, did: (f: FlightState) => Math.abs(f.stick.roll) > 0.6 },
  { keys: ['S'], say: 'to climb', touch: 'Pull the stick down to climb', hold: 0.8, did: (f: FlightState) => f.stick.pitch > 0.6 && Math.abs(f.stick.roll) < 0.4 },
  { keys: ['W'], say: 'to go down', touch: 'Push the stick up to go down', hold: 0.5, did: (f: FlightState) => f.stick.pitch < -0.5 },
  { keys: ['D', 'S'], say: 'together for a tight turn', touch: 'Pull down and right for a tight turn', hold: 0.8, did: (f: FlightState) => f.stick.pitch > 0.5 && Math.abs(f.stick.roll) > 0.5 },
];

const FlightCoach = memo(function FlightCoach({ plane }: { plane: Aircraft }) {
  // Which lesson; past the last: the send-off. null: seen before, or not known yet.
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => {
    try { if (localStorage.getItem('tl-fly-coach') === '1') return; } catch {}
    setStep(0);
  }, []);
  const done = () => { setStep(null); try { localStorage.setItem('tl-fly-coach', '1'); } catch {} };
  useEffect(() => {
    if (step === null) return;
    if (step >= LESSONS.length) {
      const id = window.setTimeout(done, 5000);
      return () => window.clearTimeout(id);
    }
    let held = 0;
    const id = window.setInterval(() => {
      held = LESSONS[step].did(plane.state()) ? held + 0.1 : 0;
      if (held >= LESSONS[step].hold) setStep(step + 1);
    }, 100);
    return () => window.clearInterval(id);
  }, [step, plane]);
  if (step === null) return null;
  const l = LESSONS[step];
  return (
    <div className="flight-coach" role="status">
      <p>{l ? <><span className="by-key">Hold {l.keys.map((k, i) => <Fragment key={k}>{i > 0 && ' + '}<kbd>{k}</kbd></Fragment>)} {l.say}</span><span className="by-touch">{l.touch}</span></> : 'You’ve got it. Have fun!'}</p>
      <small>{l ? 'Let go any time: it flies itself level.' : <span className="by-key"><kbd>R</kbd> faster · <kbd>F</kbd> slower · <kbd>T</kbd> hold course · <kbd>C</kbd> change view</span>}</small>
      <div className="dots" aria-hidden="true">{LESSONS.map((_, i) => <i key={i} className={i < step ? 'on' : ''} />)}</div>
      {l && <button type="button" onClick={done}>Skip</button>}
    </div>
  );
});

const FlightHud = memo(function FlightHud({ plane }: { plane: Aircraft }) {
  const [f, setFlight] = useState(() => instruments(plane));
  useEffect(() => {
    const id = window.setInterval(() => {
      const next = instruments(plane);
      setFlight(prev => prev.craft === next.craft && prev.onGround === next.onGround && prev.crashed === next.crashed &&
        prev.throttle === next.throttle && prev.knots === next.knots && prev.alt === next.alt &&
        prev.agl === next.agl && prev.climb === next.climb && prev.view === next.view && prev.holding === next.holding && prev.struck === next.struck ? prev : next);
    }, 120);
    return () => window.clearInterval(id);
  }, [plane]);
  const stick = useRef<HTMLDivElement>(null);
  const [knob, setKnob] = useState<[number, number]>([0, 0]);
  // The keys list starts open; folding it is remembered.
  const [keysOpen, setKeysOpen] = useState(true);
  // The picker opens by itself the first time (nothing picked yet).
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem('tl-fly-keys') === '0') setKeysOpen(false);
      if (!localStorage.getItem('tl-craft')) setPicking(true);
    } catch {}
  }, []);
  const move = (e: React.PointerEvent) => {
    const r = stick.current!.getBoundingClientRect();
    const x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
    const y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
    setKnob([x, y]);
    plane.stick = { pitch: y, roll: x, yaw: 0 }; // pulled back (down the screen): nose up
  };
  const release = () => { setKnob([0, 0]); plane.stick = { pitch: 0, roll: 0, yaw: 0 }; };
  const pick = (id: CraftId) => {
    plane.setCraft(id);
    setFlight(instruments(plane));
    setPicking(false);
    try { localStorage.setItem('tl-craft', id); } catch {}
  };
  const changeView = () => { plane.view = plane.view === 'chase' ? 'cockpit' : 'chase'; setFlight(instruments(plane)); };
  // The view is kept for next time, however it was changed (button or C).
  useEffect(() => { try { localStorage.setItem('tl-fly-view', f.view); } catch {} }, [f.view]);
  const spec = craftSpec(f.craft);
  // The Skylark's dash has the instruments and the keys on it.
  const dash = f.view === 'cockpit' && f.craft === 'skylark';
  useEffect(() => {
    document.body.classList.toggle('in-cockpit', dash && !f.crashed);
    return () => document.body.classList.remove('in-cockpit');
  }, [dash, f.crashed]);
  const status = f.crashed ? (f.struck ? `CRASHED INTO A ${f.struck.toUpperCase()}` : 'CRASHED') : f.onGround ? 'LANDED' : null;
  return (
    <div className={`flight-hud${dash ? ' dash' : ''}`} role="region" aria-label="Flight">
      {picking && (
        <div className="craft-picker" role="dialog" aria-label="Pick a ride">
          <div className="craft-grid">
            {CRAFTS.map((c) => (
              <button type="button" key={c.id} aria-pressed={c.id === f.craft} onClick={() => pick(c.id)}>
                <img src={`/models/player/thumbs/${c.id}.png`} alt="" width={120} height={90} />
                <b>{c.name}</b>
                <small>{c.blurb}</small>
              </button>
            ))}
          </div>
        </div>
      )}
      {!picking && !f.crashed && <FlightCoach plane={plane} />}
      <div className="flight-inst">
        <button type="button" className="ride" aria-expanded={picking} title="Pick a ride" onClick={() => setPicking((p) => !p)}>
          <img src={`/models/player/thumbs/${spec.id}.png`} alt="" width={48} height={36} />
          <small>{spec.name}</small>
        </button>
        <button type="button" className="ride view" title="Change view (C)" onClick={changeView}>{f.view === 'chase' ? (f.craft === 'skylark' ? 'Cockpit' : 'Rider’s view') : 'Outside'}<small><kbd>C</kbd></small></button>
        <button type="button" className="ride view" aria-pressed={f.holding} disabled={f.onGround || f.crashed} title="Keep this turn and climb with the stick let go, until you steer again (T)" onClick={() => { plane.toggleHold(); setFlight(instruments(plane)); }}>{f.holding ? 'Holding' : 'Hold course'}<small><kbd>T</kbd></small></button>
        <div><span>{f.knots}</span><small>kt</small></div>
        <div><span>{f.alt.toLocaleString()}</span><small>ft alt</small></div>
        <div><span>{f.agl.toLocaleString()}</span><small>ft above ground</small></div>
        <div><span>{f.climb > 0 ? '+' : ''}{f.climb}</span><small>ft/min</small></div>
        <div className="thr"><i style={{ height: `${f.throttle}%` }} /><small>speed</small></div>
      </div>
      {status && <div className={`flight-status${f.crashed ? ' bad' : ''}`}>{status}</div>}
      <details className="flight-keys" open={keysOpen} onToggle={(e) => {
        const open = e.currentTarget.open;
        setKeysOpen(open);
        try { localStorage.setItem('tl-fly-keys', open ? '1' : '0'); } catch {}
      }}>
        <summary>Keys</summary>
        <><kbd>S</kbd>/<kbd>W</kbd> nose up/down · <kbd>A</kbd>/<kbd>D</kbd> turn (let go: straight and level) · turn + <kbd>S</kbd> turn tighter · <kbd>R</kbd>/<kbd>F</kbd> faster/slower ·{!spec.stall && <> <kbd>H</kbd> stop and hover ·</>} <kbd>T</kbd> hold course (keeps the turn or climb till you steer) · <kbd>Space</kbd> boost · drag to look around · <kbd>C</kbd> rider&apos;s view · <kbd>Esc</kbd> stop flying</>
      </details>
      <div className="flight-touch">
        <div className="stick" ref={stick} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); move(e); }} onPointerMove={(e) => e.buttons && move(e)} onPointerUp={release} onPointerCancel={release}>
          <b style={{ transform: `translate(${knob[0] * 34}px, ${knob[1] * 34}px)` }} />
        </div>
        <div className="thr-btns"><button type="button" onClick={() => plane.nudgeSpeed(0.15)}>Faster</button><button type="button" onClick={() => plane.nudgeSpeed(-0.15)}>Slower</button></div>
      </div>
    </div>
  );
});

/** Sim seconds per real second; down to real time. */
const SPEEDS = [
  { value: 1, label: 'Real time' },
  { value: 10, label: '10 s/s' },
  { value: 60, label: '1 min/s' },
  { value: 300, label: '5 min/s' },
  { value: 900, label: '15 min/s' },
  { value: 1800, label: '30 min/s' },
  { value: 3600, label: '1 h/s' },
  { value: 10800, label: '3 h/s' },
  { value: 21600, label: '6 h/s' },
];

/** What the timeline draws besides time: a small menu of checkboxes. */
function ShowMenu({ overlays, coastal, toggle }: {
  overlays: { tide: boolean; sun: boolean; weather: boolean }; coastal: boolean; toggle: (k: 'tide' | 'sun' | 'weather') => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const items = [
    ...(coastal ? [{ k: 'tide' as const, label: 'Tide', hint: 'curve, highs and lows' }] : []),
    { k: 'sun' as const, label: 'Sun', hint: 'night, sunrise and sunset' },
    { k: 'weather' as const, label: 'Weather', hint: 'cloud and rain' },
  ];
  const on = items.filter((i) => overlays[i.k]).length;
  return (
    <div className="show-menu" ref={box}>
      <button type="button" className="show" aria-expanded={open} aria-haspopup="true" aria-controls="show-list"
        title="What the timeline shows" onClick={() => setOpen((o) => !o)}>
        Show{on ? <span className="count">{on}</span> : null}<span className="caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <fieldset id="show-list" className="show-list">
          <legend>On the timeline</legend>
          {items.map((i) => (
            <label key={i.k}>
              <input type="checkbox" checked={overlays[i.k]} onChange={() => toggle(i.k)} />
              <span>{i.label}<small>{i.hint}</small></span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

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

/** What the Performance panel reads about the renderer and outstanding work (read only while it's open). */
function registerProbes(engine: Engine, snap: () => Snapshot | null) {
  const renderer = engine.scene.renderer, gl = renderer.getContext() as WebGL2RenderingContext;
  let gpu = '', webgpu: boolean | null = null;
  void Promise.resolve(hasWebGpu()).then((v) => { webgpu = !!v; }, () => { webgpu = false; });
  diag.render = () => {
    if (!gpu) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      gpu = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || 'unknown GPU');
    }
    const q = snap()?.quality;
    return {
      api: 'WebGL 2', gpu, width: gl.drawingBufferWidth, height: gl.drawingBufferHeight, dpr: +renderer.getPixelRatio().toFixed(2),
      quality: q ? (q.mode === 'auto' ? `auto (${q.level})` : q.level) : '–', webgpu,
    };
  };
  diag.work = () => Object.fromEntries(Object.entries(stats.busy).map(([k, f]) => [k, f()]));
}

/** The 3D world, opened at a point: explore it, change it, fly through it. */
export default function Viewer({ lat, lon, name, stream }: { stream?: { connect(scene: Scene): void; reveal(): void }; lat: number; lon: number; name?: string }) {
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  /** The loading screen stays until the terrain has a first view (Scene.firstViewReady). */
  const [conditions,setConditions]=useState('Forecast pending');
  const [viewReady, setViewReady] = useState(false);
  const [meta, setMeta] = useState<{ name: string; sources: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState('Loading…');
  /** The World settings drawer (sea, weather, layers, view). */
  const [drawerOpen, setDrawerOpen] = useState(false);
  /** World settings' Performance section (measures only while open). */
  const [perfOpen, setPerfOpen] = useState(false);
  const snapRef = useRef<Snapshot | null>(null);
  snapRef.current = snap;
  // Quadtree terrain preview: read after mount (the URL / storage aren't there on the server).
  const [quadTerrain, setQuadTerrain] = useState(false);
  useEffect(() => setQuadTerrain(Scene.quadWanted()), []);
  const [tiles, setTiles] = useState<string | null>(null);
  const [touch, setTouch] = useState(false);
  // The eye button hides all of it.
  /** World settings' "Here now" section (the tide chart is drawn only while it is open). */
  const [hereOpen, setHereOpen] = useState(true);
  const tideRef = useRef<HTMLCanvasElement>(null);
  /** What the timeline shows besides time (remembered). */
  const [overlays, setOverlays] = useState({ tide: false, sun: true, weather: true });
  useEffect(() => {
    try { const o = JSON.parse(localStorage.getItem('tl-timeline') ?? 'null'); if (o) setOverlays((p) => ({ ...p, ...o })); } catch {}
  }, []);
  useEffect(() => { engineRef.current?.setTimeline(overlays); }, [overlays, viewReady]);
  const toggleOverlay = (k: keyof typeof overlays) => setOverlays((o) => {
    const next = { ...o, [k]: !o[k] };
    try { localStorage.setItem('tl-timeline', JSON.stringify(next)); } catch {}
    return next;
  });
  const [speed, setSpeed] = useState(3600);
  useEffect(() => {
    const v = Number(localStorage.getItem('tl-speed'));
    if (SPEEDS.some((o) => o.value === v)) setSpeed(v);
  }, []);
  useEffect(() => { engineRef.current?.setSpeed(speed); }, [speed, viewReady]);
  const headingRef = useRef<HTMLSpanElement>(null);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [layerOn, setLayerOn] = useState<Record<LayerKey, boolean>>({ labels: true, clouds: true, detail: true, traffic: true, roads: true });
  const [volume, setVolume] = useState(false);
  const volumeRef = useRef(false);
  const layerOnRef = useRef(layerOn);
  layerOnRef.current = layerOn;
  const [flying, setFlying] = useState(false);
  const toggleFlight = () => {
    const ses = sessionRef.current;
    if (!ses) return;
    const p = ses.plane;
    if (p.active) { p.stop(); setFlying(false); }
    else { ses.stopFlight(); p.start(); setFlying(true); setDrawerOpen(false); }
  };
  useEffect(() => {
    if (!flying) return;
    const esc = (e: KeyboardEvent) => {
      const p = sessionRef.current?.plane;
      if (e.code === 'Escape' && p?.active) { p.stop(); setFlying(false); }
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [flying]);
  const [highlight, setHighlight] = useState(false);
  const highlightRef = useRef(highlight);
  highlightRef.current = highlight;
  const toggleHighlight = () => setHighlight((h) => {
    const t = sessionRef.current?.layers.traffic;
    if (t) t.highlight = !h;
    return !h;
  });
  const toggleLayer = (k: LayerKey) => setLayerOn((l) => {
    const next = { ...l, [k]: !l[k] };
    const layers = sessionRef.current?.layers;
    if (layers) layers[k].enabled = next[k];
    return next;
  });
  useEffect(() => setTouch(matchMedia('(pointer: coarse)').matches), []);
  // The address bar and the remembered spot follow where you look.
  const metaName = useRef<string | undefined>(undefined);
  metaName.current = meta?.name;
  const lastHref = useRef('');
  const posRef = useRef<[number, number]>([lat, lon]);
  const [inArea, setInArea] = useState<Area | null>(null);
  const moved = (lat: number, lon: number) => {
    posRef.current = [lat, lon];
    setInArea((a) => { const n = areaAt(lat, lon); return n?.id === a?.id ? a : n; });
    let href = exploreHref(lat, lon, metaName.current);
    if (stream) href += (href.includes('?') ? '&' : '?') + 'runtime=stream';
    if (href === lastHref.current) return;
    lastHref.current = href;
    window.history.replaceState(window.history.state, '', href);
    document.cookie = lastSpotCookie(lat, lon, metaName.current);
  };

  // Built areas (docs/area-build-plan.md): saved in the browser, served by
  // public/sw.js. Builds queue up and run one at a time, each from a fresh
  // page load (what a page already holds in memory is never asked for again).
  const [areas, setAreas] = useState<Area[]>([]);
  const [queue, setQueue] = useState<Job[]>([]);
  const [areaSize, setAreaSize] = useState(8);
  const [areasOpen, setAreasOpen] = useState(false);
  const [build, setBuild] = useState<(TourProgress & { name: string }) | null>(null);
  const [buildMsg, setBuildMsg] = useState('');
  const [storage, setStorage] = useState<{ used: number; quota: number } | null>(null);
  const buildCancel = useRef(false);
  const refreshAreas = () => { setAreas(listAreas()); setQueue(listQueue()); void storageUse().then(setStorage); };
  useEffect(() => { void startAreaWorker(); refreshAreas(); setInArea(areaAt(lat, lon)); }, [lat, lon]);
  const addArea = (p: { name: string; lat: number; lon: number }, sizeKm = areaSize, replaces?: string) => {
    if (listQueue().some((j) => j.status !== 'failed' && Math.abs(j.lat - p.lat) < 1e-4 && Math.abs(j.lon - p.lon) < 1e-4 && j.sizeKm === sizeKm)) return;
    enqueue({ name: p.name, lat: p.lat, lon: p.lon, sizeKm, replaces });
    setBuildMsg('');
    refreshAreas();
  };
  /** Start the next waiting build: record, then load the page there. Done: back to where the queue started. */
  const nextBuild = async () => {
    const job = nextJob();
    if (!job) {
      const back = getRun();
      setRun(null);
      refreshAreas();
      if (back && Math.hypot(back.lat - posRef.current[0], back.lon - posRef.current[1]) > 1e-3) location.href = exploreHref(back.lat, back.lon, back.name);
      return;
    }
    if (!getRun()) setRun({ lat: posRef.current[0], lon: posRef.current[1], name: metaName.current });
    setBuildMsg(`Starting ${job.name}… (the page reloads)`);
    try {
      await navigator.serviceWorker.ready;
      await record(job.id);
    } catch (e) {
      updateJob(job.id, { status: 'failed', error: (e as Error).message });
      setRun(null);
      setBuildMsg(`Couldn't start: ${(e as Error).message}`);
      refreshAreas();
      return;
    }
    updateJob(job.id, { status: 'building' });
    location.href = exploreHref(job.lat, job.lon, job.name);
  };
  const startQueue = () => { if (!build && nextJob()) { void keepStorage(); void nextBuild(); } };
  /** This page was loaded for a build: tour it while the worker records. */
  const runBuild = async (job: Job) => {
    const sess = sessionRef.current;
    if (!sess) return;
    buildCancel.current = false;
    setAreasOpen(true);
    setDrawerOpen(true);
    setBuildMsg('');
    setBuild({ name: job.name, stop: 0, stops: 1 });
    let ok = false;
    try {
      if (!controlled() || (await recordingNow()) !== job.id) throw new Error('recording stopped before the build began');
      ok = await runTour(tourStops(job.lat, job.lon, job.sizeKm), (st) => sess.goTo(st.lat, st.lon, st.distance), () => sess.moving(),
        (p) => setBuild((b) => (b ? { ...b, ...p } : b)), () => buildCancel.current);
      const r = await stopRecording(job.id);
      if (ok) {
        putArea({ id: job.id, name: job.name, lat: job.lat, lon: job.lon, sizeKm: job.sizeKm, builtAt: Date.now(), files: r.files ?? 0, bytes: r.bytes ?? 0 });
        if (job.replaces) await deleteArea(job.replaces);
        removeJob(job.id);
        setBuildMsg(`Built ${job.name}: ${r.files ?? 0} files, ${mb(r.bytes ?? 0)}.`);
      } else {
        await deleteArea(job.id);
        removeJob(job.id);
        setRun(null);
        setBuildMsg('Build cancelled. The rest of the queue is waiting.');
      }
    } catch (e) {
      await stopRecording().catch(() => {});
      if (supported()) await caches.delete('tl-area-' + job.id);
      updateJob(job.id, { status: 'failed', error: (e as Error).message });
      setBuildMsg(`Couldn't build ${job.name}: ${(e as Error).message}`);
    }
    setBuild(null);
    refreshAreas();
    setInArea(areaAt(...posRef.current));
    if (ok || !buildCancel.current) {
      if (nextJob()) setTimeout(() => void nextBuild(), 1500);
      else if (getRun()) setTimeout(() => void nextBuild(), 2500); // back to where you started
      else sess.goTo(job.lat, job.lon, 3500);
    }
  };
  const runBuildRef = useRef(runBuild);
  runBuildRef.current = runBuild;
  // A build page: pick it up once the view is in.
  useEffect(() => {
    if (!viewReady) return;
    const job = buildingJob();
    if (job) setTimeout(() => void runBuildRef.current(job), 1500);
  }, [viewReady]);

  useEffect(() => {
    let cancelled = false;
    const isCancelled = () => cancelled;
    (async () => {
      const data = await loadWorld(lat, lon, name, (p) => { diag.step(p.replace(/…$/, '')); setProgress(p); });
      if (cancelled || !sceneRef.current || !chartRef.current) { data.world.dispose(); return; }
      const { region, terrain } = data.info;
      const sources = (tides: string, datums: string) =>
        `Elevation: ${terrain.sources.join('; ')}. Imagery: ${inUsgsCoverage(lat, lon) ? `USGS NAIP and USGS imagery; distant land: ${EOX_ATTRIBUTION}` : EOX_ATTRIBUTION}. Tides: ${tides}. Datums: ${datums}.`;
      setMeta({ name: region.name, sources: sources(data.tides.method, region.datum_source) });
      // The engine reports 5×/s; re-render only when something shown changed.
      const onSnap = (s: Snapshot) => setSnap((prev) => (prev && JSON.stringify(prev) === JSON.stringify(s) ? prev : s));
      // Let the loading screen paint before the engine's setup (one long task otherwise).
      await new Promise((r) => setTimeout(r, 0));
      if (cancelled || !sceneRef.current || !chartRef.current) { data.world.dispose(); return; }
      diag.step('Starting the renderer');
      const engine = new Engine(sceneRef.current, chartRef.current, {
        info: data.info, elev: data.world.elev, land: data.world.land, tides: data.tides, waves: { error: 'pending' },
        imagery: data.world.canvas, explore: { waveFactor: data.waveFactor },
      }, onSnap);
      engine.scene.datum = data.info.region.datums.navd88; // the quadtree's heights are NAVD88
      engineRef.current = engine;
      stream?.connect(engine.scene);
      const offReady = engine.every(100, () => { if (engine.scene.firstViewReady) { diag.firstView(); setViewReady(true); stream?.reveal(); offReady(); } });
      diag.step('Loading the view');
      registerProbes(engine, () => snapRef.current);
      sessionRef.current = attachWorld(engine, data.world, { tiles: (t) => { diag.tiles = t; setTiles(t); }, conditions:setConditions, place: (n) => setMeta((m) => (m ? { ...m, name: n } : m)), moved }, layerOnRef.current);
      sessionRef.current.deck.setVolumetric(volumeRef.current);
      sessionRef.current.layers.traffic.highlight = highlightRef.current;
      if (process.env.NODE_ENV !== 'production' || new URLSearchParams(location.search).has('debug')) Object.assign(window, { __tideline: engine, __tlStats: stats, __tlLoads: loads, __tlDeck: sessionRef.current.deck });
      // Everything below is optional and arrives after first paint.
      void refinePlace(engine, data.world, lat, lon, isCancelled).then((m) => {
        if (m && !cancelled) setMeta((prev) => (prev ? { ...prev, sources: sources(data.tides.method, m.datum_source) } : prev));
      });
      // Weather and swell partitions over time (Open-Meteo) for the start point.
      conditionsAt<{ marine: { hourly: MarineHourLike[] } | null; weather: { tz?: string; hourly: Parameters<Engine['setWeather']>[0] } | null }>(lat, lon)
        .then((c) => {
          if (cancelled) return;
          setConditions(c.weather ? '' : 'Forecast unavailable');
          if (c.marine) engine.setForecast(c.marine.hourly);
          if (c.weather) engine.setWeather(c.weather.hourly);
          // The place's time zone, inland too (the tide station lookup only runs near a coast).
          if (c.weather?.tz && c.weather.tz !== 'GMT') engine.setPlace({ time_zone: c.weather.tz });
        })
        .catch((err: Error) => {
          if (!cancelled) setConditions('Forecast unavailable');
          console.warn('forecast unavailable:',err.message);
        });
    })().catch((err: Error) => {
      console.error(err);
      if (!cancelled) stream?.reveal();
      if (!cancelled) setError(`Couldn't build this place: ${err.message}`);
    });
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
      sessionRef.current?.detach();
      sessionRef.current = null;
      window.removeEventListener('keydown', onKey);
      engineRef.current?.dispose();
      engineRef.current = null;
      diag.render = diag.work = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lon]);

  const engine = () => engineRef.current;
  const s = snap;
  const seaShown = drawerOpen && hereOpen && !!s?.coastal && !chromeHidden;
  useEffect(() => {
    const e = engineRef.current;
    if (!e) return;
    e.attachTideChart(seaShown ? tideRef.current : null);
    return () => e.attachTideChart(null);
  }, [seaShown, viewReady]);
  const playing = s?.mode === 'playing';
  const wave = s?.wave;
  const coastal = !!s?.coastal;
  const seaPresets = s ? [
    { label: 'Flat calm', apply: () => engine()?.setSim({ waves: { h: 0.4, period: 9, from: wave!.from } }) },
    { label: 'Big winter swell', apply: () => engine()?.setSim({ waves: { h: 6, period: 18, from: 290 } }) },
    { label: 'Storm surge', apply: () => engine()?.setSim({ surge: 1.5, waves: { h: 5, period: 11, from: 200 }, weather: { cloud: 1, rainMm: 8, windMs: 20, windFrom: 190, visKm: 4 } }) },
    { label: 'King tide', apply: () => engine()?.setSim({ tide: s.datums.mhhw + 0.45 }) },
  ] : [];
  const weatherPresets = [
    { label: 'Clear skies', apply: () => engine()?.setSimWeather({ cloud: 0, rainMm: 0, visKm: 40 }) },
    { label: 'Sea fog', apply: () => engine()?.setSimWeather({ cloud: 0.9, rainMm: 0, windMs: 2, visKm: 1.5 }) },
    { label: 'Storm', apply: () => engine()?.setSimWeather({ cloud: 1, rainMm: 8, windMs: 20, visKm: 4 }) },
  ];
  // While flying, only the mode switch and the flight instruments show.
  const chrome = !chromeHidden && !flying;
  const loading = !!tiles;
  /** Before the first view: World settings shows only Performance, above the loading screen. */
  const early = !viewReady && !error;

  return (
    <>
      <canvas id="scene" ref={sceneRef} aria-label="3D view of the world" />

      {!chromeHidden && (
        <div className="world-top">
          {!flying && <SearchBox near={() => ({ lat: posRef.current[0], lon: posRef.current[1] })} onPick={(p) => { setMeta((m) => (m ? { ...m, name: p.name } : m)); sessionRef.current?.flyTo(p.lat, p.lon, p.kind === 'place' ? 'town' : 'spot'); }} />}
          <div className="modes" role="group" aria-label="Mode">
            <button type="button" aria-pressed={!flying} title="Move around the world" onClick={() => flying && toggleFlight()}>Explore</button>
            <button type="button" aria-pressed={flying} title="Fly a small plane from here" onClick={() => !flying && toggleFlight()}>✈ Fly</button>
          </div>
        </div>
      )}

      {flying && sessionRef.current && <FlightHud plane={sessionRef.current.plane} />}

      <button type="button" className="chrome-toggle" aria-pressed={chromeHidden}
        aria-label={chromeHidden ? 'Show controls' : 'Hide controls'} title={chromeHidden ? 'Show controls' : 'Hide controls'}
        onClick={() => setChromeHidden((h) => !h)}>{chromeHidden ? '◱' : '◰'}</button>

      {/* While you move: only where you are (and what's still loading). Everything else is in World settings. */}
      {!chromeHidden && (
        <div className={`place-chip${flying ? ' flying' : ''}`}>
          <Compass engineRef={engineRef} flying={flying} label={headingRef} />
          <div className="place-text" aria-live="polite">
            <h1 className="sr-only">Tideline</h1>
            <span className="place">{meta?.name ?? 'Loading…'}</span>
            <span className="sub">
              <span ref={headingRef} className="compass-deg" />
              {inArea && <span className="built" title={`Built area: ${inArea.name}`}>Built</span>}
              {s?.simulated && <span className="badge sim">WHAT-IF</span>}
              {stream && conditions && !s?.simulated && <span className="loading">{conditions}</span>}
              {loading && <span className="loading" title="Loading map detail">{tiles}</span>}
            </span>
          </div>
          <TileBar text={tiles} />
        </div>
      )}
      {/* World settings stay reachable while flying (folded when you take off). */}
      {!chromeHidden && (
        <button type="button" className={`drawer-toggle${early ? ' early' : ''}`} aria-expanded={drawerOpen} aria-controls="world-settings"
          onClick={() => { if (early) setPerfOpen(true); setDrawerOpen((o) => !o); }}>{drawerOpen ? 'Close' : 'World settings'}</button>
      )}

      <aside id="world-settings" className={`drawer${drawerOpen && !chromeHidden ? ' open' : ''}${early ? ' early' : ''}`} aria-label="World settings" hidden={!drawerOpen || chromeHidden}>
        {s?.simulated && (
          <div className="whatif">
            <span>You&apos;ve changed this world.</span>
            <button type="button" className="primary" onClick={() => engine()?.resetSim()}>Back to live data</button>
          </div>
        )}

        {!early && (<>
        <details className="section" open={hereOpen} onToggle={(e) => setHereOpen(e.currentTarget.open)}>
          <summary>Here now</summary>
          <div className="section-body here">
            <p className="sky-line">{s ? `${s.weather.replace(/\s*\([^)]*\)/g, '')} · ${s.sunText}` : ''}</p>
            {coastal && s && (
              <>
                <canvas id="tide-chart" ref={tideRef} tabIndex={0} role="slider" aria-label="Tide curve: drag or use arrow keys to move through time"
                  aria-valuemin={s.start} aria-valuemax={s.end} aria-valuenow={s.t} aria-valuetext={s.when} />
                <dl className="readouts">
                  <div><dt>Tide</dt><dd>{s.tide}</dd><dd className="sub">{s.trend}</dd></div>
                  <div><dt>Waves</dt><dd>{s.waves}</dd><dd className="sub">{s.swells}</dd><dd className="sub">{s.buoy}</dd></div>
                  <div><dt>Runup</dt><dd>{s.runup}</dd><dd className="sub">{s.reach}</dd></div>
                </dl>
                {s.status.text && <p className="status" data-tone={s.status.tone}>{s.status.text}</p>}
                <ul className="legend" aria-label="Map key">
                  <li><i className="sw water" />Sea at this tide</li>
                  <li><i className="sw swash" />Wave runup</li>
                  <li><i className="sw cut" />Low but cut off from the sea</li>
                </ul>
              </>
            )}
          </div>
        </details>

        <details className="section" open={areasOpen} onToggle={(e) => setAreasOpen(e.currentTarget.open)}>
          <summary>Your areas</summary>
          <div className="section-body areas">
            <p className="fine">Build places you care about once and they load instantly, even offline. Everything else still streams. Saved in this browser only.</p>
            <div className="row">
              <select aria-label="Area size" value={areaSize} onChange={(e) => setAreaSize(Number(e.target.value))}>
                <option value={4}>4 × 4 km</option>
                <option value={8}>8 × 8 km</option>
                <option value={12}>12 × 12 km</option>
              </select>
              <button type="button" disabled={!viewReady} onClick={() => addArea({ name: metaName.current ?? 'This area', lat: posRef.current[0], lon: posRef.current[1] })}>Add this view</button>
            </div>
            <SearchBox near={() => ({ lat: posRef.current[0], lon: posRef.current[1] })} className="area-search" placeholder="Add a place: town, beach or lat,lon" label="Add a place to build"
              onPick={(p) => addArea({ name: p.detail === 'Coordinates' ? coordLabel(p.lat, p.lon) : p.name, lat: p.lat, lon: p.lon })} />
            {build && (
              <div className="area-build" role="status">
                <p>Building {build.name}… stop {build.stop} of {build.stops}</p>
                <progress max={build.stops} value={Math.max(0, build.stop - 1)} />
                <button type="button" onClick={() => { buildCancel.current = true; }}>Cancel</button>
              </div>
            )}
            {queue.length > 0 && (
              <>
                <h3 className="area-head">Queue</h3>
                <ul className="area-list">
                  {queue.map((j) => (
                    <li key={j.id} data-status={j.status}>
                      <span className="area-name">{j.name}
                        <small>{j.sizeKm} km · {j.status === 'building' ? 'building' : j.status === 'failed' ? `failed: ${j.error ?? ''}` : `waiting · about ${Math.ceil(buildSeconds(j.sizeKm) / 60)} min`}{j.replaces ? ' · rebuild' : ''}</small>
                      </span>
                      {j.status !== 'building' && <button type="button" aria-label={`Remove ${j.name} from the queue`} onClick={() => { removeJob(j.id); refreshAreas(); }}>Remove</button>}
                    </li>
                  ))}
                </ul>
                {!build && queue.some((j) => j.status === 'failed') && <button type="button" className="link" onClick={() => { retryFailed(); refreshAreas(); }}>Retry failed</button>}
                {!build && queue.some((j) => j.status === 'waiting') && (() => {
                  const w = queue.filter((j) => j.status === 'waiting');
                  return (
                    <button type="button" className="primary" disabled={!viewReady} onClick={startQueue}>
                      Build {w.length === 1 ? w[0].name : `${w.length} areas`} · about {Math.ceil(w.reduce((s, j) => s + buildSeconds(j.sizeKm), 0) / 60)} min
                    </button>
                  );
                })()}
                <p className="fine">The camera flies over each area while it builds; the page reloads between areas.</p>
              </>
            )}
            {buildMsg && <p className="fine" role="status">{buildMsg}</p>}
            {areas.length > 0 && (
              <>
                <h3 className="area-head">Built</h3>
                <ul className="area-list">
                  {areas.map((a) => (
                    <li key={a.id}>
                      <span className="area-name">{a.name}<small>{a.sizeKm} km · {mb(a.bytes)} · {new Date(a.builtAt).toLocaleDateString()}</small></span>
                      <button type="button" onClick={() => sessionRef.current?.goTo(a.lat, a.lon, 3500)}>Go</button>
                      <button type="button" title="Build it again with the newest map data" onClick={() => addArea(a, a.sizeKm, a.id)}>Rebuild</button>
                      <button type="button" aria-label={`Delete ${a.name}`} onClick={() => void deleteArea(a.id).then(() => { refreshAreas(); setInArea(areaAt(...posRef.current)); })}>Delete</button>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {storage && storage.used > 1e6 && <p className="fine">This site uses {mb(storage.used)} of {mb(storage.quota)} available.</p>}
          </div>
        </details>
        <details className="section">
          <summary>Sea</summary>
          <div className="section-body">
            <div className="presets">
              {seaPresets.map((p) => <button type="button" key={p.label} onClick={p.apply}>{p.label}</button>)}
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
            <label className="range" htmlFor="opt-shelter">
              Shelter from the open sea <span>{s ? `${Math.round(s.shelter * 100)}% reaches shore` : ''}</span>
            </label>
            <input type="range" id="opt-shelter" min="0.1" max="1" step="0.05" value={s?.shelter ?? 0.85}
              onChange={(e) => engine()?.setShelter(Number(e.target.value))} />
          </div>
        </details>

        <details className="section">
          <summary>Weather</summary>
          <div className="section-body">
            <div className="presets">
              {weatherPresets.map((p) => <button type="button" key={p.label} onClick={p.apply}>{p.label}</button>)}
            </div>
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
          </div>
        </details>

        <details className="section">
          <summary>Layers</summary>
          <div className="section-body">
            {LAYER_NAMES.map(([k, label, title]) => (
              <Fragment key={k}>
                <label className="check" title={title}>
                  <input type="checkbox" checked={layerOn[k]} onChange={() => toggleLayer(k)} /> {label}
                </label>
                {k === 'clouds' && layerOn.clouds && (
                  <label className="check sub" title="Fly through forecast clouds. Uses more GPU time.">
                    <input type="checkbox" checked={volume} onChange={(e) => {
                      volumeRef.current = e.target.checked;
                      setVolume(e.target.checked);
                      sessionRef.current?.deck.setVolumetric(e.target.checked);
                    }} /> Volumetric clouds (experimental)
                  </label>
                )}
                {k === 'roads' && layerOn.roads && s && <p className="check-note">{roadNote(s.t, engine()?.timeZone)}</p>}
                {k === 'traffic' && layerOn.traffic && (
                  <label className="check sub" title="Draw planes larger, each in a ring, so they're easy to spot">
                    <input type="checkbox" checked={highlight} onChange={toggleHighlight} /> Highlight planes
                  </label>
                )}
              </Fragment>
            ))}
            <label className="check">
              <input type="checkbox" checked={s?.layers.imagery ?? true} disabled={!s?.hasImagery}
                onChange={(e) => engine()?.setLayers({ imagery: e.target.checked })} /> Aerial imagery
            </label>
            {coastal && (
              <>
                <label className="check">
                  <input type="checkbox" checked={s?.layers.swash ?? true}
                    onChange={(e) => engine()?.setLayers({ swash: e.target.checked })} /> Wave runup
                </label>
                <label className="check" title="Breaking height along the waterline from refraction and shoaling; labels mark where waves focus">
                  <input type="checkbox" checked={s?.layers.focus ?? false}
                    onChange={(e) => engine()?.setLayers({ focus: e.target.checked })} /> Surf peaks
                </label>
              </>
            )}
          </div>
        </details>

        <details className="section">
          <summary>View</summary>
          <div className="section-body">
            <label className="range" htmlFor="opt-haze">Haze strength <span>{Math.round((s?.hazeStrength ?? 1) * 100)}%</span></label>
            <input type="range" id="opt-haze" min="0" max="2" step="0.05" value={s?.hazeStrength ?? 1}
              onChange={(e) => engine()?.setHazeStrength(Number(e.target.value))} />
            <label className="range" htmlFor="opt-exag">Vertical exaggeration <span>{s?.exag ?? 2}×{s?.exagAuto ? ' (auto)' : ''}</span>
              {s && !s.exagAuto && <button type="button" className="link" onClick={() => engine()?.setAutoExag()}>Auto</button>}</label>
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
            <label className="check">
              <input type="checkbox" checked={quadTerrain} onChange={(e) => { setQuadTerrain(e.target.checked); engine()?.scene.setQuadTerrain(e.target.checked); }} />
              New terrain engine (preview)
            </label>
            <p className="fine">{meta?.sources} Weather: Open-Meteo (CC BY 4.0). Sun and moon computed for this place and time.</p>
          </div>
        </details>

        <details className="section">
          <summary>Controls</summary>
          <div className="section-body controls-help">
            {touch ? (
              <p>One finger moves. Two fingers: pinch to zoom, twist to turn, slide up or down to tilt. Double-tap zooms in.</p>
            ) : (
              <dl>
                <div><dt>Drag</dt><dd>move (the ground follows the pointer)</dd></div>
                <div><dt>Right-drag or Shift-drag</dt><dd>turn and tilt</dd></div>
                <div><dt>Scroll or pinch</dt><dd>zoom toward the pointer</dd></div>
                <div><dt>Double-click</dt><dd>zoom in on a spot</dd></div>
                <div><dt><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or arrows</dt><dd>move (<kbd>Shift</kbd> faster)</dd></div>
                <div><dt><kbd>Q</kbd> <kbd>E</kbd></dt><dd>turn</dd></div>
                <div><dt><kbd>R</kbd> <kbd>F</kbd></dt><dd>tilt</dd></div>
                <div><dt><kbd>+</kbd> <kbd>−</kbd></dt><dd>zoom</dd></div>
                <div><dt><kbd>Space</kbd></dt><dd>play or pause time</dd></div>
              </dl>
            )}
          </div>
        </details>
        </>)}

        <details className="section" open={perfOpen || early} onToggle={(e) => { if (!early) setPerfOpen(e.currentTarget.open); }}>
          <summary>Performance</summary>
          {(perfOpen || early) && drawerOpen && !chromeHidden && <PerfPanel />}
        </details>
      </aside>

      <section className={`timeline${chrome ? '' : ' hidden'}`} aria-label="Time">
        <div className="when">
          <span id="when">{s?.when ?? '—'}</span>
          {s && (
            <span className="at-time">
              {overlays.tide && coastal && <span>Tide {s.tide} {s.trend.split(' · ')[0].toLowerCase()}</span>}
              {overlays.sun && <span>{s.sunText.split(' · ')[0]}</span>}
              {overlays.weather && <span>{s.weather.replace(/\s*\([^)]*\)/g, '').split(' · ').slice(0, 2).join(', ')}</span>}
            </span>
          )}
          {s && s.mode !== 'live'
            ? <button type="button" className="now" onClick={() => engine()?.goLive()} title="Back to the present">{s.rel === 'Now' ? 'Back to live' : `${s.rel} · Back to now`}</button>
            : <span className="rel">{s?.rel}</span>}
        </div>
        <canvas id="chart" ref={chartRef} tabIndex={0} role="slider" aria-label="Time"
          aria-valuemin={s?.start} aria-valuemax={s?.end} aria-valuenow={s?.t} aria-valuetext={s?.when}
          title="Drag through time: daylight, night, cloud and rain from the forecast" />
        <div className="buttons">
          <ShowMenu overlays={overlays} coastal={coastal} toggle={toggleOverlay} />
          <button type="button" className="icon" aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause (Space)' : 'Play (Space)'}
            aria-pressed={playing} onClick={() => engine()?.togglePlay()}>{playing ? '❚❚' : '▶'}</button>
          <select className="speed" aria-label="Playback speed" title="Playback speed (sim time per second)" value={speed}
            onChange={(e) => {
              const next = Number(e.target.value);
              setSpeed(next);
              try { localStorage.setItem('tl-speed', String(next)); } catch {}
              const en = engine();
              if (en) { en.setSpeed(next); if (en.mode !== 'playing') en.togglePlay(); }
            }}>
            {SPEEDS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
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

      <div className={`overlay${(stream || (s && viewReady)) && !error ? ' done' : ''}`}>
        <LoadProgress text={error ?? progress} done={!!(stream || (s && viewReady)) && !error} error={!!error} />
        {error && <a className="back" href={exploreHref(DEFAULT_SPOT.lat, DEFAULT_SPOT.lon, DEFAULT_SPOT.name)}>Go to {DEFAULT_SPOT.name} instead →</a>}
      </div>
    </>
  );
}
