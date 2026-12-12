// The timeline: the tide curve with its highs and lows and the wave runup
// band, night and twilight, day boundaries, and a draggable playhead. Short
// (a ribbon) it shows the shape only; tall it adds the scales and numbers.
// Away from the sea (tide = false) it is days and nights alone.

import { FT } from './physics';
import { sunPosition } from './sky';
import type { Datums, TideWindow } from './types';

function css(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export class TideChart {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  onScrub: (t: number) => void;
  data: TideWindow | null = null;
  datums: Datums | null = null;
  t = 0;
  now = 0;
  runup = 0;
  /** Draw the tide (the timeline: only when asked; the tide chart: always). */
  tide = true;
  /** Day and night shading, sunrise and sunset ticks. */
  sun = true;
  /** The forecast's cloud and rain (when there is one). */
  weather = true;
  /** Hourly sky for the strip: cloud (0..1) and rain (mm/h). */
  private sky: { t: number; cloud: number; rain: number }[] = [];
  private skyKey = 0;
  /** Where night falls (degrees). */
  lat = 0;
  lon = 0;
  start = 0;
  end = 1;
  minH = 0;
  maxH = 1;
  /** The curve's own range (the ribbon fits it, without the scales' headroom). */
  private lowH = 0;
  private highH = 1;
  pad = { l: 40, r: 12, t: 18, b: 22 };
  /** Under this height (CSS px) the chart is a ribbon: no scales or numbers. */
  static RIBBON = 80;
  private dayFmt!: Intl.DateTimeFormat;
  private weekdayFmt!: Intl.DateTimeFormat;
  private hourOnly!: Intl.DateTimeFormat;
  private abort = new AbortController();
  /** Size in CSS pixels (observed: reading it per frame could force a layout). */
  private cw = 0;
  private ch = 0;
  private drawn = '';
  private resize: ResizeObserver | null = null;
  private nightKey = '';
  /** Dark spans in the window: [start, end, depth] with depth 1 night, 0.5 twilight. */
  private nights: [number, number, number][] = [];
  /** Sunrises (1) and sunsets (-1) in the window. */
  private sunEvents: [number, 1 | -1][] = [];

  constructor(canvas: HTMLCanvasElement, { timeZone, onScrub }: { timeZone: string; onScrub: (t: number) => void }) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    this.ctx = ctx;
    this.onScrub = onScrub;
    this.cw = canvas.clientWidth;
    this.ch = canvas.clientHeight;
    if (typeof ResizeObserver !== 'undefined') {
      this.resize = new ResizeObserver(() => { this.cw = canvas.clientWidth; this.ch = canvas.clientHeight; });
      this.resize.observe(canvas);
    }
    this.setTimeZone(timeZone);

    const opts = { signal: this.abort.signal };
    let dragging = false;
    const toTime = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const { l, r: pr } = this.pad;
      const f = Math.min(1, Math.max(0, (x - l) / (r.width - l - pr)));
      return this.start + f * (this.end - this.start);
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.data) return;
      dragging = true;
      canvas.setPointerCapture(e.pointerId);
      this.onScrub(toTime(e));
    }, opts);
    canvas.addEventListener('pointermove', (e) => dragging && this.onScrub(toTime(e)), opts);
    const stop = () => (dragging = false);
    canvas.addEventListener('pointerup', stop, opts);
    canvas.addEventListener('pointercancel', stop, opts);
    canvas.addEventListener('keydown', (e) => {
      if (!this.data) return;
      const step = e.shiftKey ? 3600 : 900;
      if (e.key === 'ArrowRight') this.onScrub(Math.min(this.end, this.t + step));
      else if (e.key === 'ArrowLeft') this.onScrub(Math.max(this.start, this.t - step));
      else return;
      e.preventDefault();
    }, opts);
  }

  dispose() {
    this.abort.abort();
    this.resize?.disconnect();
  }

  /** Day and hour labels in this time zone (the place's, once it is known). */
  setTimeZone(timeZone: string) {
    this.dayFmt = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' });
    this.weekdayFmt = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' });
    this.hourOnly = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' });
    this.drawn = '';
  }

  /** The hourly forecast, drawn into the daylight: clear bright, overcast grey, rain as blue bars. */
  setSky(rows: { t: number; cloud: number | null; precipMm: number | null }[]) {
    this.sky = rows.map((r) => ({ t: r.t, cloud: Math.min(1, (r.cloud ?? 0) > 1 ? (r.cloud ?? 0) / 100 : r.cloud ?? 0), rain: r.precipMm ?? 0 }));
    this.skyKey++;
    this.drawn = '';
  }

  setData(data: TideWindow, datums: Datums) {
    this.data = data;
    this.datums = datums;
    this.start = data.start;
    this.end = data.end;
    const hs = data.curve.map((p) => p.h);
    this.minH = Math.min(-0.3, ...hs) - 0.1;
    this.maxH = Math.max(datums.mhhw, ...hs);
    this.lowH = Math.min(...hs);
    this.highH = Math.max(...hs);
    this.drawn = '';
  }

  /** Night (sun below the horizon) and civil twilight across the window, sampled every 10 min. */
  private darkSpans() {
    const key = [this.start, this.end, this.lat.toFixed(1), this.lon.toFixed(1)].join('|');
    if (key === this.nightKey) return this.nights;
    this.nightKey = key;
    const out: [number, number, number][] = [];
    const ev: [number, 1 | -1][] = [];
    let up = sunPosition(this.start, this.lat, this.lon).alt > -0.83;
    for (let t = this.start + 300; t <= this.end; t += 300) {
      const u = sunPosition(t, this.lat, this.lon).alt > -0.83;
      if (u !== up) ev.push([t, u ? 1 : -1]);
      up = u;
    }
    this.sunEvents = ev;
    const depth = (t: number) => { const a = sunPosition(t, this.lat, this.lon).alt; return a > -0.83 ? 0 : a > -6 ? 0.5 : 1; };
    let t0 = this.start, d0 = depth(t0);
    for (let t = this.start + 600; t <= this.end + 600; t += 600) {
      const d = t > this.end ? -1 : depth(t);
      if (d === d0) continue;
      if (d0 > 0) out.push([t0, Math.min(t, this.end), d0]);
      t0 = t; d0 = d;
    }
    this.nights = out;
    return out;
  }

  draw() {
    const { canvas, ctx } = this;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.cw;
    const h = this.ch;
    // Redraw only when something on it moved by a pixel or more.
    const secPx = (this.end - this.start) / Math.max(1, w);
    const key = [w, h, dpr, Math.round(this.t / secPx), Math.round(this.now / secPx), this.runup.toFixed(2), this.start, this.end, this.tide, this.lat.toFixed(1), this.lon.toFixed(1), this.skyKey, this.sun, this.weather].join('|');
    if (key === this.drawn) return;
    this.drawn = key;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const data = this.data;
    const datums = this.datums;
    if (!data || !datums) return;

    const ribbon = h < TideChart.RIBBON;
    const tide = this.tide;
    this.pad = ribbon ? { l: 4, r: 4, t: 8, b: 16 } : tide ? { l: 40, r: 12, t: 18, b: 22 } : { l: 12, r: 12, t: 18, b: 22 };
    const { l, r, t: pt, b } = this.pad;
    const top = ribbon ? this.highH + 0.05 : Math.max(this.maxH, this.maxH + this.runup * 0.6) + 0.15;
    const bottom = ribbon ? this.lowH - 0.05 : this.minH;
    const X = (t: number) => l + ((t - this.start) / (this.end - this.start)) * (w - l - r);
    const Y = (hm: number) => pt + ((top - hm) / (top - bottom)) * (h - pt - b);
    const ink = css('--ink-2');
    const faint = css('--line');
    const sea = css('--sea');
    const swash = css('--swash');
    const accent = css('--accent');
    const sand = css('--sand');
    ctx.font = `11px ${css('--font-mono')}`;
    ctx.textBaseline = 'middle';
    const pxPerDay = ((w - l - r) * 86400) / (this.end - this.start);
    const dayLabel = pxPerDay < 110 ? this.weekdayFmt : this.dayFmt;

    // Daylight, then night and twilight over it.
    const y0 = ribbon ? 0 : pt, y1 = h - b;
    ctx.fillStyle = this.sun ? 'rgba(170, 205, 225, 0.11)' : 'rgba(170, 205, 225, 0.05)';
    ctx.fillRect(l, y0, w - l - r, y1 - y0);
    // The forecast sky, hour by hour: blue when clear, grey when overcast (the
    // night spans darken it below), and rain rising from the bottom.
    const sky = this.sky.filter((s) => s.t + 3600 >= this.start && s.t <= this.end);
    if ((!tide || ribbon) && this.weather && sky.length > 1) {
      const xa = X(sky[0].t + 1800), xb = X(sky[sky.length - 1].t + 1800);
      const g = ctx.createLinearGradient(xa, 0, xb, 0);
      for (const s of sky) {
        const f = (X(s.t + 1800) - xa) / Math.max(1, xb - xa), c = s.cloud;
        g.addColorStop(Math.min(1, Math.max(0, f)), `rgba(${Math.round(95 + 70 * c)}, ${Math.round(170 - 5 * c)}, ${Math.round(230 - 55 * c)}, ${(0.22 - 0.06 * c).toFixed(3)})`);
      }
      ctx.fillStyle = g;
      ctx.fillRect(Math.max(l, X(sky[0].t)), y0, Math.min(w - r, X(sky[sky.length - 1].t + 3600)) - Math.max(l, X(sky[0].t)), y1 - y0);
    }
    const dark = this.darkSpans();
    if (this.sun) for (const [a, z, d] of dark) {
      ctx.fillStyle = d === 1 ? 'rgba(6, 11, 16, 0.9)' : 'rgba(6, 11, 16, 0.45)';
      ctx.fillRect(X(a), y0, X(z) - X(a), y1 - y0);
    }

    if (this.weather) for (const s of this.sky) {
      if (s.rain < 0.1 || s.t + 3600 < this.start || s.t > this.end) continue;
      const xa = Math.max(l, X(s.t)), xb = Math.min(w - r, X(s.t + 3600));
      const hh = (y1 - y0) * Math.min(1, 0.25 + s.rain / 5);
      ctx.fillStyle = 'rgba(110, 160, 255, 0.55)';
      ctx.fillRect(xa, y1 - hh, Math.max(1, xb - xa - 0.5), hh);
    }

    // Day boundaries and labels.
    ctx.strokeStyle = faint;
    ctx.fillStyle = ink;
    ctx.lineWidth = 1;
    for (let t = Math.floor(this.start / 3600) * 3600; t <= this.end; t += 3600) {
      if (Number(this.hourOnly.format(new Date(t * 1000))) !== 0) continue;
      const x = X(t);
      ctx.beginPath();
      ctx.moveTo(x, pt);
      ctx.lineTo(x, h - b);
      ctx.stroke();
      ctx.textAlign = 'left';
      ctx.fillText(dayLabel.format(new Date((t + 43200) * 1000)), x + 4, h - (ribbon ? 7 : 9));
    }
    // Sunrise and sunset: short sand ticks along the top.
    if (this.sun && ribbon) {
      ctx.fillStyle = sand;
      for (const [t] of this.sunEvents) ctx.fillRect(X(t) - 1, 0, 2, 5);
    }
    if (tide) this.drawTide(X, Y, top, w, h, ribbon, pxPerDay, { ink, faint, sea, swash, sand });

    // Now marker.
    if (this.now >= this.start && this.now <= this.end) {
      const x = X(this.now);
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1;
      ctx.setLineDash([1, 3]);
      ctx.beginPath();
      ctx.moveTo(x, pt);
      ctx.lineTo(x, h - b);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = ink;
      ctx.textAlign = 'left';
      if (!ribbon) ctx.fillText('now', x + 3, pt - 6);
    }

    // Playhead.
    const x = X(this.t);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, ribbon ? 0 : pt - 4);
    ctx.lineTo(x, h - b);
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(x, ribbon ? 4 : pt - 4, ribbon ? 4 : 5, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawTide(X: (t: number) => number, Y: (h: number) => number, top: number, w: number, h: number, ribbon: boolean, pxPerDay: number,
    { ink, faint, sea, swash, sand }: Record<'ink' | 'faint' | 'sea' | 'swash' | 'sand', string>) {
    const { ctx } = this;
    const { l, r, t: pt, b } = this.pad;
    const data = this.data!;
    const datums = this.datums!;
    // Feet scale.
    ctx.textAlign = 'right';
    if (!ribbon) {
    const stepFt = top / FT > 9 ? 4 : 2;
    for (let ft = Math.ceil(this.minH / FT / stepFt) * stepFt; ft * FT <= top; ft += stepFt) {
      const y = Y(ft * FT);
      ctx.fillStyle = ink;
      ctx.fillText(`${ft}`, l - 8, y);
      ctx.strokeStyle = faint;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(l, y);
      ctx.lineTo(w - r, y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.textAlign = 'left';
    ctx.fillText('ft', 4, pt - 6);
    }

    // MHHW reference.
    const yM = Y(datums.mhhw);
    ctx.strokeStyle = sand;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(l, yM);
    ctx.lineTo(w - r, yM);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = sand;
    ctx.textAlign = 'right';
    if (!ribbon) ctx.fillText('MHHW', w - r - 2, yM - 8);

    const pts = data.curve.filter((p) => p.t >= this.start - 400 && p.t <= this.end + 400);
    if (!pts.length) return;
    const trace = (lift: number) =>
      pts.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.h + lift)) : ctx.moveTo(X(p.t), Y(p.h + lift))));
    // Runup band above the tide.
    if (this.runup > 0 && !ribbon) {
      ctx.beginPath();
      trace(this.runup);
      for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(X(pts[i].t), Y(pts[i].h));
      ctx.closePath();
      ctx.fillStyle = swash;
      ctx.fill();
    }
    // Tide area.
    ctx.beginPath();
    trace(0);
    ctx.lineTo(X(pts[pts.length - 1].t), h - b);
    ctx.lineTo(X(pts[0].t), h - b);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, pt, 0, h - b);
    grad.addColorStop(0, sea);
    grad.addColorStop(1, 'transparent');
    ctx.fillStyle = grad;
    ctx.globalAlpha = 0.35;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    trace(0);
    ctx.strokeStyle = sea;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Highs and lows.
    ctx.textAlign = 'center';
    for (const turn of data.turns) {
      if (turn.t < this.start || turn.t > this.end) continue;
      const x = X(turn.t);
      const y = Y(turn.h);
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = sea;
      ctx.fill();
      ctx.fillStyle = ink;
      if (ribbon) continue;
      if (pxPerDay < 150 && turn.kind === 'H') continue; // narrow: label lows only
      ctx.fillText((turn.h / FT).toFixed(1), x, turn.kind === 'H' ? y - 10 : y + 11);
    }
  }
}
