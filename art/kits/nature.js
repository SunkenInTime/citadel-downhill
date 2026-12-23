// Everything that grows, erodes or floats: trees, small plants, rocks, crags, islets, clouds and a gull.
import bpy from 'bpy';
import { Kit, finish, studio, vec } from '../lib/kit.js';
const { sub, add, mul, cross, len, unit } = vec, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mean = ps => mul(ps.reduce(add), 1 / ps.length), TAU = Math.PI * 2;
const lerp = (a, b, t) => add(a, mul(sub(b, a), t));

// ---------------------------------------------------------------- shared tools
const normal = ps => { let n = [0, 0, 0]; for (let i = 1; i < ps.length - 1; i++) n = add(n, cross(sub(ps[i], ps[0]), sub(ps[i + 1], ps[0]))); return unit(n); };
const points = (k, f) => f.ids.map(i => k.v[i]);
/** Remember what `fn` builds as one closed solid, so faces buried in its neighbours can be dropped. */
function solid(k, fn) { const a = k.f.length; fn(); const faces = k.f.slice(a); (k.solids ??= []).push(faces); return faces; }
/** Recolour facets by which way they face: fn(normal, centre) returns [colour, lift]. */
function tint(k, faces, fn) { for (const f of faces) { const p = points(k, f), r = fn(normal(p), mean(p), f); if (r) [f.color, f.lift] = r; } }
/** Drop every facet that lies wholly inside another solid, plus undersides below `floor`. */
function cull(k, floor = null) {
  const planes = (k.solids ?? []).map(s => s.map(f => { const p = points(k, f), n = normal(p); return [n, dot(n, p[0])]; })), owner = new Map();
  (k.solids ?? []).forEach((s, i) => s.forEach(f => owner.set(f, i)));
  k.f = k.f.filter(f => {
    const p = points(k, f);
    if (floor !== null && p.every(q => q[2] < floor)) return false;
    if (!owner.has(f)) return true;
    return !planes.some((pl, i) => i !== owner.get(f) && p.every(q => pl.every(([n, d]) => dot(n, q) < d + 0.004)));
  });
  return k;
}
/** Both sides of a thin leaf. The back is a touch darker. */
function both(k, ps, color, lift = 0, back = lift - 0.14) { k.face(ps, color, lift); k.face([...ps].reverse(), color, back); }
/** Skin a stack of equal loops (or single points), bottom to top, each counter-clockwise from above. */
function loft(k, loops, color, { bottom = false, top = false } = {}) {
  const ids = loops.map(l => l.map(p => k.vert(p)));
  for (let j = 1; j < ids.length; j++) {
    const a = ids[j - 1], b = ids[j], n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const m = (i + 1) % n, [c, l] = color(i, j);
      if (a.length === 1) k.poly([a[0], b[m], b[i]], c, l);
      else if (b.length === 1) k.poly([a[i], a[m], b[0]], c, l);
      else if ((i + j) % 2) { k.poly([a[i], a[m], b[m]], c, l); k.poly([a[i], b[m], b[i]], c, l); }
      else { k.poly([a[i], a[m], b[i]], c, l); k.poly([a[m], b[m], b[i]], c, l); }
    }
  }
  if (bottom) k.poly([...ids[0]].reverse(), ...color(0, 0));
  if (top) k.poly(ids[ids.length - 1], ...color(0, ids.length));
}
/** A bending tube: trunks, boughs, roots. A last radius of 0 makes a point. */
function limb(k, pts, radii, sides, color, { lift = 0, cap = false, spin = 0 } = {}) {
  let u = null;
  const rings = pts.map((p, i) => {
    const t = unit(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]));
    u = unit(u ? sub(u, mul(t, dot(u, t))) : cross(Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], t));
    const w = cross(t, u);
    if (radii[i] < 1e-4) return [k.vert(p)];
    return Array.from({ length: sides }, (_, s) => { const a = (s / sides) * TAU + spin; return k.vert(add(p, add(mul(u, Math.cos(a) * radii[i]), mul(w, Math.sin(a) * radii[i])))); });
  });
  const L = (s, j) => (typeof lift === 'function' ? lift(s, j) : lift), Cc = (s, j) => (typeof color === 'function' ? color(s, j) : color);
  for (let j = 1; j < rings.length; j++) for (let s = 0; s < sides; s++) {
    const a = rings[j - 1], b = rings[j], n = (s + 1) % sides;
    k.poly(a.length === 1 ? [a[0], b[n], b[s]] : b.length === 1 ? [a[s], a[n], b[0]] : [a[s], a[n], b[n], b[s]], Cc(s, j), L(s, j));
  }
  if (cap) k.poly(rings[rings.length - 1], Cc(0, rings.length), L(0, rings.length));
}
/** One faceted mass of leaves, snow or cloud: staggered rings, so every facet is a big clean triangle. */
function mass(k, c, r, { sides = 6, rows = 3, rough = 0.1, flat = null, belly = 0.72 } = {}) {
  const spin = k.rand() * TAU, from = flat === null ? -Math.PI / 2 : Math.asin(flat), J = () => 1 + (k.rand() - 0.5) * 2 * rough;
  const rings = [];
  if (flat === null) rings.push([k.vert([c[0], c[1], c[2] - r[2] * belly])]);
  for (let j = 0; j < rows; j++) {
    const phi = flat === null ? (rows === 3 ? [-0.72, 0.02, 0.82][j] : from + (Math.PI * (j + 1)) / (rows + 1)) : from + ((Math.PI / 2 - from) * j) / rows, off = j / 2;
    rings.push(Array.from({ length: sides }, (_, i) => {
      const a = ((i + off) / sides) * TAU + spin, q = J(), z = Math.sin(phi) * r[2];
      return k.vert([c[0] + Math.cos(a) * Math.cos(phi) * r[0] * q, c[1] + Math.sin(a) * Math.cos(phi) * r[1] * q, c[2] + (flat !== null && j === 0 ? z : (z < 0 ? z * belly : z) * J() + (k.rand() - 0.5) * r[2] * rough * 3)]);
    }));
  }
  rings.push([k.vert([c[0] + (k.rand() - 0.5) * r[0] * 0.3, c[1] + (k.rand() - 0.5) * r[1] * 0.3, c[2] + r[2]])]);
  return solid(k, () => {
    if (flat !== null) k.poly([...rings[0]].reverse(), 'leaf');
    for (let j = 1; j < rings.length; j++) {
      const a = rings[j - 1], b = rings[j];
      for (let i = 0; i < sides; i++) {
        const n = (i + 1) % sides;
        if (a.length === 1) k.poly([a[0], b[n], b[i]], 'leaf');
        else if (b.length === 1) k.poly([a[i], a[n], b[0]], 'leaf');
        else { k.poly([a[i], a[n], b[i]], 'leaf'); k.poly([a[n], b[n], b[i]], 'leaf'); }
      }
    }
  });
}
/** A convex block, shaped by slicing planes off it. */
class Cut {
  constructor(faces) { this.faces = faces; }
  static prism(base, z0, z1, top = base) {
    const n = base.length, lo = base.map(p => [p[0], p[1], z0]), hi = top.map(p => [p[0], p[1], z1]);
    return new Cut([{ pts: [...lo].reverse(), tag: 'bottom' }, { pts: hi, tag: 'top' }, ...lo.map((p, i) => ({ pts: [p, lo[(i + 1) % n], hi[(i + 1) % n], hi[i]], tag: 'side' }))]);
  }
  reach(n) { return Math.max(...this.faces.flatMap(f => f.pts.map(p => dot(n, p)))); }
  clip(n, d, tag = 'side') {
    n = unit(n); const E = 1e-5, on = [], out = []; if (this.reach(n) <= d + E) return this;
    for (const f of this.faces) {
      const r = [];
      f.pts.forEach((p, i) => {
        const q = f.pts[(i + 1) % f.pts.length], a = dot(n, p) - d, b = dot(n, q) - d;
        if (a <= E) r.push(p); if (Math.abs(a) <= E) on.push(p);
        if ((a < -E && b > E) || (a > E && b < -E)) { const x = lerp(p, q, a / (a - b)); r.push(x); on.push(x); }
      });
      if (r.length >= 3 && r.some(p => dot(n, p) - d < -E)) out.push({ pts: r, tag: f.tag });
    }
    const cap = []; for (const p of on) if (!cap.some(q => len(sub(p, q)) < 1e-3)) cap.push(p);
    if (cap.length >= 3) {
      const c = mean(cap), u = unit(sub(cap[0], c)), w = cross(n, u);
      cap.sort((a, b) => Math.atan2(dot(sub(a, c), w), dot(sub(a, c), u)) - Math.atan2(dot(sub(b, c), w), dot(sub(b, c), u))); out.push({ pts: cap, tag });
    }
    this.faces = out; return this;
  }
  /** Slice a plane through a point. */
  through(n, p, tag) { n = unit(n); return this.clip(n, dot(n, p), tag); }
  /** Shave the sharp edges, `w` metres deep, wherever `test` likes the two faces that meet. */
  chamfer(w, test = () => true) {
    const key = p => p.map(x => Math.round(x * 500)).join(), edges = new Map();
    for (const f of this.faces) { const n = normal(f.pts); f.pts.forEach((p, i) => { const q = f.pts[(i + 1) % f.pts.length], id = [key(p), key(q)].sort().join('|'); if (!edges.has(id)) edges.set(id, []); edges.get(id).push({ n, p, q }); }); }
    for (const e of edges.values()) if (e.length === 2 && dot(e[0].n, e[1].n) < 0.85 && len(sub(e[0].p, e[0].q)) > w && test(e[0].n, e[1].n)) { const n = unit(add(e[0].n, e[1].n)), c = Math.max(-1, Math.min(1, dot(e[0].n, e[1].n))); this.clip(n, dot(n, e[0].p) - w * Math.tan(Math.acos(c) / 2), 'edge'); }
    return this;
  }
  emit(k, paint) { return solid(k, () => { for (const f of this.faces) if (f.pts.length >= 3) k.face(f.pts, ...paint(normal(f.pts), mean(f.pts), f.tag)); }); }
}

