'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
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
import { Aircraft, POWERS, type FlightState } from '@/sim/aircraft';
import { Traffic } from '@/sim/traffic';
import { Cars } from '@/sim/cars';
import { demand, localTime } from '@/data/roadDemand';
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

async function getJSON<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || body.error || `${url} failed (${res.status})`);
  return body as T;
}

/** /api/scene: the nearest tide station's datums, buoys and time zone. */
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
  const [tides, fine] = await Promise.all([tidesAt(lat, lon), small ? false : hasWebGpu(), world.sketch()]);
  const datums = estimateDatums(tides.window);
  world.start(datums.navd88, !Scene.quadWanted()); // the quadtree's tiles give the heights instead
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
    terrain: { width: world.W, height: world.H, cell_m: cell, sources: ['NOAA NCEI DEM mosaic'], imagery: true },
    demo: false,
  };
  // With WebGPU bakes, refraction is solved on a 2× finer grid (desktop).
  return { info, tides: tides.window, world, waveFactor: small ? 2 : fine && !location.search.includes('coarse') ? 2 : 4 };
}

/** After first paint, near a coast: the tide station's datums, time zone and
 *  buoys, then the latest buoy reading. Inland there is nothing to fetch. */
async function refinePlace(engine: Engine, world: World, lat: number, lon: number, isCancelled: () => boolean) {
  if (!engine.coastal) return null;
  const m = await getJSON<SceneManifest>(`/api/scene?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`).catch(() => null);
  if (!m || isCancelled()) return null;
  world.setDatum(m.datums.navd88);
  engine.scene.datum = m.datums.navd88;
  engine.setPlace({ time_zone: m.time_zone, datums: m.datums, datum_source: m.datum_source, buoys: m.buoys });
  if (m.buoys.length) {
    // Live swell and wind; refreshed while the place is open (buoys report every 30–60 min).
    const pull = () => getJSON<WavesPayload>(`/api/waves?buoys=${m.buoys.join(',')}&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`)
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
function Compass({ engineRef, flying }: { engineRef: { current: Engine | null }; flying: boolean }) {
  const card = useRef<SVGGElement>(null);
  const label = useRef<HTMLSpanElement>(null);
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
  }, [engineRef]);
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
      <span ref={label} className="compass-deg" />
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
  const when = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(t * 1000));
  const SPEED = { light: 'flowing', moderate: 'slowing', heavy: 'slow', jammed: 'stop-and-go' } as const;
  const say = (cls: 'motorway' | 'primary') => { const d = demand(cls, hour, day); return d.volume === 'almost none' ? 'almost empty' : `${d.volume}, ${SPEED[d.level]}`; };
  return `Typical for ${when}: freeways ${say('motorway')}; main roads ${say('primary')}`;
}
/** What the UI drives in a running world: its layers, the aircraft and camera flights. */
type Session = {
  layers: Record<LayerKey, { enabled: boolean }> & { traffic: Traffic };
  plane: Aircraft;
  /** Glide the camera to a place (cancels any flight in progress). */
  flyTo(lat: number, lon: number, kind: string): void;
  stopFlight(): void;
  detach(): void;
};

/** Keeps the tile window centred on the camera, streams tiles into the
 *  engine and wires up the world's layers. Everything periodic runs from the
 *  engine's frame loop (Engine.every / addFrameHook), not from timers. */
