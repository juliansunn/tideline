import { it, expect } from 'vitest';
import { expires } from '../src/stream/staticTiles';
import { focusTile } from '../src/stream/tiles';

it('uses the north-origin photo and height tiles containing the wharf', () => {
  const t = focusTile(36.9593, -122.019, 11);
  expect(t.photo.endsWith('/11/797/329')).toBe(true);
  expect(t.height.endsWith('/11/329/797.png')).toBe(true);
});
it('respects freshness and age, defaults to no persistent reuse', () => {
  const now = 100000;
  for (const cc of ['private, max-age=500', 'no-store', 'no-cache, max-age=40', 's-maxage=3600', '']) {
    expect(expires(new Headers({ 'cache-control': cc }), now)).toBeLessThanOrEqual(now);
  }
  expect(expires(new Headers({ 'cache-control': 'public, max-age=300', age: '200' }), now)).toBe(now + 100000);
});

import { UploadQueue } from '../src/stream/uploads';

it('uploads in focus order within a byte budget, releasing stale and abandoned jobs', () => {
  const q = new UploadQueue(10, 100);
  const seen: number[] = [];
  const add = (priority: number | null, id: number) =>
    q.add({ bytes: 7, priority: () => priority, submit: () => seen.push(id), discard: () => seen.push(-id) });
  add(5, 1);
  add(10, 2);
  add(null, 3);
  q.flush();
  expect(seen).toEqual([-3, 2]);
  expect(q.bytes).toBe(7);
  q.clear();
  expect(seen).toEqual([-3, 2, -1]);
  expect(q.bytes).toBe(0);
});
