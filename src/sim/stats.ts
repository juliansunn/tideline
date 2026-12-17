// Streaming/LOD instrumentation for the bench (scripts/lod-bench.mjs): what
// loaded when, and every visible swap ("pop") with its size. Cheap enough to
// leave on; the bench reads it through window.__tlStats in dev builds.

export type PopEvent = { t: number; kind: string; size?: number };

export const stats = {
  events: [] as PopEvent[],
  /** Counts every note: a change says something landed since it was last read. */
  seq: 0,
  /** Detail tiles' timeline (ms, performance.now()): asked, data in, photos in, built, on screen. */
  tiles: [] as Array<{ k: string; lite: boolean; replace: boolean; asked: number; data?: number; photos?: number; built?: number; shown?: number; buildMs?: number; stages?: Record<string, number>; end?: string; kinds?: Record<string, number>; /** first-frame upload by mesh kind (bytes) */ bytes?: Record<string, number>; /** a photo rebuild that sent only roof colours */ patched?: boolean }>,
  /** The detail layer's outstanding work, by part (debug: scripts/town-load.mjs). */
  detailParts: null as null | (() => Record<string, number | string>),
  /** Work still outstanding per subsystem (0 = settled). */
  busy: {} as Record<string, () => number>,
  note(kind: string, size?: number) {
    stats.seq++;
    stats.events.push({ t: performance.now(), kind, size });
    if (stats.events.length > 5000) stats.events.splice(0, 1000);
  },
  settled() {
    return Object.values(stats.busy).every((f) => f() === 0);
  },
};
