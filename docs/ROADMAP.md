# Tideline roadmap

> Superseded by the milestones in [DESIGN.md](DESIGN.md) (M0–M5). Kept for the visual and usefulness ideas, which fold into M3–M5.

Goal: a live, beautiful, genuinely useful coastal tide viewer worth linking from a portfolio.

## Phase 1: online
- [x] `python -m tideline.build` bakes terrain, imagery and region metadata into `web/regions/<id>/`
- [x] Tides and waves as Vercel Python functions (`api/`) with edge caching
- [x] `vercel.json` rewrites the old `/api/region|terrain|imagery` paths to the static files, so the viewer is unchanged
- [ ] Deploy to Vercel, custom domain optional
- [ ] README: live link, hero GIF

## Phase 2: looks
- [ ] Sun position from the selected time (solar azimuth/elevation): lighting, shadows on cliffs, warm low sun, night
- [ ] Sky gradient and atmospheric haze that follow the sun
- [ ] Water: procedural normal-mapped waves, sun specular, Fresnel sky reflection, depth-based color and caustics in the shallows
- [ ] Moving foam lines timed to the wave period instead of a static band
- [ ] Higher-resolution imagery (NAIP ~1 m) and terrain detail near the camera
- [ ] One orchestrated intro: camera glides in from offshore on load

## Phase 3: useful
- [ ] Tidepool finder: named spots (Natural Bridges, Mitchell's Cove, Pleasure Point, Its Beach) with the next daylight low-tide windows
- [ ] Shareable URL state (time, camera, spot)
- [ ] Mobile layout: bottom sheet controls, touch orbit tuned
- [ ] Accessible time scrubbing (keyboard already works; add screen-reader summaries)

## Phase 4: better physics and more coast
- [ ] Wave forecasts (CDIP / WaveWatch III) across the timeline instead of the latest buoy reading
- [ ] More regions: Monterey, Half Moon Bay, Pacifica
