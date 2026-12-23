// The autumn village and the harbour: crooked half-timbered houses, towers, market props, boats and beach things.
import { Kit, finish, studio, vec } from '../lib/kit.js';
const { sub, add, mul, cross, unit } = vec;
const lerp = (a, b, t) => a + (b - a) * t, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const S4 = Math.SQRT2;

// ---------------------------------------------------------------- small shape helpers
function normal(p) { let n = [0, 0, 0]; for (let i = 0; i < p.length; i++) n = add(n, cross(p[i], p[(i + 1) % p.length])); return n; }
/** One facet, wound so that it looks towards `dir`. */
function facing(k, pts, dir, color, lift = 0, glow = false) {
  const q = dot(normal(pts), dir) < 0 ? [...pts].reverse() : pts; k.poly(q.map(p => k.vert(p)), color, lift, glow);
}
/** One facet seen from both sides. */
function sheet(k, pts, color, lift = 0, back = color) { const ids = pts.map(p => k.vert(p)); k.poly(ids, color, lift); k.poly([...ids].reverse(), back, lift); }
/** A convex solid: faces are [ids, color, lift, glow] and get wound outwards. */
function solid(k, pts, faces) {
  const ids = pts.map(p => k.vert(p)), c = mul(ids.map(i => k.v[i]).reduce(add), 1 / ids.length);
  for (const [f, color, lift = 0, glow = false] of faces) {
    const w = f.map(i => ids[i]), q = w.map(i => k.v[i]), m = mul(q.reduce(add), 1 / q.length);
    k.poly(dot(normal(q.map(p => sub(p, m))), sub(m, c)) < 0 ? w.reverse() : w, color, lift, glow);
  }
}
/** A cheap block standing on `at`. skip: f front, k back, l left, r right, t top, b bottom. cham: light chamfer round the top. */
function bar(k, at, size, color, { rot, taper = [1, 1], skip = '', cham = 0, top, lift = 0, paint = {}, shift = [0, 0] } = {}) {
  k.at(at, rot, () => {
    const [x, y, z] = [size[0] / 2, size[1] / 2, size[2]], [tx, ty] = [x * taper[0], y * taper[1]], c = cham, [sx, sy] = shift;
    const ring = (a, b, h, ox = 0, oy = 0) => [[-a + ox, -b + oy, h], [a + ox, -b + oy, h], [a + ox, b + oy, h], [-a + ox, b + oy, h]];
    const p = [...ring(x, y, 0), ...ring(tx, ty, z - c, sx, sy)]; if (c) p.push(...ring(tx - c, ty - c, z, sx, sy));
    const t = c ? 8 : 4, f = [];
    ['f', 'r', 'k', 'l'].forEach((s, i) => {
      const n = (i + 1) % 4; if (!skip.includes(s)) f.push([[i, n, n + 4, i + 4], paint[s] ?? color, lift]);
      if (c) f.push([[i + 4, n + 4, n + 8, i + 8], top ?? color, lift + 0.2]);
    });
    if (!skip.includes('t')) f.push([[t, t + 1, t + 2, t + 3], top ?? color, lift + 0.08]);
    if (!skip.includes('b')) f.push([[0, 1, 2, 3], color, lift]);
    solid(k, p, f);
  });
}
/** A square tower outline [[half width, z], ...]. */
function square(k, outline, color, o = {}) { k.lathe([0, 0, 0], outline.map(([r, z]) => [r * S4, z]), 4, color, { rot: [0, 0, 45], cap: false, ...o }); }
function disc(k, at, r, n, color, { rot, lift = 0, glow = false } = {}) { k.at(at, rot, () => k.poly(Array.from({ length: n }, (_, i) => k.vert([Math.cos(i / n * 2 * Math.PI) * r, Math.sin(i / n * 2 * Math.PI) * r, 0])), color, lift, glow)); }
/** A little tent of three facets: flowers, bushes, heaped fruit, corn. */
function tuft(k, at, r, color, h = r * 1.1, lift = 0) {
  k.at(at, [0, 0, k.rand() * 90], () => { const b = [0, 1, 2].map(i => [Math.cos(i * 2.0944) * r, Math.sin(i * 2.0944) * r, 0]); for (let i = 0; i < 3; i++) k.face([b[i], b[(i + 1) % 3], [0, 0, h]], color, lift + i * 0.07); });
}
/** Bend everything built inside `build` by a table of [z, dx, dy, scale], straight between the rows, so flat walls stay flat. */
function bent(k, table, build) {
  const outer = k.stack[k.stack.length - 1];
  k.stack.push(p => {
    let i = 0; while (i < table.length - 2 && p[2] > table[i + 1][0]) i++;
    const a = table[i], b = table[i + 1], t = (p[2] - a[0]) / (b[0] - a[0]), s = lerp(a[3], b[3], t);
    return outer([p[0] * s + lerp(a[1], b[1], t), p[1] * s + lerp(a[2], b[2], t), p[2]]);
  });
  build(k); k.stack.pop();
}
/** Run `fn(k, half width, side)` on the four walls of a box. In there x runs along the wall, z is up and -y is outwards. */
function walls(k, hw, hd, fn, only = 'frkl') {
  const w = { f: [[0, -hd, 0], 0, hw], r: [[hw, 0, 0], 90, hd], k: [[0, hd, 0], 180, hw], l: [[-hw, 0, 0], -90, hd] };
  for (const s of only) k.at(w[s][0], [0, 0, w[s][1]], () => fn(k, w[s][2], s));
}

// ---------------------------------------------------------------- wall furniture (wall frame: -y is outwards)
/** A chamfered timber from a to b, both [x, z]. */
function beam(k, a, b, w, d = 0.14, color = 'timber', { ends = false, w2 = w, lift = 0 } = {}) {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], n = [-u[1], u[0]], p = [];
  for (const [y, f] of [[0.03, 0.5], [-d, 0.38]]) for (const [q, ww, e] of [[a, w, 1], [b, w2, -1]]) for (const s of [-1, 1]) { const i = ends ? (0.5 - f) * w * e : 0; p.push([q[0] + n[0] * s * ww * f + u[0] * i, y, q[1] + n[1] * s * ww * f + u[1] * i]); }
  solid(k, p, [[[4, 5, 7, 6], color, lift], [[0, 2, 6, 4], color, lift + 0.12], [[1, 3, 7, 5], color, lift + 0.12], ...(ends ? [[[0, 1, 5, 4], color, lift + 0.12], [[2, 3, 7, 6], color, lift + 0.12]] : [])]);
}
const SHAPE = {
  rect: [[-1, 0], [1, 0], [1, 1], [-1, 1]], arch: [[-1, 0], [1, 0], [1, 0.68], [0.55, 0.94], [-0.55, 0.94], [-1, 0.68]],
  point: [[-1, 0], [1, 0], [1, 0.7], [0, 1], [-1, 0.7]], round: [[-0.42, 0], [0.42, 0], [1, 0.29], [1, 0.71], [0.42, 1], [-0.42, 1], [-1, 0.71], [-1, 0.29]],
};
/** A framed opening with a glowing pane. Middle x, sill height z. */
function win(k, x, z, w, h, { shape = 'rect', frame = 'timberDark', f = 0.2, d = 0.12, deep = false, glass = 'yellow', glow = true, lift = 0.25, cross: bars = true, shut, box, bloom = ['red', 'pink'] } = {}) {
  const pts = SHAPE[shape], n = pts.length, ring = (o, y) => pts.map(([a, b]) => [x + a * (w / 2 + o), y, z - o + b * (h + 2 * o)]);
  const A = ring(f, deep ? 0.02 : -d), B = ring(deep ? f * 0.45 : 0, -d), P = ring(0, deep ? -0.05 : -d), E = ring(f, 0.02);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n; if (box && i === 0) continue; const lit = i === 2 && shape === 'rect' ? 0.16 : 0.04;
    if (deep) { facing(k, [A[i], A[j], B[j], B[i]], [0, -1, 0], frame, 0.05); facing(k, [B[i], B[j], P[j], P[i]], [0, -1, 0], frame, -0.1); }
    else facing(k, [E[i], E[j], B[j], B[i]], [0, -1, 0], frame, lit);
  }
  facing(k, P, [0, -1, 0], glass, lift, glow);
  if (bars) { const b = 0.05, y = deep ? -0.09 : -d - 0.03; facing(k, [[x - b, y, z], [x + b, y, z], [x + b, y, z + h * 0.97], [x - b, y, z + h * 0.97]], [0, -1, 0], frame); facing(k, [[x - w / 2, y - 0.01, z + h * 0.52], [x + w / 2, y - 0.01, z + h * 0.52], [x + w / 2, y - 0.01, z + h * 0.52 + 0.1], [x - w / 2, y - 0.01, z + h * 0.52 + 0.1]], [0, -1, 0], frame); }
  if (shut) for (const s of [-1, 1]) { const c = x + s * (w * 0.75 + f + 0.03), q = (k.rand() - 0.5) * 0.1; beam(k, [c - q, z - 0.1], [c + q, z + h + 0.1], w * 0.5, 0.1, shut); }
  if (box) flowers(k, x, z - 0.32, w + 0.5, box, bloom);
}
function flowers(k, x, z, w, color = 'timber', bloom = ['red', 'pink'], d = 0.42) {
  beam(k, [x - w / 2, z + 0.13], [x + w / 2, z + 0.13], 0.36, d, color, { ends: true });
  const n = Math.max(3, Math.round(w / 0.62)); for (let i = 0; i < n; i++) tuft(k, [x + (i - (n - 1) / 2) * w / n, -d * 0.5, z + 0.26], w / n * 0.72, i % 2 ? 'leaf' : bloom[(i >> 1) % bloom.length], 0.26 + k.rand() * 0.2);
}
function door(k, x, z, w, h, color = 'teal', { frame = 'timberDark', step = true } = {}) {
  win(k, x, z, w, h, { shape: 'arch', deep: true, frame, f: 0.24, d: 0.24, glass: color, glow: false, lift: 0, cross: false });
  for (const s of [-1, 1]) facing(k, [[x + s * w * 0.18 - 0.03, -0.08, z], [x + s * w * 0.18 + 0.03, -0.08, z], [x + s * w * 0.18 + 0.03, -0.08, z + h * 0.92], [x + s * w * 0.18 - 0.03, -0.08, z + h * 0.92]], [0, -1, 0], color, -0.35);
  tuft(k, [x + w * 0.34, -0.12, z + h * 0.42], 0.09, 'gold', 0.12);
  if (step) bar(k, [x, -0.55, z - 0.24], [w + 1.1, 1.1, 0.24], 'stone', { skip: 'bk', cham: 0.06 });
}
/** A wedge that carries something above it: four facets. */
function corbel(k, x, z, w, out, h, color = 'timberDark') {
  const a = x - w / 2, b = x + w / 2; facing(k, [[a, 0, z - h], [b, 0, z - h], [b, -out, z], [a, -out, z]], [0, -1, -1], color, 0.08);
  facing(k, [[a, 0, z], [a, 0, z - h], [a, -out, z]], [-1, 0, 0], color); facing(k, [[b, 0, z], [b, 0, z - h], [b, -out, z]], [1, 0, 0], color);
}
/** Striped cloth: n stripes from the wall at height z, out and down, with a pointed valance. */
function awning(k, x, z, w, out, drop, n, a = 'red', b = 'white', { val = 0.38, y0 = 0 } = {}) {
  const X = i => x - w / 2 + (w * i) / n, sag = 0.1;
  for (let i = 0; i < n; i++) {
    const c = i % 2 ? b : a, l = X(i), r = X(i + 1), m = (l + r) / 2;
    facing(k, [[l, y0, z], [r, y0, z], [r, -out, z - drop], [l, -out, z - drop]], [0, 0, 1], c, 0.05);
    facing(k, [[l, -out, z - drop], [r, -out, z - drop], [r, -out - 0.05, z - drop - val * 0.6], [m, -out - 0.05, z - drop - val], [l, -out - 0.05, z - drop - val * 0.6]], [0, -1, 0], c);
  }
  facing(k, [[X(0), y0, z - 0.03], [X(n), y0, z - 0.03], [X(n), -out, z - drop - 0.03], [X(0), -out, z - drop - 0.03]], [0, 0, -1], b, -0.12);
}
/** A wall with an inner ring of corners, so the paint is dark only where timbers and eaves meet it. pts: [x, z] from bottom left, ccw. */
function panel(k, pts, color, [ix, lo, hi] = [0.8, 0.6, 0.55]) {
  const c = mul(pts.map(([x, z]) => [x, 0, z]).reduce(add), 1 / pts.length), W = Math.max(...pts.map(p => p[0])), Z = pts[0][1];
  const q = pts.map(([x, z]) => [x * (1 - ix / W), 0, z === Z ? z + lo : z - hi]), o = pts.map(([x, z]) => [x, 0, z]);
  facing(k, q, [0, -1, 0], color); for (let i = 0; i < o.length; i++) { const j = (i + 1) % o.length; facing(k, [o[i], o[j], q[j], q[i]], [0, -1, 0], color); }
}
/** The same for any flat four-cornered facet q (ccw from bottom left): inset by the fractions u and v. */
function inset(k, q, dir, color, u = 0.2, v = 0.1) {
  const at = (s, t) => add(mul(add(mul(q[0], 1 - s), mul(q[1], s)), 1 - t), mul(add(mul(q[3], 1 - s), mul(q[2], s)), t)), i = [at(u, v), at(1 - u, v), at(1 - u, 1 - v), at(u, 1 - v)];
  facing(k, i, dir, color); for (let a = 0; a < 4; a++) { const b = (a + 1) % 4; facing(k, [q[a], q[b], i[b], i[a]], dir, color); }
}
/** Raised stones scattered over a wall. list: [x, z, w, h]. */
function stones(k, list, color = 'stoneDark') { for (const [x, z, w, h] of list) beam(k, [x - w / 2, z], [x + w / 2, z], h, 0.09, color, { ends: true, lift: k.rand() * 0.12 }); }

