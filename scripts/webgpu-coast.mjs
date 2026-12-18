// Browser side of webgpu-post.mjs --coast. The reference uses the viewer's
// sky fragment and aerialOcean. Only the camera and shelf are synthetic. Use NOISE_TEX on both layers for deterministic clouds.
import * as T from 'three';
import { noiseLattice, NOISE_N } from '/noiseLattice.js';
import { skyState, CLEAR } from '/sky.js';

export async function replay({ device, module, post, gl, renderer, width, height, sceneGL, sceneGPU, finishGPU, readGPU, frames }) {
  const sky = skyState({ az: 7, alt: 9 }, { az: 180, alt: -45 }, 0, { ...CLEAR, cloud: 0.4 });
  const lighting = {
    uSun: sky.key, uSunColor: sky.keyColor, uHorizon: sky.horizon,
    uZenith: sky.zenith, uWind: sky.wind, uAmbient: sky.ambient, uCloud: sky.cloud,
  };
  const constants = Object.entries(lighting).map(([key, v]) => {
    const literal = Array.isArray(v) ? `vec${v.length}f(${v})` : v;
    return `const ${key} = ${literal};`;
  }).join('\n');
  const fragment = device.createShaderModule({ code: constants + '\n' + sceneGPU });
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto', vertex: { module, entryPoint: 'vs' },
    fragment: { module: fragment, entryPoint: 'coast', targets: [{ format: 'rgba16float' }] },
  });
  const hdr = device.createTexture({ size: [width, height], format: 'rgba16float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  function pair(n, data) {
    const texture = device.createTexture({ size: [n, n], format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture }, data, { bytesPerRow: n * 4 }, [n, n]);
    const source = new T.DataTexture(data, n, n);
    source.wrapS = source.wrapT = T.RepeatWrapping;
    source.minFilter = source.magFilter = T.LinearFilter;
    source.needsUpdate = true;
    renderer.initTexture(source);
    return { texture, source };
  }
  // Replay the same 256 KiB dirty rectangle on each API. Alternate two
  // shallow-water masks so an ignored or misplaced update changes the image.
  function shelfData(n, shift) {
    const data = new Uint8Array(n*n*4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      data[4*(x + n*y)] = 128 + 110*Math.sin(shift + 2*Math.PI*(x + y)/n);
    }
    return data;
  }
  const shelf = pair(512, shelfData(512, 0)), noise = pair(NOISE_N, noiseLattice());
  const patches = [shelfData(256, 0), shelfData(256, Math.PI)];
  const camera = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const repeat = device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat',
    minFilter: 'linear', magFilter: 'linear' });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
    { binding: 0, resource: { buffer: camera } },
    { binding: 1, resource: noise.texture.createView() },
    { binding: 2, resource: shelf.texture.createView() },
    { binding: 3, resource: repeat },
  ] });
  const uniforms = Object.fromEntries(Object.entries({
    ...lighting, uSunDisc: sky.sunDir, uMoonDir: sky.moonDir, uKeyGlint: 1,
    uNoise: noise.source, uShelf: shelf.source, uPixelAngle: 1 / height,
    uEye: new T.Vector3(), uView: new T.Vector4(), uTime: 0,
  }).map(([k, value]) => [k, { value }]));
  const material = new T.RawShaderMaterial({
    glslVersion: T.GLSL3, depthTest: false, depthWrite: false, uniforms,
    vertexShader: 'in vec3 position; void main(){ gl_Position = vec4(position,1.0); }',
    fragmentShader: '#define NOISE_TEX\n' + sceneGL
      .replace('in vec3 vRay;', 'vec3 vRay;')
      .replace('void main()', 'void sky()')
      .replace('uniform float uShadowOn;', 'const float uShadowOn = 0.0;') + `
      uniform vec4 uView;
      uniform sampler2D uShelf;
      void main() {
        vec2 uv = (gl_FragCoord.xy - uView.xy*0.5)/uView.y;
        vRay = vec3(uv + vec2(uView.w, -0.08), -1.0);
        vec3 dir = normalize(vRay);
        if (dir.y >= 0.0) { sky(); return; }
        vec3 p = uEye - vRay*(uEye.y/vRay.y);
        float shallows = textureLod(uShelf, p.xz/256.0, 0.0).r;
        fragColor = vec4(aerialOcean(p, -dir, 0.0, shallows), 1.0);
      }`,
  });
  const view = new Float32Array([width, height, 0, 0]);
  function pose(t) {
    view[2] = 5*t;
    view[3] = 0.6*t - 0.3;
  }
  function renderGL() {
    uniforms.uView.value.fromArray(view);
    uniforms.uTime.value = view[2];
    uniforms.uEye.value.set(view[2]*6, 13, 0);
    post.pass(material, post.hdr, true);
    post.end();
  }
  function renderGPU(capture) {
    device.queue.writeBuffer(camera, 0, view);
    const commands = device.createCommandEncoder();
    const pass = commands.beginRenderPass({ colorAttachments: [
      { view: hdr.createView(), loadOp: 'clear', storeOp: 'store' },
    ] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
    finishGPU(commands, hdr, capture);
  }
  const uploadGL = data => {
    renderer.state.bindTexture(gl.TEXTURE_2D, renderer.properties.get(shelf.source).__webglTexture, gl.TEXTURE0);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 256, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, data);
  };
  const uploadGPU = data => device.queue.writeTexture({ texture: shelf.texture, origin: [0, 256] },
    data, { bytesPerRow: 1024 }, [256, 256]);
  const expected = new Uint8Array(width*height*4);
  function png(data) {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(width, height);
    for (let y = 0; y < height; y++) {
      img.data.set(data.subarray(y*width*4, (y+1)*width*4), (height-1-y)*width*4);
    }
    ctx.putImageData(img, 0, 0);
    return c.toDataURL().split(',')[1];
  }
  const images = {}, checks = [];
  for (const [name, t, patch] of [['start', 0], ['middle', 0.5, 0], ['update', 0.5, 1], ['end', 1]]) {
    pose(t);
    if (patch !== undefined) {
      uploadGL(patches[patch]);
      uploadGPU(patches[patch]);
    }
    renderGL();
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, expected);
    if (gl.getError() || expected[0] >= 180 || expected.at(-4) <= 50) throw Error('Invalid sky/water reference');
    renderGPU(true);
    const actual = await readGPU();
    images[name + '-gl'] = png(expected);
    images[name + '-gpu'] = png(actual);
    if (name === 'update' && (images['middle-gl'] === images['update-gl'] || images['middle-gpu'] === images['update-gpu']))
      throw Error('Shelf update invisible');
    const water = Math.round(height*0.58)*width*4;
    for (const [layer, from, to] of [['water', 0, water], ['sky', water, actual.length]]) {
      let max = 0, sum = 0, overOne = 0;
      for (let i = from; i < to; i++) {
        if (i%4 === 3) continue;
        const delta = Math.abs(actual[i] - expected[i]);
        max = Math.max(max, delta);
        sum += delta;
        if (delta > 1) overOne++;
      }
      const channels = (to - from)*0.75;
      checks.push({ name, layer, max, mean: sum/channels, overOne: overOne/channels });
    }
  }

  // Serialize each frame through a one-pixel read so queue depth cannot
  // masquerade as throughput. These times include browser synchronization.
  const ms = { gl: [], gpu: [], glPatched: [], gpuPatched: [], glUpload: [], gpuUpload: [] };
  const pixel = new Uint8Array(4);
  for (let i = frames ? -12 : 0; i < frames; i++) {
    pose(Math.max(i, 0)/(frames-1));
    const order = ['gl', 'gpu', 'glPatched', 'gpuPatched'];
    if (i & 1) order.reverse();
    if (i & 2) order.push(...order.splice(0, 2));
    for (const key of order) {
      const webgl = key.startsWith('gl');
      const start = performance.now();
      if (key.endsWith('Patched')) {
        (webgl ? uploadGL : uploadGPU)(patches[i & 1]);
        if (i >= 0) ms[webgl ? 'glUpload' : 'gpuUpload'].push(performance.now() - start);
      }
      if (webgl) {
        renderGL();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      } else {
        renderGPU(false);
        await readGPU(false);
      }
      if (i >= 0) ms[key].push(performance.now() - start);
    }
  }
  if (gl.getError() || gl.isContextLost()) throw Error('GL replay failed');
  const timing = {};
  for (const [key, values] of Object.entries(ms)) {
    if (!values.length) continue;
    values.sort((a,b) => a-b);
    const p = q => values[Math.ceil(q*values.length)-1];
    timing[key] = { p50: p(0.5), p95: p(0.95), max: p(1) };
  }
  return { checks, timing, images };
}
