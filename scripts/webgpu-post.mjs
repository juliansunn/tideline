// node --experimental-transform-types scripts/webgpu-post.mjs (Node 24, installed Chrome)
// Compare WebGL HDR against WGSL. Add --coast for the moving sky/water
// fixture with upload timing. FRAMES=0 skips timing and saves captures.
// No dev server, live viewer, fetched data or production imports of this file.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { stripTypeScriptTypes } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const wgsl = /* wgsl */ `
@group(0) @binding(0) var hdr: texture_2d<f32>;
@group(0) @binding(1) var bloom: texture_2d<f32>;
@group(0) @binding(2) var linear: sampler;
@group(0) @binding(3) var<uniform> strength: f32;

@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let v = array(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));
  return vec4f(v[i], 0, 1);
}

fn shoulder(x: vec3f) -> vec3f {
  let knee = vec3f(0.8);
  return select(x, 1.0 - 0.2 * exp(-(x - knee) / 0.2), x >= knee);
}

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / vec2f(textureDimensions(hdr));
  let rgb = textureSample(hdr, linear, uv).rgb + strength * textureSample(bloom, linear, uv).rgb;
  let c = clamp(rgb, vec3f(0), vec3f(1e4));
  let m = max(c.r, max(c.g, c.b));
  let hue = c * (shoulder(vec3f(m)).x / select(1.0, m, m > 0.0));
  let mapped = mix(hue, shoulder(c), mix(0.3, 1.0, smoothstep(1.0, 6.0, m)));
  let n = fract(52.9829189 * fract(dot(pos.xy, vec2f(0.06711056, 0.00583715))));
  return vec4f(mapped + (n - 0.5) / 255.0, 1);
}`;

// The pyramid stays on the GPU, including additive upsampling.
const bloomWGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var linear: sampler;
@group(0) @binding(2) var<uniform> params: vec4f; // output size.xy, threshold

fn sampleRGB(uv: vec2f) -> vec3f { return textureSample(src, linear, uv).rgb; }
fn tap(uv: vec2f) -> vec3f {
  var c = sampleRGB(uv);
  if (params.z > 0.0) {
    let m = max(c.r, max(c.g, c.b));
    c *= max(m - params.z, 0.0) / max(m, 1e-4);
  }
  return min(c, vec3f(64.0));
}

@fragment fn down(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / params.xy;
  let h = 1.0 / vec2f(textureDimensions(src));
  let d = vec2f(h.x, -h.y);
  return vec4f((4.0 * tap(uv) + tap(uv-h) + tap(uv+h) + tap(uv+d) + tap(uv-d)) / 8.0, 1);
}

@fragment fn up(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / params.xy;
  let h = 0.5 / vec2f(textureDimensions(src));
  let x = vec2f(2.0 * h.x, 0);
  let y = vec2f(0, 2.0 * h.y);
  let d = vec2f(h.x, -h.y);
  let axes = sampleRGB(uv-x) + sampleRGB(uv+x) + sampleRGB(uv-y) + sampleRGB(uv+y);
  let corners = sampleRGB(uv-d) + sampleRGB(uv+h) + sampleRGB(uv-h) + sampleRGB(uv+d);
  return vec4f((axes + 2.0 * corners) / 12.0, 1);
}`;