// ---------------------------------------------------------------- roofs
/** A steep flared roof with real stepped courses. Ridge along Y, eaves at x = +-W, gables at y = +-L. */
function gable(k, { W, L, z0, z1, rows = 5, cols = 2, pow = 1.45, sag = 0.35, color, alt = color, trim = 'timber', lip = 0.14, wall, wallColor = 'plaster', D, kick = 0.08 }) {
  const P = (t, y, up = 0, s = 1) => { const q = y / L; return [W * t * s, y * (1 + kick * (1 - t)), z0 + (z1 - z0) * (1 - t) ** pow - sag * (1 - q * q) * (1 - t * 0.6) + up]; };
  for (const s of [-1, 1]) {
    const out = [s, 0, 0.7];
    for (let r = 0; r < rows; r++) {
      const t0 = r / rows, t1 = (r + 1) / rows, cut = [-L]; for (let c = 0; c < cols; c++) { const y = -L + (2 * L * (c + (r % 2 ? 0.5 : 1))) / cols; if (y < L - 0.05) cut.push(y); } cut.push(L);
      for (let c = 1; c < cut.length; c++) {
        const [a, b] = [cut[c - 1], cut[c]], hue = k.rand() < 0.28 ? alt : color, l = (k.rand() - 0.5) * 0.16;
        facing(k, [P(t0, a, r ? 0.02 : lip, s), P(t0, b, r ? 0.02 : lip, s), P(t1, b, lip, s), P(t1, a, lip, s)], out, hue, l);
        if (r < rows - 1) facing(k, [P(t1, a, lip, s), P(t1, b, lip, s), P(t1, b, -0.2, s), P(t1, a, -0.2, s)], [s, 0, 0], color, -0.42);
      }
    }
    facing(k, [P(1, -L, lip, s), P(1, L, lip, s), P(1, L, -0.22, s), P(1, -L, -0.22, s)], [s, 0, 0], trim, 0.06);
    const T = [0, 0.33, 0.66, 1];
    for (let i = 0; i < 3; i++) {
      for (const [a, b] of [[-L, 0], [0, L]]) facing(k, [P(T[i], a, -0.32 + T[i] * 0.1, s), P(T[i], b, -0.32 + T[i] * 0.1, s), P(T[i + 1], b, -0.32 + T[i + 1] * 0.1, s), P(T[i + 1], a, -0.32 + T[i + 1] * 0.1, s)], [0, 0, -1], 'timberDark');
      for (const e of [-1, 1]) { const o = p => [p[0], p[1] + e * 0.03, p[2]]; facing(k, [P(T[i], e * L, lip + 0.05, s), P(T[i + 1], e * L, lip + 0.05, s), P(T[i + 1], e * L, -0.45 + T[i + 1] * 0.13, s), P(T[i], e * L, -0.45 + T[i] * 0.13, s)].map(o), [0, e, 0], trim, 0.1); }
    }
  }
  if (wall) for (const e of [-1, 1]) { // the gable wall, in strips that follow the flare
    const T = [wall / W, 0.5, 0.25, 0]; for (let i = 0; i < 3; i++) { const a = P(T[i], D, -0.2), b = P(T[i + 1], D, -0.2); const X = e < 0 ? [-1, -0.62, 0.62, 1] : [-1, 1]; for (let j = 1; j < X.length; j++) facing(k, T[i + 1] ? [[a[0] * X[j - 1], e * D, a[2]], [a[0] * X[j], e * D, a[2]], [b[0] * X[j], e * D, b[2]], [b[0] * X[j - 1], e * D, b[2]]] : [[a[0] * X[j - 1], e * D, a[2]], [a[0] * X[j], e * D, a[2]], [0, e * D, b[2]]], [0, e, 0], wallColor); }
  }
  return P;
}
/** A flared four-sided spire with stepped courses. */
function spire(k, r, z0, z1, rows, color, { pow = 1.5, lip = 0.16, sides = 4, alt = color, soffit = 'timberDark' } = {}) {
  const f = sides === 4 ? S4 : 1, rot = [0, 0, sides === 4 ? 45 : 180 / sides], at = t => [r * t * f, z0 + (z1 - z0) * (1 - t) ** pow], o = [];
  for (let i = 0; i < rows; i++) { const [a, za] = at(i / rows), [b, zb] = at((i + 1) / rows); o.push([a, za], [b + (i < rows - 1 ? lip * 0.7 : 0), zb]); }
  o.reverse(); // bottom to top, so that it winds outwards
  k.at([0, 0, z0 - 0.22], rot, () => k.poly(Array.from({ length: sides }, (_, i) => k.vert([Math.cos(-i / sides * 2 * Math.PI) * r * f * 0.86, Math.sin(-i / sides * 2 * Math.PI) * r * f * 0.86, 0])), soffit, 0.1));
  k.lathe([0, 0, 0], [[r * f * 0.86, z0 - 0.22], [r * f, z0 - 0.12], ...o], sides, (i, j) => (j <= 1 ? soffit : j % 2 ? ((i * 7 + j) % 5 === 0 ? alt : color) : color), { rot, cap: false, lift: (i, j) => (j <= 1 ? 0 : j % 2 ? ((i * 5 + j * 3) % 4) * 0.035 - 0.03 : -0.4) });
}
function chimney(k, at, h, w = 0.95, color = 'stone', lean = 5) {
  k.at(at, [0, lean, 0], () => {
    bar(k, [0, 0, 0], [w, w, h], color, { skip: 'tb', taper: [0.88, 0.88] });
    bar(k, [0, 0, h - 0.05], [w * 1.22, w * 1.22, 0.3], 'stoneDark', { cham: 0.07 }); bar(k, [0, 0, h + 0.24], [w * 0.5, w * 0.5, 0.5], 'rockWarm', { taper: [0.8, 0.8], skip: 'b', top: 'ink' });
  });
}

// ---------------------------------------------------------------- the ridden houses
const EAVE = 5.2, RIDGE = 7, HALF = 6.5, DEEP = 10, rz = y => RIDGE - (Math.abs(y) * (RIDGE - EAVE)) / DEEP;
/** Two exact planes. Shingles, their shadows and the ridge tiles are all painted into the plane itself. */
function riddenRoof(k, color, alt, trim) {
  const rows = 5, n = 5, w = (2 * HALF) / n, dy = DEEP / rows, up = (pts, s, c, l) => facing(k, pts.map(([x, y]) => [x, s * y, rz(y)]), [0, 0, 1], c, l), cut = 0.34, dark = 0.13;
  for (const s of [-1, 1]) for (let r = 0; r < rows; r++) {
    const y1 = (r + 1) * dy, top = r * dy + (r ? dark : 0.42), xs = [-HALF]; for (let i = 0; i < n; i++) { const x = -HALF + w * (i + (r % 2 ? 0.5 : 1)); if (x < HALF - 0.1) xs.push(x); } xs.push(HALF);
    if (r) up([[-HALF, r * dy], [HALF, r * dy], [HALF, top], [-HALF, top]], s, color, -0.46); else up([[-HALF, 0], [HALF, 0], [HALF, top], [-HALF, top]], s, alt, 0.12);
    const last = r === rows - 1;
    for (let i = 1; i < xs.length; i++) {
      const [a, b] = [xs[i - 1], xs[i]], q = last ? 0 : cut, pick = k.rand(), hue = pick < 0.22 ? alt : color, l = (k.rand() - 0.45) * 0.2;
      up(last ? [[a, top], [b, top], [b, y1], [a, y1]] : [[a, top], [b, top], [b, y1 - q], [b - q, y1], [a + q, y1], [a, y1 - q]], s, hue, l);
      if (!last) { if (i === 1) up([[a, y1 - q], [a + q, y1], [a, y1]], s, color, -0.46); up([[b, y1 - q], [i < xs.length - 1 ? b + q : b, y1], [b - q, y1]], s, color, -0.46); }
    }
  }
  const t = 0.34, d = rz(DEEP) - t; // the edge of the slab, and what you see from below
  for (const s of [-1, 1]) {
    facing(k, [[-HALF, s * DEEP, EAVE], [HALF, s * DEEP, EAVE], [HALF, s * DEEP, d], [-HALF, s * DEEP, d]], [0, s, 0], trim, 0.08);
    facing(k, [[-HALF, s * DEEP, d], [HALF, s * DEEP, d], [HALF, 0, RIDGE - t], [-HALF, 0, RIDGE - t]], [0, 0, -1], 'timberDark');
    for (const e of [-1, 1]) { // carved gable boards with a scalloped lower edge
      const m = 4; for (let i = 0; i < m; i++) { const a = (DEEP * i) / m, b = (DEEP * (i + 1)) / m, c = (a + b) / 2, x = e * HALF; facing(k, [[x, s * a, rz(a)], [x, s * b, rz(b)], [x, s * b, rz(b) - 0.36], [x, s * c, rz(c) - 0.7], [x, s * a, rz(a) - 0.36]], [e, 0, 0], trim, 0.12); }
    }
  }
}
function roofHouse(name, seed, o) {
  const k = new Kit(name, seed), J = 2.55, T = 0.34; riddenRoof(k, o.roof, o.alt, o.trim);
  // Upper floor: long gable ends, low front and back.
  const eave = rz(9.25) - 0.2; walls(k, 6, 9.25, (_, h, s) => panel(k, s === 'f' || s === 'k' ? [[-h, J], [h, J], [h, eave], [-h, eave]] : [[-h, J], [h, J], [h, eave], [0, RIDGE - 0.2], [-h, eave]], o.wall, [s === 'f' || s === 'k' ? 0.8 : o.ix ?? 0.8, 0.6, 0.55]));
  for (const x of [-1, 1]) for (const y of [-1, 1]) bar(k, [x * 5.95, y * 9.2, J], [0.4, 0.4, eave - J], 'timber', { skip: 'tb' + (x > 0 ? 'l' : 'r') + (y > 0 ? 'f' : 'k'), lift: 0.05 });
  facing(k, [[-6, -9.25, J], [6, -9.25, J], [6, 9.25, J], [-6, 9.25, J]], [0, 0, -1], 'timberDark');
  walls(k, 5.65, 8.9, (_, h) => panel(k, [[-h, 0.3], [h, 0.3], [h, J], [-h, J]], o.low, [0.9, 0.5, 0.75]));
  // Basement, wider at the foot, with a ledge.
  bar(k, [0, 0, -5], [12.7, 19.1, 5.3], 'stone', { skip: 'b', taper: [0.945, 0.96], top: 'stoneWarm' });
  walls(k, 6, 9.25, (_, h, s) => {
    beam(k, [-h - 0.1, J + 0.12], [h + 0.1, J + 0.12], 0.36, 0.2, 'timberDark'); const topz = x => (s === 'f' || s === 'k' ? rz(9.25) - 0.3 : rz(x) - 0.3);
    o[s](k, h, topz, J, s);
  });
  walls(k, 5.65, 8.9, (_, h, s) => { const n = s === 'f' || s === 'k' ? 2 : 3; for (let i = 0; i <= n; i++) corbel(k, lerp(-h + 0.3, h - 0.3, i / n), J, 0.4, 0.36, 0.7, 'timberDark'); o['low_' + s]?.(k, h); });
  walls(k, 6, 9.17, (_, h, s) => k.at([0, 0, 0.3], [-3.9, 0, 0], () => k.at([0, 0, -0.3], null, () => {
    if (o['base_' + s]) return o['base_' + s](k, h);
    const n = s === 'f' || s === 'k' ? 1 : 2; // a few courses of big blocks showing through
    for (let i = 0; i < n; i++) { const c = n === 1 ? h * 0.45 : (i ? 5.2 : -4.6) + k.rand(), t = -0.55 - k.rand() * 0.9 - i * 0.5; [[-1.05, 0, 0.8], [0.75, 0, 0.9], [-0.1, -0.62, 0.95], [1.7, -0.62, 0.7]].forEach(([x, z, w], q) => facing(k, [[c + x - w, -0.03, t + z - 0.25], [c + x + w, -0.03, t + z - 0.25], [c + x + w, -0.03, t + z + 0.25], [c + x - w, -0.03, t + z + 0.25]], [0, -1, 0], q === 2 ? 'stoneWarm' : 'stoneDark', q === 2 ? 0 : 0.22 + q * 0.05)); }
  })));
  return k;
}
const slant = (k, a, b, w = 0.28) => beam(k, a, b, w, 0.11, 'timber');
function balcony(k, x, z, w, out, rail = 'plankLight') {
  bar(k, [x, -out / 2, z - 0.2], [w, out, 0.2], 'plank', { skip: 'k', cham: 0.05 }); for (const s of [-1, 1]) corbel(k, x + s * w * 0.36, z - 0.2, 0.24, out * 0.85, 0.9);
  bar(k, [x, -out + 0.1, z + 0.85], [w + 0.1, 0.2, 0.16], rail, { }); const n = Math.round(w / 0.85); for (let i = 0; i <= n; i++) bar(k, [x + lerp(-w / 2 + 0.1, w / 2 - 0.1, i / n), -out + 0.1, z], [0.2, 0.1, 0.86], rail, { skip: 'tb' });
}
function RoofHouseA() {
  const shut = 'green', bloom = ['red', 'pink'];
  const side = (k, h, top, J) => {
    for (const x of [-5.4, -2, 2, 5.4]) beam(k, [x, J], [x, top(x)], 0.32); beam(k, [-7.3, J + 0.3], [-5.6, top(5.6)], 0.28); beam(k, [7.3, J + 0.3], [5.6, top(5.6)], 0.28);
    slant(k, [-2, 5.75], [2, 5.75], 0.3);
    win(k, 0, 3.55, 1.9, 1.75, { shape: 'arch', shut, box: 'timberDark', bloom }); for (const s of [-1, 1]) win(k, s * 3.7, 3.6, 1.15, 1.4, { box: 'timberDark', bloom });
  };
  const end = (k, h, top, J) => { beam(k, [-1.6, J], [-1.6, 5.1], 0.3); beam(k, [1.6, J], [1.6, 5.1], 0.3); for (const s of [-1, 1]) { slant(k, [s * 5.6, J + 0.3], [s * 4.9, 5.05]); win(k, s * 3.1, 3.45, 1.2, 1.25, { shut, box: s < 0 && 'timberDark', bloom }); } win(k, 0, 3.6, 1.1, 1, {}); };
  return roofHouse('RoofHouseA', 11, {
    roof: 'roofRed', alt: 'orange', trim: 'white', wall: 'plaster', low: 'rockWarm', l: side, r: side, f: end, k: end,
    low_f: k => { door(k, 0, 0.3, 1.5, 1.95, 'teal'); }, low_r: k => win(k, 3.6, 0.95, 1.3, 1, {}), low_l: k => win(k, -3.6, 0.95, 1.3, 1, {}),
    
  });
}
function RoofHouseB() {
  const shut = 'blue', bloom = ['yellow', 'orange'];
  const side = (k, h, top, J, s0) => {
    for (const x of [-4.6, 4.6]) beam(k, [x, J], [x, top(x)], 0.34); for (const s of [-1, 1]) { slant(k, [s * 4.7, J + 0.3], [s * 8.9, 5.0]); slant(k, [s * 8.9, J + 0.3], [s * 4.7, 5.0]); slant(k, [s * 4.6, 4.9], [s * 0.4, 6.5]); }
    if (s0 === 'l') { win(k, 0, 2.9, 1.5, 2.2, { shape: 'arch', shut }); balcony(k, 0, 2.9, 4.2, 1.0); flowers(k, 0, 3.4, 3.2, 'timberDark', bloom, 1.35); } else win(k, 0, 3.45, 1.7, 1.6, { shape: 'arch', shut, box: 'timberDark', bloom });
    for (const s of [-1, 1]) win(k, s * 3.2, 3.5, 1.05, 1.3, {});
  };
  const end = (k, h, top, J) => { for (const x of [-2, 2]) beam(k, [x, J], [x, 5.1], 0.32); for (const s of [-1, 1]) win(k, s * 3.8, 3.45, 1.3, 1.25, { shut, box: 'timberDark', bloom }); win(k, 0, 3.45, 1.7, 1.25, {}); };
  return roofHouse('RoofHouseB', 23, {
    roof: 'roofTeal', alt: 'teal', trim: 'plankLight', wall: 'plasterPink', low: 'stoneWarm', ix: 1.9, l: side, r: side, f: end, k: end,
    low_f: k => { awning(k, 2.5, 2.35, 4.6, 1.5, 0.6, 6, 'orange', 'white'); win(k, 2.5, 0.65, 3.4, 1.1, { cross: true }); door(k, -2.6, 0.3, 1.5, 1.95, 'red'); },
    base_k: k => door(k, 0, -4.2, 2.6, 3, 'timber', { frame: 'stoneDark', step: false }), 
  });
}
function oriel(k, x, z, w, h, out, wall, roof) { // a bay window hung on the wall
  const a = w / 2, b = w * 0.3, ring = (y, zz, f = 1) => [[x - a * f, 0, zz], [x - b * f, -out * f, zz], [x + b * f, -out * f, zz], [x + a * f, 0, zz]], lo = ring(0, z), up = ring(0, z + h), foot = ring(0, z - 0.75, 0.25), cap = ring(0, z + h, 1.12), tip = ring(0, z + h + 0.65, 0.3);
  for (let i = 0; i < 3; i++) {
    const d = [i - 1, -1, 0], q = (p, r, u, v) => { const l = [0, 1, 2].map(c => lerp(p[i][c], p[i + 1][c], u)), m = [0, 1, 2].map(c => lerp(r[i][c], r[i + 1][c], u)); return [0, 1, 2].map(c => lerp(l[c], m[c], v)); }, n = mul(unit([d[0], -1, 0]), 0.04);
    facing(k, [lo[i], lo[i + 1], up[i + 1], up[i]], d, 'timber', 0.06); facing(k, [foot[i], foot[i + 1], lo[i + 1], lo[i]], [d[0], -1, -1], 'timberDark', 0.05);
    facing(k, [cap[i], cap[i + 1], tip[i + 1], tip[i]], [d[0], -1, 1], roof, i === 1 ? 0.1 : 0); facing(k, [up[i], up[i + 1], cap[i + 1], cap[i]], [0, 0, -1], 'timberDark');
    facing(k, [q(lo, up, 0.12, 0.38), q(lo, up, 0.88, 0.38), q(lo, up, 0.88, 0.9), q(lo, up, 0.12, 0.9)].map(p => add(p, n)), d, 'yellow', 0.25, true);
    facing(k, [q(lo, up, 0.12, 0.07), q(lo, up, 0.88, 0.07), q(lo, up, 0.88, 0.3), q(lo, up, 0.12, 0.3)].map(p => add(p, n)), d, wall);
  }
  facing(k, tip, [0, 0, 1], roof, 0.15);
}
function RoofHouseC() {
  const shut = 'autumn', bloom = ['purple', 'yellow'];
  const side = (k, h, top, J) => {
    for (const x of [-6.2, -3, 3, 6.2]) beam(k, [x, J], [x, top(x)], 0.32); for (const s of [-1, 1]) { slant(k, [s * 3.1, J + 0.3], [s * 1.75, 6.2]); win(k, s * 4.6, 3.55, 1.25, 1.45, { shut, box: 'timberDark', bloom }); slant(k, [s * 9, 4.9], [s * 6.3, J + 0.3]); }
    oriel(k, 0, 3.1, 2.7, 2.2, 0.9, 'plasterBlue', 'roofPlum');
  };
  const end = (k, h, top, J) => { for (const x of [-3.6, 0, 3.6]) beam(k, [x, J], [x, 5.1], 0.32); for (const s of [-1, 1]) { slant(k, [s * 3.7, J + 0.3], [s * 5.7, 5.05]); win(k, s * 1.8, 3.45, 1.35, 1.25, { shut, box: 'timberDark', bloom }); } };
  return roofHouse('RoofHouseC', 37, {
    roof: 'roofPlum', alt: 'purple', trim: 'gold', wall: 'plasterBlue', low: 'plasterPink', ix: 2, l: side, r: side, f: end, k: end,
    low_f: k => { door(k, 1.6, 0.3, 1.6, 1.95, 'orange'); win(k, -2.2, 0.9, 1.6, 1.05, {}); }, low_r: k => win(k, -4, 0.9, 1.4, 1.05, {}), low_l: k => win(k, 4, 0.9, 1.4, 1.05, {}),
    base_k: k => { for (const s of [-1, 1]) win(k, s * 2.9, -3.2, 1.7, 2.1, { shape: 'arch', frame: 'stoneDark', f: 0.25, cross: false }); }, 
  });
}

