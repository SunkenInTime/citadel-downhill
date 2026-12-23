// The snowy summit citadel: the keep, its gatehouse, walls and towers, and the things standing about in its yard.
import bpy from 'bpy';
import { Kit, finish, studio, vec, rng } from '../lib/kit.js';
const { add, sub, mul, unit } = vec, RAD = Math.PI / 180, lerp = (a, b, t) => a + (b - a) * t, mixp = (a, b, t) => a.map((x, i) => lerp(x, b[i], t));

// ---------------------------------------------------------------- shapes

/**
 * Spin an outline of [radius, height, colour, lift] round Z; each entry colours the band leading up to it.
 * Facet 0 faces -Y. `ch` cuts that share off every corner as a narrow, lighter facet. Returns the rings.
 */
function spin(k, outline, sides, { ch = 0, bend = [0, 0], edge = 0.14, cap = false, tone = 0.035 } = {}) {
  const half = Math.PI / sides, z0 = outline[0][1], zr = outline[outline.length - 1][1] - z0 || 1, angles = [];
  for (let i = 0; i < sides; i++) { const m = -Math.PI / 2 + i * 2 * half; if (ch) angles.push(m - half * (1 - ch), m + half * (1 - ch)); else angles.push(m - half); }
  const n = angles.length, pts = outline.map(([r, z]) => { const b = Math.max(0, (z - z0) / zr) ** 2; return angles.map(a => [Math.cos(a) * r + bend[0] * b, Math.sin(a) * r + bend[1] * b, z]); });
  const ids = pts.map((ring, j) => (outline[j][0] < 1e-3 ? [k.vert(ring[0])] : ring.map(p => k.vert(p))));
  const drift = angles.map(() => (k.rand() - 0.5) * 2 * tone);
  for (let j = 1; j < ids.length; j++) for (let i = 0; i < n; i++) {
    const e = (i + 1) % n, a = ids[j - 1], b = ids[j], lift = (outline[j][3] ?? 0) + drift[i] + (ch && i % 2 ? edge : 0), c = outline[j][2];
    if (b.length === 1) k.poly([a[i], a[e], b[0]], c, lift); else if (a.length === 1) k.poly([a[0], b[e], b[i]], c, lift); else k.poly([a[i], a[e], b[e], b[i]], c, lift);
  }
  if (cap) k.poly(ids[ids.length - 1], outline[outline.length - 1][2]);
  return pts;
}
/** Walls through a stack of plan outlines (counter-clockwise from above): [{ p, z, c, lift }]. Odd edges are lighter when `ch`. */
function loft(k, rings, { cap = null, ch = false, edge = 0.14 } = {}) {
  const ids = rings.map(r => r.p.map(([x, y]) => k.vert([x, y, r.z]))), n = rings[0].p.length;
  for (let j = 1; j < ids.length; j++) for (let i = 0; i < n; i++) { const e = (i + 1) % n; k.poly([ids[j - 1][i], ids[j - 1][e], ids[j][e], ids[j][i]], rings[j].c, (rings[j].lift ?? 0) + (ch && i % 2 ? edge : 0)); }
  if (cap) k.poly(ids[ids.length - 1], cap);
}
/** A rectangle with cut corners; odd edges are the cuts. */
const rect = (cx, cy, w, d, c = 0.5) => { const x = w / 2, y = d / 2; return [[-x + c, -y], [x - c, -y], [x, -y + c], [x, y - c], [x - c, y], [-x + c, y], [-x, y - c], [-x, -y + c]].map(p => [p[0] + cx, p[1] + cy]); };
const grow = (p, s) => p.map(([x, y]) => [x * s, y * s]);
/** A cheap block with a chamfered top and no bottom. `at` is the middle of its foot. */
function block(k, at, [w, d, h], color, { top = color, b = Math.min(w, d, h) * 0.18, taper = 1, rot, edge = 0.14, under = false } = {}) {
  k.at(at, rot, () => {
    const r = (s, z) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => k.vert([x * (w / 2 * (z ? taper : 1) - s), y * (d / 2 * (z ? taper : 1) - s), z]));
    const a = r(0, 0), m = r(0, h - b), t = r(b, h);
    for (let i = 0; i < 4; i++) { const e = (i + 1) % 4; k.poly([a[i], a[e], m[e], m[i]], color); if (b) k.poly([m[i], m[e], t[e], t[i]], top, top === color ? edge : 0); }
    k.poly(t, top); if (under) k.poly([...a].reverse(), color, -0.1);
  });
}
/** A raised sheet over a grid of points: rows run up, columns run right, seen from outside. Skirts close its edges. */
function slab(k, rows, off, color, { edge = color, edgeLift = 0, back = null, skip = '', lift = 0 } = {}) {
  const o = typeof off === 'function' ? off : () => off, J = rows.length - 1, I = rows[0].length - 1;
  const lo = rows.map(r => r.map(p => k.vert(p))), hi = rows.map((r, j) => r.map((p, i) => k.vert(add(p, o(p, j, i)))));
  const l = typeof lift === 'function' ? lift : () => lift;
  for (let j = 0; j < J; j++) for (let i = 0; i < I; i++) { k.poly([hi[j][i], hi[j][i + 1], hi[j + 1][i + 1], hi[j + 1][i]], color, l(j, i)); if (back) k.poly([lo[j][i], lo[j + 1][i], lo[j + 1][i + 1], lo[j][i + 1]], back, back === color ? l(j, i) : -0.12); }
  for (let i = 0; i < I; i++) { if (!skip.includes('b')) k.poly([lo[0][i], lo[0][i + 1], hi[0][i + 1], hi[0][i]], edge, edgeLift); if (!skip.includes('t')) k.poly([lo[J][i + 1], lo[J][i], hi[J][i], hi[J][i + 1]], edge, edgeLift); }
  for (let j = 0; j < J; j++) { if (!skip.includes('l')) k.poly([lo[j + 1][0], lo[j][0], hi[j][0], hi[j + 1][0]], edge, edgeLift); if (!skip.includes('r')) k.poly([lo[j][I], lo[j + 1][I], hi[j + 1][I], hi[j][I]], edge, edgeLift); }
}
const glowing = (k, fn) => { const n = k.f.length; fn(); for (const f of k.f.slice(n)) f.glow = true; };

// ---------------------------------------------------------------- masonry

