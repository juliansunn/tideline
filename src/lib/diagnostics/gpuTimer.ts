// GPU time per frame from EXT_disjoint_timer_query_webgl2. Queries resolve a
// few frames late; results from a disjoint interval are thrown away.

type TimerExt = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };

export class GpuTimer {
  private active: WebGLQuery | null = null;
  private waiting: WebGLQuery[] = [];
  private constructor(private gl: WebGL2RenderingContext, private ext: TimerExt) {}

  /** null: this browser or GPU has no timer queries (or hides them). */
  static create(gl: WebGL2RenderingContext): GpuTimer | null {
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null;
    return ext ? new GpuTimer(gl, ext) : null;
  }

  begin() {
    if (this.active || this.waiting.length >= 6) return; // never nest; don't pile up if results stall
    const q = this.gl.createQuery();
    if (!q) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.active = q;
  }

  end() {
    if (!this.active) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.waiting.push(this.active);
    this.active = null;
  }

  /** Finished frames' GPU times (ms), oldest first. */
  poll(): number[] {
    const { gl } = this, out: number[] = [];
    if (gl.getParameter(this.ext.GPU_DISJOINT_EXT)) {
      for (const q of this.waiting) gl.deleteQuery(q);
      this.waiting = [];
      return out;
    }
    while (this.waiting.length && gl.getQueryParameter(this.waiting[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = this.waiting.shift()!;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      gl.deleteQuery(q);
      if (ns > 0) out.push(ns / 1e6);
    }
    return out;
  }

  dispose() {
    if (this.active) { this.gl.endQuery(this.ext.TIME_ELAPSED_EXT); this.gl.deleteQuery(this.active); this.active = null; }
    for (const q of this.waiting) this.gl.deleteQuery(q);
    this.waiting = [];
  }
}
