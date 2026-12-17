// Place labels for explore mode: towns, peaks, water, parks, airports and
// points of interest from OpenFreeMap vector tiles (OpenMapTiles schema, OSM
// data, free, no key). Tiles are picked by how far the camera is (cities from
// high up, beaches and viewpoints close in), drawn as HTML that follows the
// camera every frame, and decluttered by importance.

import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import type { Scene } from './scene';
import type { CameraMove } from './camera';

const OFM_FALLBACK = 'https://tiles.openfreemap.org/planet/20261122_124456_pt/{z}/{x}/{y}.pbf';
export async function tilesUrl(): Promise<string> {
  try {
    const j = (await (await fetch('https://tiles.openfreemap.org/planet')).json()) as { tiles?: string[] };
    return j.tiles?.[0] ?? OFM_FALLBACK;
  } catch {
    return OFM_FALLBACK;
  }
}

export type LabelPick = { name: string; kind: string; lat: number; lon: number };

const PLACE_RANK: Record<string, number> = { country: 0, state: 2, city: 4, town: 14, village: 30, suburb: 34, hamlet: 44 };
const POI_OK = new Set(['beach', 'lighthouse', 'harbor', 'marina', 'attraction', 'museum', 'stadium', 'college', 'campsite', 'viewpoint', 'zoo', 'ferry_terminal', 'golf']);
const MAX_TILES = 120;

type Label = {
  id: string; name: string; kind: string; layer: string; rank: number; lat: number; lon: number;
  el: HTMLButtonElement | null; w: number; h: number | null; hKey: number;
  /** behind terrain as seen from the eye (re-checked every few frames) */
  hidden: boolean; checked: number;
};

function kindOf(layer: string, p: Record<string, unknown>) {
  if (layer === 'place') return String(p.class ?? 'place');
  if (layer === 'mountain_peak') return p.class === 'volcano' ? 'volcano' : 'peak';
  if (layer === 'water_name') return 'water';
  if (layer === 'aerodrome_label') return 'airport';
  if (layer === 'park') return 'park';
  return String(p.subclass ?? p.class ?? layer);
}

function keep(layer: string, p: Record<string, unknown>) {
  if (layer === 'place') return String(p.class) in PLACE_RANK;
  if (layer === 'poi') return POI_OK.has(String(p.class)) && Number(p.rank ?? 99) <= 25;
  return layer === 'mountain_peak' || layer === 'water_name' || layer === 'aerodrome_label' || layer === 'park';
}

function rankOf(layer: string, p: Record<string, unknown>) {
  const r = Number(p.rank ?? 10);
  switch (layer) {
    case 'place': return (PLACE_RANK[String(p.class)] ?? 40) + r;
    case 'water_name': return 10 + r;
    case 'mountain_peak': return 24 + r * 2;
    case 'aerodrome_label': return 40;
    case 'park': return 50 + r;
    default: return 60 + r;
  }
}

export class Labels {
  private url: Promise<string> = tilesUrl();
  private tiles = new Map<string, string[] | null>(); // tile key → label ids (null while loading)
  private labels = new Map<string, Label>();
  private refs = new Map<string, number>();
  private host: HTMLDivElement;
  private wanted = '';
  enabled = true;

  constructor(private scene: Scene, parent: HTMLElement, private onPick: (l: LabelPick) => void) {
    this.host = document.createElement('div');
    this.host.className = 'world-labels';
    // Right after the canvas, so the panels (later in the page) stay on top.
    if (scene.canvas.parentElement === parent) scene.canvas.after(this.host);
    else parent.appendChild(this.host);
    // Scrolling over a label zooms the view, as anywhere else on it.
    this.host.addEventListener('wheel', (e) => {
      e.preventDefault();
      scene.canvas.dispatchEvent(new WheelEvent('wheel', e));
    }, { passive: false });
    const o = { capture: true, signal: this.off.signal };
    scene.canvas.addEventListener('pointerdown', () => { this.pressed = null; }, o);
    scene.canvas.addEventListener('tap', (e) => {
      if (!this.pressed) return;
      e.stopImmediatePropagation();
      this.pressed();
      this.pressed = null;
    }, o);
  }