/** An opening's outline, left foot over the top to right foot. */
function archPts(hw, spring, apex, n = 3, z0 = 0, point = 0) {
  const side = Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI / 2, x = Math.cos(a); return [-hw * x, spring + (apex - spring) * lerp(Math.sin(a), 1 - x, point)]; });
  return [[-hw, z0], ...side, [0, apex], ...side.map(([x, z]) => [-x, z]).reverse(), [hw, z0]];
}
/** A wall facing -Y at y = yf with an opening through to y = yb. */
function archWall(k, x0, x1, z0, z1, pts, yf, yb, color, { soffit = 'stoneWarm', reveal = true } = {}) {
  const P = (x, z, y = yf) => [x, y, z], n = pts.length, L = pts[0][0], R = pts[n - 1][0], s = pts[1][1];
  for (const [a, b] of [[x0, L], [R, x1]]) { k.face([P(a, z0), P(b, z0), P(b, s), P(a, s)], color, 0.12); k.face([P(a, s), P(b, s), P(b, z1), P(a, z1)], color, 0.12); }
  for (let i = 1; i < n - 2; i++) k.face([P(...pts[i]), P(...pts[i + 1]), P(pts[i + 1][0], z1), P(pts[i][0], z1)], color, 0.12);
  if (reveal) for (let i = 0; i < n - 1; i++) k.face([P(...pts[i]), P(...pts[i], yb), P(...pts[i + 1], yb), P(...pts[i + 1])], soffit, -0.08);
}
/** Big wedge stones round an opening, standing proud of the wall. */
function archRing(k, pts, w, yf, yb, color, { key = null, alt = 0.1 } = {}) {
  const n = pts.length, s = pts[1][1], top = pts.reduce((m, p) => Math.max(m, p[1]), 0), outer = pts.map(([x, z], i) => { if (i === 0 || i === n - 1) return [x + Math.sign(x) * w, z]; const d = unit([x, (z - s) + (top - s) * 0.25, 0]); return i === 1 || i === n - 2 ? [x + Math.sign(x) * w, z] : [x + d[0] * w, z + Math.max(0.3, d[1]) * w]; });
  const P = ([x, z], y) => [x, y, z];
  for (let i = 0; i < n - 1; i++) {
    const l = i % 2 ? alt : 0;
    k.face([P(outer[i], yf), P(pts[i], yf), P(pts[i + 1], yf), P(outer[i + 1], yf)], color, l);
    k.face([P(outer[i], yb), P(outer[i], yf), P(outer[i + 1], yf), P(outer[i + 1], yb)], color, l + 0.08);
    k.face([P(pts[i], yf), P(pts[i], yb), P(pts[i + 1], yb), P(pts[i + 1], yf)], color, l - 0.06);
  }
  if (key) { const h = w * 1.7; k.at([0, yf + 0.1, top - w * 0.25], null, () => { const a = [[-w * 0.4, 0], [w * 0.4, 0], [w * 0.62, h], [-w * 0.62, h]], d = -0.1 - w * 0.35; k.face(a.map(p => P(p, d)), key, 0.1); for (let i = 0; i < 4; i++) { const e = (i + 1) % 4; k.face([P(a[i], 0.05), P(a[e], 0.05), P(a[e], d), P(a[i], d)], key); } }); }
}
/** A tall pointed window with lit panes. Local: wall is the plane y = 0, sill centre at the origin, facing -Y. */
function win(k, w, h, { f = w * 0.2, frame = 'stoneWarm', panes = 1, sill = true, snow = false, lit = 'yellow' } = {}) {
  const s = h - w * 0.8, x = w / 2, P = (a, y) => a.map(([p, q]) => [p, y, q]);
  const inner = [[-x, 0], [x, 0], [x, s], [w * 0.27, s + w * 0.5], [0, h], [-w * 0.27, s + w * 0.5], [-x, s]], outer = [[-x - f, 0], [x + f, 0], [x + f, s + f * 0.2], [w * 0.27 + f, s + w * 0.5 + f * 0.6], [0, h + f * 1.5], [-w * 0.27 - f, s + w * 0.5 + f * 0.6], [-x - f, s + f * 0.2]], d = -Math.max(0.12, f * 0.7);
  k.face(P(inner, -0.04), 'timberDark', -0.35);
  if (frame) for (let i = 1; i < 7; i++) { const e = (i + 1) % 7; const q = (a, y) => [a[0], y, a[1]]; k.face([q(inner[i], d), q(outer[i], d), q(outer[e], d), q(inner[e], d)], frame, 0.1); k.face([q(outer[i], 0.05), q(outer[e], 0.05), q(outer[e], d), q(outer[i], d)], frame); }
  const g = w * 0.07, m = w * 0.055, top = s + w * 0.3, cuts = Array.from({ length: panes + 1 }, (_, i) => lerp(g, s, i / panes));
  glowing(k, () => {
    for (let i = 0; i < panes; i++) for (const q of [-1, 1]) { const a = q < 0 ? [-x + g, -m] : [m, x - g]; k.face(P([[a[0], cuts[i] + (i ? m : 0)], [a[1], cuts[i] + (i ? m : 0)], [a[1], cuts[i + 1] - m], [a[0], cuts[i + 1] - m]], -0.08), i ? lit : 'gold', 0.12 + i * 0.12); }
    for (const q of [-1, 1]) { const a = [[m, s + m], [x - g, s + m], [w * 0.22, s + w * 0.44], [m, h - g * 2.4]]; k.face(P(q > 0 ? a : a.map(p => [-p[0], p[1]]).reverse(), -0.08), lit, 0.35); }
  });
  if (sill) block(k, [0, d * 0.75, -w * 0.2], [w + f * 3, -d * 2.4, w * 0.22], frame ?? 'stoneWarm', { top: snow ? 'snow' : frame ?? 'stoneWarm', under: true });
}
/** The same window for walls seen from a distance: a proud stone surround with the lit panes on its face. */
function lite(k, w, h, { snow = false, f = w * 0.24, d = 0.2 } = {}) {
  const s = h - w * 0.75, x = w / 2, out = [[-x - f, -f * 1.2], [x + f, -f * 1.2], [x + f, s], [0, h + f * 1.5], [-x - f, s]], P = (a, y) => a.map(([p, q]) => [p, y, q]);
  k.face(P(out, -d), 'stoneWarm', 0.1); for (let i = 1; i < 5; i++) { const e = (i + 1) % 5; k.face([...P([out[i], out[e]], 0.05), ...P([out[e], out[i]], -d)], i > 1 && i < 4 && snow ? 'snow' : 'stoneWarm', i ? 0.05 : -0.2); }
  k.face(P([[-x, 0], [x, 0], [x, s], [0, h], [-x, s]], -d - 0.035), 'timberDark', -0.35);
  const m = w * 0.05, g = w * 0.1; glowing(k, () => { for (const q of [-1, 1]) { const a = [[m, g], [x - g, g], [x - g, s], [m, h - g * 2.2]]; k.face(P(q > 0 ? a : a.map(p => [-p[0], p[1]]).reverse(), -d - 0.07), 'yellow', q > 0 ? 0.1 : 0.22); } });
}
/** A few proud stones so big walls have something to say up close. */
function brick(k, w, h, color, lift = 0, d = 0.12) {
  const P = (x, z, y) => [x, y, z], a = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], b = a.map(([x, z]) => [x - Math.sign(x) * d, z - Math.sign(z) * d]);
  k.face(b.map(p => P(...p, -d)), color, lift); for (let i = 0; i < 4; i++) { const e = (i + 1) % 4; k.face([P(...a[i], 0.02), P(...a[e], 0.02), P(...b[e], -d), P(...b[i], -d)], color, lift + (i === 2 ? 0.2 : -0.04)); }
}
/** Merlons along the line a to b (left to right seen from outside), snow on top. */
function crenels(k, a, b, z, n, [w, d, h], { color = 'plaster', top = 'snow', inset = 0.5, plain = false } = {}) {
  const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]) / RAD;
  for (let i = 0; i < n; i++) { const t = (i + inset) / (n - 1 + inset * 2); k.at([lerp(a[0], b[0], t), lerp(a[1], b[1], t), z], [0, 0, yaw], () => block(k, [0, d / 2, 0], [w, d, h], color, { top, b: plain ? 0 : h * 0.2 })); }
}
/** A stepped, snow-shouldered buttress. Stands in front of the plane y = 0. */
function buttress(k, w, d, h, color = 'stone', snow = 'snow') {
  const prof = [[-d, 0], [-d * 0.86, h * 0.5], [-d * 0.5, h * 0.62], [-d * 0.42, h * 0.88], [0.25, h]], x = w / 2, col = [color, snow, color, snow];
  for (let i = 0; i < 4; i++) { const [y0, z0] = prof[i], [y1, z1] = prof[i + 1]; k.face([[-x, y0, z0], [x, y0, z0], [x, y1, z1], [-x, y1, z1]], col[i], col[i] === color ? 0.1 : 0); for (const s of [-1, 1]) { const q = [[s * x, y0, z0], [s * x, 0.3, z0], [s * x, 0.3, z1], [s * x, y1, z1]]; k.face(s > 0 ? q : q.reverse(), color); } }
}

// ---------------------------------------------------------------- roofs and towers

