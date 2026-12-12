# Build-your-world prototype (browser build)

Goal: the user picks a place (say Santa Cruz) and the browser builds that area
once; after that it loads with no network wait. Everything outside it streams
as today. No server, no new hosting: the build lives in the user's browser.

## How it works (prototype)

1. **Service worker** (`public/sw.js`) sits in front of the map-data fetches
   (page and tile workers alike). Two modes:
   - **Serve**: a request that is in a built area's cache is answered from it
     (no network). Anything else goes to the network unchanged.
   - **Record** (only while building): map-data responses are also saved into
     that area's cache (`tl-area-<id>`).
   Only static map data is recorded: terrain (AWS Terrarium, NOAA DEM), imagery
   (USGS basemap, NAIP), OpenFreeMap vector tiles, Overture footprints, canopy.
   Live data (weather, tides, buoys, aircraft, satellite clouds, search) is never
   cached: it stays live.
2. **Builder tour** (`src/sim/areaBuild.ts`): the app's own loaders decide what
   to fetch, so the builder just takes the camera over the area: a high pass
   for the horizon rings, then a serpentine grid of close stops (every 2 km, at
   ~1.8 km eye distance so buildings, trees, roads and close-up imagery load),
   waiting at each until the load queue and the terrain window are idle.
   Because it reuses the real loaders, whatever the app needs is what gets
   saved: no separate list of URLs to keep in sync.
3. **Areas list** (`src/lib/areas.ts`): name, centre, size, date, files and
   MB in localStorage; delete drops the area's cache. Asks the browser to keep
   storage (`navigator.storage.persist()`).
4. **UI**: World settings → "Your areas": size (4 / 8 / 12 km), "Build this
   area", progress with Cancel, list with Go / Rebuild / Delete, storage used.
   The place chip shows "Built" while you're inside a built area.

First visit: tile workers started before the service worker took control
can't be served by it, so "Build" reloads the page once and resumes.

## Out of the prototype (next phases)

- Phase 2: cache what the browser *computes*, not just downloads: building
  and tree meshes (detailBuild output), road graphs, wave refraction bakes,
  in IndexedDB; then a built area skips the workers too.
- Phase 3: better data than live services allow, baked into the area: 1 m
  lidar (USGS 3DEP), OSM lanes from Geofabrik extracts, Overture heights,
  bathymetry; refraction per swell direction; flood maps per tide level.
- Phase 4 (needs approval: hosting): share built areas through a cache so the
  second visitor to Santa Cruz gets it instantly.

## Risks

- OpenFreeMap's version file is cached with the area, so it keeps its tiles
  consistent; "Rebuild" picks up a newer version.
- Storage: ~50–300 MB per area; the browser may evict unless persisted.
- The tour moves the camera for a minute or two (shown as "Building…").

## Done when

- Build Santa Cruz (8 km) finishes in under ~3 min.
- After a reload inside it, nearly all map requests are served from the
  service worker and the view is complete faster than cold.
- Outside the area nothing changes. Live data stays live.
