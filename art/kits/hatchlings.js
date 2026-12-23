// What children collect: dragon eggs, the babies that hatch out of them, and the nests they sit in.
// Anything 'white' is recoloured by code; everything that keeps its own colour is a separate part.
import bpy from 'bpy';
import { Kit, PAL, finish, studio, vec, rng } from '../lib/kit.js';
const { sub, add, mul, cross, len, unit } = vec, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const TAU = Math.PI * 2, range = n => Array.from({ length: n }, (_, i) => i), lerp = (a, b, t) => a + (b - a) * t, mix = (a, b, t) => a.map((x, i) => lerp(x, b[i], t));
const val = (c, ...a) => (typeof c === 'function' ? c(...a) : c), W = 'white';

// ---------------------------------------------------------------- shared modelling moves
/** Skin a list of rings. Each ring runs counter-clockwise about the direction of travel. */
function loft(k, rings, color, { cap = [true, true], closed = false, lift = 0 } = {}) {
  const ids = rings.map(r => r.map(p => k.vert(p))), n = rings.length, m = rings[0].length;
  for (let i = 0; i < (closed ? n : n - 1); i++) for (let j = 0; j < m; j++) { const a = ids[i], b = ids[(i + 1) % n], q = (j + 1) % m, c = val(color, i, j); if (c) k.poly([a[j], a[q], b[q], b[j]], c, val(lift, i, j)); }
  if (!closed && cap[0]) k.poly([...ids[0]].reverse(), val(color, 0, 0), val(lift, 0, 0));
  if (!closed && cap[1]) k.poly(ids[n - 1], val(color, n - 2, 0), val(lift, n - 2, 0));
}
/** Run a cross-section along a path. sec(t, i) gives [u, w] points; u lies along `side`, w along travel x side. */
function sweep(k, path, sec, color, o = {}) {
  const n = path.length, { side = [1, 0, 0], closed = false } = o;
  loft(k, path.map((p, i) => {
    const a = path[closed ? (i - 1 + n) % n : Math.max(0, i - 1)], b = path[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
    const T = unit(sub(b, a)), s = val(side, i), U = unit(sub(s, mul(T, dot(s, T)))), V = cross(T, U);
    return val(sec, i / (n - 1), i).map(([u, w]) => add(p, add(mul(U, u), mul(V, w))));
  }), color, o);
}
const ngon = (r, n, ph = 0.5, s = 1) => range(n).map(i => [Math.cos(((i + ph) / n) * TAU) * r, Math.sin(((i + ph) / n) * TAU) * r * s]);
/** A bent cone: horns, claws, spines. */
function spike(k, a, b, r, color, { sides = 5, bend = [0, 0, 0], tip = color, lift = 0, squash = 1, side } = {}) {
  const m = add(mix(a, b, 0.5), bend), d = unit(sub(b, a));
  sweep(k, [a, m, b], (t, i) => ngon([r, r * 0.7, 0][i], sides, 0.5, squash), i => (i ? tip : color), { side: side ?? (Math.abs(d[0]) > 0.8 ? [0, 1, 0] : [1, 0, 0]), cap: [false, false], lift });
}
/** Build once, then again mirrored in x. `flip` builds only the mirrored one. */
function flip(k, fn) { const v = k.v.length, f = k.f.length; fn(-1); for (let i = v; i < k.v.length; i++) k.v[i] = [-k.v[i][0], k.v[i][1], k.v[i][2]]; for (let i = f; i < k.f.length; i++) k.f[i].ids = [...k.f[i].ids].reverse(); }
function both(k, fn) { fn(1); flip(k, fn); }
/** Make everything built inside unlit, so it reads as wet and glossy. */
function glow(k, fn) { const f = k.f.length; fn(); for (let i = f; i < k.f.length; i++) k.f[i].glow = true; }
/** A soft-cornered ball of even facets: a cube pushed towards a sphere (round 0 to 1), then shaped by `warp`. */
function ball(k, at, r, n, { round = 0.8, warp = p => p, color = W, lift = 0, rot } = {}) {
  k.at(at, rot, () => {
    for (const a of [0, 1, 2]) for (const s of [-1, 1]) {
      const u = (a + 1) % 3, w = (a + 2) % 3, id = range(n + 1).map(i => range(n + 1).map(j => {
        const p = [0, 0, 0]; p[a] = s; p[u] = Math.tan((i / n - 0.5) * Math.PI / 2); p[w] = Math.tan((j / n - 0.5) * Math.PI / 2);
        const q = warp(mix(mul(p, 0.8), unit(p), round)); return k.vert([q[0] * r[0], q[1] * r[1], q[2] * r[2]]);
      }));
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const q = [id[i][j], id[i + 1][j], id[i + 1][j + 1], id[i][j + 1]]; k.poly(s > 0 ? q : q.reverse(), color, lift); }
    }
  });
}
/** Where a ray first meets what has been built so far. */
function surface(k) {
  const T = k.f.flatMap(f => range(f.ids.length - 2).map(i => [k.v[f.ids[0]], k.v[f.ids[i + 1]], k.v[f.ids[i + 2]]]));
  return (o, d) => {
    let best = null;
    for (const [a, b, c] of T) {
      const e1 = sub(b, a), e2 = sub(c, a), p = cross(d, e2), det = dot(e1, p); if (det < 1e-9) continue;
      const s = sub(o, a), u = dot(s, p) / det, q = cross(s, e1), v = dot(d, q) / det, t = dot(e2, q) / det;
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6 || t < 0) continue; if (!best || t < best.t) best = { t, p: add(o, mul(d, t)) };
    }
    return best?.p ?? null;
  };
}
/** Axes for something stuck on a face: n points out (yaw to +X, pitch up), u runs to the dragon's left, v up. */
function frame(yaw, pitch, roll = 0) {
  const r = Math.PI / 180, n = [Math.sin(yaw * r) * Math.cos(pitch * r), Math.cos(yaw * r) * Math.cos(pitch * r), Math.sin(pitch * r)], u = unit(cross([0, 0, 1], n)), v = cross(n, u), c = Math.cos(roll * r), s = Math.sin(roll * r);
  return { n, u: add(mul(u, c), mul(v, s)), v: add(mul(v, c), mul(u, -s)) };
}
/** Drop flat [x, z] points onto a surface along -n and return them `off` proud of it. x is the kit's own X for yaw 0. */
function press(hit, c, fr, pts, off) { return pts.map(([x, z]) => { const o = add(c, add(mul(fr.u, -x), mul(fr.v, z))), p = hit(add(o, mul(fr.n, 1)), mul(fr.n, -1)); return add(p ?? o, mul(fr.n, off)); }); }
/** A painted patch between an upper and a lower line of points. */
function patch(k, hi, lo, color, lift = 0) { for (let i = 0; i < hi.length - 1; i++) k.face([hi[i], hi[i + 1], lo[i + 1], lo[i]], color, val(lift, i)); }

