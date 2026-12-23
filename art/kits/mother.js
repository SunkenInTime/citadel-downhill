// The mother dragon. She is built in rigid parts, each with its origin at its joint, facing +Y; the game moves the parts.
import bpy from 'bpy';
import { Kit, finish, studio, vec } from '../lib/kit.js';
const { sub, add, mul, cross, len, unit } = vec, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lerp = (a, b, t) => a + (b - a) * t, mix = (a, b, t) => a.map((x, i) => lerp(x, b[i], t)), TAU = Math.PI * 2, range = n => Array.from({ length: n }, (_, i) => i);
const val = (c, ...a) => (typeof c === 'function' ? c(...a) : c);

// ---------------------------------------------------------------- her joints (metres; x right, y forward, z up)
/** Where each part hangs on its parent. `scale` is the size of each copy in a chain, against the modelled part. */
export const RIG = {
  neck: [0, 2.75, 0.5], neckPitch: 1.4, neckScale: [1, 0.91, 0.83, 0.76], head: [0, 1.4, 0], headScale: 1,
  jaw: [0, 0.385, -0.462],
  wing: [1.15, 1.45, 1.2], wrist: [5.3, 0.55, 0.1],
  tail: [0, -2.95, 0.15], tailPitch: 1.7, tailScale: [1, 0.84, 0.7, 0.58, 0.48], tip: [0, -1.7, 0], tipScale: 1,
  leg: [1.0, -1.75, -0.2], arm: [1.25, 1.95, -0.65],
};

// ---------------------------------------------------------------- colours
const P = 'roofPlum', CREAM = 'sand', HORN = 'gold', DEEP = -0.5, MID = -0.24, LIGHT = -0.06;

