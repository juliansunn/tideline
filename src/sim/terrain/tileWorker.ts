// Fetches and decodes quadtree terrain data off the main thread (see workers.ts).
//   in  {id, kind: 'terrarium' | 'image', url, (image) z, x, y, roads?} | {id, kind: 'water', url (template), z, x, y}
//   out {id, elev: Float32Array} | {id, img: ImageBitmap} | {id, water: WaterMask} | {id, none: true}
import { decodeTerrarium } from './decode';
import { waterMask } from './waterMask';
import { paintGround } from '../groundPaint';
import type { AnyJob, TileJob } from './workers';
import { elevationJob, isElevationJob } from './elevationJobs';

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<AnyJob & { id: number }>) => {
  const { id } = e.data;
  if (isElevationJob(e.data)) {
    try {
      const r = await elevationJob(e.data);
      if (!r.elev && !r.img) return post({ id, none: true });
      return post({ id, ...r }, r.elev ? [r.elev.buffer] : r.img ? [r.img] : []);
    } catch {
      return post({ id, none: true });
    }
  }
  const { kind, url, z = 0, x = 0, y = 0, roads, minBytes = 0 } = e.data as TileJob;
  try {
    if (kind === 'terrarium') {
      const r = await fetch(url);
      if (!r.ok) return post({ id, none: true });
      const elev = decodeTerrarium(await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }));
      return post({ id, elev }, [elev.buffer]);
    }
    if (kind === 'image') {
      const r = await fetch(url);
      const blob = r.ok ? await r.blob() : null;
      if (!blob || blob.size < minBytes) return post({ id, none: true });
      let img = await createImageBitmap(blob);
      if (roads) img = await paintGround(img, roads, z, x, y); // enhanced, sports grounds and roads painted on
      return post({ id, img }, [img]);
    }
    const water = await waterMask(url, z, x, y);
    if (!water) return post({ id, none: true });
    post({ id, water }, [water.ocean.buffer, water.lake.buffer, water.image]);
  } catch {
    post({ id, none: true });
  }
};
