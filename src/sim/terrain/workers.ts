// A small pool of tile workers (tileWorker.ts) that fetch and decode heights,
// imagery (with roads painted on, roads.ts) and water masks off the main
// thread; the same code runs on this thread where workers aren't available.

import { decodeTerrarium } from './decode';
import { waterMask, type WaterMask } from './waterMask';
import { paintGround } from '../groundPaint';
import { elevationJob, isElevationJob, type ElevationJob } from './elevationJobs';
import { diag } from '../../lib/diagnostics';
import type { TapEvent } from '../../lib/diagnostics/store';

export type TileJob = {
  kind: 'terrarium' | 'water' | 'image'; url: string; z?: number; x?: number; y?: number;
  /** image: the vector tile URL template to paint roads from (none: no roads) */
  roads?: string;
  /** image: smaller bodies are a service's blank "no imagery" tile (NAIP outside coverage) */
  minBytes?: number; cache?: boolean;
  /** image: fetched instead when url has nothing (a USGS tile just outside its coverage) */
  fallback?: string;
};
export type Timing = {fetchMs:number; decodeMs:number; bytes:number; hit:boolean};
export type TileResult = { failed?: boolean; timing?: Timing; elev?: Float32Array; edge?: Uint8Array; water?: WaterMask; img?: ImageBitmap; sources?: string[] };
export type AnyJob = TileJob | ElevationJob;

async function mainThread(msg: AnyJob): Promise<TileResult> {
  if (isElevationJob(msg)) return elevationJob(msg).catch(() => ({failed: true}));
  if (msg.kind === 'image') {
    const img = (await bitmap(msg.url, msg.minBytes)) ?? (msg.fallback ? await bitmap(msg.fallback) : null);
    return { img: img && msg.roads ? await paintGround(img, msg.roads, msg.z ?? 0, msg.x ?? 0, msg.y ?? 0) : img ?? undefined };
  }
  if (msg.kind === 'water') return { water: (await waterMask(msg.url, msg.z ?? 0, msg.x ?? 0, msg.y ?? 0)) ?? undefined };
  const b = await bitmap(msg.url);
  return { elev: b ? decodeTerrarium(b) : undefined };
}

/** Two to four workers fetch and decode heights, imagery and water masks (tileWorker.ts). */
export class Workers {
  private pool: Worker[] = [];
  private disposed = false;
  private next = 0;
  private id = 0;
  private waiting = new Map<number, (v: TileResult) => void>();
  constructor(private max = 4) {}
  run(msg: AnyJob, signal?: AbortSignal): Promise<TileResult> {
    if (this.disposed) return Promise.resolve({}); // a queued request outlived its scene
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (typeof Worker === 'undefined') return mainThread(msg); // same code, on this thread
    if (!this.pool.length) for (let i = 0; i < Math.max(Math.min(2, this.max), Math.min(this.max, (navigator.hardwareConcurrency ?? 4) >> 1)); i++) {
      const w = new Worker(new URL('./tileWorker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<({ id: number } & TileResult) | { diag: TapEvent[]; id?: undefined }>) => {
        if ('diag' in e.data) { for (const d of e.data.diag) diag.ingest(d); return; }
        const done = this.waiting.get(e.data.id);
        this.waiting.delete(e.data.id);
        done?.(e.data);
      };
      // A worker that fails to start (or dies) mustn't leave loads hanging.
      w.onerror = () => { for (const done of this.waiting.values()) done({}); this.waiting.clear(); };
      this.pool.push(w);
    }
    const id = ++this.id;
    const w = this.pool[this.next++ % this.pool.length];
    return new Promise<TileResult>((resolve, reject) => {
      const abort = () => w.postMessage({id, cancel:true});
      signal?.addEventListener('abort', abort, {once:true});
      this.waiting.set(id, result => {
        signal?.removeEventListener('abort', abort);
        if (!signal?.aborted) return resolve(result);
        result.img?.close();
        result.water?.image.close();
        reject(signal.reason);
      });
      w.postMessage({ id, ...msg });
    });
  }
  dispose() {
    this.disposed = true;
    for (const w of this.pool) w.terminate();
    this.pool = [];
    for (const done of this.waiting.values()) done({}); // nothing left hanging on a terminated worker
    this.waiting.clear();
  }
}

async function bitmap(url: string, minBytes = 0): Promise<ImageBitmap | null> {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const blob = await r.blob();
    return blob.size < minBytes ? null : await createImageBitmap(blob);
  } catch {
    return null;
  }
}
