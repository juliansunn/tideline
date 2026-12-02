# Streaming / LOD bench

`node scripts/lod-bench.mjs [--cpu 4] [--out file.json]` against `next dev`.
Runs (Santa Cruz): cold load at the beach; zoom 60 km → 300 m; low pass at
450 m over town and hills (6 km in 40 s); cruise at 3 km (10 km in 40 s).
"Pops" = visible swaps: `ground` (height under a fixed point jumps between
frames, m incl. exaggeration), `detail-rebuild` (buildings/trees rebuilt in
view; size = how far they moved, m), `ringNN` (horizon ring swapped in view).

## Baseline 2026-12-02 (M-series laptop, headless Chrome/Metal)

| run | first view s | settle s | p95 ms | frames >50 ms | worst pop |
|---|---|---|---|---|---|
| cold-beach | 1.3 | 3.1 | 18 | 2 | trees moved 9 m |
| zoom-in | 2.1 | — | 19 | 2 | ground jump 33 m |
| low-pass | 1.4 | — | 20 | 6 | ground jump 4 m |
| cruise | 1.2 | 0.2 | 28 | 30 | 31 rebuilds, trees moved up to 85 m |

4× CPU throttle (phone stand-in): p95 59–129 ms, 59–269 frames over 50 ms,
stalls up to 0.75 s, cold settle 8.8 s, ground jump on zoom 60 m.

Triangles per frame ≈ 5–8 M: window terrain + water ≈ 2.9 M (full resolution
across all 9 tiles regardless of distance), horizon rings 1.1 M (drawn even
under the holes), buildings 0.6 M, trees 0.5 M. JS heap ≈ 640 MB.

Files: baseline-desktop.json, baseline-cpu4.json.
