import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { advance, parseAdsb, retryAfterS } from '../src/data/traffic';
import { AIR_MOVED_MS, AIR_MS, airDue, airRestMs, coast } from '../src/sim/airPoll';

describe('parseAdsb', () => {
  it('keeps positioned aircraft, converts units, marks ground', () => {
    const p = parseAdsb({
      now: 1_000_000,
      ac: [
        { hex: 'a1', flight: 'UAL1  ', t: 'B738', category: 'A3', lat: 37, lon: -122, alt_baro: 10000, gs: 100, track: 90, baro_rate: 600, seen_pos: 2 },
        { hex: 'a2', lat: 37.1, lon: -122.1, alt_baro: 'ground', gs: 5 },
        { hex: 'a3', alt_baro: 5000 }, // no position
      ],
    });
    expect(p.map((x) => x.id)).toEqual(['a1', 'a2']);
    expect(p[0].call).toBe('UAL1');
    expect(p[0].altM).toBeCloseTo(3048, 0);
    expect(p[0].gsMs).toBeCloseTo(51.44, 1);
    expect(p[0].vsMs).toBeCloseTo(3.048, 2);
    expect(p[0].t).toBe(998);
    expect(p[1].altM).toBeNull();
  });
});


describe('advance', () => {
  it('moves about the right distance', () => {
    const [lat, lon] = advance(0, 0, 100, 100, 10);
    expect(lat * 111_132).toBeCloseTo(1000, 0);
    expect(lon * 111_320).toBeCloseTo(1000, 0);
  });
});

describe('asking for planes', () => {
  const last = { at: 0, lat: 37, lon: -122, nm: 20 };
  it('asks seldom in one place, sooner after leaving it, never while blocked', () => {
    expect(airDue(0, null, -Infinity, 37, -122, 20)).toBe(true);
    expect(airDue(AIR_MS - 1, last, -Infinity, 37, -122, 20)).toBe(false);
    expect(airDue(AIR_MS, last, -Infinity, 37, -122, 20)).toBe(true);
    expect(airDue(AIR_MOVED_MS, last, -Infinity, 38, -122, 20)).toBe(true); // 60 nm away
    expect(airDue(AIR_MOVED_MS, last, -Infinity, 37, -122, 60)).toBe(true); // zoomed out
    expect(airDue(AIR_MOVED_MS - 1, last, -Infinity, 38, -122, 20)).toBe(false);
    expect(airDue(AIR_MS * 2, last, AIR_MS * 3, 38, -122, 20)).toBe(false);
    expect(airDue(AIR_MOVED_MS, { ...last, lat: 52, lon: 179.99 }, -Infinity, 52, -179.99, 20)).toBe(false); // across 180°
    expect(airRestMs(1)).toBe(AIR_MOVED_MS);
    expect(airRestMs(36_000)).toBe(300_000);
  });
  it('carries a flying plane past the next answer, a taxiing one only briefly', () => {
    expect(coast(50, false)).toEqual({ along: 50, climb: 30 });
    expect(coast(50, true)).toEqual({ along: 10, climb: 0 });
    expect(coast(-3, false)).toEqual({ along: 0, climb: 0 });
  });
  it('reads Retry-After', () => {
    expect(retryAfterS('3600')).toBe(3600);
    expect(retryAfterS('Thu, 01 Jan 1970 00:01:00 GMT', 0)).toBe(60);
    expect(retryAfterS(null)).toBe(300);
    expect(retryAfterS('soon')).toBe(300);
  });
});

describe('adsb.lol limit', () => {
  beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  const ask = async () => (await import('../app/api/traffic/air/route')).GET(new Request('http://x/api/traffic/air?lat=37&lon=-122&r=20'));
  const ok = () => Response.json({ now: Date.now(), ac: [{ hex: 'a1', lat: 37, lon: -122, alt_baro: 9000 }] });

  it('stops asking until the reset, says how long, then recovers', async () => {
    const fetch = vi.fn(async () => new Response('rate limit exceeded', { status: 429, headers: { 'Retry-After': '7200' } }));
    vi.stubGlobal('fetch', fetch);
    const r = await ask();
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBe('7200');
    vi.advanceTimersByTime(3_600_000);
    expect((await (await ask()).json()).restS).toBe(3600);
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3_600_000);
    fetch.mockImplementation(async () => ok());
    const back = await (await ask()).json();
    expect(back.planes).toHaveLength(1);
    expect(back.restS).toBeUndefined();
  });

  it('serves the last planes for a minute when the limit hits', async () => {
    const fetch = vi.fn(async () => ok());
    vi.stubGlobal('fetch', fetch);
    await ask();
    vi.advanceTimersByTime(30_000);
    fetch.mockImplementation(async () => new Response(null, { status: 429, headers: { 'Retry-After': '600' } }));
    const r = await ask();
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ stale: true, restS: 600, planes: [{ id: 'a1' }] });
    vi.advanceTimersByTime(40_000);
    expect((await ask()).status).toBe(429);
  });

  it('sends the key only when there is one', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => ok());
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('ADSB_LOL_KEY', '');
    await ask();
    expect(fetch.mock.calls[0][1].headers).not.toHaveProperty('x-api-key');
    vi.stubEnv('ADSB_LOL_KEY', 'k1');
    vi.advanceTimersByTime(30_000);
    await ask();
    expect(fetch.mock.calls[1][1].headers).toMatchObject({ 'x-api-key': 'k1' });
  });
});
