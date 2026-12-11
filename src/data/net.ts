// fetch with a timeout, retries on 5xx/429/network errors, and a real User-Agent.

export const USER_AGENT = 'tideline/0.2 (coastal tide simulator; https://github.com/juliansunn/tideline)';

export class FetchError extends Error {}

/** In a browser (page or worker) User-Agent can't be set, and asking makes a
 *  CORS preflight most public APIs refuse; the browser's own UA goes instead. */
export const IN_BROWSER = typeof window !== 'undefined' || 'WorkerGlobalScope' in globalThis;

/** NDBC buoy files (realtime2): direct on the server; in a browser through
 *  /api/ndbc, since NDBC doesn't allow cross-origin reads. */
export const ndbcUrl = (file: string) => (IN_BROWSER ? `/api/ndbc?f=${encodeURIComponent(file)}` : `https://www.ndbc.noaa.gov/data/realtime2/${file}`);

export async function getText(url: string, { timeoutMs = 20000, retries = 2 } = {}): Promise<string> {
  const host = new URL(url, globalThis.location?.href).host; // relative: a same-site proxy (ndbcUrl)
  let last: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers: IN_BROWSER ? {} : { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) return await res.text();
      last = new Error(`HTTP ${res.status}`);
      if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
    } catch (err) {
      last = err;
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  throw new FetchError(`Could not reach ${host}: ${last instanceof Error ? last.message : String(last)}`);
}

export async function getJSON(url: string, opts?: { timeoutMs?: number; retries?: number }): Promise<unknown> {
  return JSON.parse(await getText(url, opts));
}