  /** Which tiles to show: a 3×3 block at a zoom that suits the camera's
   *  distance, plus a coarser block for the big names further off. */
  private want(lon: number, lat: number, distance: number) {
    const z = Math.max(3, Math.min(14, Math.floor(Math.log2(40_075_000 / distance)) + 2));
    const keys: string[] = [];
    for (const zz of [z, Math.max(2, z - 3)]) {
      const n = 2 ** zz;
      const cx = Math.floor(((lon + 180) / 360) * n);
      const r = (lat * Math.PI) / 180;
      const cy = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const y = cy + dy;
          if (y < 0 || y >= n) continue;
          keys.push(`${zz}/${(((cx + dx) % n) + n) % n}/${y}`);
        }
    }
    return keys;
  }

  private async load(key: string) {
    this.tiles.set(key, null);
    const [z, x, y] = key.split('/').map(Number);
    const url = (await this.url).replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
    const ids: string[] = [];
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(String(r.status));
      const vt = new VectorTile(new PbfReader(new Uint8Array(await r.arrayBuffer())));
      const n = 2 ** z;
      for (const layer of ['place', 'water_name', 'mountain_peak', 'aerodrome_label', 'park', 'poi']) {
        const L = vt.layers[layer];
        if (!L) continue;
        for (let i = 0; i < L.length; i++) {
          const f = L.feature(i);
          if (f.type !== 1) continue;
          const p = f.properties as Record<string, unknown>;
          const name = String(p['name:en'] ?? p.name ?? '');
          if (!name || !keep(layer, p)) continue;
          const pt = f.loadGeometry()[0]?.[0];
          if (!pt) continue;
          const mx = (x + pt.x / L.extent) / n, my = (y + pt.y / L.extent) / n;
          const lon = mx * 360 - 180;
          const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
          const kind = kindOf(layer, p);
          const id = `${layer}:${name}:${lat.toFixed(2)}:${lon.toFixed(2)}`;
          ids.push(id);
          this.refs.set(id, (this.refs.get(id) ?? 0) + 1);
          if (this.labels.has(id)) continue;
          const ele = layer === 'mountain_peak' ? Number(p.ele_ft ?? 0) : 0;
          const text = (layer === 'mountain_peak' ? '▲ ' : '') + name + (ele ? ` ${ele.toLocaleString()} ft` : '');
          this.sorted = null;
          this.labels.set(id, { id, name: text, kind, layer, rank: rankOf(layer, p), lat, lon, el: null, w: text.length * 6.8 + 12, h: null, hKey: -1, hidden: false, checked: -99 });
        }
      }
    } catch {
      // A missing tile just has no labels.
    }
    if (!this.tiles.has(key)) return; // dropped meanwhile
    this.tiles.set(key, ids);
  }

  private drop(key: string) {
    for (const id of this.tiles.get(key) ?? []) {
      const n = (this.refs.get(id) ?? 1) - 1;
      if (n > 0) { this.refs.set(id, n); continue; }
      this.refs.delete(id);
      this.labels.get(id)?.el?.remove();
      this.labels.delete(id);
      this.sorted = null;
    }
    this.tiles.delete(key);
  }

  /** What a tap does if it began on a label. */
  private pressed: (() => void) | null = null;
  private off = new AbortController();

  private element(l: Label) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `wl wl-${l.layer === 'place' ? 'place wl-' + l.kind : l.kind}`;
    el.textContent = l.name;
    const pick = () => { if (!this.scene.flying) this.onPick({ name: l.name.replace(/^▲ /, ''), kind: l.kind, lat: l.lat, lon: l.lon }); };
    // A label is in the way of the map, not a hole in it: drags that
    // start on one go to the canvas (nav.ts), and a tap there comes back.
    const canvas = this.scene.canvas;
    el.onpointerdown = (e) => { canvas.dispatchEvent(new PointerEvent('pointerdown', e)); this.pressed = pick; };
    el.onclick = (e) => { e.stopPropagation(); if (e.detail === 0) pick(); }; // from the keyboard
    this.host.appendChild(el);
    return el;
  }

  /** Per frame, after the camera moved. */
  place() {
    const s = this.scene, far = s.farField;
    if (!far || !this.enabled) { this.host.style.display = 'none'; return; }
    this.host.style.display = '';
    const cam = s.camera;
    const [lon, lat] = far.lonLat(cam.target[0], cam.target[2]);
    const range = s.viewRange;
    const keys = this.want(lon, lat, range);
    const key = keys.join('|');
    if (key !== this.wanted) {
      this.wanted = key;
      for (const k of keys) if (!this.tiles.has(k)) void this.load(k);
      // Keep recent tiles around (cheap) up to a cap; drop the oldest unwanted.
      if (this.tiles.size > MAX_TILES) for (const k of [...this.tiles.keys()]) if (!keys.includes(k) && this.tiles.size > MAX_TILES) this.drop(k);
    }
    const want = new Set(keys.flatMap((k) => this.tiles.get(k) ?? []));
    const eye = s.eyePos();
    const w = s.cssW, h = s.cssH;
    const taken: Array<[number, number, number, number]> = [];
    const maxDist = Math.max(range * 5, 15000);
    // Heights are re-sampled when the window switches on or off.
    const hKey = s.nearOn ? 1 : 0;
    this.frame++;
    const items = (this.sorted ??= [...this.labels.values()].sort((a, b) => a.rank - b.rank));
    let shown = 0;
    for (const l of items) {
      let visible = want.has(l.id) && shown < 45;
      let px: [number, number] | null = null;
      if (visible) {
        const [x, z] = far.toLocal(l.lon, l.lat);
        const d = Math.hypot(x - eye.x, z - eye.z);
        // Small places only near the camera; big ones further.
        if (d > maxDist * (l.rank < 10 ? 4 : l.rank < 30 ? 1.5 : 1)) visible = false;
        else {
          if (l.hKey !== hKey || l.h === null) {
            const g = s.nearOn ? s.elevationAtWorld(x, z) : null;
            l.h = Math.max(g ?? far.heightAt(l.lon, l.lat) ?? 0, 0);
            l.hKey = hKey;
          }
          px = s.project(x, l.h * s.exag + 30, z);
          if (!px || px[0] < -50 || px[0] > w + 50 || px[1] < -20 || px[1] > h + 20) visible = false;
          else {
            // Behind a hill? Spread the checks over frames; each label every 4th.
            if ((this.frame + Math.round(l.rank)) % 4 === 0 || l.checked < this.frame - 8) {
              l.hidden = this.occluded(eye, x, l.h * s.exag + 30, z);
              l.checked = this.frame;
            }
            if (l.hidden) visible = false;
          }
        }
      }
      if (visible && px) {
        const box: [number, number, number, number] = [px[0] - l.w / 2, px[1] - 20, px[0] + l.w / 2, px[1]];
        if (taken.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) visible = false;
        else {
          taken.push(box);
          shown++;
          l.el ??= this.element(l);
          l.el.style.display = '';
          l.el.style.transform = `translate(${px[0]}px, ${px[1]}px) translate(-50%, -100%)`;
          continue;
        }
      }
      if (l.el) l.el.style.display = 'none';
    }
  }

  private frame = 0;
  /** Labels by rank; rebuilt when labels come or go. */
  private sorted: Label[] | null = null;

  /** Whether terrain blocks the line from the eye to a point (local metres,
   *  y as drawn). Both are compared after the Earth's curvature drop, as the
   *  rings draw it. */
  private occluded(eye: { x: number; y: number; z: number }, x: number, y: number, z: number) {
    const s = this.scene;
    const R2 = 2 * 6371000;
    const dist = Math.hypot(x - eye.x, z - eye.z);
    const yEnd = y - (dist * dist) / R2;
    const n = Math.max(12, Math.min(64, Math.round(dist / 150)));
    for (let i = 1; i < n; i++) {
      const t = i / n;
      const px = eye.x + (x - eye.x) * t, pz = eye.z + (z - eye.z) * t;
      const g = s.groundAt(px, pz);
      if (g === null) continue;
      const d = dist * t;
      const ground = Math.max(g, s.level) * s.exag - (d * d) / R2;
      if (ground > eye.y + (yEnd - eye.y) * t + 4) return true;
    }
    return false;
  }

  dispose() {
    this.off.abort();
    this.host.remove();
    this.labels.clear();
    this.tiles.clear();
  }
}