// ---------------------------------------------------------------- modelling moves
/** Skin a list of rings. Each ring runs counter-clockwise about the direction of travel. */
function loft(k, rings, color, { cap = [true, true], lift = 0, capColor } = {}) {
  const ids = rings.map(r => r.map(p => k.vert(p))), n = rings.length, m = rings[0].length;
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < m; j++) { const a = ids[i], b = ids[i + 1], q = (j + 1) % m, c = val(color, i, j); if (c) k.poly([a[j], a[q], b[q], b[j]], c, val(lift, i, j)); }
  if (cap[0]) k.poly([...ids[0]].reverse(), capColor ?? val(color, 0, 0), val(lift, 0, 0));
  if (cap[1]) k.poly(ids[n - 1], capColor ?? val(color, n - 2, 0), val(lift, n - 2, 0));
}
/** A symmetric hull along +Y. Each station is [y, right half outline [x, z] from crown to keel]. color/lift get (span, strip from the crown). */
function hull(k, stations, color, { lift = 0, ...o } = {}) {
  const h = stations[0][1].length, fold = j => (j < h - 1 ? j : 2 * h - 3 - j);
  loft(k, stations.map(([y, s]) => [...s.map(([x, z]) => [x, y, z]), ...s.slice(1, -1).reverse().map(([x, z]) => [-x, y, z])]), (i, j) => val(color, i, fold(j)), { lift: (i, j) => val(lift, i, fold(j)), ...o });
}
function sweep(k, path, sec, color, o = {}) {
  const n = path.length, { side = [1, 0, 0] } = o;
  loft(k, path.map((p, i) => {
    const T = unit(sub(path[Math.min(n - 1, i + 1)], path[Math.max(0, i - 1)])), s = val(side, i), U = unit(sub(s, mul(T, dot(s, T)))), W = cross(T, U);
    return val(sec, i / (n - 1), i).map(([u, w]) => add(p, add(mul(U, u), mul(W, w))));
  }), color, o);
}
const ngon = (r, n, r2 = r, ph = 0.5) => range(n).map(i => [Math.cos(((i + ph) / n) * TAU) * r, Math.sin(((i + ph) / n) * TAU) * r2]);
/** A limb through [point, radius, radius the other way] rings. */
const limb = (k, rings, sides, color, o = {}) => sweep(k, rings.map(r => r[0]), (t, i) => ngon(rings[i][1], sides, rings[i][2] ?? rings[i][1]), color, o);
/** A curved, tapering claw, horn or tooth: `n` rings, then a point. */
function claw(k, pts, r, sides, color, { side = [1, 0, 0], lift = 0, end = 0.3, flat = 1, cap = [false, false] } = {}) {
  const n = pts.length - 1; sweep(k, pts, (t, i) => ngon(i === n ? 0 : lerp(r, r * end, i / n), sides, i === n ? 0 : lerp(r, r * end, i / n) * flat), color, { side, cap, lift });
}
const smooth = (pts, n) => { // Catmull-Rom through points, n steps per span
  const out = []; for (let i = 0; i < pts.length - 1; i++) { const [a, b, c, d] = [pts[Math.max(0, i - 1)], pts[i], pts[i + 1], pts[Math.min(pts.length - 1, i + 2)]]; for (let s = 0; s < n; s++) { const t = s / n; out.push(b.map((_, j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t ** 3))); } }
  return [...out, pts[pts.length - 1]];
};
/** Build once, then again mirrored in x. */
function both(k, fn) { fn(); const v = k.v.length, f = k.f.length; fn(); for (let i = v; i < k.v.length; i++) k.v[i] = [-k.v[i][0], k.v[i][1], k.v[i][2]]; for (let i = f; i < k.f.length; i++) k.f[i].ids = [...k.f[i].ids].reverse(); }
function glow(k, fn) { const f = k.f.length; fn(); for (let i = f; i < k.f.length; i++) k.f[i].glow = true; }
/** Split quads along the fuller diagonal, so left and right always match, and drop slivers. */
function settle(k, size = 1) {
  k.v = k.v.map(p => mul(p, size));
  k.f.forEach(f => { if (f.color === CREAM || f.color === 'white') f.glow = true; }); // cream and teeth stay warm in her own shade
  k.f = k.f.flatMap(f => {
    if (f.ids.length > 4) return range(f.ids.length - 2).map(i => ({ ...f, ids: [f.ids[0], f.ids[i + 1], f.ids[i + 2]] }));
    if (f.ids.length < 4) return [f];
    const [a, b, c, d] = f.ids.map(i => k.v[i]), n = cross(sub(c, a), sub(d, b)), ac = dot(sub(add(a, c), add(b, d)), n) >= -1e-9, t = ac ? [[0, 1, 2], [0, 2, 3]] : [[1, 2, 3], [1, 3, 0]];
    return t.map(q => ({ ...f, ids: q.map(i => f.ids[i]) }));
  }).filter(f => len(cross(sub(k.v[f.ids[1]], k.v[f.ids[0]]), sub(k.v[f.ids[2]], k.v[f.ids[0]]))) > 1e-5);
  return k;
}
/** The left-hand part: the right-hand one in a mirror. */
function mirror(k, name) { const m = new Kit(name, 7); m.v = k.v.map(p => [-p[0], p[1], p[2]]); m.f = k.f.map(f => ({ ...f, ids: [...f.ids].reverse() })); return m; }
/** A shark-fin back spine: a leaning diamond pyramid with one bend in it. */
function spine(k, y, z, h, l, { lean = 0.55, w = 0.16, color = 'orange' } = {}) {
  const ring = (y0, z0, s) => [[0, y0 + l * 0.5 * s, z0], [-w * s, y0, z0], [0, y0 - l * 0.5 * s, z0], [w * s, y0, z0]];
  loft(k, [ring(y, z - 0.12, 1), ring(y - h * lean * 0.34, z + h * 0.45, 0.66), ring(y - h * lean, z + h, 0)], i => (i ? color : 'autumnRed'), { cap: [false, false], lift: i => (i ? 0.1 : -0.12) });
}
/** A raised diamond scale on her flank, lying along her side, point trailing. n: which way it faces. */
function scale(k, at, n, l, w) {
  const N = unit(n), B = unit(sub([0, -1, 0], mul(N, -N[1]))), S = cross(N, B), p = (a, b, h) => add(at, add(add(mul(B, a), mul(S, b)), mul(N, h))), c = p(-l * 0.1, 0, w * 0.45), o = [p(-l * 0.45, 0, -0.06), p(0, w * 0.5, -0.06), p(l * 0.6, 0, -0.02), p(0, -w * 0.5, -0.06)];
  range(4).forEach(i => k.face([o[(i + 1) % 4], o[i], c], P, i === 0 || i === 3 ? 0.2 : 0.06));
}
/** Half outline of the body tube: w half width, zt crown, zb keel. */
const sec = (w, zt, zb) => { const H = zt - zb; return [[0, zt], [w * 0.42, zt - 0.05 * H], [w * 0.84, zt - 0.23 * H], [w, zt - 0.5 * H], [w * 0.85, zt - 0.77 * H], [w * 0.5, zb + 0.04 * H], [0, zb]]; };
const tubeColor = (i, h) => (h > 3 ? CREAM : P), tubeLift = (i, h) => (h > 3 ? (h === 4 ? 0 : 0.16) : [DEEP, DEEP + 0.07, MID, LIGHT][h]);
/** Turn plain stations [y, w, zt, zb] into a hull whose belly steps like roof tiles, each plate's front lip proud by `d`. */
function scutes(st, d) {
  const out = []; st.forEach(([y, w, zt, zb], i) => {
    const s = sec(w, zt, zb), lip = s.map(([x, z], j) => (j > 4 ? [x * 1.03, z - d] : j === 4 ? [x * 1.02, z - d * 0.6] : [x, z]));
    if (i === 0 || i === st.length - 1) { out.push([y, s]); return; }
    out.push([y, lip], [y + 0.03, s]);
  });
  return out;
}

// ---------------------------------------------------------------- body
function body() {
  const k = new Kit('MumBody', 11), st = [
    [-3.7, 0.4, 0.55, -0.25], [-3.4, 0.7, 0.84, -0.5], [-2.95, 0.86, 1.02, -0.7], [-2.3, 1.05, 1.16, -0.92], [-1.6, 1.18, 1.28, -1.08], [-0.9, 1.2, 1.36, -1.18], [-0.2, 1.3, 1.46, -1.36],
    [0.5, 1.66, 1.62, -1.85], [1.2, 1.94, 1.76, -2.2], [1.85, 1.94, 1.78, -2.24], [2.4, 1.64, 1.66, -1.9], [2.85, 1.22, 1.5, -1.25], [3.25, 0.82, 1.28, -0.5], [3.55, 0.45, 0.95, -0.05]];
  hull(k, scutes(st, 0.09), tubeColor, { lift: tubeLift });
  // Shoulder blades: the hump the wings pull on.
  both(k, () => {
    limb(k, [[[0.55, 2.55, 1.35], 0.12], [[0.85, 2.15, 1.38], 0.46, 0.34], [[1.05, 1.5, 1.34], 0.66, 0.46], [[0.95, 0.7, 1.24], 0.5, 0.36], [[0.7, -0.1, 1.2], 0.1]], 7, P, { side: [1, 0, -0.5], lift: (i, j) => (i === 1 || i === 2 ? MID : DEEP + 0.06) });
  });
  both(k, () => [[2.05, 1.72, 0.1, 1.0], [1.25, 1.86, 0.02, 0.9], [0.5, 1.6, 0.0, 0.8], [-0.2, 1.27, 0.12, 0.7], [-0.85, 1.17, 0.2, 0.62], [-1.5, 1.13, 0.24, 0.56], [-2.1, 1.05, 0.26, 0.5]].forEach(([y, x, z, l]) => scale(k, [x, y, z], [1, 0, 0.3], l * 0.8, l * 0.6)));
  [[2.55, 1.6, 0.62], [1.85, 1.74, 0.85], [1.05, 1.7, 1.0], [0.2, 1.52, 0.95], [-0.62, 1.38, 0.85], [-1.4, 1.28, 0.75], [-2.12, 1.16, 0.66], [-2.8, 1.02, 0.58]].forEach(([y, z, h]) => spine(k, y, z, h, h * 0.85, { w: h * 0.2 }));
  return settle(k);
}

