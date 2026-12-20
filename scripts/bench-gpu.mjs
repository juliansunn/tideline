// Santa Cruz pan on a Retina-sized canvas (#54), against a local production
// build: BASE=http://localhost:3101 node scripts/bench-gpu.mjs
// Same view and pan as bench-renderer.mjs. Env:
//   W, H, DPR    canvas in CSS px and pixel ratio (default 1512 x 945 at 2)
//   MODES        comma list: auto, high, medium, low or a ladder rung, each
//                optionally with ablations after a colon joined by +, e.g.
//                high:trees+nobloom. Ablations (in-page, so A/B runs share
//                one session): trees, buildings, terrain, water, other (skip
//                those main-view draws); noaa, nobloom, noshadow, norefl,
//                dpr1, noui, noblur; nodr (no depth resolve), inv (invalidate
//                the multisampled frame); early / late (buildings and trees
//                before / with the ground); allshore (shore shader on dry ground);
//                nograd (ground normals from four
//                height reads); ground shader parts: tflat, tnoshadow,
//                tnoclose, tnorock, tnofog, tvfog, tnoinland, tnonormal, tnoimg
//   NATIVE=1     keep Auto's own GPU timing, no privileged extension or bench queries
//   PHONE=1      emulate a mobile touch viewport (390 x 844 at 3, desktop GPU)
//   UNCAPPED=1   no vsync: FPS and p50 show headroom past 60
//   WHOLE=1      one timer query per frame. ANGLE's Metal backend reports the
//                GPU time of whole command buffers, so per-pass queries (the
//                default) overlap and only compare like with like
//   FINISH=1     per-pass CPU time between 1-pixel readbacks instead
//   LOAD_MS      settle time before timing (default 25000)
//   SHOT, SHOTS  a screenshot after loading / a directory for one per mode
// Other GPU work on the machine (other browsers, simulators) moves absolute
// numbers by 2x: interleave A/B modes and compare neighbours.
import { chromium } from 'playwright-core';

