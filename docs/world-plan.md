# Tideline as an explorable world: plan (draft, 2026-12-01)

Goal: a semi-realistic, explorable US-wide world with live data. Coasts are
still the main focus, but you can now fly inland, see the mountains behind
a beach, and ask "what is that?" about anything you see. Free public data
only. Plan only; nothing in this doc is built yet.

What we have today: a 3×3 tile window of terrain (NOAA DEM + NAIP imagery)
that streams as you move; refraction-baked waves (WebGPU); tide, swell and
weather data; local runup; and a 2D national map.

## Recommended order
| # | Phase | Why first / depends on | Size |
|---|---|---|---|
| A | Horizon and endless terrain (LOD) | Everything else builds on it (flight, land detail, labels) | 1-2 wk |
| B | Labels + hover/click identify, free-flight camera | A cheap win: makes the world readable | ~1 wk |
| C | Land detail: buildings, trees, ground textures | Needs A's tiles; the biggest visual gain | 2-3 wk |
| D | Ocean currents layer | Independent; uses the same particle system as wind | ~1 wk |
| E | Vessels (plane first, then boat) | Needs A (speed) and B (identify) | 1-2 wk |
| F | Wave realism step 3: per-frame GPU sim | Decision point; needs a renderer port | 2-3 wk |
| G | More data layers | An ongoing catalogue, one layer at a time | per layer |

## Architecture (decided 2026-12-01)
- Engine: Three.js + 3d-tiles-renderer (NASA-AMMOS, Apache-2.0). It streams
  tiled terrain and imagery on a WGS84 globe with seamless LOD from orbit to
  street level, and has globe controls, vector-tile labels, overlays, and
  optional Cesium ion / Google 3D Tiles plugins. Because it's plain Three.js,
  our water, wave, sky and flood shaders can move into it.
- Why not CesiumJS: it's also free and open source (gods-eye-view uses it),
  but it has its own renderer, so our water and waves would need a rewrite
  or a second canvas. Its free hosted data (Cesium ion Community) is
  non-commercial only, with quotas.
- Google Photorealistic 3D Tiles: paid per use beyond a small free
  allowance, with strict terms. Kept as an optional plugin, not the base.
- Free data in the prototype (`/world`, local and preview only):
  - terrain: AWS Terrain Tiles (Terrarium);
  - imagery: NASA GIBS Blue Marble from far away, USGS orthoimagery up close;
  - lighting: the real sun position for the current moment;
  - sea surface: wrapped onto the ellipsoid.

## Status (2026-12-01)
Built, on the home page (preview):
- the globe;
- place labels with cards;
- live GOES-West clouds;
- surf-coloured coast;
- tap anywhere for conditions now;
- NOAA HF-radar currents;
- buildings and trees from OSM;
- ground detail;
- search with fly-to.

The 2D map moved to `/map`. Next: bring the 3D wave/tide/runup renderer into
the globe when zoomed into a coast (today a card links to it), then vessels.

## Pivot (2026-12-01, later): option A
The globe home page (3d-tiles-renderer) was rolled back: it lost the coast
simulation and its terrain looked worse (~30 m Terrarium vs NOAA 3 m + NAIP).
New direction: keep the coast engine (src/sim, explore mode) as the core and
grow it outward. The globe is parked at `/world` (non-production).
1. Horizon rings in the engine: Terrarium terrain + USGS imagery in two
   rings (~60 m to ±32 km, ~500 m to ±250 km) around the 3×3 window, with
   Earth curvature, a distant sea and long-range haze. Done when the Santa
   Lucia range and the far side of Monterey Bay show from Santa Cruz.
2. Zoom out continuously: the camera can rise above the window; above a
   height the near window fades and the rings carry the view; the 2D map
   becomes the top of the same zoom.
3. Port the globe's layers into the engine as toggles: labels, currents,
   buildings/trees, live clouds, search fly-to.
4. Vessels (helicopter, balloon, UFO) on the engine's camera.

## A. Horizon and endless terrain
Problem: the world ends at the 3×3 window, so looking down a coast you see
haze instead of mountains.
- Keep today's high-res window as the near field. Add far-field rings of
  coarser tiles out to the horizon (a quadtree or clipmap: each ring at half
  the resolution of the one inside it).
- Terrain: AWS Terrain Tiles (Terrarium PNG, global, free, no key) for the
  far field; today's NOAA/3DEP DEM for the near field. Imagery: NAIP for
  the near rings, a coarser mosaic further out (check the licence).
- Earth curvature, atmospheric scattering and a distant-sea plane that
  blends into the sky. Distant water uses shading only (no waves).
- Streaming: a priority queue by screen-space error, a cache in IndexedDB,
  and terrain decoding in workers (the same pattern as the wave worker).
- Done when: from Santa Cruz looking southeast you see the Santa Lucia
  range and the far side of Monterey Bay; flying at 300 km/h never shows
  holes; 60 fps on the M5 and 30+ fps on a phone.
- Risk: seams between rings (fix with skirts and geomorphing); memory on
  phones (cap the ring count by tier).

## B. Labels, identify, fly camera
- Place data: USGS GNIS (public domain: summits, capes, beaches, bays,
  towns), plus OSM for points of interest and town names. Pre-bake per tile
  into a small binary index, served from our CDN like the coast catalogue.
- Hover or tap: ray-march to the terrain (already exists), then find the
  nearest named feature or building footprint. A card shows the name,
  elevation, distance and live data where we have it (tide, surf,
  weather).
