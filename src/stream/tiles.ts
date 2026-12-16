import { xOfLon, yOfLat } from '../sim/terrain/tiles';

export const elevationURL = (z: number, x: number, y: number) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
export const photoURL = (z: number, x: number, y: number) =>
  `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`;

export function focusTile(lat: number, lon: number, z: number) {
  const x = Math.floor(xOfLon(lon, z)),
    y = Math.floor(yOfLat(lat, z));
  return { z, x, y, photo: photoURL(z, x, y), height: elevationURL(z, x, y) };
}
