// Replay the live viewer at Lake Tahoe or Santa Cruz. Submit all draws
// synchronously, so workers cannot install new tiles between paired samples.
export async function profileHdr({ pairs, surf = false }) {
  const s = window.__tideline.scene, deck = window.__tlDeck;
  const renderer = s.renderer, gl = renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) throw Error('GPU timer queries unavailable');
  if (!s.post?.samples) throw Error('Expected HDR MSAA');
  if (!surf && (s.reflLast === null || !deck?.mesh.visible || !deck.noise))
    throw Error('Expected lake mirror and volume');
  const single = new s.post.constructor(renderer, 0);
  const pending = [];
  const eye = s.eye();
  const original = deck?.mesh.onBeforeRender;
  const every = s.reflEvery;
  const stats = window.__tlStats;
  const start = stats.seq;
  const rt = s.reflection?.rt;
  const samples = [];
  const main = post => {
    post.begin();
    renderer.render(s.scene, s.view); // Includes Three's resolve, excludes bloom + presentation.
    renderer.setRenderTarget(null);
  };
  const hdr = s.post.hdr;
  const msaa = keepDepth => {
    const { resolveDepthBuffer, storeMultisampledDepthBuffer } = hdr;
    hdr.resolveDepthBuffer = hdr.storeMultisampledDepthBuffer = keepDepth;
    try { main(s.post); } finally {
      hdr.resolveDepthBuffer = resolveDepthBuffer;
      hdr.storeMultisampledDepthBuffer = storeMultisampledDepthBuffer;
    }
  };
  const mirror = () => s.renderReflection(eye);
  // Reuse the exact same depth in the control. First-hit clipping would
  // change both the image and the number of cloud samples.
  const cached = () => {
    deck.mat.uniforms.uOpaqueDepth.value = deck.depthCopies[1].depthTexture;
    deck.mat.uniforms.uClipClouds.value = true;
  };
  const draws = {
    single: () => main(single),
    msaa: () => msaa(true),
    colorOnly: () => msaa(false),
  };
  if (!surf) Object.assign(draws, {
    copy: mirror,
    reuse: () => {
      deck.mesh.onBeforeRender = cached;
      try { mirror(); } finally { deck.mesh.onBeforeRender = original; }
    },
  });
  try {
    if (!surf) s.reflEvery = 1;
    for (const post of [single, s.post]) {
      post.begin();
      samples.push(gl.getParameter(gl.SAMPLES));
      main(post);
    }
    if (!surf) {
      mirror();
      if (s.reflLast === null || !deck.depthCopies[1] || !deck.mat.uniforms.uClipClouds.value)
        throw Error('Missing mirror depth');
    }
    for (const draw of Object.values(draws)) draw();
    const color = draw => {
      const pixels = new Uint16Array(hdr.width * hdr.height * 4);
      draw();
      renderer.readRenderTargetPixels(hdr, 0, 0, hdr.width, hdr.height, pixels);
      if (!pixels.some(x => x !== 0)) throw Error('Empty HDR');
      return pixels;
    };
    const reference = color(draws.msaa);
    if (color(draws.colorOnly).some((v, i) => v !== reference[i])) throw Error('MSAA color changed');
    if (gl.getError() !== gl.NO_ERROR || samples[0] !== 0 || !samples[1]) throw Error('Invalid warmup');
    // Keep work from previous passes out of the next timed interval. On
    // Metal, elapsed queries on a deep queue can overlap substantially.
    const pixel = new Uint16Array(4);
    const drain = target => renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
    drain(surf ? hdr : rt);
    gl.getParameter(ext.GPU_DISJOINT_EXT);
    const begin = performance.now();
    for (let i = 0; i < pairs; i++) {
      const order = Object.keys(draws);
      order.push(...order.splice(0, Math.floor(i / 2) % order.length));
      if (i % 2) order.reverse();
      for (const name of order) {
        const query = gl.createQuery();
        pending.push({ query, name, i });
        gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
        try { draws[name](); } finally { gl.endQuery(ext.TIME_ELAPSED_EXT); }
        drain(name === 'single' ? single.hdr : name === 'msaa' || name === 'colorOnly' ? hdr : rt);
      }
    }
    const wallMs = performance.now() - begin;
    if (stats.seq !== start || gl.getError() !== gl.NO_ERROR) throw Error('Scene changed or GL error during replay');
    const deadline = performance.now() + 15000;
    while (!gl.getQueryParameter(pending.at(-1).query, gl.QUERY_RESULT_AVAILABLE)) {
      if (gl.isContextLost() || performance.now() > deadline) throw Error('GPU timing unavailable');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) throw Error('GPU clock disjoint, discard run');
    const ms = Array.from({ length: pairs }, () => ({}));
    let elapsedMs = 0;
    for (const { query, name, i } of pending) {
      const ns = gl.getQueryParameter(query, gl.QUERY_RESULT);
      if (!(ns > 0)) throw Error('Invalid GPU duration for ' + name);
      ms[i][name] = ns / 1e6;
      elapsedMs += ms[i][name];
    }
    if (elapsedMs > wallMs * 1.05) throw Error(`Overlapping GPU timings: ${elapsedMs} ms exceed ${wallMs} ms wall time`);
    for (const row of ms) {
      row.aaDelta = row.msaa - row.single;
      row.resolveDelta = row.msaa - row.colorOnly;
      if (!surf) row.depthDelta = row.copy - row.reuse;
    }
    const summary = {};
    for (const name of Object.keys(ms[0])) {
      const sorted = ms.map(row => row[name]).sort((a, b) => a - b);
      const at = q => +sorted[Math.ceil(q * pairs) - 1].toFixed(3);
      summary[name] = { p25: at(0.25), p50: at(0.5), p75: at(0.75), p95: at(0.95) };
    }
    return { wallMs, elapsedMs, samples, mirror: surf ? null : [rt.width, rt.height], summary, ms };
  } finally {
    for (const { query } of pending) gl.deleteQuery(query);
    renderer.setRenderTarget(null);
    s.reflEvery = every;
    single.dispose();
  }
}