// ---------------------------------------------------------------- tall houses
/** One storey. With `roof` (the options given to `gable`) its walls run up into the sagging roof instead of to z + h. */
function floor(k, z, h, hw, hd, color, band = 'timberDark', roof = null) {
  const under = y => roof.z0 + (roof.z1 - roof.z0) * (1 - hw / roof.W) ** (roof.pow ?? 1.45) - roof.sag * (1 - (y / roof.L) ** 2) * (1 - (hw / roof.W) * 0.6);
  walls(k, hw, hd, (_, w, s) => {
    const side = s === 'l' || s === 'r', end = roof ? under(hd) - (side ? 0.05 : 0.2) : z + h, top = roof && side ? under(0) - 0.05 : end, q = [[-w, z], [w, z], [w, top], [-w, top]];
    if (s === 'k') facing(k, q.map(([x, y]) => [x, 0, y]), [0, -1, 0], color); else panel(k, q, color, [0.62, 0.62, 0.45]);
    if (top < end) for (const e of [-1, 1]) facing(k, [[e * w, 0, top], [0, 0, top], [e * w, 0, end]], [0, -1, 0], color);
  });
  if (band) bar(k, [0, 0, z - 0.16], [hw * 2 + 0.3, hd * 2 + 0.3, 0.38], band, { skip: 't' });
}
const posts = (k, z, h, xs, w = 0.32) => xs.forEach(x => beam(k, [x, z], [x, z + h], w));
function HouseTallA() {
  const k = new Kit('HouseTallA', 5), roof = { W: 4.95, L: 4.85, z0: 8.75, z1: 15.6, color: 'roofRed', alt: 'orange', trim: 'timber', wall: 4.15, D: 4.2, wallColor: 'plaster', sag: 0.45 }, bloom = ['red', 'pink'];
  bent(k, [[0, 0, 0, 1], [3.3, 0, 0, 0.98], [6.3, 0.18, 0, 1], [9.2, 0.02, 0, 1.03], [16, -0.75, 0, 1.0]], () => {
    floor(k, 0, 3.4, 3.75, 3.9, 'stone', null); floor(k, 3.3, 3, 3.95, 4.05, 'plaster'); floor(k, 6.3, 2.9, 4.15, 4.2, 'plaster', 'timberDark', roof);
    bar(k, [0, 0, 0], [8.1, 8.4, 0.5], 'stoneDark', { skip: 'b', taper: [0.95, 0.95] });
    gable(k, roof);
    walls(k, 3.75, 3.9, (_, h, s) => {
      if (s === 'f') { door(k, -1.6, 0.25, 1.5, 2.5, 'blue'); win(k, 1.6, 1.1, 1.8, 1.4, {}); awning(k, 1.6, 3.0, 2.9, 1.2, 0.5, 5, 'red', 'white'); }
      else if (s !== 'k') { win(k, 0, 1.2, 1.2, 1.3, { frame: 'stoneDark' }); stones(k, [[-2.4, 2.4, 1.1, 0.5], [2.5, 0.95, 1.2, 0.5]]); } else stones(k, [[-2, 1, 1.2, 0.5], [1.4, 2.2, 1.4, 0.5]]);
      for (const x of [-h + 0.3, 0, h - 0.3]) corbel(k, x, 3.15, 0.3, 0.3, 0.6);
    });
    walls(k, 3.95, 4.05, (_, h, s) => {
      posts(k, 3.4, 2.9, [-h + 0.17, h - 0.17]);
      if (s === 'f') { posts(k, 3.4, 2.9, [0], 0.28); for (const q of [-1, 1]) win(k, q * 1.95, 4.2, 1.15, 1.45, { shut: 'teal', box: 'timberDark', bloom }); }
      else { beam(k, [-h + 0.3, 3.5], [-1.1, 6.2], 0.28); beam(k, [h - 0.3, 3.5], [1.1, 6.2], 0.28); if (s !== 'k') win(k, 0, 4.3, 1.1, 1.3, {}); }
    });
    walls(k, 4.15, 4.2, (_, h, s) => {
      posts(k, 6.4, 2.55, [-h + 0.17, h - 0.17]);
      if (s === 'f') { for (const q of [-1, 1]) { beam(k, [q * 3.8, 6.5], [q * 2.2, 8.8], 0.28); } win(k, 0, 7.0, 1.5, 1.5, { shut: 'teal', box: 'timberDark', bloom }); }
      else { posts(k, 6.4, 2.4, [0], 0.28); if (s !== 'k') win(k, 1.9, 7.0, 1.1, 1.2, { shut: 'teal' }); }
      if (s === 'f' || s === 'k') { beam(k, [-3.6, 9.1], [3.6, 9.1], 0.32, 0.18); beam(k, [0, 11.9], [0, 14.4], 0.28); beam(k, [-1.9, 9.2], [-1.1, 11.6], 0.26); beam(k, [1.9, 9.2], [1.1, 11.6], 0.26); if (s === 'f') win(k, 0, 9.9, 1.2, 1.3, { shape: 'round', f: 0.18 }); }
    });
    chimney(k, [2.3, 1.6, 10.6], 4.3, 1.05, 'stone', 4);
    bar(k, [0, -5.15, 13.15], [0.3, 1.6, 0.3], 'timberDark'); tuft(k, [0, 4.6, 15.6], 0.18, 'gold', 0.6);
  });
  return k;
}
function HouseTallB() {
  const k = new Kit('HouseTallB', 9), roof = { W: 4.8, L: 4.85, z0: 11.2, z1: 18.6, color: 'roofBlue', alt: 'blue', trim: 'plankLight', wall: 4.05, D: 4.2, wallColor: 'plasterBlue', sag: 0.5, pow: 1.6 }, bloom = ['yellow', 'red'];
  bent(k, [[0, 0, 0, 1], [3.2, 0, 0, 0.97], [6, -0.2, 0, 0.99], [8.8, -0.12, 0, 1.01], [11.6, 0.18, 0, 1.03], [19, 0.95, 0.1, 0.98]], () => {
    floor(k, 0, 3.3, 3.6, 3.8, 'stoneWarm', null); floor(k, 3.2, 2.8, 3.7, 3.9, 'plasterBlue'); floor(k, 6, 2.8, 3.85, 4.05, 'plasterBlue'); floor(k, 8.8, 2.8, 4.05, 4.2, 'plasterBlue', 'timberDark', roof);
    bar(k, [0, 0, 0], [7.8, 8.2, 0.5], 'stoneDark', { skip: 'b', taper: [0.95, 0.95] });
    gable(k, roof);
    walls(k, 3.6, 3.8, (_, h, s) => {
      if (s === 'f') { door(k, 1.4, 0.25, 1.5, 2.45, 'red'); win(k, -1.6, 1.0, 1.7, 1.5, { shape: 'arch' }); } else if (s !== 'k') win(k, 0, 1.1, 1.2, 1.4, { shape: 'arch', cross: false });
      stones(k, s === 'f' ? [[-0.1, 2.55, 0.9, 0.42]] : [[-2.2, 2.2, 1.1, 0.5], [2.3, 1.2, 1.2, 0.5]]);
    });
    walls(k, 3.7, 3.9, (_, h, s) => { posts(k, 3.3, 2.7, [-h + 0.17, h - 0.17]); if (s === 'f') for (const q of [-1, 1]) win(k, q * 1.8, 4.0, 1.1, 1.35, { shut: 'orange', box: 'timberDark', bloom }); else { beam(k, [-h + 0.3, 5.9], [h - 0.3, 3.5], 0.28); } });
    walls(k, 3.85, 4.05, (_, h, s) => { posts(k, 6.1, 2.7, [-h + 0.17, h - 0.17]); if (s === 'f') { oriel(k, 0, 6.6, 2.6, 1.75, 0.8, 'plaster', 'roofBlue'); for (const q of [-1, 1]) beam(k, [q * 3.4, 6.2], [q * 1.8, 8.7], 0.28); } else { posts(k, 6.1, 2.7, [0], 0.28); if (s !== 'k') win(k, 1.8, 6.8, 1.1, 1.3, {}); } });
    walls(k, 4.05, 4.2, (_, h, s) => {
      posts(k, 8.9, 2.42, [-h + 0.17, h - 0.17]);
      if (s === 'f') { posts(k, 8.9, 2.5, [0], 0.28); for (const q of [-1, 1]) win(k, q * 1.95, 9.5, 1.05, 1.25, { shut: 'orange' }); } else { beam(k, [-h + 0.3, 9], [h - 0.3, 11.2], 0.28); }
      if (s === 'f' || s === 'k') { beam(k, [-3.4, 11.6], [3.4, 11.6], 0.32, 0.18); beam(k, [0, 14.4], [0, 17.2], 0.28); if (s === 'f') win(k, 0, 12.2, 1.3, 1.7, { shape: 'point', box: 'timberDark', bloom }); }
    });
    chimney(k, [-2.2, 1.7, 13.2], 4.6, 1, 'rockWarm', -5); chimney(k, [2.6, -1.4, 12.8], 2.8, 0.8, 'rockWarm', 6);
    tuft(k, [0, -4.9, 18.7], 0.18, 'gold', 0.7);
  });
  return k;
}
function Cottage() {
  const k = new Kit('Cottage', 14), roof = { W: 4.35, L: 4.0, z0: 2.55, z1: 7.3, rows: 4, color: 'autumn', alt: 'yellow', trim: 'timber', wall: 3.3, D: 3.1, wallColor: 'plaster', sag: 0.4, pow: 1.5, kick: 0.12, lip: 0.2 }, bloom = ['pink', 'yellow'];
  bent(k, [[0, 0, 0, 1], [3, 0.05, 0, 1.04], [7.5, 0.4, 0, 1.02]], () => {
    bar(k, [0, 0, 0], [7.3, 6.9, 0.7], 'stoneDark', { skip: 'b', taper: [0.95, 0.95], top: 'stone' }); floor(k, 0.5, 2.6, 3.3, 3.1, 'plaster', null, roof);
    gable(k, roof);
    walls(k, 3.3, 3.1, (_, h, s) => {
      posts(k, 0.6, 2.4, [-h + 0.17, h - 0.17]);
      if (s === 'f') { door(k, -1.2, 0.5, 1.45, 2.1, 'green'); win(k, 1.6, 1.25, 1.25, 1.2, { shut: 'red', box: 'timberDark', bloom }); win(k, 0, 4.0, 1.1, 1.1, { shape: 'round', f: 0.18 }); beam(k, [-3, 3.2], [3, 3.2], 0.3, 0.18); }
      else if (s === 'k') { beam(k, [-3, 3.2], [3, 3.2], 0.3, 0.18); win(k, 0, 1.3, 1.3, 1.2, {}); } else { win(k, 0, 1.25, 1.3, 1.1, { shut: 'red', box: 'timberDark', bloom }); }
    });
    chimney(k, [2.0, 1.4, 3.6], 3.6, 1.15, 'stone', 5);
    for (const [x, y, r] of [[3.6, -3.5, 0.8], [2.6, -3.8, 0.55], [-3.7, -3.4, 0.7]]) k.blob([x, y, 0.3], [r, r * 0.8, r * 0.85], 'leaf', { detail: 0, rough: 0.1, flat: -0.3 });
  });
  return k;
}

