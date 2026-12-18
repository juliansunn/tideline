// Daylight subset of shaders.ts COMMON and SKY_FS. Same wave noise lattice,
// wind, light and view as the GL reference. No moon, shadows or planar mirror.
@group(0) @binding(0) var<uniform> view: vec4f; // dimensions, time, yaw offset
@group(0) @binding(1) var noise: texture_2d<f32>;
@group(0) @binding(3) var repeatSampler: sampler;
@group(0) @binding(2) var shelf: texture_2d<f32>;

fn corners(p: vec2f) -> vec4f {
  return textureLoad(noise, vec2i(floor(p)) & (vec2i(textureDimensions(noise)) - 1), 0);
}
fn vnoise(p: vec2f) -> f32 {
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let c = corners(p);
  return mix(mix(c.x, c.y, u.x), mix(c.z, c.w, u.x), u.y);
}
fn slope(p: vec2f) -> vec2f {
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let c = corners(p);
  return 6.0 * f * (1.0 - f) * vec2f(mix(c.y-c.x, c.w-c.z, u.y), mix(c.z-c.x, c.w-c.y, u.x));
}
fn fbm(p: vec2f) -> f32 {
  var q = p;
  var s = 0.0;
  var a = 0.5;
  for (var i = 0; i < 4; i++) {
    s += a * vnoise(q);
    q = q * 2.03 + 17.1;
    a *= 0.5;
  }
  return s;
}

fn skyColor(r: vec3f) -> vec3f {
  let y = max(r.y, 0.0);
  let s = max(dot(r, uSun), 0.0);
  let glow = (uSunColor + vec3f(0.12, 0.06, 0)) * (pow(s, 6.0)*0.3 + pow(s, 64.0)*0.45) * (1.0 - 0.7*uCloud);
  var c = mix(uHorizon, uZenith, pow(y, 0.5)) + glow;
  if (y > 0.01 && uCloud >= 0.02) {
    let p = r.xz / (y + 0.08) * 1.6 + uWind * view.z * 0.004;
    let n = fbm(p)*0.75 + fbm(p*3.1 + 7.0)*0.25;
    let cover = mix(0.72, 0.28, uCloud);
    let cl = smoothstep(cover, cover + 0.18, n) * smoothstep(0.01, 0.15, y);
    let lit = mix(uHorizon*0.9, uSunColor*0.9 + uAmbient*0.6, 0.55);
    c = mix(c, mix(uAmbient*0.75, lit, 0.55 + 0.45*pow(s, 4.0))*0.88, cl*0.92);
  }
  return c;
}

