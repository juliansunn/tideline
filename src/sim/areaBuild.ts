// Build an area (docs/area-build-plan.md): take the camera over it so the
// app's own loaders fetch everything a visit there needs, while the service
// worker (public/sw.js) records the responses. Reusing the real loaders means
// no separate list of map URLs to keep in sync.

import { loads } from './loadQueue';
import { stats } from './stats';

export type Stop = { lat: number; lon: number; distance: number };
export type TourProgress = { stop: number; stops: number };

/** Eye distance for close stops: buildings, trees, roads and close-up imagery load. */
const NEAR_M = 1800;
/** Close stops this far apart (z14 detail tiles are ~1.5–2 km; several load around each stop). */
const STEP_KM = 2;

/** The stops: two high passes for the horizon rings, then a serpentine grid. */
export function tourStops(lat: number, lon: number, sizeKm: number): Stop[] {
  const stops: Stop[] = [
    { lat, lon, distance: Math.max(12_000, sizeKm * 2500) },
    { lat, lon, distance: Math.max(5_000, sizeKm * 800) },
  ];
  const n = Math.max(1, Math.round(sizeKm / STEP_KM));
  const kmLat = 1 / 111.32, kmLon = kmLat / Math.cos((lat * Math.PI) / 180);
  for (let j = 0; j < n; j++) {
    for (let k = 0; k < n; k++) {
      const i = j % 2 ? n - 1 - k : k;
      const dx = (i - (n - 1) / 2) * (sizeKm / n), dy = ((n - 1) / 2 - j) * (sizeKm / n);
      stops.push({ lat: lat + dy * kmLat, lon: lon + dx * kmLon, distance: NEAR_M });
    }
  }
  return stops;
}

/** Nothing loading: the shared queue, the terrain and the detail tiles. */
export const loadsIdle = () => loads.queued === 0 && loads.inFlight === 0 && stats.settled();

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run the tour. go() starts a camera move; moving() says if it's still under way. */
export async function runTour(stops: Stop[], go: (s: Stop) => void, moving: () => boolean, progress: (p: TourProgress) => void, cancelled: () => boolean) {
  for (let i = 0; i < stops.length; i++) {
    if (cancelled()) return false;
    progress({ stop: i + 1, stops: stops.length });
    go(stops[i]);
    const t0 = performance.now();
    while (moving() && performance.now() - t0 < 10_000) { if (cancelled()) return false; await wait(100); }
    // Settled: idle for 1.2 s straight (new requests follow arrivals), or 30 s at most.
    let calm = 0;
    const t1 = performance.now();
    await wait(600);
    while (performance.now() - t1 < 30_000) {
      if (cancelled()) return false;
      calm = loadsIdle() ? calm + 150 : 0;
      if (calm >= 1200) break;
      await wait(150);
    }
  }
  return true;
}
