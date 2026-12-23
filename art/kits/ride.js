// The things you ride and hit: the bike, trampolines, the balloon, ramps, bridges, the dragon, the lift, signs and pickups.
import bpy from 'bpy';
import { Kit, finish, studio, vec } from '../lib/kit.js';
const { sub, add, mul, cross, len, unit } = vec, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lerp = (a, b, t) => a + (b - a) * t, mix = (a, b, t) => a.map((x, i) => lerp(x, b[i], t)), TAU = Math.PI * 2, range = n => Array.from({ length: n }, (_, i) => i);
const val = (c, ...a) => (typeof c === 'function' ? c(...a) : c);

// ---------------------------------------------------------------- shared modelling moves
/** Skin a list of rings. Each ring runs counter-clockwise about the direction of travel. color/lift: (segment, side). */
function loft(k, rings, color, { cap = [true, true], closed = false, lift = 0, capColor } = {}) {
  const ids = rings.map(r => r.map(p => k.vert(p))), n = rings.length, m = rings[0].length;
  for (let i = 0; i < (closed ? n : n - 1); i++) for (let j = 0; j < m; j++) {
    const a = ids[i], b = ids[(i + 1) % n], q = (j + 1) % m, c = val(color, i, j);
    if (c) k.poly([a[j], a[q], b[q], b[j]], c, val(lift, i, j));
  }
  if (!closed && cap[0]) k.poly([...ids[0]].reverse(), capColor ?? val(color, 0, 0));
  if (!closed && cap[1]) k.poly(ids[n - 1], capColor ?? val(color, n - 2, 0));
}
/** Run a cross-section along a path. sec(t, i) gives [u, w] points; u lies along `side`, w along travel x side. */
function sweep(k, path, sec, color, o = {}) {
  const n = path.length, { side = [1, 0, 0], closed = false } = o;
  loft(k, path.map((p, i) => {
    const a = path[closed ? (i - 1 + n) % n : Math.max(0, i - 1)], b = path[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
    const T = unit(sub(b, a)), s = val(side, i), U = unit(sub(s, mul(T, dot(s, T)))), W = cross(T, U);
    return val(sec, i / (n - 1), i).map(([u, w]) => add(p, add(mul(U, u), mul(W, w))));
  }), color, o);
}
const rect = (w, h, c = Math.min(w, h) * 0.4) => (c ? [[w - c, -h], [w, -h + c], [w, h - c], [w - c, h], [-w + c, h], [-w, h - c], [-w, -h + c], [-w + c, -h]] : [[w, -h], [w, h], [-w, h], [-w, -h]]);
const ngon = (r, n, ph = 0.5) => range(n).map(i => [Math.cos(((i + ph) / n) * TAU) * r, Math.sin(((i + ph) / n) * TAU) * r]);
/** A squared timber between two points. */
function beam(k, a, b, w, h, color, c = 0, o = {}) { const d = unit(sub(b, a)); sweep(k, [a, b], () => rect(w / 2, h / 2, c), color, { side: Math.abs(d[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0], ...o }); }
function inset(o, b) {
  return o.map((p, i) => {
    const a = o[(i + o.length - 1) % o.length], c = o[(i + 1) % o.length], n = (q, r) => { const l = Math.hypot(r[0] - q[0], r[1] - q[1]) || 1; return [-(r[1] - q[1]) / l, (r[0] - q[0]) / l]; };
    const n1 = n(a, p), n2 = n(p, c), s = b / Math.max(0.3, 1 + n1[0] * n2[0] + n1[1] * n2[1]); return [p[0] + (n1[0] + n2[0]) * s, p[1] + (n1[1] + n2[1]) * s];
  });
}
/** Ear clipping, so stars, crowns and arrows fill properly. */
function ears(o) {
  const x2 = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]), left = range(o.length), out = [];
  while (left.length > 3) {
    let best = -1, score = -Infinity;
    for (let i = 0; i < left.length; i++) {
      const [a, b, c] = [left[(i + left.length - 1) % left.length], left[i], left[(i + 1) % left.length]], s = x2(o[a], o[b], o[c]);
      if (s <= 1e-9 || left.some(p => p !== a && p !== b && p !== c && x2(o[a], o[b], o[p]) >= -1e-9 && x2(o[b], o[c], o[p]) >= -1e-9 && x2(o[c], o[a], o[p]) >= -1e-9)) continue;
      const longest = Math.max(Math.hypot(o[a][0] - o[b][0], o[a][1] - o[b][1]), Math.hypot(o[c][0] - o[b][0], o[c][1] - o[b][1]), Math.hypot(o[a][0] - o[c][0], o[a][1] - o[c][1]));
      if (s / longest ** 2 > score) { score = s / longest ** 2; best = i; }
    }
    if (best < 0) best = 0;
    out.push([left[(best + left.length - 1) % left.length], left[best], left[(best + 1) % left.length]]); left.splice(best, 1);
  }
  return [...out, left];
}
/** A cut-out shape (counter-clockwise outline in local x, y), `d` thick about z = 0, with chamfered light edges. */
function prism(k, o, d, color, { bevel = 0, side = color, back = true, backColor = side, edge = 0.18, glow = false } = {}) {
  const ins = bevel ? inset(o, bevel) : o, put = (pts, z) => pts.map(p => k.vert([p[0], p[1], z])), tri = ears(ins), n = o.length;
  const top = put(ins, d / 2), up = bevel ? put(o, d / 2 - bevel) : top, twoSided = back && bevel, low = put(o, -d / 2 + (twoSided ? bevel : 0)), bot = twoSided ? put(ins, -d / 2) : low;
  for (const t of tri) { k.poly(t.map(i => top[i]), color, 0, glow); if (back) k.poly([...t].reverse().map(i => bot[i]), backColor); }
  for (let i = 0; i < n; i++) {
    const q = (i + 1) % n; k.poly([low[i], low[q], up[q], up[i]], side, 0, glow);
    if (bevel) k.poly([up[i], up[q], top[q], top[i]], side, edge, glow);
    if (twoSided) k.poly([bot[i], bot[q], low[q], low[i]], side, edge);
  }
}
const FRONT = [90, 0, 0], BACK = [90, 0, 180], SIDE = [90, 0, 90]; // stand a prism up facing -Y, facing +Y, or facing +X
const star = (n, R, r, a0 = 90) => range(n * 2).map(i => { const a = (a0 + (i * 180) / n) * Math.PI / 180, q = i % 2 ? r : R; return [Math.cos(a) * q, Math.sin(a) * q]; });
const crown = (w, h) => [[-0.8, -0.6], [0.8, -0.6], [1, 0.6], [0.48, 0.02], [0, 0.8], [-0.48, 0.02], [-1, 0.6]].map(p => [p[0] * w / 2, p[1] * h / 1.4]);
const smooth = (pts, n) => { // Catmull-Rom through points, n steps per span
  const out = []; for (let i = 0; i < pts.length - 1; i++) { const [a, b, c, d] = [pts[Math.max(0, i - 1)], pts[i], pts[i + 1], pts[Math.min(pts.length - 1, i + 2)]]; for (let s = 0; s < n; s++) { const t = s / n; out.push(b.map((_, j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3))); } }
  return [...out, pts[pts.length - 1]];
};
/** Build once, then again mirrored in x. `flip` builds only the mirrored one. */
function flip(k, fn) { const v = k.v.length, f = k.f.length; fn(-1); for (let i = v; i < k.v.length; i++) k.v[i] = [-k.v[i][0], k.v[i][1], k.v[i][2]]; for (let i = f; i < k.f.length; i++) k.f[i].ids = [...k.f[i].ids].reverse(); }
function both(k, fn) { fn(1); flip(k, fn); }
/** Cut a convex 2D shape by lines [a, b, c] (ax + by = c) and colour each piece: crisp painted pattern, one flat surface. */
function paintFlat(k, poly, lines, color, map, glow = false) {
  let parts = [poly];
  for (const [a, b, c] of lines) parts = parts.flatMap(p => {
    const s = p.map(q => a * q[0] + b * q[1] - c); if (s.every(x => x > -1e-6) || s.every(x => x < 1e-6)) return [p];
    const pos = [], neg = [];
    p.forEach((q, i) => { const j = (i + 1) % p.length; if (s[i] >= -1e-6) pos.push(q); if (s[i] <= 1e-6) neg.push(q); if ((s[i] > 1e-6 && s[j] < -1e-6) || (s[i] < -1e-6 && s[j] > 1e-6)) { const t = s[i] / (s[i] - s[j]), m = [lerp(q[0], p[j][0], t), lerp(q[1], p[j][1], t)]; pos.push(m); neg.push(m); } });
    return [pos, neg].filter(q => q.length > 2);
  });
  for (const p of parts) { const c = p.reduce((s, q) => [s[0] + q[0] / p.length, s[1] + q[1] / p.length], [0, 0]), r = [color(c)].flat(); k.poly(p.map(q => k.vert(map(q))), r[0], r[1] ?? 0, glow); }
}
/** Make everything built inside unlit, so it reads as glowing. */
function glow(k, fn) { const f = k.f.length; fn(); for (let i = f; i < k.f.length; i++) k.f[i].glow = true; }
/** A quad with a sunk window: frame, reveal and glass. Points counter-clockwise from outside. */
function panel(k, q, w, depth, frame, glass, { lit = false, reveal = frame } = {}) {
  const at = (u, v) => mix(mix(q[0], q[1], u), mix(q[3], q[2], u), v), fu = w / len(sub(q[1], q[0])), fv = w / len(sub(q[3], q[0])), n = unit(cross(sub(q[1], q[0]), sub(q[3], q[0])));
  const inn = [at(fu, fv), at(1 - fu, fv), at(1 - fu, 1 - fv), at(fu, 1 - fv)], deep = inn.map(p => sub(p, mul(n, depth)));
  range(4).forEach(i => { const j = (i + 1) % 4; k.face([q[i], q[j], inn[j], inn[i]], frame, 0.05); k.face([inn[i], inn[j], deep[j], deep[i]], reveal, -0.15); });
  if (lit) return glow(k, () => k.face(deep, glass));
  const s = mix(deep[0], deep[1], 0.3), t = mix(deep[3], deep[2], 0.75), s2 = mix(deep[0], deep[1], 0.55), t2 = mix(deep[3], deep[2], 0.99); // a painted shine
  k.face([deep[0], s, t, deep[3]], glass); k.face([s, s2, t2, t], glass, 0.6); k.face([s2, deep[1], deep[2], t2], glass);
}
/** Turn a polygon so it faces away from a point inside. */
function faceOut(k, pts, from, color, lift = 0) { const n = cross(sub(pts[1], pts[0]), sub(pts[2], pts[0])), c = mul(pts.reduce(add), 1 / pts.length); k.face(dot(n, sub(c, from)) < 0 ? [...pts].reverse() : pts, color, lift); }
/** A bent cone: teeth, claws, spikes. */
function spike(k, a, b, r, color, { sides = 5, bend = [0, 0, 0], tip = color } = {}) { const m = add(mix(a, b, 0.5), bend), d = unit(sub(b, a)); sweep(k, [a, m, b], t => ngon(t === 1 ? 0 : t ? r * 0.68 : r, sides), i => (i ? tip : color), { side: Math.abs(d[0]) > 0.8 ? [0, 1, 0] : [1, 0, 0], cap: [false, false] }); }
/** Star in the middle, then rings of colour out to the rim: one flat disc of 40 sides. */
function starDisc(k, z, R, r, starColor, field, bands) {
  const N = 40, circle = (q, i) => { const a = (i / N) * TAU; return [Math.cos(a) * q, Math.sin(a) * q, z]; }, s = star(5, R, r).map(p => [...p, z]), first = bands[0][0];
  for (let i = 0; i < 10; i++) {
    const a = s[i], b = s[(i + 1) % 10]; k.face([[0, 0, z], a, b], starColor, i % 2 ? 0.14 : 0);
    const arc = range(5).map(j => circle(first, 10 + i * 4 + j)), o = [a, ...arc, b];
    for (const t of ears(o)) k.face(t.map(j => o[j]), field);
  }
  bands.slice(1).forEach(([q, c, l = 0], j) => { const p = bands[j][0]; for (let i = 0; i < N; i++) k.face([circle(p, i), circle(q, i), circle(q, i + 1), circle(p, i + 1)], val(c, i), l); });
}
/** A pennant on a pole, drawn from both sides. */
function flag(k, at, h, size, color, dir = 1, pole = 'plankLight') {
  k.at(at, null, () => {
    k.lathe([0, 0, 0], [[0.055, 0], [0.04, h]], 5, pole); k.lathe([0, 0, h], [[0.05, 0], [0.11, 0.09], [0, 0.22]], 5, 'gold');
    const w = size * dir, z = h - 0.08, p = [[0, 0, z], [0, 0, z - size * 0.62], [w * 0.55, 0.14 * size, z - size * 0.13], [w * 0.55, 0.14 * size, z - size * 0.55], [w * 1.15, -0.06 * size, z - size * 0.36]].map(q => k.vert(q));
    for (const [f, l] of [[[p[0], p[1], p[3], p[2]], 0], [[p[2], p[3], p[4]], 0.12]]) { k.poly(f, color, l); k.poly([...f].reverse(), color, l); }
  });
}

// ---------------------------------------------------------------- the bike
const REAR = [0, -0.56, 0.36], FORE = [0, 0.58, 0.36], yz = (...p) => p.map(([y, z, x = 0]) => [x, y, z]);
const axis = d => [0, 0.58 - 0.275 * d, 0.36 + 0.962 * d]; // up the steering line from the front axle
const between = (a, b) => t => lerp(a, b, t);

