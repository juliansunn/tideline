// Terrarium PNG → heights (m): (R × 256 + G + B / 256) − 32768, rows from the north.
import { TILE_PX } from './tiles';

let canvas: OffscreenCanvas | null = null;

export function decodeTerrarium(img: ImageBitmap): Float32Array {
  canvas ??= new OffscreenCanvas(TILE_PX, TILE_PX);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.clearRect(0, 0, TILE_PX, TILE_PX);
  ctx.drawImage(img, 0, 0, TILE_PX, TILE_PX);
  img.close();
  const d = ctx.getImageData(0, 0, TILE_PX, TILE_PX).data;
  const e = new Float32Array(TILE_PX * TILE_PX);
  for (let i = 0; i < e.length; i++) e[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
  return e;
}