- Labels: decluttered by priority and distance (peaks and cities far away,
  beaches and streets up close), drawn as screen-space DOM or SDF text.
- Fly camera: free 6-DOF flight with keyboard, gamepad and touch sticks.
  Vessels (E) are presets of this camera with physics added.

## C. Land detail
- Buildings: Overture Maps or Microsoft US Building Footprints (ODbL),
  extruded by OSM/Overture height (or a default from the footprint area).
  Only within ~3 km; instanced and merged per tile; roofs coloured from
  NAIP. Lit by the same sun, with night window glow replacing today's
  streetlight hack.
- Trees: land cover from NLCD (30 m) or ESA WorldCover (10 m), plus canopy
  height (the Meta/WRI 1 m global map on AWS open data; check the licence).
  Instanced impostor trees, density from cover, height from canopy. Fade to
  a textured canopy beyond ~1.5 km.
- Ground: detail textures by land-cover class (rock, sand, grass, scrub,
  urban), blended under NAIP so close-ups aren't blurry pixels.
- Risk: draw calls and memory (needs GPU instancing and an LOD per tile);
  coverage gaps in footprint heights.

## D. Ocean currents
Would it help? Yes, for three reasons: (1) people can see why water moves
(rip-prone spots, tidal races in harbour mouths, the California Current);
(2) currents change the waves (an opposing current steepens them and they
break earlier; good for the breaker realism goal); (3) it's a live-data
layer few tools show in 3D.
- Data (free):
  - Open-Meteo marine API: ocean current velocity and direction. We already
    use Open-Meteo, so this is the easiest start, but it's coarse.
  - IOOS HF radar: hourly surface currents at 1-6 km along most of the US
    coast. The best near-shore source.
  - NOAA operational forecast systems (SFBOFS, CBOFS, WCOFS and others):
    harbour-scale forecast currents.
  - Tidal currents: NOAA current-prediction harmonics, baked offline like
    the tide harmonics (no bulk CO-OPS calls).
- Display: flow particles and streaklines on the water surface (a GPU
  particle pass that reuses the wind animation), plus arrows in the probe.
- Physics follow-up: Doppler-shifted dispersion and wave-current refraction
  in the bake (the GPU eikonal can take a current term), and rip
  indicators where the current points offshore through the surf zone.

## E. Vessels
Start with a plane, then add a boat. Later options: a drone, a surfboard
(rides the baked swell) and a kayak.
- Plane: arcade flight model (lift, drag, bank-to-turn), terrain collision,
  chase and cockpit cameras. It needs A's far field to feel endless.
- Boat: samples the wave surface on the CPU (a JS port of the shader's wave
  sum, reading the baked fields), so it pitches and rolls on the real swell.
  Wake and spray are drawn in the water shader.
- Interaction: hover and click work the same as in B while you move. "Go
  here" autopilot to a chosen spot.
- Models: simple low-poly glTF that we author ourselves (no third-party
  game assets).
- Reference: gods-eye-view (Cesium + Google 3D Tiles) does cockpit rides of
  live flights. We use it only as a UX reference; we keep our own renderer
  so water, waves and lighting stay ours, and we avoid the 3D Tiles API costs
  and licence terms.

## F. Waves step 3: per-frame GPU simulation
Breaking today: depth limit plus Miche steepness, wind-adjusted, on top of
refraction (shipped 2026-12-01). Still missing:
- Wave set-up, rip currents and longshore flow, and real refraction of each
  wave group. These need a time-stepping solver (Boussinesq or shallow
  water on a ~5 m grid near shore) running every frame on the GPU.
- That means moving the renderer to three's WebGPURenderer (porting ~750
  lines of GLSL to TSL) or sharing a WebGPU device with WebGL. Decide after A
  and C, since both touch the same shaders.

## G. Data layers (beyond traffic and flights)
Each one is a toggle with its own legend; the catalogue lives on the 2D map
and in the 3D view:
- Ocean: sea surface temperature (NOAA CoastWatch, Open-Meteo), currents
  (D), buoys (have), rip-current risk (NWS surf zone forecast), water
  quality and beach advisories (EPA BEACON and state feeds; patchy),
  marine protected areas (NOAA MPA inventory), kelp canopy (where open data
  exists).
- Weather: radar (NOAA MRMS), lightning, wind particles, fog, air quality
  (Open-Meteo air quality), wildfire hotspots (NASA FIRMS).
- Land: river gauges (USGS Water Services), snow (SNOTEL), trails (OSM),
  parks (PAD-US), coastal erosion and sea-level-rise scenarios (USGS, NOAA).
- Sky: stars, planets and the ISS pass (our astro code already does the sun
  and moon).

## Phone notes
Shipped 2026-12-01: folded HUD details, a chart toggle, side-by-side panels
and a hide-UI button. Next: a bottom-sheet layout for the probe, a
thumb-reachable fly control for E, and the far-field ring count capped by
tier.

## Decisions (2026-12-01)
1. Renderer: our own Three.js engine. Goal: no "click a coast" step. Open
   on a 3D view of the whole US and zoom anywhere continuously, from the
   continent down to a beach. The 2D map becomes the zoomed-out level of
   the same world (phase A grows to cover the continent-scale levels).
2. Vessels: helicopter (hover, fits the coast), hot air balloon (drifts on
   the live wind), alien UFO (fast, arcade). They replace the plane/boat
   order in E.
3. Layers first: ocean currents (D), landmark labels and mapped points (B),
   buildings, trees and ground textures (C).
4. Phone: open.
