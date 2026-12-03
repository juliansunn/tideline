// Frame-rate governor: picks a quality level (0 = best) from frame times.
// - Judged against the display's own refresh (estimated from the fastest
//   frames), over ~1 s windows, by the 75th percentile: one slow frame (a
//   tile landing) doesn't count, being slow most of the time does.
// - Steps down as far as the slowness suggests (pixel cost ~ frame time),
//   up one level at a time after a steady spell of easy frames.
// - A level that was tried and soon dropped again is off limits for a
//   while, doubling each time: no pumping back and forth.
// Slow for reasons other than drawing (the CPU, loading) still steps down:
// guessing wrong that way costs some sharpness for a while, guessing wrong
// the other way would leave it stuck slow.

/** Frames per decision window. */
const WINDOW = 60;
/** Slow: 75th percentile above this many refresh periods. */
const SLOW = 1.15;
/** Easy: 90th percentile within this many refresh periods. */
const EASY = 1.08;
/** ms of easy frames before trying a level up; ms after any change before another. */
const UP_AFTER = 5000;
const SETTLE = 1500;
/** A step up that is undone within this many ms counts as failed. */
const FAILED_WITHIN = 10000;
const BACKOFF_MS = 30000;
const BACKOFF_MAX = 300000;
/** Each level renders about this fraction of the one above's pixels' worth. */
const STEP = 0.88;

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

export class Governor {
  /** Display refresh period estimate (ms). */
  period = 1000 / 60;
  private iv: number[] = [];
  private lastChange = -Infinity;
  private lastUp = -Infinity;
  private easySince = 0;
  private blockedUntil = new Map<number, number>();
  private fails = new Map<number, number>();

  constructor(readonly levels: number, public level: number) {}

  /** Restart judging (after a manual change or the tab coming back). */
  reset(now: number) {
    this.iv = [];
    this.easySince = 0;
    this.lastChange = now;
  }

  /** One frame's interval; returns a new level when it should change. */
  frame(dt: number, now: number): number | null {
    if (dt > 250) return null; // a stall or a background tab, not a frame rate
    this.iv.push(dt);
    if (this.iv.length < WINDOW) return null;
    const s = this.iv.sort((a, b) => a - b);
    this.iv = [];
    // The fastest frames tell the refresh rate; drift up slowly in case the display changed.
    this.period = Math.max(6.5, Math.min(this.period * 1.002, pct(s, 0.1)));
    const p75 = pct(s, 0.75), p90 = pct(s, 0.9);
    if (now - this.lastChange < SETTLE) return null;
    if (p75 > this.period * SLOW && this.level < this.levels - 1) {
      // Pixel cost ~ frame time: how many STEP levels until it fits.
      let steps = Math.min(2, Math.max(1, Math.ceil(Math.log(p75 / (this.period * 1.05)) / -Math.log(STEP))));
      if (now - this.lastUp < FAILED_WITHIN) {
        // The level just tried doesn't hold: back to the one that did, and
        // leave this one alone for a while.
        const n = (this.fails.get(this.level) ?? 0) + 1;
        this.fails.set(this.level, n);
        this.blockedUntil.set(this.level, now + Math.min(BACKOFF_MAX, BACKOFF_MS * 2 ** (n - 1)));
        steps = 1;
      }
      return this.change(Math.min(this.levels - 1, this.level + steps), now);
    }
    if (p90 <= this.period * EASY && this.level > 0) {
      this.easySince ||= now;
      const up = this.level - 1;
      if (now - this.easySince >= UP_AFTER && (this.blockedUntil.get(up) ?? 0) <= now) {
        this.lastUp = now;
        return this.change(up, now);
      }
    } else this.easySince = 0;
    return null;
  }

  private change(level: number, now: number) {
    this.level = level;
    this.lastChange = now;
    this.easySince = 0;
    return level;
  }
}
