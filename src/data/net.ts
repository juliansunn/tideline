// fetch with a timeout, retries on 5xx/429/network errors, and a real User-Agent.

export const USER_AGENT = 'tideline/0.2 (coastal tide simulator; https://github.com/juliansunn/tideline)';

export class FetchError extends Error {}

export async function getText(url: string, { timeoutMs = 20000, retries = 2 } = {}): Promise<string> {
  const host = new URL(url).host;
  let last: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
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
