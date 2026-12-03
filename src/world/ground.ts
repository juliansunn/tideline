// Ground detail for close-ups: multi-scale noise modulates the aerial
// imagery so the ground keeps texture below the photo's ~1 m pixels. The
// noise runs in an Earth-fixed frame relative to an origin near the camera,
// fed per tile in double precision, so it is continuous across terrain tiles.
import * as THREE from 'three';

const PATCHED = Symbol('ground');
export const groundOrigin = new THREE.Vector3(); // ECEF, snapped near the camera

const NOISE = /* glsl */ `
  uniform vec3 uTileOffset;
  varying vec3 vGround;
  float gHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float gNoise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(gHash(i), gHash(i + vec3(1, 0, 0)), f.x), mix(gHash(i + vec3(0, 1, 0)), gHash(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(gHash(i + vec3(0, 0, 1)), gHash(i + vec3(1, 0, 1)), f.x), mix(gHash(i + vec3(0, 1, 1)), gHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
`;

/** Add ground detail to a terrain tile's material (once) and keep its offset current. */
export function patchGround(mesh: THREE.Mesh) {
  if (!(mesh.material instanceof THREE.MeshLambertMaterial) || (mesh as unknown as Record<symbol, boolean>)[PATCHED]) return;
  const mat = mesh.material as THREE.MeshLambertMaterial & { [PATCHED]?: { value: THREE.Vector3 } };
  (mesh as unknown as Record<symbol, boolean>)[PATCHED] = true;
  let u = mat[PATCHED];
  if (!u) {
    u = mat[PATCHED] = { value: new THREE.Vector3() };
    const prev = mat.onBeforeCompile;
    const uniform = u;
    mat.onBeforeCompile = (s, r) => {
      prev?.call(mat, s, r);
      s.uniforms.uTileOffset = uniform;
      s.vertexShader = s.vertexShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uTileOffset;\nvarying vec3 vGround;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = transformed + uTileOffset;');
      s.fragmentShader = s.fragmentShader
        .replace('#include <common>', '#include <common>\n' + NOISE)
        .replace('#include <lights_lambert_fragment>', `
          {
            float dist = length(vViewPosition);
            float amp = 1.0 - smoothstep(250.0, 1400.0, dist);
            if (amp > 0.0) {
              float n = 0.5 * gNoise(vGround * 2.7) + 0.3 * gNoise(vGround * 0.7) + 0.2 * gNoise(vGround * 0.18);
              float fine = gNoise(vGround * 9.0);
              float k = 1.0 + amp * ((n - 0.5) * 0.42 + (fine - 0.5) * 0.18 * (1.0 - smoothstep(40.0, 200.0, dist)));
              diffuseColor.rgb *= k;
            }
          }
          #include <lights_lambert_fragment>`);
    };
    const prevKey = mat.customProgramCacheKey.bind(mat);
    mat.customProgramCacheKey = () => prevKey() + '|ground';
    mat.needsUpdate = true;
  }
  const uniform = u;
  const t = new THREE.Vector3();
  mesh.onBeforeRender = () => {
    // Tile origin in the tiles' ECEF frame, minus the shared origin (doubles on the CPU).
    t.setFromMatrixPosition(mesh.matrix);
    let o: THREE.Object3D | null = mesh.parent;
    while (o && !(o as unknown as { isTilesGroup?: boolean }).isTilesGroup && o.parent) {
      t.applyMatrix4(o.matrix);
      o = o.parent;
    }
    uniform.value.copy(t).sub(groundOrigin);
  };
}
