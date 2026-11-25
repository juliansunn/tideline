# Tideline

Watch the tide move across a real coastline. Tideline puts NOAA tide predictions
and live wave-buoy readings on seamless land and seafloor elevation, then shows
where the water is, where waves wash up, and which reefs and tidepools are
exposed, for any moment over the next four days.

Santa Cruz is the first region.

```
pip install -r requirements.txt   # numpy and Pillow, nothing else
python -m tideline                # downloads data once, opens http://127.0.0.1:8000
python -m tideline --demo         # offline, synthetic coast and tides
```

The first real run downloads about 4 MB of elevation and 3 MB of imagery into
`data/`. Later runs start instantly. `--refresh` downloads again.

## Using it

- **Drag** to orbit, **right-drag** or **Shift-drag** to pan, **scroll** or **pinch** to zoom.
- **Drag along the tide curve** (or use the arrow keys) to move through time.
  **Play** runs the tide forward, and **Now** goes back to live.
- **Click a spot** to get its elevation and when the tide or waves will reach it
  in the next 24 hours.
- **Layers & waves** turns layers on and off and overrides the buoy's wave height
  and period.

Map key:

| Colour | Meaning |
| --- | --- |
| Blue water | Sea at the selected tide, connected to the ocean |
| White foam | Wave runup: where swash reaches above the still-water line |
| Amber hatching | Intertidal zone that is dry now but covered at an average high tide |
| Slate | Ground below the water level that the sea can't reach (ponds, lots behind berms) |

## How it works

```
NOAA CO-OPS ─ tide predictions (MLLW) ─┐
NDBC/CDIP buoys ─ wave height, period ─┼─► Python server ─► browser (WebGL2)
NOAA NCEI CUDEM ─ land + seafloor ─────┤     cache + API      flood fill + render
USGS NAIP ─ aerial imagery ────────────┘
```

**One datum.** Every height is metres above MLLW at the region's tide station.
CUDEM is published in NAVD88. The region config stores how far NAVD88 sits from
MLLW (from the station's NOAA datum sheet), and the server shifts the grid once.

**Connected flooding.** A flat water plane floods every low spot. Tideline
instead spreads water outward from the open sea, cell by cell, through ground
below the tide level. A pond behind a berm stays dry until the berm is overtopped.

**Wave runup.** The Stockdon et al. (2006) formula gives R2%, the height reached
by the top 2% of waves. It uses the offshore wave height (times a bay shelter
factor), the wave period and the foreshore slope. The swash zone spreads from
the waterline up to tide + R2%, at most 90 m inland, and animates at the wave
period.

**Tides between turns.** Santa Cruz is a NOAA subordinate station that only
publishes highs and lows, so the curve between them uses the standard
half-cosine interpolation. Harmonic stations use NOAA's 6-minute curve directly.

## Layout

```
tideline/        Python server (standard library + numpy + Pillow)
  regions.py     bounding box, station, datums, buoys per region
  tides.py       NOAA predictions and interpolation
  waves.py       NDBC parsing and Stockdon runup
  terrain.py     CUDEM elevation and NAIP imagery download and cache
  demo.py        synthetic coast for --demo
  server.py      /api/region, /api/terrain.f32, /api/imagery.jpg, /api/tides, /api/waves
web/             static viewer, no build step, no libraries
  scene.js       WebGL2 terrain and water, orbit camera, picking
  flood.js       connected flood fill and runup zone
  chart.js       tide timeline
  physics.js     tide interpolation, Stockdon, wet spans
tests/
```

Tests: `python -m unittest discover -s tests` and `node --test tests/web.test.mjs`.

## Adding a region

Add a `Region` to `tideline/regions.py`: a bounding box (keep it within about
10 km of the tide station), the station id, its datums from
`https://tidesandcurrents.noaa.gov/datums.html?id=<station>`, nearby buoys, a
typical beach slope, and a camera position. Then run
`python -m tideline --region <id>`.

## Limits

- One tide station drives the whole region. Tides change phase and range along
  a coast. Over larger areas, interpolate between gauges or use NOAA's
  STOFS water-level forecasts.
- Waves stay at the latest buoy reading for the whole timeline. Wave forecasts
  (WaveWatch III, CDIP nowcasts) are the next step.
- The shelter factor stands in for wave refraction into Monterey Bay.
- No storm surge, river flow or sand movement. Not for navigation or safety
  decisions.

## Deploy

The hosted version needs no long-running server. Bake the region once, then deploy:

```
python -m tideline.build          # writes web/regions/santa-cruz/
vercel deploy
```

`web/` is served as static files. `vercel.json` maps `/api/region`, `/api/terrain.f32` and
`/api/imagery.jpg` to the baked files, and `api/tides.py` and `api/waves.py` run as Python
functions with edge caching (3 h for tides, 15 min for waves).

## Data

- Tide predictions: NOAA CO-OPS, public domain.
- Elevation: NOAA NCEI Continuously Updated DEM (CUDEM) 1/9 arc-second, public domain.
- Imagery: USDA NAIP via USGS The National Map, public domain.
- Waves: NOAA NDBC and Scripps CDIP buoys.