// ---------------------------------------------------------------- the egg
const EH = 0.9, ER = 0.32, NS = 11, NR = 10; // height, girth, scales round, rows up
/** A point on the egg at angle a, phi from the bottom (0) to the top (pi), `off` proud. */
function egg(a, phi, off = 0) {
  const P = f => [ER * Math.sin(f) * (1 + 0.17 * Math.cos(f)), (EH / 2) * (1 - Math.cos(f))], [r, z] = P(phi), [r2, z2] = P(phi + 0.01), [r1, z1] = P(phi - 0.01), l = Math.hypot(r2 - r1, z2 - z1);
  const nr = (z2 - z1) / l, nz = -(r2 - r1) / l, q = r + nr * off; return [Math.cos(a) * q, Math.sin(a) * q, z + nz * off];
}
const phiAt = z => Math.acos(1 - (2 * z) / EH);
const crack = rng(5), jag = range(2).map(() => range(NS).map(() => (crack() - 0.5) * 0.13)); // the ragged line both halves share
const CUT = 5;
/** Scales from row j0 to j1. Each is a kite whose lower tip lifts off the one below. */
function scales(k, j0, j1, { off = 0, raise = 0.024, inside = false, lift = 0 } = {}) {
  const A = (j, i) => ((i + (j % 2) * 0.5) / NS) * TAU, F = (j, i) => (j / NR) * Math.PI + (j === CUT || j === CUT + 1 ? jag[j - CUT][((i % NS) + NS) % NS] : 0) * (j0 === 1 && j1 === NR - 1 ? 0 : 1);
  const P = (j, i, o = 0) => egg(j === 0 || j === NR ? 0 : A(j, i), F(j, i), off + o);
  for (let j = j0; j <= j1; j++) for (let i = 0; i < NS; i++) {
    const m = j % 2 ? i + 1 : i, l = P(j, i), r = P(j, i + 1), t = P(j + 1, m), b = P(j - 1, m);
    if (inside) { k.face([l, t, r, b], W, lift); continue; }
    if (j === 1) { k.face([b, r, t, l], W, -0.05); continue; }
    const up = egg(A(j - 1, m), F(j - 1, m) - 0.035, off + raise * (j === NR - 1 ? 0.8 : 1)), s = ((i * 7 + j * 5) % 5) * 0.016;
    k.face([l, up, t], W, 0.02 + s); k.face([up, r, t], W, s - 0.05); k.face([l, b, up], W, -0.22); k.face([b, r, up], W, -0.22);
  }
}
function eggShell(name = 'EggShell') { const k = new Kit(name, 5); scales(k, 1, NR - 1); return k; }
function eggHalf(top) {
  const k = new Kit(top ? 'EggHalfTop' : 'EggHalfBottom', 6), [a, b] = top ? [CUT + 1, NR - 1] : [1, CUT], T = -0.035;
  scales(k, a, b); scales(k, a, b, { off: T, inside: true, lift: 0.22 });
  for (let i = 0; i < NS; i++) { // the broken edge
    const A = (j, q) => ((q + (j % 2) * 0.5) / NS) * TAU, P = (j, q, o) => egg(A(j, q), (j / NR) * Math.PI + jag[j - CUT][q % NS], o), m = i + 1;
    for (const [p, q] of [[[CUT, i], [CUT + 1, m]], [[CUT + 1, m], [CUT, i + 1]]]) { const f = [P(...p, 0), P(...q, 0), P(...q, T), P(...p, T)]; k.face(top ? [...f].reverse() : f, W, 0.35); }
  }
  return k;
}
/** A raised band along [angle, phi] points: sunk sides, a chamfered shoulder and a ridge. w(t, i) is its half width in metres. */
function ribbon(k, path, w, { proud = 0.044, closed = false, lift = 0.1 } = {}) {
  const M = p => [p[0] * ER * Math.sin(p[1]), p[1] * EH * 0.46], n = path.length;
  const rings = path.map((p, i) => {
    const a = M(path[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]), b = M(path[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]); let dx = b[0] - a[0]; if (closed && Math.abs(dx) > ER) dx -= Math.sign(dx) * TAU * ER * Math.sin(p[1]);
    const dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, q = val(w, i / (n - 1), i), S = (s, o) => egg(p[0] - (dy / l) * s / (ER * Math.sin(p[1])), p[1] + (dx / l) * s / (EH * 0.46), o);
    return [S(-q, -0.004), S(-q * 0.86, proud * 0.8), S(0, proud), S(q * 0.86, proud * 0.8), S(q, -0.004)];
  }), ids = rings.map(r => r.map(p => k.vert(p)));
  for (let i = 0; i < (closed ? n : n - 1); i++) for (let j = 0; j < 4; j++) k.poly([ids[i][j], ids[(i + 1) % n][j], ids[(i + 1) % n][j + 1], ids[i][j + 1]], W, j === 0 || j === 3 ? -0.08 : j === 1 ? 0 : lift);
}
/** A raised, chamfered stud on the egg from an outline in metres round [angle, phi]. */
function stud(k, a, phi, o, proud = 0.045) {
  const at = (s, h) => o.map(([x, y]) => k.vert(egg(a + (x * s) / (ER * Math.sin(phi)), phi + (y * s) / (EH * 0.46), h))), r0 = at(1, -0.006), r1 = at(0.94, proud * 0.6), r2 = at(0.68, proud), c = k.vert(egg(a, phi, proud * 1.1)), n = o.length;
  range(n).forEach(i => { const q = (i + 1) % n; k.poly([r0[i], r0[q], r1[q], r1[i]], W, -0.08); k.poly([r1[i], r1[q], r2[q], r2[i]], W, 0.14); k.poly([r2[i], r2[q], c], W); });
}
function eggMark(which) {
  const k = new Kit('EggMark' + which, 7);
  if (which === 'A') { // spots, big and small
    [[0.2, 0.52, 0.1], [1.55, 0.36, 0.085], [2.7, 0.55, 0.095], [3.9, 0.4, 0.1], [5.15, 0.56, 0.088], [0.9, 0.7, 0.06], [2.05, 0.75, 0.05], [3.35, 0.68, 0.055], [4.55, 0.73, 0.058], [5.75, 0.3, 0.06], [2.9, 0.2, 0.055], [0.75, 0.24, 0.05]].forEach(([a, z, r], i) => stud(k, a, phiAt(z), ngon(r, i < 5 ? 8 : 6, i * 0.3, 1.1)));
  } else if (which === 'B') { // a zigzag belt with a diamond in every notch
    const n = 7; ribbon(k, range(n * 2).map(i => [(i / (n * 2)) * TAU, phiAt(i % 2 ? 0.54 : 0.38)]), 0.036, { closed: true });
    range(n).forEach(i => { const a = ((i * 2) / (n * 2)) * TAU; stud(k, a, phiAt(0.6), [[0.036, 0], [0, 0.058], [-0.036, 0], [0, -0.058]]); stud(k, a + TAU / (n * 2), phiAt(0.29), [[0.036, 0], [0, 0.058], [-0.036, 0], [0, -0.058]]); });
  } else if (which === 'C') { // flames licking up from the base
    range(7).forEach(i => { const a = (i / 7) * TAU, h = i % 2 ? 0.8 : 0.62, s = i % 2 ? 1 : -1; ribbon(k, [0.07, 0.2, 0.36, 0.52, 0.8, 1].map((t, j) => [a + s * [0, 0.09, 0.02, -0.12, -0.06, 0.1][j], phiAt(lerp(0.06, h, t))]), (t, j) => [0.03, 0.07, 0.092, 0.064, 0.038, 0.002][j]); });
  } else { // a crown of thorns round the shoulders, jewels under it
    const n = 7, z0 = 0.575; ribbon(k, range(14).map(i => [(i / 14) * TAU, phiAt(z0)]), 0.034, { closed: true });
    range(n).forEach(i => {
      const a = (i / n) * TAU, w = 0.3, base = [[a - w, z0 + 0.02], [a + w, z0 + 0.02]].map(([q, z]) => egg(q, phiAt(z), 0.032)), mid = egg(a, phiAt(z0 + 0.03), 0.056), tip = egg(a, phiAt(0.85), 0.055), in_ = egg(a, phiAt(0.74), -0.01);
      k.face([base[0], mid, tip], W, 0.02); k.face([mid, base[1], tip], W, 0.14); k.face([base[0], tip, in_], W, -0.1); k.face([base[1], in_, tip], W, -0.1);
      stud(k, a + Math.PI / n, phiAt(0.44), [[0.042, 0], [0, 0.066], [-0.042, 0], [0, -0.066]]); stud(k, a, phiAt(0.33), ngon(0.026, 4, 0));
    });
  }
  return k;
}
export const EGG_IN_CRADLE = [0, 0, 0.07];
/** A stick, a little crooked, sawn at both ends. */
function twig(k, a, b, r, color, { sides = 4, bend = 0, lift = 0, end = 'plankLight' } = {}) {
  const d = unit(sub(b, a)), sd = Math.abs(d[0]) > 0.9 ? [0, 1, 0] : [1, 0, 0], path = bend ? [a, add(mix(a, b, 0.5), [0, 0, bend]), b] : [a, b], n = path.length, f = k.f.length;
  sweep(k, path, (t, i) => ngon(r * [1, bend ? 0.95 : 0.5, 0.45][i], sides, sides === 4 ? (a[0] * 7.3 + a[1] * 3.1) % 1 : 0.5), color, { side: sd, lift: (i, j) => lift + (j % 2 ? 0.05 : -0.04) });
  for (const q of k.f.slice(-2)) { q.color = end; q.lift = 0; }
}
function eggCradle() {
  const k = new Kit('EggCradle', 21), r = rng(3);
  k.box([0, 0, 0.018], [0.2, 0.46, 0.036], 'timberDark', { bevel: 0.01 }); // the plank that bolts to the rack
  // Leather sling: a deep eight-sided bowl, thick at the rim.
  const N = 10; k.lathe([0, 0, 0], [[0.12, 0.034], [0.2, 0.05], [0.25, 0.13], [0.26, 0.2], [0.238, 0.205], [0.218, 0.13], [0.14, 0.066]], N, (i, j) => (j === 4 ? 'plankLight' : j > 4 ? 'dirt' : 'plank'), { cap: false, lift: (i, j) => (j === 4 ? 0.1 : i % 2 ? 0.04 : -0.05) });
  k.lathe([0, 0, 0], [[0.14, 0.066], [0, 0.06]], N, 'dirtDark', { cap: false });
  // Twigs woven round the rim.
  range(10).forEach(i => { const a = (i / 10) * TAU + r() * 0.2, l = 0.13 + r() * 0.04, z = [0.15, 0.21, 0.185][i % 3], q = [0.256, 0.236, 0.262][i % 3], c = [Math.cos(a) * q, Math.sin(a) * q, z], t = [-Math.sin(a) * l, Math.cos(a) * l, (r() - 0.5) * 0.09]; twig(k, sub(c, t), add(c, t), 0.017 + r() * 0.007, ['timber', 'trunk', 'timberDark'][i % 3]); });
  // Two straps under the bowl and up over the rim, buckled at the back where the rider's camera sees them.
  both(k, () => {
    const x = 0.115, path = [[-0.215, 0.235], [-0.275, 0.262], [-0.318, 0.2], [-0.29, 0.1], [-0.2, 0.03], [0.2, 0.03], [0.29, 0.1], [0.318, 0.2], [0.275, 0.262], [0.215, 0.235]].map(([y, z]) => [x, y, z]);
    sweep(k, path, () => [[0.036, 0.009], [-0.036, 0.009], [-0.036, -0.009], [0.036, -0.009]], 'roofRed', { side: [1, 0, 0], lift: (i, j) => (j === 0 ? 0.05 : -0.08) });
    k.at([x, -0.327, 0.165], [14, 0, 0], () => { const O = [[-0.045, -0.04], [0.045, -0.04], [0.045, 0.04], [-0.045, 0.04]], I = O.map(p => mul(p, 0.55)), f = (o, y) => o.map(([a, z]) => [a, y, z]), A = f(O, -0.014), B = f(I, -0.014), C = f(O, 0.016), D = f(I, 0.012); range(4).forEach(i => { const j = (i + 1) % 4; k.face([A[i], A[j], B[j], B[i]], 'gold', 0.25); k.face([C[i], C[j], A[j], A[i]], 'gold'); }); k.face([[-0.008, -0.02, -0.03], [0.008, -0.02, -0.03], [0.008, -0.02, 0.03], [-0.008, -0.02, 0.03]], 'yellow', 0.3); });
  });
  return k;
}