// ---------------------------------------------------------------- landmarks
function clockFace(k, z, r) { // wall frame
  k.at([0, 0, z], [90, 0, 0], () => {
    k.lathe([0, 0, 0], [[r * 1.18, -0.05], [r * 1.18, 0.2], [r * 1.02, 0.34], [r * 0.94, 0.16]], 16, 'gold', { cap: false }); disc(k, [0, 0, 0.17], r * 0.95, 16, 'white', { lift: 0.3, glow: true });
    for (let i = 0; i < 12; i++) { const big = i % 3 === 0; k.at([0, 0, 0.2], [0, 0, i * 30], () => { const w = big ? 0.09 : 0.05, a = r * (big ? 0.66 : 0.75), b = r * 0.88; k.face([[a, -w, 0], [b, -w, 0], [b, w, 0], [a, w, 0]], 'ink'); }); }
    for (const [a, l, w] of [[60, 0.78, 0.09], [150, 0.52, 0.13]]) k.at([0, 0, 0.24], [0, 0, a], () => k.face([[-0.3, -w, 0], [r * l * 0.8, -w, 0], [r * l, 0, 0], [r * l * 0.8, w, 0], [-0.3, w, 0]], 'roofBlue', -0.3));
    tuft(k, [0, 0, 0.26], 0.2, 'gold', 0.12);
  });
}
function ClockTower() {
  const k = new Kit('ClockTower', 21), skin = (za, a, zb, b, c, u, v) => { for (let i = 0; i < 4; i++) k.at([0, 0, 0], [0, 0, i * 90], () => inset(k, [[-a, -a, za], [a, -a, za], [b, -b, zb], [-b, -b, zb]], [0, -1, 0], c, u, v)); };
  square(k, [[3.9, 0], [3.7, 0.9], [3.35, 1.1], [3.15, 4]], (i, j) => (j === 1 ? 'stoneDark' : j === 2 ? 'stoneWarm' : 'stone'), { lift: (i, j) => (j === 2 ? 0.2 : 0) });
  square(k, [[3.35, 4], [3.35, 4.4], [2.75, 4.55], [2.5, 12.8], [3.1, 13.8]], (i, j) => (j <= 1 ? 'stoneDark' : j === 2 ? 'stoneWarm' : 'stoneDark'), { lift: (i, j) => (j === 2 ? 0.2 : 0) });
  skin(4.55, 2.76, 12.8, 2.51, 'plaster', 0.3, 0.06);
  k.at([0, 0, -1.6], null, () => {
  square(k, [[3.3, 15.4], [3.3, 15.8], [3.0, 15.95], [3.1, 20.1], [3.55, 20.6], [3.55, 21.0], [2.75, 21.05], [0, 21.06]], (i, j) => (j === 6 ? 'stoneWarm' : j === 7 ? 'plank' : 'timberDark'), { lift: (i, j) => (j === 2 || j === 5 ? 0.15 : 0) });
  });
  skin(14.35, 3.01, 18.5, 3.11, 'plaster', 0.12, 0.12);
  // Corner stones climbing the shaft, big and small in turn.
  for (let i = 0; i < 8; i++) { const z = 4.75 + i * 1.05, r = lerp(2.75, 2.5, (z - 4.55) / 8.25) - 0.28, w = i % 2 ? 0.95 : 1.25; for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) bar(k, [x * r, y * r, z], [w, w, 0.82], 'stone', { skip: 'tb', lift: k.rand() * 0.12 }); }
  walls(k, 3.35, 3.35, (_, h, s) => k.at([0, 0, 1.1], [-3.95, 0, 0], () => { // the plinth leans in
    if (s !== 'f') return stones(k, [[-1.6, 1.0, 1.2, 0.6], [1.2, 2.0, 1.4, 0.55], [1.8, 0.6, 1, 0.5]]);
    door(k, 0, 0.05, 1.9, 2.35, 'red', { step: false });
    k.at([0, -0.02, 2.75], null, () => { for (const q of [-1, 1]) { facing(k, [[0, 0, 0.9], [0, -1, 0.9], [q * 1.75, -1.1, 0], [q * 1.75, 0.2, 0]], [q, 0, 1], 'roofTeal', q * 0.06); facing(k, [[0, -1, 0.9], [0, -1, 0.6], [q * 1.75, -1.1, -0.25], [q * 1.75, -1.1, 0]], [0, -1, 0], 'timber', 0.1); facing(k, [[0, 0, 0.6], [0, -1, 0.6], [q * 1.75, -1.1, -0.25], [q * 1.75, 0.2, -0.25]], [0, 0, -1], 'timberDark'); corbel(k, q * 1.35, 0, 0.24, 0.8, 0.9); } });
  }));
  for (let i = 0; i < 3; i++) bar(k, [0, -4.1 - i * 0.5, 0], [2.7 + i * 0.35, 1.1, 1.08 - i * 0.36], i % 2 ? 'stone' : 'stoneWarm', { skip: 'bk', cham: 0.07 });
  walls(k, 2.76, 2.76, (_, h, s) => k.at([0, 0, 4.55], [-1.74, 0, 0], () => { for (const z of [1.4, 5.0]) win(k, 0, z, 1, 2, { shape: 'point', frame: 'stoneDark', deep: true, f: 0.22, d: 0.3, box: s === 'f' && z > 4 && 'timberDark' }); }));
  k.at([0, 0, -1.6], null, () => {
  walls(k, 2.55, 2.55, () => { for (const x of [-1.5, 0, 1.5]) corbel(k, x, 15.4, 0.5, 0.75, 1.5, 'stoneDark'); });
  walls(k, 3.06, 3.06, () => { clockFace(k, 18.05, 1.72); for (const x of [-1, 1]) { beam(k, [x * 2.8, 15.9], [x * 2.85, 20.2], 0.42, 0.2, 'timber'); beam(k, [x * 2.7, 16.9], [x * 1.7, 15.9], 0.24, 0.12, 'timber'); beam(k, [x * 2.7, 19.2], [x * 1.7, 20.2], 0.24, 0.12, 'timber'); } });
  // Belfry: four posts with braces, a rail and the bell.
  for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) bar(k, [x * 2.4, y * 2.4, 21.0], [0.62, 0.62, 2.9], 'timber', { skip: 'tb', taper: [0.9, 0.9] });
  walls(k, 2.4, 2.4, () => { bar(k, [0, 0, 21.75], [4.3, 0.24, 0.24], 'plankLight', { skip: 'lr' }); for (const x of [-1.1, 0, 1.1]) bar(k, [x, 0, 21.0], [0.22, 0.2, 0.76], 'plankLight', { skip: 'tb' }); bar(k, [0, 0, 23.45], [4.6, 0.46, 0.5], 'timberDark', { skip: 'lrt' }); for (const x of [-1, 1]) for (const e of [-1, 1]) sheet(k, [[x * 2.1, e * 0.15, 22.5], [x * 1.0, e * 0.15, 23.5], [x * 2.1, e * 0.15, 23.5]], 'timber'); });
  const f0 = k.f.length; k.lathe([0, 0, 21.75], [[0.2, 0.15], [1.3, 0], [1.4, 0.14], [1.0, 0.5], [0.88, 1.2], [0.58, 1.55], [0, 1.62]], 10, (i, j) => (j === 1 ? 'timberDark' : 'gold'), { cap: false, lift: (i, j) => (j === 1 ? -0.4 : [0, 0, 0.35, -0.08, 0, 0.2, 0.3][j] - (i % 3) * 0.06) }); for (let i = f0; i < k.f.length; i++) k.f[i].glow = true;
  k.blob([0, 0, 21.72], 0.26, 'metalDark', { detail: 0, rough: 0 }); bar(k, [0, 0, 23.25], [4.6, 0.36, 0.34], 'timberDark', { skip: 'lr' });
  });
  spire(k, 3.6, 22.3, 27.3, 5, 'roofTeal', { alt: 'teal', pow: 1.55 });
  k.lathe([0, 0, 27.0], [[0.16, 0], [0.12, 0.35], [0.3, 0.55], [0, 1.0]], 6, 'gold', { cap: false });
  return k;
}
const HUB = [0, -4.0, 14.2];
function Windmill() {
  const k = new Kit('Windmill', 31), n = 8, rot = [0, 0, 22.5];
  k.lathe([0, 0, 0], [[4.75, 0], [4.45, 0.8], [4.15, 1.0], [3.85, 4.2]], n, (i, j) => (j === 1 ? 'stoneDark' : j === 2 ? 'stoneWarm' : (i % 3 ? 'stone' : 'stoneWarm')), { rot, cap: false });
  const R = z => lerp(3.55, 2.55, (z - 4.3) / 8.2);
  for (let i = 0; i < n; i++) { const p = (q, r, z) => { const a = (q + 0.5) / n * Math.PI * 2; return [Math.cos(a) * r, Math.sin(a) * r, z]; }, a = (i + 1) / n * Math.PI * 2; for (const [r0, z0, r1, z1] of [[3.6, 4.2, 3.05, 8.4], [3.05, 8.4, 2.55, 12.5]]) inset(k, [p(i, r0, z0), p(i + 1, r0, z0), p(i + 1, r1, z1), p(i, r1, z1)], [Math.cos(a), Math.sin(a), 0], 'plaster', 0.24, 0.17); } k.lathe([0, 0, 0], [[3.2, 8.2], [3.2, 8.5], [3.05, 8.6]], n, 'timberDark', { rot, cap: false });
  for (let i = 0; i < n; i++) { const a = (i + 0.5) / n * Math.PI * 2, p = (r, z) => [Math.cos(a) * r, Math.sin(a) * r, z]; k.rod(p(3.6, 4.3), p(2.6, 12.5), 0.2, 4, 'timber', 0.17); }
  // The stage people stand on.
  k.lathe([0, 0, 0], [[3.6, 3.7], [5.2, 4.2], [5.25, 4.45], [3.5, 4.47]], n, (i, j) => (j === 1 ? 'timberDark' : 'plank'), { rot, cap: false, lift: (i, j) => (j === 2 ? 0.2 : 0) });
  for (let i = 0; i < n; i++) { const p = (q, r, z) => { const a = (q + 0.5) / n * Math.PI * 2; return [Math.cos(a) * r, Math.sin(a) * r, z]; }; k.rod(p(i, 5.0, 4.4), p(i, 5.1, 5.5), 0.13, 4, 'plankLight'); k.rod(p(i, 5.1, 5.4), p(i + 1, 5.1, 5.4), 0.1, 4, 'plankLight'); k.rod(p(i, 3.9, 2.6), p(i, 5.0, 4.15), 0.16, 4, 'timberDark'); }
  // Cap: a fat upturned boat with stepped courses.
  k.lathe([0, 0, 0], [[2.6, 12.35], [3.3, 12.75], [3.3, 13.05]], n, (i, j) => (j === 1 ? 'timberDark' : 'timber'), { rot, cap: false, lift: 0.05 });
  k.lathe([0, 0, 0], [[3.42, 13.0], [3.32, 13.9], [3.16, 13.9], [2.85, 15.1], [2.68, 15.1], [1.95, 16.3], [1.78, 16.3], [0.35, 17.25]], n, (i, j) => (j % 2 && (i * 3 + j) % 7 === 0 ? 'orange' : 'roofRed'), { rot, cap: false, lift: (i, j) => (j % 2 ? ((i + j) % 3) * 0.05 : -0.4) });
  k.lathe([0, 0, 17.1], [[0.42, 0], [0.42, 0.25], [0.14, 0.4], [0.24, 0.6], [0, 0.9]], 6, 'gold', { cap: false });
  k.at([0, -2.3, HUB[2]], [90, 0, 0], () => { k.lathe([0, 0, 0], [[1.05, 0], [0.95, 1.0], [0.45, 1.05], [0.42, 1.55]], 8, (i, j) => (j === 3 ? 'metalDark' : 'timberDark'), {}); });
  walls(k, 3.86, 3.86, (_, h, s) => { if (s === 'f') door(k, 0, 0.35, 1.7, 2.7, 'blue'); else if (s !== 'k') win(k, 0, 1.6, 1.1, 1.5, { shape: 'arch', frame: 'stoneDark', deep: true, f: 0.22, d: 0.3 }); else stones(k, [[-0.6, 2.8, 1.2, 0.6], [0.7, 1.7, 1.2, 0.55]]); });
  k.at([0, 0, 0], [0, 0, 0], () => walls(k, 3.21, 3.21, (_, h, s) => { k.at([0, 0, 5.3], [-7, 0, 0], () => win(k, 0, 0.2, 1.05, 1.5, { shut: 'red', box: 'timberDark' })); if (s !== 'f') k.at([0, 0.47, 9.3], [-7, 0, 0], () => win(k, 0, 0.2, 0.95, 1.3, {})); }));
  // The little fan at the back that turns the cap to the wind.
  k.rod([0, 2.6, 13.6], [0, 5.0, 14.6], 0.16, 4, 'timberDark'); k.at([0, 5.05, 14.6], [90, 0, 0], () => { for (let i = 0; i < 6; i++) k.at([0, 0, 0], [0, 0, i * 60], () => sheet(k, [[0.1, -0.08, 0], [1.25, -0.32, 0.12], [1.25, 0.28, -0.12], [0.1, 0.08, 0]], i % 2 ? 'white' : 'red')); });
  return k;
}
function WindmillSails() {
  const k = new Kit('WindmillSails', 32);
  k.at([0, 0, 0], [90, 0, 0], () => { // z now points at the rider
    k.lathe([0, 0, 0], [[0.55, -0.35], [0.62, 0.3], [0.42, 0.62], [0, 0.85]], 8, (i, j) => (j === 1 ? 'timberDark' : 'gold'), { cap: true });
    for (let b = 0; b < 4; b++) k.at([0, 0, 0], [0, 0, b * 90 + 20], () => {
      const tilt = r => lerp(0.32, 0.1, r / 8), bars = [1.7, 3.2, 4.7, 6.2, 7.75]; k.at([0, 0, 0.05], [0, 90, 0], () => bar(k, [0, 0, 0.2], [0.34, 0.36, 7.8], 'timber', { taper: [0.55, 0.55], skip: 'b' }));
      for (const r of bars) k.at([r, 0, 0.05], [Math.atan(tilt(r)) * 180 / Math.PI, 0, 0], () => bar(k, [0, 0.72, -0.06], [0.16, 2.35, 0.14], 'timberDark', { }));
      const p = (r, w) => [r, w, 0.14 + (w - 0) * tilt(r)];
      for (let i = 0; i < 4; i++) { const [a, c] = [bars[i], bars[i + 1]]; sheet(k, [p(a + 0.13, 0.24), p(c - 0.13, 0.24), p(c - 0.13, 1.68), p(a + 0.13, 1.68)], i === 3 ? 'red' : i % 2 ? 'plaster' : 'white', 0.05); sheet(k, [p(a, -0.42), p(c, -0.42), p(c, -0.18), p(a, -0.18)], 'plankLight'); }
      k.rod(p(1.6, 1.8), p(7.85, 1.8), 0.09, 4, 'timberDark');
    });
  });
  return k;
}
function Lighthouse() {
  const k = new Kit('Lighthouse', 41), n = 12, R = z => 2.15 + 1.5 * Math.max(0, 1 - (z - 2.4) / 23.6) ** 1.6, bands = 6, z0 = 2.4, H = 23.6, o = [], c = [];
  for (let i = 0; i < bands; i++) { const a = z0 + H * i / bands, b = z0 + H * (i + 1) / bands, red = i % 2 === 0; for (const z of red ? [a, b] : [a, a + 0.6, b - 0.6, b]) { o.push([R(z) + (red ? 0.12 : 0), z]); c.push(red); } }
  k.lathe([0, 0, 0], o, n, (i, j) => (c[j] || c[j - 1] ? 'red' : 'white'), { cap: false, lift: (i, j) => (c[j] !== c[j - 1] ? 0.2 : c[j] ? 0 : 0.1) });
  k.lathe([0, 0, 0], [[4.6, 1.2], [4.4, 2.3], [4.2, 2.5], [3.6, 2.55]], n, (i, j) => (j === 1 ? 'stone' : 'stoneWarm'), { cap: false, lift: (i, j) => (j === 2 ? 0.2 : 0) });
  // Gallery, lamp room, cap.
  k.lathe([0, 0, 0], [[2.15, 25.0], [3.35, 26.1], [3.4, 26.5], [1.9, 26.52]], n, (i, j) => (j === 1 ? 'metalDark' : 'white'), { cap: false, lift: (i, j) => (j === 2 ? 0.1 : 0) });
  const p = (i, r, z) => [Math.cos(i / n * 2 * Math.PI) * r, Math.sin(i / n * 2 * Math.PI) * r, z];
  for (let i = 0; i < n; i++) { k.rod(p(i, 3.15, 26.5), p(i, 3.2, 27.65), 0.08, 4, 'red'); k.rod(p(i, 3.2, 27.6), p(i + 1, 3.2, 27.6), 0.08, 4, 'red'); k.rod(p(i, 3.18, 27.05), p(i + 1, 3.18, 27.05), 0.05, 3, 'red'); }
  k.lathe([0, 0, 0], [[1.95, 26.5], [1.95, 27.3], [1.8, 27.4]], n, 'red', { cap: false, lift: (i, j) => (j === 2 ? 0.2 : 0) });
  k.at([0, 0, 0], null, () => { const f0 = k.f.length; k.lathe([0, 0, 0], [[1.7, 27.4], [1.7, 28.35], [1.7, 29.9]], n, (i, j) => (j === 1 ? 'gold' : 'yellow'), { cap: false, lift: (i, j) => (j === 2 ? 0.3 : 0.15) }); for (let i = f0; i < k.f.length; i++) k.f[i].glow = true; });
  for (let i = 0; i < n; i += 2) k.rod(p(i, 1.78, 27.3), p(i, 1.78, 30), 0.09, 4, 'metalDark');
  k.lathe([0, 0, 0], [[1.75, 29.85], [2.5, 29.8], [2.5, 30.05], [1.75, 31.2], [1.6, 31.2], [0.55, 32.3], [0.45, 32.3], [0.45, 32.7], [0.62, 32.75], [0, 33.35]], n, (i, j) => (j === 1 ? 'metalDark' : j > 6 ? 'gold' : 'red'), { cap: false, lift: (i, j) => (j === 4 ? -0.35 : j === 2 ? 0.25 : 0) }); k.rod([0, 0, 33.2], [0, 0, 34], 0.07, 4, 'gold', 0.02);
  // Door with a hood and windows winding up.
  k.at([0, -R(3) - 0.02, 0], null, () => { k.at([0, 0, 2.5], [-5, 0, 0], () => { door(k, 0, 0.05, 1.5, 2.4, 'blue', { frame: 'white' }); }); bar(k, [0, -0.9, 1.6], [3, 2.0, 0.9], 'stone', { skip: 'bk', cham: 0.12 }); for (let i = 0; i < 3; i++) bar(k, [0, -2.2 - i * 0.55, 0.9 - i * 0.45], [2.4 + i * 0.2, 0.7, 1.15], 'stoneWarm', { skip: 'bk', cham: 0.08 }); });
  [[60, 8.3], [-15, 12.2], [195, 12.2], [-60, 20], [105, 16.2], [15, 20]].forEach(([a, z]) => { const m = Math.round(a / 30 - 0.5) * 30 + 15; k.at([0, 0, 0], [0, 0, m], () => k.at([0, -(R(z + 0.7) + 0.12) * Math.cos(Math.PI / n) - 0.02, z], [-Math.atan((R(z) - R(z + 1)) / 1) * 180 / Math.PI, 0, 0], () => win(k, 0, 0, 0.8, 1.35, { shape: 'arch', frame: 'stoneDark', deep: true, f: 0.18, d: 0.28 }))); });
  const rocks = [[-3.6, -2.2, 2.7, 2.2], [3.9, -1.6, 2.8, 1.9], [3.2, 3.2, 3.0, 2.3], [-3.2, 3.4, 3.1, 2.5], [0.2, 4.6, 2.4, 1.7], [-5.6, 0.7, 2.1, 1.3], [5.9, 1.6, 1.9, 1.1], [-2.9, -4.7, 1.6, 0.9], [3.6, -4.4, 1.4, 0.8]];
  for (const [x, y, r, h] of rocks) k.blob([x, y, h * 0.25], [r, r * 0.9, h], h > 1.6 ? 'rock' : 'rockDark', { detail: h > 1.6 ? 1 : 0, rough: 0.13, rot: [0, 0, x * 40], flat: -h * 0.25 });
  return k;
}

