// node scripts/cliff-check.mjs [output directory]
// Isolate a tile arrival on a sloping plane. Compare the parent's shading
// with an instant swap, then the first and worst steps of the actual fade.
// Trees use the same camera in a separate pass for visual review.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { mkdir, writeFile } from 'node:fs/promises';
const dir = process.argv[2] ?? 'check-out/cliff';
await mkdir(dir, { recursive: true });
const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-cliff', server: { host: '127.0.0.1', port: 5231, hmr: false },
  plugins: [{ name: 'show-tile', transform(code, id) {
    if (id.endsWith('/src/sim/terrain/quadTerrain.ts')) return code + '\nexport { DRY_FS_OPEN, THREE };';
    if (id.endsWith('/src/sim/detail.ts')) return code + '\nexport { shapes, TREE_VS, TREE_FS };';
  } }],
});
await server.listen();
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('**/preview.html', r => r.fulfill({ contentType: 'text/html', body: '<link rel="icon" href="data:,">' }));
  await page.goto(server.resolvedUrls.local[0] + 'preview.html');
  const report = await page.evaluate(async () => {
    const { DRY_FS_OPEN, THREE: T } = await import('/src/sim/terrain/quadTerrain.ts');
    const { TREE_FS, TREE_VS, shapes } = await import('/src/sim/detail.ts');
    const { noiseLattice } = await import('/src/sim/noiseLattice.ts');
    const r = new T.WebGLRenderer({ preserveDrawingBuffer: true, antialias: true });
    const W = 640, H = 360;
    r.setSize(W, H);
    const scene = new T.Scene();
    const cam = new T.OrthographicCamera(-32, 32, 18, -18, 0.1, 500);
    const depth = new T.DepthTexture(1, 1);
    depth.compareFunction = T.LessEqualCompare;
    depth.needsUpdate = true;
    const noise = new T.DataTexture(noiseLattice(), 512, 512);
    noise.needsUpdate = true;
    const u = {};
    const set = values => {
      for (const [k, value] of Object.entries(values)) u[k] = { value };
    };
    const heights = (scale, offset) => {
      const data = Float32Array.from({length: 256 ** 2}, (_, i) => {
        const x = ((i % 256 + 0.5) / 256 - offset) * 128 * scale;
        const z = ((Math.floor(i / 256) + 0.5) / 256 - offset) * 128 * scale;
        return 3 + Math.max(0, Math.min(32, (65 - z + Math.sin(x * 0.54) * 1.2 + Math.sin(x * 1.65) * 0.6) * 2.5));
      });
      const texture = new T.DataTexture(data, 256, 256, T.RedFormat, T.FloatType);
      texture.needsUpdate = true;
      return texture;
    };
    const fine = heights(1, 0);
    set({ uElev: null, uElevSoft: null, uNoise: noise, uShadowMap: depth, uMoonTex: null, uGround: null, uRefl: null, uWaterT: null,
      uImgT: null, uPImgT: null, uThinD: 300, uFade: 1, uFadeR: [1500, 2000],
      uExag: 1, uSun: new T.Vector3(0.8, 0.4, 0.4).normalize(), uSunColor: [0.95, 0.89, 0.8],
      uAmbient: [0.44, 0.5, 0.56], uFogNear: 1000, uFogFar: 5000, uRain: 0.4, uPixelAngle: 0.001 });
    // Hold the mesh still to isolate lighting and move one pixel per frame.
    const cliff = new T.Mesh(new T.PlaneGeometry(128, 128), new T.RawShaderMaterial({
      glslVersion: T.GLSL3, uniforms: u, fragmentShader: DRY_FS_OPEN,
      vertexShader: `precision highp float;
        in vec2 uv;
        uniform mat4 projectionMatrix, modelViewMatrix;
        out vec2 vUV;
        out vec3 vPos;
        out float vH;
        void main() {
          vUV = uv;
          vH = 3. + (65. - uv.y * 128.) * 2.5;
          vPos = vec3(128. * uv.x, vH, 128. * uv.y);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(vPos, 1.);
        }`, side: T.DoubleSide,
    }));
    cliff.frustumCulled = false;
    scene.add(cliff);
    const forest = new T.Group();
    scene.add(forest);
    for (const [i, shape] of shapes().entries()) {
      const g = new T.InstancedBufferGeometry().copy(shape);
      g.setDrawRange(0, shape.userData.fullIndices);
      g.instanceCount = 7;
      const attr = (name, size, fn) => g.setAttribute(name, new T.InstancedBufferAttribute(
        new Float32Array(Array.from({ length: g.instanceCount }, (_, j) => fn(j)).flat()), size));
      attr('aInst', 4, j => [35 + j * 10 + 4 * i, 3, 70 + i * 8, 6 + (j * 7 + i * 3) % 8]);
      attr('aShape', 3, j => [Math.cos(j), Math.sin(j), 0.85]);
      attr('aTint', 3, j => [0.13 + j % 4 * 0.017, 0.23 + j % 3 * 0.019, 0.09]);
      attr('aRank', 1, () => [0.12]);
      const mesh = new T.Mesh(g, new T.RawShaderMaterial({
        glslVersion: T.GLSL3, uniforms: u, vertexShader: TREE_VS, fragmentShader: TREE_FS,
      }));
      mesh.frustumCulled = false;
      forest.add(mesh);
    }
    const gl = r.getContext(), images = {}, results = [];
    for (const scale of [2, 4]) {
      const coarse = heights(scale, 0.5);
      const rect = [0.5, 0.5, 1 / scale];
      set({ uParT: coarse, uParR: rect, uFrom: +(scale === 4), uFromA: [0, 0, 0.5],
        uFromT: coarse, uFromR: [0.5, 0.5, 0.5] });
      const draw = (i, parent, appear, trees) => {
        cam.position.set(64 + 0.1 * i, 20, 150);
        set({ uEye: cam.position, uElevT: parent ? coarse : fine, uElevR: parent ? rect : [0, 0, 1],
          uCell: parent ? [scale / 2, scale / 2] : [0.5, 0.5], uAppear: appear, uFade: i / 60 });
        forest.visible = trees;
        r.render(scene, cam);
        const data = new Uint8Array(W * H * 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, data);
        if (gl.getError()) throw Error('GL error');
        return data;
      };
      const diff = (a, b, shift = 0) => {
        let sum = 0;
        for (let y = 0; y < H; y++) for (let x = 0; x < W - shift; x++) {
          const p = 4 * (y * W + x);
          sum += (a[p + 1 + 4 * shift] - b[p + 1]) ** 2;
        }
        return Math.sqrt(sum / ((W - shift) * H));
      };
      const parent = draw(0, true, 0, false);
      const snap = diff(parent, draw(0, false, 0, false));
      let prev = draw(0, false, 1, false);
      const first = diff(parent, prev);
      let peak = 0;
      for (let i = 1; i <= 60; i++) {
        const t = Math.max(0, 1 - i / 36);
        const frame = draw(i, false, t * t * (3 - 2 * t), false);
        peak = Math.max(peak, diff(prev, frame, 1));
        prev = frame;
        if (scale === 4) {
          draw(i, false, t * t * (3 - 2 * t), true);
          images[i] = r.domElement.toDataURL().split(',')[1];
        }
      }
      results.push({ scale, snap, first, peak });
    }
    return { images, results };
  });
  assert.deepEqual(errors, []);
  console.table(report.results);
  for (const { snap, first, peak } of report.results) {
    assert.ok(snap > 5 && first < 0.1 && peak < snap / 4, 'Cliff lighting jumps during arrival');
  }
  for (const [i, png] of Object.entries(report.images)) await writeFile(dir + '/' + i.padStart(2, '0') + '.png', Buffer.from(png, 'base64'));
} finally { await browser.close(); await server.close(); }
