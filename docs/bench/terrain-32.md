# Global terrain first

Run `BASE=http://localhost:3032 NO_IMAGE=1 node scripts/terrain-bench.mjs` against a local server. Set `MODE=stream` for streaming, `SITE=SantaCruz` for a single site, and `NOAA=delay|empty|fail|fixture` to intercept DEM exports. The fixture replays the checked-in Santa Cruz survey over its geographic extent, converting the test region's MLLW values back to NAVD88. It exercises the simulation grid. Mercator exports return no data in this replay.

## Cold browser observations

Single runs, local production build (next start), headless Chrome, 640 × 360, fresh browser contexts with US imagery blocked. Seconds from navigation. First view uses scene readiness in default mode and the preview's first draw submission in stream mode. Detail means all nine simulation tiles loaded and their window surveys settled, excluding imagery and other visual layers. Each time is measured when the benchmark observes readiness, so long frames can add delay. Both runs used NOAA=fixture. Only Santa Cruz requested NOAA. Use PANEL=1 to print the Performance panel summary.

| Location | Default first | Default detail | Stream first | Stream detail |
| --- | ---: | ---: | ---: | ---: |
| Tokyo | 3.37 | 3.59 | 1.43 | 4.44 |
| Cape Town | 3.59 | 3.59 | 1.47 | 3.40 |
| Rio | 3.33 | 3.34 | 1.66 | 4.04 |
| Alps | 2.62 | 2.63 | 0.58 | 2.96 |
| Tahoe | 2.18 | 2.79 | 0.49 | 3.37 |
| Santa Cruz, survey replay | 3.52 | 3.94 | 1.48 | 3.95 |

During an earlier run, streaming requested NOAA for Tahoe before its parent heights arrived. Waiting for those heights before scheduling z16 surveys brought the request count to zero. The benchmark checks this for every site outside Santa Cruz.

## Service checks in development

Live Santa Cruz reached first view in 2.02 s and all nine base tiles in 2.64 s. NOAA did not settle within the subsequent 90 s observation window. The replay above tests successful refinement independently of service latency.

With a 90 s NOAA delay, default first view took 3.72 s and streaming preview took 1.83 s. The browser check exits after all global tiles arrive. One streaming run exceeded the 45 s observation timeout despite loading all nine tiles, so the streaming number is from an isolated rerun. Fake timers also exercise the entire delay in both window modes. Empty and aborted DEM exports left nine global tiles and only AWS in the source list in both modes.

## Diagnostics and limits

In debug mode inspect `window.__tlStats.events`. The `size` field records elapsed milliseconds for Terrarium sketch/grid and NOAA grid/tile, empty and error events. Window NOAA times include queue time. A skipped survey records `noaa-skipped`. `window.__world.sources` lists contributing window sources. The Performance panel and copied diagnostics include Terrarium sketch latency and NOAA outcomes. Skipped coverage checks do not count as failed requests.

The geographic bounds and low-elevation check reject obvious gaps. They are approximate. A low inland tile inside the search bounds can still return no data. The merge feathers four cells into the base around holes and tile edges. This reduces edge discontinuities but does not reconcile vertical datums. Verify live shoreline alignment before relying on a new survey.

## International follow-up

- Use the [GEBCO 2025 grid](https://www.gebco.net/data-products-gridded-bathymetry-data/gebco2025-grid) offshore only. Its 15 arc-second spacing is about 460 m north to south. Sources nominally use mean sea level with local exceptions. Keep it out of local surf calculations. Credit the release per its public-domain terms. Pre-tile once at low zoom to avoid downloading the entire grid.
- Consider [Copernicus GLO-30](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM) for missing land. Its 30 m surface includes buildings and trees and uses EGM2008. Apply the published modified-product credit for derived tiles. Test range reads on the [AWS distribution](https://registry.opendata.aws/copernicus-dem/) before adding another tile cache.
- Pilot [LINZ coastal 1 m DEM](https://data.linz.govt.nz/layer/122508-new-zealand-coastal-lidar-1m-dem/) within published New Zealand footprints. Credit LINZ under CC BY 4.0. Transform NZVD2016 to the local tide reference and verify overlapping soundings before using it near water. At equal area a 1 m raster has 900 times as many cells as a 30 m raster. Deliver it only at close zoom. Measure compressed bytes and cache hits before estimating hosting costs.
- Track international aerial imagery separately. Elevation must remain usable with photos disabled.

## Santa Cruz shoreline check · 2026-12-18

Run `npm test -- tests/shoreline.test.ts` to replay the archived Santa Cruz
survey. The test converts the fixture back to NAVD88, compares the mean
sea level crossing in each column from south to north and detects a
deliberate two-row displacement (about 11 m). Gaps cannot form a crossing.

Run `LIVE_NOAA=1 npm test -- tests/shoreline.test.ts` for a fresh export
at the fixture's exact bounds and resolution. The check requires at least
95% of reference crossings to match a crossing and allows up to one row
(about 5.55 m) of north-south displacement at p95. These thresholds flag
changes for inspection. The reference is an earlier survey of the same
area, so this measures regression against that archive only.

The replay passed. The live run returned `NOAA elevation unavailable`
after 160 s across both layers. Live shoreline alignment remains unverified.

A separate production browser replay using `MODE=stream SITE=SantaCruz
NOAA=fixture NO_IMAGE=1` showed the preview at 0.59 s, all nine base
tiles at 6.11 s and the local survey applied by 9.27 s under load.
The source list included both AWS Terrain Tiles and NOAA CUDEM.
