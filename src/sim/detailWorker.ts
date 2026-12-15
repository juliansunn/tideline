// Builds detail tiles (detailBuild.ts) off the main thread.
//   in  {id, input: BuildInput}
//   out {id, out: BuildOutput} | {id, error}
import { buildTile, decodeImage, transferables, type BuildInput } from './detailBuild';

self.onmessage = async (e: MessageEvent<{ id: number; input: BuildInput }>) => {
  const { id, input } = e.data;
  const t0 = performance.now();
  try {
    const [roofImg, atlasImg] = await Promise.all([input.roofJpg, input.atlasJpg].map((b) => (b ? decodeImage(b).catch(() => null) : null)));
    const decodeMs = performance.now() - t0;
    const out = buildTile({ ...input, roofJpg: null, atlasJpg: null, roofImg, atlasImg });
    out.ms = performance.now() - t0;
    if (out.stages) out.stages.decode = decodeMs;
    (self as unknown as Worker).postMessage({ id, out }, transferables(out));
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String(err) });
  }
};
