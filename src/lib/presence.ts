/**
 * Is anyone watching? A tab left open keeps streaming terrain, polling air
 * traffic every few seconds and, while flying, flying itself across the map.
 * Presence turns "no input for a while" or "tab in the background" into a
 * state the view can pause on.
 *
 *   here ──(idle: limit − WARN_MS)──► warning ──(idle: limit)──► away
 *     ▲            any input              │                       │
 *     └───────────────────────────────────┘◄──── wake() ─────────┘
 *
 * `hidden` (the tab in the background) is separate: it pauses straight away
 * and comes back by itself (switching back counts as input), unless sleep()
 * was called (flying: the plane waits for you to say go, instead of carrying
 * on mid-air the moment you look back).
 */
export type PresenceState = 'here' | 'warning' | 'away' | 'hidden';

/** How long before the limit the warning shows. */
export const WARN_MS = 30_000;
/** No input for this long and the world pauses: flying streams a lot fast, so sooner. */
export const IDLE_MS = { explore: 10 * 60_000, fly: 3 * 60_000 } as const;

export class Presence {
  private last: number;
  private asleep = false;
  private hidden = false;
  private listeners = new Set<(s: PresenceState) => void>();
  private shown: PresenceState = 'here';

  constructor(public limitMs: number = IDLE_MS.explore, private now: () => number = () => Date.now()) {
    this.last = now();
  }

  get state(): PresenceState {
    if (this.hidden) return 'hidden';
    if (this.asleep) return 'away';
    const idle = this.now() - this.last;
    return idle >= this.limitMs ? 'away' : idle >= this.limitMs - WARN_MS ? 'warning' : 'here';
  }

  /** Whether the view should run and fetch. */
  get active() {
    const s = this.state;
    return s === 'here' || s === 'warning';
  }

  /** Milliseconds left before pausing (for the warning's countdown). */
  get leftMs() {
    return Math.max(0, this.limitMs - (this.now() - this.last));
  }

  /** Someone did something. Does not wake an away view: that takes wake(), so
   *  the click or key that brings you back doesn't also steer the plane. */
  input() {
    if (this.state === 'away') return;
    this.last = this.now();
    this.check();
  }

  /** Back from away (the Continue button, or the first key or click). */
  wake() {
    this.asleep = false;
    this.last = this.now();
    this.check();
  }

  /** Pause now, until wake(). */
  sleep() {
    this.asleep = true;
    this.check();
  }

  setHidden(hidden: boolean) {
    if (!hidden && this.hidden && !this.asleep) this.last = this.now(); // switching back to the tab counts as being here
    this.hidden = hidden;
    this.check();
  }

  setLimit(ms: number) {
    this.limitMs = ms;
    this.last = this.now(); // a fresh start in the new mode
    this.check();
  }

  /** Re-evaluate (call on a timer) and tell listeners when the state changes. */
  check() {
    const s = this.state;
    if (s === this.shown) return;
    if (s === 'away') this.asleep = true; // sticky: only wake() undoes it
    this.shown = s;
    for (const fn of this.listeners) fn(s);
  }

  subscribe(fn: (s: PresenceState) => void) {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
}

/** The page's presence: input and visibility wired in, checked every second. */
let page: Presence | null = null;
export function pagePresence(): Presence {
  if (page) return page;
  const p = (page = new Presence());
  const onInput = () => p.input();
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const) window.addEventListener(ev, onInput, { passive: true, capture: true });
  document.addEventListener('visibilitychange', () => p.setHidden(document.hidden));
  p.setHidden(document.hidden);
  window.setInterval(() => p.check(), 1000);
  return p;
}

/**
 * Run fn every `ms` while someone is here. Paused while away or hidden; on
 * return, runs at once if a turn was missed. Returns a stopper.
 */
export function whilePresent(presence: Presence, ms: number, fn: () => void, now: () => number = () => Date.now()) {
  let last = now();
  const run = () => { last = now(); fn(); };
  const timer = setInterval(() => { if (presence.active) run(); }, ms);
  const off = presence.subscribe(() => { if (presence.active && now() - last >= ms) run(); });
  return () => { clearInterval(timer); off(); };
}
