// What this device can draw, for the quality governor's first rung (see
// engine.ts LADDER): no settings to pick, and no visible step down right
// after the first view. The rung a device settled on is remembered and wins
// next time; the guess below is for a first visit.

/** Signals about the device, as read once at start. */
export type DeviceSignals = {
  /** devicePixelRatio, capped at 2 as the renderer does */
  dpr: number;
  /** canvas size in CSS pixels */
  w: number;
  h: number;
  /** a phone or tablet (touch first) */
  mobile: boolean;
  /** WEBGL_debug_renderer_info's renderer, lower case ('' when hidden) */
  gpu: string;
  /** navigator.deviceMemory (GB), hardwareConcurrency */
  memory?: number;
  cores?: number;
};

export function readSignals(gl: WebGL2RenderingContext | null, w = window.innerWidth, h = window.innerHeight): DeviceSignals {
  let gpu = '';
  try {
    const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
    gpu = String((gl && dbg && gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) || (gl && gl.getParameter(gl.RENDERER)) || '');
  } catch { /* hidden */ }
  const nav = navigator as Navigator & { deviceMemory?: number };
  return { dpr: Math.min(window.devicePixelRatio || 1, 2), w, h, mobile: isMobile(), gpu: gpu.toLowerCase(), memory: nav.deviceMemory, cores: nav.hardwareConcurrency };
}

/** Touch first: a phone or tablet (an iPad says it's a Mac, but has touch points). */
export function isMobile() {
  if (typeof navigator === 'undefined') return false;
  if (/Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent)) return true;
  return navigator.maxTouchPoints > 1 && typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches;
}

/** A first guess at the rung (0 = best of levels) this device holds its frame rate at. */
export function guessRung(s: DeviceSignals, levels: number): number {
  const g = s.gpu;
  if (/swiftshader|llvmpipe|softpipe|software|basic render/.test(g)) return levels - 1;
  let r: number;
  if (s.mobile) {
    const adreno = /adreno[^0-9]*(\d{3})/.exec(g), mali = /mali-g(\d+)/.exec(g);
    if (adreno) r = +adreno[1] >= 730 ? 3 : +adreno[1] >= 640 ? 4 : 6;
    else if (mali) r = +mali[1] >= 76 ? 4 : 6; // G76, G77, G78, G710, G715...
    else if (/apple/.test(g)) r = 3; // iPhone and iPad (Safari names no model)
    else r = 5;
  } else if (/apple m\d|apple gpu|nvidia|geforce|rtx|quadro|radeon (rx|pro)|amd radeon(?! (graphics|vega \d\b))|intel.*arc/.test(g)) r = 0;
  else if (/iris|radeon/.test(g)) r = 2;
  else if (/intel|uhd|hd graphics/.test(g)) r = 4;
  else r = 1; // unknown (renderer hidden): a capable desktop most likely; the governor steps down if not
  if ((s.memory !== undefined && s.memory <= 2) || (s.cores !== undefined && s.cores <= 2)) r += 2;
  else if ((s.memory !== undefined && s.memory <= 4) || (s.cores !== undefined && s.cores <= 4)) r += 1;
  // Pixels to fill: a Retina laptop (3024 × 1890, 5.7 M) is what the top rungs are measured on.
  const px = s.w * s.h * s.dpr * s.dpr;
  if (px > 10e6) r += 2;
  else if (px > 7e6) r += 1;
  return Math.max(0, Math.min(levels - 1, r));
}

const KEY = 'tl-rung';
/** One device, one entry: the GPU and the screen (not the window: it changes). */
export function deviceKey(s: DeviceSignals) {
  const sw = typeof screen !== 'undefined' ? screen.width : s.w, sh = typeof screen !== 'undefined' ? screen.height : s.h;
  return `${s.gpu}|${sw}x${sh}@${s.dpr}`;
}

/** The rung this device settled on last time, if any. */
export function rememberedRung(key: string): number | null {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, number>;
    return Number.isInteger(all[key]) ? all[key] : null;
  } catch { return null; }
}

export function rememberRung(key: string, rung: number) {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, number>;
    delete all[key];
    all[key] = rung;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 4))) delete all[k]; // the latest few devices (displays) only
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch { /* private mode */ }
}

/** Settings that were removed (#60) and must not stick from an older visit. */
export function forgetRemovedSettings() {
  try { localStorage.removeItem('tl-terrain'); } catch { /* private mode */ }
}