/** A flared witch-hat roof on a round tower, eaves at z = 0. H includes the gold finial. Returns nothing; snow lies on the flare. */
function hat(k, R, H, sides, { ch = 0, color = 'roofBlue', bend = [0, 0], snow = 3, lip = false, eave = 1.34, fin = true, trim = 'gold' } = {}) {
  const E = R * eave, drop = -0.055 * H, t = Math.max(0.12, R * 0.07), o = [[R * 0.9, 0.02 * H, color], [E, drop, color, -0.28], [E * 1.01, drop + t, trim, 0], [R * 0.93, 0.1 * H, color, 0.1], [R * 0.61, 0.32 * H, color, 0.02]];
  if (lip) o.push([R * 0.67, 0.315 * H, color, -0.3], [R * 0.665, 0.335 * H, color, 0.2]);
  o.push([R * 0.3, 0.62 * H, color, -0.04], [R * 0.075, fin ? 0.89 * H : H, color, -0.1]);
  const rings = spin(k, o, sides, { ch, bend, edge: 0.2 }), n = rings[0].length;
  if (fin) k.at([bend[0], bend[1], 0], null, () => spin(k, [[R * 0.07, 0.86 * H, 'gold'], [R * 0.18, 0.9 * H, 'gold', -0.05], [R * 0.05, 0.935 * H, 'gold', 0.25], [0, H, 'gold', 0.1]], 5));
  // Snow holds on the shallow part, in two or three separate drifts.
  const per = ch ? 2 : 1, r = k.rand;
  for (let s = 0, i = Math.floor(r() * sides) * per; s < snow; s++) {
    const m = (s % 2 ? 1 : 2) * per - (ch ? 1 : 0), th = Math.min(0.4, R * 0.075), idx = Array.from({ length: m + 1 }, (_, q) => (i + q) % n);
    const rows = [idx.map(q => { const p = rings[2][q]; return [p[0] * 1.005, p[1] * 1.005, p[2] - t * 0.3]; }), idx.map(q => rings[3][q]), idx.map((q, w) => mixp(rings[3][q], rings[4][q], (w === 0 || w === m ? 0 : 0.25) + r() * 0.4))];
    slab(k, rows, (p, j) => { const l = Math.hypot(p[0], p[1]) || 1; return [p[0] / l * th * 0.8, p[1] / l * th * 0.8, th * [1, 1.1, 0][j]].map(v => (j === 2 ? 0 : v)); }, 'snow', { edge: 'snowShade', skip: 't', lift: j => (j ? 0 : 0.1) });
    i = (i + m + (2 + Math.floor(r() * 2)) * per + (ch ? 1 : 0)) % n;
  }
}
/** A round tower that tapers in, then swells under its hat. Returns helpers for hanging things on its facets. */
function tower(k, { x, y, z = 0, r, h, roof, sides = 8, ch = 0, bend, snow = 3, lip = false, wall = 'plaster', base = 'stoneWarm', simple = false, collar = 0.72, foot = 1.28, eave, corbels = false, from = 0, crown = 1.25, hatColor }) {
  const f = q => q * h, u = Math.min(1, r * 0.16);
  const o = [[r * foot, 0, base], [r * (foot - 0.1), f(0.09), base, 0], [r * 1.09, f(0.09) + u, 'snow'], [r * 0.9, f(0.46), wall, 0.07], [r * 0.89, f(collar), wall, 0.1], [r * 0.97, f(collar) + u * 0.9, 'gold', 0.12], [r * 0.9, f(collar) + u * 1.5, 'snow'], [r * 0.95, f(0.85), wall, 0.08], [r * crown, f(0.905), 'stoneWarm', -0.04], [r * crown * 1.01, h, wall, 0.12]];
  if (simple) o.splice(2, 6, [r * 0.92, f(0.8), wall, 0.08]);
  if (from) o.splice(0, simple ? 2 : 3, [r * 0.98, from]);
  k.at([x, y, z], null, () => {
    spin(k, o, sides, { ch });
    k.at([0, 0, h], null, () => hat(k, r * crown * 0.98, roof, sides, { ch, bend, snow, lip, eave, color: hatColor }));
  });
  const half = Math.PI / sides * (1 - ch), at = q => { for (let i = 1; i < o.length; i++) if (q <= o[i][1] && o[i][1] > o[i - 1][1]) return [lerp(o[i - 1][0], o[i][0], (q - o[i - 1][1]) / (o[i][1] - o[i - 1][1])), (o[i][0] - o[i - 1][0]) / (o[i][1] - o[i - 1][1])]; return [r, 0]; };
  /** Run fn on facet i at height q (above the tower's foot), facing out along local -Y. */
  const on = (i, q, fn, out = 0, tilt = true) => { const [rad, slope] = at(q), a = -Math.PI / 2 + i * 2 * Math.PI / sides, d = rad * Math.cos(half) + out; k.at([x + Math.cos(a) * d, y + Math.sin(a) * d, z + q], [tilt ? Math.atan(slope) / RAD : 0, 0, a / RAD + 90], fn); };
  if (corbels) for (let i = 0; i < sides; i++) on(i, f(0.85), () => { for (const s of [0]) k.at([s, 0.1, 0], null, () => { const w = r * 0.09, H = f(0.055), D = r * (crown - 0.95) * 1.05; k.face([[-w, 0, 0], [w, 0, 0], [w, -D, H], [-w, -D, H]], 'stoneWarm', -0.1); for (const q of [-1, 1]) { const t = [[q * w, 0, 0], [q * w, 0, H], [q * w, -D, H]]; k.face(q > 0 ? t : t.reverse(), 'stoneWarm', 0.05); } }); }, 0, false);
  return { on, x, y, z, h, r, sides };
}
/** A gabled roof, ridge along Y, walls w wide and l long with their tops at z = 0. Flared eaves, sagging ridge, gold barge boards. */
function gable(k, w, l, h, { over = 1.1, t = 0.4, sag = 0.06, prow = 1.2, color = 'roofBlue', trim = 'gold', snow = true, wall = 'plaster', ends = [1, 1], drop = 0.12 } = {}) {
  const X = [w / 2 + over, w * 0.3, 0], Z = [-h * drop, h * 0.33, h], Y = [-1, -0.33, 0.33, 1];
  const at = (j, q) => { const y = q * (l / 2 + over * 0.7 + (j === 2 ? prow : 0)); return [X[j], y, Z[j] - (j === 2 ? h * sag * (1 - q * q) : 0)]; };
  for (const s of [1, -1]) {
    const rows = [0, 1, 2].map(j => Y.map(q => { const p = at(j, q * s); return [p[0] * s, p[1], p[2]]; }));
    slab(k, rows, [0, 0, t], color, { edge: trim, back: color, skip: 't', lift: (j, i) => (j ? -0.02 : 0.1) + (i % 2 ? 0.05 : 0) });
    if (snow) {
      const jit = () => k.rand(), cut = k.rand() * 0.25, qs = [-0.97, -0.45 - cut, 0.1, 0.55 + cut].map(q => q * s), g = j => qs.map(q => { const p = at(j, q); return [p[0] * s, p[1], p[2] + t]; }), a = g(0), b = g(1), c = g(2);
      slab(k, [a.map(p => [p[0] + s * 0.05, p[1], p[2] - t * 0.3]), b, b.map((p, i) => mixp(p, c[i], 0.08 + jit() * 0.3))], (p, j) => j === 2 ? [0, 0, -0.02] : [s * 0.1, 0, 0.5], 'snow', { edge: 'snowShade', skip: 't' });
    }
  }
  const zAt = x => { const a = Math.abs(x); return a > X[1] ? lerp(Z[1], Z[0], (a - X[1]) / (X[0] - X[1])) : lerp(Z[2], Z[1], a / X[1]); }, xs = [-w / 2, -X[1], 0, X[1], w / 2];
  for (const s of [-1, 1]) if (ends[s < 0 ? 0 : 1]) for (let i = 0; i < 4; i++) { const a = xs[i], b = xs[i + 1], y = s * l / 2, q = [[a, y, -0.3], [b, y, -0.3], [b, y, zAt(b) + 0.05], [a, y, zAt(a) + 0.05]]; k.face(s < 0 ? q : q.reverse(), wall, 0.12); }
}
/** A swallow-tailed hanging banner with a gold border and star. Top centre at the origin, facing -Y. */
function hanging(k, w, h, { color = 'roofBlue', wave = 0.12, rod = true } = {}) {
  const J = 4, X = [-0.5, -0.38, 0, 0.38, 0.5], y = (j, x) => -0.12 - wave * Math.sin(j * 1.9 + 0.6) * (j ? 1 : 0.2) - Math.abs(x) * 0.05, tail = x => (h * 0.17) * Math.abs(x) * 2;
  const p = (j, x) => [x * w, y(j, x), -(j / J) * h * 0.83 - (j === J ? tail(x) : 0)];
  for (let j = 0; j < J; j++) for (let i = 0; i < 4; i++) { const c = i === 0 || i === 3 ? 'gold' : color; k.face([p(j + 1, X[i]), p(j + 1, X[i + 1]), p(j, X[i + 1]), p(j, X[i])], c, (j % 2 ? -0.06 : 0.05)); }
  const q = h * 0.33, r = w * 0.24, c = [0, -0.26 - wave, -q], star = Array.from({ length: 8 }, (_, i) => { const a = i * Math.PI / 4 + Math.PI / 2, d = i % 2 ? r * 0.42 : r * (i % 4 ? 0.8 : 1.35); return [Math.cos(a) * d, -0.16 - wave, -q + Math.sin(a) * d]; });
  for (let i = 0; i < 8; i++) k.face([star[i], star[(i + 1) % 8], c], 'gold', i % 2 ? 0.25 : 0);
  if (rod) { k.rod([-w * 0.6, -0.14, 0], [w * 0.6, -0.14, 0], w * 0.035 + 0.04, 5, 'gold'); }
}

// ---------------------------------------------------------------- the models

