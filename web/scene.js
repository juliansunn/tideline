// WebGL2 terrain + water renderer with an orbit camera. No libraries.
//
// World space: x east (m), y up (m, vertically exaggerated), z south (m).
// Grid row 0 is the north edge, so z = v * extentY.

const COMMON = /* glsl */ `#version 300 es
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

const TERRAIN_VS = `${COMMON}
in vec2 aUV;
uniform mat4 uViewProj;
out vec2 vUV;
out vec3 vPos;
void main() {
  float e = elevAt(ivec2(round(aUV * vec2(uSize - 1))));
  vec3 pos = vec3(aUV.x * uExtent.x, e * uExag, aUV.y * uExtent.y);
  vUV = aUV;
  vPos = pos;
  gl_Position = uViewProj * vec4(pos, 1.0);
}`;

const TERRAIN_FS = `${COMMON}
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
out vec4 fragColor;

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

const WATER_VS = `${COMMON}
in vec2 aUV;
uniform mat4 uViewProj;
uniform float uLevel;
out vec2 vUV;
out vec3 vPos;
void main() {
  vec3 pos = vec3(aUV.x * uExtent.x, uLevel * uExag, aUV.y * uExtent.y);
  vUV = aUV;
  vPos = pos;
  gl_Position = uViewProj * vec4(pos, 1.0);
}`;

