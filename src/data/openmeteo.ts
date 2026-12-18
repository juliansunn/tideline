// Open-Meteo marine (wave models) and forecast (GFS/HRRR blend) APIs.
// Free for non-commercial use, CC BY 4.0: credit Open-Meteo in the UI.

import { getJSON } from './net';

export type Partition = { h: number | null; p: number | null; d: number | null };
export type MarineHour = { t: number; sea: Partition; swell: Partition; swell2: Partition; wind: Partition; sst: number | null };
export type Marine = { gridLat: number; gridLon: number; hourly: MarineHour[] };
export type WeatherHour = {
  t: number; airC: number | null; windMs: number | null; windDir: number | null; gustMs: number | null;
  humidityPct?: number | null; cloud: number | null; visKm: number | null; precipMm: number | null; code: number | null;
};
export type Weather = { tz: string; hourly: WeatherHour[]; sun: Array<{ rise: number; set: number }> };

type Hourly = Record<string, Array<number | null>>;

const MARINE_VARS = [
  'wave_height', 'wave_direction', 'wave_period',
  'swell_wave_height', 'swell_wave_direction', 'swell_wave_period',
  'secondary_swell_wave_height', 'secondary_swell_wave_direction', 'secondary_swell_wave_period',
  'wind_wave_height', 'wind_wave_direction', 'wind_wave_period',
  'sea_surface_temperature',
];

export function parseMarine(body: { latitude: number; longitude: number; hourly: Hourly }): Marine {
  const h = body.hourly;
  const at = (k: string, i: number) => h[k]?.[i] ?? null;
  const part = (prefix: string, i: number): Partition => ({ h: at(`${prefix}_height`, i), p: at(`${prefix}_period`, i), d: at(`${prefix}_direction`, i) });
  return {
    gridLat: body.latitude,
    gridLon: body.longitude,
    hourly: (h.time as number[]).map((t, i) => ({
      t,
      sea: part('wave', i),
      swell: part('swell_wave', i),
      swell2: part('secondary_swell_wave', i),
      wind: part('wind_wave', i),
      sst: at('sea_surface_temperature', i),
    })),
  };
}

export async function marine(lat: number, lon: number): Promise<Marine> {
  const params = new URLSearchParams({
    latitude: String(lat), longitude: String(lon), hourly: MARINE_VARS.join(','),
    past_days: '1', forecast_days: '7', cell_selection: 'sea', timeformat: 'unixtime', length_unit: 'metric',
  });
  return parseMarine((await getJSON(`https://marine-api.open-meteo.com/v1/marine?${params}`, { retries: 1 })) as never);
}

export function parseWeather(body: { timezone: string; hourly: Hourly; daily: Hourly }): Weather {
  const h = body.hourly;
  const at = (k: string, i: number) => h[k]?.[i] ?? null;
  const vis = (i: number) => {
    const v = at('visibility', i);
    return v === null ? null : v / 1000;
  };
  return {
    tz: body.timezone,
    hourly: (h.time as number[]).map((t, i) => ({
      t, humidityPct: at('relative_humidity_2m', i), airC: at('temperature_2m', i), windMs: at('wind_speed_10m', i), windDir: at('wind_direction_10m', i),
      gustMs: at('wind_gusts_10m', i), cloud: at('cloud_cover', i), visKm: vis(i), precipMm: at('precipitation', i),
      code: at('weather_code', i),
    })),
    sun: (body.daily.sunrise ?? []).map((rise, i) => ({ rise: rise as number, set: body.daily.sunset[i] as number })),
  };
}

export async function weather(lat: number, lon: number): Promise<Weather> {
  const params = new URLSearchParams({
    latitude: String(lat), longitude: String(lon),
    hourly: 'temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,cloud_cover,visibility,precipitation,weather_code',
    daily: 'sunrise,sunset', wind_speed_unit: 'ms', past_days: '1', forecast_days: '7', timezone: 'auto', timeformat: 'unixtime',
  });
  return parseWeather((await getJSON(`https://api.open-meteo.com/v1/forecast?${params}`, { retries: 1 })) as never);
}