export function keep() {
  const k = new Kit('Keep', 7);
  // The battered base, then the lower ward on top of it.
  const plan = [[-33, -5], [-28, -14.5], [-7, -16.5], [9, -16.5], [27, -13], [33.5, -3], [33, 8], [21, 18.5], [-18, 19], [-32, 12]];
  loft(k, [{ p: plan, z: 0 }, { p: grow(plan, 0.95), z: 5.4, c: 'stoneWarm', lift: -0.07 }, { p: grow(plan, 0.968), z: 6.5, c: 'stoneWarm', lift: 0.12 }, { p: grow(plan, 0.9), z: 7.1, c: 'snow' }, { p: grow(plan, 0.87), z: 13.6, c: 'plaster', lift: 0.14 }, { p: grow(plan, 0.905), z: 14.4, c: 'stoneWarm', lift: -0.05 }, { p: grow(plan, 0.905), z: 15.2, c: 'plaster', lift: 0.08 }], { cap: 'snow' });
  const top = grow(plan, 0.905);
  for (const [i, n] of [[1, 5], [3, 5], [4, 2], [5, 3], [6, 4], [7, 7], [8, 3], [9, 3]]) crenels(k, top[i], top[(i + 1) % 10], 15.15, n, [1.9, 1, 1.7], { plain: true });
  const wallAt = (i, t, z, s, fn) => { const a = plan[i], b = plan[(i + 1) % 10], yaw = Math.atan2(b[1] - a[1], b[0] - a[0]) / RAD; k.at([lerp(a[0], b[0], t) * s, lerp(a[1], b[1], t) * s, z], [0, 0, yaw], fn); };
  for (const [i, t] of [[1, 0.42], [1, 0.78], [3, 0.32], [3, 0.66], [5, 0.5], [7, 0.25], [7, 0.75]]) wallAt(i, t, 0, 0.97, () => buttress(k, 2.4, 2.9, 13, 'stoneWarm'));
  for (const [i, t] of [[1, 0.6], [3, 0.49], [3, 0.84], [7, 0.4], [7, 0.6]]) wallAt(i, t, 8.3, 0.891, () => lite(k, 1.7, 4.2, { snow: true, d: 0.35 }));
  for (const [i, t, z] of [[1, 0.55, 2], [1, 0.62, 3.1], [3, 0.5, 2.7], [3, 0.86, 2.3]]) wallAt(i, t, z, 1 - 0.05 * z / 5.4, () => brick(k, 2, 0.95, 'stoneWarm', 0.05, 0.16));

  // The great hall, gable to the front, with three tall lancets in it.
  const hall = [-4, -0.5], H = [17, 21];
  loft(k, [{ p: rect(...hall, H[0] + 1, H[1] + 1, 0.9), z: 15 }, { p: rect(...hall, H[0], H[1], 0.8), z: 31, c: 'plaster', lift: 0.14 }], { ch: true });
  loft(k, [{ p: rect(...hall, H[0] - 0.4, H[1] - 0.4, 0.4), z: 30.2 }, { p: rect(...hall, H[0] + 0.9, H[1] + 0.9, 0.4), z: 30.6, c: 'stoneWarm', lift: -0.1 }, { p: rect(...hall, H[0] + 0.9, H[1] + 0.9, 0.4), z: 31.2, c: 'stoneWarm', lift: 0.1 }, { p: rect(...hall, H[0] - 0.2, H[1] - 0.2, 0.4), z: 31.5, c: 'snow' }]);
  k.at([hall[0], hall[1], 31.3], null, () => gable(k, H[0], H[1], 16, { over: 1.6, t: 0.55, prow: 1.8 }));
  k.at([hall[0], hall[1] - H[1] / 2 - 0.39, 0], null, () => { for (const [x, z, w, h] of [[-4.6, 20.5, 2, 6.4], [0, 20.5, 2.6, 8.6], [4.6, 20.5, 2, 6.4]]) k.at([x, 0, z], [-1.8, 0, 0], () => win(k, w, h, { panes: 2, snow: true })); k.at([0, 0.36, 34], null, () => win(k, 2.2, 5.4, { panes: 2, snow: true })); });
  k.at([hall[0], hall[1] + H[1] / 2 + 0.39, 0], [0, 0, 180], () => { for (const x of [-4, 4]) k.at([x, 0, 20.5], [-1.8, 0, 0], () => lite(k, 2.2, 7)); k.at([0, 0.36, 34], null, () => lite(k, 2.2, 5.4)); });

  // The right wing: lower, ridge across.
  loft(k, [{ p: rect(17, -1.5, 19, 14, 0.8), z: 15 }, { p: rect(17, -1.5, 18.4, 13.4, 0.7), z: 23, c: 'plaster', lift: 0.14 }], { ch: true });
  k.at([17, -1.5, 23.1], [0, 0, 90], () => gable(k, 13.4, 18.4, 9.5, { over: 1.3, t: 0.45, prow: 0.6 }));
  for (const x of [13.2, 17, 20.8]) k.at([x, -8.46, 17], [-2.1, 0, 0], () => lite(k, 1.5, 4.4, { snow: true }));

  // Towers, tallest first.
  const A = tower(k, { x: 9.5, y: 7, r: 6.3, h: 53, from: 14, roof: 22, sides: 10, bend: [-0.9, 0.3], snow: 4, lip: true, corbels: true });
  for (const i of [9, 0, 1, 3, 5, 7]) A.on(i, 48.4, () => lite(k, 1.7, 3.4));
  for (const [i, q] of [[0, 34], [1, 27], [5, 34]]) A.on(i, q, () => lite(k, 1.5, 4.2, { snow: true }));
  for (const [i, q, s] of [[0, 31, -0.8], [1, 34, 0.4], [1, 35.1, -0.5]]) A.on(i, q, () => k.at([s, 0, 0], null, () => brick(k, 1.7, 0.85, 'stoneWarm')));
  // Its balcony, a half ring looking out over the island.
  k.at([9.5, 7, 41.2], null, () => {
    const a = i => (-90 - 98 + i * 26) * RAD, p = (i, r, z) => [Math.cos(a(i)) * r, Math.sin(a(i)) * r, z], N = 6;
    for (let i = 0; i < N; i++) {
      k.face([p(i, 5, -2.2), p(i + 1, 5, -2.2), p(i + 1, 8.1, 0), p(i, 8.1, 0)], 'stoneWarm', -0.05); k.face([p(i, 8.1, 0), p(i + 1, 8.1, 0), p(i + 1, 8.2, 1.5), p(i, 8.2, 1.5)], 'plaster', i % 2 ? 0.08 : 0);
      k.face([p(i, 8.2, 1.5), p(i + 1, 8.2, 1.5), p(i + 1, 7.5, 1.7), p(i, 7.5, 1.7)], 'snow'); k.face([p(i, 7.5, 1.7), p(i + 1, 7.5, 1.7), p(i + 1, 7.5, 0.3), p(i, 7.5, 0.3)], 'plaster', -0.1); k.face([p(i, 7.5, 0.3), p(i + 1, 7.5, 0.3), p(i + 1, 5, 0.3), p(i, 5, 0.3)], 'snow');
    }
    for (const [i, s] of [[0, 1], [N, -1]]) { const q = [p(i, 5, -2.2), p(i, 8.1, 0), p(i, 8.2, 1.5), p(i, 7.5, 1.7), p(i, 5, 1.7)]; k.face(s > 0 ? q : q.reverse(), 'stoneWarm'); }
  });
  // A turret growing out of its shoulder.
  k.at([15.9, 6.3, 29], null, () => { spin(k, [[0, -5.5, 'stoneWarm'], [2.1, 0, 'stoneWarm'], [2.2, 0.7, 'gold'], [1.8, 1, 'snow'], [1.85, 6, 'plaster'], [2.25, 6.8, 'stoneWarm'], [2.25, 8, 'plaster']], 6); k.at([0, 0, 8], null, () => hat(k, 2.2, 8.6, 6, { snow: 1, bend: [0.4, 0] })); k.at([0, -1.6, 2.4], null, () => lite(k, 0.9, 2.4)); k.at([1.5, -0.8, 2.4], [0, 0, 60], () => lite(k, 0.9, 2.4)); });

  const B = tower(k, { x: -15.5, y: 5, r: 4, h: 45, from: 14, roof: 18, sides: 8, bend: [0.8, 0], snow: 3 });
  for (const [i, q, w, h] of [[0, 34.5, 1.3, 2.8], [0, 41.6, 1.2, 2.5], [7, 41.6, 1.2, 2.5], [1, 41.6, 1.2, 2.5], [5, 41.6, 1.2, 2.5], [4, 26, 1.3, 3.4]]) B.on(i, q, () => lite(k, w, h, { snow: q < 40 }));
  const Cc = tower(k, { x: -25.5, y: -8.5, r: 5.6, h: 26, roof: 18, sides: 8, bend: [-0.7, -0.2], snow: 3, collar: 0.66 });
  for (const [i, q, w, h] of [[0, 9, 1.6, 4.4], [7, 12, 1.5, 3.6], [1, 12, 1.5, 3.6], [0, 23.7, 1.3, 1.9], [1, 23.7, 1.3, 1.9], [7, 23.7, 1.3, 1.9], [6, 23.7, 1.3, 1.9]]) Cc.on(i, q, () => lite(k, w, h, { snow: q < 20 }));
  for (const [i, q, s] of [[0, 6, 0.8], [0, 14.6, -0.6], [1, 8.2, 0.4], [1, 7.2, -0.5]]) Cc.on(i, q, () => k.at([s, 0, 0], null, () => brick(k, 1.8, 0.9, 'stoneWarm')));
  Cc.on(0, 21.6, () => hanging(k, 1.9, 6.4), 0.75, false);
  const Dd = tower(k, { x: 26.5, y: -7, r: 4.5, h: 34, roof: 15.5, sides: 8, bend: [0.6, 0], snow: 3 });
  for (const [i, q, w, h] of [[0, 11, 1.4, 4], [1, 19, 1.4, 3.6], [7, 19, 1.4, 3.6], [0, 31, 1.2, 2.3], [1, 31, 1.2, 2.3], [7, 31, 1.2, 2.3], [3, 31, 1.2, 2.3]]) Dd.on(i, q, () => lite(k, w, h, { snow: q < 24 }));
  Dd.on(0, 24, () => hanging(k, 1.6, 6), 0.5, false);
  const F = tower(k, { x: -26.5, y: 8.5, r: 3.3, h: 36, from: 14, roof: 13, sides: 6, simple: true, bend: [-0.4, 0], snow: 2 });
  for (const [i, q] of [[0, 32.7], [5, 32.7]]) F.on(i, q, () => lite(k, 1, 2.2));
  const G = tower(k, { x: 21.5, y: 11.5, r: 3.4, h: 41, from: 14, roof: 14, sides: 8, simple: true, bend: [0.5, 0], snow: 2 });
  for (const [i, q] of [[0, 37.4], [1, 37.4], [3, 37.4]]) G.on(i, q, () => lite(k, 1.1, 2.4));
  const E = tower(k, { x: 31, y: 5.5, r: 2.9, h: 19.5, roof: 10, sides: 6, simple: true, snow: 2 });
  for (const [i, q] of [[1, 17.7], [0, 17.7], [1, 9]]) E.on(i, q, () => lite(k, 0.9, 1.3));

  // The covered bridge from the slim tower to the back one.
  k.at([-21, 6.8, 28.5], [0, 0, -17.6], () => {
    const pts = archPts(3, -0.6, 1.2, 2, -2.6);
    for (const r of [0, 180]) k.at([0, 0, 0], [0, 0, r], () => { for (let i = 1; i < pts.length - 2; i++) k.face([[pts[i][0], -1.5, pts[i][1]], [pts[i + 1][0], -1.5, pts[i + 1][1]], [pts[i + 1][0], -1.5, 4.4], [pts[i][0], -1.5, 4.4]], 'plaster'); k.at([0, -1.5, 1.9], null, () => lite(k, 1, 1.9)); });
    for (let i = 1; i < pts.length - 2; i++) k.face([[pts[i][0], -1.5, pts[i][1]], [pts[i][0], 1.5, pts[i][1]], [pts[i + 1][0], 1.5, pts[i + 1][1]], [pts[i + 1][0], -1.5, pts[i + 1][1]]], 'stoneWarm', -0.1);
    k.at([0, 0, 4.4], [0, 0, 90], () => gable(k, 3, 6, 2.4, { over: 0.4, t: 0.25, prow: 0, ends: [0, 0], sag: 0, snow: false }));
  });

  // The front porch and the great door.
  const pts = archPts(3.4, 6, 10, 4, 0.5, 0.25);
  k.at([0, -18.9, 0], null, () => {
    archWall(k, -5.9, 5.9, 0, 13, pts, 0, 1.7, 'plaster');
    archRing(k, pts, 0.95, -0.4, 0.05, 'stoneWarm', { key: 'gold' });
    for (const s of [-1, 1]) { const q = [[s * 5.9, 0, 0], [s * 5.9, 8, 0], [s * 5.9, 8, 13], [s * 5.9, 0, 13]]; k.face(s > 0 ? q : q.reverse(), 'plaster'); }
    k.at([0, 3.9, 13], null, () => gable(k, 11.8, 7.8, 8, { over: 0.35, t: 0.45, prow: 1, ends: [1, 0] }));
    k.at([0, 0.0, 13.6], null, () => win(k, 1.5, 3.6, { panes: 1, snow: true }));
    // Door leaves, gold straps, and a lit fan above them.
    for (let i = 0; i < 6; i++) { const x = -3.4 + i * 6.8 / 6; k.face([[x, 1.6, 0.5], [x + 6.8 / 6, 1.6, 0.5], [x + 6.8 / 6, 1.6, 6], [x, 1.6, 6]], 'timber', i % 2 ? 0.08 : -0.04); }
    for (const z of [1.6, 4.4]) for (const s of [-1, 1]) k.box([s * 1.75, 1.6, z + 0.2], [2.9, 0.3, 0.45], 'gold', { bevel: 0 });
    for (const s of [-1, 1]) k.box([s * 0.55, 1.4, 3.2], [0.36, 0.3, 0.9], 'gold', { bevel: 0 });
    k.box([0, 1.5, 3.3], [0.22, 0.3, 5.4], 'timberDark', { bevel: 0 }); k.box([0, 1.4, 6], [7, 0.6, 0.6], 'timberDark', { bevel: 0 });
    const fan = pts.slice(1, -1), c = [0, 1.55, 6.2];
    k.face([...fan].map(([x, z]) => [x, 1.66, z]).reverse(), 'timberDark', -0.3);
    glowing(k, () => { for (let i = 0; i < fan.length - 1; i++) { const a = [fan[i][0], 1.55, fan[i][1]], b = [fan[i + 1][0], 1.55, fan[i + 1][1]], m = mul(add(add(a, b), c), 1 / 3), q = p => add(m, mul(sub(p, m), 0.8)); k.face([q(c), q(b), q(a)], i % 2 ? 'gold' : 'yellow', 0.25); } });
    block(k, [0, -0.7, 0], [10, 3.4, 0.5], 'stone', { top: 'stone', b: 0.12 }); block(k, [0, -1.6, 0], [12, 3.4, 0.25], 'stone', { b: 0.08 });
  });
  for (const [x, h, roof] of [[-6.6, 16.5, 8], [6.6, 19.5, 9.5]]) { const t = tower(k, { x, y: -18.2, r: 1.55, h, roof, sides: 6, snow: 1, simple: true }); t.on(0, h * 0.68, () => lite(k, 0.75, 1.9)); }
  // Drifts against the foot of the walls.
  for (const [x, y, a, b, c] of [[-17.5, -17, 5, 2.4, 1.5], [18, -15.8, 4.4, 2.2, 1.3], [33.5, 1.5, 2, 4.4, 1.5]]) k.blob([x, y, -0.1], [a, b, c], 'snow', { detail: 0, rough: 0.12, flat: 0, rot: [0, 0, a] });
  return k;
}