function bikeFrame() {
  const k = new Kit('BikeFrame', 11), W = 'white';
  sweep(k, [axis(0.445), axis(0.475), axis(0.5), axis(0.635), axis(0.655), axis(0.68)], (t, i) => ngon([0.052, 0.062, 0.05, 0.05, 0.062, 0.052][i], 8), W, { lift: i => (i % 4 ? 0 : 0.1) });
  // Fat, flat-sided tubes that swell and pinch.
  sweep(k, yz([0.425, 0.86], [0.33, 0.8], [0.12, 0.625], [-0.02, 0.45], [-0.06, 0.38]), (t, i) => rect([0.034, 0.045, 0.054, 0.056, 0.05][i], [0.066, 0.062, 0.056, 0.06, 0.05][i], 0.02), W, { lift: (i, j) => (j === 0 ? -0.05 : j % 2 ? 0 : 0.12) });
  sweep(k, yz([0.41, 0.95], [0.3, 0.925], [0.06, 0.82], [-0.12, 0.735], [-0.2, 0.71]), (t, i) => rect([0.034, 0.042, 0.04, 0.032, 0.03][i], [0.046, 0.044, 0.036, 0.03, 0.03][i], 0.017), W, { lift: (i, j) => (j % 2 ? 0 : 0.12) });
  sweep(k, yz([-0.066, 0.4], [-0.13, 0.55], [-0.196, 0.7], [-0.222, 0.765]), (t, i) => rect([0.05, 0.036, 0.035, 0.036][i], [0.052, 0.04, 0.036, 0.035][i], 0.016), W);
  k.at([0, 0.33, 0.862], SIDE, () => prism(k, [[-0.08, -0.03], [0.03, -0.045], [0.07, 0.04], [-0.05, 0.045]], 0.03, W)); // throat gusset
  k.at([-0.075, -0.06, 0.36], [0, 90, 0], () => k.lathe([0, 0, 0], [[0.05, 0], [0.066, 0.015], [0.066, 0.135], [0.05, 0.15]], 8, W));
  // Swingarm: a stay down each side of the tyre and a bridge in front of it.
  both(k, () => {
    sweep(k, yz([-0.11, 0.475, 0.05], [-0.19, 0.468, 0.074], [-0.36, 0.43, 0.082], [-0.545, 0.366, 0.082]), (t, i) => rect(0.014, [0.032, 0.038, 0.03, 0.022][i], 0.007), W);
    sweep(k, yz([-0.15, 0.672, 0.05], [-0.23, 0.668, 0.07], [-0.4, 0.545, 0.081], [-0.55, 0.375, 0.082]), (t, i) => rect(0.0125, [0.024, 0.026, 0.021, 0.018][i], 0.006), W);
    k.at([0.082, -0.56, 0.362], SIDE, () => prism(k, [[-0.05, -0.02], [-0.02, -0.045], [0.04, -0.035], [0.075, 0.02], [0.03, 0.065], [-0.035, 0.035]], 0.034, W, { bevel: 0.007 }));
    k.at([0.062, -0.13, 0.475], SIDE, () => prism(k, ngon(0.036, 6), 0.022, W, { bevel: 0.006 }));
  });
  k.box([0, -0.188, 0.468], [0.14, 0.036, 0.05], W, { bevel: 0.01 }); k.box([0, -0.212, 0.672], [0.13, 0.034, 0.036], W, { bevel: 0.009 });
  return k;
}
function bikeTrim() {
  const k = new Kit('BikeTrim', 12);
  // Dropped as low as it goes, the way downhill bikes ride: an avatar's legs are short, and it needs room to move.
  const DROP = 0.115; k.rod([0, -0.216, 0.75], [0, -0.24, 0.8], 0.0225, 8, 'metalDark');
  k.at([0, -0.218, 0.754], [23, 0, 0], () => k.lathe([0, 0, 0], [[0.044, 0], [0.047, 0.008], [0.047, 0.03], [0.04, 0.036]], 8, 'gold')); // seat clamp
  // Saddle: a padded top with a painted stripe over a dark shell.
  const s = [[-0.445, 0.035, 0.945, 0.03], [-0.42, 0.082, 0.952, 0.045], [-0.35, 0.088, 0.94, 0.055], [-0.27, 0.05, 0.93, 0.05], [-0.18, 0.026, 0.928, 0.042], [-0.135, 0.016, 0.912, 0.026]];
  loft(k, s.map(([y, w, z, h]) => [y, w, z - DROP, h]).map(([y, w, z, h]) => [[0, y, z - 0.002], [w * 0.6, y, z], [w, y, z - h * 0.4], [w * 0.7, y, z - h], [-w * 0.7, y, z - h], [-w, y, z - h * 0.4], [-w * 0.6, y, z]]), (i, j) => (j === 0 || j === 6 ? 'ink' : j === 3 ? 'metalDark' : 'orange'), { lift: (i, j) => (j === 0 || j === 6 ? 0.1 : 0) });
  k.box([0, -0.295, 0.888 - DROP], [0.05, 0.12, 0.026], 'metal', { bevel: 0.006 });
  // Coil shock: rocker plates, a bright spring, a bottle on its back.
  const a = [0, -0.095, 0.655], b = [0, 0.14, 0.715], at = t => mix(a, b, t);
  k.rod(a, b, 0.017, 6, 'metal'); k.rod(at(0.62), at(0.97), 0.03, 8, 'metalDark');
  const coils = 5; sweep(k, range(coils * 2 + 1).map(i => at(lerp(0.08, 0.72, i / (coils * 2)))), (t, i) => ngon(i % 2 ? 0.047 : 0.034, 8), 'orange', { lift: i => (i % 2 ? -0.12 : 0.18) });
  k.at([0, 0.142, 0.712], SIDE, () => prism(k, [[-0.034, 0], [-0.01, -0.055], [0.06, -0.01], [0.03, 0.03], [-0.01, 0.03]], 0.05, 'metalDark', { bevel: 0.008 }));
  both(k, () => {
    k.at([0.058, -0.13, 0.668], SIDE, () => prism(k, [[-0.05, -0.016], [0.0, -0.034], [0.048, -0.028], [0.052, 0.004], [0, 0.03], [-0.045, 0.02]], 0.018, 'gold', { bevel: 0.005 }));
    k.at([0.076, -0.13, 0.475], SIDE, () => prism(k, ngon(0.02, 6), 0.012, 'gold'));
  });
  k.at([-0.106, -0.56, 0.36], SIDE, () => prism(k, ngon(0.026, 6), 0.02, 'gold', { bevel: 0.005 }));
  k.box([-0.078, -0.49, 0.475], [0.03, 0.05, 0.06], 'orange', { rot: [40, 0, 0], bevel: 0.008 }); // brake caliper
  // Cassette and chain, outside the swingarm.
  k.at([0.099, -0.56, 0.36], [0, 90, 0], () => k.lathe([0, 0, 0], [[0.076, 0], [0.076, 0.006], [0.058, 0.01], [0.058, 0.02], [0.034, 0.024], [0.02, 0.032]], 10, (i, j) => (j < 3 ? 'gold' : 'metal')));
  const X = 0.113; beam(k, [X, -0.555, 0.421], [X, -0.055, 0.457], 0.014, 0.018, 'metalDark'); beam(k, [X, -0.5, 0.265], [X, -0.055, 0.263], 0.014, 0.018, 'metalDark');
  sweep(k, yz([-0.56, 0.31, X], [-0.55, 0.27, X], [-0.5, 0.24, X]), () => rect(0.016, 0.02, 0.006), 'ink'); k.at([X, -0.505, 0.25], SIDE, () => prism(k, ngon(0.024, 8), 0.04, 'orange', { bevel: 0.005 }));
  // Water bottle slung under the down tube.
  const p = [0, 0.09, 0.495], u = unit([0, 0.62, 0.78]); k.at(p, null, () => sweep(k, [[-0.02, 0.036], [0, 0.043], [0.055, 0.043], [0.07, 0.037], [0.085, 0.043], [0.13, 0.043], [0.145, 0.03], [0.17, 0.02]].map(q => mul(u, q[0])), (t, i) => ngon([0.032, 0.04, 0.04, 0.035, 0.04, 0.04, 0.026, 0.018][i], 8), i => (i < 5 ? 'teal' : 'ink')));
  return k;
}
function bikeFork() {
  const k = new Kit('BikeFork', 13), tilt = [16, 0, 0];
  both(k, () => {
    const at = (d, f = 0) => add(axis(d), [0.087, f, 0]);
    sweep(k, [at(-0.035, 0.004), at(0, 0.004), at(0.06), at(0.2), at(0.245), at(0.255)], (t, i) => rect([0.014, 0.021, 0.02, 0.023, 0.026, 0.02][i], [0.022, 0.034, 0.028, 0.03, 0.032, 0.026][i], 0.009), 'white', { lift: (i, j) => (i === 3 ? 0.05 : j % 2 ? 0 : 0.1) });
    sweep(k, [at(0.25), at(0.46)], () => ngon(0.0185, 8), 'gold', { cap: [false, false] });
    sweep(k, [at(0.14), at(0.18)], () => rect(0.0225, 0.0325, 0.009), 'orange'); // painted band
    k.at([0.113, 0.584, 0.36], SIDE, () => prism(k, ngon(0.022, 6), 0.014, 'gold', { bevel: 0.004 }));
    sweep(k, [at(0.235, 0.034), at(0.33, 0.04), add(at(0.392, 0.036), [-0.035, 0, 0]), add(at(0.4, 0.036), [-0.087, 0, 0])], () => rect(0.012, 0.012, 0.005), 'white', { side: [0, 1, 0], cap: [true, false] }); // brace over the tyre
    // Grips, lock rings, levers.
    k.at([0, 0.36, 1.12], [0, 90, 0], () => {
      k.lathe([0, 0, 0.283], [[0.022, 0], [0.034, 0.006], [0.034, 0.02], [0.027, 0.026], [0.029, 0.045], [0.026, 0.065], [0.029, 0.085], [0.026, 0.105], [0.03, 0.128], [0.034, 0.134], [0.034, 0.148], [0.024, 0.156]], 8, (i, j) => (j < 4 || j > 9 ? 'metalDark' : 'orange'), { lift: (i, j) => (j > 3 && j < 10 && j % 2 ? -0.14 : 0) });
    });
    k.box([0.232, 0.372, 1.115], [0.036, 0.062, 0.05], 'ink', { bevel: 0.01 });
    sweep(k, [[0.235, 0.395, 1.11], [0.285, 0.442, 1.1], [0.35, 0.44, 1.092], [0.405, 0.432, 1.092]], (t, i) => rect(0.007, [0.014, 0.012, 0.011, 0.013][i], 0.004), 'metal', { side: [0, 0, 1] });
  });
  k.at(axis(0.462), tilt, () => k.box([0, 0, 0], [0.22, 0.082, 0.052], 'ink', { bevel: 0.016 }));
  k.at(axis(0.425), tilt, () => k.box([0, 0, 0], [0.09, 0.05, 0.03], 'ink', { bevel: 0.01 }));
  sweep(k, [axis(0.678), axis(0.69), axis(0.71), axis(0.735)], (t, i) => ngon([0.044, 0.046, 0.04, 0.04][i], 8), 'metalDark');
  sweep(k, [axis(0.715), axis(0.765), [0, 0.362, 1.125], [0, 0.352, 1.157]], (t, i) => rect([0.04, 0.043, 0.041, 0.032][i], [0.044, 0.045, 0.042, 0.026][i], 0.013), 'gold', { lift: (i, j) => (j % 2 ? 0 : 0.14) }); // stem
  sweep(k, [-0.3, -0.12, -0.075, 0.075, 0.12, 0.3].map(x => [x, 0.36, 1.12]), (t, i) => ngon([0.0175, 0.0175, 0.024, 0.024, 0.0175, 0.0175][i], 8), 'ink', { side: [0, 1, 0] });
  // Race plate: a crown where the number would be.
  k.at([0, 0.478, 1.045], [90 + 14, 0, 180], () => {
    const o = [[-0.075, -0.105], [0.075, -0.105], [0.105, -0.05], [0.112, 0.06], [0.07, 0.095], [-0.07, 0.095], [-0.112, 0.06], [-0.105, -0.05]];
    prism(k, o, 0.022, 'white', { bevel: 0.008, side: 'red', backColor: 'red', edge: 0 }); k.at([0, 0.0, 0.013], null, () => prism(k, crown(0.125, 0.115), 0.014, 'gold', { bevel: 0.005, back: false }));
  });
  both(k, () => k.rod([0.05, 0.38, 1.1], [0.055, 0.475, 1.075], 0.009, 5, 'ink'));
  return k;
}
function bikeWheel() {
  const k = new Kit('BikeWheel', 14), N = 18, ring = (o, c, n = N, l = 0) => k.at([0, 0, 0], [0, 90, 0], () => k.lathe([0, 0, 0], o, n, c, { cap: false, lift: l }));
  ring([[0.268, -0.03], [0.3, -0.05], [0.336, -0.04], [0.336, 0.04], [0.3, 0.05], [0.268, 0.03]].reverse().map(([r, x]) => [r, -x]), (i, j) => (j === 1 || j === 5 ? 'plankLight' : 'rubber')); // gum sidewall
  ring([[0.27, -0.031], [0.27, 0.031]].map(p => p), 'gold'); // hidden bed, replaced by the lips below
  k.f.splice(-N * 2);
  ring([[0.27, 0.031], [0.232, 0.024], [0.232, -0.024], [0.27, -0.031]], (i, j) => (j === 2 ? 'gold' : 'white'));
  const knob = (a, x, w, w2, t, c = 'rubber', skip = -1, x2 = x) => {
    const p = (xx, r, tt) => k.vert([xx, r * Math.cos(a + tt), r * Math.sin(a + tt)]), quad = (xc, ww, r, tt) => [p(xc - ww, r, tt), p(xc + ww, r, tt), p(xc + ww, r, -tt), p(xc - ww, r, -tt)], lo = quad(x, w, x ? 0.302 : 0.33, t), hi = quad(x2, w2, 0.36, t * 0.72);
    k.poly(hi, c, 0.1); range(4).forEach(i => { if (i !== skip) k.poly([lo[i], lo[(i + 1) % 4], hi[(i + 1) % 4], hi[i]], c); });
  };
  range(N).forEach(i => { const a = ((i + 0.5) / N) * TAU; if (i % 2) knob(a, 0, 0.026, 0.02, 0.1); else { knob(a, 0.036, 0.019, 0.013, 0.11, 'rubber', -1, 0.036); knob(a, -0.036, 0.019, 0.013, 0.11, 'rubber', -1, -0.036); } });
  range(6).forEach(i => { const a = (i / 6) * TAU, r = (q, x) => [x, Math.cos(a) * q, Math.sin(a) * q], s = [0, -Math.sin(a), Math.cos(a)]; sweep(k, [r(0.03, i % 2 ? 0.02 : -0.02), r(0.238, 0)], t => rect(lerp(0.024, 0.014, t), 0.01, 0), 'gold', { side: s, cap: [false, false] }); });
  k.at([0, 0, 0], [0, 90, 0], () => k.lathe([0, 0, 0], [[0.022, -0.056], [0.046, -0.034], [0.046, 0.034], [0.022, 0.056]], 6, 'metalDark'));
  k.at([-0.05, 0, 0], [0, 90, 0], () => k.lathe([0, 0, 0], [[0.105, -0.005], [0.105, 0.005]], 10, 'metal'));
  return k;
}
function bikeCrank() {
  const k = new Kit('BikeCrank', 15), n = 28;
  k.at([0.113, 0, 0], [0, 90, 0], () => { // toothed ring: every other corner stands out
    const at = (r, i, z) => { const a = (i / n) * TAU; return [Math.cos(a) * r, Math.sin(a) * r, z]; };
    loft(k, range(n).map(i => { const R = i % 4 < 2 ? 0.112 : 0.099; return [[0.076, -0.007], [R, -0.004], [R, 0.004], [0.076, 0.007]].map(([r, z]) => at(r, i, z)).reverse(); }), (i, j) => 'gold', { closed: true });
  });
  range(4).forEach(i => k.at([0.113, 0, 0], [45 + i * 90, 0, 0], () => k.box([0, 0, 0.052], [0.012, 0.034, 0.07], 'ink', { bevel: 0.003, taper: [1, 0.7] })));
  k.rod([-0.125, 0, 0], [0.125, 0, 0], 0.024, 8, 'metal');
  for (const s of [1, -1]) { // right arm forward, left arm back
    sweep(k, [[s * 0.132, -s * 0.028, 0], [s * 0.134, 0, 0], [s * 0.142, s * 0.09, 0], [s * 0.146, s * 0.165, 0], [s * 0.146, s * 0.195, 0]], (t, i) => rect(0.0125, [0.016, 0.033, 0.022, 0.024, 0.014][i], 0.006), 'metalDark', { lift: (i, j) => (j % 2 ? 0 : 0.12) });
    k.rod([s * 0.146, s * 0.17, 0], [s * 0.18, s * 0.17, 0], 0.012, 6, 'metal'); k.at([s * 0.148, 0, 0], s > 0 ? SIDE : [90, 0, -90], () => prism(k, ngon(0.018, 6), 0.012, 'gold', { bevel: 0.004 }));
  }
  return k;
}
function bikePedal() {
  const k = new Kit('BikePedal', 16), o = [[-0.1, -0.05], [-0.07, -0.078], [0.07, -0.078], [0.1, -0.05], [0.1, 0.05], [0.07, 0.078], [-0.07, 0.078], [-0.1, 0.05]];
  prism(k, o, 0.034, 'orange', { bevel: 0.008 });
  for (const s of [1, -1]) k.at([0, 0, 0], [s > 0 ? 0 : 180, 0, 0], () => { k.at([0, 0, 0.018], null, () => prism(k, rect(0.066, 0.02, 0.008), 0.012, 'metalDark', { back: false, bevel: 0.004 })); for (const x of [-0.068, 0.068]) for (const y of [-0.052, 0.052]) k.lathe([x, y, 0.016], [[0.011, 0], [0.007, 0.012]], 4, 'white'); });
  return k;
}

