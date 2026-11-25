// GLSL ES 3.0 for the terrain and water. Three.js adds the #version line
// (RawShaderMaterial + GLSL3), so these start at the precision block.
//
// World space: x east (m), y up (m, vertically exaggerated), z south (m).
// Grid row 0 is the north edge, so z = v * extentY.

const COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uElev;
uniform ivec2 uSize;
uniform vec2 uExtent;
uniform float uExag;
float elevAt(ivec2 p) { return texelFetch(uElev, clamp(p, ivec2(0), uSize - 1), 0).r; }
float elevSmooth(vec2 uv) {
  vec2 f = uv * vec2(uSize - 1);
  ivec2 i = ivec2(floor(f));
  vec2 t = fract(f);
  return mix(mix(elevAt(i), elevAt(i + ivec2(1, 0)), t.x),
             mix(elevAt(i + ivec2(0, 1)), elevAt(i + ivec2(1, 1)), t.x), t.y);
}
`;

export const TERRAIN_VS = /* glsl */ `${COMMON}
in vec2 aUV;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
out vec2 vUV;
out vec3 vPos;
void main() {
  float e = elevAt(ivec2(round(aUV * vec2(uSize - 1))));
  vec3 pos = vec3(aUV.x * uExtent.x, e * uExag, aUV.y * uExtent.y);
  vUV = aUV;
  vPos = pos;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}`;

export const TERRAIN_FS = /* glsl */ `${COMMON}
in vec2 vUV;
in vec3 vPos;
uniform sampler2D uMask;
uniform sampler2D uImagery;
uniform bool uUseImagery;
uniform bool uShowIntertidal;
uniform bool uShowSwash;
uniform float uLevel;
uniform float uRunup;
uniform float uMhhw;
uniform float uTime;
uniform float uSwashReach;
uniform vec3 uFogColor;
uniform vec3 uEye;
out highp vec4 fragColor;

vec3 ramp(float e) {
  if (e < 0.0) return mix(vec3(0.42, 0.40, 0.33), vec3(0.18, 0.22, 0.24), clamp(-e / 15.0, 0.0, 1.0));
  if (e < 2.5) return vec3(0.80, 0.73, 0.57);
  if (e < 8.0) return mix(vec3(0.62, 0.62, 0.46), vec3(0.42, 0.50, 0.34), (e - 2.5) / 5.5);
  return mix(vec3(0.42, 0.50, 0.34), vec3(0.50, 0.47, 0.40), clamp((e - 8.0) / 60.0, 0.0, 1.0));
}

void main() {
  float e = elevSmooth(vUV);
  ivec2 i = ivec2(round(vUV * vec2(uSize - 1)));
  vec2 cell = uExtent / vec2(uSize - 1);
  float dx = (elevAt(i + ivec2(1, 0)) - elevAt(i - ivec2(1, 0))) * uExag / (2.0 * cell.x);
  float dz = (elevAt(i + ivec2(0, 1)) - elevAt(i - ivec2(0, 1))) * uExag / (2.0 * cell.y);
  vec3 n = normalize(vec3(-dx, 1.0, -dz));
  vec3 light = normalize(vec3(-0.45, 0.75, -0.5)); // afternoon sun from the south-west
  float lambert = max(dot(n, light), 0.0);

  vec3 col;
  if (uUseImagery) {
    col = texture(uImagery, vUV).rgb * (0.78 + 0.32 * lambert);
  } else {
    col = ramp(e) * (0.45 + 0.65 * lambert);
  }

  vec2 m = texture(uMask, vUV).rg;
  // Ground the sea cannot reach but that sits below the water: a pond or low lot.
  if (m.r < 0.5 && e < uLevel) col = mix(col, vec3(0.36, 0.42, 0.52), 0.45);
  // Exposed intertidal zone: dry now, but under water at mean higher high water.
  if (uShowIntertidal && m.r < 0.5 && e < uMhhw && e >= uLevel) {
    float stripe = step(0.55, fract((vPos.x - vPos.z) / 14.0));
    col = mix(col, vec3(0.96, 0.62, 0.30), 0.30 + 0.18 * stripe);
  }
  // Wave swash: foam washing up and back toward the runup limit.
  if (uShowSwash && m.g > 0.05 && uRunup > 0.0) {
    float rel = (e - uLevel) / uRunup;
    float edge = smoothstep(uSwashReach + 0.04, uSwashReach - 0.06, rel);
    float lace = 0.55 + 0.45 * sin(vPos.x * 0.31 + uTime * 1.9) * sin(vPos.z * 0.27 - uTime * 1.4);
    col = mix(col, vec3(0.94, 0.97, 0.98), edge * m.g * (0.45 + 0.45 * lace));
    col = mix(col, col * 0.82, (1.0 - edge) * m.g * 0.5); // wet sand left behind
  }
  float dist = length(vPos - uEye);
  float fog = smoothstep(9000.0, 30000.0, dist);
  fragColor = vec4(mix(col, uFogColor, fog), 1.0);
}`;

export const WATER_VS = /* glsl */ `${COMMON}
in vec2 aUV;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
uniform float uLevel;
out vec2 vUV;
out vec3 vPos;
void main() {
  vec3 pos = vec3(aUV.x * uExtent.x, uLevel * uExag, aUV.y * uExtent.y);
  vUV = aUV;
  vPos = pos;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}`;

export const WATER_FS = /* glsl */ `${COMMON}
in vec2 vUV;
in vec3 vPos;
uniform sampler2D uMask;
uniform float uLevel;
uniform float uTime;
uniform vec3 uEye;
uniform vec3 uFogColor;
out highp vec4 fragColor;
void main() {
  float m = texture(uMask, vUV).r;
  if (m < 0.5) discard;
  float depth = max(uLevel - elevSmooth(vUV), 0.0);
  vec3 shallow = vec3(0.30, 0.70, 0.70);
  vec3 deep = vec3(0.03, 0.15, 0.26);
  vec3 col = mix(shallow, deep, smoothstep(0.0, 9.0, depth));
  float ripple = sin(vPos.x * 0.07 + uTime * 0.8) * sin(vPos.z * 0.09 - uTime * 0.6)
               + 0.5 * sin(vPos.x * 0.21 - vPos.z * 0.17 + uTime * 1.7);
  vec3 view = normalize(uEye - vPos);
  float fresnel = pow(1.0 - max(view.y, 0.0), 3.0);
  col += 0.035 * ripple + fresnel * vec3(0.20, 0.26, 0.30);
  float foam = 1.0 - smoothstep(0.0, 0.10, depth);
  col = mix(col, vec3(0.93, 0.96, 0.97), foam * 0.75);
  float alpha = mix(0.50, 0.93, smoothstep(0.0, 3.5, depth));
  alpha = max(alpha, foam * 0.85);
  float fog = smoothstep(9000.0, 30000.0, length(vPos - uEye));
  fragColor = vec4(mix(col, uFogColor, fog), alpha);
}`;
