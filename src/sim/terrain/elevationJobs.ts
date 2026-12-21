// Tile-worker jobs that fetch NOAA elevation and USGS imagery straight from
// the public services (src/data/elevation.ts), so the app's host serves none
// of these bytes. Same code in a worker (tileWorker.ts) or on the main thread.
import { DEM_TILE_PX, demTile, gridTile, surveyGrid, sceneImagery } from '../../data/elevation';
import { SCENE } from '../../data/grid';
import { blendCoast } from './coastal';

export type ElevationJob =
  | { kind: 'grid'; band: number; i: number; j: number; base: Float32Array }
  | { kind: 'gridImage'; band: number; i: number; j: number; coarse?: boolean }
  | { kind: 'dem'; z: number; x: number; y: number };
export type ElevationResult = { elev?: Float32Array; edge?: Uint8Array; sources?: string[]; img?: ImageBitmap };

export const isElevationJob = (m: { kind: string }): m is ElevationJob => m.kind === 'grid' || m.kind === 'gridImage' || m.kind === 'dem';

export async function elevationJob(m: ElevationJob): Promise<ElevationResult> {
  if (m.kind === 'dem') {
    const t = await demTile(m.z, m.x, m.y);
    return t && t.grid.length === DEM_TILE_PX * DEM_TILE_PX ? { elev: t.grid, edge: t.edge, sources: t.sources } : {};
  }
  const tile = gridTile(m.band, m.i, m.j, m.kind === 'gridImage' && m.coarse ? 3 : 1);
  if (m.kind === 'gridImage') {
    const buf = await sceneImagery(tile, 1536, m.coarse);
    return buf ? { img: await createImageBitmap(new Blob([buf])) } : {};
  }
  const { width: w, height: h } = SCENE;
  const { grid, edge, sources } = await surveyGrid(tile.bbox, w, h);
  return sources.length ? { elev: blendCoast(m.base, grid, w, edge), sources } : {};
}
