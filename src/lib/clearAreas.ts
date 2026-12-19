// Your areas (the offline area builder) is gone (#61). Browsers that used it
// still hold its service worker (/sw.js), its caches (tl-area-<id>, tl-meta)
// and its lists in localStorage. Clear them once on load; each step is a no-op
// when there's nothing left. Other storage (tideline-signals-v1 in Cache
// Storage, the static tile store in IndexedDB) is not touched.

const KEYS = ['tl-areas', 'tl-area-queue', 'tl-area-run'];
const isAreaCache = (name: string) => name.startsWith('tl-area-') || name === 'tl-meta';

export async function clearAreaBuilds() {
  try { for (const k of KEYS) localStorage.removeItem(k); } catch {}
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        regs
          .filter((r) => [r.active, r.waiting, r.installing].some((w) => w && new URL(w.scriptURL).pathname === '/sw.js'))
          .map((r) => r.unregister()),
      );
    }
  } catch {}
  try {
    if (typeof caches !== 'undefined') {
      const names = (await caches.keys()).filter(isAreaCache);
      await Promise.all(names.map((n) => caches.delete(n)));
    }
  } catch {}
}
