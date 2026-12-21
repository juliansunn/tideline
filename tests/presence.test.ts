import { describe, expect, it, vi } from 'vitest';
import { IDLE_MS, Presence, WARN_MS, whilePresent } from '../src/lib/presence';

const clock = () => {
  let t = 0;
  return { now: () => t, go: (ms: number) => { t += ms; } };
};

describe('presence', () => {
  it('warns, then goes away after the idle limit', () => {
    const c = clock();
    const p = new Presence(IDLE_MS.fly, c.now);
    expect(p.state).toBe('here');
    c.go(IDLE_MS.fly - WARN_MS);
    expect(p.state).toBe('warning');
    expect(p.active).toBe(true);
    c.go(WARN_MS);
    p.check();
    expect(p.state).toBe('away');
    expect(p.active).toBe(false);
  });

  it('input keeps it here, but does not wake an away view', () => {
    const c = clock();
    const p = new Presence(60_000, c.now);
    c.go(50_000); p.input();
    c.go(20_000);
    expect(p.state).toBe('here'); // 70 s since start, but 20 s since the last input
    c.go(60_000); p.check();
    expect(p.state).toBe('away');
    p.input();
    expect(p.state).toBe('away');
    p.wake();
    expect(p.state).toBe('here');
  });

  it('pauses while hidden; back to here on return unless put to sleep', () => {
    const c = clock();
    const p = new Presence(60_000, c.now);
    const seen: string[] = [];
    p.subscribe((s) => seen.push(s));
    p.setHidden(true);
    expect(p.active).toBe(false);
    c.go(10 * 60_000);
    p.setHidden(false);
    expect(p.state).toBe('here'); // switching back counts as being here
    p.setHidden(true);
    p.sleep(); // flying
    p.setHidden(false);
    expect(p.state).toBe('away');
    expect(seen).toEqual(['hidden', 'here', 'hidden', 'away']);
  });

  it('whilePresent skips turns while away and catches up on return', () => {
    vi.useFakeTimers();
    const c = clock();
    const p = new Presence(60_000, c.now);
    const fn = vi.fn();
    const stop = whilePresent(p, 20_000, fn, c.now);
    c.go(20_000); vi.advanceTimersByTime(20_000);
    expect(fn).toHaveBeenCalledTimes(1);
    p.setHidden(true);
    c.go(60_000); vi.advanceTimersByTime(60_000);
    expect(fn).toHaveBeenCalledTimes(1);
    p.setHidden(false);
    expect(fn).toHaveBeenCalledTimes(2); // missed one: at once
    stop();
    vi.useRealTimers();
  });
});
