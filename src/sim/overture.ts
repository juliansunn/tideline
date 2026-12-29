// Overture Maps building footprints, read straight from the PMTiles archive
// Overture publishes for each monthly release (z14 tiles, same grid as the
// OpenFreeMap ones). Used to fill in buildings OpenStreetMap hasn't mapped
// (Microsoft / Google ML footprints and others). Each release's archive is kept
// about two months, so the latest one is looked up in Overture's STAC catalogue.

import { PMTiles } from 'pmtiles';

const CATALOG = 'https://stac.overturemaps.org/catalog.json';
const TILES = 'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles';

type Theme = 'buildings' | 'base';
let latest: Promise<string | null> | null = null;
const archives = new Map<Theme, PMTiles>();
const open = async (theme: Theme) => {
  const release = await (latest ??= fetch(CATALOG)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((c: { latest?: string }) => {
      if (!c.latest) throw new Error('no latest release');
      return c.latest;
    })
    .catch((e) => {
      console.warn('Overture unavailable (retrying in a minute)', e);
      setTimeout(() => { latest = null; }, 60_000); // a blip at startup must not lose Overture for the session
      return null;
    }));
  if (!release) return null;
  let a = archives.get(theme);
  if (!a) archives.set(theme, (a = new PMTiles(`${TILES}/${release}/${theme}.pmtiles`)));
  return a;
};

/** The raw (decompressed) z14 vector tile, or null when there is none. Throws
 *  when Overture can't be reached (the caller retries later). */
export async function overtureTile(x: number, y: number): Promise<ArrayBuffer | null> {
  const p = await open('buildings');
  if (!p) throw new Error('Overture unavailable');
  const t = await p.getZxy(14, x, y);
  return t?.data ?? null;
}

/** The deepest zoom of the base theme (land, water, street furniture). */
export const BASE_Z = 13;
/** The base theme's tile at BASE_Z: as overtureTile. */
export async function overtureBase(x: number, y: number): Promise<ArrayBuffer | null> {
  const p = await open('base');
  if (!p) throw new Error('Overture unavailable');
  return (await p.getZxy(BASE_Z, x, y))?.data ?? null;
}

export { isExtraBuilding, overtureHeight } from './detailBuild';
