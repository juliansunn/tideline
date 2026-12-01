// Live layers on the globe: GOES satellite imagery (clouds as they are now),
// the coast coloured by today's surf, and "conditions right now" for any
// point you tap (tide, waves, wind, weather, alerts from /api/conditions).
import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import * as Plugins from '3d-tiles-renderer/plugins';
import { loadCoast, loadSurf, surfFt, surfRange, type CoastPoint, type SurfData } from '@/lib/impactMap';
import { SURF_STOPS } from '@/data/impact';

type Overlay = { opacity: number };
const XYZTilesOverlay = (Plugins as unknown as { XYZTilesOverlay: new (o: { url: string; levels: number; opacity?: number }) => Overlay }).XYZTilesOverlay;

/** GOES-West GeoColor (NASA GIBS, ~10 min cadence, ~1 h latency, 1-2 km); its
 *  disk covers the whole US. (GOES-East tiles from GIBS came back with a
 *  yellow cast in places, so it's left out.) Shown from high up; it fades
 *  out as you descend into the detailed imagery. */
export function createClouds() {
  const goes = (sat: string) => new XYZTilesOverlay({
    url: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-${sat}_ABI_GeoColor/default/default/GoogleMapsCompatible_Level7/{z}/{y}/{x}.png`,
    levels: 8,
    opacity: 0,
  });
  const overlays = [goes('West')];
  return {
    overlays,
    setAltitude(h: number, on: boolean) {
      const o = on ? THREE.MathUtils.clamp((h - 150000) / 650000, 0, 1) * 0.92 : 0;
      for (const ov of overlays) ov.opacity = o;
    },
  };
}

const surfColor = (ft: number) => {
  const c = new THREE.Color(0x24303b);
  if (ft < 0) return c;
  for (let i = 1; i < SURF_STOPS.length; i++) {
    const [v1, c1] = SURF_STOPS[i];
    const [v0, c0] = SURF_STOPS[i - 1];
    if (ft <= v1 || i === SURF_STOPS.length - 1) return c.set(c0).lerp(new THREE.Color(c1), THREE.MathUtils.clamp((ft - v0) / (v1 - v0), 0, 1));
  }
  return c;
};

/** The coast as a line coloured by the surf forecast for the current hour. */
export async function createSurfCoast(ellipsoid: { getCartographicToPosition(lat: number, lon: number, h: number, t: THREE.Vector3): THREE.Vector3 }) {
  const [{ points }, surf] = await Promise.all([loadCoast(), loadSurf().catch(() => null)]);
  const step = surf ? Math.max(0, Math.min(surf.header.steps - 1, Math.floor((Date.now() / 1000 - surf.header.t0) / surf.header.step))) : 0;
  const D = Math.PI / 180;
  const pos: number[] = [];
  const col: number[] = [];
  const p = new THREE.Vector3(), q = new THREE.Vector3();
  const km = (a: CoastPoint, b: CoastPoint) => Math.hypot((b.lon - a.lon) * 111 * Math.cos(a.lat * D), (b.lat - a.lat) * 111);
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    if (b.start || km(a, b) > 12) continue;
    ellipsoid.getCartographicToPosition(a.lat * D, a.lon * D, 4, p);
    ellipsoid.getCartographicToPosition(b.lat * D, b.lon * D, 4, q);
    pos.push(p.x, p.y, p.z, q.x, q.y, q.z);
    const ca = surfColor(surf ? surfFt(surf, step, i) : -1), cb = surfColor(surf ? surfFt(surf, step, i + 1) : -1);
    col.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b);
  }
  const geom = new LineSegmentsGeometry();
  geom.setPositions(pos);
  geom.setColors(col);
  const mat = new LineMaterial({ vertexColors: true, linewidth: 3, worldUnits: false, transparent: true, opacity: 0.95 });
  const line = new LineSegments2(geom, mat);
  line.frustumCulled = false;
  line.renderOrder = 2;
  return {
    line,
    setView(h: number, w: number, hpx: number, on: boolean) {
      line.visible = on && h > 12000 && h < 2500000; // samples ~1 km apart: too coarse up close
      mat.linewidth = h < 20000 ? 4 : h < 300000 ? 3 : 2;
      mat.resolution.set(w, hpx);
    },
    /** Nearest coast sample within ~3 km, with its surf now. */
    surfNear(lat: number, lon: number) {
      let best = -1, bd = 3;
      for (let i = 0; i < points.length; i++) {
        const c = points[i];
        if (Math.abs(c.lat - lat) > 0.05 || Math.abs(c.lon - lon) > 0.06) continue;
        const d = Math.hypot((c.lon - lon) * 111 * Math.cos(lat * D), (c.lat - lat) * 111);
        if (d < bd) { bd = d; best = i; }
      }
      if (best < 0) return null;
      const ft = surf ? surfFt(surf as SurfData, step, best) : -1;
      return { ft, text: surfRange(ft), km: bd, facing: points[best].normal };
    },
  };
}

export type Conditions = {
  tide?: { window?: { curve?: Array<{ t: number; h: number }>; turns?: Array<{ t: number; h: number; kind: string }> }; station?: { name: string; distanceKm: number } };
  buoy?: { name: string; hs: number | null; period: number | null; direction: number | null; water_temp_c: number | null; distanceKm: number } | null;
  marine?: { hourly?: Array<{ t: number; swell?: { h: number; p: number; d: number }; sst?: number }> } | null;
  weather?: { hourly?: Array<{ t: number; airC: number; windMs: number; windDir: number; gustMs: number; cloud: number; visKm: number; precipMm: number }> } | null;
  alerts?: Array<{ event: string; ends: string | null }>;
};

export const fetchConditions = (lat: number, lon: number) =>
  fetch(`/api/conditions?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`).then((r) => (r.ok ? (r.json() as Promise<Conditions>) : Promise.reject(new Error('conditions ' + r.status))));

const at = <T extends { t: number }>(rows: T[] | undefined, t: number) => rows?.reduce((b, r) => (Math.abs(r.t - t) < Math.abs(b.t - t) ? r : b), rows[0]);
const FT = 0.3048;
const compass = (d: number) => ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round((((d % 360) + 360) % 360) / 22.5) % 16];

/** Short lines for the card, from the raw conditions. */
export function summarize(c: Conditions, now = Date.now() / 1000): string[] {
  const out: string[] = [];
  const curve = c.tide?.window?.curve;
  if (curve?.length) {
    const i = curve.findIndex((p) => p.t >= now);
    if (i > 0) {
      const a = curve[i - 1], b = curve[i];
      const h = a.h + ((b.h - a.h) * (now - a.t)) / (b.t - a.t);
      const next = c.tide?.window?.turns?.find((x) => x.t > now);
      const when = next ? new Date(next.t * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
      out.push(`Tide ${(h / FT).toFixed(1)} ft, ${b.h > a.h ? 'rising' : 'falling'}${next ? ` · ${next.kind === 'H' ? 'high' : 'low'} ${(next.h / FT).toFixed(1)} ft at ${when}` : ''}`);
    }
  }
  const b = c.buoy;
  if (b?.hs) out.push(`Waves ${(b.hs / FT).toFixed(0)} ft${b.period ? ` @ ${b.period} s` : ''}${b.direction != null ? ` from ${compass(b.direction)}` : ''} (buoy ${Math.round(b.distanceKm)} km)`);
  else {
    const m = at(c.marine?.hourly, now);
    if (m?.swell) out.push(`Swell ${(m.swell.h / FT).toFixed(0)} ft @ ${Math.round(m.swell.p)} s from ${compass(m.swell.d)}`);
  }
  const w = at(c.weather?.hourly, now);
  if (w) out.push(`${Math.round((w.airC * 9) / 5 + 32)}°F · wind ${Math.round(w.windMs * 1.944)} kt ${compass(w.windDir)} · ${w.cloud}% cloud${w.precipMm > 0.1 ? ` · rain ${w.precipMm.toFixed(1)} mm/h` : ''}`);
  const sst = b?.water_temp_c ?? at(c.marine?.hourly, now)?.sst;
  if (sst != null) out.push(`Water ${Math.round((sst * 9) / 5 + 32)}°F`);
  for (const a of c.alerts ?? []) out.push(`⚠ ${a.event}`);
  return out;
}