export function gateArch() {
  const k = new Kit('GateArch', 12), pts = archPts(5.85, 7.2, 10.8, 3), D = 2.7;
  for (const r of [0, 180]) k.at([0, 0, 0], [0, 0, r], () => {
    archWall(k, -7.4, 7.4, 0, 15, pts, -D, 0, 'plaster');
    archRing(k, pts, 1.05, -D - 0.4, -D + 0.05, 'stoneWarm', { key: 'gold' });
    // The overhanging parapet on its row of corbels.
    k.face([[-7.4, -D, 14.4], [7.4, -D, 14.4], [7.4, -D - 0.8, 15], [-7.4, -D - 0.8, 15]], 'stoneWarm', -0.05); k.face([[-7.4, -D - 0.8, 15], [7.4, -D - 0.8, 15], [7.4, -D - 0.8, 16.1], [-7.4, -D - 0.8, 16.1]], 'plaster', 0.1);
    k.face([[-7.4, -D - 0.8, 16.1], [7.4, -D - 0.8, 16.1], [7.4, 0, 16.2], [-7.4, 0, 16.2]], 'snow');
    crenels(k, [-6, -D - 0.8], [6, -D - 0.8], 16.05, 5, [1.45, 0.9, 1.5]);
    for (const x of [-4.8, -3, 3, 4.8]) k.at([x, -D, 13.5], null, () => { const w = 0.3; k.face([[-w, 0.1, 0], [w, 0.1, 0], [w, -0.72, 1.35], [-w, -0.72, 1.35]], 'stoneWarm', 0.1); for (const s of [-1, 1]) { const q = [[s * w, 0.1, 0], [s * w, 0.1, 1.35], [s * w, -0.72, 1.35]]; k.face(s > 0 ? q : q.reverse(), 'stoneWarm', -0.05); } });
    k.at([0, -D - 0.8, 16.0], null, () => hanging(k, 2.7, 3.9));
    for (const [x, z] of [[-6.6, 11.8], [6.5, 12.6], [-5.6, 12.7], [5.4, 11.7]]) k.at([x, -D, z], null, () => brick(k, 1.4, 0.7, 'stoneWarm'));
    // The portcullis, drawn up out of the way.
  });
  for (let i = -3; i <= 3; i++) { const x = i * 1.45, z = 8.55 + Math.abs(i) * 0.02; k.box([x, 0, z + 1.3], [0.28, 0.28, 2.6], 'metalDark', { bevel: 0 }); k.at([x, 0, z], [180, 0, 0], () => spin(k, [[0.22, 0, 'metalDark'], [0, 0.45, 'metal', 0.1]], 4)); }
  k.box([0, 0, 9.35], [10, 0.36, 0.3], 'metalDark', { bevel: 0 });
  for (const s of [-1, 1]) {
    const t = tower(k, { x: s * 9, y: 0, r: 2.6, foot: 1.2, h: s < 0 ? 19.5 : 18, roof: s < 0 ? 12 : 10.5, sides: 8, ch: 0.2, bend: [s * 0.4, 0], snow: 3, crown: 1.32, corbels: true, collar: 0.62, lip: true });
    for (const i of [0, 4]) { t.on(i, t.h * 0.7, () => win(k, 0.95, 2.2, { snow: true })); t.on(i, t.h * 0.565, () => hanging(k, 1.35, 5.2), 0.16, false); t.on(i, t.h * 0.925, () => lite(k, 0.85, 1.05, { d: 0.12 })); }
    t.on(s < 0 ? 6 : 2, 6, () => win(k, 0.95, 2.4, { snow: true }));
  }
  return k;
}

