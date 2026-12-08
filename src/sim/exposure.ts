// Whether the ocean swell can reach a place: from points on the water in the
// window, a fan of rays goes out towards where each swell comes from over the
// water map at a coarse zoom. Rays that cross open water for RAY_KM are the
// swell's way in; rays that hit land are shadowed. A way in needs a run of
// clear rays at least GAP_OPEN_DEG wide. The South Bay is "sea" on
// the map, but every way out to the Pacific crosses the Peninsula or threads
// the Golden Gate, a gap a couple of rays wide: too narrow to count.

import { MAP_OCEAN } from './flood';
import { mapCode, MASK_PX, type WaterMask } from './terrain/waterMask';

/** Zoom of the water map the rays read (~500 m per pixel at mid latitudes). */
export const EXPOSURE_Z = 8;
/** How far a ray must run over open water (km). */
export const RAY_KM = 80;
/** Half the fan's width either side of the swell's direction (deg), and the ray spacing. */
export const FAN_DEG = 45, FAN_STEP_DEG = 1;
/** Rays land may block for this long at the start (km): the start point sits on the map's coarse shoreline. */
const START_KM = 1;
const STEP_KM = 0.3;

export type OceanAt = (lon: number, lat: number) => boolean | null;

/** Whether a ray from (lon, lat) along a compass bearing stays on open water
 *  for RAY_KM; null when part of the map along it isn't in. */
export function rayClear(lon: number, lat: number, bearing: number, oceanAt: OceanAt): boolean | null {
  const b = (bearing * Math.PI) / 180, kmLat = 111.32, kmLon = 111.32 * Math.cos((lat * Math.PI) / 180);
  const dx = Math.sin(b) / kmLon, dy = Math.cos(b) / kmLat; // degrees per km
  for (let d = START_KM; d <= RAY_KM; d += STEP_KM) {
    const o = oceanAt(lon + dx * d, lat + dy * d);
    if (o === null) return null;
    if (!o) return false;
  }
  return true;
}

/** Widest run of clear rays (deg) below which the way in counts for nothing, and above which it's wide open. */
export const GAP_SHUT_DEG = 8, GAP_OPEN_DEG = 20;

/** 0..1: whether a swell from `from` (deg) has a way in to a point on the
 *  water: the widest unbroken run of clear rays in the fan, 0 for a narrow gap
 *  (the Golden Gate seen from the bay), 1 for open sea. Shadows nearer in
 *  (points, coves) are the refraction bake's business, not this. */
export function exposureAt(lon: number, lat: number, from: number, oceanAt: OceanAt): number | null {
  let run = 0, best = 0;
  for (let a = -FAN_DEG; a <= FAN_DEG; a += FAN_STEP_DEG) {
    const c = rayClear(lon, lat, from + a, oceanAt);
    if (c === null) return null;
    run = c ? run + FAN_STEP_DEG : 0;
    if (run > best) best = run;
  }
  return Math.min(1, Math.max(0, (best - GAP_SHUT_DEG) / (GAP_OPEN_DEG - GAP_SHUT_DEG)));
}

const tileX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
const tileY = (lat: number, z: number) => { const r = (lat * Math.PI) / 180; return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z; };

/** The coarse water map, fetched as rays need it. */
export class SwellExposure {
  private tiles = new Map<string, Promise<Uint8Array | null>>();
  private have = new Map<string, Uint8Array | null>();
  constructor(private get: (z: number, x: number, y: number) => Promise<WaterMask | null>) {}

  /** Fetch every tile within RAY_KM of the points. */
  private async load(points: Array<[number, number]>) {
    const want = new Set<string>();
    for (const [lon, lat] of points) {
      const pad = RAY_KM + 2, dLat = pad / 111.32, dLon = pad / (111.32 * Math.cos((lat * Math.PI) / 180));
      const x0 = Math.floor(tileX(lon - dLon, EXPOSURE_Z)), x1 = Math.floor(tileX(lon + dLon, EXPOSURE_Z));
      const y0 = Math.floor(tileY(lat + dLat, EXPOSURE_Z)), y1 = Math.floor(tileY(lat - dLat, EXPOSURE_Z));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) want.add(x + ',' + y);
    }
    await Promise.all([...want].map((k) => {
      let p = this.tiles.get(k);
      if (!p) {
        const [x, y] = k.split(',').map(Number);
        p = this.get(EXPOSURE_Z, x, y).catch(() => null).then((m) => {
          if (!m) return null;
          m.image.close();
          const codes = new Uint8Array(MASK_PX * MASK_PX);
          for (let i = 0; i < codes.length; i++) codes[i] = mapCode(m.ocean[i] / 255, m.lake[i] / 255);
          return codes;
        });
        this.tiles.set(k, p);
      }
      return p.then((c) => void this.have.set(k, c));
    }));
  }

  private oceanAt: OceanAt = (lon, lat) => {
    const fx = tileX(lon, EXPOSURE_Z), fy = tileY(lat, EXPOSURE_Z), x = Math.floor(fx), y = Math.floor(fy);
    const c = this.have.get(x + ',' + y);
    if (c === undefined) return null;
    if (c === null) return true; // no map there: don't let a missing tile shadow the swell
    const px = Math.min(MASK_PX - 1, Math.floor((fx - x) * MASK_PX)), py = Math.min(MASK_PX - 1, Math.floor((fy - y) * MASK_PX));
    return c[py * MASK_PX + px] === MAP_OCEAN;
  };

  /** Per swell direction (deg, null for an empty slot): the best exposure of any point; 1 where it can't tell. */
  async exposure(points: Array<[number, number]>, froms: Array<number | null>): Promise<number[]> {
    if (!points.length) return froms.map(() => 1);
    await this.load(points);
    return froms.map((from) => {
      if (from === null) return 1;
      let best = 0;
      for (const [lon, lat] of points) {
        const e = exposureAt(lon, lat, from, this.oceanAt);
        if (e === null) return 1;
        if (e > best) best = e;
        if (best >= 1) break;
      }
      return best;
    });
  }
}