// ---------------------------------------------------------------- market and street
function Stall() {
  const k = new Kit('Stall', 51);
  for (const x of [-1.45, 1.45]) { bar(k, [x, -0.85, 0], [0.16, 0.16, 2.3], 'timber', { skip: 'tb' }); bar(k, [x, 0.85, 0], [0.16, 0.16, 2.85], 'timber', { skip: 'tb' }); }
  bar(k, [0, -0.55, 0.92], [3.3, 1.1, 0.16], 'plankLight', { cham: 0.05 }); bar(k, [0, -0.6, 0.05], [2.7, 0.8, 0.87], 'plank', { skip: 'tbk', paint: { f: 'teal' } });
  k.at([0, 0.95, 0], null, () => awning(k, 0, 2.95, 3.6, 2.35, 0.75, 7, 'red', 'white', { val: 0.42 }));
  for (const s of [-1, 1]) sheet(k, [[s * 1.8, 0.95, 2.95], [s * 1.8, -1.4, 2.2], [s * 1.8, 0.95, 2.5]], 'red', -0.05);
  k.at([-0.85, -0.6, 1.08], null, () => { for (const [x, y] of [[-0.25, 0], [0.25, 0.1], [0, -0.25]]) k.blob([x, y, 0.16], [0.24, 0.24, 0.19], 'orange', { detail: 0, rough: 0.06 }); });
  bar(k, [0.75, -0.6, 1.08], [0.95, 0.65, 0.2], 'timber', { skip: 'b', taper: [1.12, 1.12], top: 'timberDark' }); for (const [x, c] of [[0.5, 'yellow'], [0.95, 'green']]) tuft(k, [x, -0.6, 1.27], 0.32, c, 0.3);
  return k;
}
function fruitCrate(k, at, rot, color, wood = 'plank') {
  k.at(at, rot, () => { bar(k, [0, 0, 0], [0.92, 0.72, 0.36], wood, { taper: [1.08, 1.08], skip: 'b', top: 'timberDark' }); for (const [x, y] of [[-0.24, -0.15], [0.22, -0.17], [0, 0.17]]) tuft(k, [x, y, 0.35], 0.26, color, 0.24, (k.rand() - 0.5) * 0.1); });
}
function StallB() {
  const k = new Kit('StallB', 52), n = 6, L = 3.8; // a tented barrow-stall: ridge along x
  for (const x of [-1.6, 1.6]) for (const y of [-0.95, 0.95]) bar(k, [x, y, 0], [0.17, 0.17, 2.25], 'timberDark', { skip: 'tb' });
  for (const s of [-1, 1]) {
    for (let i = 0; i < n; i++) { const a = -L / 2 + L * i / n, b = a + L / n, m = (a + b) / 2, c = i % 2 ? 'yellow' : 'teal'; facing(k, [[a, 0, 3.1], [b, 0, 3.1], [b, s * 1.35, 2.25], [a, s * 1.35, 2.25]], [0, 0, 1], c, 0.05); facing(k, [[a, s * 1.35, 2.25], [b, s * 1.35, 2.25], [b, s * 1.38, 2.0], [m, s * 1.38, 1.85], [a, s * 1.38, 2.0]], [0, s, 0], c); }
    facing(k, [[-L / 2, 0, 3.06], [L / 2, 0, 3.06], [L / 2, s * 1.35, 2.21], [-L / 2, s * 1.35, 2.21]], [0, 0, -1], 'yellow', -0.15); sheet(k, [[s * L / 2, 0, 3.1], [s * L / 2, -1.35, 2.25], [s * L / 2, 1.35, 2.25]], 'teal', -0.08);
  }
  bar(k, [0, 0.45, 0], [3.2, 0.9, 1.05], 'plank', { skip: 'b', top: 'plankLight' }); bar(k, [0, -0.45, 0], [3.2, 0.9, 0.5], 'plank', { skip: 'bk', top: 'plankLight' });
  [['red', -1.05], ['orange', 0], ['leafLight', 1.05]].forEach(([c, x], i) => { fruitCrate(k, [x, -0.5, 0.52], [18, 0, 0], c, 'timber'); if (i !== 1) fruitCrate(k, [x, 0.4, 1.07], [12, 0, 0], i ? 'purple' : 'yellow', 'timber'); });
  return k;
}
function barrel(k, at, rot, r = 0.42, h = 1.05) {
  k.at(at, rot, () => { k.lathe([0, 0, 0], [[r * 0.8, 0], [r * 1.02, h * 0.4], [r * 1.02, h * 0.6], [r * 0.8, h]], 7, (i, j) => (j === 2 ? 'metalDark' : i % 2 ? 'plank' : 'timber'), { cap: false, lift: 0.05 }); disc(k, [0, 0, h - 0.04], r * 0.78, 7, 'plankLight'); });
}
function Barrels() { const k = new Kit('Barrels', 53); barrel(k, [-0.5, 0.2, 0], [0, 0, 10]); barrel(k, [0.48, 0.32, 0], [0, 0, 40], 0.46, 1.18); k.at([0.75, -0.62, 0.41], [0, -90, 14], () => { barrel(k, [0, 0, 0], [0, 0, 0], 0.4, 1.0); disc(k, [0, 0, 0.02], 0.32, 7, 'plankLight', { rot: [180, 0, 0] }); }); return k; }
/** A crate whose wide chamfers are the frame. */
function crate(k, at, s, rot = 0, face = 'plankLight', frame = 'timber') { const n = k.f.length; k.box([at[0], at[1], at[2] + s[2] / 2], s, face, { rot: [0, 0, rot], bevel: 0.1, edge: 0.06 }); for (let i = n + 6; i < k.f.length; i++) k.f[i].color = frame; k.f.splice(n + 4, 1); }
function Crates() { const k = new Kit('Crates', 54); crate(k, [-0.55, 0.1, 0], [1.15, 1.15, 1.15], 6); crate(k, [0.75, -0.05, 0], [1.05, 1.05, 0.85], -12, 'plank'); crate(k, [-0.35, 0.05, 1.15], [0.85, 0.85, 0.75], 24, 'plank', 'timberDark'); return k; }
function wheel(k, at, r, flip) {
  k.at(at, [0, 90 * flip, 0], () => { const n = 8, q = (i, s, z) => [Math.cos(i / n * 2 * Math.PI) * s, Math.sin(i / n * 2 * Math.PI) * s, z];
    for (let i = 0; i < n; i++) { k.face([q(i, r, -0.08), q(i + 1, r, -0.08), q(i + 1, r, 0.08), q(i, r, 0.08)], 'metalDark'); k.face([q(i, r, 0.08), q(i + 1, r, 0.08), q(i + 1, r * 0.76, 0.08), q(i, r * 0.76, 0.08)], 'red', 0.08); k.face([q(i, r * 0.76, 0.05), q(i + 1, r * 0.76, 0.05), [0, 0, 0.12]], i % 2 ? 'timberDark' : 'plankLight'); }
    disc(k, [0, 0, -0.08], r, n, 'timberDark', { rot: [180, 0, 0] }); tuft(k, [0, 0, 0.1], 0.14, 'gold', 0.14); });
}
function Cart() {
  const k = new Kit('Cart', 55); for (const s of [-1, 1]) { wheel(k, [s * 0.92, 0.15, 0.68], 0.68, s); bar(k, [s * 0.52, -1.75, 0.78], [0.13, 1.9, 0.13], 'timberDark', { rot: [6, 0, 0], skip: 'k' }); }
  k.at([0, 0.2, 0.75], [-3, 0, 0], () => { bar(k, [0, 0, 0], [1.5, 2.3, 0.62], 'plank', { taper: [1.12, 1.08], top: 'timberDark' }); for (const s of [-1, 1]) bar(k, [s * 0.83, 0, 0.56], [0.14, 2.6, 0.14], 'plankLight', {}); });
  for (const [x, y, r, c] of [[-0.35, 0.8, 0.46, 'orange'], [0.38, 0.45, 0.42, 'autumn'], [-0.2, -0.2, 0.42, 'orange'], [0.35, -0.5, 0.33, 'yellow']]) { k.blob([x, y, 1.42], [r, r, r * 0.78], c, { detail: 0, rough: 0.05 }); tuft(k, [x, y, 1.42 + r * 0.68], 0.08, 'leaf', 0.2); }
  bar(k, [0, -0.85, 0], [0.13, 0.13, 0.8], 'timberDark', { skip: 'tb' });
  return k;
}
function Well() {
  const k = new Kit('Well', 56), n = 9; k.lathe([0, 0, 0], [[1.22, 0], [1.12, 0.45], [1.1, 0.85], [1.22, 0.86], [1.18, 1.08], [0.82, 1.08], [0.82, 0.55]], n, (i, j) => (j >= 4 && j < 6 ? 'stoneWarm' : (i + j) % 3 === 0 ? 'stoneDark' : 'stone'), { cap: false, lift: (i, j) => ((i * 5 + j * 3) % 4) * 0.04 });
  disc(k, [0, 0, 0.62], 0.84, n, 'water', { lift: 0.1 });
  for (const s of [-1, 1]) { bar(k, [s * 0.98, 0, 0.9], [0.2, 0.24, 1.75], 'timber', { skip: 'tb' });
    facing(k, [[-1.45, 0, 3.35], [1.45, 0, 3.35], [1.5, s * 0.6, 2.75], [-1.5, s * 0.6, 2.75]], [0, s, 1], 'roofRed', 0.08); facing(k, [[-1.5, s * 0.58, 2.8], [1.5, s * 0.58, 2.8], [1.6, s * 1.1, 2.45], [-1.6, s * 1.1, 2.45]], [0, s, 1], 'roofRed'); facing(k, [[-1.5, s * 0.6, 2.75], [1.5, s * 0.6, 2.75], [1.5, s * 0.58, 2.64], [-1.5, s * 0.58, 2.64]], [0, s, 0], 'roofRed', -0.4);
    facing(k, [[-1.45, 0, 3.2], [1.45, 0, 3.2], [1.6, s * 1.1, 2.32], [-1.6, s * 1.1, 2.32]], [0, 0, -1], 'timberDark'); facing(k, [[-1.6, s * 1.1, 2.45], [1.6, s * 1.1, 2.45], [1.6, s * 1.1, 2.32], [-1.6, s * 1.1, 2.32]], [0, s, 0], 'timber');
    for (const e of [-1, 1]) facing(k, [[e * 1.45, 0, 3.35], [e * 1.6, s * 1.1, 2.45], [e * 1.6, s * 1.1, 2.32], [e * 1.45, 0, 3.12]], [e, 0, 0], 'timber', 0.1); }
  k.rod([-1.0, 0, 2.1], [1.35, 0, 2.1], 0.12, 5, 'plankLight'); k.rod([0.15, 0, 1.5], [0.15, 0, 2.1], 0.04, 3, 'plankLight'); k.lathe([0.15, 0, 1.12], [[0.19, 0], [0.25, 0.4]], 6, 'plank', { }); bar(k, [1.38, 0, 1.75], [0.08, 0.1, 0.42], 'metalDark', {});
  return k;
}
function LampPost() {
  const k = new Kit('LampPost', 57); k.lathe([0, 0, 0], [[0.36, 0], [0.28, 0.32], [0.12, 0.5], [0.09, 3.0]], 5, 'metalDark', { cap: false, lift: (i, j) => (j === 2 ? 0.15 : 0) }); 
  k.lathe([0, 0, 3.0], [[0.09, 0], [0.24, 0.14]], 6, 'metalDark', { cap: false }); const f0 = k.f.length; k.lathe([0, 0, 3.14], [[0.21, 0], [0.32, 0.55]], 6, 'yellow', { cap: false, lift: 0.3 }); for (let i = f0; i < k.f.length; i++) k.f[i].glow = true;
  k.lathe([0, 0, 3.66], [[0.3, 0], [0.45, 0], [0.2, 0.3], [0.1, 0.32], [0, 0.54]], 6, (i, j) => (j === 4 ? 'gold' : 'metalDark'), { cap: false, lift: (i, j) => (j === 2 ? 0.1 : 0) });
  for (const s of [-1, 1]) { bar(k, [s * 0.36, 0, 2.3], [0.6, 0.07, 0.07], 'metalDark', { skip: 'lr' }); tuft(k, [s * 0.52, 0, 2.08], 0.26, s > 0 ? 'pink' : 'red', 0.24); k.lathe([s * 0.52, 0, 1.86], [[0, 0], [0.26, 0.22]], 4, 'leaf', { cap: false }); }
  return k;
}
function Fence() {
  const k = new Kit('Fence', 58); for (const [y, h, r] of [[-1, 1.1, 2], [1, 1.04, -3]]) { bar(k, [0, y, 0], [0.24, 0.26, h], 'timber', { skip: 'b', cham: 0.08, rot: [r, 0, r], top: 'plank' }); }
  k.at([0, 0, 0], null, () => { bar(k, [-0.14, 0, 0.72], [0.12, 3, 0.2], 'plankLight', { cham: 0.03, rot: [1.2, 0, 0] }); bar(k, [-0.14, 0, 0.3], [0.12, 3, 0.2], 'plank', { cham: 0.03, rot: [-1.4, 0, 0] }); });
  return k;
}
function Bench() {
  const k = new Kit('Bench', 59); for (const x of [-0.8, 0.8]) { bar(k, [x, 0.0, 0], [0.16, 0.6, 0.44], 'metalDark', { skip: 'tb', taper: [1, 0.8] }); bar(k, [x, 0.26, 0.4], [0.14, 0.12, 0.62], 'metalDark', { skip: 'b', rot: [-12, 0, 0] }); }
  bar(k, [0, -0.16, 0.44], [2.1, 0.28, 0.1], 'plankLight', { cham: 0.03 }); bar(k, [0, 0.14, 0.44], [2.1, 0.26, 0.1], 'plank', { cham: 0.03 }); bar(k, [0, 0.22, 0.62], [2.1, 0.08, 0.18], 'plank', { rot: [-12, 0, 0] }); bar(k, [0, 0.28, 0.86], [2.1, 0.08, 0.2], 'plankLight', { rot: [-12, 0, 0] });
  return k;
}