// ---------------------------------------------------------------- bouncing
function trampRing() {
  const k = new Kit('TrampRing', 21), S = 16, on = (r, a, z) => [Math.cos(a) * r, Math.sin(a) * r, z];
  for (let i = 0; i < S; i++) { // fat pads, pinched where they meet
    const c = i % 2 ? 'orange' : 'white', O = [[7.02, -0.42], [7.86, -0.42], [8, -0.28], [7.98, -0.1], [7.84, 0], [7.14, 0], [6.98, -0.09], [6.96, -0.3]], mid = [7.48, -0.2];
    loft(k, [[0.012, 0.88], [0.07, 1], [0.5, 1], [0.93, 1], [0.988, 0.88]].map(([t, s]) => { const a = ((i + t) / S) * TAU; return O.map(([r, z]) => on(mid[0] + (r - mid[0]) * s, a, z === 0 && s === 1 ? 0 : mid[1] + (z - mid[1]) * s)); }).map(r => r.reverse()), c, { lift: (s, j) => (s === 0 || s === 3 ? -0.1 : j === 3 || j === 1 ? 0.12 : 0) });
  }
  sweep(k, range(24).map(i => on(7.5, (i / 24) * TAU, -0.56)), () => rect(0.2, 0.2, 0), 'metalDark', { closed: true, side: i => on(1, (i / 24) * TAU, 0) });
  range(36).forEach(i => { const a = ((i + 0.5) / 36) * TAU, p = r => on(r, a, -0.16); sweep(k, [p(6.55), p(6.78), p(7.02)], (t, j) => ngon(j === 1 ? 0.085 : 0.045, 4, 0), 'metal', { side: [0, 0, 1], cap: [false, false], lift: j => (j ? -0.1 : 0.15) }); });
  range(8).forEach(i => { // A-frame legs on round feet
    const a = ((i + 0.5) / 8) * TAU, foot = on(7.72, a, -2.24);
    for (const s of [-1, 1]) { const top = on(7.45, a + s * 0.21, -0.62); sweep(k, [top, foot], t => rect(lerp(0.2, 0.15, t), lerp(0.24, 0.17, t), 0.06), 'blue', { side: on(1, a, 0) }); k.at(on(7.47, a + s * 0.21, -0.72), [0, 0, a * 180 / Math.PI], () => k.box([0, 0, 0], [0.5, 0.62, 0.3], 'gold', { bevel: 0 })); }
    k.lathe(on(7.72, a, -2.4), [[0.52, 0], [0.52, 0.12], [0.34, 0.26], [0.26, 0.44]], 6, (_, j) => (j < 3 ? 'rubber' : 'gold')); beam(k, on(7.56, a - 0.1, -1.42), on(7.56, a + 0.1, -1.42), 0.16, 0.16, 'white');
  });
  return k;
}
function trampMat() {
  const k = new Kit('TrampMat', 22);
  starDisc(k, 0, 2.5, 1.12, 'yellow', 'ink', [[3], [3.35, 'teal'], [4.5, 'ink'], [4.95, 'white'], [6.1, 'rubber'], [6.4, i => (i % 4 < 2 ? 'orange' : 'white')]]);
  k.lathe([0, 0, 0], [[0, -0.12], [6.5, -0.12], [6.6, -0.05], [6.4, 0]], 40, (i, j) => (j < 2 ? 'metalDark' : i % 4 < 2 ? 'orange' : 'white'), { cap: false });
  return k;
}
const ENV = [[8.1, -0.75], [9.35, -1.75], [10.35, -3.3], [10.9, -5.2], [11, -7.2], [10.6, -9.4], [9.7, -11.7], [8.3, -14.1], [6.6, -16.5], [4.8, -18.8], [3.3, -20.7], [2.75, -21.7]], GORES = 16;
const env = (i, [r, z], out = 0) => { const a = (i / (GORES * 2)) * TAU, q = (r + out) * (i % 2 ? 1 : 0.955); return [Math.cos(a) * q, Math.sin(a) * q, z]; };
const tinted = (i, j) => (Math.floor((((i % 32) + 32) % 32) / 2) + (j >= 4 && j < 6 ? 1 : 0)) % 2 === 0; // the belt swaps the colours over
function balloon(tint) {
  const k = new Kit(tint ? 'BalloonTint' : 'BalloonBody', 23);
  for (let j = 0; j < ENV.length - 1; j++) for (let i = 0; i < GORES * 2; i++) if (tinted(i, j) === tint) k.face([env(i, ENV[j + 1]), env(i + 1, ENV[j + 1]), env(i + 1, ENV[j]), env(i, ENV[j])], tint ? 'white' : j === 4 || j === 5 ? 'gold' : 'plaster', i % 2 ? 0 : 0.05);
  if (tint) return k;
  // Two raised gold tapes frame the belt.
  for (const j of [4, 6]) for (let i = 0; i < 32; i++) { const [r, z] = ENV[j], a = [r, z + 0.24], b = [r, z - 0.24], e = (n, p, o) => env(n, p, o); k.face([e(i, b, 0.14), e(i + 1, b, 0.14), e(i + 1, a, 0.14), e(i, a, 0.14)], 'orange', 0.1); k.face([e(i, a, 0.14), e(i + 1, a, 0.14), e(i + 1, a, -0.2), e(i, a, -0.2)], 'orange', 0.2); k.face([e(i, b, -0.2), e(i + 1, b, -0.2), e(i + 1, b, 0.14), e(i, b, 0.14)], 'orange', -0.1); }
  // The landing pad.
  starDisc(k, 0, 3.3, 1.5, 'yellow', 'ink', [[3.9], [4.35, 'teal'], [5.7, 'ink'], [6.2, 'white'], [7.5, i => (i % 4 < 2 ? 'orange' : 'white')]]);
  k.lathe([0, 0, 0], [[7.9, -1.05], [8.35, -0.85], [8.45, -0.5], [8.2, -0.16], [7.5, 0]], 40, (i, j) => (j === 4 ? (i % 4 < 2 ? 'orange' : 'white') : 'gold'), { cap: false, lift: (i, j) => (j === 4 ? 0.1 : 0) });
  // Bunting hangs from the rim over the shoulder of the envelope.
  for (let i = 0; i < 32; i++) { const a = env(i, [8.32, -0.86], 0.22), b = env(i + 1, [8.32, -0.86], 0.22), m = mix(env(i, ENV[1], 0.5), env(i + 1, ENV[1], 0.5), 0.5), t = add(m, [0, 0, -0.55]); k.face([a, t, b], i % 2 ? 'red' : 'gold'); k.face([b, t, a], i % 2 ? 'red' : 'gold'); }
  // Skirt, burner, ropes, basket.
  const sk = [2.55, 2.75, 3.05].map((r, j) => [r, -21.62 - j * 0.62]);
  for (let j = 0; j < 2; j++) for (let i = 0; i < 16; i++) { const p = (n, q) => { const a = (n / 16) * TAU; return [Math.cos(a) * q[0], Math.sin(a) * q[0], q[1] - (j && q === sk[2] && n % 2 ? 0.45 : 0)]; }, f = [p(i, sk[j + 1]), p(i + 1, sk[j + 1]), p(i + 1, sk[j]), p(i, sk[j])]; k.face(f, j ? 'red' : 'gold'); k.face([...f].reverse(), 'red', -0.35); }
  const B = -26.9, H = 2.1, corner = (s, t, r) => [s * r, t * r];
  for (const s of [-1, 1]) for (const t of [-1, 1]) { k.rod([...corner(s, t, 1.42), B + H], [...corner(s, t, 1.85), -21.7], 0.055, 4, 'plankLight'); k.rod([...corner(s, t, 1.42), B + H - 0.05], [...corner(s, t, 0.5), B + H + 1.35], 0.07, 4, 'metalDark'); k.lathe([s * 1.7, t * 0.75, B + 0.75], [[0, -0.42], [0.27, -0.2], [0.22, 0.12], [0.07, 0.3], [0.1, 0.42]], 6, 'plank'); }
  k.lathe([0, 0, B + H + 1.25], [[0.62, 0], [0.7, 0.16], [0.5, 0.34], [0.34, 0.6]], 8, (i, j) => (j < 2 ? 'gold' : 'metalDark'));
  glow(k, () => k.lathe([0, 0, B + H + 1.82], [[0.2, 0], [0.42, 0.45], [0.24, 1.0], [0, 1.6]], 6, (i, j) => (j === 1 ? 'yellow' : j === 2 ? 'orange' : 'yellow'), { cap: false, twist: 0.5 }));
  range(5).forEach(j => { const w = lerp(1.2, 1.52, j / 4), o = j % 2 ? 0.05 : 0; k.box([0, 0, B + 0.2 + j * 0.4], [(w + o) * 2, (w + o) * 2, 0.42], j % 2 ? 'plankLight' : 'plank', { bevel: 0.09 }); });
  sweep(k, [[1, 1], [-1, 1], [-1, -1], [1, -1]].flatMap(([x, y]) => (x * y > 0 ? [[x * 1.52, y * 1.16], [x * 1.16, y * 1.52]] : [[x * 1.16, y * 1.52], [x * 1.52, y * 1.16]])).map(p => [...p, B + H + 0.08]), () => ngon(0.2, 6), 'red', { closed: true, side: [0, 0, 1] });
  k.face([[-1.4, -1.4], [1.4, -1.4], [1.4, 1.4], [-1.4, 1.4]].map(p => [...p, B + H + 0.03]), 'timberDark', -0.3);
  for (const s of [-1, 1]) k.at([0, s * 1.6, B + 1.15], s < 0 ? FRONT : BACK, () => { prism(k, ngon(0.55, 8), 0.14, 'roofBlue', { bevel: 0.05, back: false, side: 'gold' }); k.at([0, 0, 0.09], null, () => prism(k, crown(0.62, 0.5), 0.1, 'gold', { bevel: 0.03, back: false })); });
  return k;
}

