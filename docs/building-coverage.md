# Building tag coverage

Overture release 2026-12-16.0. Each column samples one z14 tile. Percentages count features in the building layer with a field, including OSM records before deduplication. These samples describe the source data only. The renderer keeps OpenFreeMap geometry for OSM buildings and recovers tags from Overture OSM records by exact bounding-box match on the same tile grid. Duplicate tagged boxes are skipped. Overture supplies additional non-OSM footprints directly.

| Field | Santa Cruz | Lisbon | Amsterdam | Valparaíso |
|---|---:|---:|---:|---:|
| Tile | 2638/6378 | 7776/6278 | 8414/5384 | 4932/9786 |
| Features | 4098 | 5102 | 7233 | 1753 |
| class | 20.25% | 38.44% | 68.20% | 8.84% |
| subtype | 21.43% | 39.46% | 68.48% | 10.78% |
| facade_material | 0.12% | 0.04% | 0.24% | 0.06% |
| facade_color | 0.00% | 1.16% | 0.01% | 0.00% |
| roof_material | 0.00% | 2.04% | 0.07% | 0.00% |
| roof_color | 0.02% | 1.57% | 0.03% | 0.06% |
| roof_shape | 0.17% | 8.90% | 4.42% | 0.06% |
| roof_direction | 0.00% | 0.00% | 0.00% | 0.00% |
| roof_orientation | 0.00% | 0.24% | 0.00% | 0.00% |
| roof_height | 0.00% | 0.49% | 0.08% | 0.00% |
| num_floors | 2.24% | 31.50% | 8.59% | 4.73% |
| height | 76.55% | 8.06% | 88.04% | 0.06% |

OpenFreeMap 20261214_190122_pt returned 14, 95, 118 and 22 building features respectively. Features group multiple polygons. Only render_height, render_min_height, colour and hide_3d appeared. Land use and footprint estimates fill missing styles.

## Worker join check

Full geometry build with a uniform 10 m ground grid, no photos or trees. Counts refer to owned OpenFreeMap polygons, after splitting grouped features and ignoring hidden geometry. The worker retains OpenFreeMap heights and prefers explicit OpenFreeMap wall colours.

| Measure | Santa Cruz | Lisbon | Amsterdam | Valparaíso |
|---|---:|---:|---:|---:|
| Polygons queried | 3347 | 4799 | 6850 | 658 |
| Matched usable tags | 828 | 2288 | 4514 | 202 |
| Matched class | 764 | 1811 | 4416 | 134 |
| Matched roof shape | 7 | 403 | 266 | 1 |

Bounds can differ after clipping or simplification. A miss falls back to land use and footprint heuristics. Identical bounds do not guarantee identical polygons.