/** Ease the camera to a lon/lat: out and up over long hops, then down. */
export function flyTo(scene: Scene, lon: number, lat: number, distance: number): CameraMove {
  const far = scene.farField;
  const cam = scene.camera;
  if (!far) return { step: () => false };
  // In lon/lat: the local frame moves whenever the detailed window re-centres.
  const [slon, slat] = far.lonLat(cam.target[0], cam.target[2]);
  const d0 = cam.distance;
  const [ax, az] = far.toLocal(slon, slat), [bx, bz] = far.toLocal(lon, lat);
  const hop = Math.hypot(bx - ax, bz - az);
  const peak = Math.max(d0, distance, Math.min(hop * 0.9, 1_500_000));
  const ms = Math.min(6000, 1200 + Math.sqrt(hop) * 6);
  const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
  // Distance on a log scale: up to the peak in the first half, down after.
  const L = (a: number, b: number, u: number) => Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * u);
  let t0 = -1;
  return {
    step(now: number) {
      if (t0 < 0) t0 = now;
      const t = Math.min(1, (now - t0) / ms);
      const k = ease(t);
      const [x, z] = far.toLocal(slon + (lon - slon) * k, slat + (lat - slat) * k);
      cam.target[0] = x;
      cam.target[2] = z;
      cam.distance = t < 0.5 ? L(d0, peak, ease(t * 2)) : L(peak, distance, ease(t * 2 - 1));
      return t < 1;
    },
  };
}