export function watchTower() {
  const k = new Kit('Tower', 21), t = tower(k, { x: 0, y: 0, r: 2.75, foot: 1.26, h: 15.6, roof: 8.4, sides: 8, bend: [0.35, 0], snow: 3, lip: true, corbels: true, crown: 1.24, eave: 1.3 });
  for (const i of [0, 2, 4, 6]) t.on(i, 14.15, () => lite(k, 0.95, 1.4, { d: 0.1 }));
  for (const [i, q] of [[1, 7.4], [7, 5.4], [4, 7.2]]) t.on(i, q, () => lite(k, 0.85, 2.2, { snow: true, d: 0.14 }));
  t.on(0, 10.2, () => hanging(k, 1.25, 4.2), 0.16, false);
  for (const [i, q, s] of [[1, 4, 0.2], [1, 4.7, -0.3], [7, 8.6, 0.2], [3, 4.6, 0.2], [5, 7.6, 0], [5, 8.3, 0.4]]) t.on(i, q, () => k.at([s, 0, 0], null, () => brick(k, 0.95, 0.5, 'stoneWarm', 0, 0.08)));
  // A little plank door under a stone arch.
  k.at([0, -3.14, 0], null, () => { const p = archPts(0.85, 1.7, 2.7, 2); archRing(k, p, 0.4, -0.42, 0.9, 'stoneWarm', { key: 'gold' }); for (let i = 1; i < p.length - 2; i++) k.face([[p[i][0], -0.1, 0], [p[i + 1][0], -0.1, 0], [p[i + 1][0], -0.1, p[i + 1][1]], [p[i][0], -0.1, p[i][1]]], 'timber', i % 2 ? 0.1 : 0); k.box([0.35, -0.15, 1.25], [0.16, 0.16, 0.4], 'gold', { bevel: 0.05 }); });
  return k;
}

export function wall() {
  const k = new Kit('Wall', 31), X = 6;
  // Profile up the front, over the top and down the back, run along X.
  const p = [[-1.2, 0], [-1.1, 0.9, 'stoneWarm', -0.07], [-0.95, 1.1, 'snow'], [-0.88, 3.9, 'plaster'], [-1.2, 4.35, 'stoneWarm'], [-1.2, 5, 'plaster', 0.08], [-0.68, 5.05, 'snow'], [-0.68, 4.7, 'plaster', -0.1], [0.72, 4.7, 'snow'], [0.72, 5.05, 'plaster', -0.1], [1.2, 5, 'snow'], [1.2, 4.35, 'plaster', 0.08], [0.88, 3.9, 'stoneWarm'], [0.95, 1.1, 'plaster'], [1.1, 0.9, 'snow'], [1.2, 0, 'stoneWarm', -0.07]];
  for (let i = 1; i < p.length; i++) for (const [a, b] of [[-X, 0], [0, X]]) k.face([[a, p[i - 1][0], p[i - 1][1]], [b, p[i - 1][0], p[i - 1][1]], [b, p[i][0], p[i][1]], [a, p[i][0], p[i][1]]], p[i][2], p[i][3] ?? 0);
  // Ends, in convex slices, so a run can stop in the open.
  for (const s of [-1, 1]) for (const [a, b] of [[0, 1], [1, 2], [2, 3], [3, 4], [4, 7]]) { const q = [[s * X, p[a][0], p[a][1]], [s * X, -p[a][0], p[a][1]], [s * X, -p[b][0], a === 4 ? 4.7 : p[b][1]], [s * X, p[b][0], a === 4 ? 4.7 : p[b][1]]]; if (a === 4) { q[2][1] = 1.2; q[3][1] = -1.2; } k.face(s > 0 ? q : q.reverse(), 'plaster'); }
  for (let i = 0; i < 5; i++) { block(k, [-4.8 + i * 2.4, -0.94, 4.98], [1.35, 0.52, 1.02], 'plaster', { top: 'snow', b: 0.2 }); }
  for (const x of [-3, 3]) for (const r of [0, 180]) k.at([x, 0, 0], [0, 0, r], () => { k.at([0, -0.86, 0], null, () => buttress(k, 1, 0.34, 3.9, 'stoneWarm')); });
  for (const r of [0, 180]) k.at([0, 0, 0], [0, 0, r], () => {
    k.at([0, -0.92, 2.1], [-1.4, 0, 0], () => win(k, 0.5, 1.3, { snow: true, f: 0.14 }));
    for (const [x, z] of [[-4.6, 2.1], [-4.1, 2.62], [1.3, 3.2], [4.7, 3.1], [-1.5, 1.75]]) k.at([x, -0.925 + (z - 1.8) * 0.025, z], null, () => brick(k, 0.95, 0.46, 'stoneWarm', 0, 0.07));
  });
  return k;
}

export function banner() {
  const pole = new Kit('BannerPole', 41);
  spin(pole, [[0.5, 0, 'stone'], [0.42, 0.45, 'stone'], [0.26, 0.6, 'stoneWarm', 0.15], [0.14, 0.62, 'stoneWarm']], 6);
  spin(pole, [[0.12, 0.55, 'timber'], [0.075, 8.45, 'timber', 0.05]], 6);
  spin(pole, [[0.06, 8.4, 'gold'], [0.17, 8.5, 'gold'], [0.17, 8.6, 'gold', 0.2], [0.07, 8.68, 'gold', 0.1], [0.13, 8.78, 'gold'], [0, 9, 'gold', 0.2]], 6);
  for (const z of [4.75, 8.05]) spin(pole, [[0.09, z, 'gold'], [0.16, z + 0.08, 'gold'], [0.08, z + 0.17, 'gold', 0.2]], 5);
  const cloth = new Kit('BannerCloth', 42), I = 6, L = 4.3;
  const rows = [0, 1, 2].map(j => Array.from({ length: I + 1 }, (_, i) => { const u = i / I, e = (j - 1); let x = 0.1 + u * L; if (i === I && j === 1) x -= 1.1; const y = Math.sin(u * 5.4 + j * 0.45) * 0.42 * u ** 0.6, h = 1.72 * (1 - u * 0.2); return [x, y, 6.45 + e * h - 0.35 * u * u + Math.sin(u * 5) * 0.1]; }));
  slab(cloth, rows, [0, -0.05, 0], 'white', { back: 'white', lift: (j, i) => (i % 2 ? -0.05 : 0) + (j ? 0 : -0.03) });
  return [pole, cloth];
}

export function brazier() {
  const k = new Kit('Brazier', 51);
  spin(k, [[0.62, 0, 'stone'], [0.58, 0.16, 'stone'], [0.42, 0.22, 'stone', 0.15], [0.22, 0.5, 'stoneWarm'], [0.36, 0.74, 'gold'], [0.34, 0.86, 'gold', 0.15], [0.82, 1.26, 'stoneWarm'], [0.82, 1.4, 'stoneWarm', 0.2], [0.64, 1.4, 'stoneWarm', 0.1], [0.58, 1.26, 'timberDark', -0.3]], 8);
  for (let i = 0; i < 4; i++) k.at([0, 0, 0], [0, 0, 45 + i * 90], () => k.box([0, -0.74, 1.3], [0.14, 0.14, 0.3], 'gold', { bevel: 0 }));
  glowing(k, () => {
    spin(k, [[0.6, 1.3, 'red'], [0.55, 1.31, 'red'], [0, 1.36, 'orange']], 8);
    // Each tongue is one colour, fat at the foot and curling to a point.
    const tongue = (x, y, r, h, yaw, c, curl = 0.16) => k.at([x, y, 1.3], [0, 0, yaw], () => {
      const o = [[0.6, 0, 0], [1, 0.24, -0.35], [0.78, 0.5, 0.1], [0.36, 0.76, 0.75], [0, 1, 0.45]], n = 5, ring = o.map(([q, z, b]) => (q ? Array.from({ length: n }, (_, i) => k.vert([Math.cos(i * 2 * Math.PI / n + z) * r * q + b * curl, Math.sin(i * 2 * Math.PI / n + z) * r * q, z * h])) : [k.vert([b * curl, 0, z * h])]));
      for (let j = 1; j < o.length; j++) for (let i = 0; i < n; i++) { const e = (i + 1) % n, a = ring[j - 1], b = ring[j], l = (i % 2 ? 0.14 : 0) + (j === 1 ? 0.12 : 0); if (b.length === 1) k.poly([a[i], a[e], b[0]], c, l); else { k.poly([a[i], a[e], b[e]], c, l); k.poly([a[i], b[e], b[i]], c, l - 0.05); } }
    });
    tongue(0.03, 0.12, 0.36, 0.9, 20, 'orange', 0.2); tongue(-0.27, 0.12, 0.22, 0.62, 150, 'red'); tongue(0.31, 0.06, 0.21, 0.56, 10, 'red'); tongue(-0.13, -0.2, 0.23, 0.6, 200, 'gold'); tongue(0.17, -0.24, 0.19, 0.42, -20, 'yellow', 0.1);
  });
  return k;
}

