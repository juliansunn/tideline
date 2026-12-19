import { readFile } from 'node:fs/promises';
import { NOISE_N } from '../src/sim/noiseLattice.ts';

// Compare against the previous shaders.ts without rebuilding or reloading the scene.
export async function compareWater(page, filename) {
  // Expand the water templates from the old file, including its COMMON
  // helpers. Reuse the running build's uniforms and noise texture.
  const source = await readFile(filename, 'utf8');
  function shader(key) {
    const body = source.split('const ' + key + ' = /* glsl */ `')[1]?.split('`')[0];
    if (!body) throw new Error('Unknown shader template: ' + key);
    return body.replace(/\$\{([^}]+)\}/g, (_, expr) =>
      expr === 'NOISE_N - 1' ? String(NOISE_N - 1) : shader(expr));
  }
  const previous = { vertexShader: shader('WATER_VS'), fragmentShader: shader('WATER_FS') };
  return page.evaluate(async previous => {
    const s = window.__tideline.scene, mesh = s.meshes.water;
    const original = mesh.material, results = [];
    const old = Object.assign(original.clone(), previous, { uniforms: original.uniforms });
    const mats = [old, original];
    try {
      for (const version of [0, 1, 1, 0]) {
        mesh.material = mats[version];
        for (let i = 0; i < 15; i++) await new Promise(requestAnimationFrame);
        const start = performance.now();
        let t = start;
        const frames = [];
        for (let i = 0; i < 80; i++) {
          await new Promise(requestAnimationFrame);
          const now = performance.now();
          frames.push(now - t);
          t = now;
        }
        frames.sort((a,b) => a-b);
        results.push({ version, fps: +(frames.length * 1000 / (t - start)).toFixed(1),
          median: +frames[40].toFixed(1), p95: +frames[75].toFixed(1), max: +frames.at(-1).toFixed(1) });
      }
      // Draw both versions synchronously before the clock, camera or
      // streamed data can change. Compare the final display bytes.
      const r = s.renderer, gl = r.getContext();
      const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
      const pixels = mat => {
        mesh.material = mat;
        s.post?.begin();
        r.render(s.scene, s.viewCamera);
        s.post?.end();
        const bytes = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        return bytes;
      };
      const [a,b] = mats.map(pixels);
      let changed = 0, max = 0, overTwo = 0;
      for (let i = 0; i < a.length; i += 4) {
        const delta = Math.max(Math.abs(a[i]-b[i]), Math.abs(a[i+1]-b[i+1]), Math.abs(a[i+2]-b[i+2]));
        if (delta) changed++;
        if (delta > 2) overTwo++;
        max = Math.max(max, delta);
      }
      if (![a, b].every(bytes => bytes.some((v,i) => i % 4 !== 3 && v))) throw new Error('Empty readback');
      return { results, pixels: width * height, changed, overTwo, max };
    } finally {
      mesh.material = original;
      old.dispose();
    }
  }, previous);
}