// ---------------------------------------------------------------- neck and tail segments
function neck() {
  const k = new Kit('MumNeck', 12), r = (y, s) => [y, 0.96 * s, 0.98 * s, -0.98 * s];
  hull(k, scutes([r(-0.68, 0.46), r(-0.42, 0.82), r(-0.04, 1), r(0.42, 0.96), r(0.92, 0.89), r(1.42, 0.86), r(1.8, 0.74), r(2.05, 0.42)], 0.06), tubeColor, { lift: (i, h) => tubeLift(i, h) + (i === 4 || i === 5 ? (h < 4 ? 0.07 : 0) : 0) });
  both(k, () => { scale(k, [0.82, 0.98, 0.28], [1, 0, 0.45], 0.55, 0.42); scale(k, [0.88, 0.3, 0.3], [1, 0, 0.45], 0.6, 0.46); });
  spine(k, 0.62, 0.88, 0.7, 0.72, { w: 0.15 });
  return settle(k);
}
function tail() {
  const k = new Kit('MumTail', 13), r = (y, s) => [y, 0.78 * s, 0.8 * s, -0.8 * s];
  hull(k, scutes([r(-2.25, 0.42), r(-2.0, 0.74), r(-1.66, 0.93), r(-1.1, 0.91), r(-0.55, 0.96), r(0, 0.98), r(0.4, 0.78), r(0.62, 0.42)], 0.05), tubeColor, { lift: (i, h) => tubeLift(i, h) });
  both(k, () => { scale(k, [0.69, -0.35, 0.24], [1, 0, 0.45], 0.5, 0.38); scale(k, [0.66, -1.1, 0.22], [1, 0, 0.45], 0.46, 0.34); });
  spine(k, -0.42, 0.74, 0.6, 0.6, { w: 0.13 }); spine(k, -1.15, 0.7, 0.52, 0.52, { w: 0.11 });
  return settle(k);
}
function tailTip() {
  const k = new Kit('MumTailTip', 14);
  limb(k, [[[0, 0.3, 0], 0.16], [[0, 0.05, 0], 0.34], [[0, -0.5, 0], 0.28, 0.25], [[0, -1.3, 0], 0.17, 0.16], [[0, -2.4, 0], 0.06]], 6, P, { side: [1, 0, 0], lift: MID });
  k.at([0, 0, 0], null, () => { both(k, () => { // a broad spade, one leaf each side
    const o = [[-0.02, -0.35], [0.55, -0.42], [1.15, -0.9], [0.98, -1.35], [0.62, -1.9], [-0.02, -2.6]], c = [0.42, -1.1];
    o.forEach((a, i) => { const b = o[(i + 1) % o.length], up = p => [p[0], p[1], 0], m = [c[0], c[1], 0.1], e = [c[0], c[1], -0.1], col = i < 1 || i > 3 ? 'orange' : 'autumnRed'; k.face([up(b), up(a), m], col, i % 2 ? 0 : -0.1); k.face([up(a), up(b), e], col, -0.12); });
    claw(k, [[1.0, -0.86, 0], [1.38, -1.0, 0.02], [1.5, -1.42, 0.02]], 0.13, 4, HORN, { side: [0, 0, 1] });
  });
  claw(k, [[0, -2.2, 0], [0, -2.6, 0.02], [0, -3.0, 0.1]], 0.14, 4, HORN); }, [1.4, 0.9, 1.45]);
  return settle(k);
}

