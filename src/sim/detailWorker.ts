// Builds detail tiles (detailBuild.ts) off the main thread.
//   in  {id, input: BuildInput}
//   out {id, out: BuildOutput} | {id, error}
import { buildTile, transferables, type BuildInput } from './detailBuild';

self.onmessage = (e: MessageEvent<{ id: number; input: BuildInput }>) => {
  const { id, input } = e.data;
  try {
    const out = buildTile(input);
    (self as unknown as Worker).postMessage({ id, out }, transferables(out));
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String(err) });
  }
};
