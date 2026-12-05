// Fetches and decodes quadtree terrain data off the main thread (see workers.ts).
//   in  {id, kind: 'terrarium' | 'image', url, (image) z, x, y, roads?} | {id, kind: 'water', url (template), z, x, y}
//   out {id, elev: Float32Array} | {id, img: ImageBitmap} | {id, water: WaterMask} | {id, none: true}
import { decodeTerrarium } from './decode';
import { waterMask } from './waterMask';
import { paintGround } from '../groundPaint';
import type { TileJob } from './workers';

const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<TileJob & { id: number }>) => {
  const { id, kind, url, z = 0, x = 0, y = 0, roads } = e.data;
  try {
    if (kind === 'terrarium') {
      const r = await fetch(url);
      if (!r.ok) return post({ id, none: true });
      const elev = decodeTerrarium(await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }));
      return post({ id, elev }, [elev.buffer]);
    }
    if (kind === 'image') {
      const r = await fetch(url);
      if (!r.ok) return post({ id, none: true });
      let img = await createImageBitmap(await r.blob());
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