// ---------------------------------------------------------------- baby parts they share
/** Lay an eye flat against the skull: finds the plane that touches it round [x, z] looking along yaw, pitch. */
const facing = n => { const u = unit(cross([0, 0, 1], n)); return { n, u, v: cross(n, u) }; };
function socket(hit, { at: [x, z], yaw, pitch, r: [rx, rz] }) {
  const f = frame(yaw, pitch), c0 = [x, 0, z], look = f.n, P = (a, b) => press(hit, c0, f, [[-a * rx, b * rz]], 0)[0], q = 0.75, n = unit(mix(unit(cross(sub(P(q, 0), P(-q, 0)), sub(P(0, q), P(0, -q)))), look, 0.5)), g = facing(n);
  const o = P(0, 0), c = add(o, mul(n, Math.max(...[[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]].map(([a, b]) => dot(sub(press(hit, o, g, [[-a * rx, b * rz]], 0)[0], o), n))) - 0.004)); return { c, fr: g, L: [[-c[0], c[1], c[2]], facing([-n[0], n[1], n[2]])] };
}
/** A big wet eye: white rim, coloured iris, a huge pupil. Highlights are added by `shine`, on the same side of both. */
function eye(k, { c, fr }, [rx, rz], iris, { n = 10, pupil = 0.74 } = {}) {
  const P = (s, h, dz = 0) => range(n).map(i => { const a = ((i + 0.5) / n) * TAU; return k.vert(add(c, add(add(mul(fr.u, Math.cos(a) * rx * s), mul(fr.v, Math.sin(a) * rz * s + dz)), mul(fr.n, h)))); });
  glow(k, () => {
    const r = [P(1, 0.006), P(0.88, 0.014), P(0.88 * pupil, 0.018, rz * 0.1)];
    for (let j = 0; j < 2; j++) for (let i = 0; i < n; i++) { const q = (i + 1) % n, low = -Math.sin(((i + 1) / n) * TAU); k.poly([r[j][i], r[j][q], r[j + 1][q], r[j + 1][i]], j < 1 ? 'white' : iris, j < 1 ? (low < -0.3 ? -0.12 : 0) : low > 0.3 ? 0.35 : low > -0.3 ? 0 : -0.35); }
    k.poly(r[2], 'ink', -0.2);
  });
}
function shine(k, c, fr, [rx, rz]) {
  const dot_ = (x, z, r, n) => glow(k, () => k.face(ngon(1, n, 0.5).map(([a, b]) => add(c, add(add(mul(fr.u, x * rx + a * r * rx), mul(fr.v, z * rz + b * r * rz)), mul(fr.n, 0.023)))), 'white'));
  dot_(0.24, 0.42, 0.3, 6); dot_(-0.3, -0.12, 0.14, 4);
}
/** The socket: a mound of the dragon's own colour from skull to eye, swelling into a brow on top. `tilt` slants the brow (degrees). */
function lid(k, hit, { c, fr }, [rx, rz], { tilt = 0, thick = 0.03, n = 10 } = {}) {
  const ids = range(n).map(i => {
    const a = ((i + 0.5) / n) * TAU, t = Math.max(0, Math.sin(a - (tilt * Math.PI) / 180)) ** 0.6, P = (s, h) => k.vert(add(c, add(add(mul(fr.u, Math.cos(a) * rx * s), mul(fr.v, Math.sin(a) * rz * s)), mul(fr.n, h))));
    const s = 1.16 + 0.1 * t; return [k.vert(press(hit, c, fr, [[-Math.cos(a) * rx * s, Math.sin(a) * rz * s]], -0.008)[0]), P(1.05 + 0.07 * t, 0.007 + thick * t), P(0.985 - 0.04 * t, 0.007 + thick * t * 1.05), P(0.93, 0.004), t];
  });
  for (let i = 0; i < n; i++) { const p = ids[i], q = ids[(i + 1) % n]; for (let j = 0; j < 3; j++) if (j < 2 || p[4] + q[4] > 0.3) k.poly([p[j], q[j], q[j + 1], p[j + 1]], W, [0, 0.12, -0.22][j]); }
}
/** Overlapping belly plates pressed onto the front of a body. rows: [z, half width] from the bottom up. */
function plates(k, hit, rows, color, fr = frame(0, 0), c = [0, 0, 0]) {
  const X = [-1, -0.55, 0.55, 1];
  for (let i = 0; i < rows.length - 1; i++) {
    const [z0, w0] = rows[i], [z1, w1] = rows[i + 1], lo = press(hit, c, fr, X.map(x => [x * w0, z0]), 0.018), hi = press(hit, c, fr, X.map(x => [x * w1, z1]), 0.005), un = press(hit, c, fr, X.map(x => [x * w0, z0]), -0.004);
    for (const q of [0, 3]) { lo[q] = add(un[q], [0, 0, 0]); hi[q] = add(hi[q], mul(fr.n, -0.012)); }
    let clear = 0; for (const u of [0.5, 1.5, 2.5]) for (const t of [0.15, 0.4, 0.65, 0.9]) { const q = Math.floor(u), a = mix(mix(lo[q], lo[q + 1], u - q), mix(hi[q], hi[q + 1], u - q), t), w = hit(add(a, fr.n), mul(fr.n, -1)); if (w && u === 1.5) clear = Math.max(clear, dot(sub(w, a), fr.n) + 0.004); }
    for (const q of [1, 2]) { lo[q] = add(lo[q], mul(fr.n, clear)); hi[q] = add(hi[q], mul(fr.n, clear)); }
    patch(k, hi, lo, color, i % 2 ? 0.12 : 0); patch(k, lo, un, color, -0.25);
  }
}
/** A smile painted on, thick in the middle. line: [x, z] points across. */
function smile(k, hit, corners, w, off = 0.006) {
  // Three steps to a corner, so the flat faces between them stay in front of a round snout.
  const line = corners.flatMap((p, i) => (i ? [1 / 3, 2 / 3, 1].map(t => mix([...corners[i - 1], 0], [...p, 0], t).slice(0, 2)) : [p])), fr = frame(0, 0), n = line.length - 1, th = i => w * Math.sin(Math.PI * lerp(0.12, 0.88, i / n)), up = press(hit, [0, 0, 0], fr, line.map(([x, z], i) => [x, z + th(i)]), off), dn = press(hit, [0, 0, 0], fr, line.map(([x, z], i) => [x, z - th(i)]), off); glow(k, () => patch(k, up, dn, 'ink')); }
