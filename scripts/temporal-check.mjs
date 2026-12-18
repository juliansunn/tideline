// node scripts/temporal-check.mjs — offline WebGL2 experiment, no live renderer changes.
// Render a sloped edge and an occluder through a jittered perspective camera.
// Compare a single frame and eight reprojected frames with area coverage.
//
// Integration boundary: Post.hdr needs a sampleable depth texture and two history
// targets before bloom. Keep Scene.frustumM unjittered for camStill. Reset history
// on resize, world shifts and cuts. Water/clouds/rain don't write their own depth:
// exclude them or provide motion / reactive masks before enabling in the viewer.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const resolve = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D current, depth, history, reactive;
uniform vec2 jitter; // in input pixels
uniform mat4 invVP, previousVP; // unjittered
uniform float blend; // negative selects the single-frame bilinear control
in vec2 uv;
out vec4 result;
// Keys cubic (-1). Repeated bilinear history filtering visibly widens moving edges.
vec4 kernel(float f) {
  return vec4(0.,1.,0.,0.) + f * (vec4(-1.,0.,1.,0.)
    + f * (vec4(2.,-2.,1.,-1.) + f * vec4(-1.,1.,-1.,1.)));
}
void main() {
  ivec2 size = textureSize(current, 0);
  ivec2 p = clamp(ivec2(floor(uv * vec2(size) - jitter)), ivec2(0), size - 1);
  vec3 c = texelFetch(current, p, 0).rgb;
  float z = texelFetch(depth, p, 0).r;
  vec4 world = invVP * vec4(2.0 * vec3(uv, z) - 1.0, 1.0);
  // Perspective camera: clip w is positive view distance. Store its logarithm
  // so even half float history can represent the continental far plane.
  result = vec4(c, -log2(max(world.w, 1e-9)));
  if (blend < 0.0) { result.rgb = texture(current, uv).rgb; return; }
  // Exclude both sides of motion. History behind a transparent layer has
  // valid geometric depth but invalid colour, including after it moves away.
  if (texelFetch(reactive, p, 0).r > 0.0) { result.a = -1000.0; return; }
  if (blend == 0.0 || z >= 1.0) return;
  vec4 clip = previousVP * (world / world.w);
  if (clip.w <= 0.0 || any(greaterThan(abs(clip.xyz), vec3(clip.w)))) return;
  vec2 at = (clip.xy / clip.w * 0.5 + 0.5) * vec2(textureSize(history, 0)) - 0.5;
  // Reject individual taps across a depth discontinuity.
  vec4 wx = kernel(fract(at.x)), wy = kernel(fract(at.y));
  float expectedDepth = log2(clip.w);
  vec3 old = vec3(0);
  float sum = 0.0;
  for (int y = -1; y <= 2; y++) for (int x = -1; x <= 2; x++) {
    ivec2 q = ivec2(floor(at)) + ivec2(x,y);
    if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, textureSize(history, 0)))) continue;
    vec4 h = texelFetch(history, q, 0);
    if (abs(h.a - expectedDepth) > 0.03) continue;
    float w = wx[x+1] * wy[y+1];
    old += h.rgb * w;
    sum += w;
  }
  if (sum < 0.5) return;
  vec3 lo = c, hi = c;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 v = texelFetch(current, clamp(p + ivec2(x,y), ivec2(0), size - 1), 0).rgb;
    lo = min(lo, v);
    hi = max(hi, v);
  }
  result.rgb = mix(c, clamp(old / sum, lo, hi), blend);
}`;

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('**/*', route => {
    const name = new URL(route.request().url()).pathname;
    if (name === '/') return route.fulfill({ contentType: 'text/html', body: '<link rel="icon" href="data:,">' });
    if (!/^\/three\.(module|core)\.js$/.test(name)) return route.abort();
    return route.fulfill({ path: fileURLToPath(new URL('../node_modules/three/build' + name, import.meta.url)) });
  });
  await page.goto('http://localhost/');
  const results = await page.evaluate(async fragmentShader => {
    const T = await import('/three.module.js');
    const r = new T.WebGLRenderer();
    if (!r.extensions.has('EXT_color_buffer_float')) throw new Error('Float targets unavailable');
    const W = 96, H = 64;
    const cam = new T.PerspectiveCamera(90, W / H, 0.5, 450000);
    const edge = new T.Mesh(new T.PlaneGeometry(256, 128), new T.ShaderMaterial({
      vertexShader: 'varying vec2 p; void main(){ p=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: 'varying vec2 p; void main(){ gl_FragColor=vec4(vec3(step(0.37*p.y, p.x)),1.); }',
    }));
    edge.position.z = -H / 2; // one world unit per output pixel
    const wall = new T.Mesh(new T.PlaneGeometry(16, 16), new T.MeshBasicMaterial({ color: 0xffffff }));
    wall.position.z = -H / 4;
    const scene = new T.Scene();
    scene.add(edge, wall);
    const u = {};
    const quad = new T.Mesh(new T.PlaneGeometry(2, 2), new T.RawShaderMaterial({
      vertexShader: 'in vec3 position; out vec2 uv; void main(){ uv=position.xy*.5+.5; gl_Position=vec4(position,1.); }',
      fragmentShader, uniforms: u, glslVersion: T.GLSL3, depthTest: false, depthWrite: false,
    }));
    quad.frustumCulled = false;
    const target = () => new T.WebGLRenderTarget(W, H, { type: T.FloatType, depthBuffer: false });
    let last = target(), next = target();
    const read = () => {
      const a = new Float32Array(W * H * 4);
      r.readRenderTargetPixels(last, 0, 0, W, H, a);
      return a;
    };
    function run(scale, dx) {
      const w = W * scale, h = H * scale;
      const src = new T.WebGLRenderTarget(w, h, { depthTexture: new T.DepthTexture(w, h) });
      const mask = new T.WebGLRenderTarget(w, h, { depthBuffer: false });
      let prev = new T.Matrix4(), useMask = false;
      let cut = 0, world = 0, lastCut, lastWorld;
      function draw(x, jx, jy, blend, occluded = false) {
        cam.position.x = x;
        cam.updateMatrixWorld();
        cam.updateProjectionMatrix();
        const vp = cam.projectionMatrix.clone().multiply(cam.matrixWorldInverse);
        cam.projectionMatrix.elements[8] += 2 * jx / w;
        cam.projectionMatrix.elements[9] += 2 * jy / h;
        wall.visible = occluded;
        r.setRenderTarget(src);
        r.render(scene, cam);
        r.setRenderTarget(mask);
        if (useMask) {
          edge.visible = false;
          r.render(scene, cam);
          edge.visible = true;
        } else r.clear();
        if (cut !== lastCut || world !== lastWorld) blend = 0;
        lastCut = cut;
        lastWorld = world;
        const params = { reactive: mask.texture, jitter: [jx, jy], current: src.texture, depth: src.depthTexture,
          history: last.texture, invVP: vp.clone().invert(), previousVP: prev, blend };
        for (const [name, value] of Object.entries(params)) u[name] = { value };
        r.setRenderTarget(next);
        r.render(quad, cam);
        [last, next] = [next, last];
        prev = vp;
      }
      function error() {
        const pixels = read();
        let sum = 0;
        // Integrate horizontally at 32 subpixel rows. Report absolute error
        // per scanline in pixels, independent of the fixture's empty borders.
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          let expected = 0;
          for (let k = 0; k < 32; k++)
            expected += Math.max(0, Math.min(1, x + 1 - W / 2 - 0.37 * (y + (k + 0.5) / 32 - H / 2))) / 32;
          sum += Math.abs(expected - pixels[4 * (y * W + x)]);
        }
        return sum / H;
      }
      draw(0, 0, 0, 0);
      const point = error();
      draw(0, 0, 0, -1);
      const bilinear = error();
      for (let i = 0; i < 8; i++) {
        // Halton (2,3), centred about the middle of the pixel.
        const jitter = base => {
          let v = -0.5, k = 1;
          for (let n = i + 1; n; n = Math.floor(n / base)) v += (n % base) / (k *= base);
          return v;
        };
        draw((i - 7) * dx, jitter(2), jitter(3), i / (i + 1));
      }
      const temporal = error();
      // Check newly revealed dark pixels beside the bright edge, where
      // neighbourhood clamping alone would still allow white history.
      draw(0, 0, 0, 0, true);
      const blocked = read();
      draw(0, 0, 0, 0.875);
      const revealed = read();
      draw(0, 0, 0, 0);
      const fresh = read();
      let maxGhost = 0, changed = 0;
      for (let i = 0; i < fresh.length; i += 4) if (blocked[i] > fresh[i] + 0.5) {
        changed++;
        maxGhost = Math.max(maxGhost, Math.abs(fresh[i] - revealed[i]));
      }
      const checks = {};
      if (dx === 0) {
        const delta = (a, b) => {
          let max = 0;
          for (let i = 0; i < a.length; i += 4) max = Math.max(max, Math.abs(a[i] - b[i]));
          return max;
        };
        // Move the edge in local coordinates while keeping depth unchanged.
        // Camera cuts and origin changes arrive as explicit discontinuities.
        for (const reason of ['control', 'cut', 'shift']) {
          edge.position.x = -8;
          draw(0, 0, 0, 0);
          edge.position.x = 0;
          if (reason === 'cut') cut++;
          if (reason === 'shift') world++;
          draw(0, 0, 0, 0.875);
          checks[reason] = delta(fresh, read());
        }
        // Synthetic transparent overlays with no depth writes. A narrow
        // streak, a broad veil and a horizontal band stand in for the
        // footprints of rain, clouds and water respectively.
        wall.material.transparent = true;
        wall.material.depthWrite = false;
        wall.material.needsUpdate = true;
        for (const [name, width, height, alpha] of [
          ['rain', 0.08, 1, 0.8], ['cloud', 2, 0.6, 0.35], ['water', 3, 0.4, 0.65],
        ]) {
          wall.scale.set(width, height, 1);
          wall.material.opacity = alpha;
          draw(0, 0, 0, 0, true);
          const covered = read();
          for (useMask of [false, true]) {
            draw(0, 0, 0, 0);
            draw(0, 0, 0, 0.875, true);
            const enter = delta(covered, read());
            draw(0, 0, 0, 0, true);
            draw(0, 0, 0, 0.875);
            const leave = delta(fresh, read());
            checks[name + (useMask ? 'Masked' : 'Control')] = { enter, leave };
          }
        }
        wall.scale.setScalar(1);
        wall.material.opacity = 1;
        wall.material.transparent = false;
        wall.material.depthWrite = true;
        wall.material.needsUpdate = true;
      }
      src.dispose();
      mask.dispose();
      return { scale, dx, point, bilinear, temporal, changed, maxGhost, checks };
    }
    return [1, 0.75].flatMap(scale => [0, 0.25, 0.5, 0.65, 1.2].map(dx => run(scale, dx)));
  }, resolve);
  assert.deepEqual(errors, []);
  console.table(results.map(({ checks, ...row }) => row));
  // Motion can be worse than linear filtering for individual pan speeds.
  // Track the mean separately from the easier stationary case.
  for (const scale of [1, 0.75]) {
    const moving = results.filter(r => r.scale === scale && r.dx > 0);
    assert.ok(moving.reduce((sum, r) => sum + r.temporal - r.bilinear, 0) < 0);
  }
  for (const row of results) {
    if (row.dx === 0) {
      const c = row.checks;
      console.table(c);
      assert.ok(c.control > 0.1 && c.cut < 0.001 && c.shift < 0.001);
      for (const name of ['rain', 'cloud', 'water']) for (const event of ['enter', 'leave']) {
        assert.ok(c[name + 'Control'][event] > 0.1 && c[name + 'Masked'][event] < 0.001, name + ' ' + event);
      }
    }
    assert.ok(row.changed > 400 && row.maxGhost < 0.001);
    assert.ok(row.temporal < row.point, 'Temporal error should beat point sampling');
  }
} finally { await browser.close(); }
