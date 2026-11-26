// The explore-mode world grid, shared by the server routes and the browser.
// Rows are 0.036° (4 km) tall. Column width is fixed per 5° latitude band so
// tiles in a band line up exactly; a session stays in the band it started in.

export const SCENE = { halfX: 3000, halfZ: 2000, width: 960, height: 640 }; // metres, cells
export const M_PER_DEG = 111_132;
export const GRID_DLAT = 0.036;
export const bandOf = (lat: number) => Math.round(lat / 5) * 5;
export const gridDLon = (band: number) => Math.round((2 * SCENE.halfX) / (M_PER_DEG * Math.cos((band * Math.PI) / 180)) / 0.0005) * 0.0005;
export function gridIndex(lat: number, lon: number, band = bandOf(lat)) {
  return { band, i: Math.floor(lon / gridDLon(band)), j: Math.floor(lat / GRID_DLAT) };
}