// ---------------------------------------------------------------- jumps, boost, bridges
function kicker(name, W, L, lip, n, paint, seed) {
  const k = new Kit(name, seed), h = y => lip * (Math.max(0, y) / L) ** 1.84, P = L / 3, slope = 0.55, edge = 0.55, g = Math.min(0.06, L / n * 0.1);
  const lines = range(12).flatMap(i => [i * P, i * P + P * 0.5]);
  for (let i = 0; i < n; i++) { // each plank: a flat painted top between two V grooves
    const a = (L * i) / n, b = (L * (i + 1)) / n, a1 = i ? a + g : a, b1 = i < n - 1 ? b - g : b, wood = k.rand() < 0.5 ? 'plank' : 'plankLight', worn = k.rand() * 0.08, z = y => lerp(h(a), h(b), (y - a) / (b - a));
    for (const s of [1, -1]) paintFlat(k, s > 0 ? [[0, a1], [W, a1], [W, b1], [0, b1]] : [[-W, a1], [0, a1], [0, b1], [-W, b1]], [[1, 0, s * (W - edge)], ...lines.map(c => [s * slope, 1, c])], ([x, y]) => (Math.abs(x) > W - edge ? wood : (y + slope * Math.abs(x)) % P < P * 0.5 ? [paint, worn] : ['white', -worn]), ([x, y]) => [x, y, z(y)]);
    if (i) k.face([[-W, a, h(a) - 0.05], [W, a, h(a) - 0.05], [W, a1, z(a1)], [-W, a1, z(a1)]], 'timber'); if (i < n - 1) k.face([[-W, b1, z(b1)], [W, b1, z(b1)], [W, b, h(b) - 0.05], [-W, b, h(b) - 0.05]], 'timber');
  }
  const ys = range(9).map(i => (L * i) / 8), under = ys.filter(y => h(y) > 0.25);
  loft(k, under.map(y => [[W, y, h(y) - 0.2], [-W, y, h(y) - 0.2]]), (i, j) => (j ? null : 'timber'), { cap: [false, false], lift: -0.25 });
  k.face([[W, L, lip], [-W, L, lip], [-W, L, lip - 0.2], [W, L, lip - 0.2]], 'plankLight', 0.1);
  const posts = [0.4, 0.62, 0.82, 0.975].map(t => t * L);
  both(k, () => {
    sweep(k, ys.map((y, i) => [W + 0.11, i === 8 ? y + 0.06 : y, h(y) - 0.12]), () => rect(0.11, 0.17, 0.045), paint, { lift: (i, j) => (j % 2 ? 0 : 0.14) }); // curved cheek board
    posts.forEach((y, i) => {
      const x = W - 0.16, top = h(y) - 0.2; beam(k, [x, y, 0], [x, y, top], 0.28, 0.28, 'timber', 0.05, { cap: [false, false] });
      if (i) { const p = posts[i - 1]; beam(k, [x + 0.05, p, 0.2], [x + 0.05, y, top - 0.15], 0.16, 0.2, 'plank'); if (i > 1) beam(k, [x - 0.05, p, h(p) - 0.35], [x - 0.05, y, 0.25], 0.14, 0.18, 'timberDark'); }
    });
    beam(k, [W - 0.16, L * 0.4, 0.12], [W - 0.16, L + 0.12, 0.12], 0.36, 0.24, 'timberDark', 0.05);
    const y = posts[3]; beam(k, [W - 0.3, y + 0.05, 0.25], [0.12, y + 0.05, lip - 0.45], 0.16, 0.2, 'plank'); beam(k, [0.12, y - 0.1, 0.25], [W - 0.3, y - 0.1, lip - 0.45], 0.16, 0.2, 'timberDark');
    flag(k, [W + 0.42, L - 0.3, Math.max(0, lip - 1.2)], 3.1, 1.15, paint); beam(k, [W + 0.1, L - 0.3, lip - 0.45], [W + 0.5, L - 0.3, lip - 0.45], 0.2, 0.2, 'timberDark', 0.04);
  });
  beam(k, [0, posts[3], 0], [0, posts[3], lip - 0.2], 0.3, 0.3, 'timber', 0.05, { cap: [false, false] }); beam(k, [-W + 0.2, posts[3], lip - 0.42], [W - 0.2, posts[3], lip - 0.42], 0.24, 0.3, 'timber', 0.05); beam(k, [-W + 0.1, posts[3], 0.13], [W - 0.1, posts[3], 0.13], 0.24, 0.22, 'timberDark', 0.04);
  k.v = k.v.map(p => [p[0], p[1], Math.max(0, p[2])]);
  return k;
}
function boostPad() {
  const k = new Kit('BoostPad', 41), c = 0.45, o = [[-3 + c, -3], [3 - c, -3], [3, -3 + c], [3, 3 - c], [3 - c, 3], [-3 + c, 3], [-3, 3 - c], [-3, -3 + c]];
  k.at([0, 0, 0.0], null, () => prism(k, o, 0.09, 'ink', { bevel: 0.025, back: false, side: 'purple' })); k.v = k.v.map(p => [p[0], p[1], Math.max(0, p[2])]);
  const chev = (y, w, t, d) => [[0, y + d], [-w, y], [-w, y - t], [0, y + d - t], [w, y - t], [w, y]];
  [['orange', -1.15], ['yellow', 0.35], ['white', 1.85]].forEach(([q, y], i) => k.at([0, 0, 0.04], null, () => prism(k, chev(y - 0.05, 2.2, 0.85, 0.85), 0.04, q, { bevel: 0.018, back: false, side: i === 2 ? 'yellow' : 'orange', glow: true })));
  both(k, () => k.at([2.62, 0, 0.04], null, () => prism(k, [[-0.09, -2.1], [0.09, -2.3], [0.09, 2.3], [-0.09, 2.1]], 0.04, 'teal', { bevel: 0.018, back: false, glow: true })));
  return k;
}
/** A plank or paving slab with chamfered top edges and no underside. */
function slab(k, x0, x1, y0, y1, z, th, b, color, { lift = 0, ends = true } = {}) {
  const T = [[x0 + b, y0 + b], [x1 - b, y0 + b], [x1 - b, y1 - b], [x0 + b, y1 - b]].map(p => k.vert([...p, z])), M = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(p => k.vert([...p, z - b])), B = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(p => k.vert([...p, z - th]));
  k.poly(T, color, lift); range(4).forEach(i => { const j = (i + 1) % 4; k.poly([M[i], M[j], T[j], T[i]], color, lift + 0.16); if (ends && i % 2) k.poly([B[i], B[j], M[j], M[i]], color, lift); });
}
function bridgeWood() {
  const k = new Kit('BridgeWood', 51), n = 16, X = 4.6;
  range(n).forEach(i => slab(k, -4.5 - k.rand() * 0.14, 4.5 + k.rand() * 0.14, -6 + (i * 12) / n, -6 + ((i + 1) * 12) / n, 0, 0.2, 0.045, i % 5 === 2 ? 'timber' : i % 2 ? 'plank' : 'plankLight', { lift: (k.rand() - 0.5) * 0.12 }));
  k.face([[-4.5, 6, -0.17], [4.5, 6, -0.17], [4.5, -6, -0.17], [-4.5, -6, -0.17]], 'timberDark', -0.1);
  for (const x of [-3, 0, 3]) beam(k, [x, -6, -0.47], [x, 6, -0.47], 0.42, 0.62, 'timber', 0.07, { cap: [false, false] });
  for (const y of [-4, 0, 4]) {
    beam(k, [-4.95, y, -0.95], [4.95, y, -0.95], 0.44, 0.5, 'timberDark', 0.08);
    both(k, () => {
      sweep(k, [[X + 0.16, y, -1.05], [X + 0.12, y, 0.2], [X + 0.06, y, 1.25]], (t, i) => rect([0.17, 0.2, 0.15][i], [0.17, 0.2, 0.15][i], 0.06), 'timber'); // post leans in, stands on the cross beam
      k.lathe([X + 0.06, y, 1.23], [[0.26, 0], [0.27, 0.1], [0, 0.4]], 6, 'roofRed', { rot: [0, 0, 30] });
      for (const z of [0.55, 1.02]) k.lathe([X + 0.08, y, z - 0.1], [[0.23, 0], [0.27, 0.05], [0.27, 0.14], [0.23, 0.19]], 6, 'plankLight', { cap: false }); // rope wraps
      beam(k, [X + 0.14, y, -0.85], [2.95, y, -0.3], 0.18, 0.2, 'timber');
    });
  }
  both(k, () => { for (const [z, sag] of [[1.02, 0.26], [0.55, 0.2]]) sweep(k, range(13).map(i => { const y = -6 + i, t = ((((y + 4) % 4) + 4) % 4) / 4; return [X + 0.07, y, z - sag * 4 * t * (1 - t)]; }), () => ngon(0.065, 4), 'plankLight', { cap: [false, false], lift: i => (i % 2 ? 0.08 : -0.08) }); });
  for (const y of [-2, 2]) { beam(k, [-3, y - 1.8, -0.72], [3, y + 1.8, -0.72], 0.16, 0.14, 'timberDark'); }
  return k;
}
/** Coursed stone painted across a flat quad (counter-clockwise from outside): staggered joints, odd stones picked out. */
function masonry(k, q, rows, cols, { base = 'stone', odd = 0.22 } = {}) {
  const at = (u, v) => mix(mix(q[0], q[1], u), mix(q[3], q[2], u), v);
  for (let r = 0; r < rows; r++) { const cut = [0, ...range(cols).map(i => (i + (r % 2 ? 0.5 : 1)) / cols + (k.rand() - 0.5) * 0.12 / cols).filter(u => u > 0.02 && u < 0.98), 1]; cut.slice(1).forEach((u, i) => { const p = k.rand(); k.face([at(cut[i], r / rows), at(u, r / rows), at(u, (r + 1) / rows), at(cut[i], (r + 1) / rows)], p < odd * 0.7 ? 'stoneWarm' : p < odd ? 'stoneDark' : base, (k.rand() - 0.5) * 0.16); }); }
}
function bridgeStone() {
  const k = new Kit('BridgeStone', 52), X = 4.85, R = 5.4, S = -8.2, N = 12, arch = range(N + 1).map(i => { const a = Math.PI * (1 - i / N); return [Math.cos(a) * R, S + Math.sin(a) * R * 1.08]; }), top = -0.55;
  // Paving: broken courses of big slabs.
  range(8).forEach(j => { const cut = j % 2 ? [-4.75, -2.6, 0.2, 2.6, 4.75] : [-4.75, -3.4, -1.1, 1.4, 3.4, 4.75]; cut.slice(1).forEach((x, i) => slab(k, cut[i], x, -8 + j * 2, -6 + j * 2, 0, 0.12, 0.05, (i + j * 2) % 5 === 1 ? 'stoneWarm' : (i * 3 + j) % 7 === 2 ? 'rockWarm' : 'stone', { ends: false, lift: (k.rand() - 0.5) * 0.12 })); });
  // Pier tiers, top to bottom: [top z, bottom z, out at top, out at bottom]. Each steps out over the one above.
  const tiers = [[S, -13.4, 0, 0.2], [-14.1, -19.6, 0.42, 0.68], [-20.1, -26, 0.95, 1.3]], ledge = 0.24;
  both(k, () => {
    arch.slice(1).forEach(([y, z], i) => { const [a, b] = arch[i]; const n = Math.max(1, Math.round((top - Math.max(z, b)) / 1.5)); for (let r = 0; r < n; r++) { const f = r / n, g = (r + 1) / n; k.face([[X, a, lerp(b, top, f)], [X, y, lerp(z, top, f)], [X, y, lerp(z, top, g)], [X, a, lerp(b, top, g)]], (i * 5 + r * 3) % 7 === 1 ? 'stoneWarm' : 'stone', ((i * 7 + r * 5) % 5 - 2) * 0.035); } });
    for (const s of [-1, 1]) {
      const F = (p, ...o) => k.face(s > 0 ? p : [...p].reverse(), ...o), M = (p, ...o) => masonry(k, s > 0 ? p : [p[1], p[0], p[3], p[2]], ...o);
      F([[X, s * 8, top], [X, s * R, top], [X, s * R, S], [X, s * 8, S]], 'stone');
      tiers.forEach(([z1, z0, a, b], i) => {
        // Outer side, then the side inside the arch (half of it; mirrored for the rest).
        M([[X + b, s * (R - b * 0.8), z0], [X + b, s * 8, z0], [X + a, s * 8, z1], [X + a, s * (R - a * 0.8), z1]].map(p => p), 3, 2);
        M([[0, s * (R - b * 0.8), z0], [X + b, s * (R - b * 0.8), z0], [X + a, s * (R - a * 0.8), z1], [0, s * (R - a * 0.8), z1]], 3, 2);
        if (i) { const [, pz, , pb] = tiers[i - 1], x0 = X + pb, y0 = R - pb * 0.8, x1 = X + a, y1 = R - a * 0.8; // sloping weathered ledge
          if (i === 1) { // the string course: a proud band all the way round
            for (const [u0, v0, u1, v1, l] of [[a + 0.06, z1, a + ledge, z1 + 0.12, -0.12], [a + ledge, z1 + 0.12, a + ledge, pz - 0.22, 0.08], [a + ledge, pz - 0.22, pb, pz, 0.22]]) { F([[X + u0, s * (R - u0 * 0.8), v0], [X + u0, s * 8, v0], [X + u1, s * 8, v1], [X + u1, s * (R - u1 * 0.8), v1]], 'stoneWarm', l); F([[0, s * (R - u0 * 0.8), v0], [X + u0, s * (R - u0 * 0.8), v0], [X + u1, s * (R - u1 * 0.8), v1], [0, s * (R - u1 * 0.8), v1]], 'stoneWarm', l); }
          } else { F([[x1, s * y1, z1], [x1, s * 8, z1], [x0, s * 8, pz], [x0, s * y0, pz]], 'stoneWarm', 0.16); F([[0, s * y1, z1], [x1, s * y1, z1], [x0, s * y0, pz], [0, s * y0, pz]], 'stoneWarm', 0.16); } }
        // Quoins: long and short corner stones, standing proud.
        range(2).forEach(q => { const t = (q + 0.5) / 2, o = lerp(a, b, t), z = lerp(z1, z0, t), long = (q + i) % 2; k.box([X + o - (long ? 0.42 : 0.7) + 0.13, s * (R - o * 0.8 + (long ? 0.7 : 0.42) - 0.13), z], [long ? 0.84 : 1.4, long ? 1.4 : 0.84, 1.15], q % 2 ? 'stoneWarm' : 'stone', { bevel: 0.09 }); });
      });
      // Half a buttress; the next bay brings the other half.
      const block = (x, y0, z0, z1, c, l = 0, tx = x, ty = y0, rows = 0) => { const lo = [[X - 0.15, s * y0], [x, s * y0], [x, s * 8], [X - 0.15, s * 8]].map(p => [...p, z0]), hi = [[X - 0.15, s * ty], [tx, s * ty], [tx, s * 8], [X - 0.15, s * 8]].map(p => [...p, z1]); if (rows) { M([lo[0], lo[1], hi[1], hi[0]], rows, 1); M([lo[1], lo[2], hi[2], hi[1]], rows, 1); } else { F([lo[0], lo[1], hi[1], hi[0]], c, l); F([lo[1], lo[2], hi[2], hi[1]], c, l); } F(hi, c, l + 0.14); F([...lo].reverse(), c, l); F([lo[2], lo[3], hi[3], hi[2]], c, l); if (z1 > 0) F([lo[3], lo[0], hi[0], hi[3]], c, l); };
      block(7.3, 6.0, -26, -20.1, 'stoneDark', 0, 6.9, 6.2, 3); block(6.65, 6.35, -20.1, -14.0, 'stone', 0, 6.3, 6.5, 3); block(6.55, 6.3, -14.0, -13.4, 'stoneWarm', 0.06); block(6.05, 6.65, -13.4, -8.3, 'stone', 0, 5.85, 6.8, 2); block(6.15, 6.55, -8.3, -7.75, 'stoneWarm', 0.06); block(5.68, 6.9, -7.75, -0.6, 'stone', 0, 5.62, 6.95, 3); block(5.8, 6.75, -0.6, 1.15, 'stoneWarm'); block(5.98, 6.55, 1.15, 1.42, 'stoneWarm', 0.12); block(5.84, 6.7, 1.42, 2.05, 'roofBlue', 0, 5.3, 7.7);
    }
    // Cornice on corbels, parapet, coping.
    k.box([5.02, 0, -0.42], [0.75, 13.5, 0.3], 'stoneWarm', { bevel: 0.07 }); for (const y of [-5.6, -3.4, -1.7, 1.7, 3.4, 5.6]) k.box([5.0, y, -0.78], [0.5, 0.5, 0.5], 'stone', { bevel: 0, taper: [1, 1] });
    range(5).forEach(i => k.box([5, -5.4 + i * 2.7, 0.27], [0.46, 2.62, 1.1], i % 2 ? 'stone' : 'stoneWarm', { bevel: 0 }));
    range(3).forEach(i => k.box([5, -4.5 + i * 4.5, 0.9], [0.66, 4.44, 0.2], 'stoneWarm', { bevel: 0.06 }));
    // Voussoirs stand proud of the wall, keystone in gold.
    range(11).forEach(i => { const key = i === 5, a0 = Math.PI * (1 - (i + 0.04) / 11), a1 = Math.PI * (1 - (i + 0.96) / 11), r1 = R + (key ? 1.75 : i % 2 ? 1.35 : 1.1), p = (a, r) => [Math.cos(a) * r, S + Math.sin(a) * r * 1.08]; k.at([X + (key ? 0.16 : 0.06), 0, 0], SIDE, () => prism(k, [p(a0, r1), p(a0, R - 0.06), p(a1, R - 0.06), p(a1, r1)], key ? 0.5 : 0.36, key ? 'gold' : i % 2 ? 'stoneWarm' : 'stoneDark', { bevel: 0.07, back: false })); });
    for (const [y, z, w, h, c] of [[-5.9, -3.1, 1.0, 0.55, 'stoneDark'], [-5.3, -2.0, 1.2, 0.6, 'stoneWarm'], [5.6, -1.9, 1.2, 0.6, 'stoneDark'], [6.0, -4.3, 0.9, 0.6, 'stoneWarm']]) k.box([X + 0.02, y, z], [0.24, w, h], c, { bevel: 0.07 });
  });
  for (let i = 0; i < N; i++) { const [a, b] = arch[i], [c, d] = arch[i + 1], cut = i % 2 ? [-X, -1.8, 1.8, X] : [-X, 0, X]; cut.slice(1).forEach((x, n) => k.face([[x, a, b], [cut[n], a, b], [cut[n], c, d], [x, c, d]], (i + n) % 4 === 0 ? 'stone' : 'stoneDark', ((i + n) % 3) * 0.05)); }
  for (const s of [-1, 1]) { k.box([0, s * 5.42, S + 0.1], [9.9, 0.5, 0.5], 'stoneWarm', { bevel: 0.1 }); const p = [[X, s * 8, -0.1], [X + 1.3, s * 8, -26], [-X - 1.3, s * 8, -26], [-X, s * 8, -0.1]]; k.face(s > 0 ? p : [...p].reverse(), 'stoneDark'); }
  k.blob([5.3, -6.0, -0.75], [0.5, 1.1, 0.7], 'leaf', { detail: 0, rough: 0.3 }); k.blob([5.25, -5.4, -1.7], [0.4, 0.6, 0.9], 'leaf', { detail: 0, rough: 0.3 }); k.blob([-5.3, 5.8, -0.9], [0.5, 1.0, 0.8], 'leaf', { detail: 0, rough: 0.3 });
  return k;
}

