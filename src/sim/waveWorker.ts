// Bakes refraction fields, terrain lighting and the flood mask off the main
// thread. Messages:
//   in  {type:'grid', grid}                         on load and terrain change
//   in  {type:'bake', id, level, swells}            swells: (null | {period, from})[]
//   out {kind:'waves', id, fields: (Float32Array | null)[], gpu, ms}   gpu: baked with WebGPU
//   in  {type:'terrain', ver, elev, patch, map, core, guardBelow, width, height, mhhw, cell, waveFactor}   keeps a copy of the heights;
//                                                   after the first, also re-derives the wave grid
//   in  {type:'rise', seaBelow, mhhw, guardBelow}    re-derives seeds and the high-tide reach (sea level what-if)
//   in  {type:'flood', id, ver, level, runup, maxSwash}
//   out {kind:'flood', id, ver, level, runup, mask, shore}
//   in  {type:'focus', id, level, swells: ({h, period} | null)[]}   uses the last baked fields
//   out {kind:'focus', id, focus | null}      also sets the local runup used by later floods
//   in  {type:'light', id, width, height, cell, exag, sun, elev?}   elev defaults to the kept copy
//   out {kind:'light', id, map}
import { FloodCells } from './lakeCells';
import { applyHeights } from './textureEdits';
import { findOceanSeeds, flood, markIntertidal, reachMask, type FloodGuard, type FloodScratch, type RunupField } from './flood';
import { runupField, surfFocus, type FocusSwell } from './focus';
import { bakeLight } from './lighting';
import { bakeWaveField, downsample, type WaveGrid } from './waves';
import { GpuBaker } from './gpu/gpuBaker';

// WebGPU bake when the browser has it (about 4× faster), CPU otherwise or
// if the GPU fails. Bakes run one at a time; flood and light messages are
// still handled while a GPU bake is in flight.
let gpu: GpuBaker | null = null;
const gpuReady: Promise<GpuBaker | null> = Promise.race([
  GpuBaker.create().catch((e) => { console.warn('[waves] WebGPU bake unavailable', e); return null; }),
  new Promise<null>((r) => setTimeout(() => r(null), 3000)),
]).then((b) => (gpu = b));
let bakeChain: Promise<void> = Promise.resolve();
// Last baked field per swell slot (for the surf-peak search), and the local
// runup derived from it. Both reset when the grid changes.
let lastFields: Array<Float32Array | null> = [null, null, null];
let fieldsGrid: WaveGrid | null = null;
let runup: RunupField | null = null;
let flatRunup = false;

type SwellIn = { period: number; from: number } | null;
async function bake(id: number, level: number, swells: SwellIn[], g: WaveGrid) {
  const t0 = performance.now();
  await gpuReady;
  let fields: Array<Float32Array | null> | null = null;
  if (gpu) {
    try {
      fields = [];
      for (const s of swells) fields.push(s ? await gpu.bake(g, level, s.period, s.from) : null);
    } catch (e) {
      console.warn('[waves] GPU bake failed, using CPU', e);
      gpu = null;
      fields = null;
    }
  }
  const usedGpu = !!fields;
  fields ??= swells.map((s) => (s ? bakeWaveField(g, level, s.period, s.from) : null));
  if (g === grid) {
    if (fieldsGrid !== g) lastFields = [null, null, null];
    fieldsGrid = g;
    fields.forEach((f, i) => f && (lastFields[i] = f.slice()));
  }
  ctx.postMessage({ kind: 'waves', id, fields, gpu: usedGpu, ms: performance.now() - t0 }, fields.filter((f): f is Float32Array => !!f).map((f) => f.buffer as ArrayBuffer));
}

let grid: WaveGrid | null = null;
let terrain: { ver: number; map: Uint8Array | null; elev: Float32Array; width: number; height: number; seeds: Int32Array; reach: Uint8Array; guard: FloodGuard } | null = null;
const scratch: FloodScratch = {};
const ctx = self as unknown as { onmessage: (e: MessageEvent) => void; postMessage: (m: unknown, t: Transferable[]) => void };
ctx.onmessage = (e: MessageEvent) => {
  const msg = e.data;
  if (msg.type === 'cpuOnly') gpuReady.then(() => (gpu = null)); // debugging: ?cpubake
  else if (msg.type === 'flatRunup') flatRunup = true; // debugging: ?flatrunup
  else if (msg.type === 'grid') {
    grid = msg.grid;
    lastFields = [null, null, null];
    fieldsGrid = null;
    runup = null;
  } else if (msg.type === 'focus') {
    const ready = grid && fieldsGrid === grid && lastFields.some(Boolean);
    const focus = ready ? surfFocus(grid!, msg.level, lastFields, msg.swells as FocusSwell[]) : null;
    if (focus && !flatRunup) runup = runupField(focus, grid!);
    ctx.postMessage({ kind: 'focus', id: msg.id, focus }, focus ? [focus.points.buffer as ArrayBuffer] : []);
  }
  else if (msg.type === 'bake' && grid) {
    const g = grid;
    bakeChain = bakeChain.then(() => bake(msg.id, msg.level, msg.swells, g));
  } else if (msg.type === 'terrain') {
    const { width, height, cell, waveFactor } = msg;
    const elev: Float32Array = msg.patch || !msg.elev ? terrain!.elev : msg.elev;
    if (msg.patch) applyHeights(elev, width, msg.patch, msg.elev);
    // Undefined reuses the last version. Null explicitly clears the map.
    const map = msg.map === undefined ? terrain!.map : msg.map;
    const core = msg.core === undefined ? terrain!.guard?.core : msg.core;
    // Changed heights: a new wave grid from them (in place of a 'grid' message).
    if (terrain) {
      grid = downsample(elev, width, height, cell, waveFactor, map);
      lastFields = [null, null, null];
      fieldsGrid = null;
      runup = null;
    }
    const guard: FloodGuard = map && core ? { land: map, core, below: msg.guardBelow } : null;
    const seeds = findOceanSeeds(elev, width, height, msg.seaBelow, guard);
    terrain = { ver: msg.ver, map, elev, width, height, seeds, guard, reach: reachMask(elev, width, height, seeds, msg.mhhw, guard) };
  } else if (msg.type === 'rise' && terrain) {
    const { elev, width, height } = terrain;
    if (terrain.guard) terrain.guard.below = msg.guardBelow;
    terrain.seeds = findOceanSeeds(elev, width, height, msg.seaBelow, terrain.guard);
    terrain.reach = reachMask(elev, width, height, terrain.seeds, msg.mhhw, terrain.guard);
  } else if (msg.type === 'flood' && terrain) {
    const { elev, width, height, seeds, reach, ver, guard } = terrain;
    const mask = flood(elev, width, height, seeds, msg.level, msg.runup, msg.maxSwash, undefined, scratch, runup, guard).mask;
    markIntertidal(mask, reach);
    // Keep the scan of both flood channels off the render thread.
    const shore = new FloodCells(mask, width, height);
    shore.refresh(0, 0, width, height);
    ctx.postMessage({ kind: 'flood', id: msg.id, ver, level: msg.level, runup: msg.runup, mask, shore: shore.has },
      [mask.buffer as ArrayBuffer, shore.has.buffer as ArrayBuffer]);
  } else if (msg.type === 'light') {
    const elev = msg.elev ?? terrain?.elev;
    if (!elev) return;
    const map = bakeLight(elev, msg.width, msg.height, msg.cell, msg.exag, msg.sun);
    ctx.postMessage({ kind: 'light', id: msg.id, map }, [map.data.buffer as ArrayBuffer]);
  }
};