/** A laughing mouth: dark inside, pink tongue. */
function laugh(k, hit, top, drop) {
  const fr = frame(0, 0), n = top.length - 1, low = top.map(([x, z], i) => [x, z - drop * Math.sin((Math.PI * i) / n) ** 0.7]), P = (a, o) => press(hit, [0, 0, 0], fr, a, o);
  glow(k, () => { patch(k, P(top, 0.006), P(low, 0.006), 'ink'); const mid = top.map(([x, z], i) => [x * 0.72, lerp(low[i][1], z, i === 0 || i === n ? 0.3 : 0.42)]).slice(1, -1), bot = low.map(([x, z]) => [x * 0.72, z + 0.005]).slice(1, -1); patch(k, P(mid, 0.011), P(bot, 0.011), 'pink'); });
}
function decal(k, hit, c, fr, o, color, off = 0.004, lift = 0) {
  const p = press(hit, c, fr, o, 0).reverse(), m = mul(p.reduce(add), 1 / p.length), n = unit(p.reduce((q, a, i) => add(q, cross(sub(a, m), sub(p[(i + 1) % p.length], m))), [0, 0, 0])), h = Math.max(...p.map(a => dot(sub(a, m), n)), dot(sub(press(hit, m, facing(n), [[0, 0]], 0)[0], m), n)) + off;
  glow(k, () => k.face(p.map(a => add(a, mul(n, h - dot(sub(a, m), n)))), color, lift));
}
/** Flattens the front of a head, so the eyes can look ahead. */
const flatFace = y => (y > 0.62 ? 0.62 + (y - 0.62) * 0.45 : y);
/** A stubby arm from shoulder to paw. */
const arm = (k, a, b, r) => sweep(k, [a, mix(a, b, 0.6), b], (t, i) => ngon([r * 0.85, r, r * 0.8][i], 5), W, { side: [1, 0, 0], lift: i => (i ? 0.08 : 0) });
/** Toe claws along the front of a foot. */
const claws = (k, at, dx, len_ = 0.045, r = 0.02) => [-1, 0, 1].forEach(i => spike(k, add(at, [i * dx, -0.02 - Math.abs(i) * 0.012, 0]), add(at, [i * dx * 1.15, len_ - Math.abs(i) * 0.012, -0.012]), r, 'bone', { sides: 4 }));
/** A thin sheet drawn on both sides, with its own lift. */
const sheet = (k, pts, lift = 0, back = lift) => { k.face(pts, W, lift); k.face([...pts].reverse(), W, back); };
/** A little bat wing along +X: an arm, three fingers and a scalloped skin between them. pts are [x, z]; y gives the pleats. */
function batWing(k, { arm, fingers, root, scale = 1, r = 0.02 }) {
  const S = ([x, z], y = 0) => [x * scale, y * scale, z * scale], wrist = S(arm, -0.02), tips = fingers.map(f => S(f, -0.045)), base = S(root, 0.0), o = [0, 0, 0];
  const edge = [...tips, base];
  for (let i = 0; i < edge.length - 1; i++) { const a = edge[i], b = edge[i + 1], m = add(mix(mix(a, b, 0.5), i === edge.length - 2 ? o : wrist, 0.3), [0, 0.03 * scale, 0]); sheet(k, [wrist, a, m], -0.1, -0.14); sheet(k, i === edge.length - 2 ? [wrist, m, b, o] : [wrist, m, b], -0.02, -0.06); }
  k.rod([-0.03 * scale, 0, 0], wrist, r * 1.25, 5, W, r); tips.forEach((t, i) => spike(k, wrist, t, r * 0.95, W, { sides: 4, lift: 0.08 }));
  spike(k, sub(wrist, [0.01, 0, 0.01]), add(wrist, [0.012 * scale, 0, 0.075 * scale]), r, W, { sides: 4, lift: 0.12 });
}

