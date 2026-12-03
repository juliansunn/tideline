// WebGPU version of bakeWaveField (waves.ts): same inputs, same packed
// output (phase, Kr, dir x, dir z per cell). Seeds are chosen on the CPU
// (cheap: grid edges only); everything per-cell runs on the GPU.

import { travelVector, wavenumber, type WaveGrid } from '../waves';
import { BAKE_WGSL } from './bakeShader';

const SLICE = 12; // sweeps per submission (see sliced)
const RELAX_M = 500;
// WebGPU flag values (the globals aren't in TypeScript's DOM lib here).
const STAGE_COMPUTE = 4;
const USE = { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
const MAP_READ = 1;
const BATCH = 16; // relaxation sweeps between convergence checks
const MAX_SWEEPS = 2000;

const ENTRIES = ['slow', 'eikonal', 'grad', 'blurUA', 'blurUB', 'normU', 'divergence', 'blurS0', 'blurS1', 'copyDiv', 'blurS2', 'blurS3', 'transport', 'refrac', 'fillA', 'fillB', 'pack', 'tick'] as const;
type Entry = (typeof ENTRIES)[number];

export type BakeStats = { eikonalSweeps: number; transportSweeps: number; ms: number; phases: Record<string, number> };

export class GpuBaker {
  private pipes = {} as Record<Entry, GPUComputePipeline>;
  private layout: GPUBindGroupLayout;
  private size = { w: 0, h: 0 };
  private bufs: { p: GPUBuffer; field: GPUBuffer; aux: GPUBuffer; tmp: GPUBuffer; flags: GPUBuffer; out: GPUBuffer; ctl: GPUBuffer; tiles: GPUBuffer; save: GPUBuffer; ctlRead: GPUBuffer; read: GPUBuffer } | null = null;
  private group: GPUBindGroup | null = null;
  lastStats: BakeStats | null = null;
  private module!: GPUShaderModule;

  private constructor(private device: GPUDevice) {
    const storage = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: STAGE_COMPUTE, buffer: { type: 'storage' } });
    this.layout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: STAGE_COMPUTE, buffer: { type: 'uniform' } }, ...[1, 2, 3, 4, 5, 6, 7].map(storage)],
    });
    const module = (this.module = device.createShaderModule({ code: BAKE_WGSL }));
    const layout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] });
    for (const e of ENTRIES) this.pipes[e] = device.createComputePipeline({ layout, compute: { module, entryPoint: e } });
  }

  /** null when WebGPU is unavailable. */
  static async create(): Promise<GpuBaker | null> {
    const gpu = (globalThis.navigator as Navigator & { gpu?: GPU })?.gpu;
    if (!gpu) return null;
    const adapter = await gpu.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice(); // needs 7 storage buffers per stage (default limit 8)
    const b = new GpuBaker(device);
    const errors = (await b.module.getCompilationInfo()).messages.filter((m) => m.type === 'error');
    if (errors.length) throw new Error('WGSL: ' + errors.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('; '));
    return b;
  }

  private ensure(w: number, h: number) {
    if (this.bufs && this.size.w === w && this.size.h === h) return this.bufs;
    this.bufs && Object.values(this.bufs).forEach((b) => b.destroy());
    const d = this.device, n = w * h;
    const S = USE.STORAGE | USE.COPY_DST | USE.COPY_SRC;
    this.bufs = {
      p: d.createBuffer({ size: 48, usage: USE.UNIFORM | USE.COPY_DST }),
      field: d.createBuffer({ size: n * 16, usage: S }),
      aux: d.createBuffer({ size: n * 16, usage: S }),
      tmp: d.createBuffer({ size: n * 16, usage: S }),
      flags: d.createBuffer({ size: n * 4, usage: S }),
      out: d.createBuffer({ size: n * 16, usage: S }),
      ctl: d.createBuffer({ size: 16, usage: S }),
      save: d.createBuffer({ size: 16, usage: USE.COPY_SRC | USE.COPY_DST }),
      tiles: d.createBuffer({ size: Math.ceil(w / 32) * Math.ceil(h / 32) * 4, usage: S }),
      ctlRead: d.createBuffer({ size: 16, usage: USE.MAP_READ | USE.COPY_DST }),
      read: d.createBuffer({ size: n * 16, usage: USE.MAP_READ | USE.COPY_DST }),
    };
    const B = this.bufs;
    this.group = d.createBindGroup({
      layout: this.layout,
      entries: [B.p, B.field, B.aux, B.tmp, B.flags, B.out, B.ctl, B.tiles].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    this.size = { w, h };
    return B;
  }

  private run(enc: GPUCommandEncoder, e: Entry, tiled = false) {
    const { w, h } = this.size;
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipes[e]);
    pass.setBindGroup(0, this.group!);
    if (e === 'tick') pass.dispatchWorkgroups(1);
    else {
      const t = tiled ? 16 : 8;
      pass.dispatchWorkgroups(Math.ceil(w / t), Math.ceil(h / t));
    }
    pass.end();
  }

  /** Encode n sweeps of a relaxation kernel (plus the sweep counter) in one pass. */
  private sweeps(enc: GPUCommandEncoder, e: 'eikonal' | 'transport', n: number) {
    const pass = enc.beginComputePass();
    pass.setBindGroup(0, this.group!);
    const gx = Math.ceil(this.size.w / 32), gy = Math.ceil(this.size.h / 32);
    for (let i = 0; i < n; i++) {
      pass.setPipeline(this.pipes[e]);
      pass.dispatchWorkgroups(gx, gy);
      pass.setPipeline(this.pipes.tick);
      pass.dispatchWorkgroups(1);
    }
    pass.end();
  }

  /** n sweeps from a fresh start (all tiles due), the last 8 recording into save[slot] whether anything still changed. */
  /** n relaxation sweeps, a few per submission, yielding the GPU between. */
  private async sliced(e: 'eikonal' | 'transport', n: number) {
    const q = this.device.queue;
    for (let done = 0; done < n; done += SLICE) {
      const enc = this.device.createCommandEncoder();
      this.sweeps(enc, e, Math.min(SLICE, n - done));
      q.submit([enc.finish()]);
      await q.onSubmittedWorkDone();
      await new Promise((r) => setTimeout(r, 4));
    }
  }

  /** Repeat a tiled relaxation until a batch changes nothing. Returns sweeps used. */
  private async relax(e: 'eikonal' | 'transport') {
    const B = this.bufs!;
    // Every tile runs on the first sweep; after that only tiles next to a change.
    this.device.queue.writeBuffer(B.ctl, 0, new Uint32Array(4));
    this.device.queue.writeBuffer(B.tiles, 0, new Uint32Array(Math.ceil(this.size.w / 32) * Math.ceil(this.size.h / 32)));
    const zero = new Uint32Array(1);
    let sweeps = 0;
    while (sweeps < MAX_SWEEPS) {
      this.device.queue.writeBuffer(B.ctl, 0, zero); // changed flag only; keep the sweep number
      const enc = this.device.createCommandEncoder();
      // One pass per batch: dispatches in a pass see each other's writes.
      const pass = enc.beginComputePass();
      pass.setBindGroup(0, this.group!);
      const gx = Math.ceil(this.size.w / 32), gy = Math.ceil(this.size.h / 32); // 32×32 tiles
      for (let i = 0; i < BATCH; i++) {
        pass.setPipeline(this.pipes[e]);
        pass.dispatchWorkgroups(gx, gy);
        pass.setPipeline(this.pipes.tick);
        pass.dispatchWorkgroups(1);
      }
      pass.end();
      enc.copyBufferToBuffer(B.ctl, 0, B.ctlRead, 0, 16);
      this.device.queue.submit([enc.finish()]);
      sweeps += BATCH;
      await B.ctlRead.mapAsync(MAP_READ);
      const changed = new Uint32Array(B.ctlRead.getMappedRange())[0];
      B.ctlRead.unmap();
      if (!changed) break;
    }
    return sweeps;
  }

  async bake(grid: WaveGrid, level: number, period: number, fromDeg: number): Promise<Float32Array> {
    const t0 = performance.now();
    const { elev, width: w, height: h, cell } = grid;
    const [hx, hz] = cell;
    const n = w * h;
    const [dx, dz] = travelVector(fromDeg);
    const B = this.ensure(w, h);

    // Seeds on the edges the swell enters through (> 1 m deep), as on the CPU.
    const seeds: number[] = [];
    const edge = (x: number, y: number, ix: number, iz: number) => {
      const c = y * w + x;
      if (level - elev[c] > 1 && dx * ix + dz * iz > 0.08) seeds.push(c);
    };
    for (let x = 0; x < w; x++) { edge(x, 0, 0, 1); edge(x, h - 1, 0, -1); }
    for (let y = 0; y < h; y++) { edge(0, y, 1, 0); edge(w - 1, y, -1, 0); }
    if (!seeds.length) {
      let deepest = -Infinity;
      for (let c = 0; c < n; c++) deepest = Math.max(deepest, level - elev[c]);
      for (let c = 0; c < n; c++) if (level - elev[c] > 0.05 && level - elev[c] > deepest * 0.85) seeds.push(c);
    }
    const uniq = [...new Set(seeds)];
    let kSeed = 0;
    for (const c of uniq) kSeed += wavenumber(period, Math.max(level - elev[c], 0.3));
    kSeed /= Math.max(1, uniq.length);
    const phi0 = uniq.map((c) => kSeed * ((c % w) * hx * dx + Math.floor(c / w) * hz * dz));
    let mn = Infinity;
    for (const v of phi0) mn = Math.min(mn, v);

    const field = new Float32Array(n * 4);
    for (let c = 0; c < n; c++) field[c * 4] = 1e30;
    const flags = new Uint32Array(n);
    uniq.forEach((c, i) => { field[c * 4] = phi0[i] - mn; flags[c] = 1; });
    const aux = new Float32Array(n * 4);
    for (let c = 0; c < n; c++) aux[c * 4 + 3] = elev[c];
    const q = this.device.queue;
    q.writeBuffer(B.p, 0, new Float32Array([0, 0, hx, hz, level, period, dx, dz, RELAX_M, 0, 0, 0]));
    q.writeBuffer(B.p, 0, new Uint32Array([w, h]));
    q.writeBuffer(B.field, 0, field);
    q.writeBuffer(B.aux, 0, aux);
    q.writeBuffer(B.flags, 0, flags);

    const ph: Record<string, number> = {};
    let tp = performance.now();
    const mark = (k: string) => { const t = performance.now(); ph[k] = Math.round(t - tp); tp = t; };
    mark('setup');
    // Everything in one submission: a sweep budget that suits the grid size
    // (settled tiles exit at once, so spare sweeps are cheap), then one
    // readback. If either relaxation was still changing at the end, finish
    // it with checked batches and redo the steps after it.
    const budget = 2 * (Math.ceil(w / 32) + Math.ceil(h / 32)) + 16;
    const mid: Entry[] = ['grad', 'blurUA', 'blurUB', 'blurUA', 'blurUB', 'normU', 'divergence', 'blurS0', 'blurS1', 'blurS0', 'copyDiv'];
    const fin = (enc: GPUCommandEncoder) => {
      for (const e of ['refrac', 'blurS2', 'blurS3'] as Entry[]) this.run(enc, e);
      for (let i = 0; i < 6; i++) { this.run(enc, 'fillA'); this.run(enc, 'fillB'); }
      this.run(enc, 'pack');
      enc.copyBufferToBuffer(B.out, 0, B.read, 0, n * 16);
    };
    // Submitted in slices with a short pause between them: one long
    // submission holds the GPU for a few hundred ms and the page's own
    // frames (same GPU) stall meanwhile. Same work, same result.
    let enc = this.device.createCommandEncoder();
    enc.clearBuffer(B.save);
    this.run(enc, 'slow');
    enc.clearBuffer(B.ctl);
    enc.clearBuffer(B.tiles);
    q.submit([enc.finish()]);
    await this.sliced('eikonal', budget - 8);
    enc = this.device.createCommandEncoder();
    enc.clearBuffer(B.ctl, 0, 4);
    this.sweeps(enc, 'eikonal', 8);
    enc.copyBufferToBuffer(B.ctl, 0, B.save, 0, 4);
    for (const e of mid) this.run(enc, e);
    enc.clearBuffer(B.ctl);
    enc.clearBuffer(B.tiles);
    q.submit([enc.finish()]);
    await this.sliced('transport', budget - 8);
    enc = this.device.createCommandEncoder();
    enc.clearBuffer(B.ctl, 0, 4);
    this.sweeps(enc, 'transport', 8);
    enc.copyBufferToBuffer(B.ctl, 0, B.save, 4, 4);
    fin(enc);
    enc.copyBufferToBuffer(B.save, 0, B.ctlRead, 0, 16);
    q.submit([enc.finish()]);
    await Promise.all([B.read.mapAsync(MAP_READ), B.ctlRead.mapAsync(MAP_READ)]);
    const [eikBusy, trBusy] = new Uint32Array(B.ctlRead.getMappedRange().slice(0));
    B.ctlRead.unmap();
    let eikonalSweeps = budget, transportSweeps = budget;
    if (eikBusy || trBusy) {
      B.read.unmap();
      if (eikBusy) {
        eikonalSweeps += await this.relax('eikonal');
        enc = this.device.createCommandEncoder();
        for (const e of mid) this.run(enc, e);
        q.submit([enc.finish()]);
      }
      transportSweeps += await this.relax('transport');
      enc = this.device.createCommandEncoder();
      fin(enc);
      q.submit([enc.finish()]);
      await B.read.mapAsync(MAP_READ);
    }
    const out = new Float32Array(B.read.getMappedRange().slice(0));
    B.read.unmap();
    mark(eikBusy || trBusy ? 'gpu+extra' : 'gpu');
    this.lastStats = { eikonalSweeps, transportSweeps, ms: performance.now() - t0, phases: ph };
    return out;
  }

  destroy() {
    this.bufs && Object.values(this.bufs).forEach((b) => b.destroy());
    this.device.destroy();
  }
}
