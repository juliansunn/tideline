import { describe, expect, test } from 'vitest';
import { advanceWaterTravel, gustRatio, moonEquatorial, moonPosition, nextSunEvent, skyState, sunEquatorial, sunPosition, toWorld, weatherAt, CLEAR } from '../src/sim/sky';

const RAD = Math.PI / 180;
const sep = (a: { ra: number; dec: number }, b: { ra: number; dec: number }) =>
  Math.acos(Math.sin(a.dec * RAD) * Math.sin(b.dec * RAD) + Math.cos(a.dec * RAD) * Math.cos(b.dec * RAD) * Math.cos((a.ra - b.ra) * RAD)) / RAD;

describe('sun and moon', () => {
  test('equinox noon at Greenwich: sun due south at 90° minus latitude', () => {
    const p = sunPosition(Date.UTC(2026, 2, 20, 12, 7) / 1000, 51.5, 0);
    expect(p.alt).toBeCloseTo(38.5, 0);
    expect(Math.abs(p.az - 180)).toBeLessThan(3);
  });
  test('Santa Cruz solstice: high noon sun, below the horizon at midnight', () => {
    const noon = sunPosition(Date.UTC(2026, 5, 21, 20, 8) / 1000, 36.96, -122.02);
    expect(noon.alt).toBeGreaterThan(75);
    expect(noon.alt).toBeLessThan(78);
    expect(sunPosition(Date.UTC(2026, 5, 22, 8, 0) / 1000, 36.96, -122.02).alt).toBeLessThan(-20);
  });
  test('full moon sits opposite the sun; new moon next to it', () => {
    const full = Date.UTC(2026, 10, 24, 14, 53) / 1000;
    expect(sep(sunEquatorial(full), moonEquatorial(full))).toBeGreaterThan(173);
    const newMoon = Date.UTC(2026, 11, 9, 0, 52) / 1000; // 9 Dec 2026
    expect(sep(sunEquatorial(newMoon), moonEquatorial(newMoon))).toBeLessThan(8);
    expect(moonPosition(full, 36.96, -122.02).alt).toBeDefined();
  });
  test('world direction: east is +x, south is +z', () => {
    const e = toWorld({ alt: 0, az: 90 });
    expect(e[0]).toBeCloseTo(1, 6);
    expect(toWorld({ alt: 0, az: 180 })[2]).toBeCloseTo(1, 6);
  });
});

describe('sky state and weather', () => {
  test('night is dark with stars; overcast mutes the sun', () => {
    const night = skyState({ alt: -30, az: 0 }, { alt: -10, az: 0 }, 0, CLEAR);
    expect(night.night).toBeCloseTo(1, 3);
    // Moonless night keeps a dim blue floor so the coast stays readable.
    expect(Math.max(...night.keyColor)).toBeLessThan(0.2);
    expect(night.keyColor[2]).toBeGreaterThan(night.keyColor[0]);
    const clear = skyState({ alt: 40, az: 180 }, { alt: -10, az: 0 }, 0, CLEAR);
    const grey = skyState({ alt: 40, az: 180 }, { alt: -10, az: 0 }, 0, { ...CLEAR, cloud: 1 });
    expect(grey.keyColor[0]).toBeLessThan(clear.keyColor[0] * 0.4);
    expect(clear.night).toBe(0);
  });
  test('weather interpolates between hours and wraps wind direction', () => {
    const rows = [
      { t: 0, cloud: 20, visKm: 20, precipMm: 0, windMs: 4, windDir: 350 },
      { t: 3600, cloud: 80, visKm: 10, precipMm: 2, windMs: 8, windDir: 10 },
    ];
    const w = weatherAt(rows, 1800)!;
    expect(w.cloud).toBeCloseTo(0.5, 6);
    expect(w.windMs).toBeCloseTo(6, 6);
    expect(w.windFrom).toBeCloseTo(0, 6);
  });
});

