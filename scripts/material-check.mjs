// Exercise the actual building shaders against a small, fixed block of town.
// node scripts/material-check.mjs /tmp/town.png
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const server = await createServer({
  configFile: false, cacheDir: 'node_modules/.vite-material',
  server: { host: '127.0.0.1', port: 5192, strictPort: true, hmr: false },
  plugins: [{
    name: 'expose-building-shaders',
    transform(code, id) {
      if (id.endsWith('/src/sim/detail.ts')) return code + '\nexport { BUILDING_VS, BUILDING_FS, THREE };';
    },
  }],
});
try {
  await server.listen();
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    const errors = [];
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.route('**/fixture.html', r => r.fulfill({ contentType: 'text/html', body: '<body style="margin:0"><link rel="icon" href="data:,">' }));
    await page.addInitScript(() => { window.process = { env: { TL_BUILD: 'material-check', NODE_ENV: 'test' } }; });
    await page.goto(new URL('/fixture.html', server.resolvedUrls.local[0]).href);
    const stats = await page.evaluate(async () => {
      const { BUILDING_VS, BUILDING_FS, THREE: T } = await import('/src/sim/detail.ts');
      const { SKY_VS, SKY_FS } = await import('/src/sim/shaders.ts');
      const { CLEAR, skyState } = await import('/src/sim/sky.ts');
      const r = new T.WebGLRenderer({ preserveDrawingBuffer: true, antialias: true });
      r.setSize(1200, 760);
      r.setScissorTest(true);
      document.body.append(r.domElement);
      const scene = new T.Scene();
      const cam = new T.PerspectiveCamera(50, 600 / 380, 0.2, 1000);
      const depth = new T.DepthTexture(1, 1);
      depth.compareFunction = T.LessEqualCompare;
      depth.needsUpdate = true;
      const uniforms = { uMoonTex: { value: null }, uGround: { value: null }, uShadowMap: { value: depth }, uRoofTex: { value: null } };
      const mat = (vertexShader, fragmentShader) => new T.RawShaderMaterial({
        glslVersion: T.GLSL3, vertexShader, fragmentShader, uniforms, side: T.DoubleSide,
      });
      const sky = new T.PlaneGeometry(2, 2);
      sky.setAttribute('aUV', sky.attributes.uv);
      const backdrop = new T.Mesh(sky, mat(SKY_VS, SKY_FS));
      backdrop.frustumCulled = false;
      scene.add(backdrop);
      const building = mat(BUILDING_VS, BUILDING_FS);
      function block(x, z, w, d, h, color, windows = true, kind = 0, surface = 0) {
        const geo = new T.BoxGeometry(w, h, d).translate(x, h / 2, z);
        const { position: pos, normal, uv } = geo.attributes;
        const attribute = (name, size, fn) => geo.setAttribute(name,
          new T.Float32BufferAttribute(Array.from({ length: pos.count }, (_, i) => fn(i)).flat(), size));
        attribute('aStyle', 4, () => [kind, surface, 36, 0]);
        attribute('aGround', 1, () => [0]);
        attribute('aAnchor', 2, () => [x - w / 2, z - d / 2]);
        attribute('aSize', 1, () => [w]);
        attribute('aRoofUv', 2, () => [-1, -1]);
        attribute('color', 3, i => new T.Color(normal.getY(i) ? '#8e8b86' : color).toArray());
        attribute('facade', 2, i => windows && !normal.getY(i) ?
          [uv.getX(i) * (normal.getX(i) ? d : w), pos.getY(i)] : [-1, -1]);
        scene.add(new T.Mesh(geo, building));
      }
      const walls = ['#d9d2c5', '#c9bda8', '#b9c0c4', '#d8d4cc', '#c8cfc4'];
      for (let j = 0; j < 5; j++) for (let i = -4; i <= 4; i++) {
        const k = i + 4 + 7 * j, x = i * 31, z = -j * 29;
        const kind = k % 6;
        const h = 3.6 * (kind === 0 || kind === 4 ? 2 : 3 + k * 7 % 9);
        block(x, z, 22.4, 16, h, walls[k % walls.length], true, kind, k % 8);
        block(x + 3, z - 2, 4, 6, h + 1.6, '#a89f94', false);
      }
      block(0, 0, 400, 400, 0.05, '#888888', false);
      const gl = r.getContext();
      function frame(i, alt, az, y, rain, cloud) {
        const s = skyState({ alt, az }, { alt: -30, az: 70 }, 0.35, { ...CLEAR, cloud, rainMm: rain });
        cam.position.set(19, y, 40);
        cam.lookAt(0, y > 30 ? 14 : 6, 0);
        cam.updateMatrixWorld();
        const values = {
          uEye: cam.position, uSun: s.key, uSunColor: s.keyColor, uSunDisc: s.sunDir,
          uAmbient: s.ambient, uGlow: s.glow, uFogColor: s.horizon, uFogNear: s.fogNear,
          uHaze: [1, s.rayleigh, s.marine, s.mieGlow],
          uFogFar: s.fogFar, uCloud: cloud, uNight: s.night, uRain: s.rain, uLit: 0.56,
          uZenith: s.zenith, uHorizon: s.horizon, uMoonDir: s.moonDir, uDeckOn: 1,
          uInvViewProj: cam.matrixWorld.clone().multiply(cam.projectionMatrixInverse),
          uFade: 1, uFadeR: [1500, 2000], uQ: [1, 1], uPixelAngle: 0.0024, uExag: 1,
        };
        for (const [key, value] of Object.entries(values)) uniforms[key] = { value };
        const x = (i % 2) * 600, bottom = i < 2 ? 380 : 0;
        r.setViewport(x, bottom, 600, 380);
        r.setScissor(x, bottom, 600, 380);
        r.render(scene, cam);
        const buf = new Uint8Array(600 * 380 * 4);
        gl.readPixels(x, bottom, 600, 380, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        return buf.reduce((sum, v, j) => sum + (j % 4 === 3 ? 0 : v), 0);
      }
      const sums = [frame(0, 43, 200, 4, 0, 0.1), frame(1, 7, 205, 14, 0, 0.15),
        frame(2, 45, 180, 41, 6, 0.9), frame(3, -18, 115, 19, 0, 0.05)];
      // Re-render the identical view with all facades set to plain houses.
      // Comparing the same pixels catches a missing attribute or ignored style.
      const styles = [];
      for (const mesh of scene.children) {
        const attr = mesh.geometry.getAttribute('aStyle');
        if (!attr) continue;
        styles.push([attr, attr.array.slice()]);
        for (let i = 0; i < attr.count; i++) attr.setXY(i, 0, 0);
        attr.needsUpdate = true;
      }
      const plain = frame(0, 43, 200, 4, 0, 0.1);
      for (const [attr, data] of styles) {
        attr.array.set(data);
        attr.needsUpdate = true;
      }
      frame(0, 43, 200, 4, 0, 0.1);
      return { sums, plain, error: gl.getError() };
    });
    assert.deepEqual(errors, []);
    assert.equal(stats.error, 0);
    assert.notEqual(stats.sums[0], stats.plain);
    assert.ok(stats.sums.every(v => v > 0) && stats.sums[0] > stats.sums[3]);
    console.log(stats);
    await page.screenshot({ path: process.argv[2] ?? '/tmp/town.png' });
  } finally { await browser.close(); }
} finally { await server.close(); }
