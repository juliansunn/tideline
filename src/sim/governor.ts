// Frame-rate governor: picks a quality level (0 = best) from frame costs.
// - Judged against a target frame time: the display's refresh (estimated from
//   the fastest frames), or a floor the caller sets (phones: 30 fps), over
//   ~1 s windows, by the 75th percentile: one slow frame (a tile landing)
//   doesn't count, being slow most of the time does.
// - What a frame costs: the GPU time from timer queries, or the CPU's when
//   that's more, when the caller has them; else the interval between frames.
//   Intervals snap to whole refresh periods under vsync (16.7 or 33 ms), so a
//   level that trims 2 ms of an 18 ms frame shows no gain in them; the cost
//   does. Without costs, the mean interval (a mix of 16.7s and 33s) is judged
//   alongside the 75th percentile, which catches part of that.
// - Steps down as far as the slowness suggests (pixel cost ~ frame time),
//   up one level at a time after a steady spell with headroom (with costs:
//   room for the level above, not just frames that make it; sooner with a
//   lot of room, as after a cautious start).
// - Frames over 50 ms (a few steady ones in two seconds, in frames that are
//   slow overall) step down at once, without waiting for the window.
// - A level that was tried and soon dropped again is off limits for a
//   while, doubling each time: no pumping back and forth.
// - While the world is still loading (holdDown, set by the caller) it never
//   steps down: those frames are slow for reasons a level can't fix.
// - Only steady frames count: a frame that follows an upload, a tile landing
//   or a job (the caller says which) says nothing about what drawing costs.
//   If nothing is steady for a long spell (endless streaming), every frame
//   counts again, so it can't be left stuck slow.
// - Steps down must buy frame time. Judged over the whole way down from
//   where it was last paying (one step can scale the wrong thing; levels
//   trade different costs, and one window is noisy): UNPAID levels down that
//   together bought less than MIN_GAIN a level are undone, and stepping
//   down from there is off for a while: no sinking to the bottom of the
//   ladder for nothing (the cost is elsewhere: the CPU, geometry).

/** Frames per decision window. */
const WINDOW = 60;
/** Intervals: slow when the 75th percentile is above this many target frames. */
const SLOW = 1.15;
/** Intervals: easy when the 90th percentile is within this many target frames. */
const EASY = 1.08;
/** Costs: slow above this share of the target (vsync leaves no slack past it). */
const COST_SLOW = 0.92;
/** Costs: room for the level above (1 / STEP more) with a margin: 90th percentile within this share. */
const COST_EASY = 0.78;
/** Costs this far under the target: try the level above sooner (FAST_UP ms), climbing back from a cautious start. */
const ROOMY = 0.6;
const FAST_UP = 2000;
/** ms of easy frames before trying a level up; ms after any change before another. */
const UP_AFTER = 5000;
const SETTLE = 1500;
/** A step up that is undone within this many ms counts as failed. */
const FAILED_WITHIN = 10000;
const BACKOFF_MS = 30000;
const BACKOFF_MAX = 300000;
/** Each level renders about this fraction of the one above's pixels' worth. */
const STEP = 0.88;
/** Each level down should cut the frame time by at least this share (a quarter of STEP's promise). */
const MIN_GAIN = 0.03;
/** Levels down tried before a descent that isn't paying is undone. */
const UNPAID = 3;
/** With no steady frame for this long (ms), every frame counts. */
const STARVED = 20000;
/** A hitch: a steady frame longer than this (ms). HITCHES of them within HITCH_SPAN ms step down at once. */
const HITCH_MS = 50;
const HITCHES = 3;
const HITCH_SPAN = 2000;
// A late burst should not be hidden by 40 easy frames earlier in the window.
const HITCH_WINDOW = 10;
/** Recent windows kept for the contended test. */
const LATE_WINDOWS = 10;

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

/** One window's verdict, and what a later one compares against to see whether a step paid. */
type Judged = { slow: boolean; easy: boolean; roomy?: boolean; p75: number; mean: number; cost: boolean };