// ---------------------------------------------------------------- the dragon
const SPINE = [[-26, 1], [-12, 4.5], [0, 8.2], [14, 10.6], [32, 11.4], [50, 11], [62, 9.6]];
/** Height of the grind line: cubic Hermite through SPINE, slope at each point = the chord across its neighbours. */
export function ridge(y) {
  const n = SPINE.length, m = i => { const a = SPINE[Math.max(0, i - 1)], b = SPINE[Math.min(n - 1, i + 1)]; return (b[1] - a[1]) / (b[0] - a[0]); };
  const i = Math.max(0, Math.min(n - 2, SPINE.findIndex((p, j) => j < n - 1 && y < SPINE[j + 1][0]))), j = y >= 62 ? n - 2 : i, [y0, z0] = SPINE[j], [y1, z1] = SPINE[j + 1], h = y1 - y0, t = (y - y0) / h;
  return (2 * t ** 3 - 3 * t * t + 1) * z0 + (t ** 3 - 2 * t * t + t) * h * m(j) + (-2 * t ** 3 + 3 * t * t) * z1 + (t ** 3 - t * t) * h * m(j + 1);
}
function dragon() {
  const k = new Kit('Dragon', 61), B = 'bone', S = 'boneShade';
  const hex = (a, b) => [[a, 0], [a * 0.55, b], [-a * 0.55, b], [-a, 0], [-a * 0.5, -b * 0.6], [a * 0.5, -b * 0.6]]; // a flattened bone: proud outside, hollow inside
  // ---- backbone: big separate blocks under one exact line, darker discs between them, a plate out to each side
  const PITCH = 2.63, line = y => (y <= 62 ? ridge(y) : 9.6 - 0.1 * (y - 62)), deep = (y, z) => (y < -8 ? Math.min(z + 0.15, 1.9) : y < 0 ? lerp(0.12, 1.9, Math.max(0, -y - 2.2) / 6) : y < 1.2 ? 0.13 : Math.min(1.95, z - 8.07));
  const block = (a, b, w, d, reach, moss) => {
    const U = unit([b[1] - a[1], a[0] - b[0], 0]), side = (p, s) => [p[0] + U[0] * s, p[1] + U[1] * s, p[2]], d2 = val(d, b), d1 = val(d, a);
    const ring = (t, q, drop) => { const p = mix(a, b, t), D = lerp(d1, d2, t); return [[0.34, 0], [w * 0.92 * q, -0.3 * D], [w * q, -0.64 * D], [w * 0.5 * q, -D], [-w * 0.5 * q, -D], [-w * q, -0.64 * D], [-w * 0.92 * q, -0.3 * D], [-0.34, 0]].map(([u, v]) => add(side(p, u * (w < 0.6 ? w / 0.6 : 1)), [0, 0, v * (drop ? 0.94 : 1) - drop])); };
    loft(k, [ring(0, 0.84, 0.02), ring(0.24, 1, 0), ring(1, 0.78, 0.015)], (i, j) => (j === 3 || (j > 1 && j < 5 && i) ? S : moss && j === 0 ? 'leaf' : B), { capColor: S, lift: (i, j) => (j === 7 ? 0.2 : j === 0 || j === 6 ? 0.08 : 0) });
    if (reach) for (const s of [-1, 1]) { const m = mix(a, b, 0.55), D = lerp(d1, d2, 0.5), T = unit(sub(b, a)), z = -Math.min(0.55, D * 0.36), h = Math.min(0.24, D * 0.2), at = (u, back) => add(side(m, s * u), [T[0] * back, T[1] * back, z + T[2] * back]); const pts = [[at(w * 0.7, 0), 0.8, h], [at(w + reach, -1.0), 0.36, h * 0.45]]; loft(k, pts.map(([p, l, t]) => [[l, -t], [l, t], [-l, t], [-l, -t]].map(([v, y]) => [p[0] + T[0] * v, p[1] + T[1] * v, p[2] + T[2] * v + y])).map(r => (s > 0 ? r : [...r].reverse())), (i, j) => (j === 1 ? (moss && s > 0 ? 'leaf' : B) : S), { cap: [false, true], capColor: S, lift: (i, j) => (j === 1 ? 0.1 : 0) }); }
  };
  const disc = [];
  for (let m = -12; m <= 22; m++) {
    const y = 4.6 + m * PITCH, a = [0, y - PITCH * 0.42, 0], b = [0, y + PITCH * 0.42, 0]; a[2] = line(a[1]); b[2] = line(b[1]);
    const w = 1.5 * Math.min(1, 0.66 + (y + 27) / 60) * (y > 60 ? 0.92 : 1); block(a, b, w, p => deep(p[1], p[2]), y > 61 ? 0 : y < -20 ? 0.9 : y < -6 ? 1.6 : y < 3 ? 2.6 : 1.75, m % 7 === 3);
    for (const p of [a, b]) disc.push([p, w * 0.62, deep(p[1], p[2])]);
  }
  loft(k, disc.map(([p, w, d]) => { const t = 0.028; return [[0.24, -t], [w, -d * 0.5], [w * 0.5, -d * 0.9], [-w * 0.5, -d * 0.9], [-w, -d * 0.5], [-0.24, -t]].map(([u, v]) => add(p, [u, 0, v])); }), S, { lift: -0.22 });
  for (let m = -11; m <= -5; m++) { const y = 4.6 + m * PITCH, z = line(y) - deep(y, line(y)) + 0.1; if (z > 0.5) spike(k, [0, y + 0.3, z], [0, y - 1.3, z - Math.min(2, z)], 0.6, S, { sides: 4 }); } // chevrons under the tail
  // ---- the tail ploughs into the dirt
  const drag = smooth([[0, -28.3, 0.86], [0.7, -33, 0.72], [3.4, -38.5, 0.6], [7.6, -43, 0.5], [12.4, -45.6, 0.36], [16.6, -45.4, 0.2]], 2);
  drag.slice(1).forEach((b, i) => { const a = drag[i], t = i / 10, w = lerp(0.95, 0.34, t); block(mix(b, a, 0.05), mix(b, a, 0.86), w, lerp(1.1, 0.5, t), i < 8 ? 0.85 - t * 0.4 : 0, i === 4); });
  for (const s of [-1, 1]) { // furrow walls thrown up each side
    const path = drag.slice(0, 11), R = path.map((p, i) => { const q = path[Math.min(10, i + 1)], o = path[Math.max(0, i - 1)], U = unit([q[1] - o[1], o[0] - q[0], 0]), t = i / 10, w = lerp(1.05, 0.5, t), h = (i === 0 ? 0.02 : (0.62 - t * 0.2) * (i % 2 ? 1.15 : 0.75)), at = (u, z) => [p[0] + U[0] * u * s, p[1] + U[1] * u * s, z]; return [at(w * 0.7, 0.02), at(w + 0.75, h), at(w + 1.9 + (i % 3) * 0.35, -0.04)]; });
    for (let i = 0; i < 10; i++) for (let j = 0; j < 2; j++) { const q = [R[i][j], R[i + 1][j], R[i + 1][j + 1], R[i][j + 1]]; for (const t of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]]) faceOut(k, t, [q[0][0], q[0][1], -40], j ? 'dirt' : 'dirtDark', j ? 0.05 : 0); }
  }
  for (const [x, y, r] of [[2.6, -31, 0.42], [-1.6, -36, 0.55], [5.2, -44, 0.5], [10.6, -41.6, 0.4]]) k.blob([x, y, r * 0.35], [r, r * 0.8, r * 0.7], 'dirtDark', { detail: 0, rough: 0.2, flat: -r * 0.4 });
  for (const [a, l] of [[-38, 3.6], [2, 4.6], [44, 3.6]]) { const r = a * Math.PI / 180; spike(k, [16.6, -45.4, 0.25], [16.6 + Math.cos(r) * l, -45.4 + Math.sin(r) * l, 0.3], 0.75, B, { sides: 4, bend: [0, 0, 0.55] }); } // tail blades
  // ---- ribs: broad blades at the spine, narrowing as they swing down, tips curled in under the belly
  const rib = (i, broken) => {
    const y = 4.6 + i * PITCH * 2, z = ridge(y) - 0.75, g = 1 + 0.17 * Math.sin((Math.PI * (y - 1)) / 60), j = () => (k.rand() - 0.5) * 0.3;
    let p = [[0.7, 0, Math.max(8.42, z)], [4.0, -0.15, Math.max(8.45, z)], [7.3, -0.6, Math.max(8.7, z - 0.75)], [9.2 * g, -1.4, 7.0], [9.95 * g, -2.4, 4.5], [9.55 * g, -3.2, 2.0], [7.7 * g, -3.7, -0.2]].map(([x, d, zz], n) => [x, y + d + (n > 2 ? j() : 0), zz]);
    const W = [0.95, 1.3, 1.42, 1.28, 1.05, 0.78, 0.24], T = [0.46, 0.5, 0.62, 0.66, 0.58, 0.44, 0.14], moss = i % 4 === 1; if (broken) { p = [...p.slice(0, 4), mix(p[3], p[4], 0.5)]; W[4] = 0.8; T[4] = 0.4; }
    sweep(k, p, (t, n) => hex(W[n], T[n]), (n, s) => (moss && ((s === 1 && n < 3) || (s === 0 && n === 1)) ? (n === 2 ? 'leafLight' : 'leaf') : s > 2 ? S : B), { side: n => [0, 1, n < 3 ? (ridge(y + 1) - ridge(y - 1)) / 2 : 0], lift: (n, s) => (s === 1 ? 0.14 : s === 4 ? -0.12 : 0), cap: [false, true], capColor: S });
    if (broken) for (const d of [-0.42, 0.05, 0.45]) spike(k, add(p[4], [0, d, 0.1]), add(p[4], [0.15, d * 1.3, -1.0 + d * 0.8]), 0.34, B, { sides: 4 });
  };
  range(11).forEach(i => { rib(i, i === 3); flip(k, () => rib(i, i === 7)); });
  for (const [x, y, z, r] of [[6.6, 9.6, 9.35, 1.0], [-4.4, 30.4, 11.1, 1.15], [5.2, 30.8, 11.0, 0.9], [-6.4, 51.6, 10.5, 1.0]]) k.blob([x, y, z], [r * 1.3, r * 0.95, r * 0.4], 'leafLight', { detail: 0, rough: 0.2 });
  // ---- limbs
  const bone = (a, b, r, { bend = [0, 0, 0], r2 = r * 0.85, sides = 6 } = {}) => { const p = t => add(mix(a, b, t), mul(bend, 4 * t * (1 - t))); sweep(k, [p(0), p(0.1), p(0.3), p(0.72), p(0.9), p(1)], (t, i) => ngon([r * 1.15, r * 1.6, r * 0.85, r2 * 0.85, r2 * 1.6, r2 * 1.1][i], sides), i => (i === 1 || i === 2 || i === 3 ? B : S), { side: [0.3, 0.2, 1] }); };
  both(k, () => {
    // Hips: a fan of bone, then a crouched leg and a planted claw.
    sweep(k, [[1.0, -2.2, 7.2], [4.4, -3.2, 6.75], [8.0, -4.4, 6.35], [10.0, -5.2, 5.2]], (t, i) => hex([1.3, 2.9, 2.6, 1.2][i], [0.24, 0.4, 0.55, 0.85][i]), (i, s) => (s > 2 ? S : B), { side: [0, 1, 0.3], lift: (i, s) => (s === 1 ? 0.12 : 0) });
    bone([10.2, -5.0, 5.0], [14.6, 4.2, 5.4], 0.98, { bend: [0.3, 0, 0.9] }); bone([14.6, 4.4, 5.0], [15.0, -7.2, 1.5], 0.74, { bend: [0.3, 0, -0.4] });
    for (const d of [-1, 0, 1]) spike(k, [15.0 + d * 0.5, -6.8, 1.1], [15.0 + d * 2.3, -2.2 - Math.abs(d) * 0.7, 0.05], 0.62, B, { sides: 5, bend: [0, 0, 0.95], tip: 'timber' });
    // Shoulder blade, then the wing arm folded back and its long fingers trailing to the ground.
    sweep(k, [[4.6, 59.4, 9.7], [8.2, 55.4, 10.2], [11.2, 50.4, 9.8], [13.0, 46.2, 7.8]], (t, i) => hex([1.0, 3.1, 2.5, 1.2][i], [0.26, 0.42, 0.5, 0.8][i]), (i, s) => (s > 2 ? S : i === 1 && s === 1 ? 'leaf' : B), { side: [0.35, 1, 0.3], lift: (i, s) => (s === 1 ? 0.12 : 0) });
    bone([13.2, 46.2, 7.6], [16.6, 34.6, 14.6], 1.05, { bend: [0.8, 0, 0.4] }); bone([16.6, 34.8, 14.6], [17.6, 54.4, 9.4], 0.78, { bend: [0.8, 0, 1.0] });
    spike(k, [17.6, 54.4, 9.8], [17.0, 59.4, 13.0], 0.85, B, { bend: [0, 0.9, -0.7], tip: 'timber' }); spike(k, [16.6, 34.4, 14.8], [16.9, 31.0, 17.4], 0.7, B, { sides: 5 });
    [[15.6, 33, 0, 4.6, 0.9], [17.2, 22.5, 0, 6.4, 2.0], [17.6, 11, 0, 7.6, 3.2]].forEach(([x, y, z, b, o], i) => { const a = [17.6, 54.2, 9.2 - i * 0.2]; sweep(k, range(6).map(n => { const t = n / 5, h = Math.sin(t * Math.PI); return add(mix(a, [x, y, z], t), [o * h, 0, b * h]); }), (t, n) => ngon(lerp(0.74, 0.2, t) * (n === 2 ? 1.45 : 1), 5), n => (n === 1 || n === 4 ? S : B), { side: [0, 0.2, 1] }); });
  });
  // ---- skull. Half rings from the crown round to the roof of the mouth: [y, crown z, brow, cheek, lip, gum, palate z]
  const R = [[66, 10.0, [3.6, 10.3], [6.4, 10.0], [6.5, 8.5], [4.8, 7.9], 7.7], [69, 12.2, [5.6, 13.4], [8.7, 11.2], [8.4, 8.6], [6.3, 8.0], 7.8], [72.4, 14.0, [6.2, 15.9], [8.9, 11.7], [8.2, 8.9], [6.2, 8.3], 8.0], [76.6, 13.9, [4.6, 14.9], [7.6, 11.9], [7.6, 9.4], [5.8, 8.9], 8.7], [79.8, 13.2, [3.2, 13.8], [6.2, 12.4], [6.9, 10.1], [5.3, 9.6], 9.5], [82.4, 14.4, [3.4, 15.0], [5.8, 13.6], [6.5, 11.0], [4.8, 10.5], 10.4], [84, 13.5, [2.2, 13.6], [4.4, 12.9], [4.9, 11.4], [3.6, 11.0], 10.9]]
    .map(([y, t, ...r]) => { const p = r.pop(); return [[0, y, t], ...r.map(([x, z]) => [x, y, z]), [0, y, p]]; });
  both(k, () => {
    for (let s = 0; s < R.length - 1; s++) for (let j = 0; j < 5; j++) {
      const q = [R[s][j], R[s + 1][j], R[s + 1][j + 1], R[s][j + 1]], c = [0, (q[0][1] + q[1][1]) / 2, 10.4 + s * 0.25], eye = j === 1 && s === 2, hole = eye || (j === 1 && s === 4) || (j === 2 && s === 1);
      if (!hole) { const col = j > 2 ? S : j === 0 && s === 1 ? 'leaf' : B; faceOut(k, [q[0], q[1], q[2]], c, col, j === 0 ? 0.1 : 0); faceOut(k, [q[0], q[2], q[3]], c, col === 'leaf' ? B : col); continue; }
      const m = mul(q.reduce(add), 0.25), inn = q.map(p => mix(p, m, eye ? 0.14 : 0.36)), back = q.map(p => add(mix(p, m, 0.42), eye ? [-2.0, 0, -0.7] : [-0.9, 0, -0.45])), dir = sub(m, c);
      range(4).forEach(i => { const n = (i + 1) % 4; faceOut(k, [q[i], q[n], inn[n], inn[i]], c, B, 0.1); const w = [inn[i], inn[n], back[n], back[i]], cc = mul(add(inn[0], inn[2]), 0.5), nn = cross(sub(w[1], w[0]), sub(w[2], w[0])); k.face(dot(nn, sub(mul(w.reduce(add), 0.25), add(cc, mul(unit(dir), -0.6)))) > 0 ? [...w].reverse() : w, eye ? 'ink' : 'timberDark', eye ? 0 : -0.2); });
      faceOut(k, back, c, 'ink', -0.1);
      if (eye) glow(k, () => { const o = add(m, [-0.75, 0.1, -0.35]); k.blob(o, [0.95, 1.65, 1.35], 'teal', { detail: 1, rough: 0.03 }); k.blob(add(o, [0.62, 0.3, 0.12]), [0.5, 0.72, 0.66], 'ice', { detail: 0, rough: 0 }); });
    }
    // A brow like a shelf, scowling down toward the nose.
    sweep(k, [[5.0, 68.4, 13.6], [7.1, 71.6, 16.0], [7.0, 75.2, 15.2], [5.0, 79.2, 13.4]], (t, i) => hex([0.4, 1.35, 1.3, 0.35][i], [0.3, 0.85, 0.8, 0.2][i]), (i, s) => (s > 2 ? S : B), { side: [1, 0, -0.45], lift: (i, s) => (s === 1 ? 0.16 : 0) });
    const horn = (p, r, sides, n0) => { const q = smooth(p, n0), n = q.length - 1; sweep(k, q, (t, i) => ngon(i === n ? 0 : r * (1 - 0.76 * t) * (i % 2 ? 1.06 : 0.9), sides), i => (i > n * 0.62 ? (i % 2 ? 'timber' : 'timberDark') : i % 2 ? S : B), { side: [0.2, 0, 1], cap: [true, false] }); };
    horn([[5.6, 70.6, 13.4], [8.0, 66.4, 17.0], [11.2, 60.0, 19.6], [13.8, 52.8, 20.2], [14.8, 46.4, 21.8], [14.0, 42.6, 25.0]], 1.75, 7, 2);
    horn([[7.6, 69.6, 11.0], [10.4, 66.4, 11.6], [12.8, 62.4, 13.4], [13.6, 59.4, 16.2]], 0.95, 6, 2);
    spike(k, [2.6, 82.6, 14.6], [3.2, 80.8, 17.2], 0.8, B, { tip: 'timber' }); spike(k, [7.0, 72.8, 16.3], [8.4, 69.8, 18.4], 0.7, B); spike(k, [7.5, 67.0, 5.4], [9.3, 64.4, 4.6], 0.6, B);
    // Hinge and lower jaw, lying either side of the way out.
    sweep(k, [[7.5, 69.6, 8.45], [8.0, 68.0, 6.6], [7.8, 67, 4.0]], (t, i) => hex([1.5, 1.05, 1.2][i], [0.6, 0.5, 0.6][i]), (i, s) => (s > 2 ? S : B), { side: [0, 1, 0] });
    sweep(k, [[7.6, 66.0, 4.8], [7.6, 67.8, 3.7], [7.3, 71, 2.3], [7.1, 76, 1.5], [6.95, 80.4, 1.6], [6.75, 82.6, 1.9], [6.5, 84, 1.4]], (t, i) => rect([0.45, 0.72, 0.8, 0.78, 0.8, 0.8, 0.5][i], [0.8, 1.7, 1.75, 1.45, 1.5, 1.5, 0.8][i], 0.34), (i, j) => (j < 2 || j > 6 ? S : B), { side: [1, 0, 0], lift: (i, j) => (j === 3 || j === 5 ? 0.1 : 0) });
    range(6).forEach(i => { const t = i / 5, y = 70.6 + t * 12.0, L = [1.4, 2.0, 1.7, 2.3, 1.9, 3.4][i], z = [3.8, 3.2, 2.85, 2.8, 3.0, 3.2][i]; spike(k, [7.2 - t * 0.45, y, z], [7.6 - t * 0.4, y + 0.5, z + L], 0.5 + L * 0.09, 'white', { bend: [0.2, 0, 0] }); });
    const lip = t => { const f = t * 5, i = Math.min(4, Math.floor(f)); return mix(R[i + 1][3], R[i + 2][3], f - i); }; // upper teeth follow the lip
    range(8).forEach(i => { const p = lip([0.05, 0.19, 0.33, 0.47, 0.61, 0.74, 0.87, 0.985][i]), L = [1.1, 1.6, 1.4, 2.1, 1.7, 2.3, 3.5, 3.0][i], b = add(p, [-0.5, i === 7 ? -0.6 : 0, 0.3]); spike(k, b, add(b, [0.25, 0.25, -L - 0.3]), 0.48 + L * 0.09, 'white', { bend: [0.22, 0.1, 0] }); });
    spike(k, [1.6, 83.3, 11.4], [1.65, 83.9, 8.7], 0.68, 'white', { bend: [0, 0.12, 0] });
  });
  { const ring = r => [...r, ...r.slice(1, 5).reverse().map(p => [-p[0], p[1], p[2]])]; faceOut(k, ring(R[0]).reverse(), [0, 70, 9], S, -0.1); faceOut(k, ring(R[6]), [0, 80, 11], B); }
  range(3).forEach(i => spike(k, [0, 71 + i * 2.8, [13.0, 13.8, 13.4][i]], [0, 69.2 + i * 2.8, [14.9, 15.9, 15.2][i]], 0.75, B, { sides: 4 }));
  // Sun-warmed, never grey: palest on the upper faces, honey on the sides, deeper in the creases.
  k.f.forEach(f => {
    if (f.color !== B && f.color !== S) return; const [a, b, c] = f.ids.map(i => k.v[i]), n = unit(cross(sub(b, a), sub(c, a)));
    if (f.color === S) f.lift = f.lift < 0 ? f.lift : 0.04; else if (n[2] > 0.45) f.lift = Math.max(0.1, f.lift); else { f.color = 'sand'; f.lift = Math.min(0.2, f.lift) - 0.05; }
  });
  return k;
}

