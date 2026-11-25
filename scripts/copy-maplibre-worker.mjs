// MapLibre spins up its tile workers from a URL next to its own module, which
// bundlers move. Serve the worker files from public/ instead (see NationalMap's
// setWorkerUrl). Runs before dev and build; the output is gitignored.
import { copyFile, mkdir, readdir } from 'node:fs/promises';

const from = 'node_modules/maplibre-gl/dist';
const to = 'public/vendor/maplibre';
await mkdir(to, { recursive: true });
for (const f of await readdir(from)) {
  if (f.endsWith('.mjs') && f.startsWith('maplibre-gl-') && !f.includes('-dev')) await copyFile(`${from}/${f}`, `${to}/${f}`);
}
