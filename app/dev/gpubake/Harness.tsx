'use client';

import { useEffect, useState } from 'react';
import { gridIndex } from '../../../src/data/grid';
import { GpuBaker } from '../../../src/sim/gpu/gpuBaker';
import { bakeWaveField, downsample, wavenumber, type WaveGrid } from '../../../src/sim/waves';

const TW = 960, TH = 640;
const SWELLS = [{ period: 13, from: 285 }, { period: 16, from: 200 }, { period: 9, from: 300 }];

async function loadWindow(lat: number, lon: number) {
  const { band, i, j } = gridIndex(lat, lon);
  const W = TW * 3, H = TH * 3;
  const elev = new Float32Array(W * H);
  await Promise.all([-1, 0, 1].flatMap((dj) => [-1, 0, 1].map(async (di) => {
    // Cached in the browser so benches don't wait on the elevation service.
    const url = `/api/scene/terrain?band=${band}&i=${i + di}&j=${j + dj}`;
    const cache = await caches.open('gpubake');
    let r = await cache.match(url);
    if (!r) { r = await fetch(url); await cache.put(url, r.clone()); }
    const t = new Float32Array(await r.arrayBuffer());
    const col = di + 1, row = 1 - dj;
    for (let y = 0; y < TH; y++) elev.set(t.subarray(y * TW, (y + 1) * TW), (row * TH + y) * W + col * TW);
  })));
  return { elev, W, H };
}

const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(4) : null; };