function attachWorld(engine: Engine, world: World, on: {
  tiles: (s: string) => void;
  place: (name: string) => void;
  /** Where the camera looks now, every couple of seconds. */
  moved: (lat: number, lon: number) => void;
}, layerOn: Record<LayerKey, boolean>): Session {
  const scene = engine.scene, rig = scene.rig;
  const flyCam = (lat: number, lon: number, kind: string) => rig.start(flyTo(scene, lon, lat, FRAME_M[kind] ?? 3500));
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
  // Grabbing the view stops a fly-to.
  const stopFlight = () => rig.cancelMove();
  scene.canvas.addEventListener('pointerdown', stopFlight);
  scene.canvas.addEventListener('wheel', stopFlight, { passive: true });
  if (process.env.NODE_ENV !== 'production' || new URLSearchParams(location.search).has('debug')) Object.assign(window, { __world: world, __closeup: closeup, __traffic: traffic, __roads: roads });

  // What's still loading, for the HUD ('' once everything is in): the
  // quadtree's wanted tiles, or the window's nine.
  function progress() {
    const q = scene.quadTerrain;
    if (q) return q.pending ? `${q.pending} tiles` : '';
    const n = world.loadedCount();
    return n === 9 ? '' : `${n}/9 tiles`;
  }
  // Tile arrivals: gathered, then handed to the engine at most every 350 ms.
  let pending = { elev: false, image: false };
  const flush = () => {
    if (!pending.elev && !pending.image) return;
    if (pending.elev) engine.terrainChanged();
    if (pending.image) engine.imageryChanged();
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
    const q = scene.quadTerrain;
    if (q === heightsFrom) return;
    heightsFrom = q;
    world.setSource(q && { ready: (b) => q.simReady(b), want: (b) => q.setSimArea(b), sample: (b, w, h) => q.sampleHeights(b, w, h) });
  };
  linkHeights();
  offs.push(engine.every(1000, () => {
    linkHeights();
    if (heightsFrom) on.tiles(progress());
    // High up, the window stays put and the simulation isn't shown: don't
    // hold its tiles. Coming back down, it asks for them again.
    if (heightsFrom && scene.camera.distance > Scene.STREAM_MAX) { scene.quadTerrain?.setSimArea([]); return; }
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
    engine.imageryChanged();
    on.tiles(progress());
  }));
  // Tide and forecast follow the camera: re-blend stations every few hundred
  // metres, refetch the wave/weather forecast every ~8 km.
  const geo = () => {
    const t = scene.camera.target, ext = scene.extent, [w, s, e, n] = world.bbox();
    return { lat: n - (t[2] / ext[1]) * (n - s), lon: w + (t[0] / ext[0]) * (e - w) };
  };
  let lastTide = geo(), lastFc = geo();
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
      getJSON<{ marine: { hourly: MarineHourLike[] } | null; weather: { hourly: Parameters<Engine['setWeather']>[0] } | null }>(`/api/conditions?lat=${p.lat.toFixed(4)}&lon=${p.lon.toFixed(4)}`)
        .then((c) => {
          if (c.marine) engine.setForecast(c.marine.hourly);
          if (c.weather) engine.setWeather(c.weather.hourly);
        })
        .catch(() => {});
    }
  }));
  offs.push(engine.every(2000, () => {
    const far = scene.farField;
    if (!far) return;
    const [lon, lat] = far.lonLat(scene.camera.target[0], scene.camera.target[2]);
    if (Number.isFinite(lat) && Number.isFinite(lon)) on.moved(lat, lon);
  }));
  // W A S D: glide the camera target along the view (in the frame loop).
  const keys = new Set<string>();
  offs.push(engine.addFrameHook((dt) => {
    if (!keys.size) return;
    if (scene.flying) { keys.clear(); return; } // the aircraft has the keys
    const cam = scene.camera;
    const f = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
    const r = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    if (!f && !r) return;
    const v = cam.distance * 0.45 * Math.min(0.05, dt) * (keys.has('ShiftLeft') ? 3 : 1);
    cam.target[0] += (Math.cos(cam.yaw) * r - Math.sin(cam.yaw) * f) * v;
    cam.target[2] += (-Math.sin(cam.yaw) * r - Math.cos(cam.yaw) * f) * v;
  }));
  const down = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    if (scene.flying) return;
    if (!['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft'].includes(e.code)) return;
    rig.cancelMove();
    keys.add(e.code);
  };
  const up = (e: KeyboardEvent) => keys.delete(e.code);
  const blur = () => keys.clear();
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  window.addEventListener('blur', blur);
  const detach = () => {
    for (const off of offs) off();
    window.removeEventListener('keydown', down);
    window.removeEventListener('keyup', up);
    window.removeEventListener('blur', blur);
    stopFlight();
    scene.canvas.removeEventListener('pointerdown', stopFlight);
    scene.canvas.removeEventListener('wheel', stopFlight);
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
  return { layers, plane, flyTo: flyCam, stopFlight, detach };
}

