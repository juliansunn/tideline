// node --experimental-transform-types scripts/webgpu-post.mjs (Node 24, installed Chrome)
// Compare Tideline's real final WebGL pass against a standalone WGSL port.
// No dev server, live viewer, fetched data or production imports of this file.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { Post } from '../src/sim/post.ts';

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

async function check({ wgsl, fragment, strength }) {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw Error('No WebGPU adapter available in Chrome');
  const device = await adapter.requestDevice();
  device.pushErrorScope('validation');
  const width = 64, height = 32; // one output row = 256 bytes, aligned for readback
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext('webgl2', { antialias: false });
  if (!gl) throw Error('No WebGL2 context');
  const program = gl.createProgram();
  function attach(type, code) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, '#version 300 es\n' + code);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  attach(gl.VERTEX_SHADER, `
    out vec2 vUV;
    void main() {
      vUV = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position = vec4(vUV * 2.0 - 1.0, 0.0, 1.0);
    }`);
  attach(gl.FRAGMENT_SHADER, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.disable(gl.DITHER); // the shader does its own dithering

  // Use each API's native row order for both upload and readback. This keeps
  // fragment coordinates (including the dither seed) equal for the same texel.
  function input(unit, name, w, h, pixel) {
    const data = new Float16Array(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([...pixel(i % w, Math.floor(i / w)), 1], i * 4);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, new Uint16Array(data.buffer));
    gl.uniform1i(gl.getUniformLocation(program, name), unit);
    const texture = device.createTexture({ size: [w, h], format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture }, data.buffer, { bytesPerRow: w * 8 }, [w, h]);
    return texture.createView();
  }
  // Dark sky, the knee, saturated sunset, glints, negative and very bright samples.
  const peaks = [0, 0.03, 0.79, 0.8, 0.81, 1, 2, 5.9, 6, 9, 28, 65504];
  const hdr = input(0, 'uHdr', width, height, (x, y) => [peaks[x % peaks.length], y / 32, (x - 6) / 48]);
  const bloom = input(1, 'uBloom', width / 2, height / 2, (x, y) => [x / 16, y / 8, (x + y) % 4]);

  const module = device.createShaderModule({ code: wgsl });
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto', vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
  });
  const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  const uniform = device.createBuffer({ size: 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: [hdr, bloom, sampler, { buffer: uniform }].map((resource, binding) => ({ binding, resource })) });
  const target = device.createTexture({ size: [width, height], format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const expected = new Uint8Array(width * height * 4);
  const readback = device.createBuffer({ size: expected.length, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const results = [];
  for (const k of [0, strength]) {
    gl.uniform1f(gl.getUniformLocation(program, 'uBloomK'), k);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, expected);
    if (gl.getError() || expected[0] > 4 || expected[40] < 250) throw Error('Invalid WebGL reference');

    device.queue.writeBuffer(uniform, 0, new Float32Array([k]));
    const commands = device.createCommandEncoder();
    const pass = commands.beginRenderPass({ colorAttachments: [
      { view: target.createView(), loadOp: 'clear', storeOp: 'store' },
    ] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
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
    results.push({ bloom: k, pixels: width * height, max, mean: sum / (3 * width * height) });
    readback.unmap();
  }
  const error = await device.popErrorScope();
  if (error) throw Error(error.message);
  device.destroy();
  return { vendor: adapter.info.vendor, fallback: adapter.info.isFallbackAdapter, results };
}

const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
  await page.goto('http://127.0.0.1/'); // intercepted, secure context for WebGPU
  const post = new Post(null, 0); // material construction needs no renderer
  const report = await page.evaluate(check, { wgsl, fragment: post.final.fragmentShader, strength: post.bloom });
  console.log(report);
  for (const { max, mean } of report.results) assert.ok(max <= 1 && mean < 0.1, 'Tone map differs from WebGL');
} finally {
  await browser.close();
}