async function check({ wgsl, bloomWGSL, coast }) {
  const T = await import('three');
  const { Post } = await import('/post.js');
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw Error('No WebGPU adapter available in Chrome');
  const device = await adapter.requestDevice();
  device.pushErrorScope('validation');
  const [width, height] = coast ? [960, 540] : [128, 73]; // aligned readback, odd height tests pyramid rounding
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext('webgl2', { antialias: false });
  if (!gl) throw Error('No WebGL2 context');
  if (!gl.getExtension('EXT_color_buffer_float')) throw Error('Half-float rendering unavailable');
  const renderer = new T.WebGLRenderer({ canvas, context: gl });
  const post = new Post(renderer, 0);
  gl.disable(gl.DITHER);
  const strength = post.bloom;
  post.begin();
  renderer.setRenderTarget(null);

  const module = device.createShaderModule({ code: wgsl });
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto', vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
  });
  const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  const uniform = device.createBuffer({ size: 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const filters = device.createShaderModule({ code: bloomWGSL });
  const add = { srcFactor: 'one', dstFactor: 'one' };
  const filter = entryPoint => device.createRenderPipelineAsync({
    layout: 'auto', vertex: { module, entryPoint: 'vs' },
    fragment: { module: filters, entryPoint, targets: [{ format: 'rgba16float',
      blend: entryPoint === 'up' ? { color: add, alpha: add } : undefined }] },
  });
  const down = await filter('down'), up = await filter('up');
  const chain = post.chain.map(({ width, height }) => device.createTexture({
    size: [width, height], format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
  }));
  function draw(commands, pipe, view, resources) {
    const group = device.createBindGroup({ layout: pipe.getBindGroupLayout(0),
      entries: resources.map((resource, binding) => ({ binding, resource })) });
    const pass = commands.beginRenderPass({ colorAttachments: [
      { view, loadOp: pipe === up ? 'load' : 'clear', storeOp: 'store' },
    ] });
    pass.setPipeline(pipe);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
  }
  const paramsByTarget = new Map();
  function pyramid(commands, source) {
    function step(pipe, src, dst, threshold = 0) {
      const key = [dst.width, dst.height, threshold].join('/');
      if (!paramsByTarget.has(key)) {
        const params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(params, 0, new Float32Array([dst.width, dst.height, threshold, 0]));
        paramsByTarget.set(key, params);
      }
      const params = paramsByTarget.get(key);
      draw(commands, pipe, dst.createView(), [src.createView(), sampler, { buffer: params }]);
    }
    chain.forEach((dst, i) => step(down, i ? chain[i - 1] : source, dst, i ? 0 : 1));
    for (let i = chain.length - 1; i > 0; i--) step(up, chain[i], chain[i - 1]);
    return chain[0];
  }
  const target = device.createTexture({ size: [width, height], format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const expected = new Uint8Array(width * height * 4);
  const readback = device.createBuffer({ size: expected.length, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  if (coast) {
    const { replay } = await import('/webgpu-coast.mjs');
    device.queue.writeBuffer(uniform, 0, new Float32Array([strength]));
    const pixel = device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    function finishGPU(commands, source, capture) {
      const glow = pyramid(commands, source);
      draw(commands, pipeline, target.createView(), [
        source.createView(), glow.createView(), sampler, { buffer: uniform },
      ]);
      if (capture) commands.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: width*4 }, [width, height]);
      else commands.copyTextureToBuffer({ texture: target }, { buffer: pixel }, [1, 1]);
      device.queue.submit([commands.finish()]);
    }
    async function readGPU(capture = true) {
      const buffer = capture ? readback : pixel;
      await buffer.mapAsync(GPUMapMode.READ);
      const data = capture ? new Uint8Array(buffer.getMappedRange()).slice() : undefined;
      buffer.unmap();
      return data;
    }
    const report = await replay({ ...coast, device, module, post, gl, renderer, width, height, finishGPU, readGPU });
    const error = await device.popErrorScope();
    if (error) throw Error(error.message);
    device.destroy();
    return { vendor: adapter.info.vendor, fallback: adapter.info.isFallbackAdapter, width, height, frames: coast.frames, ...report };
  }
  // Use each API's native row order for both upload and readback. This keeps
  // fragment coordinates (including the dither seed) equal for the same texel.
  function input(w, h, pixel) {
    const data = new Float16Array(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([...pixel(i % w, Math.floor(i / w)), 1], i * 4);
    const source = new T.DataTexture(new Uint16Array(data.buffer), w, h, T.RGBAFormat, T.HalfFloatType);
    source.magFilter = source.minFilter = T.LinearFilter;
    source.needsUpdate = true;
    const texture = device.createTexture({ size: [w, h], format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture }, data.buffer, { bytesPerRow: w * 8 }, [w, h]);
    return { source, texture };
  }
  // Dark sky, the knee, saturated sunset, glints, negative and very bright samples.
  const peaks = [0, 0.03, 0.79, 0.8, 0.81, 1, 2, 5.9, 6, 9, 28, 65504];
  const hdr = input(width, height, (x, y) => [peaks[x % peaks.length], y / 32, (x - 6) / 48]);
  const bloom = input(width >> 1, height >> 1, (x, y) => [x / 16, y / 8, (x + y) % 4]);
  // Dark field and isolated glints exercise bloom without saturating the whole image.
  const glints = input(width, height, (x, y) => [
    x === 34 && y === 19 ? 512 : 0.03, x > 82 && x < 89 && y > 42 && y < 47 ? 3 : 0.12,
    x === 0 && y < 7 ? 9 : 0.02 + y / 260,
  ]);

  const results = [];
  for (const [name, scene, k, full] of [
    ['off', hdr, 0, false], ['supplied', hdr, strength, false],
    ['pyramid', hdr, strength, true], ['glints', glints, strength, true],
  ]) {
    if (full) {
      renderer.copyTextureToTexture(scene.source, post.hdr.texture);
      post.end();
    } else {
      const u = post.final.uniforms;
      u.uHdr.value = scene.source;
      u.uBloom.value = bloom.source;
      u.uBloomK.value = k;
      post.pass(post.final, null, false);
    }
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, expected);
    if (gl.getError() || (!full && (expected[0] > 4 || expected[40] < 250))) throw Error('Invalid WebGL reference');
    if (name === 'glints' && expected[4 * (19 * width + 35)] < 30) throw Error('Missing bloom beside glint');

    device.queue.writeBuffer(uniform, 0, new Float32Array([k]));
    const commands = device.createCommandEncoder();
    const glow = full ? pyramid(commands, scene.texture) : bloom.texture;
    draw(commands, pipeline, target.createView(), [
      scene.texture.createView(), glow.createView(), sampler, { buffer: uniform },
    ]);
    commands.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: width * 4 }, [width, height]);
    device.queue.submit([commands.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const actual = new Uint8Array(readback.getMappedRange());
    let max = 0, sum = 0;
    for (let i = 0; i < actual.length; i++) {
      if (i % 4 === 3) continue;
      const delta = Math.abs(actual[i] - expected[i]);
      max = Math.max(max, delta);
      sum += delta;
    }
    results.push({ name, bloom: k, pixels: width * height, max, mean: sum / (3 * width * height) });
    readback.unmap();
  }
  const error = await device.popErrorScope();
  if (error) throw Error(error.message);
  device.destroy();
  return { vendor: adapter.info.vendor, fallback: adapter.info.isFallbackAdapter, results };
}

let coast;
if (process.argv.includes('--coast')) {
  const { NOISE_N } = await import('../src/sim/noiseLattice.ts');
  const shaders = await readFile(new URL('../src/sim/shaders.ts', import.meta.url), 'utf8');
  // Extract these two literals only. Importing shaders.ts would pull in
  // the entire terrain stack and its bundler-specific module resolution.
  const source = name => {
    const block = shaders.split('export const ' + name + ' = /* glsl */ `')[1];
    assert(block, 'Missing GLSL source for ' + name);
    return block.split('`;')[0];
  };
  const common = source('COMMON').replace('${NOISE_N - 1}', String(NOISE_N - 1));
  const frames = Number(process.env.FRAMES ?? 100);
  assert(Number.isInteger(frames) && (frames === 0 || frames >= 2));
  coast = {
    frames, sceneGL: source('SKY_FS').replace('${COMMON}', common),
    sceneGPU: await readFile(new URL('./webgpu-coast.wgsl', import.meta.url), 'utf8'),
  };
}
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text()); });
  const post = await readFile(new URL('../src/sim/post.ts', import.meta.url), 'utf8');
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html',
      headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
      body: '<script type="importmap">{"imports":{"three":"/three.module.js"}}</script>' });
    if (path === '/webgpu-coast.mjs') return route.fulfill({ contentType: 'text/javascript',
      path: fileURLToPath(new URL('./webgpu-coast.mjs', import.meta.url)) });
    if (path === '/sky.js' || path === '/noiseLattice.js') {
      const ts = await readFile(new URL('../src/sim' + path.replace('.js', '.ts'), import.meta.url), 'utf8');
      return route.fulfill({ contentType: 'text/javascript', body: stripTypeScriptTypes(ts, { mode: 'transform' }) });
    }
    if (path === '/post.js') return route.fulfill({ contentType: 'text/javascript',
      body: stripTypeScriptTypes(post, { mode: 'transform' }) });
    if (/^\/three\.(module|core)\.js$/.test(path))
      return route.fulfill({ path: fileURLToPath(new URL('../node_modules/three/build' + path, import.meta.url)) });
    return route.abort();
  });
  await page.goto('http://127.0.0.1/'); // intercepted, secure context for WebGPU
  const { images, ...report } = await page.evaluate(check, { wgsl, bloomWGSL, coast });
  if (images) {
    const out = 'check-out/webgpu';
    await mkdir(out, { recursive: true });
    for (const [name, data] of Object.entries(images)) await writeFile(out + '/' + name + '.png', Buffer.from(data, 'base64'));
    await writeFile(out + '/results.json', JSON.stringify(report, null, 2));
  }
  console.log(report);
  for (const { name, layer, max, mean } of report.checks ?? [])
    assert.ok(max <= 1 && mean < 0.1, name + ' ' + layer + ' differs from WebGL');
  for (const { max, mean } of report.results ?? []) assert.ok(max <= 1 && mean < 0.1, 'HDR output differs from WebGL');
} finally {
  await browser.close();
}