/** Instruments, controls help and a touch stick while flying. */
function FlightHud({ f, plane }: { f: FlightState; plane: Aircraft }) {
  const stick = useRef<HTMLDivElement>(null);
  const [knob, setKnob] = useState<[number, number]>([0, 0]);
  const move = (e: React.PointerEvent) => {
    const r = stick.current!.getBoundingClientRect();
    const x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
    const y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
    setKnob([x, y]);
    plane.stick = { pitch: y, roll: x, yaw: 0 }; // pull back (down) = nose up
  };
  const release = () => { setKnob([0, 0]); plane.stick = { pitch: 0, roll: 0, yaw: 0 }; };
  const thr = (d: number) => { plane.throttle = Math.max(0, Math.min(1, plane.throttle + d)); };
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
          <button type="button" aria-label="Less power" onClick={() => plane.setPower(f.power - 1)}>−</button>
          <span>{POWERS[f.power]}×</span>
          <button type="button" aria-label="More power" onClick={() => plane.setPower(f.power + 1)}>+</button>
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

/** The 3D world, opened at a point: explore it, change it, fly through it. */
export default function Viewer({ lat, lon, name }: { lat: number; lon: number; name?: string }) {
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  /** The loading screen stays until the terrain has a first view (Scene.firstViewReady). */
  const [viewReady, setViewReady] = useState(false);
  const [meta, setMeta] = useState<{ name: string; sources: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState('Loading…');
  /** The World settings drawer (sea, weather, layers, view). */
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Quadtree terrain preview: read after mount (the URL / storage aren't there on the server).
  const [quadTerrain, setQuadTerrain] = useState(false);
  useEffect(() => setQuadTerrain(Scene.quadWanted()), []);
  const [tiles, setTiles] = useState<string | null>(null);
  const [touch, setTouch] = useState(false);
  // Phones: details, the tide chart and the panels start folded so the scene
  // stays visible; the eye button hides all of it.
  const [hudOpen, setHudOpen] = useState(true);
  const [chartOpen, setChartOpen] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [layerOn, setLayerOn] = useState<Record<LayerKey, boolean>>({ labels: true, clouds: true, detail: true, traffic: true, roads: true });
  const layerOnRef = useRef(layerOn);
  layerOnRef.current = layerOn;
  const [flight, setFlight] = useState<FlightState | null>(null);
  const toggleFlight = () => {
    const ses = sessionRef.current;
    if (!ses) return;
    const p = ses.plane;
    if (p.active) { p.stop(); setFlight(null); }
    else { ses.stopFlight(); p.start(); setFlight(p.state()); setDrawerOpen(false); }
  };
  useEffect(() => {
    if (!flight) return;
    const id = window.setInterval(() => { const p = sessionRef.current?.plane; if (p?.active) setFlight(p.state()); }, 120);
    const esc = (e: KeyboardEvent) => {
      const p = sessionRef.current?.plane;
      if (e.code === 'Escape' && p?.active) { p.stop(); setFlight(null); }
    };
    window.addEventListener('keydown', esc);
    return () => { window.clearInterval(id); window.removeEventListener('keydown', esc); };
  }, [flight !== null]); // eslint-disable-line react-hooks/exhaustive-deps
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
  const moved = (lat: number, lon: number) => {
    const href = exploreHref(lat, lon, metaName.current);
    if (href === lastHref.current) return;
    lastHref.current = href;
    window.history.replaceState(window.history.state, '', href);
    document.cookie = lastSpotCookie(lat, lon, metaName.current);
  };

  useEffect(() => {
    let cancelled = false;
    const isCancelled = () => cancelled;
    (async () => {
      const data = await loadWorld(lat, lon, name, setProgress);
      if (cancelled || !sceneRef.current || !chartRef.current) return;
      const { region, terrain } = data.info;
      const sources = (tides: string, datums: string) =>
        `Elevation: ${terrain.sources.join('; ')}, AWS Terrain Tiles. Imagery: USGS NAIP and USGS imagery. Tides: ${tides}. Datums: ${datums}.`;
      setMeta({ name: region.name, sources: sources(data.tides.method, region.datum_source) });
      // The engine reports 5×/s; re-render only when something shown changed.
      const onSnap = (s: Snapshot) => setSnap((prev) => (prev && JSON.stringify(prev) === JSON.stringify(s) ? prev : s));
      // Let the loading screen paint before the engine's setup (one long task otherwise).
      await new Promise((r) => setTimeout(r, 0));
      if (cancelled || !sceneRef.current || !chartRef.current) return;
      const engine = new Engine(sceneRef.current, chartRef.current, {
        info: data.info, elev: data.world.elev, land: data.world.land, tides: data.tides, waves: { error: 'pending' },
        imagery: data.world.canvas, explore: { waveFactor: data.waveFactor },
      }, onSnap);
      engine.scene.datum = data.info.region.datums.navd88; // the quadtree's heights are NAVD88
      engineRef.current = engine;
      const offReady = engine.every(100, () => { if (engine.scene.firstViewReady) { setViewReady(true); offReady(); } });
      sessionRef.current = attachWorld(engine, data.world, { tiles: setTiles, place: (n) => setMeta((m) => (m ? { ...m, name: n } : m)), moved }, layerOnRef.current);
      sessionRef.current.layers.traffic.highlight = highlightRef.current;
      if (process.env.NODE_ENV !== 'production' || new URLSearchParams(location.search).has('debug')) Object.assign(window, { __tideline: engine, __tlStats: stats, __tlLoads: loads });
      // Everything below is optional and arrives after first paint.
      void refinePlace(engine, data.world, lat, lon, isCancelled).then((m) => {
        if (m && !cancelled) setMeta((prev) => (prev ? { ...prev, sources: sources(data.tides.method, m.datum_source) } : prev));
      });
      // Weather and swell partitions over time (Open-Meteo) for the start point.
      getJSON<{ marine: { hourly: MarineHourLike[] } | null; weather: { tz?: string; hourly: Parameters<Engine['setWeather']>[0] } | null }>(`/api/conditions?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`)
        .then((c) => {
          if (cancelled) return;
          if (c.marine) engine.setForecast(c.marine.hourly);
          if (c.weather) engine.setWeather(c.weather.hourly);
          // The place's time zone, inland too (the tide station lookup only runs near a coast).
          if (c.weather?.tz && c.weather.tz !== 'GMT') engine.setPlace({ time_zone: c.weather.tz });
        })
        .catch((err: Error) => console.warn('forecast unavailable:', err.message));
    })().catch((err: Error) => {
      console.error(err);
      if (!cancelled) setError(`Couldn't build this place: ${err.message}`);
    });
    // Phones start with the details folded; the tide chart opens on request.
    setHudOpen(window.innerWidth > 720);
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
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lon]);

  const engine = () => engineRef.current;
  const s = snap;
  const playing = s?.mode === 'playing';
  const wave = s?.wave;
  const coastal = !!s?.coastal;
  const flying = flight !== null;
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

  return (
    <>
      <canvas id="scene" ref={sceneRef} aria-label="3D view of the world" />

      {!chromeHidden && (
        <div className="world-top">
          {!flying && <SearchBox onPick={(p) => { setMeta((m) => (m ? { ...m, name: p.name } : m)); sessionRef.current?.flyTo(p.lat, p.lon, p.kind === 'place' ? 'town' : 'spot'); }} />}
          <div className="modes" role="group" aria-label="Mode">
            <button type="button" aria-pressed={!flying} title="Move around the world" onClick={() => flying && toggleFlight()}>Explore</button>
            <button type="button" aria-pressed={flying} title="Fly a small plane from here" onClick={() => !flying && toggleFlight()}>✈ Fly</button>
          </div>
        </div>
      )}

      {flight && sessionRef.current && <FlightHud f={flight} plane={sessionRef.current.plane} />}

      <button type="button" className="chrome-toggle" aria-pressed={chromeHidden}
        aria-label={chromeHidden ? 'Show controls' : 'Hide controls'} title={chromeHidden ? 'Show controls' : 'Hide controls'}
        onClick={() => setChromeHidden((h) => !h)}>{chromeHidden ? '◱' : '◰'}</button>

      <header className={`hud${hudOpen ? '' : ' folded'}${chrome ? '' : ' hidden'}`} aria-live="polite">
        <div className="brand">
          <h1>Tideline</h1>
          <span className="place">{meta?.name ?? 'Loading…'}</span>
          {s?.simulated && <span className="badge sim">WHAT-IF</span>}
          <button type="button" className="fold" aria-expanded={hudOpen} aria-label={hudOpen ? 'Fewer details' : 'More details'}
            onClick={() => setHudOpen((o) => !o)}>{hudOpen ? '−' : '+'}</button>
        </div>
        <p className="sky-line">{s ? `${s.weather} · ${s.sunText}` : ''}</p>
        {/* The sea readouts only where there is a tide to read. */}
        {coastal && s && (
          <dl className="readouts">
            <div><dt>Tide</dt><dd>{s.tide}</dd><dd className="sub">{s.trend}</dd></div>
            <div><dt>Waves</dt><dd>{s.waves}</dd><dd className="sub">{s.swells}</dd><dd className="sub">{s.buoy}</dd></div>
            <div><dt>Runup</dt><dd>{s.runup}</dd><dd className="sub">{s.reach}</dd></div>
          </dl>
        )}
        {s?.status.text && <p className="status" data-tone={s.status.tone}>{s.status.text}</p>}
        {coastal && (
          <ul className="legend" aria-label="Map key">
            <li><i className="sw water" />Sea at this tide</li>
            <li><i className="sw swash" />Wave runup</li>
            <li><i className="sw tidal" />Exposed intertidal</li>
            <li><i className="sw cut" />Low but cut off from the sea</li>
          </ul>
        )}
        <p className="explore-line">
          {loading && <>Loading detail · {tiles} · </>}
          {touch ? 'Drag to move · two fingers to turn and tilt' : <>Drag or <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> to move · right-drag to turn</>}
        </p>
      </header>

      {!chromeHidden && <Compass engineRef={engineRef} flying={flying} />}
      {chrome && (
        <button type="button" className="drawer-toggle" aria-expanded={drawerOpen} aria-controls="world-settings"
          onClick={() => setDrawerOpen((o) => !o)}>{drawerOpen ? 'Close' : 'World settings'}</button>
      )}

      <aside id="world-settings" className={`drawer${drawerOpen && chrome ? ' open' : ''}`} aria-label="World settings" hidden={!drawerOpen || !chrome}>
        {s?.simulated && (
          <div className="whatif">
            <span>You&apos;ve changed this world.</span>
            <button type="button" className="primary" onClick={() => engine()?.resetSim()}>Back to live data</button>
          </div>
        )}

        <details className="section" open={coastal}>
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

        <details className="section" open={!coastal}>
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
              </>
            )}
          </div>
        </details>

        <details className="section">
          <summary>View</summary>
          <div className="section-body">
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
      </aside>

      <section className={`timeline${chartOpen && coastal ? '' : ' folded'}${chrome ? '' : ' hidden'}`} aria-label="Time">
        <div className="timebar">
          <div className="when"><span id="when">{s?.when ?? '—'}</span><span className="rel">{s?.rel}</span></div>
          <input type="range" className="time-slider" aria-label="Time" min={s?.start ?? 0} max={s?.end ?? 1} step={600}
            value={s?.t ?? 0} onChange={(e) => engine()?.setTime(Number(e.target.value))} />
          <div className="buttons">
            <button type="button" disabled={!s || s.mode === 'live'} onClick={() => engine()?.goLive()}>Now</button>
            <button type="button" aria-pressed={playing} onClick={() => engine()?.togglePlay()}>{playing ? 'Pause' : 'Play'}</button>
            <select aria-label="Playback speed" defaultValue={3600} onChange={(e) => engine()?.setSpeed(Number(e.target.value))}>
              {SPEEDS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            {coastal && (
              <button type="button" className="chart-toggle" aria-expanded={chartOpen}
                onClick={() => { setChartOpen((o) => !o); requestAnimationFrame(() => window.dispatchEvent(new Event('resize'))); }}>
                {chartOpen ? 'Hide tides' : 'Tides'}
              </button>
            )}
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

      <div className={`overlay${s && viewReady ? ' done' : ''}`}>
        <p>{error ?? progress}</p>
        {error && <a className="back" href={exploreHref(DEFAULT_SPOT.lat, DEFAULT_SPOT.lon, DEFAULT_SPOT.name)}>Go to {DEFAULT_SPOT.name} instead →</a>}
      </div>
    </>
  );
}
