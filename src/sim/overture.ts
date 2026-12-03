// Overture Maps building footprints, read straight from the PMTiles archive
// Overture publishes for each monthly release (z14 tiles, same grid as the
// OpenFreeMap ones). Used to fill in buildings OpenStreetMap hasn't mapped
// (Microsoft / Google ML footprints and others). Each release's archive is kept
// about two months, so the latest one is looked up in Overture's STAC catalogue.

import { PMTiles } from 'pmtiles';

const CATALOG = 'https://stac.overturemaps.org/catalog.json';
const TILES = 'https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles';

let archive: Promise<PMTiles | null> | null = null;
const open = () =>
  (archive ??= fetch(CATALOG)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((c: { latest?: string }) => {
      if (!c.latest) throw new Error('no latest release');
      return new PMTiles(`${TILES}/${c.latest}/buildings.pmtiles`);
    })
    .catch((e) => { console.warn('Overture buildings unavailable', e); return null; }));

/** The raw (decompressed) z14 vector tile, or null when there is none or Overture can't be reached. */
export async function overtureTile(x: number, y: number): Promise<ArrayBuffer | null> {
  const p = await open();
  if (!p) return null;
  try {
    const t = await p.getZxy(14, x, y);
    return t?.data ?? null;
  } catch {
    return null;
  }
}

/** Overture features worth adding next to the OpenStreetMap ones: footprints from other sources. */
export function isExtraBuilding(props: Record<string, unknown>) {
  return props['@geometry_source'] !== 'OpenStreetMap' && props.is_underground !== true;
}

/** Height in metres from Overture's attributes (height, else floors, else a small default). */
export function overtureHeight(props: Record<string, unknown>) {
  const h = Number(props.height);
  if (h > 0) return h;
  const f = Number(props.num_floors);
  if (f > 0) return f * 3.2;
  return 6;
}