// ---------------------------------------------------------------- the lift
/** A thick gable roof along Y: flared eaves, sagging ridge. rows of colour run across the slope. */
function gable(k, y0, y1, half, eave, ridgeZ, color, { sag = 0.35, thick = 0.32, under = 'timberDark' } = {}) {
  const prof = [[0, 1], [0.27, 0.62], [0.58, 0.29], [0.84, 0.09], [1, 0.03]], st = 5;
  loft(k, range(st).map(i => {
    const t = i / (st - 1), y = lerp(y0, y1, t), s = -sag * Math.sin(Math.PI * t), f = 1 + 0.05 * Math.abs(2 * t - 1) ** 2, up = prof.map(([x, z]) => [x * half * f, y, lerp(eave, ridgeZ, z) + s * z + (x === 1 ? 0.1 : 0)]), low = up.map((p, j) => [Math.max(0, p[0] - (j === 4 ? 0.06 : 0)), y, p[2] - thick * (j ? 1 : 1.35)]).reverse();
    return [...up, ...low, ...low.slice(0, -1).reverse().map(p => [-p[0], p[1], p[2]]), ...up.slice(1).reverse().map(p => [-p[0], p[1], p[2]])];
  }), (i, j) => (j < 4 || j > 13 ? color : j === 4 || j === 13 ? 'plankLight' : under), { cap: [false, false], lift: (i, j) => { const row = j < 4 ? j : 17 - j; return j < 4 || j > 13 ? ((row + i) % 2 ? 0.07 : -0.05) : 0; } });
  for (const [e, s] of [[y0, 1], [y1, -1]]) both(k, () => { const f = 1.05, up = prof.map(([x, z]) => [x * half * f, e, lerp(eave, ridgeZ, z) + (x === 1 ? 0.1 : 0)]), low = up.map((p, j) => [Math.max(0, p[0] - (j === 4 ? 0.06 : 0)), e, p[2] - thick * (j ? 1 : 1.35)]); range(4).forEach(j => faceOut(k, [up[j], up[j + 1], low[j + 1], low[j]], [0, e + s * 5, eave + 1], 'plankLight', 0.08)); });
}
function liftStation() {
  const k = new Kit('LiftStation', 71);
  k.box([0, 0, 0.32], [10.4, 12, 0.72], 'stoneDark', { bevel: 0.14 }); k.box([0, 0, 0.72], [9.9, 11.5, 0.26], 'stoneWarm', { bevel: 0.08 });
  both(k, () => range(3).forEach(i => k.box([5.02 + i * 0.05, -4.2 + i * 3.9, 0.42], [0.4, 1.7 - i * 0.2, 0.5], i % 2 ? 'stone' : 'stoneWarm', { bevel: 0.1 })));
  range(3).forEach(i => k.box([0, -6.2 + i * 0.35, 0.14 + i * 0.2], [3.6 - i * 0.2, 0.7, 0.3], 'stone', { bevel: 0.06 }));
  // Hut: walls lean in, stout corner posts, stone skirt.
  const y0 = 0.9, y1 = 5.4, W = 3.7, Z = 0.8, T = 5.3, Y = (y0 + y1) / 2;
  loft(k, [[W, y0, y1, Z], [W, y0, y1, 1.9]].map(([w, a, b, z]) => [[w + 0.14, a - 0.14, z], [w + 0.14, b + 0.14, z], [-w - 0.14, b + 0.14, z], [-w - 0.14, a - 0.14, z]]), 'stone', { cap: [false, true] });
  const wall = (z, t) => { const w = W - t * 0.22, a = y0 + t * 0.12, b = y1 - t * 0.12; return [[w, a, z], [w, b, z], [-w, b, z], [-w, a, z]]; };
  const lo = wall(1.9, 0), hi = wall(T, 1);
  k.face([lo[2], lo[3], hi[3], hi[2]].map(p => p), 'plaster'); k.face([lo[0], lo[1], hi[1], hi[0]], 'plaster'); k.face([lo[1], lo[2], hi[2], hi[1]], 'plaster'); k.face([lo[3], lo[0], hi[0], hi[3]], 'plaster');
  both(k, () => { for (const [y, s] of [[y0, -1], [y1, 1]]) beam(k, [W + 0.02, y + s * 0.02, Z], [W - 0.2, y - s * 0.1, T + 0.1], 0.46, 0.46, 'timber', 0.09, { cap: [false, false] }); beam(k, [W - 0.02, y0, 3.3], [W - 0.02, y1, 3.3], 0.3, 0.26, 'timber', 0.05, { cap: [false, false] });
    // Side windows with a flower box.
    for (const y of [2.15, 4.15]) { k.at([W - 0.08, y, 4.25], null, () => { panel(k, [[0.12, -0.62, -0.62], [0.12, 0.62, -0.62], [0.08, 0.62, 0.62], [0.08, -0.62, 0.62]], 0.16, 0.14, 'plankLight', 'yellow', { lit: true }); k.box([0.2, 0, -0.78], [0.42, 1.35, 0.26], 'timber', { bevel: 0.05 }); range(3).forEach(i => k.blob([0.24, -0.42 + i * 0.42, -0.58], 0.23, i % 2 ? 'pink' : 'red', { detail: 0, rough: 0.2 })); }); }
  });
  // Gable ends and the wide boarding door.
  for (const [y, r, s] of [[y0 + 0.1, FRONT, -1], [y1 - 0.1, BACK, 1]]) k.at([0, y, 0], r, () => prism(k, [[-3.5, T - 0.1], [3.5, T - 0.1], [2.7, 6.35], [1.3, 7.9], [0, 9.3], [-1.3, 7.9], [-2.7, 6.35]], 0.2, 'plankLight', { back: false }));
  for (const x of [-2, -1, 0, 1, 2]) beam(k, [x, y0 - 0.04, T], [x, y0 - 0.04, 9.0 - Math.abs(x) * 1.32], 0.12, 0.1, 'plank');
  beam(k, [-3.75, y0 - 0.05, T - 0.02], [3.75, y0 - 0.05, T - 0.02], 0.44, 0.42, 'timber', 0.09);
  k.at([0, y0 - 0.2, 0], FRONT, () => { const o = [[-1.75, 0.84], [1.75, 0.84], [1.75, 3.5], [1.1, 4.3], [0, 4.6], [-1.1, 4.3], [-1.75, 3.5]], i = inset(o.map((p, n) => (n < 2 ? [p[0], 0.5] : p)), 0.34).map((p, n) => (n < 2 ? [p[0], 0.86] : p)); prism(k, o, 0.4, 'timber', { bevel: 0.08, back: false }); glow(k, () => {}); k.at([0, 0, 0.23], null, () => { prism(k, i, 0.02, 'ink', { back: false }); prism(k, [[-0.95, 0.88], [0.95, 0.88], [0.7, 2.6], [-0.7, 2.6]], 0.08, 'autumn', { back: false }); prism(k, [[-0.55, 0.88], [0.55, 0.88], [0.4, 1.9], [-0.4, 1.9]], 0.12, 'yellow', { back: false, glow: true }); }); });
  both(k, () => { k.box([2.55, y0 - 0.28, 3.75], [0.34, 0.34, 0.5], 'yellow', { bevel: 0.05 }); k.lathe([2.55, y0 - 0.28, 4.0], [[0.3, 0], [0, 0.32]], 4, 'timberDark', { rot: [0, 0, 45] }); beam(k, [2.55, y0, 4.2], [2.55, y0 - 0.3, 4.2], 0.1, 0.1, 'timberDark'); });
  k.at([0, y0 - 0.12, 6.75], FRONT, () => { prism(k, ngon(0.95, 10), 0.3, 'roofBlue', { bevel: 0.09, side: 'gold', back: false }); k.at([0, 0, 0.18], null, () => prism(k, crown(1.15, 0.95), 0.16, 'gold', { bevel: 0.05, back: false })); });
  gable(k, y0 - 0.75, y1 + 0.7, 5.0, 4.75, 9.9, 'roofRed');
  sweep(k, range(5).map(i => [0, lerp(y0 - 0.95, y1 + 0.9, i / 4), 9.95 - 0.35 * Math.sin((Math.PI * i) / 4)]), () => rect(0.24, 0.17, 0.07), 'timber');
  for (const y of [y0 - 0.95, y1 + 0.9]) k.lathe([0, y, 10.05], [[0.16, 0], [0.3, 0.22], [0.12, 0.42], [0, 0.95]], 6, 'gold');
  k.box([2.2, 4.0, 8.6], [1.0, 1.0, 2.6], 'stone', { bevel: 0.1, taper: [0.86, 0.86] }); k.box([2.2, 4.0, 9.95], [1.16, 1.16, 0.3], 'stoneWarm', { bevel: 0.07 }); k.lathe([2.2, 4.0, 10.1], [[0.3, 0], [0.26, 0.35]], 6, 'rockDark');
  // Drive tower and the great gold wheel.
  const C = -3.15, H = 6.95;
  k.box([0, C, 1.15], [3.3, 3.3, 0.8], 'stone', { bevel: 0.16, taper: [0.92, 0.92] });
  for (const s of [-1, 1]) for (const t of [-1, 1]) { beam(k, [s * 1.2, C + t * 1.2, 1.4], [s * 0.62, C + t * 0.62, H - 0.7], 0.46, 0.46, 'timber', 0.09, { cap: [false, false] }); }
  range(4).forEach(i => k.at([0, C, 0], [0, 0, i * 90], () => { beam(k, [-1.05, -1.08, 2.2], [0.78, -0.82, 4.4], 0.18, 0.26, 'plank'); beam(k, [0.82, -0.8, 4.5], [-0.7, -0.68, 5.9], 0.18, 0.26, 'plank'); beam(k, [-0.95, -0.95, 4.42], [0.95, -0.95, 4.42], 0.3, 0.3, 'timberDark', 0.06); }));
  k.box([0, C, H - 0.62], [1.9, 1.9, 0.42], 'timberDark', { bevel: 0.09 });
  k.lathe([0, C, H], [[2.45, 0.3], [2.35, -0.2], [2.5, -0.34], [3.0, -0.38], [3.12, -0.2], [2.88, 0], [3.12, 0.2], [3.0, 0.38], [2.5, 0.38], [2.45, 0.3]], 24, (i, j) => (j === 5 || j === 6 ? 'orange' : 'gold'), { cap: false, lift: (i, j) => (j === 4 || j === 7 ? 0.2 : i % 2 ? 0.04 : 0) });
  range(6).forEach(i => k.at([0, C, H], [0, 0, i * 60 + 30], () => sweep(k, [[0.5, 0, 0.1], [1.5, 0, 0.02], [2.5, 0, 0]], (t, n) => rect([0.34, 0.2, 0.32][n], [0.24, 0.17, 0.2][n], 0.07), 'gold', { side: [0, 1, 0], cap: [false, false] })));
  k.lathe([0, C, H - 0.45], [[0.75, 0], [0.85, 0.15], [0.85, 0.75], [0.6, 0.95], [0.5, 1.25], [0.2, 1.5], [0, 2.1]], 8, (i, j) => (j < 4 ? 'red' : 'gold'));
  return k;
}
function liftPylon() {
  const k = new Kit('LiftPylon', 72), legs = [[1.75, 0.5], [1.3, 4.6], [0.98, 8.6], [0.72, 12], [0.6, 14.4]], c = (r, i) => [[r, r], [-r, r], [-r, -r], [r, -r]][i];
  k.box([0, 0, 0.3], [4.7, 4.7, 0.62], 'stoneDark', { bevel: 0.16 });
  range(4).forEach(i => {
    const p = c(1.78, i); k.box([p[0], p[1], 0.75], [1.05, 1.05, 0.62], 'stone', { bevel: 0.12, taper: [0.85, 0.85] });
    sweep(k, legs.map(([r, z]) => [...c(r, i), z]), t => rect(lerp(0.23, 0.17, t), lerp(0.23, 0.17, t), 0.07), n => (n === 3 ? 'white' : n === 1 ? 'white' : 'red'), { cap: [false, false] });
  });
  range(4).forEach(i => k.at([0, 0, 0], [0, 0, i * 90], () => legs.slice(0, 4).forEach(([r, z], j) => {
    const [r2, z2] = legs[j + 1], s = j % 2 ? 1 : -1; beam(k, [-s * r, -r, z + 0.35], [s * r2, -r2, z2 - 0.2], 0.14, 0.26, 'metal'); beam(k, [s * r, -r + 0.12, z + 0.35], [-s * r2, -r2 + 0.12, z2 - 0.2], 0.12, 0.2, 'metalDark'); if (j < 3) beam(k, [-r2, -r2, z2], [r2, -r2, z2], 0.24, 0.3, 'metal', 0, { cap: [false, false] });
  })));
  // Cross arm: a proud beam with drooping ends and a train of gold wheels each side.
  sweep(k, [[-3.9, 0, 14.35], [-3.2, 0, 14.72], [0, 0, 14.95], [3.2, 0, 14.72], [3.9, 0, 14.35]], (t, i) => rect([0.24, 0.36, 0.5, 0.36, 0.24][i], [0.2, 0.32, 0.46, 0.32, 0.2][i], 0.1), 'red', { side: [0, 1, 0], lift: (i, j) => (j % 2 ? 0 : 0.14) });
  both(k, () => {
    beam(k, [0.55, 0, 13.0], [2.5, 0, 14.5], 0.24, 0.26, 'white', 0.05); beam(k, [3, 0, 14.6], [3, 0, 13.95], 0.3, 0.3, 'metalDark', 0.06); k.at([3, 0, 13.9], SIDE, () => prism(k, [[-1.45, -0.1], [1.45, -0.1], [1.2, 0.16], [0, 0.34], [-1.2, 0.16]], 0.3, 'metalDark', { bevel: 0.06 }));
    for (const y of [-1.12, -0.38, 0.38, 1.12]) k.at([3.0, y, 13.72], [0, 90, 0], () => k.lathe([0, 0, 0], [[0.33, -0.25], [0.33, -0.12], [0.26, 0], [0.33, 0.12], [0.33, 0.25]], 8, 'gold', { lift: (i, j) => (j === 2 || j === 3 ? -0.15 : 0.06) }));
  });
  k.lathe([0, 0, 15.3], [[0.42, 0], [0.46, 0.16], [0.24, 0.3], [0.2, 0.42], [0, 0.72]], 6, (i, j) => (j < 3 ? 'white' : 'gold'));
  return k;
}
function gondola() {
  const k = new Kit('Gondola', 73), ring = (w, l, z, c = 0.34) => rect(w, l, c).map(([x, y]) => [x, y, z]);
  const paint = [[0.72, 1.02, -4.12, 0.3], [1.08, 1.4, -3.86], [1.2, 1.52, -3.3], [1.2, 1.52, -2.98]], win = [[1.18, 1.5, -2.88], [1.02, 1.3, -1.78]];
  loft(k, paint.map(p => ring(...p)), (i, j) => (i === 2 ? 'gold' : i ? 'red' : 'metalDark'), { cap: [true, false], capColor: 'metalDark', lift: (i, j) => (j % 2 ? 0 : 0.1) });
  loft(k, [ring(1.2, 1.52, -2.98), ring(...win[0])], 'white', { cap: [false, false] });
  const a = ring(...win[0]), b = ring(...win[1]);
  range(8).forEach(j => { const n = (j + 1) % 8, q = [a[j], a[n], b[n], b[j]]; if (j % 2 === 0) return k.face(q, 'white', 0.05); const long = j % 4 === 1; if (!long) return panel(k, q, 0.13, 0.1, 'white', 'ice'); const m = mix(q[0], q[1], 0.5), t = mix(q[3], q[2], 0.5); panel(k, [q[0], m, t, q[3]], 0.12, 0.1, 'white', 'ice'); panel(k, [m, q[1], q[2], t], 0.12, 0.1, 'white', 'ice'); });
  loft(k, [[0.98, 1.26, -1.8], [1.24, 1.56, -1.74], [1.26, 1.58, -1.6], [1.0, 1.3, -1.34], [0.48, 0.7, -1.16]].map(p => ring(...p)), i => (i === 1 ? 'gold' : i ? 'red' : 'metalDark'), { cap: [false, true], lift: (i, j) => (j % 2 ? 0 : 0.12) });
  // Hanger with its little spring block and the clamp on the cable.
  sweep(k, [[0, 0, -1.2], [0, 0, -0.98], [0, 0, -0.9], [0, 0, -0.12]], (t, i) => rect([0.26, 0.24, 0.1, 0.1][i], [0.4, 0.34, 0.16, 0.12][i], 0.04), 'metalDark'); k.box([0, 0, 0], [0.3, 0.72, 0.26], 'gold', { bevel: 0.06 }); beam(k, [0, 0, -0.55], [0, 0.62, -1.2], 0.12, 0.12, 'metal');
  k.at([0, 0, 0], [0, 0, 180], () => beam(k, [0, 0, -0.55], [0, 0.62, -1.2], 0.12, 0.12, 'metal'));
  both(k, () => { k.at([1.18, 0, -3.5], SIDE, () => { prism(k, ngon(0.36, 8), 0.12, 'white', { bevel: 0.04, back: false, side: 'gold' }); k.at([0, 0, 0.07], null, () => prism(k, crown(0.42, 0.34), 0.08, 'gold', { bevel: 0.025, back: false })); }); sweep(k, [[1.27, -1.2, -3.13], [1.27, 1.2, -3.13]], () => rect(0.05, 0.07, 0.02), 'metalDark'); });
  k.at([0, -1.54, -3.42], FRONT, () => prism(k, ngon(0.2, 6), 0.14, 'yellow', { bevel: 0.05, side: 'gold', back: false, glow: true })); k.at([0, 1.54, -3.42], BACK, () => prism(k, ngon(0.16, 6), 0.14, 'orange', { bevel: 0.05, side: 'gold', back: false, glow: true }));
  return k;
}