// ---------------------------------------------------------------- trees
/** One drooping skirt of a pine: long low tips, high notches between them. */
function tier(k, [x, y, z], r, h, n, { snow = false, tone = 0, spin = 0, tilt = [0, 0, 0], droop = 0.16 } = {}) {
  k.at([x, y, z], tilt, () => {
    const J = (q = 0.16) => 1 + (k.rand() - 0.5) * 2 * q, P = (i, rad, zz) => { const a = (i / n) * TAU + spin; return [Math.cos(a) * rad, Math.sin(a) * rad, zz]; };
    const tj = Array.from({ length: n }, () => J()), nj = Array.from({ length: n }, () => J(0.08)), dj = tj.map(() => J(0.5) * droop * r);
    const V = a => a.map(p => k.vert(p)), at = (a, i) => a[(i + n) % n];
    const mid = V(tj.map((t, i) => P(i + (k.rand() - 0.5) * 0.3, r * 0.47 * t, h * 0.44))), apex = k.vert([0, 0, h]), core = k.vert([0, 0, h * 0.2]);
    const tip = V(tj.map((t, i) => P(i, r * t, -dj[i]))), notch = V(nj.map((t, i) => P(i + 0.5, r * 0.7 * t, h * 0.1)));
    const s1 = snow ? V(tj.map((t, i) => P(i, r * t * 0.86, -dj[i] * 0.6 + h * 0.13))) : tip, s2 = snow ? V(nj.map((t, i) => P(i + 0.5, r * 0.69 * t, h * 0.24))) : notch;
    const up = snow ? 'snow' : 'pine', T = snow ? 0 : tone;
    for (let i = 0; i < n; i++) {
      k.poly([mid[i], at(mid, i + 1), apex], up, snow ? 0 : 0.1 + T);
      k.poly([s1[i], s2[i], mid[i]], up, snow ? 0 : 0.07 + T); k.poly([s2[i], at(mid, i + 1), mid[i]], up, snow ? 0 : T - 0.05); k.poly([s2[i], at(s1, i + 1), at(mid, i + 1)], up, snow ? 0 : 0.01 + T);
      if (snow) { k.poly([tip[i], notch[i], s2[i], s1[i]], 'pine', 0); k.poly([notch[i], at(tip, i + 1), at(s1, i + 1), s2[i]], 'pine', 0.05); }
      k.poly([notch[i], tip[i], core], 'pineDeep', -0.1); k.poly([at(tip, i + 1), notch[i], core], 'pineDeep', -0.18);
    }
  });
}
function pine(name, seed, { trunk, tiers, snow = false }) {
  const k = new Kit(name, seed);
  limb(k, trunk.map(t => t.slice(0, 3)), trunk.map(t => t[3]), 5, 'trunk', { lift: s => (s % 2 ? -0.08 : 0) });
  tiers.forEach(([x, y, z, r, h, n, rx = 0, ry = 0], i) => tier(k, [x, y, z], r, h, n, { snow, spin: i * 1.9 + seed, tone: (i / (tiers.length - 1) - 0.5) * 0.16, tilt: [rx, ry, 0] }));
  return k;
}
/** A leafy tree: flared roots, a trunk that forks, and a rounded crown of overlapping masses [x, y, z, rx, ry, rz, sides, rows]. */
function leafy(name, seed, { trunk, boughs = [], roots = 3, masses, top, side, under, bark = 'trunk', rough = 0.09 }) {
  const k = new Kit(name, seed), r0 = trunk[0][3];
  limb(k, trunk.map(t => t.slice(0, 3)), trunk.map(t => t[3]), 5, bark, { lift: s => (s % 2 ? -0.08 : 0) });
  for (const b of boughs) limb(k, b.map(t => t.slice(0, 3)), b.map(t => t[3]), 4, bark, { lift: s => (s % 2 ? 0.05 : -0.05) });
  for (let i = 0; i < roots; i++) { const a = (i / roots) * TAU + 0.5 + k.rand() * 0.5, c = Math.cos(a), s = Math.sin(a), q = r0 * (2 + k.rand() * 0.5); limb(k, [[c * r0 * 0.1, s * r0 * 0.1, r0 * 1.05], [c * q, s * q, -0.12]], [r0 * 0.62, 0], 3, bark, { spin: Math.PI / 3, lift: 0.04 }); }
  canopy(k, masses, { top, side, under, rough }); return k;
}
function canopy(k, masses, { top, side, under, rough = 0.09 }) {
  const lo = Math.min(...masses.map(m => m[2] - m[5])), hi = Math.max(...masses.map(m => m[2] + m[5]));
  for (const [x, y, z, rx, ry, rz, s = 6, rows = 3] of masses) tint(k, mass(k, [x, y, z], [rx, ry, rz], { sides: s, rows, rough, belly: 0.9 }), (n, c) => {
    const h = (c[2] - lo) / (hi - lo); // the sun reaches the shoulders near the top; the skirts below fall into cool shade
    return n[2] > 0.62 - h * 0.25 ? top : n[2] < -0.55 || (n[2] < -0.2 && h < 0.3) ? under : n[2] < -0.15 ? [side[0], side[1] - 0.15] : [side[0], side[1] + (h > 0.6 ? 0.06 : 0)];
  });
  cull(k);
}
function birch(name, seed) {
  const k = leafy(name, seed, {
    trunk: [[0, 0, -0.35, 0.3], [0.05, 0, 0.7, 0.19], [0.3, 0.05, 3, 0.16], [0.15, 0.1, 5, 0.12]], bark: 'birch', roots: 3,
    boughs: [[[0.24, 0.02, 2.5, 0.1], [-0.7, 0.1, 4.2, 0.06]], [[0.29, 0, 2.9, 0.1], [1.05, -0.1, 4.3, 0.06]]],
    masses: [[0.15, 0.1, 5.8, 1.35, 1.25, 1.55, 6], [-0.8, 0.1, 4.65, 0.95, 0.9, 1.05, 6], [1.05, -0.1, 4.95, 0.95, 0.9, 1.15, 6], [0.2, -0.75, 4.5, 0.85, 0.8, 0.95, 5], [0.25, 0.85, 5.0, 0.9, 0.8, 1.05, 5], [0.4, 0, 7.45, 1.1, 1.05, 1.9, 6]],
    top: ['leafLight', 0.25], side: ['leafLight', -0.02], under: ['leaf', -0.12],
  });
  for (const [z, a, w] of [[1.1, -1.9, 0.3], [1.75, -0.7, 0.26], [2.4, -2.3, 0.28], [3.1, -1.2, 0.22], [2.0, 1.4, 0.3], [2.9, 2.2, 0.24]]) { // bark scars, just proud of the trunk
    const x = 0.05 + ((z - 0.7) / 2.3) * 0.25, r = 0.205 - (z - 0.7) * 0.012, e = 0.5, P = (b, h) => [x + Math.cos(b) * r, Math.sin(b) * r, h];
    k.face([P(a - e, z), P(a + e, z + 0.02), P(a, z + w * 0.45)], 'ink', 0.1);
  }
  return k;
}
/** A folded frond: a creased spine with swept-forward leaflets, visible from above and below. */
function frond(k, base, yaw, { length, width, rise, droop, n = 4, fold = 0.35, color = 'palm', lift = 0, twist = 0 }) {
  const c = Math.cos(yaw), s = Math.sin(yaw), P = (d, side, z) => [base[0] + c * d - s * side, base[1] + s * d + c * side, base[2] + z];
  const sp = t => P(length * (t - 0.12 * t * t), 0, rise * t - droop * t * t), w = t => width * Math.min(1, 0.55 + t * 1.4) * (t > 0.55 ? 1 - (t - 0.55) * 1.25 : 1);
  for (const q of [-1, 1]) for (let i = 0; i < n; i++) {
    const a = i / n, b = (i + 1) / n, m = Math.min(1.02, b + 0.45 / n), e = sp(m), wide = w((a + b) / 2) * (1 + (k.rand() - 0.5) * 0.2), o = [-s * q * wide, c * q * wide, -wide * (fold + twist * q)];
    const tri = [sp(a), add(e, o), sp(b)]; both(k, q > 0 ? [tri[0], tri[2], tri[1]] : tri, color, lift + (q > 0 ? 0.08 : -0.03) + a * 0.1);
  }
}
function palm(name, seed, { trunk, fronds, length, nuts = 3 }) {
  const k = new Kit(name, seed), pts = [], rad = [], N = trunk.length;
  trunk.forEach(([x, y, z, r], i) => { pts.push([x, y, z]); rad.push(r); if (i > 0 && i < N - 1) { pts.push([x, y, z + 0.05]); rad.push(r * 0.78); } }); // each ring of bark flares, then steps in
  limb(k, pts, rad, 5, 'trunk', { lift: (s, j) => (j % 2 ? 0.1 : -0.2) + (s % 2 ? 0.04 : 0) });
  const c = trunk[N - 1].slice(0, 3);
  for (let i = 0; i < fronds; i++) {
    const hi = i % 2, y = (i / fronds) * TAU + k.rand() * 0.35;
    frond(k, [c[0], c[1], c[2] + (hi ? 0.12 : -0.02)], y, { length: length * (hi ? 0.88 : 1.02) * (0.92 + k.rand() * 0.16), width: length * 0.29, rise: hi ? length * 0.62 : length * 0.3, droop: hi ? length * 0.72 : length * 0.86, lift: hi ? 0.08 : -0.03, fold: 0.42 });
  }
  for (let i = 0; i < nuts; i++) { const a = i * 2.2 + 3.6, p = [c[0] + Math.cos(a) * 0.36, c[1] + Math.sin(a) * 0.36, c[2] - 0.32]; mass(k, p, [0.3, 0.3, 0.34], { sides: 4, rows: 1, belly: 1, rough: 0 }).forEach((f, j) => { f.color = 'timber'; f.lift = j > 3 ? 0.12 : -0.1; }); }
  return k;
}