// ---------------------------------------------------------------- the four babies
/** Where the parts meet, on the body. The left wing mirrors x. */
export const JOINT = {
  1: { head: [0, 0.03, 0.325], wing: [0.125, -0.1, 0.285] },
  2: { head: [0, 0.03, 0.335], wing: [0.115, -0.1, 0.3] },
  3: { head: [0, 0.15, 0.27], wing: [0.15, -0.03, 0.3] },
  4: { head: [0, 0.03, 0.335], wing: [0.085, -0.09, 0.3] },
};
const EYES = {
  1: { at: [0.115, 0.215], yaw: 24, pitch: 6, r: [0.072, 0.09], iris: 'blue' },
  2: { at: [0.108, 0.21], yaw: 24, pitch: 6, r: [0.066, 0.084], iris: 'orange' },
  3: { at: [0.13, 0.205], yaw: 22, pitch: 6, r: [0.064, 0.074], iris: 'green' },
  4: { at: [0.11, 0.195], yaw: 28, pitch: 3, r: [0.08, 0.1], iris: 'purple' },
};
function baby1() { // Pup: a round ball of a thing with stubby horns
  const body = new Kit('Baby1Body', 31), head = new Kit('Baby1Head', 32), face = new Kit('Baby1Face', 33), belly = new Kit('Baby1Belly', 34), E = EYES[1];
  ball(body, [0, 0, 0.2], [0.19, 0.175, 0.19], 3, { warp: ([x, y, z]) => { const s = 1 + 0.14 * -z; return [x * s, y * s + 0.05 * -z, z]; } });
  const hb = surface(body);
  both(body, () => { ball(body, [0.115, 0.14, 0.048], [0.072, 0.1, 0.052], 2, { round: 0.6, rot: [0, 0, -12] }); arm(body, [0.14, 0.07, 0.25], [0.165, 0.185, 0.19], 0.042); });
  sweep(body, [[0, -0.12, 0.1], [0, -0.24, 0.075], [0.03, -0.33, 0.1], [0.05, -0.38, 0.17]], (t, i) => ngon([0.1, 0.07, 0.05, 0.022][i], 6), W, { cap: [false, true] });
  [[-0.125, 0.32, 0.075, 0.9], [-0.165, 0.235, 0.075, 0.55], [-0.175, 0.15, 0.06, 0.4]].forEach(([y, z, h, up]) => spike(body, [0, y + 0.03, z], [0, y - h, z + h * up], 0.05, W, { sides: 4, lift: 0.14 }));
  plates(belly, hb, [[0.06, 0.09], [0.13, 0.115], [0.2, 0.12], [0.27, 0.105], [0.33, 0.075]], 'bone'); both(belly, () => claws(belly, [0.135, 0.235, 0.03], 0.034));
  ball(head, [0, 0, 0.19], [0.235, 0.224, 0.185], 4, { round: 0.78, warp: ([x, y, z]) => [x * (1 - 0.09 * z), flatFace(y), z] });
  const skull = surface(head), O = socket(skull, E);
  ball(head, [0, 0.175, 0.115], [0.112, 0.09, 0.072], 2, { round: 0.62, lift: 0.1 });
  const hh = surface(head);
  both(head, () => { lid(head, skull, O, E.r); spike(head, [0.2, -0.05, 0.2], [0.31, -0.1, 0.24], 0.05, W, { sides: 4, squash: 0.6 }); });
  both(face, () => { eye(face, O, E.r, E.iris); decal(face, hh, [0.17, 0.15, 0.11], frame(38, -8), ngon(0.032, 6, 0, 0.62), 'pink'); decal(face, hh, [0.036, 0, 0.155], frame(0, 0), ngon(0.013, 5), 'ink'); spike(face, [0.1, -0.02, 0.35], [0.135, -0.05, 0.45], 0.04, 'boneShade', { sides: 6, tip: 'bone', bend: [0.012, 0, 0] }); });
  shine(face, O.c, O.fr, E.r); shine(face, ...O.L, E.r);
  laugh(face, hh, [[-0.082, 0.128], [-0.048, 0.11], [0, 0.104], [0.048, 0.11], [0.082, 0.128]], 0.046);
  return { body, head, face, belly, wing: k => batWing(k, { arm: [0.12, 0.1], fingers: [[0.27, 0.13], [0.25, 0.0], [0.15, -0.07]], root: [0.0, -0.07], r: 0.017 }) };
}
function baby2() { // Frill: the show-off
  const body = new Kit('Baby2Body', 41), head = new Kit('Baby2Head', 42), face = new Kit('Baby2Face', 43), belly = new Kit('Baby2Belly', 44), E = EYES[2];
  ball(body, [0, -0.02, 0.2], [0.16, 0.16, 0.2], 3, { warp: ([x, y, z]) => { const s = 1 + 0.2 * -z; return [x * s, y * s + 0.1 * z, z]; } });
  const hb = surface(body);
  both(body, () => { ball(body, [0.12, 0.1, 0.045], [0.06, 0.1, 0.048], 2, { round: 0.6, rot: [0, 0, -14] }); arm(body, [0.115, 0.06, 0.25], [0.12, 0.18, 0.18], 0.036); });
  sweep(body, [[0, -0.12, 0.1], [0, -0.26, 0.06], [-0.04, -0.4, 0.06], [-0.1, -0.5, 0.13], [-0.13, -0.54, 0.22]], (t, i) => ngon([0.09, 0.062, 0.045, 0.034, 0.024][i], 5), W, { cap: [false, true] });
  const T = [-0.13, -0.54, 0.2]; for (const [a, b] of [[[-0.12, 0.02, 0.09], [-0.05, -0.02, 0.2]], [[-0.05, -0.02, 0.2], [0.05, -0.02, 0.2]], [[0.05, -0.02, 0.2], [0.12, 0.02, 0.09]]]) sheet(body, [T, add(T, b), add(T, a)], a[0] === -0.05 ? 0.1 : -0.05);
  plates(belly, hb, [[0.06, 0.08], [0.13, 0.1], [0.2, 0.1], [0.27, 0.085], [0.34, 0.06]], 'bone'); both(belly, () => claws(belly, [0.14, 0.195, 0.028], 0.028));
  ball(head, [0, 0.01, 0.185], [0.21, 0.218, 0.175], 4, { round: 0.75, warp: ([x, y, z]) => [x * (1 - 0.06 * z), flatFace(y), z] });
  const skull = surface(head), O = socket(skull, E);
  ball(head, [0, 0.18, 0.115], [0.105, 0.115, 0.068], 2, { round: 0.6, lift: 0.1 });
  const hh = surface(head);
  // The frill: pleated panels between ribs, scalloped, cupped forward.
  const n = 9, C = [0, -0.05, 0.17], rib = i => { const a = lerp(-38, 218, i / n) * Math.PI / 180; return { a, d: [Math.cos(a), 0, Math.sin(a)] }; }, at = (a, q, y) => [C[0] + Math.cos(a) * q, C[1] + y, C[2] + Math.sin(a) * q * 0.95];
  range(n).forEach(i => { const a = rib(i).a, b = rib(i + 1).a, m = (a + b) / 2, A = at(a, 0.15, 0), B = at(b, 0.15, 0), A2 = at(a, 0.385, 0.03), B2 = at(b, 0.385, 0.03), M = at(m, 0.315, -0.05), M0 = at(m, 0.15, -0.03); for (const [q, l] of [[[A, A2, M, M0], -0.1], [[M0, M, B2, B], 0.06]]) sheet(head, [...q].reverse(), l); });
  range(n + 1).forEach(i => { const a = rib(i).a; spike(head, at(a, 0.14, 0.005), at(a, 0.43, 0.035), 0.02, W, { sides: 3, lift: 0.16, side: [0, 1, 0] }); });
  both(head, () => lid(head, skull, O, E.r, { tilt: -10 }));
  both(face, () => { eye(face, O, E.r, E.iris); decal(face, hh, [0.15, 0.15, 0.105], frame(40, -8), ngon(0.028, 6, 0, 0.62), 'pink'); decal(face, hh, [0.034, 0, 0.15], frame(0, 0), ngon(0.012, 5), 'ink'); });
  spike(face, [0, 0.23, 0.165], [0, 0.27, 0.25], 0.032, 'boneShade', { sides: 5, tip: 'bone' });
  shine(face, O.c, O.fr, E.r); shine(face, ...O.L, E.r);
  smile(face, hh, [[-0.09, 0.138], [-0.06, 0.106], [-0.024, 0.09], [0.024, 0.09], [0.06, 0.106], [0.09, 0.138]], 0.009);
  return { body, head, face, belly, wing: k => batWing(k, { arm: [0.11, 0.12], fingers: [[0.22, 0.22], [0.27, 0.08], [0.17, -0.05]], root: [0.0, -0.08], r: 0.016 }) };
}
function baby3() { // Spike: low, stocky and very brave
  const body = new Kit('Baby3Body', 51), head = new Kit('Baby3Head', 52), face = new Kit('Baby3Face', 53), belly = new Kit('Baby3Belly', 54), E = EYES[3];
  ball(body, [0, -0.06, 0.22], [0.19, 0.25, 0.155], 3, { round: 0.7, warp: ([x, y, z]) => [x * (1 - 0.1 * z), y, z + 0.1 * y] });
  both(body, () => { for (const [x, y] of [[0.135, 0.1], [0.15, -0.21]]) ball(body, [x, y, 0.08], [0.068, 0.08, 0.085], 2, { round: 0.45, warp: ([a, b, c]) => [a * (1 - 0.12 * c), b * (1 - 0.2 * c) + (c < 0 ? 0.1 : 0), c] }); });
  sweep(body, [[0, -0.25, 0.2], [0, -0.38, 0.19], [0, -0.48, 0.25], [0, -0.52, 0.34]], (t, i) => ngon([0.1, 0.065, 0.048, 0.045][i], 6), W, { cap: [false, false] });
  ball(body, [0, -0.53, 0.41], [0.095, 0.095, 0.09], 2, { round: 0.55 });
  [[0.13, 0.36, 0.14, 0.045], [0.0, 0.37, 0.27, 0.056], [-0.12, 0.36, 0.31, 0.062], [-0.24, 0.32, 0.25, 0.055], [-0.345, 0.23, 0.15, 0.038]].slice(1).forEach(([y, z, h, r]) => spike(belly, [0, y, z - 0.03], [0, y - h * 0.45, z + h], r, 'boneShade', { sides: 4, tip: 'bone', bend: [0, 0.02, 0.01] }));
  for (const d of [[1, 0, 0.1], [-1, 0, 0.1], [0, -1, 0.25], [0, 0.1, 1], [0.05, 0.95, 0.1]]) { const u = unit(d); spike(belly, add([0, -0.53, 0.41], mul(u, 0.075)), add([0, -0.53, 0.41], mul(u, 0.165)), 0.036, 'boneShade', { sides: 4, tip: 'bone' }); }
  both(belly, () => claws(belly, [0.137, 0.17, 0.025], 0.034));
  ball(head, [0, 0, 0.17], [0.235, 0.218, 0.17], 4, { round: 0.66, warp: ([x, y, z]) => [x * (1 - 0.1 * z), flatFace(y), z] });
  const skull = surface(head), O = socket(skull, E);
  ball(head, [0, 0.16, 0.095], [0.15, 0.115, 0.08], 2, { round: 0.5, lift: 0.1 });
  const hh = surface(head);
  both(head, () => { lid(head, skull, O, E.r, { tilt: 16, thick: 0.036 }); spike(head, [0.19, -0.06, 0.13], [0.31, -0.13, 0.12], 0.05, W, { sides: 4, squash: 0.6 }); });
  both(face, () => { eye(face, O, E.r, E.iris); decal(face, hh, [0.18, 0.15, 0.1], frame(40, -8), ngon(0.03, 6, 0, 0.62), 'pink'); decal(face, hh, [0.05, 0, 0.143], frame(0, 0), ngon(0.014, 5), 'ink'); spike(face, [0.17, -0.02, 0.28], [0.25, -0.02, 0.37], 0.042, 'boneShade', { sides: 5, tip: 'bone', bend: [0.025, 0, -0.01] }); });
  spike(face, [0, 0.03, 0.31], [0, -0.02, 0.45], 0.045, 'boneShade', { sides: 4, tip: 'bone' });
  shine(face, O.c, O.fr, E.r); shine(face, ...O.L, E.r);
  smile(face, hh, [[-0.125, 0.108], [-0.08, 0.08], [-0.03, 0.068], [0.03, 0.068], [0.08, 0.08], [0.125, 0.108]], 0.009);
  both(face, () => { const [a, b, c] = press(hh, [0, 0, 0], frame(0, 0), [[0.052, 0.07], [0.092, 0.082], [0.07, 0.118]], 0.012); glow(face, () => face.face([b, a, c], 'white')); });
  return { body, head, face, belly, wing: k => batWing(k, { arm: [0.1, 0.13], fingers: [[0.25, 0.17], [0.25, 0.04], [0.14, -0.03]], root: [0.0, -0.05], r: 0.018 }) };
}
function baby4() { // Moth: all eyes, feathers and wings
  const body = new Kit('Baby4Body', 61), head = new Kit('Baby4Head', 62), face = new Kit('Baby4Face', 63), belly = new Kit('Baby4Belly', 64), E = EYES[4];
  ball(body, [0, 0, 0.2], [0.14, 0.135, 0.19], 3, { warp: ([x, y, z]) => { const s = 1 + 0.18 * -z; return [x * s, y * s, z]; } });
  const hb = surface(body);
  both(body, () => { ball(body, [0.085, 0.1, 0.042], [0.055, 0.085, 0.044], 2, { round: 0.6, rot: [0, 0, -10] }); arm(body, [0.095, 0.05, 0.24], [0.095, 0.155, 0.18], 0.031); });
  // Fluffy collar, and a tail like a plume.
  range(7).forEach(i => { const a = ((i + 0.25) / 7) * TAU, d = [Math.cos(a), Math.sin(a), 0]; spike(body, add([0, 0, 0.36], mul(d, 0.05)), add([0, 0, 0.27], mul(d, 0.215)), 0.085, W, { sides: 4, lift: i % 2 ? 0.14 : 0.04, bend: [0, 0, 0.03] }); });
  sweep(body, [[0, -0.1, 0.09], [0, -0.22, 0.08], [0, -0.32, 0.13], [0, -0.37, 0.24], [0, -0.37, 0.34]], (t, i) => ngon([0.06, 0.055, 0.08, 0.065, 0][i], 4), W, { cap: [false, false], lift: i => (i > 1 ? 0.12 : 0) });
  plates(belly, hb, [[0.05, 0.07], [0.12, 0.09], [0.19, 0.09], [0.26, 0.075]], 'bone');
  ball(head, [0, 0, 0.18], [0.225, 0.213, 0.175], 4, { round: 0.86, warp: ([x, y, z]) => [x * (1 - 0.05 * z), flatFace(y), z] });
  const skull = surface(head), O = socket(skull, E);
  ball(head, [0, 0.165, 0.1], [0.075, 0.07, 0.05], 2, { round: 0.7, lift: 0.1 });
  const hh = surface(head);
  both(head, () => {
    lid(head, skull, O, E.r, { thick: 0.022 });
    // Antennae: a curved stalk with barbs both sides, like a feather.
    const p = [[0.075, 0.04, 0.33], [0.12, 0.05, 0.47], [0.2, 0.03, 0.58], [0.31, -0.03, 0.64], [0.41, -0.1, 0.63]], w = [0, 0.05, 0.075, 0.06, 0];
    sweep(head, p, (t, i) => ngon([0.017, 0.014, 0.012, 0.01, 0.004][i], 3), W, { lift: 0.15, side: [0, 1, 0] });
    for (let i = 0; i < 4; i++) { const a = p[i], b = p[i + 1], d = unit(sub(b, a)), s = unit(cross([0, 1, 0], d)); for (const q of [-1, 1]) for (const t of [0.05, 0.55]) { const c = mix(a, b, t), e = mix(a, b, Math.min(1, t + 0.5)), l = lerp(w[i], w[i + 1], t + 0.2) + 0.022, tip = add(add(e, mul(s, -q * l)), mul(d, 0.03)); sheet(head, q > 0 ? [c, tip, e] : [c, e, tip], t < 0.3 ? 0 : 0.12); } }
  });
  both(face, () => { eye(face, O, E.r, E.iris, { pupil: 0.7 }); decal(face, hh, [0.155, 0.13, 0.075], frame(38, -14), ngon(0.03, 6, 0, 0.62), 'pink'); decal(face, hh, [0.02, 0, 0.125], frame(0, 0), ngon(0.009, 5), 'ink'); });
  shine(face, O.c, O.fr, E.r); shine(face, ...O.L, E.r);
  smile(face, hh, [[-0.055, 0.108], [-0.032, 0.088], [0, 0.08], [0.032, 0.088], [0.055, 0.108]], 0.007);
  return { body, head, face, belly, wing: mothWing };
}
function mothWing(k) { // two rounded lobes, veined, each with an eyespot standing proud
  const lobe = (o, hub, y, l) => {
    const P = o.map(([x, z], i) => [x, y - 0.05 * Math.hypot(x, z) + (i % 2 ? 0.012 : -0.012), z]), H = [hub[0], y - 0.02, hub[1]];
    range(o.length - 1).forEach(i => { const a = P[i], b = P[i + 1], a2 = mix(H, a, 0.8), b2 = mix(H, b, 0.8); sheet(k, [H, b2, a2], l + (i % 2 ? 0.05 : -0.03)); sheet(k, [a2, b2, b, a], -0.24); });
  };
  lobe([[0, 0.03], [0.16, 0.26], [0.33, 0.39], [0.48, 0.4], [0.55, 0.3], [0.51, 0.14], [0.36, 0.02], [0, -0.02]], [0.02, 0.01], 0, 0);
  lobe([[0, 0], [0.33, 0.03], [0.42, -0.07], [0.38, -0.19], [0.27, -0.25], [0.15, -0.19], [0, -0.04]], [0.02, -0.01], -0.025, 0.06);
  const spot = (x, z, r, y) => { for (const s of [1, -1]) k.at([x, y + s * 0.012, z], s > 0 ? [-90, 0, 0] : [90, 0, 0], () => { k.lathe([0, 0, 0], [[r, -0.004], [r * 0.6, 0.014]], 6, W, { cap: false, lift: -0.36 }); k.face(ngon(r * 0.6, 6, 0).map(([a, b]) => [a, b, 0.014]), W, 0.35); }); };
  spot(0.375, 0.245, 0.075, -0.03); spot(0.275, -0.105, 0.05, -0.05);
  spike(k, [-0.02, 0, 0], [0.34, -0.02, 0.4], 0.022, W, { sides: 4, bend: [-0.02, 0, 0.04], lift: 0.16 });
}
const makeWing = (n, side, build) => { const k = new Kit(`Baby${n}Wing${side}`, 70 + n); side === 'R' ? build(k) : flip(k, () => build(k)); return k; };

