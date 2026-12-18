// Which data source a request goes to, by host and path. Only this label is
// kept for diagnostics: never the URL (it carries coordinates and tile ids).

export const PROVIDERS = ['NOAA', 'Terrarium', 'Imagery', 'Weather', 'Tides', 'Buoys', 'Map data', 'Traffic', 'Search', 'App', 'Other'] as const;
export type Provider = (typeof PROVIDERS)[number];

const HOSTS: Array<[RegExp, Provider]> = [
  [/(^|\.)tidesandcurrents\.noaa\.gov$/, 'Tides'],
  [/(^|\.)ndbc\.noaa\.gov$/, 'Buoys'],
  [/(^|\.)weather\.gov$/, 'Weather'],
  [/(^|\.)noaa\.gov$/, 'NOAA'],
  [/(^|\.)(nationalmap\.gov|geoplatform\.gov|maps\.eox\.at)$/, 'Imagery'],
  [/(^|\.)open-meteo\.com$/, 'Weather'],
  [/(^|\.)earthdata\.nasa\.gov$/, 'Weather'],
  [/(^|\.)(openfreemap\.org|overturemaps\.org)$/, 'Map data'],
  [/^overturemaps-/, 'Map data'],
  [/(^|\.)(adsb\.lol|adsbdb\.com|aisstream\.io)$/, 'Traffic'],
  [/(^|\.)(openstreetmap\.org|photon\.komoot\.io)$/, 'Search'],
];

const PATHS: Array<[RegExp, Provider]> = [
  [/^\/api\/(dem|scene\/terrain)\b/, 'NOAA'],
  [/^\/api\/(scene\/imagery|closeup|canopy)\b/, 'Imagery'],
  [/^\/api\/(weather|conditions|coast)\b/, 'Weather'],
  [/^\/api\/(tides|scene)\b/, 'Tides'],
  [/^\/catalog\/tides\b/, 'Tides'],
  [/^\/api\/(ndbc|waves)\b/, 'Buoys'],
  [/^\/api\/traffic\b/, 'Traffic'],
  [/^\/api\/geocode\b/, 'Search'],
];

/** origin: the page's own (relative URLs are same-site API routes and assets). */
export function providerOf(url: string, origin = 'http://local'): Provider {
  let u: URL;
  try { u = new URL(url, origin); } catch { return 'Other'; }
  if (u.protocol === 'blob:' || u.protocol === 'data:') return 'App';
  if (u.host === 's3.amazonaws.com' && u.pathname.startsWith('/elevation-tiles-prod/')) return 'Terrarium';
  if (/^elevation-tiles-prod\./.test(u.host)) return 'Terrarium';
  for (const [re, p] of HOSTS) if (re.test(u.host)) return p;
  if (u.origin === new URL(origin).origin) {
    for (const [re, p] of PATHS) if (re.test(u.pathname)) return p;
    return 'App';
  }
  return 'Other';
}