// ---------------------------------------------------------------- small plants
function bush(name, seed, flowers = false) {
  const k = new Kit(name, seed);
  const set = flowers ? [[0, 0, 0.45, 0.85, 0.75, 0.75, 6], [0.75, -0.15, 0.25, 0.55, 0.55, 0.55, 5], [-0.65, 0.1, 0.25, 0.6, 0.55, 0.5, 5]] : [[0.1, 0.05, 0.5, 0.8, 0.75, 0.95, 6], [-0.75, 0, 0.3, 0.7, 0.65, 0.65, 6], [0.8, -0.2, 0.2, 0.6, 0.55, 0.5, 5]];
  for (const [x, y, z, rx, ry, rz, s] of set) tint(k, mass(k, [x, y, z], [rx, ry, rz], { sides: s, rows: 3, rough: 0.1 }), n => (n[2] > 0.5 ? ['leafLight', 0.05] : n[2] < -0.1 ? ['leaf', -0.2] : ['leaf', 0]));
  cull(k, 0.02);
  if (flowers) {
    const spots = k.f.map(f => { // the largest circle that fits each facet, so no petal hangs over a crease
      const p = points(k, f), e = [len(sub(p[1], p[2])), len(sub(p[2], p[0])), len(sub(p[0], p[1]))], sum = e[0] + e[1] + e[2];
      return { n: normal(p), c: add(add(mul(p[0], e[0] / sum), mul(p[1], e[1] / sum)), mul(p[2], e[2] / sum)), r: len(cross(sub(p[1], p[0]), sub(p[2], p[0]))) / sum };
    }).filter(q => q.n[2] > -0.1 && q.c[2] > 0.25 && q.r > 0.11);
    const chosen = [spots[0]]; // spread them out: always take the spot furthest from the rest
    while (chosen.length < 12 && chosen.length < spots.length) chosen.push(spots.reduce((b, q) => { const d = Math.min(...chosen.map(c => len(sub(c.c, q.c)))) * (q.c[1] < 0.1 ? 1.15 : 1); return d > b.d ? { q, d } : b; }, { d: -1 }).q);
    chosen.forEach((q, i) => stud(k, q.c, q.n, Math.min(0.2, q.r * 0.97), i % 3 ? 'pink' : 'white', 5));
  }
  return k;
}
/** A little pyramid of petals sitting on a surface. */
function stud(k, c, n, r, color, sides = 4) {
  const u = unit(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n)), w = cross(n, u), spin = k.rand() * 3, o = add(c, mul(n, -0.015));
  const ring = Array.from({ length: sides }, (_, i) => { const a = (i / sides) * TAU + spin; return add(o, add(mul(u, Math.cos(a) * r), mul(w, Math.sin(a) * r))); }), top = add(o, mul(n, r * 0.55));
  ring.forEach((p, i) => k.face([p, ring[(i + 1) % sides], top], color, i % 2 ? 0.15 : 0));
}
function fern(name, seed) {
  const k = new Kit(name, seed);
  for (let i = 0; i < 8; i++) { const hi = i % 2; frond(k, [0, 0, 0.02], (i / 8) * TAU + k.rand() * 0.4, { length: hi ? 0.85 : 1.15, width: 0.3, rise: hi ? 2.0 : 1.55, droop: hi ? 1.35 : 1.4, n: 4, color: 'leaf', lift: hi ? 0.1 : -0.05, fold: 0.22 }); }
  return k;
}
function blade(k, a, d, { h, w, bend, color, lift = 0, kite = false }) {
  const c = Math.cos(a), s = Math.sin(a), P = (o, side, z) => [c * o - s * side, s * o + c * side, z];
  if (kite) { const q = [P(d, 0, -0.04), P(d + bend * 0.35, w * 0.6, h * 0.55), P(d + bend * 0.35, -w * 0.6, h * 0.55), P(d + bend, 0, h)]; both(k, [q[0], q[1], q[2]], color, lift - 0.12, lift - 0.2); both(k, [q[1], q[3], q[2]], color, lift + 0.12, lift - 0.02); }
  else both(k, [P(d, -w / 2, -0.04), P(d, w / 2, -0.04), P(d + bend, 0, h)], color, lift, lift - 0.08);
}
function grass(name, seed) {
  const k = new Kit(name, seed);
  for (let i = 0; i < 8; i++) { const kite = i < 3; blade(k, i * 2.4 + k.rand() * 0.5, 0.05 + k.rand() * 0.1, { h: kite ? 0.62 + i * 0.045 : 0.36 + k.rand() * 0.2, w: kite ? 0.21 : 0.17, bend: kite ? 0.2 + k.rand() * 0.1 : 0.22 + k.rand() * 0.14, color: i % 3 === 1 ? 'leafLight' : 'grass', kite }); }
  return k;
}
const stem = (k, a, b, w = 0.035) => both(k, [[a[0] - w, a[1], -0.04], [a[0] + w, a[1], -0.04], b], 'leaf', -0.05);
function flowers(name, seed, kind) {
  const k = new Kit(name, seed);
  if (kind === 'red') for (const [x, y, h, s] of [[0, 0.05, 0.66, 1.1], [0.27, -0.1, 0.46, 0.95], [-0.25, -0.08, 0.52, 1]]) { // tulips
    stem(k, [x * 0.5, y * 0.5], [x, y, h - 0.02]);
    k.at([x, y, h - 0.06], [y * 60, x * 60, x * 200], () => k.lathe([0, 0, 0], [[0, 0], [0.12 * s, 0.1 * s], [0.085 * s, 0.26 * s]], 4, 'red', { lift: (i, j) => (j === 2 ? (i % 2 ? 0.16 : 0.02) : -0.15) }));
  }
  if (kind === 'yellow') for (const [x, y, h, s] of [[0.03, 0.08, 0.64, 1.25], [0.28, -0.1, 0.42, 1], [-0.25, -0.06, 0.5, 1.1]]) { // daisies
    stem(k, [x * 0.6, y * 0.6], [x, y, h]);
    k.at([x, y, h], [28 + y * 30, x * 60, x * 90], () => {
      const R = 0.18 * s, c = k.vert([0, 0, -0.03]), r = Array.from({ length: 6 }, (_, i) => k.vert([Math.cos(i / 6 * TAU) * R, Math.sin(i / 6 * TAU) * R, i % 2 ? 0.07 : 0.02]));
      for (let i = 0; i < 6; i++) { k.poly([c, r[i], r[(i + 1) % 6]], 'yellow', i % 2 ? 0.25 : 0); k.poly([c, r[(i + 1) % 6], r[i]], 'gold', -0.1); }
      k.lathe([0, 0, -0.01], [[0.07 * s, 0], [0, 0.08]], 3, 'orange', { cap: false });
    });
  }
  if (kind === 'blue') for (const [x, y, h, s] of [[0, 0.05, 0.74, 1.1], [0.24, -0.08, 0.55, 0.9], [-0.22, -0.02, 0.6, 1], [0.03, -0.23, 0.44, 0.85]]) { // lupins
    stem(k, [x * 0.5, y * 0.5], [x * 0.9, y * 0.9, h * 0.6]);
    k.at([x * 0.85, y * 0.85, h * 0.36], [y * -40, x * 45, x * 300], () => k.lathe([0, 0, 0], [[0, 0], [0.105 * s, 0.09], [0, h * 0.62]], 4, i => (i % 2 ? 'blue' : 'purple'), { lift: (i, j) => (j === 2 ? 0.12 : -0.12) }));
  }
  for (const a of kind === 'red' ? [0.6, 3.5] : kind === 'yellow' ? [2.6, 5.4] : [0.9, 3, 5]) blade(k, a, 0.04, { h: 0.34, w: 0.16, bend: 0.26, color: 'leaf', lift: 0.05 });
  return k;
}
function mushroom(name, seed) {
  const k = new Kit(name, seed);
  const one = (x, y, h, r, n, lean, color, spots) => {
    let cap, eye;
    k.at([x, y, 0], lean, () => {
      const s = r * 0.3, a = k.f.length; eye = k.v[k.vert([0, 0, h - r * 0.75])];
      k.lathe([0, 0, 0], [[s * 1.35, -0.06], [s * 0.8, h * 0.45], [s * 0.9, h * 0.72]], n - 1, 'white', { cap: false, lift: (i, j) => (j === 1 ? -0.06 : 0) });
      k.lathe([0, 0, h - r * 0.95], [[0, r * 0.28], [r, 0], [r * 0.82, r * 0.5], [0, r * 0.95]], n, (i, j) => (j === 1 ? 'plasterPink' : color), { cap: false, wobble: 0.03, lift: (i, j) => (j === 3 ? 0.1 : j === 1 ? -0.12 : 0) });
      cap = k.f.slice(a).filter(f => f.color === color);
    });
    for (const [a, up, q] of spots) { // look outwards from inside the cap and stick the spot where the sight line leaves it
      const d = unit([Math.cos(a), Math.sin(a), up]);
      for (const f of cap) { const p = points(k, f), nn = normal(p), t = dot(sub(p[0], eye), nn) / dot(d, nn), hit = add(eye, mul(d, t)); if (t > 0 && p.every((c, i) => dot(cross(sub(p[(i + 1) % p.length], c), sub(hit, c)), nn) >= -1e-6)) { stud(k, hit, nn, r * q, 'white', 5); break; } }
    }
  };
  one(0, 0.05, 1.6, 0.66, 7, [3, -5, 0], 'red', [[-1.5, 0.95, 0.2], [-0.75, 0.12, 0.17], [-2.25, 0.02, 0.17], [1.6, 0.6, 0.19]]);
  one(0.62, -0.3, 0.88, 0.4, 6, [8, 12, 0], 'autumnRed', [[-1.5, 0.5, 0.22]]);
  one(-0.5, -0.35, 0.55, 0.28, 5, [8, -12, 0], 'red', []);
  return k;
}
function reeds(name, seed) {
  const k = new Kit(name, seed);
  for (let i = 0; i < 9; i++) blade(k, i * 2.4, 0.08 + k.rand() * 0.24, { h: 0.9 + k.rand() * 0.75, w: 0.13, bend: 0.12 + k.rand() * 0.25, color: i % 3 ? 'leaf' : 'leafLight', kite: i % 3 === 0 });
  for (const [x, y, h, lx] of [[0.05, 0, 2.05, 0.1], [-0.25, 0.1, 1.7, -0.14], [0.28, -0.12, 1.5, 0.16]]) {
    const top = [x + lx, y, h], p = t => lerp([x, y, -0.04], top, t); both(k, [add(p(0), [-0.03, 0, 0]), add(p(0), [0.03, 0, 0]), top], 'grass'); both(k, [add(p(0), [0, -0.03, 0]), add(p(0), [0, 0.03, 0]), top], 'grass');
    limb(k, [p(0.68), p(0.71), p(0.9), p(0.95)], [0, 0.07, 0.065, 0], 5, 'timber', { lift: s => (s % 2 ? 0.1 : 0) });
  }
  return k;
}

