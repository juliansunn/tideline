// Bakes refraction fields, terrain lighting and the flood mask off the main
// thread. Messages:
//   in  {type:'grid', grid}                         on load and terrain change
//   in  {type:'bake', id, level, swells}            swells: (null | {period, from})[]
//   out {kind:'waves', id, fields: (Float32Array | null)[]}
//   in  {type:'terrain', ver, elev, width, height, mhhw}   keeps a copy of the heights
//   in  {type:'flood', id, ver, level, runup, maxSwash}
//   out {kind:'flood', id, ver, level, runup, mask}
//   in  {type:'light', id, width, height, cell, exag, sun, elev?}   elev defaults to the kept copy
//   out {kind:'light', id, map}
import { findOceanSeeds, flood, markIntertidal, reachMask, type FloodScratch } from './flood';
import { bakeLight } from './lighting';
import { bakeWaveField, type WaveGrid } from './waves';

let grid: WaveGrid | null = null;
let terrain: { ver: number; elev: Float32Array; width: number; height: number; seeds: Int32Array; reach: Uint8Array } | null = null;
const scratch: FloodScratch = {};
const ctx = self as unknown as { onmessage: (e: MessageEvent) => void; postMessage: (m: unknown, t: Transferable[]) => void };
ctx.onmessage = (e: MessageEvent) => {
  const msg = e.data;
  if (msg.type === 'grid') grid = msg.grid;
  else if (msg.type === 'bake' && grid) {
    const fields = (msg.swells as Array<{ period: number; from: number } | null>).map((s) =>
      s ? bakeWaveField(grid!, msg.level, s.period, s.from) : null);
    ctx.postMessage({ kind: 'waves', id: msg.id, fields }, fields.filter((f): f is Float32Array => !!f).map((f) => f.buffer as ArrayBuffer));
  } else if (msg.type === 'terrain') {
    const { elev, width, height } = msg as { elev: Float32Array; width: number; height: number };
    const seeds = findOceanSeeds(elev, width, height);
    terrain = { ver: msg.ver, elev, width, height, seeds, reach: reachMask(elev, width, height, seeds, msg.mhhw) };
  } else if (msg.type === 'flood' && terrain) {
    const { elev, width, height, seeds, reach, ver } = terrain;
    const mask = flood(elev, width, height, seeds, msg.level, msg.runup, msg.maxSwash, undefined, scratch).mask;
    markIntertidal(mask, reach);
    ctx.postMessage({ kind: 'flood', id: msg.id, ver, level: msg.level, runup: msg.runup, mask }, [mask.buffer as ArrayBuffer]);
  } else if (msg.type === 'light') {
    const elev = msg.elev ?? terrain?.elev;
    if (!elev) return;
    const map = bakeLight(elev, msg.width, msg.height, msg.cell, msg.exag, msg.sun);
    ctx.postMessage({ kind: 'light', id: msg.id, map }, [map.data.buffer as ArrayBuffer]);
  }
};
