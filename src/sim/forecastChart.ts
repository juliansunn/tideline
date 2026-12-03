// The 7-day strip on the spot page: tide (predicted and observed), wave
// height, and wind arrows on one time axis, with night shading and a
// draggable playhead.

import type { TidePoint, TideTurn } from './types';

const FT = 0.3048;

export type ForecastData = {
  start: number;
  end: number;
  tide?: { curve: TidePoint[]; turns: TideTurn[]; observed: TidePoint[] | null; mhhw: number };
  lake?: { observed: TidePoint[] };
  waves?: Array<{ t: number; sea: number | null; swell: number | null }>;
  wind?: Array<{ t: number; ms: number | null; dir: number | null }>;
  nights?: Array<[number, number]>;
};

function css(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function windColor(ms: number): string {
  const k = ms * 1.94384;
  if (k < 8) return '#4fb4be';
  if (k < 15) return '#9fd3a8';
  if (k < 22) return '#f4c34f';
  if (k < 30) return '#ef9a55';
  return '#ef5f55';
}

export class ForecastChart {
  data: ForecastData | null = null;
  t = 0;
  now = 0;
  pad = { l: 44, r: 14, t: 16, b: 22 };
  private ctx: CanvasRenderingContext2D;
  private abort = new AbortController();
  private dayFmt: Intl.DateTimeFormat;
  private shortDay: Intl.DateTimeFormat;
  private hourOnly: Intl.DateTimeFormat;

  constructor(private canvas: HTMLCanvasElement, opts: { timeZone: string; onScrub: (t: number) => void }) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    this.ctx = ctx;
    const timeZone = opts.timeZone;
    this.dayFmt = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' });
    this.shortDay = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' });
    this.hourOnly = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' });
    const signal = this.abort.signal;
    let dragging = false;
    const toTime = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (e.clientX - r.left - this.pad.l) / (r.width - this.pad.l - this.pad.r)));
      return this.data ? this.data.start + f * (this.data.end - this.data.start) : 0;
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.data) return;
      dragging = true;
      canvas.setPointerCapture(e.pointerId);
      opts.onScrub(toTime(e));
    }, { signal });
    canvas.addEventListener('pointermove', (e) => dragging && opts.onScrub(toTime(e)), { signal });
    canvas.addEventListener('pointerup', () => (dragging = false), { signal });
    canvas.addEventListener('pointercancel', () => (dragging = false), { signal });
    canvas.addEventListener('keydown', (e) => {
      if (!this.data) return;
      const step = e.shiftKey ? 3 * 3600 : 1800;
      if (e.key === 'ArrowRight') opts.onScrub(Math.min(this.data.end, this.t + step));
      else if (e.key === 'ArrowLeft') opts.onScrub(Math.max(this.data.start, this.t - step));
      else return;
      e.preventDefault();
    }, { signal });
  }

  dispose() {
    this.abort.abort();
  }

  draw() {
    const { canvas, ctx } = this;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const d = this.data;
    if (!d) return;
    const { l, r, t: pt, b } = this.pad;
    const H = h - pt - b;
    const X = (t: number) => l + ((t - d.start) / (d.end - d.start)) * (w - l - r);
    const bands = { tide: [pt, pt + H * 0.5], waves: [pt + H * 0.58, pt + H * 0.82], wind: pt + H * 0.93 };
    const ink = css('--ink-2');
    const faint = css('--line');
    const sea = css('--sea');
    const accent = css('--accent');
    const sand = css('--sand');
    const mono = css('--font-mono');
    ctx.font = `10.5px ${mono}`;
    ctx.textBaseline = 'middle';

    // Night shading.
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    for (const [a, z] of d.nights ?? []) {
      if (z < d.start || a > d.end) continue;
      const x0 = Math.max(l, X(a));
      const x1 = Math.min(w - r, X(z));
      ctx.fillRect(x0, pt - 6, x1 - x0, H + 6);
    }

    // Day boundaries.
    const pxPerDay = ((w - l - r) * 86400) / (d.end - d.start);
    const label = pxPerDay < 120 ? this.shortDay : this.dayFmt;
    ctx.strokeStyle = faint;
    ctx.lineWidth = 1;
    ctx.fillStyle = ink;
    ctx.textAlign = 'left';
    for (let t = Math.ceil(d.start / 3600) * 3600; t <= d.end; t += 3600) {
      if (Number(this.hourOnly.format(new Date(t * 1000))) !== 0) continue;
      const x = X(t);
      ctx.beginPath();
      ctx.moveTo(x, pt - 6);
      ctx.lineTo(x, h - b);
      ctx.stroke();
      if (x + 60 < w) ctx.fillText(label.format(new Date((t + 43200) * 1000)), x + 4, h - 9);
    }

    // Band labels, inside the plot so they never collide with the axis ticks.
    ctx.textAlign = 'left';
    ctx.font = `600 9.5px ${mono}`;
    const tag = (text: string, y: number) => {
      const wTxt = ctx.measureText(text).width + 8;
      ctx.fillStyle = 'rgba(11, 18, 24, 0.75)';
      ctx.fillRect(l + 4, y - 7, wTxt, 14);
      ctx.fillStyle = ink;
      ctx.textAlign = 'left';
      ctx.fillText(text, l + 8, y);
    };
    ctx.font = `10.5px ${mono}`;

    // Tide band.
    const tidePts = d.tide?.curve ?? d.lake?.observed ?? [];
    const obs = d.tide?.observed ?? null;
    if (tidePts.length) {
      const all = [...tidePts, ...(obs ?? [])].map((p) => p.h);
      const lo = Math.min(...all, d.tide ? -0.2 : Infinity);
      const hi = Math.max(...all, d.tide?.mhhw ?? -Infinity);
      const span = Math.max(hi - lo, 0.3);
      const [y0, y1] = bands.tide;
      const Y = (m: number) => y1 - ((m - lo) / span) * (y1 - y0);
      const vis = tidePts.filter((p) => p.t >= d.start - 600 && p.t <= d.end + 600);
      if (d.tide) {
        ctx.strokeStyle = sand;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(l, Y(d.tide.mhhw));
        ctx.lineTo(w - r, Y(d.tide.mhhw));
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // Axis ticks: low and high in feet.
      ctx.fillStyle = ink;
      ctx.textAlign = 'right';
      ctx.fillText((hi / FT).toFixed(0), l - 6, Y(hi));
      ctx.fillText((lo / FT).toFixed(0), l - 6, Y(lo));
      const path = new Path2D();
      vis.forEach((p, i) => (i ? path.lineTo(X(p.t), Y(p.h)) : path.moveTo(X(p.t), Y(p.h))));
      const area = new Path2D(path);
      if (vis.length) {
        area.lineTo(X(vis[vis.length - 1].t), y1);
        area.lineTo(X(vis[0].t), y1);
      }
      const grad = ctx.createLinearGradient(0, y0, 0, y1);
      grad.addColorStop(0, 'rgba(79, 180, 190, 0.45)');
      grad.addColorStop(1, 'rgba(79, 180, 190, 0.02)');
      ctx.fillStyle = grad;
      ctx.fill(area);
      ctx.strokeStyle = sea;
      ctx.lineWidth = 2;
      ctx.stroke(path);
      if (obs?.length) {
        ctx.strokeStyle = '#e8f3f5';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        obs.filter((p) => p.t >= d.start).forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.h)) : ctx.moveTo(X(p.t), Y(p.h))));
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (d.tide) {
        ctx.textAlign = 'center';
        for (const turn of d.tide.turns) {
          if (turn.t < d.start || turn.t > d.end) continue;
          const x = X(turn.t);
          const y = Y(turn.h);
          ctx.fillStyle = sea;
          ctx.beginPath();
          ctx.arc(x, y, 2.3, 0, Math.PI * 2);
          ctx.fill();
          if (pxPerDay < 170 && turn.kind === 'H') continue;
          ctx.fillStyle = ink;
          ctx.fillText((turn.h / FT).toFixed(1), x, turn.kind === 'H' ? y - 9 : y + 10);
        }
      }
    } else {
      ctx.fillStyle = ink;
      ctx.textAlign = 'center';
      ctx.fillText('No tide station within 150 km', (l + w - r) / 2, (bands.tide[0] + bands.tide[1]) / 2);
    }

    // Wave band.
    const waves = d.waves?.filter((p) => p.t >= d.start - 3600 && p.t <= d.end + 3600 && p.sea !== null) ?? [];
    if (waves.length) {
      const [y0, y1] = bands.waves;
      const maxFt = Math.max(4, Math.ceil(Math.max(...waves.map((p) => (p.sea ?? 0) / FT)) / 2) * 2);
      const Y = (m: number) => y1 - (m / FT / maxFt) * (y1 - y0);
      const area = new Path2D();
      waves.forEach((p, i) => (i ? area.lineTo(X(p.t), Y(p.sea!)) : area.moveTo(X(p.t), Y(p.sea!))));
      area.lineTo(X(waves[waves.length - 1].t), y1);
      area.lineTo(X(waves[0].t), y1);
      ctx.fillStyle = 'rgba(232, 243, 245, 0.22)';
      ctx.fill(area);
      ctx.strokeStyle = 'rgba(232, 243, 245, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      waves.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.sea!)) : ctx.moveTo(X(p.t), Y(p.sea!))));
      ctx.stroke();
      const swell = waves.filter((p) => p.swell !== null);
      if (swell.length) {
        ctx.strokeStyle = sea;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        swell.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.swell!)) : ctx.moveTo(X(p.t), Y(p.swell!))));
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.fillStyle = ink;
      ctx.textAlign = 'right';
      ctx.fillText(String(maxFt), l - 6, y0);
      ctx.fillText('0', l - 6, y1);
    } else {
      ctx.fillStyle = ink;
      ctx.textAlign = 'center';
      ctx.fillText('No wave forecast here', (l + w - r) / 2, (bands.waves[0] + bands.waves[1]) / 2);
    }

    // Wind arrows, every 3 hours (6 on narrow screens). Arrows point downwind.
    const every = pxPerDay < 160 ? 6 : 3;
    for (const p of d.wind ?? []) {
      if (p.t < d.start || p.t > d.end || p.ms === null || p.dir === null) continue;
      if (Math.round(p.t / 3600) % every !== 0) continue;
      const x = X(p.t);
      const len = 8 + Math.min(p.ms, 18) * 0.4;
      const a = ((p.dir + 180) * Math.PI) / 180;
      const dx = Math.sin(a) * len;
      const dy = -Math.cos(a) * len;
      ctx.strokeStyle = ctx.fillStyle = windColor(p.ms);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x - dx / 2, bands.wind - dy / 2);
      ctx.lineTo(x + dx / 2, bands.wind + dy / 2);
      ctx.stroke();
      const hx = x + dx / 2;
      const hy = bands.wind + dy / 2;
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(hx - Math.sin(a - 0.5) * 4, hy + Math.cos(a - 0.5) * 4);
      ctx.lineTo(hx - Math.sin(a + 0.5) * 4, hy + Math.cos(a + 0.5) * 4);
      ctx.closePath();
      ctx.fill();
    }

    ctx.font = `600 9.5px ${mono}`;
    tag(d.lake ? 'WATER LEVEL · ft' : 'TIDE · ft', bands.tide[0] + 4);
    tag('WAVES · ft (dashed: swell)', bands.waves[0] + 4);
    tag('WIND', bands.wind - 12);
    ctx.font = `10.5px ${mono}`;

    // Now marker and playhead.
    if (this.now >= d.start && this.now <= d.end) {
      const x = X(this.now);
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1;
      ctx.setLineDash([1, 3]);
      ctx.beginPath();
      ctx.moveTo(x, pt - 6);
      ctx.lineTo(x, h - b);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const x = X(this.t);
    ctx.strokeStyle = accent;
    ctx.fillStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, pt - 4);
    ctx.lineTo(x, h - b);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, pt - 4, 5, 0, Math.PI * 2);
    ctx.fill();
  }
}
