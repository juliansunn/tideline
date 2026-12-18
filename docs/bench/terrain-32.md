# Global terrain first

Run `BASE=http://localhost:3032 NO_IMAGE=1 node scripts/terrain-bench.mjs` against a local server. Set `MODE=stream` for streaming, `SITE=SantaCruz` for a single site, and `NOAA=delay|empty|fail|fixture` to intercept DEM exports. The fixture replays the checked-in Santa Cruz survey over its geographic extent, converting the test region's MLLW values back to NAVD88. It exercises the simulation grid. Mercator exports return no data in this replay.

## Cold browser observations

Single runs, local Next dev, headless Chrome, 640 × 360, fresh browser contexts with US imagery blocked. Seconds from navigation. First view uses scene readiness in default mode and the preview's first draw submission in stream mode. Detail means all nine simulation tiles loaded and their window surveys settled, excluding imagery and other visual layers. Each time is measured when the benchmark observes readiness, so long frames can add delay. These runs span development of the change and are not performance thresholds.

| Location | Default first | Default detail | Stream first | Stream detail |
| --- | ---: | ---: | ---: | ---: |
| Tokyo | 5.41 | 7.78 | 1.55 | 7.49 |
| Cape Town | 4.27 | 4.88 | 1.51 | 5.84 |
| Rio | 2.59 | 3.19 | 1.49 | 5.71 |
| Alps | 3.14 | 4.06 | 0.65 | 5.66 |
| Tahoe | 2.90 | 13.72 | 2.83 | 7.04 |
| Santa Cruz, survey replay | 2.56 | 3.33 | 1.73 | 22.46 |

Live Santa Cruz reached first view in 6.37 s in default mode. All nine base tiles loaded, but NOAA did not settle within the subsequent 45 s observation window. The replay above tests successful refinement independently of service latency.

With a 90 s NOAA delay, default first view took 3.72 s and streaming preview took 1.83 s. The browser check exits after all global tiles arrive. One streaming run exceeded the 45 s observation timeout despite loading all nine tiles, so the streaming number is from an isolated rerun. Fake timers also exercise the entire delay in both window modes. Empty and aborted DEM exports left nine global tiles and only AWS in the source list in both modes.

## Diagnostics and limits

In debug mode inspect `window.__tlStats.events`. The `size` field records elapsed milliseconds for Terrarium sketch/grid and NOAA grid/tile, empty and error events. Window NOAA times include queue time. A skipped survey records `noaa-skipped`. `window.__world.sources` lists contributing window sources. The Performance panel and copied diagnostics include Terrarium sketch latency and NOAA outcomes. Skipped coverage checks do not count as failed requests.

The geographic bounds and low-elevation check reject obvious gaps. They are approximate. A low inland tile inside the search bounds can still return no data. The merge feathers four cells into the base around holes and tile edges. This reduces edge discontinuities but does not reconcile vertical datums. Verify live shoreline alignment before relying on a new survey.

## International follow-up

- Use the [GEBCO 2025 grid](https://www.gebco.net/data-products-gridded-bathymetry-data/gebco2025-grid) offshore only. Its 15 arc-second spacing is about 460 m north to south. Sources nominally use mean sea level with local exceptions. Keep it out of local surf calculations. Credit the release per its public-domain terms. Pre-tile once at low zoom to avoid downloading the entire grid.
- Consider [Copernicus GLO-30](https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM) for missing land. Its 30 m surface includes buildings and trees and uses EGM2008. Apply the published modified-product credit for derived tiles. Test range reads on the [AWS distribution](https://registry.opendata.aws/copernicus-dem/) before adding another tile cache.
- Pilot [LINZ coastal 1 m DEM](https://data.linz.govt.nz/layer/122508-new-zealand-coastal-lidar-1m-dem/) within published New Zealand footprints. Credit LINZ under CC BY 4.0. Transform NZVD2016 to the local tide reference and verify overlapping soundings before using it near water. At equal area a 1 m raster has 900 times as many cells as a 30 m raster. Deliver it only at close zoom. Measure compressed bytes and cache hits before estimating hosting costs.
- Track international aerial imagery separately. Elevation must remain usable with photos disabled.