// ---------------------------------------------------------------- finish, sign, pickups
function finishArch() {
  const k = new Kit('FinishArch', 81), X = 8.12, r = 1.0, corner = [[X, 0], [X, 7.35], [7.15, 8.32]], path = [], seams = [];
  const leg = 5, cr = 13; range(leg + 1).forEach(i => path.push([X, 0, lerp(0.35, 7.3, i / leg)])); path.push([7.2, 0, 8.28]);
  range(cr - 1).forEach(i => path.push([lerp(7.2, -7.2, (i + 1) / cr), 0, 8.28 + 0.32 * Math.sin((Math.PI * (i + 1)) / cr)])); path.push([-7.2, 0, 8.28]); range(leg + 1).forEach(i => path.push([-X, 0, lerp(7.3, 0.35, i / leg)]));
  // Between seams the tube swells: three stations per puff.
  const st = [], n = path.length; for (let i = 0; i < n - 1; i++) for (const t of [0, 0.22, 0.78]) st.push([mix(path[i], path[i + 1], t), t ? r : r * 0.86, i]); st.push([path[n - 1], r * 0.86, n - 2]);
  const N = 8, legs = i => i < leg + 1 || i > n - 3 - leg; sweep(k, st.map(s => s[0]), (t, i) => ngon(st[i][1], N, 0.5), (s, j) => { const i = st[s][2]; return legs(i) ? (i % 2 ? 'yellow' : 'red') : (i + j) % 2 ? 'ink' : 'white'; }, { side: [0, 1, 0], lift: (s) => (s % 3 === 1 ? 0.05 : 0) });
  both(k, () => {
    k.lathe([X + 0.33, 0, 0], [[1.32, 0], [1.4, 0.2], [1.3, 0.42], [0.95, 0.52]], 8, 'blue', { rot: [0, 0, 22.5] });
    for (const s of [-1, 1]) { k.rod([X + 0.5, s * 0.75, 5.4], [X + 2.3, s * 2.7, 0.1], 0.045, 4, 'white'); k.lathe([X + 2.35, s * 2.75, 0], [[0.2, 0], [0.12, 0.4], [0, 0.46]], 5, 'orange'); }
    flag(k, [X - 0.1, 0, 8.55], 2.3, 1.3, 'teal', 1, 'white');
  });
  // Blown-up crown on top, puffy star each side of it.
  for (const [rot, s] of [[FRONT, -1], [BACK, 1]]) k.at([0, s * 0.16, 9.95], rot, () => prism(k, [[-1.25, -0.75], [1.25, -0.75], [1.65, 0.85], [0.8, 0.1], [0, 1.25], [-0.8, 0.1], [-1.65, 0.85]], 0.36, 'gold', { bevel: 0.16, back: false, edge: 0.3 }));
  both(k, () => k.blob([1.65, 0, 10.95], 0.24, 'red', { detail: 0, rough: 0 })); k.blob([0, 0, 11.4], 0.28, 'red', { detail: 0, rough: 0 });
  return k;
}
const ARROW = [[-1, -0.24], [0.25, -0.24], [0.25, -0.52], [1.08, 0], [0.25, 0.52], [0.25, 0.24], [-1, 0.24]];
function signArrow(tint) {
  const k = new Kit(tint ? 'SignArrowTint' : 'SignArrow', 82), Z = 2.02;
  if (tint) { for (const [r, y] of [[FRONT, -0.26], [BACK, 0.26]]) k.at([0.12, y, Z], r, () => prism(k, r === BACK ? ARROW.map(([x, z]) => [-x, z]).reverse() : ARROW, 0.12, 'white', { bevel: 0.04, back: false })); return k; }
  sweep(k, [[0, 0, 0], [0.02, 0, 0.5], [-0.02, 0, 1.6], [0.02, 0, 2.62]], (t, i) => rect([0.2, 0.15, 0.14, 0.13][i], [0.2, 0.15, 0.14, 0.13][i], 0.05), 'timber', { cap: [false, true] });
  k.lathe([0.02, 0, 2.56], [[0.24, 0], [0.25, 0.07], [0, 0.26]], 6, 'roofRed');
  // Board: two planks sawn to a point, held by battens, on both faces of the post.
  const up = [[-1.22, 0.02], [1.32, 0.02], [0.72, 0.68], [-1.14, 0.62]], dn = [[-1.12, -0.64], [0.74, -0.7], [1.32, -0.02], [-1.2, -0.02]];
  for (const [o, c] of [[up, 'plank'], [dn, 'timber']]) k.at([0.12, 0, Z], FRONT, () => prism(k, o, 0.4, c, { bevel: 0.05 }));
  for (const s of [-1, 1]) for (const [x, z] of [[-0.98, 0.42], [-0.98, -0.42], [0.62, 0.52], [0.62, -0.52]]) k.at([0.12 + x, s * 0.205, Z + z], s < 0 ? FRONT : BACK, () => prism(k, ngon(0.055, 5), 0.05, 'metal', { back: false }));
  k.blob([0.26, -0.14, 0.1], [0.26, 0.22, 0.2], 'rock', { detail: 0, rough: 0.15, flat: -0.1 }); k.blob([-0.24, 0.1, 0.08], [0.22, 0.24, 0.17], 'stone', { detail: 0, rough: 0.15, flat: -0.08 });
  for (const [x, y, a] of [[-0.26, -0.18, 20], [0.3, 0.16, 200]]) k.at([x, y, 0], [0, 0, a], () => range(3).forEach(i => spike(k, [i * 0.06 - 0.06, 0, 0], [(i - 1) * 0.2, 0.04, 0.32 - Math.abs(i - 1) * 0.08], 0.045, 'grass', { sides: 3 })));
  return k;
}
function coin() {
  const k = new Kit('Coin', 83), n = 16;
  k.at([0, 0, 0.55], FRONT, () => {
    k.lathe([0, 0, 0], [[0.42, 0.055], [0.45, 0.1], [0.52, 0.1], [0.55, 0.065], [0.55, -0.065], [0.52, -0.1], [0.45, -0.1], [0.42, -0.055]].reverse(), n, (i, j) => (j === 4 ? 'orange' : 'gold'), { cap: false, lift: (i, j) => (j === 4 ? (i % 2 ? 0.1 : 0) : j === 2 || j === 6 ? 0.35 : 0.12), rot: [0, 0, 11.25] });
    for (const s of [0, 180]) k.at([0, 0, 0], [0, s, 0], () => { k.lathe([0, 0, 0.055], [[0.42, 0], [0, 0]], n, 'orange', { cap: false, rot: [0, 0, 11.25], lift: 0.12 }); k.at([0, -0.02, 0.085], null, () => prism(k, crown(0.56, 0.5), 0.07, 'yellow', { bevel: 0.028, back: false, edge: 0.45 })); });
  });
  return k;
}
function gem() {
  const k = new Kit('Gem', 84), L = {}, lift = (i, j) => (L[i + '_' + j] ??= [0, -0.16, 0.0, 0.3, 0.12][j % 5] + (((i * 5 + j * 3) % 8) / 8 - 0.5) * 0.3);
  k.lathe([0, 0, 0], [[0, 0], [0.4, 0.52], [0.5, 0.74], [0.46, 0.84], [0.28, 1.2]], 8, 'white', { cap: true, lift, twist: -0.5 });
  return k;
}

