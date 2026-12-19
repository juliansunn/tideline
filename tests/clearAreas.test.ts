import { describe, expect, it, vi } from 'vitest';
import { clearAreaBuilds } from '../src/lib/clearAreas';

describe('clearAreaBuilds', () => {
  it('removes the area lists, caches and /sw.js, and leaves the rest', async () => {
    const store = new Map(Object.entries({ 'tl-areas': '[]', 'tl-area-queue': '[]', 'tl-area-run': '{}', other: '1' }));
    const names = new Set(['tl-area-santa-cruz-abc', 'tl-meta', 'tideline-signals-v1']);
    const area = { active: { scriptURL: 'http://localhost/sw.js' }, waiting: null, installing: null, unregister: vi.fn(async () => true) };
    const other = { active: { scriptURL: 'http://localhost/other-sw.js' }, waiting: null, installing: null, unregister: vi.fn(async () => true) };
    vi.stubGlobal('localStorage', { removeItem: (k: string) => void store.delete(k) });
    vi.stubGlobal('navigator', { serviceWorker: { getRegistrations: async () => [area, other] } });
    vi.stubGlobal('caches', { keys: async () => [...names], delete: async (n: string) => names.delete(n) });

    await clearAreaBuilds();

    expect([...store.keys()]).toEqual(['other']);
    expect([...names]).toEqual(['tideline-signals-v1']);
    expect(area.unregister).toHaveBeenCalledOnce();
    expect(other.unregister).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('is quiet without service workers or Cache Storage', async () => {
    vi.stubGlobal('localStorage', { removeItem: () => { throw new Error('blocked'); } });
    vi.stubGlobal('navigator', {});
    await expect(clearAreaBuilds()).resolves.toBeUndefined();
    vi.unstubAllGlobals();
  });
});
