import { describe, expect, it } from 'vitest';
import { demand, localTime, profile } from '../src/data/roadDemand';

describe('roadDemand', () => {
  it('peaks at weekday rush hours and is quiet at night', () => {
    expect(profile(8, 2)).toBeGreaterThan(0.95);
    expect(profile(3, 2)).toBeLessThan(0.1);
    expect(profile(8, 0)).toBeLessThan(profile(13, 0));
  });
  it('slows freeways at rush hour, not at 3 am', () => {
    const rush = demand('motorway', 17.5, 3), night = demand('motorway', 3, 3);
    expect(night.level).toBe('light');
    expect(['heavy', 'jammed']).toContain(rush.level);
    expect(rush.speed).toBeLessThan(night.speed * 0.6);
    expect(rush.gap).toBeLessThan(night.gap / 5);
  });
  it('counts cars by the hour, not by how fast they go: free-flowing at 2 am is nearly empty, at 4 pm a stream', () => {
    const night = demand('motorway', 2, 3), afternoon = demand('motorway', 16, 3), dawn = demand('motorway', 6, 3);
    expect(night.level).toBe('light');
    expect(night.volume).toBe('almost none');
    expect(afternoon.volume).toBe('busy');
    expect(night.gap).toBeGreaterThan(afternoon.gap * 20);
    expect(['a few cars', 'steady']).toContain(dawn.volume);
    expect(dawn.gap).toBeGreaterThan(demand('motorway', 8, 3).gap * 3);
  });
  it('keeps side streets light', () => {
    expect(demand('minor', 8, 2).level).toBe('light');
  });
  it('never packs cars closer than a jam', () => {
    expect(demand('motorway', 8, 2, 3).gap).toBeGreaterThanOrEqual(7.5);
  });
  it('reads local time in a zone', () => {
    // 2026-12-08 16:00 UTC is 08:00 Tuesday in Los Angeles.
    const t = Date.UTC(2026, 11, 8, 16, 0) / 1000;
    expect(localTime(t, 'America/Los_Angeles')).toEqual({ hour: 8, day: 2 });
  });
});
