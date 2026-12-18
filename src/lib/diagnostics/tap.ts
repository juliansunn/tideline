// Times every fetch made in this context (the page or a worker) and reports
// it as a provider label and an outcome. URLs never leave this function.

import { providerOf } from './providers';
import type { Outcome, TapEvent } from './store';

const epoch = () => performance.timeOrigin + performance.now();

function outcome(err: unknown, init?: RequestInit): Outcome {
  const name = (err as { name?: string })?.name;
  if (name === 'TimeoutError') return 'timeout';
  if (name === 'AbortError') return (init?.signal?.reason as { name?: string } | undefined)?.name === 'TimeoutError' ? 'timeout' : 'aborted';
  return 'error';
}

/** Wraps globalThis.fetch once per context. */
export function tapFetch(sink: (e: TapEvent) => void) {
  const g = globalThis as typeof globalThis & { __tlFetchTap?: boolean };
  if (g.__tlFetchTap || typeof g.fetch !== 'function') return;
  g.__tlFetchTap = true;
  const orig = g.fetch.bind(g);
  const origin = g.location?.origin ?? 'http://local';
  const pre = Math.random().toString(36).slice(2, 8);
  let n = 0;
  g.fetch = function tapped(input: RequestInfo | URL, init?: RequestInit) {
    let url = '';
    try { url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url; } catch {}
    const id = pre + (++n).toString(36);
    sink({ k: 'start', id, p: providerOf(url, origin), t: epoch() });
    let p: Promise<Response>;
    try { p = orig(input, init); } catch (err) {
      sink({ k: 'end', id, t: epoch(), o: outcome(err, init) });
      throw err;
    }
    p.then(
      (r) => sink({ k: 'end', id, t: epoch(), o: r.ok || r.type === 'opaque' ? 'ok' : 'http', s: r.status }),
      (err) => sink({ k: 'end', id, t: epoch(), o: outcome(err, init) }),
    );
    return p;
  } as typeof fetch;
}

/** In a worker: batch events and post them to the page as {diag: TapEvent[]} (workers.ts forwards them). */
export function tapWorkerFetch() {
  let batch: TapEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  tapFetch((e) => {
    batch.push(e);
    timer ||= setTimeout(() => {
      timer = 0;
      const out = batch;
      batch = [];
      (self as unknown as Worker).postMessage({ diag: out });
    }, 100);
  });
}
