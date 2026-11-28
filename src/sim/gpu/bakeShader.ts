// WGSL for the GPU refraction bake: the same steps as bakeWaveField in
// waves.ts, made parallel. The eikonal solve and the ray-tube transport are
// both upwind problems, solved by repeated tiled relaxation (each 16×16 tile
// iterates in workgroup memory) until nothing changes.
//
// Buffers, one entry per cell:
//   field: phi, ux, uz, lnB        aux: slow (k), div, kr, elev
//   tmp:   blur scratch            flags: 1 seed, 2 reached, 4/8 filled (ping-pong)
//   out:   packed texel (phase, Kr, dir x, dir z)

export const BAKE_WGSL = /* wgsl */ `
struct P { w: u32, h: u32, hx: f32, hz: f32, level: f32, period: f32, dx: f32, dz: f32, relax: f32, _p0: f32, _p1: f32, _p2: f32 };
@group(0) @binding(0) var<uniform> p: P;
@group(0) @binding(1) var<storage, read_write> field: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> aux: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> tmp: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> flags: array<u32>;
@group(0) @binding(5) var<storage, read_write> outp: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> ctl: array<atomic<u32>>; // 0 changed, 1 sweep number
@group(0) @binding(7) var<storage, read_write> tiles: array<atomic<u32>>; // sweep at which a tile is next active

const INF = 1e30;
const BIG = 1e29;
const TS = 32u; // tile edge for the relaxation kernels
const SW = 34u; // tile plus halo
const SN = 1156u; // SW * SW
const RW = 4u;  // rows per thread (workgroup is 32 × 8)
const INNER = 48u;
const G = 9.81;
const PI = 3.14159265;

fn wavenumber(period: f32, depth: f32) -> f32 {
  let w = 2.0 * PI / period;
  let k0 = w * w / G;
  let d = max(depth, 0.01);
  let k0d = k0 * d;
  return k0d / pow(tanh(pow(k0d, 0.75)), 2.0 / 3.0) / d;
}

fn cellOf(id: vec3u) -> i32 {
  if (id.x >= p.w || id.y >= p.h) { return -1; }
  return i32(id.y * p.w + id.x);
}

// k on water, 0 on land.
@compute @workgroup_size(8, 8) fn slow(@builtin(global_invocation_id) id: vec3u) {
  let c = cellOf(id); if (c < 0) { return; }
  let d = p.level - aux[c].w;
  var s = 0.0;
  if (d > 0.05) { s = wavenumber(p.period, max(d, 0.3)); }
  aux[c].x = s;
}

fn solve(a: f32, b: f32, s: f32) -> f32 {
  if (a > BIG && b > BIG) { return INF; }
  if (a > BIG) { return b + s * p.hz; }
  if (b > BIG) { return a + s * p.hx; }
  // Solve relative to the smaller neighbour: phase values reach thousands of
  // radians, and float32 would lose the answer to cancellation otherwise.
  let m = min(a, b);
  let a0 = a - m;
  let b0 = b - m;
  let ix = 1.0 / (p.hx * p.hx);
  let iz = 1.0 / (p.hz * p.hz);
  let A = ix + iz;
  let B = -2.0 * (a0 * ix + b0 * iz);
  let C = a0 * a0 * ix + b0 * b0 * iz - s * s;
  let disc = B * B - 4.0 * A * C;
  if (disc >= 0.0) {
    let t = (-B + sqrt(disc)) / (2.0 * A);
    if (t >= max(a0, b0)) { return m + t; }
  }
  return min(a + s * p.hx, b + s * p.hz);
}

var<workgroup> sA: array<f32, 1156>;
var<workgroup> sB: array<f32, 1156>;
var<workgroup> sC: array<f32, 1156>;
var<workgroup> wgAny: u32;
var<workgroup> wgAct: u32;

fn tilesX() -> u32 { return (p.w + TS - 1u) / TS; }
fn tilesY() -> u32 { return (p.h + TS - 1u) / TS; }

// Is this tile due this sweep? (uniform across the workgroup)
fn tileActive(l: vec3u, g: vec3u) -> bool {
  if (l.x == 0u && l.y == 0u) {
    wgAct = select(0u, 1u, atomicLoad(&tiles[g.y * tilesX() + g.x]) == atomicLoad(&ctl[1]));
    wgAny = 0u;
  }
  return workgroupUniformLoad(&wgAct) == 1u;
}

// After a tile changed: it and its 4 neighbours run next sweep.
fn markNext(g: vec3u) {
  let nxt = atomicLoad(&ctl[1]) + 1u;
  let tx = tilesX(); let ty = tilesY();
  atomicMax(&tiles[g.y * tx + g.x], nxt);
  if (g.x > 0u) { atomicMax(&tiles[g.y * tx + g.x - 1u], nxt); }
  if (g.x + 1u < tx) { atomicMax(&tiles[g.y * tx + g.x + 1u], nxt); }
  if (g.y > 0u) { atomicMax(&tiles[(g.y - 1u) * tx + g.x], nxt); }
  if (g.y + 1u < ty) { atomicMax(&tiles[(g.y + 1u) * tx + g.x], nxt); }
  atomicMax(&ctl[0], 1u);
}

@compute @workgroup_size(1) fn tick() { atomicAdd(&ctl[1], 1u); }

fn haloIndex(g: vec3u, k: u32) -> i32 {
  let gx = i32(g.x * TS) + i32(k % SW) - 1;
  let gy = i32(g.y * TS) + i32(k / SW) - 1;
  if (gx < 0 || gy < 0 || gx >= i32(p.w) || gy >= i32(p.h)) { return -1; }
  return gy * i32(p.w) + gx;
}

// One relaxation sweep of |grad phi| = k: each due 32×32 tile iterates in
// workgroup memory until it settles (at most INNER times). Each thread owns
// RW cells of a column.
@compute @workgroup_size(32, 8) fn eikonal(@builtin(local_invocation_id) l: vec3u, @builtin(workgroup_id) g: vec3u) {
  if (!tileActive(l, g)) { return; }
  for (var k = l.y * TS + l.x; k < SN; k += 256u) {
    let q = haloIndex(g, k);
    var v = INF;
    if (q >= 0) { v = field[q].x; }
    sA[k] = v;
  }
  workgroupBarrier();
  var cs: array<u32, 4>; var ss: array<f32, 4>; var live: array<bool, 4>; var mes: array<u32, 4>; var orig: array<f32, 4>; var nv: array<f32, 4>;
  var ins: array<bool, 4>;
  for (var r = 0u; r < RW; r++) {
    let ly = l.y + 8u * r;
    let x = g.x * TS + l.x; let y = g.y * TS + ly;
    ins[r] = x < p.w && y < p.h;
    mes[r] = (ly + 1u) * SW + l.x + 1u;
    orig[r] = sA[mes[r]];
    live[r] = false;
    if (ins[r]) { cs[r] = y * p.w + x; ss[r] = aux[cs[r]].x; live[r] = ss[r] > 0.0; }
  }
  var changed = false;
  for (var it = 0u; it < INNER; it++) {
    for (var r = 0u; r < RW; r++) {
      let me = mes[r];
      nv[r] = sA[me];
      if (live[r]) {
        let a = min(sA[me - 1u], sA[me + 1u]);
        let b = min(sA[me - SW], sA[me + SW]);
        nv[r] = min(nv[r], solve(a, b, ss[r]));
      }
    }
    workgroupBarrier();
    for (var r = 0u; r < RW; r++) {
      let me = mes[r];
      // Always keep improvements; only ones above float noise keep the tile busy.
      if (nv[r] < sA[me] - 1e-5) { changed = true; wgAny = 1u; }
      if (nv[r] < sA[me]) { sA[me] = nv[r]; }
    }
    let any = workgroupUniformLoad(&wgAny);
    if (any == 0u) { break; }
    if (l.x == 0u && l.y == 0u) { wgAny = 0u; }
  }
  for (var r = 0u; r < RW; r++) {
    if (ins[r] && sA[mes[r]] < orig[r]) { field[cs[r]].x = sA[mes[r]]; }
  }
  if (changed) { wgAct = 2u; }
  if (workgroupUniformLoad(&wgAct) == 2u && l.x == 0u && l.y == 0u) { markNext(g); }
}

fn reachedAt(c: u32) -> bool { return field[c].x < BIG; }

fn gradAxis(c: u32, step: u32, ok: bool, okBack: bool, hh: f32) -> f32 {
  if (ok && okBack) { return (field[c + step].x - field[c - step].x) / (2.0 * hh); }
  if (ok) { return (field[c + step].x - field[c].x) / hh; }
  if (okBack) { return (field[c].x - field[c - step].x) / hh; }
  return 0.0;
}

// Travel direction from the phase gradient.
@compute @workgroup_size(8, 8) fn grad(@builtin(global_invocation_id) id: vec3u) {
  let ci = cellOf(id); if (ci < 0) { return; }
  let c = u32(ci);
  let x = id.x; let y = id.y; let w = p.w;
  var f = flags[c] & 1u;
  var u = vec2f(0.0);
  if (reachedAt(c)) {
    f = f | 2u;
    var gx = gradAxis(c, 1u, x < w - 1u && reachedAt(c + 1u), x > 0u && reachedAt(c - 1u), p.hx);
    var gz = gradAxis(c, w, y < p.h - 1u && reachedAt(c + w), y > 0u && reachedAt(c - w), p.hz);
    let m = length(vec2f(gx, gz));
    if (m < 1e-9) { u = vec2f(p.dx, p.dz); } else { u = vec2f(gx, gz) / m; }
  }
  flags[c] = f;
  field[c].y = u.x;
  field[c].z = u.y;
}

fn isReached(c: u32) -> bool { return (flags[c] & 2u) != 0u; }

// 3×3 mean over reached cells; the four channels in and out are chosen per entry point.
fn blurAt(id: vec3u, which: u32) -> vec4f {
  let c = u32(cellOf(id));
  var sum = vec4f(0.0);
  var n = 0.0;
  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let xx = i32(id.x) + i; let yy = i32(id.y) + j;
      if (xx < 0 || yy < 0 || xx >= i32(p.w) || yy >= i32(p.h)) { continue; }
      let q = u32(yy) * p.w + u32(xx);
      if (!isReached(q)) { continue; }
      var v = vec4f(0.0);
      if (which == 0u) { v = vec4f(field[q].y, field[q].z, 0.0, 0.0); }
      else if (which == 1u) { v = tmp[q]; }
      else if (which == 2u) { v = vec4f(aux[q].y, aux[q].z, 0.0, 0.0); }
      sum += v; n += 1.0;
    }
  }
  return sum / max(n, 1.0);
}

// Directions: field.yz -> tmp.xy and back (one pass each).
@compute @workgroup_size(8, 8) fn blurUA(@builtin(global_invocation_id) id: vec3u) {
  let ci = cellOf(id); if (ci < 0) { return; } let c = u32(ci);
  if (!isReached(c)) { tmp[c] = vec4f(field[c].y, field[c].z, tmp[c].z, tmp[c].w); return; }
  let b = blurAt(id, 0u); tmp[c] = vec4f(b.x, b.y, tmp[c].z, tmp[c].w);
}
@compute @workgroup_size(8, 8) fn blurUB(@builtin(global_invocation_id) id: vec3u) {
  let ci = cellOf(id); if (ci < 0) { return; } let c = u32(ci);
  if (!isReached(c)) { return; }
  let b = blurAt(id, 1u); field[c].y = b.x; field[c].z = b.y;
}
@compute @workgroup_size(8, 8) fn normU(@builtin(global_invocation_id) id: vec3u) {
  let ci = cellOf(id); if (ci < 0) { return; } let c = u32(ci);
  let u = field[c].yz; var m = length(u); if (m == 0.0) { m = 1.0; }
  field[c].y = u.x / m; field[c].z = u.y / m;
}

// Divergence of the directions, clamped.
@compute @workgroup_size(8, 8) fn divergence(@builtin(global_invocation_id) id: vec3u) {
  let ci = cellOf(id); if (ci < 0) { return; } let c = u32(ci);
  var d = 0.0;
  if (isReached(c)) {
    let x = id.x; let y = id.y; let w = p.w;
    var ddx = 0.0; var ddz = 0.0;
    if (x > 0u && x < w - 1u && isReached(c - 1u) && isReached(c + 1u)) { ddx = (field[c + 1u].y - field[c - 1u].y) / (2.0 * p.hx); }
    if (y > 0u && y < p.h - 1u && isReached(c - w) && isReached(c + w)) { ddz = (field[c + w].z - field[c - w].z) / (2.0 * p.hz); }
    d = clamp(ddx + ddz, -0.01, 0.01);
  }
  aux[c].y = d;
}

// Generic scalar blur between aux.y/aux.z and tmp.z/tmp.w. mode: 0 aux.y->tmp.z, 1 tmp.z->aux.y, 2 aux.z->tmp.w, 3 tmp.w->aux.z
fn scalarBlur(id: vec3u, mode: u32) {
  let ci = cellOf(id); if (ci < 0) { return; } let c = u32(ci);
  var v = 0.0;
  if (isReached(c)) {
    var sum = 0.0; var n = 0.0;
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let xx = i32(id.x) + i; let yy = i32(id.y) + j;
        if (xx < 0 || yy < 0 || xx >= i32(p.w) || yy >= i32(p.h)) { continue; }
        let q = u32(yy) * p.w + u32(xx);
        if (!isReached(q)) { continue; }
        var s = 0.0;
        if (mode == 0u) { s = aux[q].y; } else if (mode == 1u) { s = tmp[q].z; } else if (mode == 2u) { s = aux[q].z; } else { s = tmp[q].w; }
        sum += s; n += 1.0;
      }
    }
    v = sum / max(n, 1.0);
  } else {
    if (mode == 0u) { v = aux[c].y; } else if (mode == 1u) { v = tmp[c].z; } else if (mode == 2u) { v = aux[c].z; } else { v = tmp[c].w; }
  }
  if (mode == 0u) { tmp[c].z = v; } else if (mode == 1u) { aux[c].y = v; } else if (mode == 2u) { tmp[c].w = v; } else { aux[c].z = v; }
}
@compute @workgroup_size(8, 8) fn blurS0(@builtin(global_invocation_id) id: vec3u) { scalarBlur(id, 0u); }
@compute @workgroup_size(8, 8) fn blurS1(@builtin(global_invocation_id) id: vec3u) { scalarBlur(id, 1u); }
@compute @workgroup_size(8, 8) fn blurS2(@builtin(global_invocation_id) id: vec3u) { scalarBlur(id, 2u); }
@compute @workgroup_size(8, 8) fn copyDiv(@builtin(global_invocation_id) id: vec3u) {
  let ci = cellOf(id); if (ci < 0) { return; } let c = u32(ci);
  aux[c].y = tmp[c].z;
}
@compute @workgroup_size(8, 8) fn blurS3(@builtin(global_invocation_id) id: vec3u) { scalarBlur(id, 3u); }

// Ray-tube spreading carried downstream: lnB from upstream neighbours.
@compute @workgroup_size(32, 8) fn transport(@builtin(local_invocation_id) l: vec3u, @builtin(workgroup_id) g: vec3u) {
  if (!tileActive(l, g)) { return; }
  for (var k = l.y * TS + l.x; k < SN; k += 256u) {
    let q = haloIndex(g, k);
    var ph = INF; var lb = 0.0; var dv = 0.0;
    if (q >= 0) { let f = field[q]; ph = f.x; lb = f.w; dv = aux[q].y; }
    sA[k] = ph; sB[k] = lb; sC[k] = dv;
  }
  workgroupBarrier();
  var cs: array<u32, 4>; var live: array<bool, 4>; var mes: array<u32, 4>; var us: array<vec2f, 4>; var nv: array<f32, 4>;
  var ins: array<bool, 4>;
  for (var r = 0u; r < RW; r++) {
    let ly = l.y + 8u * r;
    let x = g.x * TS + l.x; let y = g.y * TS + ly;
    ins[r] = x < p.w && y < p.h;
    mes[r] = (ly + 1u) * SW + l.x + 1u;
    live[r] = false;
    if (ins[r]) { cs[r] = y * p.w + x; live[r] = (flags[cs[r]] & 3u) == 2u; us[r] = field[cs[r]].yz; }
  }
  let os = array<vec2f, 4>(vec2f(p.hx, 0.0), vec2f(-p.hx, 0.0), vec2f(0.0, p.hz), vec2f(0.0, -p.hz));
  let ls = array<f32, 4>(p.hx, p.hx, p.hz, p.hz);
  var changed = false;
  for (var it = 0u; it < INNER; it++) {
    for (var r = 0u; r < RW; r++) {
      let me = mes[r];
      nv[r] = sB[me];
      if (live[r]) {
        let phc = sA[me]; let dvc = sC[me];
        var s = 0.0; var sw = 0.0;
        let qs = array<u32, 4>(me - 1u, me + 1u, me - SW, me + SW);
        for (var n = 0; n < 4; n++) {
          let q = qs[n];
          if (sA[q] >= BIG || sA[q] >= phc) { continue; }
          let along = dot(os[n], us[r]) / ls[n];
          if (along <= 0.0) { continue; }
          let wgt = along * along;
          let ds = ls[n] * along;
          s += wgt * (sB[q] + 0.5 * (sC[q] + dvc) * ds) * exp(-ds / p.relax);
          sw += wgt;
        }
        nv[r] = select(0.0, s / sw, sw > 0.0);
      }
    }
    workgroupBarrier();
    for (var r = 0u; r < RW; r++) {
      if (abs(nv[r] - sB[mes[r]]) > 1e-6) { sB[mes[r]] = nv[r]; changed = true; wgAny = 1u; }
    }
    let any = workgroupUniformLoad(&wgAny);
    if (any == 0u) { break; }
    if (l.x == 0u && l.y == 0u) { wgAny = 0u; }
  }
  for (var r = 0u; r < RW; r++) {
    if (ins[r] && live[r]) { field[cs[r]].w = sB[mes[r]]; }
  }
  if (changed) { wgAct = 2u; }
  if (workgroupUniformLoad(&wgAct) == 2u && l.x == 0u && l.y == 0u) { markNext(g); }
}

// Kr from lnB, weaker where crests turned far from offshore.
@compute @workgroup_size(8, 8) fn refrac(@builtin(global_invocation_id) id: vec3u) {
  let ci = cellOf(id); if (ci < 0) { return; } let c = u32(ci);
  var kr = 0.0;
  if (isReached(c)) {
    let f = field[c];
    let turn = f.y * p.dx + f.z * p.dz;
    let wrap = pow(0.5 + 0.5 * clamp(turn, -1.0, 1.0), 1.5);
    kr = clamp(exp(-0.5 * f.w) * wrap, 0.04, 2.2);
  }
  aux[c].z = kr;
  // Start the inland phase fill: filled = reached (bit 4).
  var fl = flags[c] & 3u;
  if (isReached(c)) { fl = fl | 4u; } else { field[c].x = 0.0; field[c].y = 0.0; field[c].z = 0.0; }
  flags[c] = fl;
}

// One pass of extending phase and direction into unreached cells.
fn fill(id: vec3u, cur: u32, nxt: u32) {
  let ci = cellOf(id); if (ci < 0) { return; } let c = u32(ci);
  let f = flags[c];
  if ((f & cur) != 0u) { flags[c] = f | nxt; return; }
  let x = id.x; let y = id.y; let w = p.w;
  var src = -1;
  if (x > 0u && (flags[c - 1u] & cur) != 0u) { src = i32(c - 1u); }
  else if (x < w - 1u && (flags[c + 1u] & cur) != 0u) { src = i32(c + 1u); }
  else if (y > 0u && (flags[c - w] & cur) != 0u) { src = i32(c - w); }
  else if (y < p.h - 1u && (flags[c + w] & cur) != 0u) { src = i32(c + w); }
  if (src >= 0) {
    let s = field[u32(src)];
    field[c].x = s.x; field[c].y = s.y; field[c].z = s.z;
    flags[c] = (f & ~nxt) | nxt;
  } else { flags[c] = f & ~nxt; }
}
@compute @workgroup_size(8, 8) fn fillA(@builtin(global_invocation_id) id: vec3u) { fill(id, 4u, 8u); }
@compute @workgroup_size(8, 8) fn fillB(@builtin(global_invocation_id) id: vec3u) { fill(id, 8u, 4u); }

@compute @workgroup_size(8, 8) fn pack(@builtin(global_invocation_id) id: vec3u) {
  let ci = cellOf(id); if (ci < 0) { return; } let c = u32(ci);
  let f = field[c];
  var ux = f.y; var uz = f.z;
  if (ux == 0.0) { ux = p.dx; }
  if (uz == 0.0) { uz = p.dz; }
  outp[c] = vec4f(f.x, aux[c].z, ux, uz);
}
`;
