import { beforeEach, describe, expect, it } from 'vitest';

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};
const q = await import('../src/lib/areas');

describe('area build queue', () => {
  beforeEach(() => store.clear());
  it('builds in order, one at a time', () => {
    const a = q.enqueue({ name: 'Santa Cruz', lat: 36.96, lon: -122.02, sizeKm: 4 });
    const b = q.enqueue({ name: 'Capitola', lat: 36.97, lon: -121.95, sizeKm: 8 });
    expect(q.nextJob()?.id).toBe(a.id);
    q.updateJob(a.id, { status: 'building' });
    expect(q.buildingJob()?.id).toBe(a.id);
    expect(q.nextJob()?.id).toBe(b.id);
    q.removeJob(a.id);
    expect(q.listQueue().map((j) => j.name)).toEqual(['Capitola']);
  });
  it('failed jobs wait for a retry', () => {
    const a = q.enqueue({ name: 'X', lat: 0, lon: 0, sizeKm: 4 });
    q.updateJob(a.id, { status: 'failed', error: 'offline' });
    expect(q.nextJob()).toBeNull();
    q.retryFailed();
    expect(q.nextJob()?.id).toBe(a.id);
  });
  it('ids are unique and readable', () => {
    const ids = new Set(Array.from({ length: 20 }, () => q.newAreaId('Santa Cruz, CA')));
    expect(ids.size).toBe(20);
    expect([...ids][0]).toMatch(/^santa-cruz-ca-/);
  });
  it('bigger areas take longer', () => {
    expect(q.buildSeconds(12)).toBeGreaterThan(q.buildSeconds(8));
    expect(q.buildSeconds(8)).toBeGreaterThan(q.buildSeconds(4));
  });
});
