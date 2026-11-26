// Bakes refraction fields off the main thread. Messages:
//   in  {type:'grid', grid}                 once
//   in  {type:'bake', id, level, swells}    each time tide or swell moves enough
//   out {id, fields: Float32Array[]}
import { bakeWaveField, type WaveGrid } from './waves';

let grid: WaveGrid | null = null;
const ctx = self as unknown as { onmessage: (e: MessageEvent) => void; postMessage: (m: unknown, t: Transferable[]) => void };
ctx.onmessage = (e: MessageEvent) => {
  const msg = e.data;
  if (msg.type === 'grid') grid = msg.grid;
  else if (msg.type === 'bake' && grid) {
    const fields = (msg.swells as Array<{ period: number; from: number }>).map((s) => bakeWaveField(grid!, msg.level, s.period, s.from));
    ctx.postMessage({ id: msg.id, fields }, fields.map((f) => f.buffer));
  }
};