// ---------------------------------------------------------------- harbour
function Pier() {
  const k = new Kit('Pier', 61), n = 12, g = 0.05; for (let i = 0; i < n; i++) {
    const y0 = -6 + i, y1 = y0 + 1, e = [6 + k.rand() * 0.12, 6 + k.rand() * 0.12], pick = k.rand(), c = pick < 0.3 ? 'plankLight' : 'plank', l = (k.rand() - 0.5) * 0.16, j = (k.rand() - 0.5) * 7;
    for (const [a, b, q] of [[-e[0], j - 0.025, 0], [j + 0.025, e[1], 0.05]]) facing(k, [[a, y0 + g, 0], [b, y0 + g, 0], [b, y1 - g, 0], [a, y1 - g, 0]], [0, 0, 1], c, l + q);
    for (const s of [0, 1]) { const x = (s ? 1 : -1) * e[s]; facing(k, [[x, y0 + g, 0], [x, y1 - g, 0], [x, y1 - g, -0.2], [x, y0 + g, -0.2]], [s ? 1 : -1, 0, 0], c, 0.12); }
  }
  facing(k, [[-6, -6, -0.03], [6, -6, -0.03], [6, 6, -0.03], [-6, 6, -0.03]], [0, 0, 1], 'timberDark', -0.2); // the dark between the planks
  for (const s of [-1, 1]) facing(k, [[s * 5.97, -6, -0.03], [s * 5.97, 6, -0.03], [s * 5.97, 6, -0.2], [s * 5.97, -6, -0.2]], [s, 0, 0], 'timberDark');
  facing(k, [[-6, -6, -0.2], [6, -6, -0.2], [6, 6, -0.2], [-6, 6, -0.2]], [0, 0, -1], 'timberDark');
  for (const s of [-1, 1]) facing(k, [[-6, s * 6, -0.03], [6, s * 6, -0.03], [6, s * 6, -0.2], [-6, s * 6, -0.2]], [0, s, 0], 'timber');
  for (const x of [-5.6, 0, 5.6]) bar(k, [x, 0, -0.62], [0.36, 12, 0.42], 'timber', { skip: 't' });
  for (const y of [-3, 3]) { bar(k, [0, y, -1.05], [12, 0.42, 0.44], 'timberDark', {}); for (const x of [-5.3, 0, 5.3]) k.lathe([x, y, -7], [[0.44, 0], [0.38, 3.0], [0.34, 6.4]], 6, (i, j) => (j === 1 ? 'timberDark' : 'timber'), { cap: false }); for (const s of [-1, 1]) k.rod([s * 5.3, y + 0.35, -4.8], [s * 0.2, y + 0.35, -1.2], 0.17, 4, 'timber'); }
  for (const x of [-1, 1]) for (const y of [-3, 3]) k.lathe([x * 5.3, y, -3.9], [[0.45, 0], [0.45, 0.5]], 6, 'plankLight', { cap: false }); // rope wound round the piles
  return k;
}
/** Skin a hull. st: [{ y, p: [[x, z], ...keel to rail] }], bow first. Returns the quad of a panel for placing things on it. */
function hull(k, st, color, lift = () => 0) {
  const quad = (i, j, s) => [st[i], st[i + 1]].flatMap((a, q) => { const e = [a.p[j], a.p[j + 1]].map(([x, z]) => [s * x, a.y, z]); return q ? e.reverse() : e; });
  for (let i = 0; i < st.length - 1; i++) for (let j = 0; j < st[0].p.length - 1; j++) for (const s of [-1, 1]) { const q = quad(i, j, s); facing(k, q, [s, 0, -0.35], color(j, i), lift(j, i)); }
  return quad;
}
/** A patch on a panel: u along, v up, both 0..1, lifted off it by `off`. */
function patch(k, q, u0, v0, u1, v1, off, color, lift = 0, glow = false) {
  const at = (u, v) => add(mul(add(mul(q[0], 1 - v), mul(q[1], v)), 1 - u), mul(add(mul(q[3], 1 - v), mul(q[2], v)), u)); let n = unit(normal(q)); if (n[0] * q[0][0] < 0) n = mul(n, -1);
  facing(k, [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)].map(p => add(p, mul(n, off))), n, color, lift, glow);
}
/** Inside of the rail, the cap on it and the deck. deck(i) is the deck height at station i. */
function deck(k, st, dz, color, { t = 0.18, cap = 'plankLight', inside = 'plank', planks = 1 } = {}) {
  const top = st.map(a => { const [x, z] = a.p[a.p.length - 1]; return { y: a.y, x, z, i: Math.max(0.02, x - t) }; });
  for (let i = 0; i < st.length - 1; i++) {
    const a = top[i], b = top[i + 1], da = dz(i, 0), db = dz(i, 1);
    for (const s of [-1, 1]) { facing(k, [[s * a.x, a.y, a.z], [s * b.x, b.y, b.z], [s * b.i, b.y, b.z], [s * a.i, a.y, a.z]], [0, 0, 1], cap, 0.12); facing(k, [[s * a.i, a.y, a.z], [s * b.i, b.y, b.z], [s * b.i, b.y, db], [s * a.i, a.y, da]], [-s, 0, 0], inside, -0.08); }
    for (let q = 0; q < planks; q++) { const u = [-1 + 2 * q / planks, -1 + 2 * (q + 1) / planks]; facing(k, [[a.i * u[0], a.y, da], [a.i * u[1], a.y, da], [b.i * u[1], b.y, db], [b.i * u[0], b.y, db]], [0, 0, 1], q % 2 ? color : 'plankLight'); }
  }
  return top;
}
function transom(k, a, color, dir = 1) { const p = a.p; for (let j = 0; j < p.length - 1; j++) facing(k, [[-p[j][0], a.y, p[j][1]], [p[j][0], a.y, p[j][1]], [p[j + 1][0], a.y, p[j + 1][1]], [-p[j + 1][0], a.y, p[j + 1][1]]].slice(p[j][0] < 0.01 ? 1 : 0), [0, dir, 0], color(j)); }
/** Billowing cloth in flat facets, bellying towards -y. Top edge at z, width a, bottom width b. */
function sail(k, at, a, b, h, belly, { cols = 4, rows = 3, color = i => (i % 2 ? 'plaster' : 'white'), rot, us, vs, crown } = {}) {
  k.at(at, rot, () => { const U = us ?? Array.from({ length: cols + 1 }, (_, i) => -1 + 2 * i / cols), p = (u, v) => { const w = lerp(a, b, v) / 2 * (1 - 0.07 * Math.sin(v * Math.PI)); return [u * w, -belly * (1 - u * u * 0.75) * Math.sin(Math.PI * (0.06 + v * 0.8)), -h * v + (v === 1 ? h * 0.09 * (1 - u * u) : 0)]; };
    const V = vs ?? Array.from({ length: rows + 1 }, (_, i) => i / rows);
    for (let r = 0; r < V.length - 1; r++) for (let c = 0; c < U.length - 1; c++) sheet(k, [p(U[c], V[r]), p(U[c], V[r + 1]), p(U[c + 1], V[r + 1]), p(U[c + 1], V[r])], color(c, r), 0.04);
    if (crown) { // on the flat facet in the middle, x and y from -1 to 1
      const [a0, b0, c0, d0] = [p(U[2], V[2]), p(U[3], V[2]), p(U[3], V[1]), p(U[2], V[1])], on = ([x, y]) => { const s = (x + 1) / 2, t = (y + 1) / 2; return [0, 1, 2].map(i => lerp(lerp(a0[i], b0[i], s), lerp(d0[i], c0[i], s), t) - (i === 1 ? 0.07 : 0)); };
      for (const [q, l] of [[[[-0.8, -0.62], [0.8, -0.62], [0.8, -0.36], [-0.8, -0.36]], 0.12], [[[-0.8, -0.28], [-0.35, -0.28], [-0.88, 0.45]], 0], [[[-0.42, -0.28], [0.42, -0.28], [0, 0.72]], 0.06], [[[0.35, -0.28], [0.8, -0.28], [0.88, 0.45]], 0]]) facing(k, q.map(on), [0, -1, 0], 'gold', l);
    }
  });
}
function pennant(k, at, l, h, color, rot) { k.at(at, rot, () => { sheet(k, [[0, 0, 0], [0, l * 0.5, -0.05], [0, l * 0.5, h * 0.75], [0, 0, h]], color); sheet(k, [[0, l * 0.5, -0.05], [0.25, l, h * 0.42], [0, l * 0.5, h * 0.75]], color, 0.1); }); }
function Galleon() {
  const k = new Kit('Galleon', 71);
  // y, half beam, keel, sheer line, rail
  const S = [[-14.6, 0.12, 0.6, 5.2, 6.6], [-12.4, 1.9, -0.9, 4.7, 6.4], [-9.4, 3.3, -1.8, 4.1, 6.2], [-7, 3.9, -2, 3.8, 6.0], [-6.5, 4.0, -2, 3.7, 4.6], [-2, 4.4, -2.1, 3.4, 4.3], [3, 4.4, -2.1, 3.5, 4.4], [3.6, 4.35, -2.1, 3.6, 6.3], [8, 4.1, -2, 4.2, 6.9], [11, 3.8, -1.8, 4.9, 7.4], [11.6, 3.75, -1.7, 5.0, 9.0], [16.4, 3.1, -0.9, 6.3, 10.2]];
  const st = S.map(([y, b, ke, sh, ra], i) => ({ y, p: [[0.01, ke], [b * 0.62, lerp(ke, 0, 0.35)], [b * 0.94, 0.55], [b * 1.05, sh - 1.75], [b * 1.08, sh - 1.45], [b * 1.03, sh - 0.25], [b * 1.06, sh], [b * 0.94, ra]] }));
  const quad = hull(k, st, (j, i) => ['timberDark', 'timberDark', 'timber', 'gold', 'plank', 'timberDark', 'red'][j] ?? 'red', (j, i) => (j === 2 ? (i % 2) * 0.05 : j === 6 ? 0 : 0));
  transom(k, st[0], j => ['timberDark', 'timberDark', 'timber', 'gold', 'plank', 'timberDark', 'red'][j], -1);
  const dz = i => (i < 3 ? 5.0 : i < 7 ? 3.1 : i < 10 ? 5.3 : 7.9); deck(k, st, dz, 'plank', { t: 0.3, planks: 4, inside: 'timber', cap: 'gold' });
  // Bulkheads where the deck steps, with doors.
  const wall = (y, z0, z1, hw, dir) => { facing(k, [[-hw, y, z0], [hw, y, z0], [hw, y, z1], [-hw, y, z1]], [0, dir, 0], 'timber', 0.05); };
  wall(-6.75, 3.1, 5.0, 3.6, 1); wall(3.3, 3.1, 5.3, 3.9, -1); wall(11.3, 5.3, 7.9, 3.4, -1);
  k.at([0, 3.3, 0], null, () => { win(k, 0, 3.12, 1.2, 1.7, { shape: 'arch', frame: 'gold', glass: 'timberDark', glow: false, lift: 0, cross: false }); for (const s of [-1, 1]) win(k, s * 2.2, 3.7, 1, 0.9, { frame: 'gold' }); }); k.at([0, 11.3, 0], null, () => { for (const s of [-1, 1]) win(k, s * 1.5, 6.1, 1, 1.0, { frame: 'gold' }); });
  for (const [y, hw] of [[-6.75, 3.65], [3.3, 3.95], [11.3, 3.45]]) { const z = y < 0 ? 5.0 : y < 5 ? 5.3 : 7.9; bar(k, [0, y, z + 0.62], [hw * 2, 0.2, 0.18], 'gold', {}); for (let i = 0; i < 6; i++) bar(k, [lerp(-hw + 0.3, hw - 0.3, i / 5), y, z], [0.18, 0.16, 0.62], 'plankLight', { skip: 'tb' }); }
  // Gun ports, and gold studs on the castles.
  for (const s of [-1, 1]) { for (const i of [1, 2, 4, 5, 7, 8]) for (const u of i === 4 || i === 5 ? [0.2, 0.62] : [0.36]) { const q = quad(i, 4, s), w = 0.95 / (st[i + 1].y - st[i].y); patch(k, q, u - w * 0.2, 0.12, u + w * 1.2, 0.95, 0.05, 'red'); patch(k, q, u, 0.24, u + w, 0.83, 0.09, 'ink'); }
    for (const i of [8, 10]) for (const u of [0.18, 0.58]) { const q = quad(i, 6, s), w = 0.9 / (st[i + 1].y - st[i].y); patch(k, q, u, 0.3, u + w * 1.25, 0.82, 0.05, 'gold'); patch(k, q, u + w * 0.15, 0.37, u + w * 1.1, 0.75, 0.09, 'yellow', 0.3, true); } }
  // The stern: windows, gallery, lanterns.
  const end = st[st.length - 1]; transom(k, end, j => ['timberDark', 'timberDark', 'timber', 'gold', 'plank', 'timberDark', 'red'][j]);
  k.at([0, 16.42, 0], [0, 0, 180], () => { for (const x of [-2, -0.67, 0.67, 2]) win(k, x, 6.85, 0.9, 1.35, { shape: 'arch', frame: 'gold', f: 0.17 }); beam(k, [-3.2, 6.45], [3.2, 6.45], 0.4, 0.45, 'gold', { ends: true }); for (const x of [-1.3, 0, 1.3]) win(k, x, 4.95, 0.75, 0.85, { frame: 'gold', cross: false }); beam(k, [-2.9, 9.0], [0, 9.55], 0.32, 0.2, 'gold'); beam(k, [2.9, 9.0], [0, 9.55], 0.32, 0.2, 'gold'); });
  facing(k, [[-2.9, 16.4, 10.2], [2.9, 16.4, 10.2], [1.4, 16.5, 11.3], [-1.4, 16.5, 11.3]], [0, 1, 0], 'gold', 0.1); facing(k, [[-2.9, 16.4, 10.2], [2.9, 16.4, 10.2], [1.4, 16.4, 11.3], [-1.4, 16.4, 11.3]], [0, -1, 0], 'timber');
  for (const s of [-1, 1]) { k.rod([s * 2.3, 16.4, 10], [s * 2.3, 17, 10.9], 0.08, 4, 'metalDark'); const f = k.f.length; k.lathe([s * 2.3, 17, 10.9], [[0.22, 0], [0.36, 0.7]], 6, 'yellow', { lift: 0.3 }); for (let i = f; i < k.f.length; i++) k.f[i].glow = true; k.lathe([s * 2.3, 17, 11.6], [[0.42, 0], [0, 0.45]], 6, 'gold', {}); }
  // Beak, figurehead and bowsprit.
  k.rod([0, -12.8, 6.1], [0, -20.6, 9.6], 0.34, 6, 'timber', 0.16);
  for (const s of [-1, 1]) facing(k, [[s * 0.3, -13.4, 2.6], [s * 0.7, -13.2, 5.6], [s * 0.15, -16.8, 6.1], [s * 0.05, -16.6, 5.4]], [s, 0, 0], 'gold', s * 0.05); facing(k, [[-0.7, -13.2, 5.6], [0.7, -13.2, 5.6], [0.15, -16.8, 6.1], [-0.15, -16.8, 6.1]], [0, 0, 1], 'gold', 0.15); k.blob([0, -16.9, 6.1], [0.5, 0.6, 0.6], 'gold', { detail: 0, rough: 0.1 });
  // Masts, yards, sails.
  const mast = (y, z0, z1, r, yards) => { k.rod([0, y, z0], [0, y, z1], r, 7, 'plank', r * 0.5); for (const [z, a, b, h, belly, o] of yards) { k.rod([-a / 2 - 0.6, y - r - 0.12, z], [a / 2 + 0.6, y - r - 0.12, z], 0.19, 5, 'timberDark'); sail(k, [0, y - r - 0.35, z - 0.1], a, b, h, belly, o); } };
  const wide = { us: [-1, -0.68, -0.34, 0.34, 0.68, 1], vs: [0, 0.2, 0.74, 1], crown: true, color: c => (c % 2 ? 'plaster' : 'white') };
  mast(-9.2, 5, 20.8, 0.38, [[13.2, 9.4, 10.6, 5.9, 2.0], [18.8, 6.6, 9, 5.0, 1.6]]); mast(0.2, 3.1, 25.6, 0.46, [[14.6, 12, 13.4, 8.0, 2.6, wide], [21.2, 8.6, 11.4, 6, 2.0], [24.6, 5, 8, 2.9, 1.0, { rows: 2 }]]); mast(9.6, 5.3, 19.8, 0.34, [[13.4, 7.4, 8.4, 5.2, 1.6], [18.2, 5.2, 7, 4.3, 1.3]]);
  for (const [y, z, w] of [[-9.2, 13.9, 1], [0.2, 15.4, 1.15]]) k.lathe([0, y, z], [[w * 0.35, -0.6], [w, 0], [w * 1.1, 0.75], [w * 0.95, 0.75], [w * 0.88, 0.1]], 8, (i, j) => (j === 3 ? 'gold' : 'timber'), { cap: true });
  sheet(k, [[0, -19.8, 9.1], [0.5, -14.6, 9.6], [0, -10.1, 17.6]], 'white', 0.03); sheet(k, [[0, -19.8, 9.1], [0, -15.2, 7.7], [0.5, -14.6, 9.6]], 'plaster');
  // Shrouds: three taut ropes and two rungs a side.
  for (const [y, z] of [[-9.2, 13.9], [0.2, 15.3], [9.6, 12.8]]) for (const s of [-1, 1]) { const f = (e, t) => [s * lerp(y > 5 ? 4 : y < -5 ? 3.3 : 4.3, 0.4, t), y + 0.6 + e * lerp(1.5, 0.15, t), lerp(y > 5 ? 7 : y < -5 ? 6.2 : 4.4, z, t)]; for (const e of [-1, 0, 1]) k.rod(f(e, 0), f(e, 1), 0.06, 3, 'timberDark'); for (const t of [0.25, 0.5]) k.rod(f(-1, t), f(1, t), 0.05, 3, 'timberDark'); }
  pennant(k, [0, 0.2, 25.7], 4.2, 1.3, 'red', [0, 0, 12]); pennant(k, [0, -9.2, 20.9], 3, 1, 'roofBlue', [0, 0, 8]); pennant(k, [0, 9.6, 19.9], 3, 1, 'yellow', [0, 0, 10]);
  return k;
}
function Sailboat() {
  const k = new Kit('Sailboat', 72);
  const S = [[-6, 0.012, 0.1, 1.75], [-3.8, 1.05, -0.45, 1.45], [-0.6, 1.75, -0.6, 1.2], [2.8, 1.75, -0.5, 1.15], [6, 1.3, -0.1, 1.38]], st = S.map(([y, b, ke, ra]) => ({ y, p: [[0.01, ke], [b * 0.8, lerp(ke, 0.3, 0.6)], [b * 0.96, ra - 0.55], [b * 1.02, ra - 0.32], [b, ra]] }));
  const C = ['red', 'white', 'gold', 'white']; hull(k, st, j => C[j], j => (j === 0 ? -0.05 : 0)); transom(k, st[4], j => C[j]); deck(k, st, i => (i < 2 ? 1.0 : 0.65), 'plank', { t: 0.16, planks: 2, cap: 'plank' }); facing(k, [[-1.14, 5.99, 1.38], [1.14, 5.99, 1.38], [1.14, 5.99, 0.65], [-1.14, 5.99, 0.65]], [0, -1, 0], 'plank'); facing(k, [[-1.6, -0.6, 0.65], [1.6, -0.6, 0.65], [1.6, -0.6, 1], [-1.6, -0.6, 1]], [0, 1, 0], 'plank');
  bar(k, [0, -0.7, 0.9], [2.0, 2.9, 1.05], 'white', { skip: 'b', taper: [0.82, 0.86], cham: 0.12, top: 'plankLight' }); for (const s of [-1, 1]) for (const y of [-1.35, -0.15]) k.at([s * 0.93, y, 1.2], [0, 0, 90 * s], () => k.at([0, 0, 0], [-10, 0, 0], () => win(k, 0, 0.05, 0.6, 0.4, { cross: false, frame: 'gold', f: 0.08, d: 0.08 })));
  bar(k, [0, 4.0, 0.65], [2.1, 0.55, 0.4], 'plankLight', { skip: 'b' }); k.rod([0, 5.9, 1.3], [0, 3.8, 1.7], 0.06, 4, 'timberDark');
  k.rod([0, -2.0, 1], [0, -2.0, 13.4], 0.15, 6, 'plankLight', 0.08); k.rod([0, -1.9, 2.75], [0.75, 4.6, 2.95], 0.11, 5, 'timber');
  // The big sail in coloured panels, bellied to one side, and a jib.
  const band = ['orange', 'orange', 'yellow', 'white', 'teal'], T = [0, 0.22, 0.44, 0.63, 0.81, 1], p = (t, u) => { const luff = [0, -1.8, lerp(3.0, 13.0, t)], leech = [0.75 * (1 - t), lerp(4.5, -1.5, t ** 1.25), lerp(3.15, 13.0, t)], q = [0, 1, 2].map(i => lerp(luff[i], leech[i], u)); q[0] += Math.sin(u * Math.PI) * 1.0 * (1 - t) ** 0.7; return q; };
  for (let i = 0; i < 5; i++) for (const [a, b] of [[0, 0.4], [0.4, 1]]) sheet(k, i === 4 ? [p(T[i], a), p(T[i], b), p(1, 0)] : [p(T[i], a), p(T[i], b), p(T[i + 1], b), p(T[i + 1], a)], band[i], a ? 0.08 : 0);
  sheet(k, [[0, -5.8, 1.9], [0.75, -3.4, 4.6], [0, -2.15, 11.2]], 'white', 0.05); sheet(k, [[0, -5.8, 1.9], [0.35, -2.4, 2.7], [0.75, -3.4, 4.6]], 'teal'); sheet(k, [[0.75, -3.4, 4.6], [0.35, -2.4, 2.7], [0, -2.15, 11.2]], 'white');
  pennant(k, [0, -2.0, 13.2], 1.5, 0.55, 'red', [0, 0, 14]);
  return k;
}
function Rowboat() {
  const k = new Kit('Rowboat', 73), S = [[-2, 0.012, 0.02, 0.86], [-1.1, 0.6, -0.12, 0.62], [0.5, 0.78, -0.14, 0.56], [2, 0.52, 0, 0.7]], st = S.map(([y, b, ke, ra]) => ({ y, p: [[0.01, ke], [b * 0.85, lerp(ke, ra, 0.42)], [b, ra]] }));
  hull(k, st, j => ['white', 'blue'][j]); transom(k, st[3], j => ['white', 'blue'][j]); deck(k, st, () => 0.12, 'plank', { t: 0.09 }); facing(k, [[-0.43, 1.95, 0.7], [0.43, 1.95, 0.7], [0.43, 1.95, 0.12], [-0.43, 1.95, 0.12]], [0, -1, 0], 'plank');
  for (const [y, w] of [[-0.7, 0.98], [0.75, 1.22]]) bar(k, [0, y, 0.4], [w, 0.32, 0.08], 'plankLight', { skip: 'lr' });
  for (const s of [-1, 1]) { k.rod([s * 0.35, -0.5, 0.56], [s * 0.62, 1.5, 0.72], 0.04, 3, 'plankLight'); sheet(k, [[s * 0.55, 1.4, 0.74], [s * 0.76, 1.38, 0.76], [s * 0.82, 2.15, 0.8], [s * 0.64, 2.2, 0.78]], 'orange'); }
  return k;
}
function Buoy() {
  const k = new Kit('Buoy', 74); k.lathe([0, 0, 0], [[0.55, -0.5], [1.0, -0.05], [1.0, 0.4], [0.62, 0.62], [0.42, 1.5]], 8, (i, j) => (j === 1 ? 'metalDark' : j === 2 ? 'white' : 'red'), { cap: false, lift: (i, j) => (j === 3 ? 0.14 : 0) }); disc(k, [0, 0, 1.5], 0.42, 8, 'white');
  for (let i = 0; i < 3; i++) { const a = i * 2.094; k.rod([Math.cos(a) * 0.36, Math.sin(a) * 0.36, 1.45], [Math.cos(a) * 0.16, Math.sin(a) * 0.16, 2.3], 0.05, 3, 'metalDark'); }
  const f = k.f.length; k.lathe([0, 0, 2.25], [[0.17, 0], [0.24, 0.18], [0.12, 0.42]], 6, 'yellow', { lift: 0.25 }); for (let i = f; i < k.f.length; i++) k.f[i].glow = true; k.lathe([0, 0, 2.62], [[0.2, 0], [0, 0.22]], 6, 'red', { cap: false });
  return k;
}

