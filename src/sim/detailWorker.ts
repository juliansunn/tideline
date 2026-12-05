// Builds detail tiles (detailBuild.ts) off the main thread.
//   in  {id, input: BuildInput}
//   out {id, out: BuildOutput} | {id, error}
import { buildTile, decodeImage, transferables, type BuildInput } from './detailBuild';

self.onmessage = async (e: MessageEvent<{ id: number; input: BuildInput }>) => {
  const { id, input } = e.data;
  try {
    const roofImg = input.roofJpg ? await decodeImage(input.roofJpg) : null;
    const out = buildTile({ ...input, roofJpg: null, roofImg });
    (self as unknown as Worker).postMessage({ id, out }, transferables(out));
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String(err) });
  }
};