// ---------------------------------------------------------------- rock
const stone = (k, color = 'rock', dark = 'rockDark') => (n, c, tag) => (tag === 'edge' ? [color, 0.2] : n[2] > 0.72 ? [color, 0.14] : n[2] < -0.15 ? [dark, 0] : [color, [-0.1, 0, 0.05, -0.05][Math.floor(k.rand() * 4)]]);
function boulder(k, c, [sx, sy, sz], cuts, { bevel = 0.05, lean = 0.1, sink = 0.25, color, dark, spin = 0 } = {}) {
  const b = Cut.prism([[-sx / 2, -sy / 2], [sx / 2, -sy / 2], [sx / 2, sy / 2], [-sx / 2, sy / 2]], -sink, sz);
  for (let i = 0; i < cuts; i++) { const a = (i / cuts) * TAU + spin + (k.rand() - 0.5) * 0.7, e = i % 3 === 2 ? 0.75 + k.rand() * 0.35 : -0.08 + k.rand() * 0.45, n = [Math.cos(a) * Math.cos(e), Math.sin(a) * Math.cos(e), Math.sin(e)]; b.clip(n, b.reach(n) * (0.7 + k.rand() * 0.16)); }
  b.clip([lean, -lean * 1.4, 1], b.reach(unit([lean, -lean * 1.4, 1])) * 0.93, 'top'); b.chamfer(bevel, (p, q) => p[2] > -0.5 && q[2] > -0.5);
  b.faces.forEach(f => { f.pts = f.pts.map(p => add(p, c)); }); return b.emit(k, stone(k, color, dark));
}
/**
 * A crag carved from a few big interlocking wedges. Every wedge is split by the same family of slanting fractures, so
 * the lot reads as one broken face. wedges: { x: [x0, x1], y: front, z: [z0, z1], s: which way it splits (1 or -1),
 * tilt: slope of its ledge, under: true for an overhang }. warm picks the stone.
 */