// ---------------------------------------------------------------- places
/** A flattened disc of gold lying about. */
const goldCoin = (k, at, rot, r = 0.19) => k.at(at, rot, () => { k.lathe([0, 0, 0], [[r, -0.035], [r, 0.03], [r * 0.78, 0.045]], 8, 'gold', { cap: false, lift: (i, j) => (j === 2 ? 0.4 : 0.05) }); k.face(ngon(r * 0.78, 8, 0).map(([a, b]) => [a, b, 0.045]), 'orange', 0.1); k.face([[0.09, 0], [0, 0.09], [-0.09, 0], [0, -0.09]].map(([a, b]) => [a, b, 0.052]), 'yellow', 0.3); });
/** A bit of old eggshell, open side up. */
function shellCup(k, at, rot, r, color, inside) { k.at(at, rot, () => { const n = 7, R = (q, z, j = 0) => range(n).map(i => k.vert([Math.cos((i / n) * TAU) * q, Math.sin((i / n) * TAU) * q, z + (j ? (i % 2 ? 0.28 : 0) * r : 0)])), a = R(r * 0.5, 0), b = R(r, r * 0.6, 1), c = R(r * 0.88, r * 0.62, 1), d = R(r * 0.42, 0.06 * r); [[a, b, 0], [b, c, 0.4], [c, d, 0.25]].forEach(([p, q, l]) => range(n).forEach(i => { const j = (i + 1) % n; k.poly([p[i], p[j], q[j], q[i]], l === 0 ? color : inside, l === 0.25 ? 0 : l); })); k.poly(d, inside); }); }
/** A long bone with knuckles at both ends. */
function bone(k, a, b, r) { const d = unit(sub(b, a)), s = unit(cross(d, [0, 0, 1])); sweep(k, [a, mix(a, b, 0.14), mix(a, b, 0.86), b], (t, i) => ngon([r * 1.3, r * 0.8, r * 0.8, r * 1.3][i], 5), 'bone', { side: s, lift: i => (i === 1 ? 0 : -0.06) }); for (const [p, q] of [[a, -1], [b, 1]]) for (const e of [-1, 1]) k.blob(add(p, add(mul(s, e * r * 0.9), mul(d, q * r * 0.5))), r * 1.2, 'bone', { detail: 0, rough: 0 }); }
/** Sticks laid round a ring, layer on layer. layers: [count, radius, z, stick half length, thickness]. dip(a) lowers it. */
function weave(k, layers, dip = () => 1, seed = 1) {
  const r = rng(seed), C = ['timber', 'trunk', 'plank', 'timber', 'dirt', 'trunk', 'plankLight'];
  layers.forEach(([n, R, z, l, th], L) => range(n).forEach(i => { const a = ((i + L * 0.37 + r() * 0.5) / n) * TAU, q = R + (r() - 0.5) * th * 3, h = l * (0.8 + r() * 0.45), y = (r() - 0.5) * 0.5, t = [-Math.sin(a + y) * h, Math.cos(a + y) * h, (r() - 0.5) * h * 0.35], c = [Math.cos(a) * q, Math.sin(a) * q, z * dip(a) + (r() - 0.5) * th]; twig(k, sub(c, t), add(c, t), th * (0.8 + r() * 0.5), C[Math.floor(r() * C.length)]); }));
}
function nest() {
  const k = new Kit('Nest', 81), dip = a => 1 - 0.45 * Math.max(0, Math.cos(a + Math.PI / 2)) ** 3; // lower where you come in, at -Y
  const n = 16, ring = (r, z) => range(n).map(i => { const a = (i / n) * TAU; return [Math.cos(a) * r, Math.sin(a) * r, z * (z > 0.35 ? dip(a) : 1)]; });
  loft(k, [ring(2.15, 0), ring(2.2, 0.45), ring(2.0, 0.84), ring(1.7, 0.84), ring(1.45, 0.45)], (i, j) => ['timberDark', 'timber', 'trunk'][(i * 5 + j * 7) % 3], { cap: [false, false], lift: (i, j) => (j % 2 ? -0.12 : -0.28) });
  weave(k, [[13, 2.24, 0.15, 0.66, 0.105], [14, 2.22, 0.42, 0.62, 0.1], [14, 2.08, 0.68, 0.6, 0.095], [13, 1.88, 0.9, 0.56, 0.085], [9, 1.66, 0.76, 0.46, 0.07]], dip, 8);
  range(4).forEach(i => { const a = 0.4 + i * 1.6, d = [Math.cos(a), Math.sin(a), 0]; twig(k, add(mul(d, 2.0), [0, 0, 0.5 + (i % 3) * 0.12]), add(mul([Math.cos(a + 0.2), Math.sin(a + 0.2), 0], 2.62), [0, 0, 0.62 + (i % 2) * 0.3]), 0.06, i % 2 ? 'trunk' : 'plank'); }); // stray ends
  // Down: one plump quilted ring, tuck and puff, spilling on to moss.
  const m = 22, r = rng(4), puff = range(m).map(() => 0.9 + r() * 0.2), P = (q, z, w) => range(m).map(i => { const a = (i / m) * TAU, s = i % 2 ? 1 : -1; return [Math.cos(a) * (q + s * w * 1.25 * puff[i]), Math.sin(a) * (q + s * w * 1.25 * puff[i]), z + s * w * 0.55 * puff[i]]; });
  loft(k, [P(1.62, 0.5, 0.03), P(1.4, 0.56, 0.05), P(1.16, 0.4, 0.07), P(0.98, 0.2, 0.08)], (i, j) => (i === 1 ? 'white' : 'plaster'), { cap: [false, false], lift: (i, j) => (j % 2 ? 0.02 : 0.16) });
  k.lathe([0, 0, 0], [[1.12, 0.2], [0.62, 0.24], [0, 0.22]], 11, (i, j) => (j === 1 ? (i % 3 ? 'leaf' : 'grass') : 'leafLight'), { cap: false, lift: i => (i % 2 ? 0.06 : 0) });
  // Great curved ribs stand round the back like a crown.
  [[14, 1.35], [52, 1.85], [90, 2.2], [128, 1.85], [166, 1.35]].forEach(([d, h]) => { const a = d * Math.PI / 180, Q = (q, z) => [Math.cos(a) * q, Math.sin(a) * q, z]; sweep(k, [Q(2.0, 0.35), Q(2.46, 0.45 + h * 0.3), Q(2.5, 0.45 + h * 0.55), Q(2.34, 0.45 + h * 0.8), Q(1.9, 0.45 + h)], (t, i) => ngon([0.17, 0.19, 0.16, 0.11, 0.012][i], 5, 0.5, 0.75), i => (i ? 'bone' : 'boneShade'), { side: [-Math.sin(a), Math.cos(a), 0], cap: [false, false], lift: (i, j) => (j % 2 ? 0.08 : 0) }); });
  bone(k, [-2.35, -0.95, 0.86], [-1.3, -1.95, 0.7], 0.12); bone(k, [2.4, -0.7, 0.8], [1.5, -1.8, 0.78], 0.11);
  goldCoin(k, [-1.3, -0.62, 0.62], [14, 30, 0]); goldCoin(k, [-1.02, -1.0, 0.58], [28, 14, 0]); goldCoin(k, [1.42, 0.42, 0.66], [-8, -28, 0]); goldCoin(k, [0.5, -1.36, 0.6], [30, -8, 0]);
  shellCup(k, [1.12, -0.72, 0.42], [18, -24, 0], 0.34, 'teal', 'ice'); shellCup(k, [-1.2, 0.72, 0.5], [-20, 22, 30], 0.31, 'pink', 'blossom');
  return k;
}
function hatchPad() {
  const k = new Kit('HatchPad', 82), n = 12;
  // Plinth: a foot, a drum with a carved notch in every other side, and a rolled lip.
  k.lathe([0, 0, 0], [[1.345, 0], [1.345, 0.1], [1.26, 0.17], [1.08, 0.2], [1.04, 0.42], [1.16, 0.47], [1.16, 0.55], [1.08, 0.6], [0.8, 0.6]], n, (i, j) => (j < 4 ? 'stone' : j === 4 ? 'stoneDark' : 'stoneWarm'), { cap: false, rot: [0, 0, 15], lift: (i, j) => (j === 2 || j === 5 || j === 7 ? 0.2 : i % 2 ? 0.04 : -0.03) });
  range(n).forEach(i => k.at([0, 0, 0], [0, 0, i * 30 - 90], () => { const x = 1.032, o = i % 2 ? [[0, -0.075], [0.055, 0], [0, 0.075], [-0.055, 0]] : [[-0.1, -0.06], [0.1, -0.06], [0.13, 0.07], [0.055, 0.01], [0, 0.09], [-0.055, 0.01], [-0.13, 0.07]]; const F = (s, d) => o.map(([y, z]) => [x + d, y * s, 0.31 + z * s]); const a = F(1, -0.03), b = F(0.94, 0.03); range(o.length).forEach(q => { const w = (q + 1) % o.length; k.face([a[q], a[w], b[w], b[q]], 'gold', -0.1); }); if (o.length === 4) k.face(b, 'gold', 0.15); else for (const t of [[0, 1, 3], [1, 2, 3], [0, 3, 5], [3, 4, 5], [0, 5, 6]]) k.face(t.map(q => b[q]), 'gold', 0.15); }));
  // The seat: a flat cushion of down, moss round it, and the woven rim.
  k.lathe([0, 0, 0], [[0.8, 0.6], [0.64, 0.69], [0.48, 0.7], [0, 0.7]], n, (i, j) => (j === 1 ? (i % 2 ? 'leaf' : 'grass') : j === 2 ? 'plaster' : 'white'), { cap: false, lift: (i, j) => (j === 3 ? (i % 2 ? 0 : -0.07) : 0) });
  weave(k, [[12, 0.88, 0.63, 0.27, 0.042], [13, 0.82, 0.72, 0.26, 0.04], [12, 0.75, 0.8, 0.22, 0.034]], () => 1, 5);
  return k;
}
export const SIGN_BOARD = { centre: [0, -0.17, 1.3], size: [1.8, 0.6] };
function hatchSign() {
  const k = new Kit('HatchSign', 83), Z = SIGN_BOARD.centre[2], F = SIGN_BOARD.centre[1];
  sweep(k, [[0, 0.03, 0], [0.02, 0.03, 0.5], [-0.01, 0.03, 1.7], [0, 0.03, 2.0]], (t, i) => { const r = [0.15, 0.11, 0.1, 0.09][i]; return ngon(r * 1.2, 8); }, 'timber', { cap: [false, false], lift: (i, j) => (j % 2 ? 0.05 : -0.03) });
  // Blank board in a chunky frame. The face is painted flat, with no shade in it, so writing sits cleanly.
  k.box([0, F + 0.055, Z], [1.86, 0.1, 0.66], 'plank', { bevel: 0 }); glow(k, () => k.face([[-0.9, F, Z - 0.3], [0.9, F, Z - 0.3], [0.9, F, Z + 0.3], [-0.9, F, Z + 0.3]], 'plaster'));
  for (const s of [-1, 1]) { k.box([s * 0.02, F + 0.05, Z + s * 0.365], [2.16, 0.18, 0.13], 'plank', { rot: [0, s * 0.8, 0], bevel: 0.028 }); k.box([s * 0.965, F + 0.05, Z], [0.13, 0.15, 0.66], 'timber', { bevel: 0.024 }); for (const e of [-1, 1]) k.at([s * 0.965, F - 0.04, Z + e * 0.368], [90, 0, 0], () => k.lathe([0, 0, 0], [[0.05, -0.01], [0.036, 0.024]], 6, 'gold', { lift: 0.12 })); }
  // The painted egg, tucked in a few twigs on top.
  const o = [[0, 0], [0.17, 0.035], [0.25, 0.14], [0.27, 0.22], [0.25, 0.35], [0.16, 0.5], [0, 0.6]], n = 12, f = k.f.length;
  k.at([0, -0.06, Z + 0.42], null, () => k.lathe([0, 0, 0], o, n, (i, j) => (j === 3 ? 'yellow' : j < 3 ? 'red' : 'orange'), { squash: 0.6, twist: -0.5, lift: (i, j) => (i % 2 ? 0.06 : 0) }));
  k.f.slice(f).forEach((q, i) => { if (i >= n * 7 && i < n * 9 && i % 2) q.color = 'yellow'; if (i >= n * 3 && i < n * 5 && i % 2 === 0) q.color = 'yellow'; });
  twig(k, [-0.42, -0.1, Z + 0.45], [0.2, -0.19, Z + 0.53], 0.035, 'timber'); twig(k, [0.42, -0.1, Z + 0.45], [-0.16, -0.2, Z + 0.47], 0.035, 'trunk'); twig(k, [0.38, 0.02, Z + 0.52], [-0.34, 0.08, Z + 0.46], 0.032, 'plank'); twig(k, [-0.36, -0.08, Z + 0.54], [-0.1, -0.16, Z + 0.44], 0.026, 'plankLight');
  k.blob([0.17, -0.06, 0.07], [0.18, 0.15, 0.15], 'stone', { detail: 0, rough: 0.12, flat: -0.07 }); k.blob([-0.16, 0.02, 0.05], [0.15, 0.17, 0.12], 'rock', { detail: 0, rough: 0.12, flat: -0.05 });
  return k;
}

