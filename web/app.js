import { Scene, attachOrbit } from './scene.js';
import { TideChart } from './chart.js';
import { findOceanSeeds, flood } from './flood.js';
import { FT, stockdon, tideAt, tideTrend, wetSpans } from './physics.js';

const $ = (id) => document.getElementById(id);
const ft = (m, digits = 1) => `${(m / FT).toFixed(digits)} ft`;
const signedFt = (m) => `${m >= 0 ? '+' : '−'}${Math.abs(m / FT).toFixed(1)} ft`;
const MAX_SWASH_M = 90; // runup travels at most this far inland from the waterline

async function getJSON(url) {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || body.error || `${url} failed (${res.status})`);
  return body;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

async function main() {
  const [info, terrainBuf, tides, waves] = await Promise.all([
    getJSON('/api/region'),
    fetch('/api/terrain.f32').then((r) => {
      if (!r.ok) throw new Error('Terrain download failed');
      return r.arrayBuffer();
    }),
    getJSON('/api/tides'),
    getJSON('/api/waves').catch((err) => ({ error: err.message })),
  ]);
  const { region, terrain } = info;
  const tz = region.time_zone;
  const datums = region.datums;
  const elev = new Float32Array(terrainBuf);
  const { width, height } = terrain;
  const extent = [terrain.cell_m[0] * (width - 1), terrain.cell_m[1] * (height - 1)];
  const cellM = Math.min(...terrain.cell_m);

  $('place').textContent = region.name;
  $('demo-badge').hidden = !info.demo;
  document.title = `Tideline · ${region.name}`;
  $('sources').textContent =
    `Elevation: ${terrain.sources.join('; ')}. Tides: ${tides.method}, station ${tides.station}. ` +
    `Datums: ${region.datum_source}.` + (terrain.imagery ? ' Imagery: USGS NAIP.' : '');

  const scene = new Scene($('scene'), { elev, width, height, extent });
  scene.mhhw = datums.mhhw;
  const [tx, tz_] = Scene.lonLatToWorld(region.bbox, extent, ...region.camera.target);
  Object.assign(scene.camera, {
    target: [tx, 0, tz_],
    yaw: (-region.camera.heading * Math.PI) / 180,
    pitch: (region.camera.pitch * Math.PI) / 180,
    distance: region.camera.distance,
  });
  if (terrain.imagery) loadImage('/api/imagery.jpg').then((img) => scene.setImagery(img)).catch(() => {});

  const seeds = findOceanSeeds(elev, width, height);
  const scratch = {};
  const mask = new Uint8Array(width * height * 2);

  // --- state ---
  const state = {
    t: Date.now() / 1000,
    mode: 'live',
    speed: 3600,
    hs: waves.hs ?? 2,
    period: waves.period ?? 12,
    shelter: waves.shelter ?? region.shelter,
    slope: waves.beach_slope ?? region.beach_slope,
    runup: 0,
    level: 0,
    floodedLevel: NaN,
    floodedRunup: NaN,
    lastFlood: 0,
  };

  const chart = new TideChart($('chart'), {
    timeZone: tz,
    onScrub(t) {
      state.t = t;
      state.mode = 'paused';
      syncButtons();
    },
  });
  chart.setData(tides, datums);

  const clock = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const hm = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
  const dayHm = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' });

  function recomputeRunup() {
    state.runup = stockdon(state.hs * state.shelter, state.period, state.slope).r2;
    $('v-hs').textContent = `${state.hs.toFixed(1)} m · ${(state.hs / FT).toFixed(0)} ft`;
    $('v-period').textContent = `${state.period} s`;
    $('v-shelter').textContent = `${Math.round(state.shelter * 100)}% reaches shore`;
    $('opt-hs').value = state.hs;
    $('opt-period').value = state.period;
    $('opt-shelter').value = state.shelter;
  }

  function syncButtons() {
    $('btn-play').textContent = state.mode === 'playing' ? 'Pause' : 'Play';
    $('btn-play').setAttribute('aria-pressed', String(state.mode === 'playing'));
    $('btn-now').disabled = state.mode === 'live';
  }

  function updateFlood(force = false) {
    const now = performance.now();
    const moved = Math.abs(state.level - state.floodedLevel) > 0.004 || state.runup !== state.floodedRunup;
    if (!force && (!moved || now - state.lastFlood < 45)) return;
    flood(elev, width, height, seeds, state.level, scene.showSwash ? state.runup : 0, Math.ceil(MAX_SWASH_M / cellM), mask, scratch);
    scene.setMask(mask);
    state.floodedLevel = state.level;
    state.floodedRunup = state.runup;
    state.lastFlood = now;
  }

  let lastHud = 0;
  function updateHud(force = false) {
    const now = performance.now();
    if (!force && now - lastHud < 200) return;
    lastHud = now;
    const t = state.t;
    $('when').textContent = clock.format(new Date(t * 1000));
    const diffH = (t - Date.now() / 1000) / 3600;
    $('rel').textContent = state.mode === 'live' ? 'Live' : Math.abs(diffH) < 0.1 ? 'Now' : `${diffH > 0 ? 'in' : ''} ${Math.abs(diffH).toFixed(1)} h${diffH < 0 ? ' ago' : ''}`.trim();
    $('r-tide').textContent = ft(state.level);
    const trend = tideTrend(tides.turns, t);
    $('r-trend').textContent = trend
      ? `${trend.rising ? 'Rising' : 'Falling'} · ${trend.next.kind === 'H' ? 'high' : 'low'} ${ft(trend.next.h)} at ${hm.format(new Date(trend.next.t * 1000))}`
      : '';
    if (waves.error) {
      $('r-waves').textContent = `${state.hs.toFixed(1)} m`;
      $('r-buoy').textContent = 'Buoy offline · manual';
    } else {
      $('r-waves').textContent = `${state.hs.toFixed(1)} m`;
      const age = Math.round((Date.now() / 1000 - waves.observed) / 60);
      const manual = state.hs !== waves.hs || state.period !== waves.period;
      $('r-buoy').textContent = manual
        ? `${state.period} s · manual`
        : `${state.period} s${waves.direction != null ? ` from ${Math.round(waves.direction)}°` : ''} · buoy ${waves.buoy}, ${age < 90 ? `${age} min` : `${Math.round(age / 60)} h`} ago`;
    }
    $('r-runup').textContent = signedFt(state.runup);
    $('r-reach').textContent = `Water reaches ${ft(state.level + state.runup)}`;
    const status = $('status');
    if (state.level < 0) {
      status.dataset.tone = 'low';
      status.textContent = 'Minus tide: reefs and tidepools below the low-water line are exposed.';
    } else if (state.level + state.runup > datums.mhhw + 0.6) {
      status.dataset.tone = 'high';
      status.textContent = 'Waves are running well above the usual high-tide line. Watch the cliff bases.';
    } else if (state.level > datums.mhhw) {
      status.dataset.tone = 'high';
      status.textContent = 'Above the average higher high tide.';
    } else {
      status.dataset.tone = '';
      status.textContent = trend?.rising ? 'Tide coming in.' : 'Tide going out.';
    }
  }

  // --- probe ---
  let probeCell = null;
  let lastProbe = 0;
  function showProbe(x, y) {
    const hit = scene.pick(x, y);
    const box = $('probe');
    if (!hit) {
      box.hidden = true;
      probeCell = null;
      return;
    }
    probeCell = hit.cell;
    box.hidden = false;
    const left = Math.min(window.innerWidth - 262, Math.max(12, x + 12));
    const top = Math.min(window.innerHeight - 160, Math.max(12, y - 20));
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    renderProbe();
  }
  function renderProbe() {
    if (probeCell === null) return;
    const e = elev[probeCell];
    $('probe-elev').textContent = `${ft(e)} · ${e.toFixed(2)} m`;
    const water = mask[probeCell * 2] > 0;
    const swash = mask[probeCell * 2 + 1] > 0;
    let stateText;
    if (water) stateText = `Under ${ft(state.level - e)} of water`;
    else if (swash) stateText = 'In the wave runup zone';
    else if (e < state.level) stateText = 'Below sea level but cut off from the sea';
    else stateText = `Dry, ${ft(e - state.level)} above the water`;
    $('probe-state').textContent = stateText;
    const day = tides.curve.filter((p) => p.t >= state.t && p.t <= state.t + 24 * 3600);
    const spans = wetSpans(day, e);
    const reach = wetSpans(day, e, state.runup);
    const fmtSpan = ([a, b]) => `${dayHm.format(new Date(a * 1000))}–${hm.format(new Date(b * 1000))}`;
    let text;
    if (e < -0.5) text = 'Always under water.';
    else if (spans.length) text = `Next 24 h, tide covers it: ${spans.slice(0, 2).map(fmtSpan).join(', ')}.`;
    else if (reach.length && state.runup > 0) text = `Tide stays below it, but waves reach it: ${reach.slice(0, 2).map(fmtSpan).join(', ')}.`;
    else text = 'Stays dry for the next 24 h at these waves.';
    $('probe-spans').textContent = text;
  }
  $('scene').addEventListener('tap', (e) => showProbe(e.detail.x, e.detail.y));
  $('probe-close').addEventListener('click', () => {
    $('probe').hidden = true;
    probeCell = null;
  });

  // --- controls ---
  $('btn-play').addEventListener('click', () => {
    state.mode = state.mode === 'playing' ? 'paused' : 'playing';
    syncButtons();
  });
  $('btn-now').addEventListener('click', () => {
    state.mode = 'live';
    state.t = Date.now() / 1000;
    syncButtons();
  });
  $('speed').addEventListener('change', (e) => (state.speed = Number(e.target.value)));
  $('opt-imagery').addEventListener('change', (e) => (scene.useImagery = e.target.checked));
  $('opt-imagery').disabled = !terrain.imagery;
  $('opt-tidal').addEventListener('change', (e) => (scene.showIntertidal = e.target.checked));
  $('opt-swash').addEventListener('change', (e) => {
    scene.showSwash = e.target.checked;
    updateFlood(true);
  });
  $('opt-exag').addEventListener('input', (e) => {
    scene.exag = Number(e.target.value);
    $('v-exag').textContent = `${scene.exag}×`;
  });
  $('v-exag').textContent = `${scene.exag}×`;
  for (const [id, key] of [['opt-hs', 'hs'], ['opt-period', 'period'], ['opt-shelter', 'shelter']]) {
    $(id).addEventListener('input', (e) => {
      state[key] = Number(e.target.value);
      recomputeRunup();
      updateHud(true);
    });
  }
  $('opt-reset').addEventListener('click', () => {
    if (!waves.error) {
      state.hs = waves.hs;
      state.period = waves.period;
    }
    state.shelter = waves.shelter ?? region.shelter;
    recomputeRunup();
    updateHud(true);
  });
  $('opt-reset').disabled = Boolean(waves.error);
  window.addEventListener('keydown', (e) => {
    if (e.target.closest('input, select, textarea')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      $('btn-play').click();
    }
  });
  if (window.innerWidth > 720) $('settings').open = true;

  attachOrbit(scene, () => {});
  recomputeRunup();
  syncButtons();

  // --- frame loop ---
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let prev = performance.now();
  function frame(nowMs) {
    const dt = (nowMs - prev) / 1000;
    prev = nowMs;
    if (state.mode === 'live') state.t = Date.now() / 1000;
    else if (state.mode === 'playing') {
      state.t += dt * state.speed;
      if (state.t > tides.end) state.t = tides.start;
    }
    state.t = Math.min(tides.end, Math.max(tides.start, state.t));
    state.level = tideAt(tides.curve, state.t);
    scene.level = state.level;
    scene.runup = state.runup;
    // Uprush is quick, backwash slower: an asymmetric cycle at the wave period.
    const wall = nowMs / 1000;
    const phase = (wall / Math.max(state.period, 4)) % 1;
    const shape = phase < 0.3 ? Math.sin((phase / 0.3) * (Math.PI / 2)) : Math.cos(((phase - 0.3) / 0.7) * (Math.PI / 2));
    scene.swashReach = reduceMotion ? 0.8 : 0.3 + 0.7 * shape;
    const g = scene.elevationAtWorld(scene.camera.target[0], scene.camera.target[2]);
    scene.camera.target[1] = Math.max(g ?? 0, state.level) * scene.exag;

    updateFlood();
    scene.render(reduceMotion ? 0 : wall);
    chart.t = state.t;
    chart.now = Date.now() / 1000;
    chart.runup = scene.showSwash ? state.runup : 0;
    chart.draw();
    updateHud();
    if (probeCell !== null && nowMs - lastProbe > 400) {
      lastProbe = nowMs;
      renderProbe();
    }
    requestAnimationFrame(frame);
  }
  updateFlood(true);
  requestAnimationFrame(frame);
  $('overlay').classList.add('done');
}

main().catch((err) => {
  console.error(err);
  $('overlay-text').textContent = `Tideline could not start: ${err.message}`;
});
