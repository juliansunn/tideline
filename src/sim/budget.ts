// What this device can hold. Caches size themselves from it: phones and
// low-memory machines keep fewer tiles around (and fetch again sooner).

const deviceMemory = typeof navigator !== 'undefined' ? (navigator as { deviceMemory?: number }).deviceMemory : undefined;
const smallScreen = typeof screen !== 'undefined' && Math.min(screen.width, screen.height) < 700;
/** GB reported by the browser (Chrome caps it at 8; others don't say), or a small screen. */
export const lowMemory = (deviceMemory ?? 8) <= 4 || smallScreen;

export const budget = lowMemory
  ? { worldTiles: 16, farTiles: 160, detailTiles: 36, detailRing: 2, farRing: 0 }
  : { worldTiles: 30, farTiles: 400, detailTiles: 130, detailRing: 3, farRing: 6 };
