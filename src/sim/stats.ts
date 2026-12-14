// Streaming/LOD instrumentation for the bench (scripts/lod-bench.mjs): what
// loaded when, and every visible swap ("pop") with its size. Cheap enough to
// leave on; the bench reads it through window.__tlStats in dev builds.

export type PopEvent = { t: number; kind: string; size?: number };

export const stats = {
  events: [] as PopEvent[],
  /** Counts every note: a change says something landed since it was last read. */
  seq: 0,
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