function cliff(name, seed, { wedges, rubble, warm = false, turf = 99 }) {
  const k = new Kit(name, seed), J = q => (k.rand() - 0.5) * 2 * q, lawns = [];
  const body = warm ? 'rockWarm' : 'rock', cool = warm ? 'rockWarm' : 'rock', sunny = warm ? 'stoneWarm' : 'stoneDark';
  const paint = tone => (n, c, tag) => {
    if (n[2] < -0.25) return [body, -0.3];
    if (tag === 'edge') return [body, 0.17];
    if (n[2] > 0.66) return [sunny, warm ? -0.08 : 0.14];
    if (tag === 'scar') return [sunny, (warm ? -0.16 : 0.03) + tone]; // fresh breaks are paler
    return n[0] < -0.2 ? [body, 0.09 + tone] : n[0] > 0.35 ? [cool, -0.16 + tone] : [body, -0.03 + tone];
  };
  wedges.forEach(({ x: [a, b], y, z: [z0, z1], s, tilt = 0.25, under = false }, i) => {
    a -= i * 0.05; b += i * 0.05; const back = 4.5 - i * 0.07; // no two wedges share a side or a back
    const H = z1 - z0, zm = (z0 + z1) / 2, xm = (a + b) / 2 + J(0.5), q = 2 / Math.max(H, 8), W = b - a, lip = Math.max(-4.6, y - 1);
    const c = Cut.prism([[a, lip], [b, lip], [b, back], [a, back]], z0, z1 + 3);
    c.through([s * 0.62, -0.8, 1.9 * q], [xm, y, zm]); c.through([-s * 0.42, -0.9, -0.5 * q], [xm, y, zm]); // the prow runs slantwise up the face
    c.through([-s * tilt, -0.16, 1], [xm, y + 1.5, z1 - 0.5], 'top');
    if (under) { // a long visor of rock: one clean break beneath, one chipped end
      c.through([s * 0.3, -0.6, -0.75], [xm, y + 0.4, z0 + H * 0.35]); c.through([-s * 0.75, -0.7, 0.25], [s > 0 ? a + W * 0.12 : b - W * 0.12, y + 0.9, zm], 'scar');
    } else {
      c.through([s, -0.45, 0.75], [s > 0 ? b - W * 0.26 : a + W * 0.26, y + 1, z1 - H * 0.1], 'scar'); // the great shoulder fracture
      c.through([-s * 0.8, -1, 0.55], [s > 0 ? a + W * 0.16 : b - W * 0.16, y + 1.1, z1 - H * 0.3], 'scar'); c.through([-s * 0.9, -0.8, -0.1], [s > 0 ? a + W * 0.1 : b - W * 0.1, y + 1, z0 + H * 0.3]);
    }
    c.chamfer(0.17, (p, n) => Math.max(p[2], n[2]) > 0.3 && Math.min(p[1], n[1]) < -0.3 && Math.min(p[2], n[2]) > -0.2);
    if (z1 > turf) { const t = c.faces.filter(f => normal(f.pts)[2] > 0.8).sort((p, n) => n.pts.length - p.pts.length)[0]; if (t) lawns.push(t.pts); }
    c.emit(k, paint(J(0.05)));
  });
  for (const [p, size] of rubble) { const c = Cut.prism([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => [p[0] + x * size[0], p[1] + y * size[1]]), 0, size[2]); for (let i = 0; i < 5; i++) { const a = i * 1.256 + k.rand(), n = unit([Math.cos(a), Math.sin(a), 0.25 + k.rand() * 0.7]); c.through(n, add([p[0], p[1], size[2] * 0.55], mul(n, Math.min(size[0], size[1]) * 0.36)), i % 2 ? 'scar' : 'side'); } c.emit(k, paint(J(0.06))); }
  for (const pts of lawns) { // turf hangs over the brink in an uneven fringe
    const c = mean(pts), P = (q, z) => pts.map((p, i) => { const d = unit([p[0] - c[0], p[1] - c[1], 0]); return [p[0] + d[0] * q, p[1] + d[1] * q, p[2] + (typeof z === 'function' ? z(i) : z)]; });
    solid(k, () => loft(k, [P(-0.5, -0.12), P(0.42, i => -0.6 - (i % 2) * 0.8 - k.rand() * 0.3), P(0.36, 0.1), P(-0.45, 0.42)], (i, j) => [['dirtDark', 0], ['dirtDark', -0.1], ['leaf', i % 2 ? 0.04 : -0.06], ['leafLight', 0], ['grass', 0.04]][j], { top: true }));
  }
  k.f = k.f.filter(f => !points(k, f).every(p => p[2] < 0.02)); return cull(k);
}
/** A ridged, tapering mass: mountains upright, islands upside down. Returns its facets and an inside test. */
function crag(k, [cx, cy, z0], R, H, { ridges = 6, rows = 6, lean = [0, 0], power = 1.2, deep = 0.72, rough = 0.12, spin = 0, step = 0 }) {
  const n = ridges * 2, loops = [], base = Array.from({ length: n }, (_, i) => (i % 2 ? deep : 1.08) * (1 + (k.rand() - 0.5) * 2 * rough)), axis = t => [cx + lean[0] * t * t, cy + lean[1] * t * t];
  const prof = t => Math.max(0, (1 - t) ** power * (1 + step * Math.cos(t * rows * Math.PI)));
  for (let j = 0; j < rows; j++) {
    const t = j / rows, [x, y] = axis(t), blend = 1 - t * 0.6;
    loops.push(base.map((b, i) => { const a = (i / n) * TAU + spin + t * 0.35, q = R * prof(t) * (1 + (b - 1) * blend) * (1 + (k.rand() - 0.5) * rough); return [x + Math.cos(a) * q, y + Math.sin(a) * q, z0 + H * (t + (j ? (k.rand() - 0.5) * (0.6 / rows) + (i % 2 ? -0.025 : 0.025) : 0))]; }));
  }
  loops.push([[...axis(1), z0 + H]]); const a = k.f.length; loft(k, loops, () => ['rock', 0]);
  const inside = p => { const t = (p[2] - z0) / H; if (t < -0.01 || t > 0.95) return false; const [x, y] = axis(t); return Math.hypot(p[0] - x, p[1] - y) < R * prof(Math.max(0, t)) * deep * 0.82; };
  return { faces: k.f.slice(a), inside };
}
function spire(name, seed) {
  const k = new Kit(name, seed);
  const peaks = [
    crag(k, [2, 2, 0], 37, 90, { ridges: 6, rows: 13, lean: [9, -4], power: 1.12, deep: 0.74, rough: 0.12, step: 0.075 }),
    crag(k, [-19, -4, 0], 22, 57, { ridges: 5, rows: 9, lean: [-5, -2], power: 1.02, deep: 0.74, spin: 1, step: 0.08 }),
    crag(k, [22, -4, 0], 19, 40, { ridges: 5, rows: 7, lean: [5, 1], power: 1, deep: 0.74, spin: 2, step: 0.08 }),
    crag(k, [4, -19, 0], 18, 31, { ridges: 5, rows: 5, lean: [-3, -2], power: 0.95, spin: 0.4, step: 0.07 }),
    crag(k, [-7, 17, 0], 21, 48, { ridges: 5, rows: 7, lean: [-2, 3], power: 1.05, spin: 0.9, step: 0.07 }),
    crag(k, [-31, 5, 0], 11, 22, { ridges: 4, rows: 4, lean: [-2, 0], power: 0.95, spin: 2.2, step: 0.06 }),
  ];
  const gone = new Set(); peaks.forEach((p, i) => p.faces.forEach(f => { const ps = points(k, f); if (peaks.some((o, j) => j !== i && ps.every(o.inside))) gone.add(f); })); k.f = k.f.filter(f => !gone.has(f));
  tint(k, k.f, (n, c) => {
    const h = c[2] / 90, snowy = n[2] * 1.5 + h * 1.15 - n[0] * 0.28 + (k.rand() - 0.5) * 0.1;
    return h > 0.07 && snowy > 1.06 ? ['snow', 0] : h > 0.07 && snowy > 0.99 ? ['snowShade', 0] : ['rock', [-0.12, -0.04, 0.03][Math.floor(k.rand() * 3)]];
  });
  k.v = k.v.map(p => [p[0] * 0.87, p[1] * 0.9, p[2]]); return k;
}
function seaStack(name, seed) {
  const k = new Kit(name, seed), J = q => (k.rand() - 0.5) * 2 * q;
  const column = (cx, cy, beds, dip, lipR) => {
    let z = -1.5; const up = unit([-dip[0], -dip[1], 1]);
    beds.forEach(([h, r, color], i) => {
      const thin = h < 1.5, n = 7, sp = i * 0.12, loop = q => Array.from({ length: n }, (_, a) => { const t = ((a + J(0.16)) / n) * TAU + sp; return [cx + Math.cos(t) * r * q, cy + Math.sin(t) * r * q * 0.88]; });
      const c = Cut.prism(loop(i === 0 ? 1.12 : 1 + J(0.08)), z - 3, z + h + 3, loop(i === 0 ? 0.8 : 1 + J(0.1)));
      if (i) c.through(mul(up, -1), [cx, cy, z - 0.1], 'bottom'); else c.clip([0, 0, -1], 1.5, 'bottom'); c.through(up, [cx, cy, z + h], 'top');
      if (!thin) { for (let q = 0; q < 3; q++) { const a = q * 2.1 + sp + J(0.5), d = [Math.cos(a), Math.sin(a), 0.1 + k.rand() * 0.45]; c.through(d, [cx + Math.cos(a) * r * 0.88, cy + Math.sin(a) * r * 0.78, z + h * (0.5 + k.rand() * 0.35)]); } c.chamfer(0.13, (p, q) => Math.max(p[2], q[2]) > 0.5); }
      c.emit(k, stone(k, color, 'rockDark')); z += h; cx += J(0.15) + 0.08; cy += J(0.12);
    });
    const lip = Array.from({ length: 9 }, (_, a) => { const t = (a / 9) * TAU, r = lipR * (1 + J(0.1)); return [cx + Math.cos(t) * r, cy + Math.sin(t) * r * 0.9]; });
    const g = Cut.prism(lip, z - 3, z + 3, lip.map(p => [cx + (p[0] - cx) * 0.86, cy + (p[1] - cy) * 0.86])); g.through(up, [cx, cy, z + 0.65], 'top'); g.through(mul(up, -1), [cx, cy, z - 0.3], 'bottom'); g.chamfer(0.18, (p, q) => Math.max(p[2], q[2]) > 0.6);
    g.emit(k, (n, _, tag) => (n[2] > 0.72 ? ['grass', 0.05] : tag === 'edge' ? ['leafLight', 0.05] : n[2] < -0.2 ? ['dirtDark', 0] : ['leaf', -0.05])); return [cx, cy, z];
  };
  const [cx, cy, z] = column(0.6, 0.4, [[3.8, 5.9, 'rockDark'], [7.4, 4.5, 'rockWarm'], [0.5, 3.95, 'stoneWarm'], [6.6, 4.9, 'rockWarm'], [0.5, 4.15, 'stoneWarm'], [3.2, 4.9, 'rockWarm'], [0.5, 4.5, 'rockDark'], [6.6, 5.3, 'rockWarm']], [0.1, -0.06], 6.1);
  column(-4.6, -1.8, [[3.2, 3.8, 'rockDark'], [5.6, 2.8, 'rockWarm'], [0.5, 2.5, 'stoneWarm'], [4.4, 3.0, 'rockWarm']], [-0.12, -0.08], 2.9);
  boulder(k, [4.6, -3.2, -1.3], [4, 3.4, 3.4], 7, { bevel: 0.12, sink: 0.2, color: 'rockDark' }); k.f = k.f.filter(f => !points(k, f).every(p => p[2] < -1.4)); cull(k);
  const t = [cx - 0.8, cy, z + 0.2]; k.solids = [];
  limb(k, [[0, 0, 0], [-0.35, 0, 1.2], [-0.1, 0, 2.3], [0.5, 0, 3.1]].map(p => add(t, p)), [0.4, 0.24, 0.2, 0.12], 5, 'trunk');
  const start = k.f; k.f = []; canopy(k, [[0.6, 0, 3.7, 1.7, 1.4, 1.0, 6], [2.0, 0.1, 3.5, 1.1, 1.0, 0.7, 5], [-0.6, 0.1, 3.2, 0.9, 0.9, 0.65, 5]].map(([x, y, zz, ...r]) => [x + t[0], y + t[1], zz + t[2], ...r]), { top: ['leafLight', 0.05], side: ['leaf', 0], under: ['pine', -0.05] }); k.f = [...start, ...k.f];
  return k;
}
function crystal(name, seed) {
  const k = new Kit(name, seed);
  const shard = (x, y, h, r, rot) => k.at([x, y, -0.1], rot, () => { const a = k.f.length; k.lathe([0, 0, 0], [[r * 0.72, 0], [r, h * 0.7], [0, h]], 6, 'teal', { squash: 0.86 }); k.f = k.f.filter((f, i) => i < a || f.ids.length !== 6); k.f.slice(a).forEach((f, i) => { f.glow = true; const n = normal(points(k, f)); [f.color, f.lift] = n[2] > 0.3 ? ['ice', n[0] < 0 ? 0.35 : 0] : n[0] < -0.35 ? ['teal', 0.42] : n[0] < 0.35 ? ['teal', 0.05] : ['teal', -0.26]; }); });
  shard(0, 0.1, 3.1, 0.46, [2, 5, 10]); shard(0.62, -0.15, 2.1, 0.34, [8, 24, 40]); shard(-0.6, -0.05, 2.35, 0.36, [4, -20, 70]); shard(0.1, -0.62, 1.4, 0.27, [30, 4, 20]); shard(-0.3, 0.6, 1.6, 0.28, [-26, -10, 0]);
  shard(0.95, 0.35, 1.15, 0.22, [-14, 30, 0]); shard(-0.85, -0.5, 0.95, 0.2, [26, -26, 0]);
  boulder(k, [0.1, 0, 0], [1.9, 1.5, 0.42], 6, { bevel: 0.035, color: 'rockDark' });
  k.f = k.f.filter(f => !points(k, f).every(p => p[2] < 0.02)); return k;
}
function islet(name, seed, R, depth, { sides = 16, bushes, spikes, roots }) {
  const k = new Kit(name, seed), J = q => (k.rand() - 0.5) * 2 * q, rim = Array.from({ length: sides }, (_, i) => 1 + Math.sin(i * 2.1 + seed) * 0.045 + J(0.035)), lean = [R * 0.12, -R * 0.06];
  const loop = (q, z, { ridge = 0, jz = 0, jr = 0, off = 0 } = {}) => rim.map((r, i) => { const a = ((i + J(0.08) * (off ? 1 : 0)) / sides) * TAU, w = R * q * (1 + (r - 1)) * (1 + (i % 2 ? -ridge : ridge) + J(jr)); return [Math.cos(a) * w + lean[0] * off, Math.sin(a) * w + lean[1] * off, z + J(jz) + (i % 2 ? jz : -jz) * 0.6]; });
  const D = depth, rock = [[0, [[lean[0], lean[1], -D]]], [1, loop(0.12, -D * 0.86, { ridge: 0.18, jz: D * 0.02, jr: 0.15, off: 0.95 })], [1, loop(0.25, -D * 0.68, { ridge: 0.18, jz: D * 0.03, jr: 0.12, off: 0.7 })], [1, loop(0.44, -D * 0.49, { ridge: 0.15, jz: D * 0.03, jr: 0.1, off: 0.45 })], [1, loop(0.53, -D * 0.4, { ridge: 0.13, jz: D * 0.02, jr: 0.08, off: 0.3 })], [1, loop(0.79, -D * 0.23, { ridge: 0.1, jz: D * 0.02, jr: 0.06, off: 0.1 })], [1, loop(0.86, -D * 0.13, { ridge: 0.06, jz: D * 0.01, jr: 0.04 })]].map(x => x[1]);
  const lip = loop(1.0, -0.75, { jz: 0.28 }), dirt = loop(0.92, -0.9), edge = loop(0.985, -0.22), mid = loop(0.8, 0), core = loop(0.42, 0);
  loft(k, [...rock, dirt], (i, j) => (j === 7 ? ['dirtDark', i % 2 ? 0.05 : 0] : j === 6 ? ['rockWarm', i % 2 ? 0 : -0.08] : j === 4 ? ['rockDark', 0.04] : [j === 3 ? 'stoneDark' : 'rock', [-0.06, 0.03, 0.12][(i * 7 + j * 3) % 3]]));
  loft(k, [dirt, lip], () => ['dirtDark', -0.1]); loft(k, [lip, edge], i => ['leaf', i % 2 ? 0.05 : -0.05]); loft(k, [edge, mid], i => ['leafLight', i % 3 ? -0.04 : 0.02]);
  loft(k, [mid, core], i => ['grass', [0, 0.04, -0.03][(i * 5) % 3]]);
  const inner = core.filter((_, i) => i % 2 === 0), c = k.vert([R * 0.05, 0, 0]); // the middle: big calm facets
  inner.forEach((p, i) => { const q = inner[(i + 1) % inner.length]; k.poly([k.vert(p), k.vert(core[i * 2 + 1]), k.vert(q)], 'grass', 0.02); k.poly([k.vert(p), k.vert(q), c], 'grass', i % 2 ? 0.05 : 0.01); });
  for (const [a, q, r, h] of spikes) k.at([Math.cos(a) * R * q, Math.sin(a) * R * q, -D * 0.25], [180, 0, 0], () => { const s = crag(k, [0, 0, 0], r, h, { ridges: 3, rows: 3, power: 0.95, deep: 0.8, spin: a }); tint(k, s.faces, () => ['rock', [-0.12, 0, 0.05][Math.floor(k.rand() * 3)]]); });
  for (const [a, l] of roots) { const s = J(0.05), P = (q, da, z) => [Math.cos(a + da) * R * q, Math.sin(a + da) * R * q, z]; limb(k, [P(0.88, 0, -0.8), P(0.945, s * 0.4, -2), P(0.925, s, -2 - l * 0.5), P(0.95, s * 1.8, -2 - l)], [0.34, 0.27, 0.17, 0], 3, 'trunk', { lift: q => (q ? 0 : 0.12) }); }
  k.solids = []; const keep = k.f; k.f = [];
  for (const [a, s] of bushes) { const x = Math.cos(a) * R * 0.86, y = Math.sin(a) * R * 0.86, dx = -Math.sin(a) * s, dy = Math.cos(a) * s; for (const [o, q] of [[0, 1], [0.95, 0.68]]) tint(k, mass(k, [x + dx * o, y + dy * o, s * 0.32 * q], [s * q, s * q, s * 0.95 * q], { sides: 6, rows: 3 }), n => (n[2] > 0.5 ? ['leafLight', 0.05] : n[2] < -0.1 ? ['pine', 0] : ['leaf', 0])); }
  cull(k, 0.0); k.f = [...keep, ...k.f]; return k;
}