export class Governor {
  /** Display refresh period estimate (ms). */
  period = 1000 / 60;
  private iv: number[] = [];
  private costs: number[] = [];
  private hitches: number[] = [];
  private lastChange = -Infinity;
  private lastUp = -Infinity;
  private easySince = 0;
  private blockedUntil = new Map<number, number>();
  private fails = new Map<number, number>();
  /** Levels stepping down from is off until (ms), and how often that's happened. */
  private noDownUntil = new Map<number, number>();
  private noDownN = new Map<number, number>();
  /** Going down: the level it was last paying at, and its frame times there. */
  private down: { origin: number; at: Judged } | null = null;
  private last: Judged | null = null;
  private lastSteady = -Infinity;
  /** Whether each recent window's frames came late (interval 75th percentile over the target). */
  private late: boolean[] = [];
  /** Set while the world is still loading: no steps down (frames are slow
   *  for reasons a level can't fix: uploads, compiles, decoding). Up is fine. */
  holdDown = false;

  /** minFrameMs: the frame time aimed for when that's longer than the
   *  display's (1000 / 30 holds 30 fps at the best level that can, not 60
   *  at a worse one). */
  constructor(readonly levels: number, public level: number, readonly minFrameMs = 0) {}

  /** The frame time aimed for (ms). */
  get target() {
    return Math.max(this.period, this.minFrameMs);
  }

  /** Restart judging (after a manual change or the tab coming back). */
  reset(now: number) {
    this.iv = [];
    this.costs = [];
    this.hitches = [];
    this.down = null;
    this.last = null;
    this.late = [];
    this.lastSteady = now;
    this.easySince = 0;
    this.lastChange = now;
  }

  /** One frame's interval; returns a new level when it should change.
   *  steady: nothing but drawing happened in it (no upload, no landing tile).
   *  cost: what drawing it took (ms: GPU time, or CPU when more), if known. */
  frame(dt: number, now: number, steady = true, cost?: number): number | null {
    if (dt > 250) return null; // a stall or a background tab, not a frame rate
    if (steady) this.lastSteady = now;
    else if (now - this.lastSteady < STARVED) return null;
    this.iv.push(dt);
    this.costs.push(cost ?? 0); // keep samples aligned for the short hitch window
    if (dt > HITCH_MS && steady) {
      this.hitches.push(now);
      while (this.hitches[0] < now - HITCH_SPAN) this.hitches.shift();
      // Use the same cost, step size and rollback rules as a full window.
      // From rung 0 a severe overload can reach rung 2 (no Retina MSAA)
      // immediately. Late frames with cheap drawing still leave quality alone.
      if (!this.holdDown && this.hitches.length >= HITCHES && this.iv.length >= HITCH_WINDOW &&
          now - this.lastChange >= SETTLE && this.canGoDown(now)) {
        const recent = this.iv.slice(-HITCH_WINDOW).sort((a, b) => a - b);
        if (recent[HITCH_WINDOW - HITCHES] > HITCH_MS) {
          const j = this.judge(recent, this.costs.slice(-HITCH_WINDOW));
          if (j.slow) return this.decide(j, now);
        }
      }
    }
    if (this.iv.length < WINDOW) return null;
    const s = this.iv.sort((a, b) => a - b);
    // The fastest frames tell the refresh rate; drift up slowly in case the display changed.
    this.period = Math.max(6.5, Math.min(this.period * 1.002, pct(s, 0.1)));
    const j = this.judge(s, this.costs);
    this.late.push(pct(s, 0.75) > this.target * SLOW);
    if (this.late.length > LATE_WINDOWS) this.late.shift();
    this.iv = [];
    this.costs = [];
    this.last = j;
    if (now - this.lastChange < SETTLE) return null;
    if (this.holdDown) {
      // Loading: no judging of descents either (they'd compare loading frames).
      this.down = null;
      return this.upward(j, now);
    }
    return this.decide(j, now);
  }