// ---------------------------------------------------------------- head
const BIG = 1.1; // the head is drawn at 1 and built a little larger, for the face to carry
function head() {
  const k = new Kit('MumHead', 15);
  // [y, crown, brow in, brow out, socket, cheek, lip, gum, palate]
  const st = [
    [-0.65, [0, 0.42], [0.28, 0.4], [0.46, 0.26], [0.54, 0.0], [0.48, -0.24], [0.38, -0.38], [0.22, -0.44], [0, -0.46]],
    [-0.25, [0, 0.88], [0.5, 0.84], [0.84, 0.58], [0.96, 0.15], [0.92, -0.25], [0.76, -0.52], [0.5, -0.6], [0, -0.62]],
    [0.35, [0, 1.12], [0.6, 1.08], [1.02, 0.8], [1.2, 0.3], [1.26, -0.14], [1.1, -0.44], [0.86, -0.5], [0, -0.4]],
    [0.95, [0, 1.12], [0.62, 1.08], [1.0, 0.84], [1.08, 0.38], [1.22, -0.08], [1.08, -0.4], [0.84, -0.42], [0, -0.2]],
    [1.5, [0, 0.86], [0.46, 0.86], [0.74, 0.64], [0.86, 0.26], [1.06, -0.08], [0.98, -0.38], [0.76, -0.4], [0, -0.14]],
    [1.95, [0, 0.6], [0.38, 0.6], [0.64, 0.48], [0.82, 0.22], [1.02, -0.06], [0.97, -0.38], [0.76, -0.4], [0, -0.14]],
    [2.4, [0, 0.52], [0.42, 0.53], [0.68, 0.42], [0.84, 0.18], [0.98, -0.06], [0.95, -0.4], [0.74, -0.42], [0, -0.16]],
    [2.8, [0, 0.62], [0.46, 0.64], [0.7, 0.48], [0.8, 0.18], [0.88, -0.08], [0.83, -0.42], [0.62, -0.44], [0, -0.22]],
    [3.08, [0, 0.42], [0.36, 0.44], [0.52, 0.3], [0.6, 0.08], [0.62, -0.12], [0.56, -0.38], [0.4, -0.4], [0, -0.34]]].map(([y, ...s]) => [y, s]);
  hull(k, st, (i, h) => (i > 1 && h === 6 ? 'autumnRed' : i > 1 && h === 5 ? 'pink' : P), { lift: (i, h) => (i > 1 && h === 6 ? -0.45 : i > 1 && h === 5 ? -0.3 : [DEEP, DEEP + 0.06, MID, LIGHT - 0.06, LIGHT + 0.06, LIGHT, LIGHT][h]), cap: [true, false] });
  { const e = st[st.length - 1][1], y = 3.08, m = [0, 3.16, 0.06], o = [...e.map(([x, z]) => [x, y, z]), ...e.slice(1, -1).reverse().map(([x, z]) => [-x, y, z])]; o.forEach((a, i) => k.face([a, o[(i + 1) % o.length], m], P, LIGHT)); }
  glow(k, () => { // the fire waiting in her throat
    const o = (r, y) => range(8).map(i => [Math.cos((i / 8) * TAU) * 0.62 * r, y, -0.52 + Math.sin((i / 8) * TAU) * 0.34 * r]), rings = [o(1.15, 0.44), o(0.8, 0.5), o(0.45, 0.53)];
    range(2).forEach(j => range(8).forEach(i => { const n = (i + 1) % 8; k.face([rings[j][n], rings[j][i], rings[j + 1][i], rings[j + 1][n]], j ? 'orange' : 'autumnRed'); })); k.face([...rings[2]].reverse(), 'yellow');
  });
  both(k, () => {
    // Eye: dark rim, yellow dome, slit pupil looking down her nose at you.
    k.at([0.86, 1.42, 0.52], [86, 0, 180 - 36], () => {
      const disc = (r, z, r2 = r) => range(10).map(i => [Math.cos(((i + 0.5) / 10) * TAU) * r, Math.sin(((i + 0.5) / 10) * TAU) * r2, z]), rings = [disc(0.62, -0.2), disc(0.58, 0.05, 0.56), disc(0.53, 0.1, 0.51), disc(0.47, 0.09, 0.45), disc(0.33, 0.2, 0.31)];
      loft(k, rings.slice(0, 4), i => (i ? 'ink' : P), { cap: [false, false], lift: i => (i ? 0 : LIGHT) });
      // The upper lid, cut on a slant: this is what makes her cross rather than surprised.
      const lid = [[0.62, 0.02], [0.6, 0.26], [0.42, 0.5], [0.12, 0.62], [-0.2, 0.61], [-0.48, 0.5], [-0.6, 0.36]], put = (f, z) => lid.map(([x, y], i) => [x * f, i === 0 || i === 6 ? y : y * f, z]);
      loft(k, [put(1.05, -0.2), put(1, 0.16), put(0.72, 0.3)], P, { cap: [false, true], lift: i => (i ? LIGHT + 0.12 : MID) });
      glow(k, () => {
        loft(k, rings.slice(3), 'yellow', { cap: [false, true], lift: (i, j) => (j > 4 ? 0 : 0.1) });
        k.face([[0.1, 0.33, 0.215], [0.0, -0.04, 0.23], [0.1, -0.36, 0.18], [0.2, -0.04, 0.23]], 'ink');
        k.face([[-0.05, 0.02, 0.24], [-0.05, 0.13, 0.24], [-0.17, 0.13, 0.24], [-0.17, 0.02, 0.24]].reverse(), 'white');
      });
    }, 1.22);
    // Lashes: she did get dressed this morning.
    range(3).forEach(i => { const z = 0.62 - i * 0.17; claw(k, [[1.22, 0.98 - i * 0.03, z], [1.5, 0.8, z + 0.1 - i * 0.05], [1.74, 0.52, z + 0.3 - i * 0.12]], 0.07, 4, 'ink', { side: [0, 0, 1] }); });
    // Heavy brow, scowling down to the bridge of the nose.
    sweep(k, [[1.2, 0.3, 1.2], [1.36, 0.92, 1.42], [1.2, 1.56, 1.17], [0.78, 2.06, 0.78], [0.24, 2.3, 0.6]], (t, i) => { const [a, b] = [[0.12, 0.1], [0.32, 0.25], [0.35, 0.28], [0.3, 0.22], [0.1, 0.08]][i]; return ngon(a, 6, b); }, P, { side: [1, 0.3, -0.25], lift: (i, j) => (j < 3 ? LIGHT + 0.14 : MID) });
    // Horns: a big pair and a small pair.
    const horn = (p, r, n) => { const q = smooth(p, n), m = q.length - 1; sweep(k, q, (t, i) => ngon(i === m ? 0 : r * (1 - 0.74 * t) * (i % 2 ? 1.08 : 0.92), 6), HORN, { side: [0.2, 0, 1], cap: [false, false], lift: i => (i % 2 ? -0.14 : 0.1) }); };
    horn([[0.62, 0.1, 0.85], [1.0, -0.5, 1.55], [1.5, -1.3, 2.0], [1.75, -2.1, 2.2], [1.7, -2.75, 2.75]], 0.36, 2);
    horn([[1.02, 0.1, 0.62], [1.45, -0.35, 0.9], [1.75, -0.85, 1.0], [1.85, -1.3, 1.3]], 0.19, 1);
    // Cheek fins that flare when she is cross.
    const root = [[1.08, 0.12, 0.28], [1.16, 0.14, -0.02], [1.02, 0.1, -0.34]], tips = [[2.1, -0.75, 0.62], [2.3, -0.8, -0.16], [1.8, -0.75, -0.88]];
    range(2).forEach(i => web(k, t => mix(root[i], tips[i], t), t => mix(root[i + 1], tips[i + 1], t), { rows: 3, cols: 2, scallop: 0.26, billow: [0, 0.08, 0], off: [0, 0.02, 0] }));
    range(3).forEach(i => claw(k, [root[i], mix(root[i], tips[i], 0.55), add(tips[i], mul(sub(tips[i], root[i]), 0.1))], 0.1, 4, P, { side: [0, 1, 0], lift: MID }));
    // Nostril, flared.
    k.at([0.42, 2.88, 0.52], [62, 0, 180 - 42], () => { const o = (r, z) => ngon(r, 6, r * 0.8).map(([x, y]) => [x, y, z]); loft(k, [o(0.24, -0.12), o(0.17, 0.1), o(0.1, 0.08)], P, { cap: [false, true], capColor: 'ink', lift: LIGHT + 0.1 }); });
    // Teeth, hung along the lip.
    const lip = y => { const i = Math.max(2, st.findIndex(s => s[0] > y) - 1), a = st[i], b = st[Math.min(st.length - 1, i + 1)], t = (y - a[0]) / (b[0] - a[0]); return mix(a[1][5], b[1][5], t); };
    [[1.0, 0.24], [1.32, 0.3], [1.66, 0.26], [1.98, 0.36], [2.28, 0.28], [2.62, 0.58], [2.92, 0.3]].forEach(([y, h]) => { const [x, z] = lip(y); claw(k, [[x - 0.1, y, z + 0.04], [x - 0.08, y + 0.02, z - h]], 0.07 + h * 0.13, 4, 'white'); });
  });
  claw(k, [[0, 3.04, -0.32], [0, 3.07, -0.6]], 0.1, 4, 'white');
  claw(k, [[0, 2.62, 0.48], [0, 2.6, 0.76], [0, 2.44, 1.04]], 0.2, 5, HORN);
  spine(k, 1.15, 0.98, 0.5, 0.5, { w: 0.13 }); spine(k, 0.45, 1.04, 0.72, 0.66, { w: 0.15 }); spine(k, -0.25, 0.8, 0.62, 0.6, { w: 0.14 });
  return settle(k, BIG);
}
function jaw() {
  const k = new Kit('MumJaw', 16);
  const J = (y, w, rim, low, floor) => [y, [[0, floor], [w * 0.6, floor + 0.02], [w * 0.78, rim], [w * 0.96, rim - 0.02], [w * 1.02, lerp(rim, low, 0.5)], [w * 0.68, low + 0.05], [0, low]]];
  const st = [J(-0.36, 0.7, 0.02, -0.2, 0), J(-0.05, 0.94, 0.18, -0.48, -0.04), J(0.55, 0.98, 0.0, -0.62, -0.3), J(1.1, 0.92, -0.02, -0.64, -0.32), J(1.65, 0.88, 0.0, -0.62, -0.3), J(2.15, 0.82, 0.05, -0.62, -0.24), J(2.5, 0.56, 0.06, -0.4, -0.08)];
  hull(k, st, (i, h) => (h === 0 ? 'autumnRed' : h === 1 ? 'pink' : h > 4 ? CREAM : P), { lift: (i, h) => (h === 0 ? -0.45 : h === 1 ? -0.3 : h > 4 ? 0.16 : h === 4 ? MID + 0.08 : LIGHT + 0.06), capColor: P });
  // Tongue, curling up mid-shout.
  sweep(k, [[0, 0.15, -0.2], [0, 0.7, -0.16], [0, 1.25, -0.2], [0, 1.75, -0.12], [0, 2.1, 0.08]], (t, i) => { const w = [0.32, 0.4, 0.38, 0.3, 0.1][i]; return [[w, 0], [w * 0.55, 0.09], [0, 0.03], [-w * 0.55, 0.09], [-w, 0], [0, -0.1]]; }, 'pink', { lift: (i, j) => (j === 1 || j === 2 ? -0.1 : 0) });
  both(k, () => {
    [[0.75, 0.96, 0.24], [1.05, 0.92, 0.3], [1.36, 0.9, 0.26], [1.66, 0.87, 0.32], [2.06, 0.82, 0.58], [2.36, 0.64, 0.28]].forEach(([y, w, h]) => claw(k, [[w * 0.87, y, -0.06], [w * 0.89, y + 0.03, h]], 0.07 + h * 0.13, 4, 'white'));
    claw(k, [[0.78, 0.35, -0.42], [0.98, 0.0, -0.62], [1.08, -0.4, -0.66]], 0.15, 4, HORN); claw(k, [[0.6, 1.05, -0.5], [0.74, 0.8, -0.72], [0.8, 0.5, -0.78]], 0.12, 4, HORN);
  });
  claw(k, [[0, 2.2, -0.46], [0, 2.16, -0.8], [0, 1.92, -1.08]], 0.16, 5, HORN);
  return settle(k, BIG);
}

