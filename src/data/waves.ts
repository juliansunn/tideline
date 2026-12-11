// Latest buoy swell plus live wind near a spot: what the viewer's wave model
// takes (Engine.setWaves). Runs in the browser; buoy files come via /api/ndbc.
import { BUOYS } from './catalog';
import { latestWaves } from './ndbc';
import { latestWind } from './wind';

const known = new Map(BUOYS.map((b) => [b.id, b]));

const km = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const D = Math.PI / 180, a = Math.sin(((lat2 - lat1) * D) / 2) ** 2 + Math.cos(lat1 * D) * Math.cos(lat2 * D) * Math.sin(((lon2 - lon1) * D) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
};

/** Buoys nearest first (unknown ids dropped, at most 4); lat/lon for live wind near the spot. */
export async function wavesNear(ids: string[], lat?: number, lon?: number) {
  const buoys = ids.filter((b) => known.has(b)).slice(0, 4);
  if (!buoys.length) throw new Error('unknown_buoys');
  const spot = lat !== undefined && lon !== undefined && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  const near = buoys.map((id) => { const b = known.get(id)!; return { id, distanceKm: spot ? km(lat, lon, b.lat, b.lon) : 0 }; });
  const [reading, wind] = await Promise.all([latestWaves(buoys), spot ? latestWind(lat, lon, near) : null]);
  return { ...reading, shelter: 0.85, beach_slope: 0.05, wind_obs: wind };
}