  private decide(j: Judged, now: number) {
    // Going down: has it paid since the level it last did? Once UNPAID levels
    // haven't, go back there and leave the levels below alone for a while.
    const down = this.down;
    this.down = null;
    let since = { origin: this.level, at: j };
    if (down && j.slow && down.at.cost === j.cost) {
      const went = this.level - down.origin;
      const gain = Math.max(1 - j.p75 / down.at.p75, j.cost ? 0 : 1 - j.mean / down.at.mean);
      if (gain >= MIN_GAIN * went) since = { origin: this.level, at: j };
      else if (went >= UNPAID || this.level >= this.levels - 1) {
        const n = (this.noDownN.get(down.origin) ?? 0) + 1;
        this.noDownN.set(down.origin, n);
        this.noDownUntil.set(down.origin, now + Math.min(BACKOFF_MAX, BACKOFF_MS * 2 ** (n - 1)));
        return this.change(down.origin, now);
      } else since = down;
    }
    if (j.slow && this.canGoDown(now)) {
      // Pixel cost ~ frame time: how many STEP levels until it fits.
      const fit = j.cost ? this.target * COST_SLOW * 0.95 : this.target * 1.05;
      let steps = Math.min(2, Math.max(1, Math.ceil(Math.log(j.p75 / fit) / -Math.log(STEP))));
      if (now - this.lastUp < FAILED_WITHIN) {
        // The level just tried doesn't hold: back to the one that did, and
        // leave this one alone for a while.
        const n = (this.fails.get(this.level) ?? 0) + 1;
        this.fails.set(this.level, n);
        this.blockedUntil.set(this.level, now + Math.min(BACKOFF_MAX, BACKOFF_MS * 2 ** (n - 1)));
        steps = 1;
      }
      const to = this.change(Math.min(this.levels - 1, this.level + steps), now);
      this.down = since;
      return to;
    }
    return this.upward(j, now);
  }

  /** Frames came late in more than a few recent windows (a busy machine, or a
   *  level that doesn't hold): not a level to remember for next time. */
  get contended() {
    return this.late.length < 3 || this.late.filter(Boolean).length > this.late.length * 0.2;
  }

  /** Up one level after a steady spell with headroom. */
  private upward(j: Judged, now: number) {
    if (j.easy && this.level > 0) {
      this.easySince ||= now;
      const up = this.level - 1;
      if (now - this.easySince >= (j.roomy ? FAST_UP : UP_AFTER) && (this.blockedUntil.get(up) ?? 0) <= now) {
        this.lastUp = now;
        return this.change(up, now);
      }
    } else this.easySince = 0;
    return null;
  }

  /** Sorted intervals and the corresponding costs, with zero for missing samples. */
  private judge(iv: number[], samples: number[]): Judged {
    const t = this.target, p75 = pct(iv, 0.75);
    const costs = samples.filter(c => c > 0);
    if (costs.length < iv.length * 0.8) return { slow: p75 > t * SLOW, easy: pct(iv, 0.9) <= t * EASY, p75, mean: mean(iv), cost: false };
    costs.sort((a, b) => a - b);
    const c75 = pct(costs, 0.75);
    return {
      // Frames late while drawing them costs little: the time goes elsewhere
      // (other tabs, other apps on the GPU), and a level down wouldn't buy it.
      // Over budget only counts once frames actually come late: the timer
      // reads high now and then (ANGLE on Metal times whole command buffers,
      // which overlap), and a level that holds the refresh rate holds it.
      slow: (c75 > t * COST_SLOW && pct(iv, 0.9) > t * SLOW) || (p75 > t * SLOW && c75 > t * COST_SLOW * 0.85),
      easy: pct(costs, 0.9) <= t * COST_EASY,
      roomy: pct(costs, 0.9) <= t * ROOMY,
      p75: c75, mean: mean(costs), cost: true,
    };
  }

  private canGoDown(now: number) {
    return this.level < this.levels - 1 && (this.noDownUntil.get(this.level) ?? 0) <= now;
  }

  private change(level: number, now: number) {
    this.level = level;
    this.iv = [];
    this.costs = [];
    this.hitches = [];
    this.lastChange = now;
    this.easySince = 0;
    return level;
  }
}