// ---------------------------------------------------------------- wings
/** A sail between two spars (functions of 0..1), scalloped at the far edge, bellied up like a filled sail, drawn on both sides. */
function web(k, a, b, { rows = 6, cols = 4, scallop = 0.16, billow = [0, 0, 0.35], off = [0, 0, 0.025], from = 0 } = {}) {
  const at = (r, c) => { const s = c / cols, S = Math.sin(Math.PI * s), t = (from + (1 - from) * (r / rows)) * (1 - scallop * S); return add(mix(a(t), b(t), s), mul(billow, S * Math.sin(Math.PI * Math.min(1, 0.15 + t * 0.75)))); };
  const G = range(rows + 1).map(r => range(cols + 1).map(c => at(r, c))), n0 = cross(sub(G[rows][0], G[0][0]), sub(G[rows][cols], G[0][0])), flip = dot(n0, off) < 0;
  const band = r => { const t = (r + 0.5) / rows; return t < 0.3 ? ['orange', 0.12] : t < 0.5 ? ['orange', 0] : t < 0.7 ? ['autumn', -0.12] : t < 0.86 ? ['autumnRed', -0.08] : ['autumnRed', -0.34]; };
  range(rows).forEach(r => range(cols).forEach(c => {
    const q = [[r, c], [r + 1, c], [r + 1, c + 1], [r, c + 1]], [col, l] = band(r), side = s => q.map(([y, x]) => add(G[y][x], mul(off, y === rows ? 0 : s)));
    const top = side(1), low = side(-1); k.face(flip ? [...top].reverse() : top, col, l); glow(k, () => k.face(flip ? low : [...low].reverse(), col, l + 0.14)); // lit through from above, so the underside stays warm
  }));
}
const bend = (a, m, b) => t => { const s = 1 - t; return a.map((_, i) => s * s * a[i] + 2 * s * t * (2 * m[i] - (a[i] + b[i]) / 2) + t * t * b[i]); }; // through m at the middle
/** A long finger bone along a curve, with a gold claw past the sail. */
function finger(k, f, r0, r1, n = 4) {
  sweep(k, range(n + 1).map(i => f(i / n)), t => ngon(lerp(r0, r1, t), 5), P, { side: [0, 0, 1], cap: [true, false], lift: (i, j) => (i ? MID : LIGHT) });
  const e = f(1), d = unit(sub(e, f(0.9))); claw(k, [sub(e, mul(d, 0.12)), add(e, mul(d, 0.42))], r1 * 1.7, 4, HORN, { side: [0, 0, 1] });
}
const W = RIG.wrist, SEAM = [5.15, -4.7, 0];
function wingIn() {
  const k = new Kit('MumWingInR', 17), E = [2.3, -0.95, 0.35];
  const root = bend([-0.1, -0.2, 0], [-0.35, -2.3, -0.3], [-0.7, -4.5, -0.75]), rib = bend(E, [2.45, -2.9, 0.42], [2.35, -5.0, 0.1]), seam = bend(W, [5.4, -2.0, 0.2], SEAM);
  web(k, root, rib, { scallop: 0.2 }); web(k, rib, seam, { scallop: 0.2 });
  web(k, t => mix([0.2, 0.55, -0.12], [0, 0, -0.12], t), t => add(mix(W, E, t), [0, 0, -0.14]), { rows: 2, cols: 3, scallop: 0, billow: [0, 0, 0.08] });
  sweep(k, range(4).map(i => mix([0.1, 0.55, -0.12], add(W, [0, 0, -0.1]), i / 3)), () => ngon(0.085, 4), P, { side: [0, 0, 1], lift: LIGHT, cap: [false, false] }); // the tendon along the front web
  finger(k, rib, 0.17, 0.07); finger(k, seam, 0.2, 0.08);
  limb(k, [[[-0.62, 0.1, -0.12], 0.26], [[-0.3, 0.05, -0.05], 0.58], [[0.25, -0.05, 0.03], 0.66], [[0.95, -0.38, 0.14], 0.5], [[1.75, -0.74, 0.28], 0.33], [E, 0.37], [[3.1, -0.6, 0.34], 0.33], [[4.3, 0.04, 0.22], 0.24], [W, 0.31], [[5.55, 0.68, 0.1], 0.14]], 7, P, { side: [0, 0, 1], lift: (i, j) => (i % 3 === 1 ? MID : i % 3 ? MID + 0.08 : DEEP + 0.1) });
  claw(k, [add(E, [0, -0.1, 0.1]), add(E, [-0.1, -0.4, 0.5]), add(E, [-0.1, -0.95, 0.7])], 0.17, 4, HORN);
  claw(k, [add(W, [-0.05, 0.15, 0]), add(W, [0.05, 0.75, 0.22]), add(W, [0.4, 1.2, 0.1])], 0.2, 5, HORN);
  return settle(k);
}
function wingOut() {
  const k = new Kit('MumWingOutR', 18), O = [0, 0, 0];
  const f = [bend(O, [3.9, 0.35, 0.15], [6.9, -2.1, -0.15]), bend(O, [3.2, -1.7, 0.18], [5.4, -4.9, -0.1]), bend(O, [1.75, -2.6, 0.15], [2.75, -6.0, -0.1]), bend([-0.12, 0, 0], [-0.04, -2.55, 0.1], sub(SEAM, W))];
  range(3).forEach(i => web(k, f[i + 1], f[i], { scallop: [0.2, 0.2, 0.2][i], rows: 7, billow: [0, 0, 0.42] }));
  finger(k, f[0], 0.27, 0.07, 6); finger(k, f[1], 0.2, 0.07, 5); finger(k, f[2], 0.18, 0.07, 5);
  k.blob([0.02, 0, 0], [0.36, 0.34, 0.33], P, { detail: 0, rough: 0.04 }); k.f.slice(-20).forEach(q => { q.lift = MID; });
  return settle(k);
}

