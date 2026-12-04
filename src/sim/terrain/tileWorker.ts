// Fetches and decodes quadtree terrain data off the main thread.
//   in  {id, kind: 'terrarium' | 'image', url} | {id, kind: 'water', url (template), z, x, y}
//   out {id, elev: Float32Array} | {id, img: ImageBitmap} | {id, water: WaterMask} | {id, none: true}
import { decodeTerrarium } from './decode';
import { waterMask } from './waterMask';

type In = { id: number; kind: 'terrarium' | 'water' | 'image'; url: string; z?: number; x?: number; y?: number };
const post = (msg: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<In>) => {
  const { id, kind, url, z = 0, x = 0, y = 0 } = e.data;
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
      const img = await createImageBitmap(await r.blob());
      return post({ id, img }, [img]);
    }
    const water = await waterMask(url, z, x, y);
    if (!water) return post({ id, none: true });
    post({ id, water }, [water.ocean.buffer, water.lake.buffer, water.image]);
  } catch {
    post({ id, none: true });
  }
};
