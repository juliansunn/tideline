import { describe, expect, it } from 'vitest';
import { exploreHref, lastSpotCookie, parseLastSpot, cleanName } from '../src/lib/lastSpot';

describe('last spot', () => {
  it('round-trips through the cookie', () => {
    const c = lastSpotCookie(36.95471, -122.02512, 'Santa Cruz, CA');
    const v = c.split(';')[0].split('=')[1];
    expect(parseLastSpot(v)).toEqual({ lat: 36.9547, lon: -122.0251, name: 'Santa Cruz, CA' });
  });
  it('rejects junk', () => {
    expect(parseLastSpot('abc')).toBeNull();
    expect(parseLastSpot('95,10,x')).toBeNull();
    expect(parseLastSpot(undefined)).toBeNull();
  });
  it('builds explore links', () => {
    expect(exploreHref(1, 2)).toBe('/explore/1.0000,2.0000');
    expect(exploreHref(1, 2, 'A B')).toBe('/explore/1.0000,2.0000?name=A%20B');
  });
});

describe('cleanName', () => {
  it('drops junk an old link left on the name', () => {
    expect(cleanName('36.977°N 122.041°W,tiles=google')).toBe('36.977°N 122.041°W');
    expect(cleanName('Santa Cruz')).toBe('Santa Cruz');
    expect(cleanName('Avila Beach, CA')).toBe('Avila Beach, CA');
    expect(cleanName(',tiles=google')).toBeUndefined();
  });
});

it('does not preserve generated coordinate labels as named destinations', () => {
  const stale = '36.952°N 122.037°W';
  expect(exploreHref(37, -122, stale)).toBe('/explore/37.0000,-122.0000');
  expect(parseLastSpot(encodeURIComponent('37,-122,' + stale))?.name).toBeUndefined();
  expect(decodeURIComponent(lastSpotCookie(37, -122, stale))).not.toContain(stale);
  expect(exploreHref(37, -122, 'Santa Cruz')).toContain('name=Santa%20Cruz');
});