// ---------------------------------------------------------------- limbs
/** Three toes fanned round a paw, each ending in a big gold claw. dir: the way they reach; up: the back of the paw. */
function paw(k, at, dir, up, size, { spread = 34, curl = 0.35, toes = 3, thumb = true } = {}) {
  const D = unit(dir), S = unit(cross(D, up)), N = cross(S, D);
  range(toes).forEach(i => {
    const a = (i - (toes - 1) / 2) * spread * Math.PI / 180, d = add(mul(D, Math.cos(a)), mul(S, Math.sin(a))), p = (l, h) => add(at, add(mul(d, l * size), mul(N, h * size)));
    limb(k, [[p(0.05, 0), 0.2 * size], [p(0.5, 0.14), 0.22 * size], [p(0.85, 0.02), 0.17 * size]], 5, P, { side: S, lift: LIGHT });
    claw(k, [p(0.72, 0.06), p(1.12, 0.0 - curl * 0.35), p(1.4, -curl - 0.18)], 0.17 * size, 5, HORN, { side: S });
  });
  if (thumb) { const p = (l, h) => add(at, add(mul(D, l * size), mul(N, h * size))); claw(k, [p(-0.1, 0), p(-0.5, -0.2), p(-0.55, -0.6)], 0.17 * size, 4, HORN, { side: S }); }
}
function leg() {
  const k = new Kit('MumLegR', 19);
  const K = [0.5, 1.15, -0.85], A = [0.55, -0.5, -1.65];
  limb(k, [[[-0.35, -0.5, 0.35], 0.3], [[-0.05, -0.2, 0.1], 0.82, 0.8], [[0.2, 0.3, -0.2], 0.78, 0.82], [[0.4, 0.85, -0.6], 0.52, 0.56], [K, 0.38], [add(K, [0, 0.25, -0.12]), 0.16]], 8, P, { side: [1, 0, 0.3], lift: (i, j) => (i < 2 ? MID : LIGHT - 0.06) });
  limb(k, [[add(K, [0, 0.12, 0.06]), 0.2], [add(K, [0, -0.1, -0.12]), 0.38], [mix(K, A, 0.45), 0.35, 0.38], [mix(K, A, 0.85), 0.2], [A, 0.25], [add(A, [0, -0.2, -0.05]), 0.1]], 7, P, { side: [1, 0, 0], lift: i => (i < 2 ? LIGHT - 0.04 : MID + 0.04) });
  limb(k, [[add(A, [0, -0.1, 0.06]), 0.16], [add(A, [0.02, 0.05, -0.08]), 0.28, 0.24], [add(A, [0.04, 0.5, -0.32]), 0.34, 0.2], [add(A, [0.04, 0.62, -0.38]), 0.22, 0.14]], 6, P, { side: [1, 0, 0], lift: LIGHT });
  paw(k, add(A, [0.04, 0.42, -0.28]), [0.05, 0.9, -0.42], [0, 0.42, 0.9], 0.95, { curl: 0.5 });
  claw(k, [add(K, [0, 0.12, 0.1]), add(K, [0.04, 0.42, 0.36]), add(K, [0.05, 0.45, 0.75])], 0.16, 4, HORN);
  return settle(k);
}
function arm() {
  const k = new Kit('MumArmR', 20), E = [0.6, 0.1, -0.8], H = [0.42, 1.2, -1.05];
  limb(k, [[[-0.38, 0.05, 0.38], 0.2], [[-0.1, 0, 0.08], 0.56, 0.52], [[0.2, 0.02, -0.25], 0.48], [mix([0.2, 0, -0.3], E, 0.65), 0.31], [E, 0.29], [add(E, [0.08, -0.12, -0.14]), 0.12]], 7, P, { side: [0, 1, 0], lift: i => (i < 2 ? MID : LIGHT - 0.05) });
  limb(k, [[add(E, [0, -0.2, 0]), 0.16], [add(E, [0, 0.02, 0]), 0.3], [mix(E, H, 0.4), 0.29], [mix(E, H, 0.85), 0.18], [H, 0.24, 0.2], [add(H, [0, 0.4, -0.02]), 0.27, 0.16], [add(H, [0, 0.52, -0.03]), 0.18, 0.1]], 6, P, { side: [1, 0, 0], lift: i => (i < 3 ? LIGHT - 0.05 : LIGHT + 0.06) });
  paw(k, add(H, [0, 0.25, 0]), [-0.05, 1, 0.02], [0, 0, 1], 0.78, { spread: 38, curl: 0.4 });
  claw(k, [add(E, [0, -0.1, 0]), add(E, [0.05, -0.45, 0.05]), add(E, [0.05, -0.72, 0.25])], 0.13, 4, HORN);
  return settle(k);
}

