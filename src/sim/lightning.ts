import * as THREE from 'three';

type Cell = { x: number; z: number; strength: number };

// A short ribbon per segment. Widen in view space to keep the core visible
// from across the bay, with a soft halo in the same draw call.
function boltMesh() {
  const geometry = new THREE.BufferGeometry();
  for (const name of ['position', 'direction']) {
    geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(36 * 6 * 3), 3));
  }
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide, uniforms: { power: { value: 0 } },
    vertexShader: `
      attribute vec3 direction;
      varying float edge;
      void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.);
        vec2 d = (modelViewMatrix * vec4(direction, 0.)).xy;
        int i = gl_VertexID % 6;
        edge = (i == 0 || i == 2 || i == 3) ? -1. : 1.;
        p.xy += vec2(-d.y, d.x) / max(length(d), 0.001) * edge * (5. + abs(p.z) * 0.003);
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: `
      uniform float power;
      varying float edge;
      void main() {
        float core = 1. - smoothstep(0.07, 0.25, abs(edge));
        float halo = 1. - abs(edge);
        gl_FragColor = vec4(vec3(0.78, 0.85, 1.), power * (core + 0.3 * halo * halo));
      }`,
  });
  material.forceSinglePass = true;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.visible = mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  return mesh;
}

function shapeBolt(g: THREE.BufferGeometry, height: number) {
  const pos = g.getAttribute('position'), dir = g.getAttribute('direction');
  let k = 0;
  function path(start: THREE.Vector3, steps: number, drift: number) {
    let a = start;
    for (let i = 0; i < steps; i++) {
      const b = new THREE.Vector3(a.x + drift + Math.random() * 100 - 50,
        start.y - (i + 1) * height / 20, a.z + Math.random() * 100 - 50);
      for (const v of [a, a, b, b, a, b]) {
        pos.setXYZ(k, v.x, v.y, v.z);
        dir.setXYZ(k++, b.x - a.x, b.y - a.y, b.z - a.z);
      }
      if (steps === 20 && (i === 4 || i === 9)) path(b, 8, i === 4 ? 50 : -50);
      a = b;
    }
  }
  path(new THREE.Vector3(0, height, 0), 20, Math.random() * 20 - 10);
  pos.needsUpdate = dir.needsUpdate = true;
}

/** Wall-clock timing keeps the flash ceiling independent of simulation speed. */
export class Lightning {
  readonly mesh = boltMesh();
  readonly pulse = new THREE.Vector3();
  private reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)');
  private next = 0;
  private start = -Infinity;
  private peak = 0;
  private bolt = false;

  update(nowMs: number, cells: readonly Cell[], baseY: number, night: number, enabled = true) {
    this.mesh.visible = false;
    this.pulse.z = 0;
    if (!enabled || this.reduced && this.reduced.matches || !cells.length) {
      this.start = -Infinity;
      return;
    }
    if (nowMs >= this.next) {
      let total = 0, strongest = 0;
      for (const cell of cells) {
        total += cell.strength;
        strongest = Math.max(strongest, cell.strength);
      }
      if (total <= 0) return;
      // One shared cooldown across cells, even when jumping between forecasts.
      this.next = nowMs + 4000 + Math.random() * 7000 / Math.max(0.15, strongest);
      let draw = Math.random() * total;
      for (const cell of cells) {
        draw -= cell.strength;
        if (draw >= 0) continue;
        this.start = nowMs;
        this.pulse.set(cell.x, cell.z, 0);
        this.peak = (0.10 + 0.22 * night) * (0.6 + 0.4 * cell.strength);
        this.bolt = Math.random() < 0.3;
        if (this.bolt) {
          this.mesh.position.set(cell.x, 0, cell.z);
          shapeBolt(this.mesh.geometry, baseY);
        }
        break;
      }
    }
    const age = nowMs - this.start;
    if (age >= 480) return;
    const envelope = Math.min(1, age / 65) * (1 - THREE.MathUtils.smoothstep(age, 65, 480));
    this.pulse.z = this.peak * envelope;
    this.mesh.visible = this.bolt && age < 240;
    this.mesh.material.uniforms.power.value = 1.6 * this.pulse.z;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