export function startGate() {
  const k = new Kit('StartGate', 61), t = new Kit('StartGateTint', 62);
  for (const s of [-1, 1]) {
    // Stone foot, leaning timber post, knee braces, gold cap.
    k.at([s * 5.55, 0, 0], null, () => {
      loft(k, [{ p: rect(0, 0, 1.96, 2.3, 0.3), z: 0 }, { p: rect(0, 0, 1.7, 1.9, 0.28), z: 1.35, c: 'stone' }, { p: rect(0, 0, 1.86, 2.06, 0.3), z: 1.42, c: 'stoneWarm', lift: -0.1 }, { p: rect(0, 0, 1.86, 2.06, 0.3), z: 1.7, c: 'stoneWarm' }, { p: rect(0, 0, 1.3, 1.4, 0.2), z: 1.9, c: 'stoneWarm', lift: 0.18 }], { cap: 'stoneWarm', ch: true });
      for (const [x, z, y] of [[-0.35, 0.5, -1.08], [0.3, 0.98, -0.99]]) for (const q of [0, 180]) k.at([0, 0, 0], [0, 0, q], () => k.at([x, y, z], [-8.4, 0, 0], () => brick(k, 0.8, 0.38, 'stoneWarm', 0, 0.06)));
      k.box([0, 0, 5.05], [1.02, 1.02, 6.5], 'timber', { bevel: 0.13, taper: [0.82, 0.82] });
      for (const z of [2.25, 5.35]) k.box([0, 0, z], [1.14, 1.14, 0.26], 'metalDark', { bevel: 0 });
      spin(k, [[0.62, 8.22, 'timberDark'], [0.68, 8.36, 'timberDark'], [0.2, 8.75, 'gold', 0.1], [0.07, 8.8, 'gold'], [0.06, 10.6, 'gold'], [0.14, 10.68, 'gold', 0.1], [0, 10.95, 'gold', 0.2]], 6);
    });
    // Outer raking props.
    k.rod([s * 7.1, 0, 0.1], [s * 5.75, 0, 4.6], 0.24, 6, 'timberDark', 0.18); block(k, [s * 7.1, 0, 0], [0.95, 0.95, 0.42], 'stone');
  }
  k.box([0, 0.06, 5.86], [12.6, 0.62, 0.56], 'timber', { bevel: 0.1 });
  k.box([0, 0.06, 8.05], [12.2, 0.56, 0.46], 'timber', { bevel: 0.09 });
  // Backing planks (their backs are what a rider sees coming the other way) and the frame.
  for (let i = 0; i < 4; i++) k.box([0, -0.18, 6.32 + i * 0.455], [7.5, 0.42, 0.44], i % 2 ? 'plankLight' : 'plank', { bevel: 0.05 });
  for (const s of [-1, 1]) { k.box([s * 3.78, -0.36, 7], [0.36, 0.74, 2.24], 'timberDark', { bevel: 0.08 }); k.box([0, -0.36, 7 + s * 0.94], [7.9, 0.66, 0.2], 'timberDark', { bevel: 0.06 }); for (const z of [-1, 1]) k.box([s * 3.78, -0.74, 7 + z * 0.98], [0.3, 0.12, 0.3], 'gold', { bevel: 0 }); }
  // A small shingled roof over the sign.
  k.at([0, 0, 8.6], [0, 0, 90], () => gable(k, 1.7, 9.4, 1.25, { over: 0.42, t: 0.17, sag: 0.14, prow: 0.35, color: 'timberDark', trim: 'plank', snow: false, wall: 'timber', drop: 0.16 }));
  // The board: exactly 7 x 1.6, flat, on y = -0.6.
  { const f = (x, z, y) => [[-x, y, 7 - z], [x, y, 7 - z], [x, y, 7 + z], [-x, y, 7 + z]], a = f(3.5, 0.8, -0.6), b = f(3.58, 0.86, -0.42); t.face(a, 'white'); for (let i = 0; i < 4; i++) { const e = (i + 1) % 4; t.face([b[i], b[e], a[e], a[i]], 'white', -0.08); } }
  // Bunting along the lower beam and a pennant on each mast.
  for (const y of [-0.3, 0.42]) for (let i = 0; i < 12; i++) { const x = -4.62 + i * 0.84, w = 0.33, z = 5.95, d = y < 0 ? -1 : 1, q = [[x, y, z - 0.42], [x + w, y, z], [x - w, y, z]], r = i % 2 ? -0.08 : 0; if (Math.abs(x) > 4.7) continue; t.face(d < 0 ? q : [...q].reverse(), 'white', r); }
  for (const s of [-1, 1]) { const rows = [0, 1, 2].map(j => [0, 1, 2, 3].map(i => { const u = i / 3; return [s * 5.55 + 0.08 + u * 1.9, Math.sin(u * 5) * 0.2 * u, 10.05 + (j - 1) * 0.5 * (1 - u * 0.94) - 0.12 * u]; })); slab(t, rows, [0, -0.05, 0], 'white', { back: 'white', lift: (j, i) => (i % 2 ? -0.08 : 0) }); }
  return [k, t];
}