// ---------------------------------------------------------------- build
const HOME = [0, 0, 16];
export default function (out) {
  studio(); const list = [], put = (kit, at, o = {}) => list.push(finish(kit, { out, at: add(at, [-400, 0, 0]), ground: false, reach: 1.3, ao: 0.42, tones: 0.16, drift: 0.035, ...o }));
  const inR = wingIn(), outR = wingOut(), legR = leg(), armR = arm(), sail = { ao: 0.2, tones: 0.05, drift: 0.03, rays: 10 };
  put(body(), [60, 0, 3]); put(neck(), [66, 0, 2]); put(head(), [73, -1, 2]); put(jaw(), [79, -1, 2]); put(tail(), [84, 1, 2]); put(tailTip(), [88, 1, 2]);
  put(inR, [66, 12, 2], sail); put(mirror(inR, 'MumWingInL'), [54, 12, 2], sail); put(outR, [76, 12, 2], sail); put(mirror(outR, 'MumWingOutL'), [44, 12, 2], sail);
  put(legR, [92, 0, 3]); put(mirror(legR, 'MumLegL'), [95, 0, 3]); put(armR, [98, 0, 3]); put(mirror(armR, 'MumArmL'), [101, 0, 3]);
  bpy.data.materials.get('Paint').use_backface_culling = true; // what Roblox will show
  assemble(POSE); assemble(STRESS);
  return list;
}
/** Copies of the same parts hung together, for judging only. Degrees. */
const POSE = { at: HOME, root: [2, 0, 180], neck: [[24, 0, 4], [2, 0, 4], [-12, 0, 3], [-16, 0, 2]], head: [-10, 0, 0], jaw: [-30, 0, 0], tail: [[-4, 0, 3], [5, 0, 7], [6, 0, 9], [2, 0, 4], [-8, 0, -8]], tip: [-8, 0, -10], wing: [4, -22, 0], wrist: [0, 14, 0], leg: [0, 0, 0], arm: [4, 0, 0] };
/** Every joint about as far as the game may bend it, to look for gaps. */
const STRESS = { at: [-70, 0, 16], root: [0, 0, 180], neck: [[33, 0, 0], [0, 0, 35], [-35, 0, 0], [0, 0, -35]], head: [-33, 0, 0], jaw: [-35, 0, 0], tail: [[33, 0, 0], [0, 0, 35], [-35, 0, 0], [0, 0, -35], [35, 0, 0]], tip: [0, 0, 35], wing: [0, 35, 0], wrist: [0, -35, 0], leg: [-30, 0, 0], arm: [30, 0, 0] };
function assemble(q) {
  const D = bpy.data, link = bpy.context.scene.collection.objects, r = Math.PI / 180, R = RIG;
  const hang = (name, parent, at, rot = [0, 0, 0], scale = 1) => { const o = D.objects.new(`${name}_${D.objects.length}Copy`, D.objects.get(name).data); if (parent) o.parent = parent; o.location = at; o.rotation_euler = rot.map(x => x * r); o.scale = [scale, scale, scale]; link.link(o); return o; };
  const root = hang('MumBody', null, q.at, q.root);
  let p = root; q.neck.forEach((rot, i) => { p = hang('MumNeck', p, i ? [0, R.neckPitch, 0] : R.neck, rot, R.neckScale[i] / (R.neckScale[i - 1] ?? 1)); });
  const h = hang('MumHead', p, R.head, q.head, R.headScale / R.neckScale[3]); hang('MumJaw', h, R.jaw, q.jaw);
  p = root; q.tail.forEach((rot, i) => { p = hang('MumTail', p, i ? [0, -R.tailPitch, 0] : R.tail, rot, R.tailScale[i] / (R.tailScale[i - 1] ?? 1)); });
  hang('MumTailTip', p, R.tip, q.tip, R.tipScale / R.tailScale[4]);
  for (const [s, S] of [[1, 'R'], [-1, 'L']]) {
    const at = ([x, y, z]) => [x * s, y, z], rot = ([x, y, z]) => [x, y * s, z * s], w = hang('MumWingIn' + S, root, at(R.wing), rot(q.wing)); hang('MumWingOut' + S, w, at(R.wrist), rot(q.wrist));
    hang('MumLeg' + S, root, at(R.leg), rot(q.leg)); hang('MumArm' + S, root, at(R.arm), rot(q.arm));
  }
}
// Offsets are in her own axes: +Y is ahead of her.
const look = (label, from, target, lens = 40, home = HOME) => ({ label, location: add(home, [-from[0], -from[1], from[2]]), target: add(home, [-target[0], -target[1], target[2]]), lens });
export const tile = 800;
export const views = [
  look('Front three-quarter', [15, 24, 1], [0, 1.5, 0], 36), look('Low front', [-3, 25, -7], [0, 1, 0.8], 36),
  look('Rear three-quarter', [-17, -26, 10], [0, 0, 0], 36), look('Side', [34, 0, 1], [0, -0.5, 0.5], 40),
  look('Face', [5, 18.5, 2.2], [0, 8.6, 1.6], 48), look('Chasing, 60 m', [6, 62, -8], [0, 0, 0], 50),
  look('Stress, side', [26, 6, 3], [0, 0, 0], 32, STRESS.at), look('Stress, front', [8, 24, 9], [0, 0, 0], 32, STRESS.at),
  { label: 'Parts', location: [-322, -24, 16], target: [-322, 5, 0], lens: 24 },
];
