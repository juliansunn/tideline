// Tile-worker jobs that fetch NOAA elevation and USGS imagery straight from
// the public services (src/data/elevation.ts), so the app's host serves none
// of these bytes. Same code in a worker (tileWorker.ts) or on the main thread.
import { DEM_TILE_PX, demTile, gridTile, coastalGrid, sceneImagery } from '../../data/elevation';
import { SCENE } from '../../data/grid';

export type ElevationJob =
  | { kind: 'grid' | 'gridImage'; band: number; i: number; j: number; coarse?: boolean }
  | { kind: 'dem'; z: number; x: number; y: number };
export type ElevationResult = { elev?: Float32Array; sources?: string[]; img?: ImageBitmap };

export const isElevationJob = (m: { kind: string }): m is ElevationJob => m.kind === 'grid' || m.kind === 'gridImage' || m.kind === 'dem';

export async function elevationJob(m: ElevationJob): Promise<ElevationResult> {
  if (m.kind === 'dem') {
    const t = await demTile(m.z, m.x, m.y);
    return t && t.grid.length === DEM_TILE_PX * DEM_TILE_PX ? { elev: t.grid, sources: t.sources } : {};
  }
  const tile = gridTile(m.band, m.i, m.j, m.coarse ? 3 : 1);
  if (m.kind === 'gridImage') {
    const buf = await sceneImagery(tile, 1536, m.coarse);
    return buf ? { img: await createImageBitmap(new Blob([buf])) } : {};
  }
  const w = m.coarse ? (SCENE.width * 3) / 8 : SCENE.width, h = m.coarse ? (SCENE.height * 3) / 8 : SCENE.height;
  const { grid, sources } = await coastalGrid(tile.bbox, w, h);
  return sources.length ? { elev: grid, sources } : {};
}