export function statue() {
  const k = new Kit('Statue', 71), P = 4.3;
  // Plinth.
  loft(k, [{ p: rect(0, 0, 7.4, 5, 0.7), z: 0 }, { p: rect(0, 0, 7.2, 4.8, 0.7), z: 0.5, c: 'stoneDark' }, { p: rect(0, 0, 6.3, 3.9, 0.6), z: 0.62, c: 'snow' }, { p: rect(0, 0, 5.5, 3.1, 0.5), z: 3.2, c: 'stoneDark', lift: 0.1 }, { p: rect(0, 0, 6.3, 3.9, 0.6), z: 3.6, c: 'stoneWarm', lift: -0.05 }, { p: rect(0, 0, 6.3, 3.9, 0.6), z: 4.02, c: 'stoneWarm', lift: 0.08 }, { p: rect(0, 0, 5.7, 3.3, 0.5), z: P, c: 'snow' }], { cap: 'snow', ch: true });
  k.at([0, -1.83, 1.9], [-8, 0, 0], () => { k.box([0, 0, 0], [3, 0.24, 1.3], 'gold', { bevel: 0.1 }); });
  k.at([-0.55, 0, P], null, () => {
    const th = 40 * RAD, R = 1.05, B = (u, v, y = 0) => [u * Math.cos(th) - (v - R) * Math.sin(th), y, R + u * Math.sin(th) + (v - R) * Math.cos(th)];
    const M = 'gold', S = 'stoneWarm';
    // Wheels: chunky rims you can see through, with four spokes.
    for (const [u, r] of [[0, 15], [3.25, 35]]) k.at(B(u, R), [90, 0, 0], () => {
      const o = R, i = R * 0.76, w = 0.17, n = 12, c = (a, q, z) => [Math.cos(a * Math.PI * 2 / n) * q, Math.sin(a * Math.PI * 2 / n) * q, z];
      for (let a = 0; a < n; a++) { const b = a + 1; k.face([c(a, o, -w * 0.6), c(b, o, -w * 0.6), c(b, o, w * 0.6), c(a, o, w * 0.6)], 'metalDark', 0.1); k.face([c(a, i, w), c(a, o, w * 0.6), c(b, o, w * 0.6), c(b, i, w)], 'metalDark'); k.face([c(a, o, -w * 0.6), c(a, i, -w), c(b, i, -w), c(b, o, -w * 0.6)], 'metalDark'); k.face([c(a, i, w), c(b, i, w), c(b, i, -w), c(a, i, -w)], M); }
      for (let q = 0; q < 3; q++) { const a = r * RAD + q * Math.PI / 3; k.rod([Math.cos(a) * i, Math.sin(a) * i, 0], [-Math.cos(a) * i, -Math.sin(a) * i, 0], 0.055, 4, M); }
      k.at([0, 0, -0.24], null, () => spin(k, [[0.2, 0, M], [0.2, 0.48, M]], 6, { cap: true })); k.at([0, 0, 0.24], [180, 0, 0], () => spin(k, [[0.19, 0, M], [0.19, 0.01, M]], 6, { cap: true }));
    });
    const rear = [0, R], front = [3.25, R], bb = [1.35, 0.95], seat = [0.95, 2.35], head = [2.5, 2.6], crownP = [2.72, 2.1];
    const tube = (a, b, r, y0 = 0, y1 = y0) => k.rod(B(...a, y0), B(...b, y1), r, 6, M);
    tube(bb, crownP, 0.17); tube(seat, head, 0.13); tube(bb, [0.88, 2.6], 0.13); tube(crownP, [2.42, 2.9], 0.16);
    for (const y of [-0.26, 0.26]) { tube(rear, bb, 0.085, y, y * 0.5); tube(rear, seat, 0.075, y, y * 0.3); tube(crownP, front, 0.11, y); }
    tube([2.42, 2.95], [2.42, 2.95 + 0.001], 0.01); k.rod(B(2.36, 2.98, -0.95), B(2.36, 2.98, 0.95), 0.1, 6, M);
    k.at(B(0.84, 2.68), [0, -40, 0], () => k.box([0, 0, 0], [1, 0.42, 0.18], 'metalDark', { bevel: 0.07 }));
    k.rod(B(1.35, 0.95, -0.34), B(1.35, 0.95, 0.34), 0.3, 8, M);
    // The rider: broad planes, standing tall, one fist holding the island's crown up.
    const hip = [-1.02, 0, 3.25], neck = [-0.82, 0, 5.05], limb = (a, b, r, r2, n = 6, c = S) => k.rod(a, b, r * 1.18, n, c, r2 * 1.18);
    const loop = (c, w, d, tilt) => [[1, 0.5], [0.45, 1], [-0.55, 1], [-1, 0.5], [-1, -0.5], [-0.55, -1], [0.45, -1], [1, -0.5]].map(([x, y]) => [c[0] + x * d * Math.cos(tilt), y * w, c[2] - x * d * Math.sin(tilt)]);
    const hull = (rings, color) => { const ids = rings.map(r => r.map(p => k.vert(p))); for (let j = 1; j < ids.length; j++) for (let i = 0; i < 8; i++) { const e = (i + 1) % 8; k.poly([ids[j - 1][i], ids[j - 1][e], ids[j][e], ids[j][i]], color, j % 2 ? 0 : 0.08); } k.poly([...ids[0]].reverse(), color, -0.1); k.poly(ids[ids.length - 1], color, 0.1); };
    hull([loop([-1.04, 0, 2.95], 0.46, 0.46, 0), loop([-1.04, 0, 3.4], 0.54, 0.48, 0.1), loop([-0.95, 0, 3.75], 0.48, 0.42, 0.15), loop([-0.84, 0, 4.55], 0.86, 0.6, 0.15), loop([-0.82, 0, 4.98], 0.78, 0.42, 0.1), loop([-0.8, 0, 5.12], 0.28, 0.24, 0.1)], S);
    // Legs on level cranks.
    for (const [s, f] of [[-1, 0.42], [1, -0.42]]) {
      const c = B(1.35, 0.95), foot = [c[0] + f, s * 0.5, c[2] - f * 0.1], a = [hip[0], s * 0.3, hip[2] - 0.05], knee = f > 0 ? [0.62, s * 0.62, 3.42] : [0.38, s * 0.58, 2.95];
      limb(a, knee, 0.4, 0.28); limb(knee, add(foot, [-0.12, 0, 0.2]), 0.28, 0.18); k.at(add(foot, [0.1, 0, 0.1]), [0, -14, 0], () => k.box([0, 0, 0], [0.85, 0.36, 0.3], S, { bevel: 0.09 })); k.rod([c[0], s * 0.34, c[2]], [foot[0], s * 0.34, foot[2]], 0.09, 4, M); k.blob(knee, 0.3, S, { detail: 0, rough: 0 });
    }
    // Near hand on the bar, far hand up.
    const grip = B(2.36, 2.98, -0.78), el = [-0.12, -1.18, 4.12]; limb([-0.82, -0.66, 4.78], el, 0.27, 0.2); limb(el, grip, 0.2, 0.15); k.blob(grip, 0.24, S, { detail: 0, rough: 0 }); k.blob([-0.82, -0.7, 4.8], 0.36, S, { detail: 0, rough: 0 });
    const e2 = [0.12, 0.95, 5.3], fist = [0.72, 0.8, 6.55]; limb([-0.82, 0.62, 4.82], e2, 0.28, 0.21); limb(e2, fist, 0.21, 0.15); k.blob(fist, 0.25, S, { detail: 0, rough: 0 }); k.blob([-0.82, 0.68, 4.84], 0.36, S, { detail: 0, rough: 0 });
    // Head: a helmet with a visor.
    limb([-0.8, 0, 5], [-0.74, 0, 5.4], 0.2, 0.2);
    k.at([-0.68, 0, 5.72], [0, -8, 0], () => { k.box([0.05, 0, -0.1], [0.62, 0.6, 0.66], S, { bevel: 0.14 }); spin(k, [[0.44, -0.02, 'plaster', -0.1], [0.5, 0.1, 'plaster'], [0.4, 0.4, 'plaster', 0.1], [0, 0.56, 'plaster', 0.15]], 8); k.box([0.52, 0, 0.1], [0.5, 0.6, 0.1], 'plaster', { bevel: 0.03, rot: [0, -8, 0] }); k.box([-0.05, 0, 0.44], [0.8, 0.12, 0.34], M, { bevel: 0.05 }); });
    // The crown.
    k.at([0.8, 0.78, 6.78], [0, 14, 0], () => { const n = 10, c = (i, r, z) => [Math.cos(i * Math.PI * 2 / n) * r, Math.sin(i * Math.PI * 2 / n) * r, z]; for (let i = 0; i < n; i++) { const a = [c(i, 0.42, 0), c(i + 1, 0.42, 0), c(i + 1, 0.54, (i + 1) % 2 ? 0.38 : 0.78), c(i, 0.54, i % 2 ? 0.38 : 0.78)]; k.face(a, M, 0.12); k.face([...a].reverse(), M, -0.15); } });
    // Cape, streaming out behind.
    const cw = [[-0.95, 4.95, 0.62], [-1.55, 4.55, 0.8], [-2.15, 4.35, 0.98], [-2.75, 3.75, 1.12], [-3.3, 3.7, 1.2]];
    const rows = [0, 1, 2, 3].map(j => cw.map(([x, z, w], i) => [x - (i === 4 && j % 3 === 0 ? 0.35 : 0), (1 - j / 1.5) * w, z + (j === 0 || j === 3 ? -0.16 * i * 0.6 : 0.05) + (i === 4 && j % 3 === 0 ? -0.1 : 0)]));
    slab(k, rows.map(r => [...r].reverse()).reverse(), [0.03, 0, 0.12], 'plaster', { back: 'plaster', lift: (j, i) => (i % 2 ? -0.1 : 0.06) + (j === 1 ? 0.06 : 0) });
  });
  return k;
}

export const tile = 1100;
export const views = [
  { label: 'Keep, from far below', location: [-150, -170, 4], target: [-100, 0, 37], lens: 62 },
  { label: 'Keep, back', location: [-60, 130, 40], target: [-100, 0, 35], lens: 46 },
  { label: 'Gate, walls and tower', location: [-22, -52, 6], target: [-8, 0, 13], lens: 28 },
  { label: 'Small kit', location: [38, -34, 7], target: [37, 0, 5.5], lens: 27 },
];
export default function (out) {
  studio();
  const o = { drift: 0.012, ao: 0.34, tones: 0.16 }, list = [], put = (k, at, extra = {}) => list.push(finish(k, { out, at, ...o, ...extra }));
  put(keep(), [-100, 0, 0], { reach: 7, rays: 26, ao: 0.3 });
  put(gateArch(), [-20, 0, 0]); put(wall(), [-1.9, 0, 0], { drift: 0 }); put(watchTower(), [7.5, 0, 0]);
  put(statue(), [24, 0, 0]);
  const [pole, cloth] = banner(); put(pole, [32, -4, 0]); put(cloth, [32, -4, 0], { ground: false, tones: 0.12 });
  put(brazier(), [36, -10, 0]);
  const [gate, tint] = startGate(); put(gate, [48, 0, 0]); put(tint, [48, 0, 0], { ground: false, tones: 0.05, ao: 0 });
  bpy.data.materials.get('Paint').use_backface_culling = true; // look at it the way Roblox will draw it
  return list;
}