const WATER_FS = `${COMMON}
in vec2 vUV;
in vec3 vPos;
uniform sampler2D uMask;
uniform float uLevel;
uniform float uTime;
uniform vec3 uEye;
uniform vec3 uFogColor;
out vec4 fragColor;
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

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
  return sh;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aUV');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const uniforms = {};
  const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let k = 0; k < count; k++) {
    const name = gl.getActiveUniform(p, k).name;
    uniforms[name] = gl.getUniformLocation(p, name);
  }
  return { p, u: uniforms };
}

// --- small matrix kit (column-major, like WebGL) ---
const mat4 = {
  perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    const nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  },
  lookAt(eye, target, up) {
    let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    let len = Math.hypot(zx, zy, zz);
    zx /= len; zy /= len; zz /= len;
    let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz);
    xx /= len; xy /= len; xz /= len;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1,
    ]);
  },
  multiply(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++)
      for (let r = 0; r < 4; r++)
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return o;
  },
  invert(m) {
    const inv = new Float32Array(16);
    const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
    const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return null;
    const d = 1 / det;
    inv[0] = (a11 * b11 - a12 * b10 + a13 * b09) * d;
    inv[1] = (a02 * b10 - a01 * b11 - a03 * b09) * d;
    inv[2] = (a31 * b05 - a32 * b04 + a33 * b03) * d;
    inv[3] = (a22 * b04 - a21 * b05 - a23 * b03) * d;
    inv[4] = (a12 * b08 - a10 * b11 - a13 * b07) * d;
    inv[5] = (a00 * b11 - a02 * b08 + a03 * b07) * d;
    inv[6] = (a32 * b02 - a30 * b05 - a33 * b01) * d;
    inv[7] = (a20 * b05 - a22 * b02 + a23 * b01) * d;
    inv[8] = (a10 * b10 - a11 * b08 + a13 * b06) * d;
    inv[9] = (a01 * b08 - a00 * b10 - a03 * b06) * d;
    inv[10] = (a30 * b04 - a31 * b02 + a33 * b00) * d;
    inv[11] = (a21 * b02 - a20 * b04 - a23 * b00) * d;
    inv[12] = (a11 * b07 - a10 * b09 - a12 * b06) * d;
    inv[13] = (a00 * b09 - a01 * b07 + a02 * b06) * d;
    inv[14] = (a31 * b01 - a30 * b03 - a32 * b00) * d;
    inv[15] = (a20 * b03 - a21 * b01 + a22 * b00) * d;
    return inv;
  },
};

function transform(m, x, y, z, w) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12] * w,
    m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w,
    m[3] * x + m[7] * y + m[11] * z + m[15] * w,
  ];
}

function gridMesh(gl, cols, rows) {
  const uv = new Float32Array(cols * rows * 2);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      uv[(y * cols + x) * 2] = x / (cols - 1);
      uv[(y * cols + x) * 2 + 1] = y / (rows - 1);
    }
  const idx = new Uint32Array((cols - 1) * (rows - 1) * 6);
  let k = 0;
  for (let y = 0; y < rows - 1; y++)
    for (let x = 0; x < cols - 1; x++) {
      const a = y * cols + x;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b;
      idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const vb = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vb);
  gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const ib = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao, count: idx.length };
}

export class Scene {
  constructor(canvas, { elev, width, height, extent }) {
    const gl = canvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: false });
    if (!gl) throw new Error('This browser does not support WebGL2.');
    this.gl = gl;
    this.canvas = canvas;
    this.elev = elev;
    this.width = width;
    this.height = height;
    this.extent = extent; // [metres east-west, metres north-south]
    this.exag = 2;
    this.level = 0;
    this.runup = 0;
    this.mhhw = 1.6;
    this.swashReach = 1;
    this.showIntertidal = true;
    this.showSwash = true;
    this.useImagery = false;
    this.fog = [0.07, 0.11, 0.15];
    this.camera = { target: [extent[0] / 2, 0, extent[1] / 2], yaw: 0, pitch: 0.55, distance: 4000 };

    this.terrain = program(gl, TERRAIN_VS, TERRAIN_FS);
    this.water = program(gl, WATER_VS, WATER_FS);

    const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / 260000)));
    this.mesh = gridMesh(gl, Math.ceil(width / step), Math.ceil(height / step));
    this.quad = gridMesh(gl, 2, 2);

    this.elevTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.elevTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, width, height, 0, gl.RED, gl.FLOAT, elev);
    this._nearest();

    this.maskTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, width, height, 0, gl.RG, gl.UNSIGNED_BYTE, new Uint8Array(width * height * 2));
    this._linear();

    this.imageTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));
    this._linear();
    this.hasImagery = false;
  }

  _nearest() {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  _linear() {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  setImagery(image) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.hasImagery = true;
    this.useImagery = true;
  }

  setMask(mask) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.width, this.height, gl.RG, gl.UNSIGNED_BYTE, mask);
  }

  /** World x,z (m) for a lon/lat inside bbox. */
  static lonLatToWorld(bbox, extent, lon, lat) {
    const [w, s, e, n] = bbox;
    return [((lon - w) / (e - w)) * extent[0], ((n - lat) / (n - s)) * extent[1]];
  }

  eye() {
    const c = this.camera;
    const cp = Math.cos(c.pitch);
    return [
      c.target[0] + c.distance * cp * Math.sin(c.yaw),
      c.target[1] + c.distance * Math.sin(c.pitch),
      c.target[2] + c.distance * cp * Math.cos(c.yaw),
    ];
  }

  matrices() {
    const { canvas } = this;
    const aspect = canvas.width / Math.max(1, canvas.height);
    const d = this.camera.distance;
    const proj = mat4.perspective((45 * Math.PI) / 180, aspect, Math.max(1, d / 500), d * 12 + 40000);
    const eye = this.eye();
    const view = mat4.lookAt(eye, this.camera.target, [0, 1, 0]);
    return { viewProj: mat4.multiply(proj, view), eye };
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(this.canvas.clientWidth * dpr);
    const h = Math.round(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  _common(prog, viewProj, eye, time) {
    const gl = this.gl;
    const u = prog.u;
    gl.useProgram(prog.p);
    gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
    gl.uniform2i(u.uSize, this.width, this.height);
    gl.uniform2f(u.uExtent, this.extent[0], this.extent[1]);
    gl.uniform1f(u.uExag, this.exag);
    gl.uniform1f(u.uLevel, this.level);
    gl.uniform1f(u.uTime, time);
    gl.uniform3fv(u.uEye, eye);
    gl.uniform3fv(u.uFogColor, this.fog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.elevTex);
    gl.uniform1i(u.uElev, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.uniform1i(u.uMask, 1);
  }

  render(time) {
    const gl = this.gl;
    this.resize();
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(...this.fog, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    const { viewProj, eye } = this.matrices();

    const t = this.terrain;
    this._common(t, viewProj, eye, time);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.imageTex);
    gl.uniform1i(t.u.uImagery, 2);
    gl.uniform1i(t.u.uUseImagery, this.hasImagery && this.useImagery ? 1 : 0);
    gl.uniform1i(t.u.uShowIntertidal, this.showIntertidal ? 1 : 0);
    gl.uniform1i(t.u.uShowSwash, this.showSwash ? 1 : 0);
    gl.uniform1f(t.u.uRunup, this.runup);
    gl.uniform1f(t.u.uMhhw, this.mhhw);
    gl.uniform1f(t.u.uSwashReach, this.swashReach);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.bindVertexArray(this.mesh.vao);
    gl.drawElements(gl.TRIANGLES, this.mesh.count, gl.UNSIGNED_INT, 0);

    const w = this.water;
    this._common(w, viewProj, eye, time);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindVertexArray(this.quad.vao);
    gl.drawElements(gl.TRIANGLES, this.quad.count, gl.UNSIGNED_INT, 0);
    gl.depthMask(true);
    gl.bindVertexArray(null);
  }

  elevationAtWorld(x, z) {
    const u = x / this.extent[0];
    const v = z / this.extent[1];
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    const fx = u * (this.width - 1);
    const fy = v * (this.height - 1);
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(x0 + 1, this.width - 1);
    const y1 = Math.min(y0 + 1, this.height - 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const e = this.elev;
    const w = this.width;
    const top = e[y0 * w + x0] * (1 - tx) + e[y0 * w + x1] * tx;
    const bottom = e[y1 * w + x0] * (1 - tx) + e[y1 * w + x1] * tx;
    return top * (1 - ty) + bottom * ty;
  }

  /** Ray-march from a screen point to the terrain. Returns {x, z, u, v, cell} or null. */
  pick(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = 1 - ((clientY - rect.top) / rect.height) * 2;
    const { viewProj } = this.matrices();
    const inv = mat4.invert(viewProj);
    if (!inv) return null;
    const a = transform(inv, nx, ny, -1, 1);
    const b = transform(inv, nx, ny, 1, 1);
    const p0 = [a[0] / a[3], a[1] / a[3], a[2] / a[3]];
    const p1 = [b[0] / b[3], b[1] / b[3], b[2] / b[3]];
    const dir = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const len = Math.hypot(...dir);
    dir[0] /= len; dir[1] /= len; dir[2] /= len;
    const step = Math.max(this.extent[0] / this.width, 2);
    const maxDist = Math.min(len, 60000);
    let prev = null;
    for (let s = 0; s < maxDist; s += step) {
      const x = p0[0] + dir[0] * s;
      const y = p0[1] + dir[1] * s;
      const z = p0[2] + dir[2] * s;
      const ground = this.elevationAtWorld(x, z);
      if (ground !== null) {
        const surface = Math.max(ground, this.level) * this.exag;
        if (y <= surface) {
          let lo = prev ?? s - step;
          let hi = s;
          for (let k = 0; k < 12; k++) {
            const mid = (lo + hi) / 2;
            const yy = p0[1] + dir[1] * mid;
            const g = this.elevationAtWorld(p0[0] + dir[0] * mid, p0[2] + dir[2] * mid) ?? ground;
            if (yy <= Math.max(g, this.level) * this.exag) hi = mid;
            else lo = mid;
          }
          const hx = p0[0] + dir[0] * hi;
          const hz = p0[2] + dir[2] * hi;
          const u = hx / this.extent[0];
          const v = hz / this.extent[1];
          const cx = Math.round(u * (this.width - 1));
          const cy = Math.round(v * (this.height - 1));
          return { x: hx, z: hz, u, v, cell: cy * this.width + cx };
        }
        prev = s;
      }
    }
    return null;
  }
}

/** Mouse, wheel and touch controls for Scene.camera. */
export function attachOrbit(scene, onChange) {
  const canvas = scene.canvas;
  const pointers = new Map();
  let last = null;
  let pinch = null;
  const cam = scene.camera;
  const clampPitch = () => (cam.pitch = Math.min(1.45, Math.max(0.08, cam.pitch)));
  const clampDist = () => (cam.distance = Math.min(40000, Math.max(120, cam.distance)));

  function pan(dx, dy) {
    const k = cam.distance / canvas.clientHeight;
    const right = [Math.cos(cam.yaw), -Math.sin(cam.yaw)];
    const fwd = [-Math.sin(cam.yaw), -Math.cos(cam.yaw)];
    cam.target[0] -= (right[0] * dx - fwd[0] * dy) * k;
    cam.target[2] -= (right[1] * dx - fwd[1] * dy) * k;
    cam.target[0] = Math.min(scene.extent[0], Math.max(0, cam.target[0]));
    cam.target[2] = Math.min(scene.extent[1], Math.max(0, cam.target[2]));
    const g = scene.elevationAtWorld(cam.target[0], cam.target[2]);
    cam.target[1] = Math.max(g ?? 0, scene.level) * scene.exag;
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last = { x: e.clientX, y: e.clientY, button: e.button, shift: e.shiftKey, moved: 0 };
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      cam.distance *= pinch.d / Math.max(d, 1);
      clampDist();
      pan(cx - pinch.cx, cy - pinch.cy);
      pinch = { d, cx, cy };
      last.moved += 10;
      onChange?.();
      return;
    }
    if (!last) return;
    const dx = e.clientX - last.x;
    const dy = e.clientY - last.y;
    last.moved += Math.abs(dx) + Math.abs(dy);
    if (last.button === 2 || last.shift || e.ctrlKey) pan(dx, dy);
    else {
      cam.yaw -= dx * 0.005;
      cam.pitch += dy * 0.004;
      clampPitch();
    }
    last.x = e.clientX;
    last.y = e.clientY;
    onChange?.();
  });
  const end = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0) {
      const tap = last && last.moved < 6;
      const info = last;
      last = null;
      if (tap && info) canvas.dispatchEvent(new CustomEvent('tap', { detail: { x: e.clientX, y: e.clientY } }));
    }
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      cam.distance *= Math.exp(e.deltaY * 0.0012);
      clampDist();
      onChange?.();
    },
    { passive: false },
  );
  return { pan };
}