fn rippleNormal(xz: vec2f, foot: f32) -> vec3f {
  let w = min(length(uWind), 15.0);
  let q = xz * 0.004 + view.z * vec2f(0.01, 0.006);
  let b = (0.02 + 0.004*w) * (1.0 - smoothstep(6.0, 130.0, foot));
  var g = (vec2f(vnoise(q), vnoise(q + 9.1)) - 0.5) * b;
  let a = (0.02 + 0.01*w) * (1.0 - smoothstep(0.6, 2.5, foot));
  if (a > 0.0) {
    let drift = uWind * 0.03 + vec2f(0.12, 0.08);
    let p1 = xz*0.11 - drift*view.z*0.9;
    let p2 = xz*0.29 - drift.yx*vec2f(1, -1)*view.z*1.3;
    g += (slope(p1)*0.62 + 0.5*slope(p2)*0.62)*a;
  }
  return normalize(vec3f(g.x, 1.0, g.y));
}
fn glint(n: vec3f, V: vec3f, s2: f32) -> f32 {
  if (dot(n, uSun) <= 0.0) { return 0.0; }
  let H = normalize(uSun + V);
  let nh = max(dot(n, H), 1e-3);
  let nh2 = nh*nh;
  let D = exp((nh2-1.0)/(nh2*s2)) / (3.14159*s2*nh2*nh2);
  let F = 0.02 + 0.98*pow(1.0 - max(dot(V, H), 0.0), 5.0);
  return min(D*F/(4.0*max(dot(n, V), 0.05)), 200.0);
}
fn aerialOcean(pos: vec3f, V: vec3f, eye: vec3f, shallows: f32) -> vec3f {
  let v = eye - pos;
  let d = length(v);
  let foot = d*(1.0/view.y)/max(abs(v.y)/d, 0.04);
  let p = pos.xz * 0.00013;
  let turn = mat2x2f(0.8, 0.6, -0.6, 0.8);
  let warp = vec2f(vnoise(p), vnoise(p + 14.7)) - 0.5;
  let basin = vnoise(turn*p*0.21 + warp*0.35);
  let q = turn*p + warp*1.35;
  let tint = vnoise(q*vec2f(1.6, 3.2));
  var flow = 0.0;
  if (foot < 380.0) {
    let wind = normalize(uWind);
    let along = mat2x2f(wind.x, -wind.y, wind.y, wind.x) * (p + warp*0.55);
    flow = (vnoise(along*vec2f(3.5, 15.0) - vec2f(view.z*0.003, 0)) - 0.5)
      * (1.0 - smoothstep(90.0, 380.0, foot));
  }
  let scatter = clamp(0.55*basin + 0.45*tint + 0.2*flow, 0.0, 1.0);
  var body = mix(vec3f(0.007, 0.047, 0.112), vec3f(0.016, 0.145, 0.19), scatter);
  body = mix(body, vec3f(0.035, 0.31, 0.34), shallows*(0.65 + 0.35*tint));
  body *= uAmbient*1.1 + uSunColor*0.48;
  var n = vec3f(0, 1, 0);
  if (foot < 160.0) { n = rippleNormal(pos.xz, foot); }
  let s2 = mix(0.001, 0.003 + 0.00512*length(uWind), smoothstep(0.3, 6.0, foot)) * (1.0 + flow*0.36);
  let fres = 0.02 + 0.98*pow(1.0 - max(dot(n, V), 0.0), 5.0);
  let col = mix(body, skyColor(reflect(-V, n)), fres);
  var g = glint(n, V, s2);
  if (g > 0.01 && foot > 0.3 && foot < 36.0) {
    let drift = vec2f(0.9, -0.7)*view.z;
    let r = turn*pos.xz;
    let fine = vnoise(r/9.0 + drift);
    let broad = vnoise(mat2x2f(0.6, 0.8, -0.8, 0.6)*r/45.0 - drift*0.28);
    let sp = mix(fine, broad, smoothstep(1.5, 5.0, foot));
    g *= 1.0 + (sp - 0.5)*0.85*smoothstep(0.3, 3.0, foot)*(1.0 - smoothstep(8.0, 36.0, foot));
  }
  return col + uSunColor*g*(1.0 - 0.85*uCloud);
}

@fragment fn coast(@builtin(position) xy: vec4f) -> @location(0) vec4f {
  let uv = (xy.xy - view.xy*0.5)/view.y;
  let ray = vec3f(uv + vec2f(view.w, -0.08), -1.0);
  let dir = normalize(ray);
  let eye = vec3f(view.z*6.0, 13, 0);
  if (dir.y < 0.0) {
    let p = eye - ray*(eye.y/ray.y);
    let shallows = textureSampleLevel(shelf, repeatSampler, p.xz/256.0, 0).r;
    return vec4f(aerialOcean(p, -dir, eye, shallows), 1);
  }
  var c = skyColor(dir);
  let x = length(dir - uSun)/0.0052;
  if (x < 1.0) {
    let limb = 0.5 + 0.5*sqrt(1.0 - x*x);
    c += (uSunColor + vec3f(0.12, 0.06, 0))*28.0*limb*(1.0 - smoothstep(0.8, 1.0, x))*(1.0 - uCloud);
  }
  return vec4f(c, 1);
}
