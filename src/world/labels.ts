// Place labels on the globe: towns, peaks, water bodies, parks and points of
// interest from OpenFreeMap vector tiles (OpenMapTiles schema, OSM data).
// 3d-tiles-renderer's MVTAnnotationsPlugin picks which ones fit on screen and
// settles them onto the terrain; we draw them as HTML so they stay crisp,
// styled and clickable.
import * as THREE from 'three';
import * as Plugins from '3d-tiles-renderer/plugins';
import { MVTAnnotationsDriver, MVTAnnotationsPlugin } from '3d-tiles-renderer/plugins';

// Exported by the package but missing from its type declarations (0.5.4).
const MVTOverlay = (Plugins as unknown as { MVTOverlay: new (o: { url: string; levels?: number }) => object }).MVTOverlay;

// OpenFreeMap publishes dated tile builds; ask its TileJSON for the current one.
const OFM_FALLBACK = 'https://tiles.openfreemap.org/planet/20261122_124456_pt/{z}/{x}/{y}.pbf';
export async function currentTilesUrl(): Promise<string> {
  try {
    const j = (await (await fetch('https://tiles.openfreemap.org/planet')).json()) as { tiles?: string[] };
    return j.tiles?.[0] ?? OFM_FALLBACK;
  } catch {
    return OFM_FALLBACK;
  }
}

export type Place = { kind: string; name: string; props: Record<string, unknown>; lat: number; lon: number };

type Annotation = { id: string; position: THREE.Vector3; lat: number; lon: number; layer: string; properties: Record<string, unknown> };

const PLACE_RANK: Record<string, number> = { country: 0, state: 2, city: 4, town: 14, village: 30, suburb: 34, hamlet: 44 };
const POI_OK = new Set(['beach', 'lighthouse', 'harbor', 'marina', 'park', 'attraction', 'museum', 'stadium', 'college', 'campsite', 'viewpoint', 'zoo', 'information', 'ferry_terminal', 'aerialway', 'golf']);

function kindOf(layer: string, p: Record<string, unknown>) {
  if (layer === 'place') return String(p.class ?? 'place');
  if (layer === 'mountain_peak') return p.class === 'volcano' ? 'volcano' : 'peak';
  if (layer === 'water_name') return 'water';
  if (layer === 'aerodrome_label') return 'airport';
  if (layer === 'park') return 'park';
  return String(p.subclass ?? p.class ?? layer);
}

class HtmlDriver extends MVTAnnotationsDriver {
  shown = new Map<string, { a: Annotation; el: HTMLElement; rank: number; w: number }>();
  constructor(private host: HTMLElement, private onPick: (p: Place) => void) {
    super();
  }
  filterAnnotation(layer: string, p: Record<string, unknown>, type: number) {
    if (type !== 1 || !(p['name:en'] ?? p.name)) return false;
    if (layer === 'place') return String(p.class) in PLACE_RANK;
    if (layer === 'poi') return POI_OK.has(String(p.class)) && Number(p.rank ?? 99) <= 25;
    return layer === 'mountain_peak' || layer === 'water_name' || layer === 'aerodrome_label' || layer === 'park';
  }
  getAnnotationRank(a: Annotation) {
    const p = a.properties;
    const r = Number(p.rank ?? 10);
    switch (a.layer) {
      case 'place': return (PLACE_RANK[String(p.class)] ?? 40) + r;
      case 'water_name': return 10 + r;
      case 'mountain_peak': return 24 + r * 2;
      case 'aerodrome_label': return 40;
      case 'park': return 50 + r;
      default: return 60 + r;
    }
  }
  onPointsUpdate(added: Annotation[], removed: Annotation[]) {
    for (const a of removed) {
      this.shown.get(a.id)?.el.remove();
      this.shown.delete(a.id);
    }
    for (const a of added) {
      const p = a.properties;
      const kind = kindOf(a.layer, p);
      const name = String(p['name:en'] ?? p.name);
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `wl wl-${a.layer === 'place' ? 'place wl-' + kind : kind}`;
      const ele = Number(p.ele_ft ?? 0);
      el.textContent = (a.layer === 'mountain_peak' ? '▲ ' : '') + name + (ele ? ` ${ele.toLocaleString()} ft` : '');
      el.onclick = (e) => {
        e.stopPropagation();
        this.onPick({ kind, name, props: p, lat: a.lat, lon: a.lon });
      };
      this.host.appendChild(el);
      this.shown.set(a.id, { a, el, rank: this.getAnnotationRank(a), w: el.textContent.length * 6.8 + 12 });
    }
  }
  /** Follow the camera every frame. */
  // Long names can still collide (the plugin reserves a fixed radius per
  // point): place the most important first and hide any that overlap.
  place(camera: THREE.Camera, frame: THREE.Matrix4, w: number, h: number) {
    const v = new THREE.Vector3();
    const taken: Array<[number, number, number, number]> = [];
    const items = [...this.shown.values()].sort((p, q) => p.rank - q.rank);
    for (const { a, el, w: lw } of items) {
      v.copy(a.position).applyMatrix4(frame).project(camera);
      const x = ((v.x + 1) / 2) * w, y = ((1 - v.y) / 2) * h;
      const box: [number, number, number, number] = [x - lw / 2, y - 18, x + lw / 2, y];
      const hit = v.z > 1 || taken.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]);
      el.style.display = hit ? 'none' : '';
      if (hit) continue;
      taken.push(box);
      el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    }
  }
  dispose() {
    for (const { el } of this.shown.values()) el.remove();
    this.shown.clear();
  }
}

export function createLabels(url: string, host: HTMLElement, camera: THREE.Camera, onPick: (p: Place) => void) {
  const driver = new HtmlDriver(host, onPick);
  const overlay = new MVTOverlay({ url, levels: 15 });
  const plugin = new MVTAnnotationsPlugin({ overlay, camera, driver, resolution: 40 });
  return { plugin, driver };
}