function compare(cpu: Float32Array, gpu: Float32Array) {
  let signed = 0, ns = 0;
  const dPh: number[] = [], dAng: number[] = [], dKr: number[] = [];
  let both = 0, onlyCpu = 0, onlyGpu = 0;
  for (let c = 0; c < cpu.length / 4; c++) {
    const a = cpu[c * 4 + 1] > 0, b = gpu[c * 4 + 1] > 0;
    if (a && b) {
      both++;
      if (c % 7) continue; // sample for the stats
      dPh.push(Math.abs(cpu[c * 4] - gpu[c * 4]));
      signed += gpu[c * 4] - cpu[c * 4]; ns++;
      const dot = cpu[c * 4 + 2] * gpu[c * 4 + 2] + cpu[c * 4 + 3] * gpu[c * 4 + 3];
      dAng.push((Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI);
      dKr.push(Math.abs(cpu[c * 4 + 1] - gpu[c * 4 + 1]));
    } else if (a) onlyCpu++;
    else if (b) onlyGpu++;
  }
  return { both, onlyCpu, onlyGpu, meanGpuMinusCpu: +(signed / Math.max(1, ns)).toFixed(3), phaseRad: { p50: pct(dPh, 0.5), p95: pct(dPh, 0.95) }, dirDeg: { p50: pct(dAng, 0.5), p95: pct(dAng, 0.95) }, kr: { p50: pct(dKr, 0.5), p95: pct(dKr, 0.95) } };
}

// |phase difference| as an image: black 0, white >= 3 rad; land blue.
function drawDiff(cpu: Float32Array, gpu: Float32Array, grid: WaveGrid) {
  const cv = document.createElement('canvas');
  cv.id = 'diff';
  cv.width = grid.width; cv.height = grid.height;
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(grid.width, grid.height);
  for (let c = 0; c < grid.width * grid.height; c++) {
    const ok = cpu[c * 4 + 1] > 0 && gpu[c * 4 + 1] > 0;
    const v = ok ? Math.min(255, (Math.abs(cpu[c * 4] - gpu[c * 4]) / 3) * 255) : 0;
    img.data.set(ok ? [v, v, v, 255] : [20, 40, 90, 255], c * 4);
  }
  ctx.putImageData(img, 0, 0);
  document.body.prepend(cv);
}

export default function Harness() {
  const [out, setOut] = useState<unknown>('running…');
  useEffect(() => {
    (async () => {
      const log: unknown[] = [];
      const baker = await GpuBaker.create();
      if (!baker) return setOut('no WebGPU');
      // The app renders every frame, which keeps the GPU clocked up; do the same.
      const cv = document.createElement('canvas');
      cv.width = cv.height = 512;
      document.body.appendChild(cv);
      const gl = cv.getContext('webgl2')!;
      const spin = () => { gl.clearColor(Math.random(), 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); requestAnimationFrame(spin); };
      spin();
      if (location.search.includes('synthetic')) {
        // Flat bottom: the exact phase is a plane wave, k * (x dx + z dz) + const.
        const w = 240, h = 160, cellM = 25;
        const rows: unknown[] = [];
        for (const [depth, from] of [[20, 285], [20, 240], [8, 200]]) {
          const grid: WaveGrid = { elev: new Float32Array(w * h).fill(-depth), width: w, height: h, cell: [cellM, cellM] };
          const g = await baker.bake(grid, 0, 12, from);
          const c = bakeWaveField(grid, 0, 12, from);
          const errs = (f: Float32Array) => {
            // compare gradients to the exact k along the travel direction, and phase spread vs plane fit at far corner
            const k = wavenumber(12, depth);
            const b = ((from + 180) * Math.PI) / 180, dx = Math.sin(b), dz = -Math.cos(b);
            let mx = 0, s = 0, n = 0;
            const ref0 = f[(Math.floor(h / 2) * w + Math.floor(w / 2)) * 4] - k * ((w / 2) * cellM * dx + (h / 2) * cellM * dz);
            for (let y = 0; y < h; y += 4) for (let x = 0; x < w; x += 4) {
              const e = f[(y * w + x) * 4] - (k * (x * cellM * dx + y * cellM * dz) + ref0);
              mx = Math.max(mx, Math.abs(e)); s += Math.abs(e); n++;
            }
            return { mean: +(s / n).toFixed(3), max: +mx.toFixed(3) };
          };
          rows.push({ depth, from, gpu: errs(g), cpu: errs(c) });
        }
        return setOut({ done: true, rows });
      }
      const { elev, W, H } = await loadWindow(36.96, -122.02);
      const cell: [number, number] = [6000 / TW, 4000 / TH];
      // All GPU bakes first (CPU bakes in between would let the GPU clock down).
      const jobs: Array<{ grid: WaveGrid; s: (typeof SWELLS)[number]; g: Float32Array; row: Record<string, unknown> }> = [];
      for (const factor of [6, 4, 2]) {
        const grid: WaveGrid = downsample(elev, W, H, cell, factor);
        for (const s of SWELLS) {
          await baker.bake(grid, 1, s.period, s.from); // warm
          // Median of 5 runs: single timings are noisy.
          let g: Float32Array = new Float32Array(0);
          const runs: number[] = [];
          for (let k = 0; k < 5; k++) { g = await baker.bake(grid, 1, s.period, s.from); runs.push(baker.lastStats!.ms); }
          runs.sort((a, b) => a - b);
          const stats = { ...baker.lastStats!, ms: runs[2] };
          const row: Record<string, unknown> = { grid: grid.width + 'x' + grid.height, swell: s, gpuMs: Math.round(stats.ms), sweeps: [stats.eikonalSweeps, stats.transportSweeps], phases: stats.phases };
          jobs.push({ grid, s, g, row });
          log.push(row);
          setOut([...log]);
        }
      }
      if (!location.search.includes('fast'))
        for (const j of jobs) {
          const t = performance.now();
          const c = bakeWaveField(j.grid, 1, j.s.period, j.s.from);
          j.row.cpuMs = Math.round(performance.now() - t);
          j.row.diff = compare(c, j.g);
          if (location.search.includes('diffmap') && j.grid.width === 720 && j.s.from === 285) drawDiff(c, j.g, j.grid);
          setOut([...log]);
        }
      setOut({ done: true, rows: log });
    })().catch((e) => setOut('error: ' + (e as Error).message));
  }, []);
  const rows = (out as { rows?: Array<Record<string, any>> })?.rows ?? (Array.isArray(out) ? (out as Array<Record<string, any>>) : []);
  const ok = (r: Record<string, any>) => !r.diff || (r.diff.phaseRad.p95 < 0.05 && r.diff.dirDeg.p95 < 1 && r.diff.kr.p95 < 0.02);
  return (
    <main style={{ color: '#ddd', padding: 16, font: '14px system-ui', maxWidth: 720 }}>
      <h1 style={{ fontSize: 20 }}>Wave bake: graphics card vs processor</h1>
      <p>Works out how one swell bends over the Santa Cruz sea floor, both ways, and compares. Lower ms is faster. Takes 10–30 s.</p>
      {typeof out === 'string' && <p>{out}</p>}
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead><tr>{['grid', 'swell', 'GPU ms', 'CPU ms', 'faster', 'same answer'].map((h) => <th key={h} style={{ textAlign: 'left', borderBottom: '1px solid #555', padding: 4 }}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i}>
            <td style={{ padding: 4 }}>{r.grid}</td>
            <td>{r.swell.period}s from {r.swell.from}°</td>
            <td><b>{r.gpuMs}</b></td>
            <td>{r.cpuMs ?? '…'}</td>
            <td>{r.cpuMs ? (r.cpuMs / r.gpuMs).toFixed(1) + '×' : ''}</td>
            <td>{r.diff ? (ok(r) ? 'yes' : 'NO') : '…'}</td>
          </tr>))}</tbody>
      </table>
      <p style={{ opacity: 0.7 }}>{(out as { done?: boolean })?.done ? 'Done. Target: 720×480 GPU at or under 80 ms on a phone.' : 'Running…'}</p>
      <details><summary>Raw numbers</summary><pre id="out" style={{ fontSize: 11 }}>{JSON.stringify(out, null, 1)}</pre></details>
    </main>
  );
}