// ---------------------------------------------------------------- sky, wood and the gull
function cloud(name, seed, puffs) {
  const k = new Kit(name, seed);
  puffs.forEach(([x, y, z, rx, ry, rz, s = 8, rows = 3], i) => tint(k, mass(k, [x, y, z + rz * 0.4 - i * 0.13], [rx, ry, rz], { sides: s, rows, rough: 0.07, flat: -0.4 }), n => (n[2] < -0.5 ? ['snowShade', -0.04] : n[2] > 0.35 ? ['white', 0.1] : ['snow', 0])));
  cull(k);
  const all = k.f.flatMap(f => points(k, f)), c = [0, 1, 2].map(i => (Math.min(...all.map(p => p[i])) + Math.max(...all.map(p => p[i]))) / 2); k.v = k.v.map(p => sub(p, c)); return k;
}
function log(name, seed) {
  const k = new Kit(name, seed), n = 8, L = 3.4, xs = [-L / 2, -0.5, 0.6, L / 2], rs = [0.46, 0.4, 0.39, 0.36], rings = xs.map((x, j) => Array.from({ length: n }, (_, i) => { const a = (i / n) * TAU + 0.39, r = rs[j] * (1 + (k.rand() - 0.5) * 0.1); return [x + (k.rand() - 0.5) * (j % 3 ? 0.2 : 0.12), Math.cos(a) * r, 0.36 + (j === 1 ? 0.03 : 0) + Math.sin(a) * r]; }));
  for (let j = 1; j < 4; j++) for (let i = 0; i < n; i++) { const m = (i + 1) % n, moss = (i === 1 && j > 1) || (i === 2 && j < 3); k.face([rings[j - 1][i], rings[j - 1][m], rings[j][m], rings[j][i]], moss ? 'grass' : 'trunk', moss ? 0 : i % 2 ? -0.08 : 0.02); }
  for (const [j, d] of [[0, 1], [3, -1]]) { // sawn ends: pale wood dished inside a bark rim
    const c = mean(rings[j]), inner = rings[j].map(p => add(lerp(c, p, 0.8), [d * 0.05, 0, 0])), w = q => (d > 0 ? [...q].reverse() : q);
    for (let i = 0; i < n; i++) { const m = (i + 1) % n; k.face(w([rings[j][i], rings[j][m], inner[m], inner[i]]), 'timberDark', 0.08); k.face(w([inner[i], inner[m], add(c, [d * 0.05, 0, 0])]), 'plankLight', i % 2 ? 0.06 : -0.06); }
  }
  limb(k, [[0.55, -0.2, 0.5], [0.75, -0.62, 0.92]], [0.15, 0.1], 5, 'trunk', { cap: false }); { const p = [0.75, -0.62, 0.92]; k.rod(p, add(p, [0.02, -0.04, 0.04]), 0.1, 5, 'plankLight'); }
  for (const [x, s] of [[-0.9, 0.24], [-0.55, 0.17]]) k.at([x, -0.36, 0.48], [0, 0, 0], () => { const r = [[-s, 0.06, 0], [-s * 0.6, -s * 0.8, 0], [s * 0.6, -s * 0.8, 0], [s, 0.06, 0]]; k.face(r.map(p => [p[0], p[1], 0.05]), 'autumn', 0.15); for (let i = 0; i < 3; i++) k.face([[r[i][0] * 0.4, 0.06, -0.1], [r[i + 1][0] * 0.4, 0.06, -0.1], [r[i + 1][0], r[i + 1][1], 0.05], [r[i][0], r[i][1], 0.05]], 'plaster', -0.05); });
  k.f = k.f.filter(f => !points(k, f).every(p => p[2] < 0.03)); return k;
}
function stump(name, seed) {
  const k = new Kit(name, seed), n = 10, R = (q, z, root, slope = 0) => Array.from({ length: n }, (_, i) => { const a = (i / n) * TAU, r = q * (i % 2 ? 1 : 1 + root) * (1 + (k.rand() - 0.5) * 0.08); return [Math.cos(a) * r, Math.sin(a) * r, z + slope * Math.cos(a)]; });
  const a = R(0.62, -0.1, 0.75), b = R(0.5, 0.26, 0.16), c = R(0.44, 0.82, 0.03, 0.05), d = c.map(p => add(lerp([0, 0, p[2]], p, 0.82), [0, 0, 0.0])), e = d.map(p => [p[0] * 0.5, p[1] * 0.5, p[2] - 0.0]);
  loft(k, [a, b, c], (i, j) => ['trunk', (i % 2 ? -0.08 : 0.04)]); loft(k, [c, d], () => ['timberDark', 0.1]); loft(k, [d, e], () => ['plankLight', 0]); k.face(e, 'plank', 0);
  return k;
}
function gull(name, seed) {
  const k = new Kit(name, seed);
  limb(k, [[0, -0.46, 0.05], [0, -0.38, 0.06], [0, -0.27, 0.035], [0, -0.1, 0], [0, 0.12, 0.005], [0, 0.36, 0.035]], [0, 0.075, 0.062, 0.1, 0.08, 0], 6, 'white', { lift: 0 });
  k.at([0, -0.425, 0.045], [90, 0, 0], () => k.lathe([0, 0, 0], [[0.034, 0], [0.026, 0.07], [0, 0.13]], 4, (i, j) => (j === 2 ? 'orange' : 'yellow'), { cap: false }));
  for (const s of [-1, 1]) {
    stud(k, [s * 0.069, -0.352, 0.074], unit([s, -0.1, 0.35]), 0.022, 'ink', 3);
    const P = (x, y, z) => [s * x, y, z], two = (ps, top, bot, l = 0) => { const up = s > 0 ? ps : [...ps].reverse(); k.face(up, top, l); k.face([...up].reverse(), bot, 0); };
    const a = P(0.05, -0.17, 0.05), b = P(0.05, 0.11, 0.04), c = P(0.36, -0.23, 0.17), d = P(0.36, 0.05, 0.15), e = P(0.62, -0.14, 0.12), f = P(0.6, 0.05, 0.1), t = P(0.8, 0.08, 0.05);
    two([a, c, d, b], 'metal', 'white', 0.25); two([c, e, f, d], 'metal', 'white', 0.08); two([e, t, f], 'ink', 'ink');
  }
  both(k, [[-0.03, 0.26, 0.035], [0.03, 0.26, 0.035], [0.1, 0.46, 0.03], [-0.1, 0.46, 0.03]], 'white', 0.05); return k;
}

