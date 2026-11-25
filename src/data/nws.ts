// NWS active alerts for a point (high surf, coastal flood, rip currents, ...).

import { getJSON } from './net';

export type Alert = { event: string; headline: string; severity: string; ends: string | null; url: string };

export async function alerts(lat: number, lon: number): Promise<Alert[]> {
  const body = (await getJSON(`https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`, { retries: 1 })) as {
    features?: Array<{ id: string; properties: { event: string; headline: string | null; severity: string; ends: string | null; expires: string | null } }>;
  };
  return (body.features ?? []).map((f) => ({
    event: f.properties.event,
    headline: f.properties.headline ?? f.properties.event,
    severity: f.properties.severity,
    ends: f.properties.ends ?? f.properties.expires,
    url: f.id,
  }));
}
