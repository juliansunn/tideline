// Byte codes shared with BUILDING_FS. Explicit tags take precedence over land use.
const materials = new Map(Object.entries({
  brick: 1, concrete: 2, glass: 3, metal: 4, steel: 4, plaster: 5, stucco: 5,
  stone: 6, wood: 7, timber_framing: 7,
}));
type Tags = Record<string, unknown>;
function kind(tag: unknown, area: number, h: number) {
  switch (tag) {
    case 'house': case 'detached': case 'terrace': case 'garage': case 'semidetached_house': return 0;
    case 'apartments': case 'hotel': case 'dormitory': return 1;
    case 'residential': return h <= 8 && area < 350 ? 0 : 1;
    case 'office': return 2;
    case 'commercial': return h <= 9 ? 3 : 2;
    case 'shop': case 'retail': case 'supermarket': case 'mall': return 3;
    case 'industrial': case 'warehouse': case 'factory': case 'hangar': case 'shed': return 4;
    case 'school': case 'hospital': case 'church': case 'mosque': case 'civic': case 'education': case 'religious': return 5;
    default: return undefined;
  }
}
export function buildingStyle(tags: Tags, landuse: unknown, area: number, h: number, aspect: number) {
  const fallback = h <= 8 ? (area < 350 ? 0 : area > 1200 || aspect > 3 ? 4 : 3) : h >= 36 || area > 1200 ? 2 : 1;
  const type = kind(tags.class, area, h) ?? kind(tags.subtype, area, h) ?? kind(landuse, area, h) ?? fallback;
  const material = materials.get(String(tags.facade_material)) ?? 0;
  const floors = Number(tags.num_floors);
  const floor = floors > 0 ? Math.max(25, Math.min(60, Math.round(h * 10 / floors))) : type < 2 ? 30 : type === 4 ? 50 : 36;
  return { type, material, floor };
}

// OpenFreeMap groups many disjoint OSM footprints under one feature, so match
// each polygon separately. Require exact bounds on the shared z14 tile grid.
// A repeated box is ambiguous (e.g. stacked building parts). Leave it unstyled.
export class FootprintTags {
  private readonly boxes = new Map<string, Tags | null>();

  add(bounds: number[], tags: Tags) {
    const key = bounds.join(',');
    this.boxes.set(key, this.boxes.has(key) ? null : tags);
  }

  match(x0: number, y0: number, x1: number, y1: number) {
    return this.boxes.get(x0 + ',' + y0 + ',' + x1 + ',' + y1) ?? undefined;
  }
}

// OSM roof:direction points downhill. Tile-local z increases southward.
export function towerSlope(points: {x: number; z: number}[], tags: Tags, bottom: number, top: number) {
  const rise = Number(tags.roof_height), angle = Number(tags.roof_direction) * Math.PI / 180;
  if (tags.roof_shape !== 'skillion' || !Number.isFinite(angle) || !(rise >= 15 && rise < top - bottom)) return;
  const dx = Math.sin(angle), dz = -Math.cos(angle);
  const project = (x: number, z: number) => x * dx + z * dz;
  let lo = Infinity, hi = -Infinity;
  for (const p of points) {
    const d = project(p.x, p.z);
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  if (hi - lo < 0.1) return;
  return {
    height: (x: number, z: number) => top - rise * (project(x, z) - lo) / (hi - lo),
    along: (x: number, z: number) => x * dz - z * dx,
  };
}
