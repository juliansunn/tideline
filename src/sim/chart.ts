// Tide curve timeline: the curve, highs and lows, the wave runup band,
// day boundaries, and a draggable playhead.

import { FT } from './physics';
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
  start = 0;
  end = 1;
  minH = 0;
  maxH = 1;
  pad = { l: 40, r: 12, t: 18, b: 22 };
  private dayFmt!: Intl.DateTimeFormat;
  private weekdayFmt!: Intl.DateTimeFormat;
  private hourOnly!: Intl.DateTimeFormat;
  private abort = new AbortController();
  /** Size in CSS pixels (observed: reading it per frame could force a layout). */
  private cw = 0;
  private ch = 0;
  private drawn = '';
  private resize: ResizeObserver | null = null;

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

  setData(data: TideWindow, datums: Datums) {
    this.data = data;
    this.datums = datums;
    this.start = data.start;
    this.end = data.end;
    const hs = data.curve.map((p) => p.h);
    this.minH = Math.min(-0.3, ...hs) - 0.1;
    this.maxH = Math.max(datums.mhhw, ...hs);
    this.drawn = '';
  }

  draw() {
    const { canvas, ctx } = this;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.cw;
    const h = this.ch;
    // Redraw only when something on it moved by a pixel or more.
    const secPx = (this.end - this.start) / Math.max(1, w);
    const key = [w, h, dpr, Math.round(this.t / secPx), Math.round(this.now / secPx), this.runup.toFixed(2), this.start, this.end].join('|');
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

    const { l, r, t: pt, b } = this.pad;
    const top = Math.max(this.maxH, this.maxH + this.runup * 0.6) + 0.15;
    const X = (t: number) => l + ((t - this.start) / (this.end - this.start)) * (w - l - r);
    const Y = (hm: number) => pt + ((top - hm) / (top - this.minH)) * (h - pt - b);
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
      ctx.fillText(dayLabel.format(new Date((t + 43200) * 1000)), x + 4, h - 9);
    }

    // Feet scale.
    ctx.textAlign = 'right';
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
    ctx.fillText('MHHW', w - r - 2, yM - 8);

    const pts = data.curve.filter((p) => p.t >= this.start - 400 && p.t <= this.end + 400);
    if (!pts.length) return;
    const trace = (lift: number) =>
      pts.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.h + lift)) : ctx.moveTo(X(p.t), Y(p.h + lift))));
    // Runup band above the tide.
    if (this.runup > 0) {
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
      if (pxPerDay < 150 && turn.kind === 'H') continue; // narrow: label lows only
      ctx.fillText((turn.h / FT).toFixed(1), x, turn.kind === 'H' ? y - 10 : y + 11);
    }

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
      ctx.fillText('now', x + 3, pt - 6);
    }

    // Playhead.
    const x = X(this.t);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, pt - 4);
    ctx.lineTo(x, h - b);
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(x, pt - 4, 5, 0, Math.PI * 2);
    ctx.fill();
  }
}