// ---------------------------------------------------------------- beach
function Parasol() {
  const k = new Kit('Parasol', 81), n = 10, q = (i, r, z) => [Math.cos(i / n * 2 * Math.PI) * r, Math.sin(i / n * 2 * Math.PI) * r, z]; k.rod([0, 0, 0], [0, 0, 3.0], 0.065, 5, 'white', 0.05); k.lathe([0, 0, 0], [[0.4, 0], [0, 0.26]], 6, 'sand', { cap: false });
  for (let i = 0; i < n; i++) { const c = i % 2 ? 'white' : 'red', R = 1.75, zr = 2.3; k.face([q(i, R, zr), q(i + 1, R, zr), q(i + 1, 1.0, 2.86), q(i, 1.0, 2.86)], c); k.face([q(i, 1.0, 2.86), q(i + 1, 1.0, 2.86), [0, 0, 3.08]], c, 0.08); k.face([q(i + 1, R, zr - 0.02), q(i, R, zr - 0.02), [0, 0, 2.96]], c, -0.12); sheet(k, [q(i, R, zr), q(i + 0.5, R + 0.02, zr - 0.3), q(i + 1, R, zr)], c, 0.04); }
  k.lathe([0, 0, 3.02], [[0.1, 0], [0.11, 0.1], [0, 0.18]], 5, 'gold', { cap: false });
  return k;
}
function Lounger() {
  const k = new Kit('Lounger', 82); for (const x of [-0.33, 0.33]) { bar(k, [x, -0.1, 0.28], [0.09, 2.0, 0.1], 'plank', {}); for (const y of [-0.9, 0.55]) bar(k, [x, y, 0], [0.09, 0.09, 0.29], 'plank', { skip: 'tb' }); }
  bar(k, [0, -0.42, 0.37], [0.74, 1.3, 0.13], 'teal', { cham: 0.05, skip: 'b' }); facing(k, [[-0.31, -0.62, 0.515], [0.31, -0.62, 0.515], [0.31, -0.35, 0.515], [-0.31, -0.35, 0.515]], [0, 0, 1], 'white');
  k.at([0, 0.2, 0.4], [42, 0, 0], () => { bar(k, [0, 0.48, 0], [0.74, 0.96, 0.13], 'teal', { cham: 0.05 }); bar(k, [0, 0.72, 0.13], [0.52, 0.32, 0.1], 'yellow', { cham: 0.04, skip: 'b' }); });
  return k;
}
function Sandcastle() {
  const k = new Kit('Sandcastle', 83); k.lathe([0, 0, 0], [[1.05, 0], [0.84, 0.21], [0, 0.23]], 8, (i, j) => (j === 2 ? 'sand' : 'plankLight'), { cap: false, wobble: 0.08, lift: 0.15 });
  square(k, [[0.44, 0.2], [0.38, 0.62], [0.47, 0.68], [0.45, 0.8], [0, 0.8]], 'sand'); k.lathe([0, 0, 0.78], [[0.26, 0], [0.22, 0.42], [0.3, 0.46], [0, 0.82]], 5, (i, j) => (j === 3 ? 'plankLight' : 'sand'), { cap: false });
  for (const [x, y, h] of [[-0.5, -0.45, 0.45], [0.5, -0.45, 0.58]]) k.lathe([x, y, 0.15], [[0.24, 0], [0.18, h], [0.27, h], [0, h + 0.4]], 5, (i, j) => (j === 3 ? 'plankLight' : 'sand'), { cap: false });
  k.at([0, -0.42, 0], null, () => facing(k, [[-0.13, -0.02, 0.22], [0.13, -0.02, 0.22], [0.1, 0.0, 0.45], [0, 0.0, 0.54], [-0.1, 0.0, 0.45]], [0, -1, 0], 'dirtDark')); k.rod([0, 0, 1.55], [0, 0, 1.95], 0.02, 3, 'timber'); sheet(k, [[0, 0, 1.94], [0.32, 0, 1.84], [0, 0, 1.74]], 'red');
  k.lathe([-0.85, 0.5, 0.05], [[0.15, 0], [0.21, 0.32]], 5, 'blue', { rot: [0, 12, 0], cap: false }); disc(k, [-0.79, 0.5, 0.36], 0.2, 5, 'sand', { rot: [0, 12, 0] });
  return k;
}
function Surfboards() {
  const k = new Kit('Surfboards', 84), O = [[-0.12, 0], [0.12, 0], [0.27, 0.6], [0.27, 1.45], [0, 2.25], [-0.27, 1.45], [-0.27, 0.6]];
  for (const x of [-1.3, 1.3]) bar(k, [x, 0.12, 0], [0.14, 0.14, 1.35], 'timber', { skip: 'b' }); bar(k, [0, 0.12, 1.05], [2.9, 0.12, 0.14], 'plank', {}); bar(k, [0, 0.22, 0.28], [2.6, 0.12, 0.14], 'plank', { skip: 'lr' });
  [['orange', 'white', 1.0], ['teal', 'yellow', 1.12], ['pink', 'white', 0.94], ['blue', 'yellow', 1.05]].forEach(([a, b, s], i) => k.at([-0.93 + i * 0.62, -0.28, 0], [-9, (i % 2 ? 2 : -2), 0], () => {
    const F = O.map(([x, z]) => [x * 0.86, -0.045, z * 0.97 + 0.03]), M = O.map(([x, z]) => [x, 0.0, z]); facing(k, F, [0, -1, 0], a, 0.05); facing(k, M, [0, 1, 0], b); for (let j = 0; j < 7; j++) { const n = (j + 1) % 7; k.face([M[j], M[n], F[n], F[j]], a, 0.22); }
    facing(k, [[-0.225, -0.06, 0.95], [0.225, -0.06, 0.95], [0.225, -0.06, 1.25], [-0.225, -0.06, 1.25]], [0, -1, 0], b);
  }, s));
  return k;
}