// ---------------------------------------------------------------- build
export const spots = { bike: [0, 0, 0], tramp: [14, 0, 2.4], balloon: [42, 0, 27.2], KickerS: [-14, 0, 0], KickerM: [-30, 0, 0], KickerL: [-48, 0, 0], boost: [-14, -14, 0], wood: [-30, -22, 2], stone: [-50, -26, 26], dragon: [110, 20, 0], station: [0, 40, 0], pylon: [18, 40, 0], gondola: [28, 40, 4.6], arch: [-22, 44, 0], sign: [-5, -12, 0], coin: [0, -12, 0], gem: [3, -12, 0], bikeParts: [4, -5, 0.5] };
export default function (out) {
  studio(); const s = spots, list = [], put = (kit, at, o = {}) => list.push(finish(kit, { out, at, ...o })), up = (a, b) => add(a, b), spin = { ground: false, tones: 0 };
  // The bike stands assembled; its loose parts lie beside it.
  put(bikeFrame(), s.bike, { ground: false, ao: 0.5 }); put(bikeTrim(), s.bike, { ground: false, ao: 0.45 }); put(bikeFork(), s.bike, { ground: false, ao: 0.45 });
  put(bikeWheel(), up(s.bike, REAR), { ...spin, ao: 0.4 }); put(bikeCrank(), up(s.bike, [0, -0.06, 0.36]), { ...spin, ao: 0.4 }); put(bikePedal(), up(s.bike, [0.24, 0.11, 0.36]), { ...spin, ao: 0.4 });
  const again = (name, at) => { const o = bpy.data.objects.new(name + 'Copy', bpy.data.meshes.get(bpy.data.objects.get(name).data.name)); o.location = at; bpy.context.scene.collection.objects.link(o); };
  again('BikeWheel', up(s.bike, FORE)); again('BikePedal', up(s.bike, [-0.24, -0.23, 0.36]));
  put(trampRing(), s.tramp, { reach: 1.2 }); put(trampMat(), s.tramp, { ground: false, ao: 0.3 });
  put(balloon(true), s.balloon, { ground: false, reach: 1.5, ao: 0.35 }); put(balloon(false), s.balloon, { ground: false, reach: 1.5, ao: 0.4 });
  put(kicker('KickerS', 4, 9, 2.0, 14, 'green', 31), s.KickerS); put(kicker('KickerM', 5, 12, 2.8, 16, 'blue', 32), s.KickerM); put(kicker('KickerL', 6, 15, 4.2, 20, 'orange', 33), s.KickerL);
  put(boostPad(), s.boost, { ao: 0.2 }); put(bridgeWood(), s.wood, { ground: false, reach: 0.9 }); put(bridgeStone(), s.stone, { reach: 1.6, ao: 0.42 });
  put(dragon(), s.dragon, { reach: 1.6, ao: 0.34, drift: 0.035, tones: 0.15 }); put(liftStation(), s.station, { reach: 1.4, ao: 0.45 }); put(liftPylon(), s.pylon, { reach: 1.2, ao: 0.5 }); put(gondola(), s.gondola, { ground: false, ao: 0.5 });
  put(finishArch(), s.arch); put(signArrow(false), s.sign); put(signArrow(true), s.sign, { ground: false }); put(coin(), s.coin, { ground: false, ao: 0.4 }); put(gem(), s.gem, { ground: false, ao: 0, tones: 0.15 });
  bpy.data.materials.get('Paint').use_backface_culling = true; // what Roblox will show
  return list;
}
const look = (label, name, from, target, lens = 45) => ({ label, location: add(spots[name], from), target: add(spots[name], target), lens });
export const tile = 700;
export const views = [
  look('Bike', 'bike', [2.6, 1.7, 1.3], [0, 0, 0.6], 50), look('Bike, rider side', 'bike', [-1.5, -2.5, 1.7], [0, 0, 0.6], 50), look('Trampoline', 'tramp', [10, -20, 11], [0, 0, -1], 40),
  look('Balloon', 'balloon', [18, -52, 4], [0, 0, -13], 36), look('Kickers', 'KickerM', [6, -26, 11], [0, 5, 1], 32), look('Bridges', 'stone', [44, -26, 5], [6, 3, -9], 32),
  look('Dragon, rider', 'dragon', [0, -45, 3], [0, 20, 6], 35), look('Dragon, side', 'dragon', [40, 20, 12], [0, 38, 8], 20), look('Dragon, skull', 'dragon', [24, 108, 10], [0, 74, 9], 36),
  look('Station', 'station', [14, -20, 9], [2, 0, 4.6], 34), look('Finish', 'arch', [8, -24, 4], [0, 0, 5], 32), look('Pickups', 'coin', [0.6, -7.5, 1.7], [0.4, 0, 0.9], 40)];
