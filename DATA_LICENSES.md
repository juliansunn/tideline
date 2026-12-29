# Data and third-party licences

Tideline's own code, and the models in `public/models` (built by the Blender
scripts in `scripts/`), are under the [MIT licence](LICENSE). **That licence
does not cover the data below**, whether it is in this repository or fetched
while the app runs. If you host or fork Tideline, these terms apply to you.

This is a summary to help you, not legal advice. Terms change: check the source.
The same list, for visitors, is `app/credits/page.tsx`; keep the two in step.

## If your use is commercial

These need replacing, or a licence from the provider:

| Source | Used for | Where |
| --- | --- | --- |
| [Open-Meteo](https://open-meteo.com/en/terms) free API | Weather and wave forecasts | `src/data/openmeteo.ts` |
| [EOX Sentinel-2 cloudless](https://cloudless.eox.at/documentation/license) | Distant land in the US, and all land outside it | `src/data/imagery.ts` |
| [Kitsap Transit](https://www.kitsaptransit.com/privacy-policy) schedules | Ferries in Puget Sound | `public/harbour/puget.json` |

## Data in this repository

| Files | Source | Terms |
| --- | --- | --- |
| `public/boats/` | OpenStreetMap, via Geofabrik | © OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/1-0/) |
| `public/harbour/` (routes out of marinas) | OpenStreetMap, via OpenFreeMap | © OpenStreetMap contributors, ODbL |
| `public/harbour/` (ferries) | The agencies' published GTFS schedules | Each agency's own terms: see below |
| `src/data/bridges.json` | OpenStreetMap and Wikidata | © OpenStreetMap contributors, ODbL; Wikidata is CC0 |
| `public/catalog/` | NOAA CO-OPS and NDBC, Natural Earth; tide constants packaged by [@neaps/tide-database](https://github.com/neaps/tide-database) (MIT) | Public domain |
| `public/sky/moon.jpg` | LROC WAC mosaic | Credit NASA/GSFC/Arizona State University |
| `public/draco/` | [Draco](https://github.com/google/draco) decoder | Apache-2.0 (`public/draco/LICENSE`) |
| `docs/bench/ocean/references.jpg` | Two photographs | CC BY 2.0, credited in `docs/bench/ocean/README.md` |

ODbL is share-alike: if you change these OpenStreetMap-derived files and publish
the result, publish it under ODbL too, with the credit.

**Ferry schedules.** San Diego MTS and Kitsap Transit publish terms that allow
redistribution "as is", and can withdraw it; Kitsap's prohibit commercial use
without written permission. We have not confirmed redistribution terms for SF Bay
Ferry, Golden Gate Ferry, Washington State Ferries, King County Water Taxi or
Catalina Express. Agencies' names are used only to say whose schedule it is.
Schedules go out of date; don't plan a trip with them.

## Services the app calls

No keys are needed, but these are shared services with limits. A busy site
should run its own copies or pay for a plan.

| Service | Used for | Terms and limits |
| --- | --- | --- |
| [OpenFreeMap](https://openfreemap.org/) | Map tiles | Credit © OpenMapTiles and OpenStreetMap (ODbL) |
| [Overture Maps](https://docs.overturemaps.org/attribution/) | More buildings; stop signs, signals, hydrants, benches and bins while driving | ODbL, credit OpenStreetMap contributors and Overture Maps Foundation |
| [Overpass](https://wiki.openstreetmap.org/wiki/Overpass_API) | Traffic signs and signals | ODbL; fair use |
| [Photon](https://photon.komoot.io/) | Place search | Fair use; heavy use is throttled |
| [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) | Search when Photon is down | At most 1 request a second, no autocomplete, identify your app, cache results |
| [Open-Meteo](https://open-meteo.com/en/terms) | Forecasts | CC BY 4.0 with a visible link; free API is **non-commercial**, under 10,000 calls a day |
| [EOX](https://cloudless.eox.at/documentation/license) | Satellite imagery | CC BY-NC-SA 4.0: **non-commercial** |
| [adsb.lol](https://www.adsb.lol/docs/open-data/api/) | Live aircraft | ODbL; 500 requests a day per IP address, or per key (`ADSB_LOL_KEY`) at its own limit |
| [adsbdb](https://github.com/mrjackwills/adsbdb) | Aircraft and route details | Its route data may not be copied into other databases without permission |
| USGS, NOAA, NWS, NASA GIBS, USFS/MRLC | Imagery, elevation, tides, buoys, alerts, clouds, tree cover | US government data; please credit |
| [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/) | Rain radar | Shared service: keep the request limits in `src/data/radar.ts` |
| [Terrain Tiles on AWS](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) | Elevation inland and far away | Credit its sources |

**Hosting your own copy:** change `USER_AGENT` in `src/data/net.ts` to name your
site, so providers contact you and not this project. Keep the credit line on
screen (`src/components/MapCredits.tsx`).