// ---------------------------------------------------------------- build
const TINT = { 1: 'orange', 2: 'teal', 3: 'red', 4: 'pink' };
const S = { eggs: [0, 0, 0], babies: [0, 7, 0], front: [0, 14, 0], nest: [16, 4, 0], pad: [16, -6, 0], sign: [24, -6, 0], cradle: [-6, 0, 1], parts: [-34, 8, 0], loose: [-34, 0, 0] };
/** Builds the models. `groups` picks some of them, so a part of the kit can be worked on alone. */
export const GROUPS = ['eggs', '1', '2', '3', '4', 'places'];
export default function (out, groups = GROUPS) {
  studio(); const list = [], D = bpy.data, on = g => groups.includes(g), put = (kit, at, o = {}) => { list.push(finish(kit, { out, at, ...o })); return kit.name; };
  /** A stand-in that is never exported: the painted mesh multiplied by a colour, exactly as the game tints it. */
  const show = (part, name, at, tint, rot) => {
    const me = D.meshes.get(D.objects.get(part).data.name).copy(), o = D.objects.new(name + 'Copy', me); o.location = at; if (rot) o.rotation_euler = rot; bpy.context.scene.collection.objects.link(o); if (!tint) return;
    const lin = PAL[tint].map(x => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }), d = me.color_attributes.get('Paint').data, c = new Float32Array(d.length * 4); d.foreach_get('color', c); for (let i = 0; i < c.length; i++) if (i % 4 < 3) c[i] *= lin[i % 4]; d.foreach_set('color', c);
  };
  const shell = { ao: 0.5, tones: 0.3, reach: 0.25 }, mark = { ao: 0.25, tones: 0.2, ground: false, drift: 0.03 }, soft = { ao: 0.45, tones: 0.24, reach: 0.3, drift: 0.03 }, loose = { ...soft, ground: false }, own = { ground: false, ao: 0.4, tones: 0.12, reach: 0.25, drift: 0.02 };
  if (on('eggs')) {
    put(eggShell(), S.loose, shell); 'ABCD'.split('').forEach((m, i) => put(eggMark(m), add(S.loose, [1.2 + i * 1.1, 0, 0]), mark)); put(eggHalf(true), add(S.loose, [0, 1.4, 0]), shell); put(eggHalf(false), add(S.loose, [1.2, 1.4, 0]), shell); put(eggCradle(), S.cradle, { ground: false, ao: 0.5, reach: 0.25 });
    [['A', 'teal', 'yellow'], ['B', 'purple', 'orange'], ['C', 'ink', 'red'], ['D', 'blue', 'gold']].forEach(([m, a, b], i) => { show('EggShell', 'Shell' + m, [i * 1.0, 0, 0], a); show('EggMark' + m, 'Mark' + m, [i * 1.0, 0, 0], b); });
    show('EggShell', 'ShellCradle', add(S.cradle, EGG_IN_CRADLE), 'green'); show('EggMarkA', 'MarkCradle', add(S.cradle, EGG_IN_CRADLE), 'white'); show('EggCradle', 'CradleEmpty', add(S.cradle, [-1.3, 0, 0]));
    show('EggHalfBottom', 'HalfB', [-1, -3, 0], 'pink'); show('EggHalfTop', 'HalfT', [-0.15, -3.1, 0.58], 'pink', [-2.2, 0, 0.35]); show('EggHalfBottom', 'HalfB2', [-2, -3, 0], 'pink'); show('EggHalfTop', 'HalfT2', [-2, -3, 0.06], 'pink');
  }
  [baby1, baby2, baby3, baby4].forEach((make, i) => {
    const n = i + 1, J = JOINT[n]; if (!on(String(n))) return;
    const b = make(), L = v => [-v[0], v[1], v[2]], parts = [[b.body, [0, 0, 0], soft], [b.belly, [0, 0, 0], own], [b.head, J.head, loose], [b.face, J.head, own], [makeWing(n, 'R', b.wing), J.wing, { ...loose, ao: 0.3 }], [makeWing(n, 'L', b.wing), L(J.wing), { ...loose, ao: 0.3 }]];
    parts.forEach(([k, at, o], q) => { const name = put(k, add(S.parts, [i * 1.6, q * 1.2, 0.2]), o), tint = /Face|Belly/.test(name) ? null : TINT[n]; show(name, name, add(add(S.babies, [i * 1.6, 0, 0]), at), tint); show(name, name + 'Front', add(add(S.front, [i * 1.6, 0, 0]), [-at[0], -at[1], at[2]]), tint, [0, 0, Math.PI]); });
  });
  if (on('places')) { put(nest(), S.nest, { reach: 0.9, ao: 0.5 }); put(hatchPad(), S.pad, { reach: 0.5, ao: 0.5 }); put(hatchSign(), S.sign, { reach: 0.4, ao: 0.45 }); }
  D.materials.get('Paint').use_backface_culling = true; // what Roblox will show
  return list;
}
const look = (group, label, c, from, target, lens = 50) => ({ group, label, location: add(c, from), target: add(c, target), lens });
export const tile = 700;
// One row of babies faces away, one faces the camera and the sun (turned half round).
const B = i => add(S.babies, [i * 1.6, 0, 0]), F = i => add(S.front, [i * 1.6, 0, 0]), NAMES = ['Pup', 'Frill', 'Spike', 'Moth'];
const VIEWS = [
  look('eggs', 'Eggs with marks', [1.5, 0, 0], [0.4, -5, 1.2], [0, 0, 0.42], 45), look('eggs', 'Eggs, close', [0.5, 0, 0], [0.2, -2.3, 0.9], [0, 0, 0.44], 45), look('eggs', 'Eggs, close 2', [2.5, 0, 0], [0.2, -2.3, 0.9], [0, 0, 0.44], 45), look('eggs', 'Broken shell', [-1.1, -3, 0], [0.4, -3.6, 1.7], [0, 0, 0.36], 42),
  look('eggs', 'Eggs, far side', [1.5, 0, 0], [0, 3.6, 0.9], [0, 0, 0.44], 40), look('eggs', 'White parts', add(S.loose, [2.2, 0.6, 0]), [0, -5.6, 2], [0, 0, 0.4], 45), look('eggs', 'Cradle, chase side', S.cradle, [-0.5, -1.9, 0.9], [0, 0, 0.42], 45), look('eggs', 'Cradle, empty', add(S.cradle, [-1.3, 0, 0]), [-0.4, -1.0, 0.7], [0, 0, 0.12], 45),
  ...range(4).flatMap(i => [look(String(i + 1), NAMES[i], F(i), [0.95, -1.75, 0.75], [0, 0.03, 0.42], 50), look(String(i + 1), NAMES[i] + ' face', F(i), [0, -2.0, 0.62], [0, 0, 0.45], 48), look(String(i + 1), NAMES[i] + ' side', F(i), [1.15, 0.0, 0.6], [0, 0.08, 0.42], 25), look(String(i + 1), NAMES[i] + ' behind', B(i), [-0.7, -2.1, 1.0], [0, -0.03, 0.4], 50)]),
  look('all', 'All behind, 6 m', B(1.5), [0, -6, 1.6], [0, 0, 0.4], 32), look('all', 'All, front', F(1.5), [0, -6, 1.4], [0, 0, 0.45], 32),
  look('places', 'Nest', S.nest, [2.5, -8, 4.4], [0, 0, 0.7], 40), look('places', 'Nest, close', S.nest, [-1, -4, 3], [0, 0, 0.4], 35), look('places', 'Pad', S.pad, [1, -3.8, 2.1], [0, 0, 0.4], 45), look('places', 'Sign', S.sign, [0.8, -4.9, 1.8], [0, 0, 1.15], 42)];
export const viewsOf = groups => VIEWS.filter(v => groups.includes(v.group)).map(({ group, ...v }) => v);
export const views = viewsOf([...GROUPS, 'all']);
