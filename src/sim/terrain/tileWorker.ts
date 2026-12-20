// Fetches and decodes quadtree terrain data off the main thread (see workers.ts).
//   in  {id, kind: 'terrarium' | 'image', url, (image) z, x, y, roads?} | {id, kind: 'water', url (template), z, x, y}
//   out {id, elev: Float32Array} | {id, img: ImageBitmap} | {id, water: WaterMask} | {id, none: true}
import { staticTile } from '../../stream/staticTiles';
import { decodeTerrarium } from './decode';
import { waterMask } from './waterMask';
import { paintGround } from '../groundPaint';
import type { AnyJob, TileJob } from './workers';
import { elevationJob, isElevationJob } from './elevationJobs';
import { tapWorkerFetch } from '../../lib/diagnostics/tap';

tapWorkerFetch(); // request timings for the Performance panel (workers.ts forwards them)

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

const running = new Map<number, AbortController>();
self.onmessage = async (e: MessageEvent<AnyJob & { id: number }>) => {
  const { id } = e.data;
  if ('cancel' in e.data) { running.get(id)?.abort(); return; }
  if (isElevationJob(e.data)) {
    try {
      const r = await elevationJob(e.data);
      if (!r.elev && !r.img) return post({ id, none: true });
      return post({ id, ...r }, r.elev ? [r.elev.buffer, ...(r.edge ? [r.edge.buffer] : [])] : r.img ? [r.img] : []);
    } catch {
      return post({ id, failed: true });
    }
  }
  const { kind, url, z = 0, x = 0, y = 0, roads, minBytes = 0, cache = false, fallback } = e.data as TileJob;
  const controller = new AbortController();
  running.set(id,controller);
  const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]);
  try {
    if (kind !== 'water') {
      let tile = await staticTile(url, signal, cache);
      if ((!tile || tile.blob.size < minBytes) && fallback) tile = await staticTile(fallback, signal, cache);
      else if (tile && tile.blob.size < minBytes) tile = null;
      if (!tile) return post({id,none:true});
      const {blob,hit,ms:fetchMs}=tile;
      const start=performance.now();
      const timing=()=>({fetchMs,decodeMs:performance.now()-start,bytes:blob.size,hit});
      if (kind==='terrarium') {
        const elev = decodeTerrarium(await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }));
        return post({ id, elev, timing:timing() }, [elev.buffer]);
      }
      let img=await createImageBitmap(blob);
      if (roads) img=await paintGround(img,roads,z,x,y);
      return post({id,img,timing:timing()},[img]);
    }
    const water = await waterMask(url, z, x, y);
    if (!water) return post({ id, none: true });
    post({ id, water }, [water.ocean.buffer, water.lake.buffer, water.image]);
  } catch {
    post({ id, none: true });
  } finally { running.delete(id); }
};