test('sunset stays fixed during playback and flips to sunrise after crossing', () => {
  const t = Date.UTC(2026, 5, 21, 20) / 1000;
  const event = (at: number) => nextSunEvent(at, 36.96, -122.02);
  const sunset = event(t).at!;
  expect(sunset).toBeGreaterThan(t);
  expect(event(t + 233.2).at).toBe(sunset);
  expect(event(sunset - 1).up).toBe(true);
  expect(event(sunset).up).toBe(false);
  expect(event(sunset).at).toBeGreaterThan(sunset);
  expect(nextSunEvent(t, 89, 0).at).toBeNull();
});

describe('aerial perspective', () => {
  const sky = (alt = 6, az = 90, coastal = true, humidityPct = 98, visKm = 10) =>
    skyState({ alt, az }, { alt: -30, az: 0 }, 0, { ...CLEAR, humidityPct, visKm }, coastal);

  test('low mist follows humid coastal mornings and clears in good visibility', () => {
    expect(sky().marine).toBeCloseTo(1);
    expect(sky(6, 90, false).marine).toBe(0);
    expect(sky(6, 270).marine).toBe(0);
    expect(sky(50).marine).toBe(0);
    expect(sky(6, 90, true, 55).marine).toBe(0);
    expect(sky(6, 90, true, 98, 40).marine).toBe(0);
  });

  test('clear days favour blue scatter, haze favours forward scatter', () => {
    const clear = sky(50, 90, true, 50, 40);
    expect(clear.rayleigh).toBeGreaterThan(sky().rayleigh);
    expect(clear.mieGlow).toBeLessThan(sky().mieGlow);
    expect(sky(-20).mieGlow).toBe(0);
    expect(sky(-20).rayleigh).toBe(0);
  });

  test('interpolates humidity with a dry fallback for older forecasts', () => {
    const row = { t: 0, visKm: 20, windMs: 4, windDir: 180, precipMm: 0, cloud: 0 };
    expect(weatherAt([{ ...row, humidityPct: 80 }, { ...row, t: 3600, humidityPct: 100 }], 1800)?.humidityPct).toBe(90);
    expect(weatherAt([row], 0)?.humidityPct).toBe(60);
  });
});

describe('gusts (#71)', () => {
  test('gust ratio from the forecast, a typical one otherwise', () => {
    expect(gustRatio(10, 15)).toBeCloseTo(1.5, 6);
    expect(gustRatio(10, 40)).toBe(2);
    expect(gustRatio(20, 8)).toBe(1.35); // sandbox gale over a calm forecast's gusts
    expect(gustRatio(0, 3)).toBe(1.35);
    expect(gustRatio(10, null)).toBe(1.35);
  });
  test('weatherAt carries gusts through, and the sky hands the ratio on', () => {
    const row = { t: 0, cloud: 50, visKm: 20, precipMm: 0, windMs: 10, windDir: 270, gustMs: 14 };
    const w = weatherAt([row, { ...row, t: 3600, gustMs: 18 }], 1800)!;
    expect(w.gustMs).toBeCloseTo(16, 6);
    expect(weatherAt([{ ...row, gustMs: null }], 0)!.gustMs).toBeUndefined();
    const sky = skyState({ alt: 30, az: 180 }, { alt: -10, az: 0 }, 0.5, w);
    expect(sky.gust).toBeCloseTo(1.6, 6);
    expect(skyState({ alt: 30, az: 180 }, { alt: -10, az: 0 }, 0.5, CLEAR).gust).toBe(1.35);
  });
});

test('surface travel follows elapsed wave time, even when the wind turns after a long gale', () => {
  const travel = { x: 0, y: 0, z: 0 };
  advanceWaterTravel(travel, [0, 20], 900);
  expect(travel.y).toBeCloseTo(540);
  advanceWaterTravel(travel, [60, 0], 1);
  expect(travel.x).toBeGreaterThan(0);
  expect(travel.x).toBeLessThanOrEqual(1);
  expect(travel.y).toBeCloseTo(540);
  expect(travel.z).toBeCloseTo(540 + travel.x);
  const paused = { ...travel };
  advanceWaterTravel(travel, [0, -20], 0);
  expect(travel).toEqual(paused);
});
