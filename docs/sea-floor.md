# Lowering the sea

In World settings → Sea, the slider runs from −400 to +200 feet. Enter a
number for the wider −36,100 to +10,000 foot range. This is a change from
today's water level. The simulation adds the tide and any active surge.
Back to live data clears the change.

## Elevation and coverage

An 800 × 128 sample of NOAA's DEM_all ImageServer across 123.10–122.30°W,
37.740–37.868°N found the western limit of the ncei19 mosaic near 122.75°W.
The NAVD 88 selection covered the entire transect. Near the Golden Gate
(122.50–122.40°W), the deepest ncei19 cell was about 112 m below NAVD88.
The coverage limit varies with location and service availability.

The worker samples a 16-cell overlap. A smooth transition follows missing
cells inside a survey, including across request boundaries. The window
prefers CUDEM, then coastal DEMs, then Terrarium. The two NOAA layers use
NAVD88. The local tide station's NAVD88 height above MLLW is added once
when placing heights in the scene. When unavailable, the existing station
fallback estimates this from mean sea level. Global tiles lack a per-cell
vertical datum correction. The local grid treats them as approximate
NAVD88 and the distant rings use their native zero. Expect metre-scale
uncertainty near the transition even after blending.

Terrarium can be kilometre-scale offshore. Nonnegative returns in mapped
ocean can be decks or a flat water surface. The legacy coastal fallback
estimates a shallow bed there. Measured negative depths take precedence.
Sediment colour is illustrative, based on depth and slope. This view is for exploration only.

## Checks

Run `npm test -- tests/drain.test.ts tests/coastal.test.ts tests/terrarium.test.ts`.
With the site running, `BASE=http://localhost:3000 node scripts/drain-check.mjs`
changes both controls and writes Golden Gate stills to /tmp. The detailed
window uses a connected flood fill. Outside it the horizon uses local
elevation and mapped water, so connections beyond the window are approximate.
