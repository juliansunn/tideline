// Bakes refraction fields and terrain lighting off the main thread. Messages:
//   in  {type:'grid', grid}                         once
//   in  {type:'bake', id, level, swells}            swells: (null | {period, from})[]
//   out {kind:'waves', id, fields: (Float32Array | null)[]}
//   in  {type:'light', id, elev, width, height, cell, exag, sun}
//   out {kind:'light', id, map}
import { bakeLight } from './lighting';
import { bakeWaveField, type WaveGrid } from './waves';

let grid: WaveGrid | null = null;
const ctx = self as unknown as { onmessage: (e: MessageEvent) => void; postMessage: (m: unknown, t: Transferable[]) => void };
ctx.onmessage = (e: MessageEvent) => {
  const msg = e.data;
  if (msg.type === 'grid') grid = msg.grid;
  else if (msg.type === 'bake' && grid) {
    const fields = (msg.swells as Array<{ period: number; from: number } | null>).map((s) =>
      s ? bakeWaveField(grid!, msg.level, s.period, s.from) : null);
    ctx.postMessage({ kind: 'waves', id: msg.id, fields }, fields.filter((f): f is Float32Array => !!f).map((f) => f.buffer as ArrayBuffer));
  } else if (msg.type === 'light') {
    const map = bakeLight(msg.elev, msg.width, msg.height, msg.cell, msg.exag, msg.sun);
    ctx.postMessage({ kind: 'light', id: msg.id, map }, [map.data.buffer as ArrayBuffer]);
  }
};