// ---------------------------------------------------------------- the lot
export default function (out) {
  studio(); const list = [];
  const put = (kit, at, o = {}) => { list.push(finish(kit, { out, at, ...o })); bpy.data.materials.get('Paint').use_backface_culling = true; };

  // Pines: a squat one, a classic one, and a tall wind-bent one with a bare lower trunk.
  put(pine('PineA', 3, { trunk: [[0, 0, -0.35, 0.5], [0.05, 0, 0.6, 0.3], [0.05, 0, 2.2, 0.22]], tiers: [[0.05, 0, 1.35, 2.35, 2.6, 8], [0.0, 0.05, 2.75, 1.9, 2.3, 7, 3, -3], [0.1, 0, 4.1, 1.4, 2.0, 6, 0, 4], [0.2, 0, 5.3, 0.88, 1.8, 5, 0, 6]] }), [-14, 0, 0]);
  put(pine('PineB', 11, { trunk: [[0, 0, -0.35, 0.52], [0.05, 0, 0.8, 0.31], [0.3, 0, 3, 0.24]], tiers: [[0.15, 0, 1.9, 2.5, 2.9, 8, 0, 4], [0.45, 0.1, 3.7, 2.1, 2.6, 7, -4, 3], [0.55, 0, 5.4, 1.7, 2.5, 6, 3, 2], [0.65, 0, 7.0, 1.2, 2.1, 5, 0, -3], [0.55, 0, 8.3, 0.7, 1.7, 5, 0, -7]] }), [-7, 0, 0]);
  put(pine('PineC', 23, { trunk: [[0, 0, -0.35, 0.58], [-0.1, 0, 1.2, 0.34], [-0.45, 0, 4, 0.28], [-0.3, 0, 7, 0.22]], tiers: [[-0.5, 0, 3.1, 1.95, 2.6, 6, 5, -7], [-0.4, 0, 5.1, 2.2, 2.7, 7, -3, 4], [-0.25, 0, 7.0, 1.8, 2.6, 6, 0, 6], [0.05, 0, 8.8, 1.45, 2.4, 6, 3, 5], [0.25, 0, 10.5, 1.05, 2.1, 5, 0, 6], [0.45, 0, 12, 0.62, 2.0, 5, 0, 9]] }), [0, 0, 0]);
  put(pine('PineSnowA', 6, { snow: true, trunk: [[0, 0, -0.35, 0.5], [0, 0, 0.6, 0.3], [0, 0, 2.2, 0.22]], tiers: [[0, 0, 1.35, 2.4, 2.5, 7], [0.05, 0, 3.0, 1.85, 2.3, 6, 3, 3], [0.1, 0, 4.6, 1.3, 2.0, 5, 0, -4], [0.02, 0, 5.8, 0.75, 1.7, 5, 0, -8]] }), [7, 0, 0]);
  put(pine('PineSnowB', 14, { snow: true, trunk: [[0, 0, -0.35, 0.55], [0, 0, 0.9, 0.32], [-0.2, 0, 3, 0.24]], tiers: [[-0.05, 0, 2.0, 2.4, 3.0, 6, 0, -4], [-0.3, 0, 4.2, 2.0, 2.8, 5, 4, -3], [-0.4, 0, 6.3, 1.5, 2.6, 5, -3, 3], [-0.25, 0, 8.2, 0.95, 2.3, 5, 0, 7]] }), [14, 0, 0]);

  // Broadleaf trees.
  const green = { top: ['leafLight', 0.06], side: ['leaf', 0], under: ['pine', -0.12] };
  put(leafy('OakA', 5, { ...green, trunk: [[0, 0, -0.35, 0.5], [0.08, 0, 0.7, 0.42], [-0.02, 0, 1.75, 0.38], [-0.9, 0.1, 3.7, 0.24]], boughs: [[[-0.02, -0.02, 1.5, 0.32], [1.25, -0.1, 3.8, 0.2]]],
    masses: [[0.1, 0, 5.5, 2.45, 2.3, 2.2, 7], [-2.05, 0.2, 4.65, 1.75, 1.65, 1.6, 6], [2.15, -0.2, 4.95, 1.7, 1.65, 1.6, 6], [0.2, -1.6, 4.35, 1.55, 1.4, 1.35, 6], [-0.1, 1.7, 4.8, 1.7, 1.4, 1.5, 5], [0.8, 0, 6.75, 1.5, 1.45, 1.35, 6], [-2.6, -0.7, 5.95, 0.6, 0.55, 0.55, 4, 1], [2.9, -0.9, 3.75, 0.6, 0.6, 0.5, 4, 2]] }), [180, 0, 0]);
  put(leafy('OakB', 9, { ...green, trunk: [[0, 0, -0.35, 0.54], [-0.1, 0, 0.9, 0.44], [0.1, 0, 2.1, 0.4], [1.1, 0, 4.3, 0.24]], boughs: [[[0.08, 0, 1.8, 0.33], [-1.2, 0.05, 4.3, 0.2]]],
    masses: [[-0.2, 0, 6.2, 2.5, 2.35, 2.35, 7], [-2.1, 0.1, 5.3, 1.65, 1.6, 1.6, 6], [2.05, -0.2, 5.6, 1.9, 1.75, 1.7, 6], [0.5, -1.7, 4.9, 1.6, 1.4, 1.4, 6], [0, 1.7, 5.4, 1.7, 1.4, 1.55, 5], [-0.85, 0.1, 7.8, 1.6, 1.5, 1.5, 6], [1.95, -0.5, 7.5, 0.65, 0.6, 0.6, 4, 1], [-2.7, -0.9, 4.2, 0.6, 0.55, 0.5, 4, 2]] }), [189, 0, 0]);
  put(leafy('AutumnA', 7, { top: ['gold', 0.02], side: ['autumn', 0], under: ['autumnRed', -0.12], trunk: [[0, 0, -0.35, 0.48], [0.1, 0, 0.8, 0.4], [0.3, 0, 1.9, 0.36], [1.1, 0, 4.0, 0.22]], boughs: [[[0.27, 0, 1.65, 0.3], [-0.95, 0.05, 3.9, 0.18]]],
    masses: [[0.1, 0, 5.75, 2.3, 2.15, 2.15, 7], [-1.95, 0.1, 4.9, 1.6, 1.55, 1.55, 6], [2.0, -0.1, 5.15, 1.7, 1.6, 1.55, 6], [-0.35, -1.55, 4.55, 1.5, 1.3, 1.3, 6], [0.3, 1.55, 5.0, 1.6, 1.3, 1.45, 5], [0.55, 0, 7.3, 1.45, 1.4, 1.4, 6], [-1.75, -0.4, 6.8, 0.6, 0.55, 0.55, 4, 1], [2.6, -0.9, 3.95, 0.55, 0.55, 0.5, 4, 2]] }), [198, 0, 0]);
  put(leafy('AutumnB', 12, { top: ['orange', 0.02], side: ['autumnRed', 0.02], under: ['autumnRed', -0.34], trunk: [[0, 0, -0.35, 0.5], [-0.12, 0, 1, 0.41], [-0.3, 0, 2.2, 0.37], [-1.0, 0, 4.3, 0.22]], boughs: [[[-0.28, 0, 1.95, 0.3], [0.95, -0.05, 4.4, 0.19]]],
    masses: [[0, 0, 6.6, 2.4, 2.25, 2.35, 7], [-1.95, 0.1, 5.4, 1.75, 1.65, 1.65, 6], [2.0, -0.2, 5.75, 1.8, 1.65, 1.65, 6], [0.15, -1.6, 5.1, 1.5, 1.35, 1.4, 6], [-0.1, 1.55, 5.6, 1.6, 1.35, 1.5, 5], [-0.45, 0, 8.5, 1.7, 1.6, 1.6, 6], [1.85, -0.3, 7.75, 0.65, 0.6, 0.65, 4, 1], [-2.6, -0.8, 4.4, 0.55, 0.5, 0.5, 4, 2]] }), [207, 0, 0]);
  put(leafy('AutumnC', 19, { top: ['yellow', 0.18], side: ['yellow', -0.03], under: ['autumn', -0.06], trunk: [[0, 0, -0.35, 0.46], [0.1, 0, 0.6, 0.39], [0, 0, 1.55, 0.35], [-1.0, 0, 3.4, 0.21]], boughs: [[[0, 0, 1.3, 0.3], [1.15, 0, 3.5, 0.18]]],
    masses: [[-0.3, 0, 4.95, 2.25, 2.1, 2.0, 7], [-2.15, 0.1, 4.2, 1.6, 1.5, 1.45, 6], [1.85, 0, 4.5, 1.7, 1.6, 1.5, 6], [0.4, -1.55, 3.95, 1.5, 1.3, 1.25, 6], [-0.2, 1.55, 4.3, 1.6, 1.3, 1.4, 5], [0.65, 0.1, 6.25, 1.45, 1.4, 1.35, 6], [-1.9, -0.5, 5.85, 0.55, 0.55, 0.5, 4, 1], [2.8, -0.7, 3.4, 0.55, 0.5, 0.5, 4, 1]] }), [216, 0, 0]);
  put(leafy('Blossom', 4, { top: ['blossom', 0.4], side: ['blossom', 0.04], under: ['pink', -0.14], trunk: [[0, 0, -0.35, 0.4], [0.18, 0, 0.55, 0.33], [0, 0, 1.4, 0.3], [-1.05, 0.05, 3.1, 0.17]], boughs: [[[0.02, 0, 1.2, 0.26], [1.15, -0.05, 3.2, 0.15]]],
    masses: [[0, 0, 4.35, 1.95, 1.8, 1.6, 7], [-1.7, 0.1, 3.85, 1.45, 1.35, 1.25, 6], [1.75, -0.1, 4.05, 1.4, 1.35, 1.25, 6], [0.2, -1.35, 3.55, 1.25, 1.1, 1.05, 6], [-0.1, 1.35, 3.8, 1.35, 1.1, 1.15, 5], [-0.5, 0.1, 5.3, 1.25, 1.2, 1.2, 6], [1.4, -0.4, 5.35, 0.48, 0.45, 0.45, 4, 1], [-2.4, -0.7, 3.1, 0.48, 0.45, 0.42, 4, 2]] }), [225, 0, 0]);
  put(birch('Birch', 8), [232, 0, 0]);

  put(palm('PalmA', 3, { trunk: [[0, 0, -0.3, 0.42], [0.25, 0, 1, 0.3], [0.75, 0, 2.6, 0.26], [1.35, 0, 4.2, 0.24], [2.1, 0, 5.7, 0.22], [2.95, 0, 7, 0.2]], fronds: 9, length: 3.2 }), [360, 0, 0]);
  put(palm('PalmB', 8, { trunk: [[0, 0, -0.3, 0.46], [-0.4, 0, 1.3, 0.31], [-0.75, 0, 3.3, 0.27], [-0.8, 0, 5.4, 0.25], [-0.45, 0, 7.6, 0.23], [0.3, 0, 9.7, 0.2]], fronds: 9, length: 3.5 }), [370, 0, 0]);

  // Small things.
  let x = 520; const small = (kit, w, o) => { x += w; put(kit, [x, 0, 0], o); x += w; };
  small(bush('Bush', 4), 1.7); small(bush('BushFlower', 6, true), 1.6); small(fern('Fern', 5), 1.2); small(grass('Grass', 2), 0.6);
  small(flowers('FlowersRed', 3, 'red'), 0.55, { ao: 0.3 }); small(flowers('FlowersYellow', 3, 'yellow'), 0.55, { ao: 0.3 }); small(flowers('FlowersBlue', 3, 'blue'), 0.55, { ao: 0.3 }); small(mushroom('Mushroom', 7), 1.2); small(reeds('Reeds', 9), 0.9);
  small(log('Log', 5), 2.1); small(stump('Stump', 6), 1.1);

  // Rocks and crags.
  { const k = new Kit('RockA', 21); boulder(k, [0, 0, 0], [1.6, 1.4, 1.15], 8, { bevel: 0.045 }); k.f = k.f.filter(f => !points(k, f).every(p => p[2] < -0.2)); put(k, [660, 0, 0], { drift: 0.02 }); }
  { const k = new Kit('RockB', 34); boulder(k, [0, 0, 0], [3.4, 2.7, 2.5], 9, { bevel: 0.07, lean: 0.25 }); k.f = k.f.filter(f => !points(k, f).every(p => p[2] < -0.2)); put(cull(k), [664, 0, 0], { drift: 0.02 }); }
  { const k = new Kit('RockC', 47); boulder(k, [0.8, 0.3, 0], [4.6, 4, 4.8], 10, { bevel: 0.12, lean: 0.3 }); boulder(k, [-1.7, 0.2, 0], [3.2, 3.4, 2.9], 6, { bevel: 0.1, lean: -0.15 }); boulder(k, [1.4, -2.1, 0], [2.2, 1.8, 1.4], 5, { bevel: 0.07 }); k.f = k.f.filter(f => !points(k, f).every(p => p[2] < -0.2)); put(cull(k), [671, 0, 0], { drift: 0.02 }); }
  put(cliff('CliffA', 5, { turf: 19, wedges: [
    { x: [-7, 1.6], y: -2.3, z: [0, 21.6], s: 1, tilt: 0.1 }, { x: [-0.8, 7], y: -1.7, z: [0, 20.6], s: -1, tilt: 0.12 }, { x: [-2.2, 5.4], y: -4.0, z: [0, 10.6], s: -1, tilt: 0.3 },
    { x: [-7, 2.2], y: -3.4, z: [12.6, 17.2], s: 1, tilt: 0.22, under: true }, { x: [-7, -1.6], y: -3.6, z: [0, 6.2], s: 1, tilt: 0.3 }, { x: [1.4, 7], y: -2.9, z: [0, 14.6], s: 1, tilt: 0.3 }],
    rubble: [[[-1.9, -3.7, 0], [2.4, 1.8, 2.0]], [[4.9, -3.6, 0], [2.0, 1.7, 1.5]], [[0.3, -4.2, 0], [1.2, 1.0, 0.8]]] }), [720, 0, 0], { drift: 0.02 });
  put(cliff('CliffB', 17, { warm: true, wedges: [
    { x: [-3.4, 6.2], y: -1.9, z: [0, 22.4], s: -1, tilt: 0.42 }, { x: [-7, 0.8], y: -1.8, z: [0, 16.4], s: 1, tilt: 0.35 }, { x: [-5.6, 3.0], y: -3.9, z: [0, 8.4], s: 1, tilt: 0.3 },
    { x: [2.2, 7], y: -3.2, z: [0, 12.8], s: 1, tilt: 0.45 }, { x: [-7, 1.6], y: -3.1, z: [9.8, 13.8], s: -1, tilt: 0.24, under: true }, { x: [-0.6, 5.6], y: -2.9, z: [0, 17.8], s: 1, tilt: 0.5 }, { x: [3.4, 7], y: -4.0, z: [0, 4.8], s: -1, tilt: 0.35 }],
    rubble: [[[-5.6, -3.4, 0], [2.6, 2.0, 2.3]], [[2.6, -4.1, 0], [1.7, 1.3, 1.3]], [[-3.6, -4.2, 0], [1.1, 1.0, 0.8]]] }), [742, 0, 0], { drift: 0.02 });
  put(cliff('CliffC', 29, { wedges: [
    { x: [-7, 0.6], y: -2.4, z: [0, 22.2], s: -1, tilt: 0.4 }, { x: [-0.4, 7], y: -1.5, z: [0, 17.6], s: 1, tilt: 0.35 }, { x: [-3.4, 3.4], y: -3.0, z: [0, 13.4], s: 1, tilt: 0.4 },
    { x: [-7, -0.6], y: -3.9, z: [0, 8.6], s: -1, tilt: 0.3 }, { x: [-0.2, 7], y: -3.4, z: [9.4, 13.2], s: 1, tilt: 0.24, under: true }, { x: [1.0, 7], y: -3.8, z: [0, 6.2], s: 1, tilt: 0.3 }, { x: [-7, -2.2], y: -3.1, z: [0, 16.8], s: 1, tilt: 0.45 }],
    rubble: [[[0.4, -3.7, 0], [2.5, 1.8, 2.2]], [[-6, -3.7, 0], [1.8, 1.5, 1.4]], [[2.6, -4.2, 0], [1.2, 1.0, 0.8]]] }), [764, 0, 0], { drift: 0.02 });
  put(crystal('Crystal', 3), [678, 0, 0]);
  put(spire('SpireSnow', 41), [-250, 0, 0], { drift: 0.035 });
  put(seaStack('SeaStack', 13), [-420, 0, 1.5], { drift: 0.02 });
  put(islet('IsletA', 3, 10, 17, { bushes: [[0.5, 1.1], [2.3, 0.9], [4.1, 1.2]], spikes: [[1.2, 0.5, 2.3, 7], [3.4, 0.52, 2.1, 6], [5.1, 0.5, 2.4, 8]], roots: [[0.4, 4], [1.5, 3], [2.7, 4.5], [3.9, 3.4], [4.6, 5], [5.7, 3.6]] }), [-520, 0, 60], { ground: false, drift: 0.03, ao: 0.48 });
  put(islet('IsletB', 8, 17, 25, { sides: 20, bushes: [[0.2, 1.5], [1.4, 1.1], [2.9, 1.6], [4.4, 1.2], [5.2, 1.0]], spikes: [[0.8, 0.5, 3.7, 11], [2.4, 0.53, 3.3, 9], [4.0, 0.5, 4.0, 12], [5.3, 0.53, 3.2, 8]], roots: [[0.3, 5], [1.1, 4], [2.1, 6], [3.2, 4.4], [4.1, 6.5], [4.8, 5], [5.8, 4]] }), [-565, 0, 60], { ground: false, drift: 0.03, ao: 0.48 });
  put(cloud('CloudA', 3, [[0, 0, 0, 6, 4.6, 5.2], [-5.4, 0.4, 0, 3.8, 3.4, 3.2, 7], [5.2, -0.4, 0, 4, 3.6, 3.6, 7], [1.5, -2.8, 0, 3.6, 3, 2.6, 7]]), [-700, 0, 60], { ground: false });
  put(cloud('CloudB', 9, [[-3, 0, 0, 7.6, 6, 7], [5, 0.6, 0, 6.6, 5.6, 5.4], [-10, 0.3, 0, 5, 4.6, 4], [11, -0.2, 0, 4.4, 4, 3.2, 7], [1, -4, 0, 5, 4, 3.4, 7]]), [-735, 0, 60], { ground: false });
  put(cloud('CloudC', 15, [[2, 0.5, 0, 9.4, 7.6, 8.6, 9], [-8, 0, 0, 7.8, 6.6, 6, 8], [11, 0, 0, 7, 6, 5.6], [-15.6, 0.6, 0, 5, 4.6, 3.4, 7], [17, 0.4, 0, 4.2, 3.8, 2.8, 7], [-2, -5.4, 0, 6.2, 5, 4, 7], [7.6, -4.6, 0, 5, 4.4, 3.4, 7]]), [-785, 0, 60], { ground: false });
  put(gull('Gull', 2), [-650, 0, 60], { ground: false });
  return list;
}
export const tile = 900;
export const views = [
  { label: 'Pines', location: [2, -38, 6], target: [0, 0, 6.3], lens: 38 },
  { label: 'Broadleaf', location: [206, -60, 1.7], target: [206, 0, 5], lens: 36 },
  { label: 'Palms', location: [366, -28, 3], target: [366, 0, 6], lens: 38 },
  { label: 'Small plants', location: [527, -9, 3], target: [527.6, 0, 0.6], lens: 28 },
  { label: 'Mushroom, reeds, log, stump', location: [539, -10, 2.6], target: [539, 0, 0.7], lens: 38 },
  { label: 'Rocks and crystal', location: [668, -20, 5], target: [668.5, 0, 1.8], lens: 38 },
  { label: 'Cliffs', location: [738, -62, 14], target: [742, 0, 10.5], lens: 36 },
  { label: 'Spire', location: [-280, -190, 30], target: [-250, 0, 42], lens: 42 },
  { label: 'Sea stack', location: [-440, -56, 20], target: [-420, 0, 17], lens: 32 },
  { label: 'Islets', location: [-546, -75, 66], target: [-548, 0, 52], lens: 34 },
  { label: 'Clouds', location: [-745, -85, 48], target: [-747, 0, 60], lens: 26 },
  { label: 'Gull', location: [-651.2, -2.4, 60.7], target: [-650, 0, 60], lens: 50 },
];