const phone = !!process.env.PHONE, native = !!process.env.NATIVE;
const W = +(process.env.W ?? (phone ? 390 : 1512)), H = +(process.env.H ?? (phone ? 844 : 945));
const DPR = +(process.env.DPR ?? (phone ? 3 : 2));
const args = ['--use-angle=metal'];
if (!native) args.push('--enable-privileged-webgl-extensions');
if (process.env.UNCAPPED) args.push('--disable-gpu-vsync', '--disable-frame-rate-limit');
const browser = await chromium.launch({ channel: 'chrome', args });
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: DPR, isMobile: phone, hasTouch: phone });
  page.on('pageerror', error => { console.error(error); process.exitCode = 1; });
  page.on('console', msg => {
    if (/Shader Error|GL_INVALID|VALIDATE_STATUS/.test(msg.text())) { console.error(msg.text()); process.exitCode = 1; }
  });
  const base = process.env.BASE ?? 'http://localhost:3000';
  await page.goto(base + '/explore/36.974,-122.026?debug', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.__tideline?.scene?.firstViewReady, null, { timeout: 90000 });
  await page.evaluate(() => {
    const e = window.__tideline;
    e.setExag(1);
    e.weatherLocal = null;
    const t = new Date(e.t * 1000);
    t.setUTCHours(21, 30, 0, 0);
    e.setTime(+t / 1000);
    e.setSim({ weather: { cloud: 0, rainMm: 0, visKm: 30 } });
    Object.assign(e.scene.camera, { pitch: 0.73, distance: 1500, yaw: 0 });
  });
  await page.waitForTimeout(+(process.env.LOAD_MS ?? 25000));
  // Do not silently time an empty ocean when terrain requests fail.
  await page.waitForFunction(() => window.__tideline.scene.tilesComplete, null, { timeout: 60000 });
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, quality: 80 });
  const modes = (process.env.MODES ?? 'auto,high,high').split(',');
  for (const mode of modes) {
    const pending = page.evaluate(async ([mode, FINISH, WHOLE, SHOTMODE, native]) => {
      const e = window.__tideline, s = e.scene, renderer = s.renderer;
      const gl = renderer.getContext(), ext = !native && gl.getExtension('EXT_disjoint_timer_query_webgl2');
      // A mode can carry ablations after a colon: high:noui+nobloom+trees ...
      const [rung, opts = ''] = mode.split(':'), off = new Set(opts.split('+').filter(Boolean));
      if (rung === 'auto') e.qualityMode = 'auto';
      else {
        e.qualityMode = 'fixed';
        e.applyQuality({ high: 0, medium: 3, low: 6 }[rung] ?? +rung);
      }
      const css = document.getElementById('bench-css') ?? document.head.appendChild(Object.assign(document.createElement('style'), { id: 'bench-css' }));
      css.textContent = (off.has('noui') ? 'body * { visibility: hidden !important } canvas { visibility: visible !important }' : '')
        + (off.has('noblur') ? '* { backdrop-filter: none !important; -webkit-backdrop-filter: none !important }' : '');
      if (off.has('noaa') || off.has('nobloom')) s.setPost(!off.has('noaa'), !off.has('nobloom'));
      if (off.has('noshadow')) s.shadowSize = 0;
      if (off.has('norefl')) s.reflScale = 0;
      if (off.has('dpr1')) s.renderer.setPixelRatio(1);
      // Before #54 dry blocks used the same material as beaches.
      if (off.has('allshore')) s.shore.any = () => true;
      // nograd: the ground's normals from four height reads again (before the slope texture).
      const gradOn = s.uniforms.uGradOn?.value;
      if (off.has('nograd') && s.uniforms.uGradOn) s.uniforms.uGradOn.value = 0;
      // early: buildings and trees before the ground (as the branch may already do); late: after it.
      // Ground shader experiments (window LOD levels): t-flat, t-noshadow, t-noclose, t-norock, t-nofog.
      const patches = {
        'tflat': [/(if \(tileHidden\(vUV, gl_FragCoord\.xy\)\) discard;)/, '$1\n  fragColor = vec4(0.3, 0.4, 0.3, 1.0); return;'],
        'tnoshadow': ['lt.r * sunShadow(vPos, n)', 'lt.r'],
        'tnoclose': ['closeUp(vPos.xz, uImagery, vUV)', 'texture(uImagery, vUV).rgb'],
        'tnorock': ['albedo = rockFace(vPos, n, img, length(uEye - vPos));', 'albedo = img;'],
        'tnofog': ['fragColor = vec4(applyFog(col, vPos), 1.0);', 'fragColor = vec4(col, 1.0);'],
        'tnoinland': ['* inlandAt(vUV);', '* 0.0;'],
        'tnonormal': ['vec3 n = normalize(vec3(-dx, 1.0, -dz));', 'vec3 n = vec3(0.0, 1.0, 0.0);'],
        'tnoimg': ['photo = closeUp(vPos.xz, uImagery, vUV);', 'photo = vec3(0.4);'],
      };
      const materials = (s.clipMats ?? []).flatMap(m => Object.values(m));
      const vpatches = {
        'tvfog': [/void main\(\) \{/, 'out vec3 vFogA; out vec3 vFogT;\nvoid main() {', /(gl_Position = projectionMatrix \* modelViewMatrix \* vec4\(pos, 1\.0\);)/,
          '$1\n  float fe = 0.0; if (uEdgeFade > 0.0) { float ee = min(min(pos.x, uExtent.x - pos.x), min(pos.z, uExtent.y - pos.z)); fe = 1.0 - smoothstep(0.0, uEdgeFade, ee); }\n  vFogA = aerialPerspective(vec3(0.0), pos, fe); vFogT = aerialPerspective(vec3(1.0), pos, fe) - vFogA;'],
      };
      patches.tvfog = [/void main\(\) \{/, 'in vec3 vFogA; in vec3 vFogT;\nvoid main() {', 'fragColor = vec4(applyFog(col, vPos), 1.0);', 'fragColor = vec4(col * vFogT + vFogA, 1.0);'];
      const saved = [];
      for (const [k, p] of Object.entries(vpatches)) if (off.has(k) && !s.clipMats?.[0]?.dry.vertexShader.includes('vFogA')) for (const m of materials) {
        saved.push([m, m.fragmentShader, m.vertexShader]);
        let next = m.vertexShader;
        for (let i = 0; i < p.length; i += 2) next = next.replace(p[i], p[i + 1]);
        m.vertexShader = next;
      }
      for (const [k, p] of Object.entries(patches)) if (off.has(k) && !(k === 'tvfog' && s.clipMats?.[0]?.dry.fragmentShader.includes('vFogA'))) for (const m of materials) {
        saved.push([m, m.fragmentShader, m.vertexShader]);
        let next = m.fragmentShader;
        for (let i = 0; i < p.length; i += 2) next = next.replace(p[i], p[i + 1]);
        if (next === m.fragmentShader) throw Error('patch ' + k + ' did not apply');
        m.fragmentShader = next;
        m.needsUpdate = true;
      }
      const hdr = s.post?.hdr, resolveDepth = hdr?.resolveDepthBuffer, postEnd = s.post && Object.hasOwn(s.post, 'end') ? null : s.post?.end;
      // inv: drop the multisampled colour and depth once resolved (three only does so on Oculus).
      if (off.has('inv') && s.post) s.post.end = function() {
        const fb = renderer.properties.get(hdr).__webglMultisampledFramebuffer;
        if (fb) { renderer.state.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]); }
        return postEnd.call(this);
      };
      if (hdr && off.has('nodr')) hdr.resolveDepthBuffer = false;
      const reorder = off.has('early') ? -1 : off.has('late') ? 0 : null, orders = [];
      if (reorder !== null) s.scene.traverse(o => { const a = o.geometry?.attributes; if (a && (a.aAnchor || a.aRank)) { orders.push([o, o.renderOrder]); o.renderOrder = reorder; } });
      const drawBuf = renderer.renderBufferDirect;
      renderer.renderBufferDirect = function(camera, scene, geometry, material, object, group) {
        const a = geometry.attributes;
        const kind = a.aAnchor ? 'buildings' : a.aRank ? 'trees' : object === s.meshes.water ? 'water' : a.aUV ? 'terrain' : 'other';
        if (camera === s.viewCamera && off.has(kind)) return;
        drawBuf.call(this, camera, scene, geometry, material, object, group);
      };
      s.camera.yaw = 0;
      const label = cam => cam === s.viewCamera ? 'main' : cam === s.shadow?.cam ? 'shadow' : cam === s.farShadow?.cam ? 'farShadow'
        : cam === s.reflection?.cam ? 'reflection' : cam === s.post?.cam ? 'post' : cam === s.groundMap?.cam ? 'groundMap'
        : cam === s.ringMap?.cam ? 'ringMap' : 'otherPass';
      // Contiguous timer queries over scene.render: one per pass, one for the GL work between.
      const pending = [], gpu = {}, calls = {};
      let open = null, frames = 0, gpuFrames = 0, cpu = 0;
      // FINISH=1: time each pass on the CPU between gl.finish() calls (serialises the GPU, so
      // frame rate drops, but ANGLE's Metal timer queries report whole command buffers).
      const fin = !!FINISH;
      let t0f = 0, nameF = null;
      // gl.finish() doesn't wait in Chrome; reading a pixel back does. Read from a 1x1 target of our own.
      const fbo = gl.createFramebuffer(), tex = gl.createTexture(), px = new Uint8Array(4);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const prevD = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), prevR = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevD); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevR);
      renderer.resetState();
      const sync = () => {
        const d = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), r = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, r); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, d);
      };
      const begin = name => {
        if (fin) { sync(); t0f = performance.now(); nameF = name; return; }
        if (!ext) return; const q = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, q); open = { q, name, f: frames }; };
      const end = () => {
        if (fin) { if (nameF) { sync(); gpu[nameF] = (gpu[nameF] ?? 0) + performance.now() - t0f; gpuFrames = frames + 1; nameF = null; } return; }
        if (!open) return; gl.endQuery(ext.TIME_ELAPSED_EXT); pending.push(open); open = null; };
      const poll = () => {
        if (!ext) return;
        if (gl.getParameter(ext.GPU_DISJOINT_EXT)) { for (const p of pending) gl.deleteQuery(p.q); pending.length = 0; return; }
        while (pending.length && gl.getQueryParameter(pending[0].q, gl.QUERY_RESULT_AVAILABLE)) {
          const p = pending.shift();
          gpu[p.name] = (gpu[p.name] ?? 0) + gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6;
          gl.deleteQuery(p.q);
          gpuFrames = Math.max(gpuFrames, p.f + 1);
        }
      };
      const draw = renderer.render, sceneRender = s.render;
      let timing = false;
      const whole = !!WHOLE;
      renderer.render = function(scene, cam) {
        if (!timing || whole) return draw.call(this, scene, cam);
        let name = label(cam);
        if (name === 'post') name += renderer.getRenderTarget() ? '' : 'Final';
        calls[name] = (calls[name] ?? 0) + 1;
        end(); begin(name);
        draw.call(this, scene, cam);
        end(); begin('between');
      };
      s.render = function(...a) {
        if (!timing) return sceneRender.apply(this, a);
        poll();
        const t0 = performance.now();
        begin(whole ? 'frame' : 'between');
        sceneRender.apply(this, a);
        end();
        cpu += performance.now() - t0;
        frames++;
      };
      if (saved.length) await renderer.compileAsync(s.scene, s.viewCamera);
      if (SHOTMODE) { await new Promise(r => setTimeout(r, 2500)); window.__shotReady = mode; await new Promise(r => { window.__shotDone = r; }); }
      await new Promise(resolve => setTimeout(resolve, 1800));
      const tick = () => new Promise(requestAnimationFrame);
      const start = await tick(), times = [];
      let last = start;
      timing = true;
      if (!native) e.gpuTimed = false; // the engine's own frame query would nest around these
      while (last - start < 5000) {
        const now = await tick();
        times.push(now - last);
        last = now;
        s.camera.yaw = (now - start) * 0.00004;
      }
      timing = false;
      e.gpuTimed = true;
      for (let i = 0; i < 20 && pending.length; i++) { await tick(); poll(); }
      renderer.render = draw;
      renderer.renderBufferDirect = drawBuf;
      delete s.render;
      if (off.has('allshore')) delete s.shore.any;
      css.textContent = '';
      for (const [o, r] of orders) o.renderOrder = r;
      for (const [m, fs, vs] of saved.reverse()) { m.fragmentShader = fs; m.vertexShader = vs; m.needsUpdate = true; }
      if (saved.length) await renderer.compileAsync(s.scene, s.viewCamera);
      if (hdr) hdr.resolveDepthBuffer = resolveDepth;
      if (s.uniforms.uGradOn) s.uniforms.uGradOn.value = gradOn;
      if (s.post && Object.hasOwn(s.post, 'end')) delete s.post.end;
      if (rung !== 'auto') e.applyQuality({ high: 0, medium: 3, low: 6 }[rung] ?? +rung);
      times.sort((a, b) => a - b);
      const per = {};
      for (const k in gpu) per[k] = +(gpu[k] / Math.max(1, gpuFrames)).toFixed(2);
      const total = Object.values(gpu).reduce((a, b) => a + b, 0) / Math.max(1, gpuFrames);
      for (const k in calls) calls[k] = +(calls[k] / frames).toFixed(2);
      return { mode, rung: e.qualityLevel, buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
        fps: Math.round(times.length * 10000 / (last - start)) / 10, p50: +times[times.length >> 1].toFixed(1),
        p95: +times[Math.floor(times.length * .95)].toFixed(1), max: +times.at(-1).toFixed(1), over50: times.filter(t => t > 50).length,
        cpuMs: +(cpu / frames).toFixed(2), shadowTexel: s.shadow ? +s.shadow.texel.toFixed(2) : null, gpuMs: ext ? +total.toFixed(2) : 'n/a', gpu: per, calls };
    }, [mode, process.env.FINISH ?? '', process.env.WHOLE ?? '', process.env.SHOTS ?? '', native]);
    if (process.env.SHOTS) {
      // SHOTS=dir: a still screenshot of each mode (yaw 0, after its shaders link) before timing.
      await page.waitForFunction(m => window.__shotReady === m, mode, { timeout: 120000 });
      await page.screenshot({ path: process.env.SHOTS + '/' + mode.replace(/[^a-z0-9]+/gi, '_') + '.png' });
      await page.evaluate(() => { window.__shotReady = null; window.__shotDone(); });
    }
    const r = await pending;
    console.log(JSON.stringify(r));
  }
} finally {
  await browser.close();
}