// ---------------------------------------------------------------- layout
const PLACE = [
  [RoofHouseA, [-94, 0, 5]], [RoofHouseB, [-60, 0, 5]], [RoofHouseC, [-26, 0, 5]], [HouseTallA, [14, 0, 0]], [HouseTallB, [27, 0, 0]], [Cottage, [40, 0, 0]],
  [ClockTower, [-40, 60, 0]], [Windmill, [-18, 60, 0]], [WindmillSails, add([-18, 60, 0], HUB)], [Lighthouse, [6, 60, 0]], [Galleon, [34, 60, 2.2]],
  [Stall, [-40, -40, 0]], [StallB, [-34, -40, 0]], [Barrels, [-30, -40, 0]], [Crates, [-26.5, -40, 0]], [Cart, [-23, -40, 0]], [Well, [-18.5, -40, 0]], [LampPost, [-15.5, -40, 0]], [Fence, [-13.5, -40, 0]], [Bench, [-11, -40, 0]],
  [Parasol, [-7, -40, 0]], [Lounger, [-4.3, -40, 0]], [Sandcastle, [-1.6, -40, 0]], [Surfboards, [1.8, -40, 0]], [Buoy, [5.4, -40, 0.5]], [Rowboat, [8.2, -40, 0.15]], [Sailboat, [16, -36, 0.6]], [Pier, [60, -40, 7]],
];
const TALL = { reach: 2.2, ao: 0.55, tones: 0.24 };
const seen = { WindmillSails: 1, Pier: 1, Galleon: 1, Sailboat: 1, Rowboat: 1, Buoy: 1 };
export default function (out) { studio(); return PLACE.map(([make, at]) => { const k = make(); return finish(k, { out, at, ground: !seen[k.name], drift: k.name.startsWith('RoofHouse') ? 0.025 : 0.04, ...(k.name === 'WindmillSails' ? { reach: 0.9, ao: 0.45 } : k.name === 'Sandcastle' ? { reach: 0.4, ao: 0.5, tones: 0.15 } : /[Hh]ouse|Tower|mill|Cottage|Stall|Galleon/.test(k.name) ? TALL : {}) }); }); }
const v = (label, location, target, lens = 40) => ({ label, location, target, lens, clip_end: 2000 });
export const tile = 900;
export const views = [
  v('Ridden houses', [-97, -36, 23], [-62, 0, 6], 30), v('Tall houses', [22, -34, 7], [27, 0, 8.5], 30),
  v('Landmarks', [-26, -2, 17], [-17, 60, 14.5], 30), v('Galleon', [4, 22, 11], [33, 60, 12], 30),
  v('Market', [-26, -56, 6], [-25.5, -40, 1], 26), v('Beach and harbour', [5, -58, 8], [6, -38, 3], 28),
];
