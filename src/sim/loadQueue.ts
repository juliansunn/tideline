// One download queue for the explore view's streamed layers (horizon rings,
// buildings/trees, close-up imagery): the most useful request goes first,
// by its layer's importance, whether it's on screen and near the middle,
// and how close it is. Priorities are re-read whenever a slot frees up (the
// camera moves on), and a request whose priority comes back null (nobody
// wants it any more) is dropped before it starts. Limits per host and in
// total keep the network and the decoders from being flooded.

export class Cancelled extends Error {
  constructor() { super('cancelled'); }
}

type Job = {
  key: string;
  host: string;
  prio: () => number | null;
  run: () => Promise<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
};

export class LoadQueue {
  private waiting = new Map<string, Job>();
  private running = new Map<string, number>(); // host → in flight
  private total = 0;
  private scheduled = false;
  /** started / dropped as stale (for the bench) */
  started = 0;
  dropped = 0;

  constructor(private maxTotal = 16, private maxPerHost = 6) {}

  /** Queue run() under key (one request per key: the same key returns the same promise). */
  add<T>(key: string, host: string, prio: () => number | null, run: () => Promise<T>): Promise<T> {
    const have = this.waiting.get(key);
    if (have) return new Promise<T>((res, rej) => { const r0 = have.resolve, j0 = have.reject; have.resolve = (v) => { r0(v); res(v as T); }; have.reject = (e) => { j0(e); rej(e); }; });
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(key, { key, host, prio, run, resolve: resolve as (v: unknown) => void, reject });
      this.soon();
    });
  }

  /** Requests not started yet. */
  get queued() { return this.waiting.size; }
  get inFlight() { return this.total; }

  private soon() {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => { this.scheduled = false; this.pump(); });
  }

  /** Start the best waiting requests while there's room. Cheap; call each frame. */
  pump() {
    if (!this.waiting.size || this.total >= this.maxTotal) return;
    const scored: Array<[number, Job]> = [];
    for (const j of this.waiting.values()) {
      const p = j.prio();
      if (p == null) { this.waiting.delete(j.key); this.dropped++; j.reject(new Cancelled()); continue; }
      scored.push([p, j]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    for (const [, j] of scored) {
      if (this.total >= this.maxTotal) break;
      const h = this.running.get(j.host) ?? 0;
      if (h >= this.maxPerHost) continue;
      this.waiting.delete(j.key);
      this.running.set(j.host, h + 1);
      this.total++;
      this.started++;
      j.run().then(j.resolve, j.reject).finally(() => {
        this.running.set(j.host, (this.running.get(j.host) ?? 1) - 1);
        this.total--;
        this.soon();
      });
    }
  }
}

/** The explore view's shared queue. */
export const loads = new LoadQueue();

/** Host of a URL (relative URLs: this site). */
export const hostOf = (url: string) => { try { return new URL(url, 'http://local').host; } catch { return 'local'; } };
