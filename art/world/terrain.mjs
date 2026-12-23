// The island's ground. A height formula, trails graded into it, then one set of flat triangles that
// is both what you see and (sampled every metre) what the tyres ride on.
import Delaunator from '../../roblox/node_modules/delaunator/index.js';
import { TOP, outline, spine, trails, jumps, lake, river, gully, viaduct, village, plaza, dragon, canyon } from './plan.mjs';

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), mix = (a, b, k) => a + (b - a) * k;
export const ss = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export function rng(a) { return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hash = (x, y, s) => { let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1274126177); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
export function noise(x, y, s = 0) { // smooth value noise, -1..1
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v);
  return 2 * mix(mix(hash(i, j, s), hash(i + 1, j, s), a), mix(hash(i, j + 1, s), hash(i + 1, j + 1, s), a), b) - 1;
}
const lerpTable = (t, x) => { if (x <= t[0][0]) return t[0][1]; for (let i = 1; i < t.length; i++) if (x <= t[i][0]) return mix(t[i - 1][1], t[i][1], (x - t[i - 1][0]) / (t[i][0] - t[i - 1][0])); return t[t.length - 1][1]; };
export const smoothTable = (t, x, w) => { let s = 0; for (let k = -4; k <= 4; k++) s += lerpTable(t, x + (k / 4) * w); return s / 9; };

/** Metres inside the coast (negative at sea). */
export function inland(x, d) {
  let best = Infinity, inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [ax, ay] = outline[j], [bx, by] = outline[i], ex = bx - ax, ey = by - ay, t = clamp(((x - ax) * ex + (d - ay) * ey) / (ex * ex + ey * ey));
    best = Math.min(best, Math.hypot(x - ax - ex * t, d - ay - ey * t));
    if ((ay > d) !== (by > d) && x < ax + ((d - ay) / (by - ay)) * ex) inside = !inside;
  }
  best += noise(x / 23, d / 23, 5) * 5 + noise(x / 60, d / 60, 6) * 9 * (d > 1040 && Math.abs(x) < 140 ? 0 : 1);
  return inside ? best : -best;
}
/** Nearest point on a [x, d, half, depth] line. */
function along(line, x, d) {
  let best = { off: Infinity, half: 0, depth: 0 };
  for (let i = 1; i < line.length; i++) {
    const [ax, ay, ah, ad] = line[i - 1], [bx, by, bh, bd] = line[i], ex = bx - ax, ey = by - ay, t = clamp(((x - ax) * ex + (d - ay) * ey) / (ex * ex + ey * ey));
    const off = Math.hypot(x - ax - ex * t, d - ay - ey * t), half = mix(ah, bh, t);
    if (off - half < best.off - best.half) best = { off, half, depth: mix(ad, bd, t) };
  }
  return best;
}

/** The hill before any trail is cut into it. */
export function wild(x, d) {
  const e = inland(x, d);
  let y = smoothTable(spine, d + noise(x / 90, d / 90, 1) * 26 * ss(30, 90, Math.abs(x)), 22);
  y *= 1 - 0.34 * clamp(Math.abs(x - 10) / 330) ** 1.7;
  y += noise(x / 74, d / 74, 2) * 11 * ss(20, 80, Math.abs(x)) * ss(-20, 60, y) + noise(x / 31, d / 31, 3) * 3.4 * ss(12, 40, y);
  // Shelves: flat grass, then a rock step. Fades out near the bottom.
  const step = 17, k = (y + noise(x / 120, d / 120, 9) * 9) / step, f = k - Math.floor(k), shelf = (Math.floor(k) + ss(0.62, 0.98, f) + f * 0.12) * step - noise(x / 120, d / 120, 9) * 9;
  y = mix(y, shelf, 0.72 * ss(34, 60, y) * ss(46, 90, Math.abs(x - 24)));
  // Peaks behind the citadel.
  y += ss(-45, -150, d) * (46 + 34 * noise(x / 40, d / 40, 11)) * ss(0, 60, e);
  const beach = ss(880, 960, d);
  const cliff = mix(-13, y * mix(0.62, 1, ss(0, 85, e)), ss(-13, 5, e)), sand = Math.min(y, mix(-9, 3.4, ss(-46, 26, e)) + Math.max(0, e - 26) * 0.1);
  y = mix(cliff, sand, beach);
  const flat = ss(plaza.d0 - 26, plaza.d0, d) * ss(plaza.x0 - 24, plaza.x0, x) * ss(plaza.x1 + 24, plaza.x1, x);
  y = mix(y, d > plaza.d1 ? -9 : plaza.y, d > plaza.d0 + 4 && x > plaza.x0 + 1 && x < plaza.x1 - 1 ? 1 : flat);
  // The summit square, level enough for a castle.
  y = mix(y, TOP, ss(80, 57, Math.hypot(x, (d + (d > 0 ? 0 : 4)) * (d > 0 ? 1.24 : 1.05))));
  y = mix(y, TOP + 0.5, ss(74, 52, Math.hypot(x * 0.9, d + 62)));
  const l = Math.hypot(x - lake.x, (d - lake.d) * 1.15) + noise(x / 14, d / 14, 4) * 3;
  const lakeY = 143;
  y = mix(y, lakeY + 2.2, ss(lake.r + 34, lake.r + 8, l)); y = mix(y, lakeY - lake.drop, ss(lake.r + 3, lake.r - 7, l));
  return y;
}
export const LAKE_Y = 143;
/** Water cuts: applied over the graded trails, except where a trail wins. */
function cuts(x, d, y) {
  for (const [line, lip] of [[river, 5], [gully, 16]]) {
    const r = along(line, x, d), wob = noise(x / 13, d / 13, 21) * 2.2;
    y -= r.depth * ss(r.half + lip + wob, r.half - 1 + wob * 0.4, r.off);
  }
  return y;
}

// ---- trails ----
const catmull = (p, i, t) => { const q = k => p[clamp(k, 0, p.length - 1)], [a, b, c, e] = [q(i - 1), q(i), q(i + 1), q(i + 2)]; return [0, 1].map(k => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - e[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + e[k]) * t ** 3)); };
/** One sample a metre: { x, d, s, dir: [dx, dd], bend, y }. bend is + when it turns right going down. */
export function samplePath(pts) {
  const fine = []; for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < 60; k++) fine.push(catmull(pts, i, k / 60)); fine.push(pts[pts.length - 1].slice(0, 2));
  const out = [{ x: fine[0][0], d: fine[0][1], s: 0 }]; let left = 1;
  for (let i = 1; i < fine.length; i++) {
    let [ax, ad] = fine[i - 1]; const [bx, bd] = fine[i]; let seg = Math.hypot(bx - ax, bd - ad);
    while (seg >= left) { const t = left / seg; ax += (bx - ax) * t; ad += (bd - ad) * t; seg -= left; left = 1; out.push({ x: ax, d: ad, s: out.length }); }
    left -= seg;
  }
  const n = out.length; out.forEach((p, i) => { const a = out[Math.max(0, i - 2)], b = out[Math.min(n - 1, i + 2)], l = Math.hypot(b.x - a.x, b.d - a.d); p.dir = [(b.x - a.x) / l, (b.d - a.d) / l]; });
  out.forEach((p, i) => { const a = out[Math.max(0, i - 6)].dir, b = out[Math.min(n - 1, i + 6)].dir; p.bend = (Math.atan2(a[1] * b[0] - a[0] * b[1], a[0] * b[0] + a[1] * b[1])) / Math.max(1, Math.min(n - 1, i + 6) - Math.max(0, i - 6)); });
  return out;
}
function grade(path, name) {
  let y = path.map(p => wild(p.x, p.d));
  const n = y.length, w = name === 'jumps' ? 26 : 34;
  for (let pass = 0; pass < 3; pass++) y = y.map((_, i) => { let s = 0, c = 0; for (let k = -w; k <= w; k += 2) { const j = i + k; if (j < 0 || j >= n) continue; s += y[j]; c++; } return s / c; });
  const y0 = wild(path[0].x, path[0].d), y1 = wild(path[n - 1].x, path[n - 1].d);
  y = y.map((h, i) => mix(mix(y0, h, ss(0, 40, i)), y1, ss(n - 40, n - 1, i)));
  if (name === 'sky') { path.forEach((p, i) => { p.y = TOP - 0.06 * i; }); return; }
  if (name === 'easy') { // an even road: some of the hill's own shape, squeezed between two grades
    const g = y.map((h, i) => (i ? clamp(y[i - 1] - h, 0.05, 0.16) : 0)), total = y0 - y1;
    for (let k = 0; k < 40; k++) { const miss = total - g.reduce((a, b) => a + b, 0); for (let i = 1; i < n; i++) g[i] = clamp(g[i] + miss / n, 0.05, 0.16); }
    let h = y0; const ease = i => ss(0, 30, i); path.forEach((p, i) => { h -= g[i] * mix(0.35, 1, ease(i)); p.y = h; }); const miss = h - y1; path.forEach((p, i) => { p.y -= miss * (i / (n - 1)); }); return;
  }
  // Never uphill, never steeper than the line is meant to be.
  const steep = name === 'easy' ? 0.17 : 0.52;
  for (let i = 1; i < n; i++) y[i] = clamp(y[i], y[i - 1] - steep, y[i - 1] - (name === 'easy' ? 0.035 : 0.02));
  const over = y[n - 1] - y1; if (Math.abs(over) > 0.2) y = y.map((h, i) => h - over * ss(n * 0.35, n - 1, i));
  path.forEach((p, i) => { p.y = y[i]; });
}
export function buildTrails() {
  const out = {};
  for (const [name, t] of Object.entries(trails)) { const path = samplePath(t.pts); grade(path, name); out[name] = { ...t, path }; }
  // Hollows after the ramps on Dragon Run. The far edge of each is the landing.
  for (const j of jumps) {
    if (j.skip || !j.gap) continue; const path = out.jumps.path, lip = path.findIndex(p => p.d >= j.d);
    for (let i = 0; i < path.length; i++) { const k = i - lip; path[i].y -= 2.7 * ss(-1, 4, k) * ss(j.gap + 9, j.gap - 1, k); }
  }
  // One even grade under the dragon, and another under the village with a wall down to street level.
  const run = out.jumps.path, find = d => run.findIndex(p => p.d >= d);
  for (const [a, b] of [[find(dragon.from), find(dragon.to)], [find(village.from), find(village.to)]]) { const ya = run[a].y, yb = run[b].y; for (let i = a; i <= b; i++) run[i].y = mix(ya, yb, (i - a) / (b - a)); }
  for (const p of run) { const k = ss(village.ledge - 0.8, village.ledge + 0.8, p.d) * ss(village.to + 34, village.to - 6, p.d); p.y -= village.cut * k; p.half = 6 + 7.5 * ss(village.ledge - 10, village.ledge - 2, p.d) * ss(village.to + 22, village.to - 2, p.d); }
  for (const t of Object.values(out)) for (const p of t.path) p.half ??= t.half;
  // The bank round the outside of a bend carries on past its end, where a fast rider drifts wide.
  for (const t of Object.values(out)) t.path.forEach((p, i) => { p.turn = 0; for (let k = -30; k <= 8; k++) { const q = t.path[i + k], b = q ? q.bend * (k < 0 ? 1 - ss(-16, -30, k) : 1) : 0; if (Math.abs(b) > Math.abs(p.turn)) p.turn = b; } });
  // The viaduct is one straight grade, and the road runs onto it at both ends without a step.
  const e = out.easy.path, i0 = e.findIndex(p => p.d > 570 && p.x > viaduct.x0 - 10), i1 = e.findIndex(p => p.d > 570 && p.x > viaduct.x1 + 10), v0 = e[i0].y, v1 = e[i1].y;
  for (let i = i0; i <= i1; i++) e[i].y = mix(v0, v1, (i - i0) / (i1 - i0));
  // Rollers on the Royal Road.
   for (const p of e) for (const s0 of [160, 740, 1420, 1770]) p.y += 0.55 * Math.sin(((p.s - s0) / 17) * Math.PI * 2 - Math.PI / 2) * ss(s0 - 4, s0 + 6, p.s) * ss(s0 + 72, s0 + 60, p.s);
  return out;
}

export const X0 = -440, D0 = -290, NX = 881, ND = 1461; // one metre apart
export function sculpt() {
  const T = buildTrails(), G = new Float32Array(NX * ND), near = new Float32Array(NX * ND).fill(99), which = new Uint8Array(NX * ND), across = new Float32Array(NX * ND), at = new Uint16Array(NX * ND);
  const names = Object.keys(T);
  names.forEach((name, ti) => {
    const { path } = T[name], R = 34;
    for (const p of path) for (let c = Math.max(0, Math.ceil(p.x - R - X0)); c <= Math.min(NX - 1, p.x + R - X0); c++) for (let r = Math.max(0, Math.ceil(p.d - R - D0)); r <= Math.min(ND - 1, p.d + R - D0); r++) {
      const dx = c + X0 - p.x, dd = r + D0 - p.d, off = Math.hypot(dx, dd) - p.half, i = r * NX + c;
      if (off < near[i]) { near[i] = off; which[i] = ti + 1; across[i] = dx * p.dir[1] - dd * p.dir[0]; at[i] = p.s; }
    }
  });
  const isDeck = (x, d) => (x > viaduct.x0 + 5 && x < viaduct.x1 - 5 && Math.abs(d - viaduct.d) < 26) || (Math.abs(x - 24) < 34 && d > canyon.d0 && d < canyon.d1);
  for (let r = 0; r < ND; r++) for (let c = 0; c < NX; c++) {
    const i = r * NX + c, x = c + X0, d = r + D0; let y = cuts(x, d, wild(x, d));
    const n = near[i];
    if (n < 99 && !isDeck(x, d)) {
      const t = T[names[which[i] - 1]], p = t.path[at[i]], w = across[i] * -1, out = Math.max(0, n);
      // Lean the trail into its bends and give it something to rail off on the outside. Cloud Line's run-up stays level: it aims the first jump.
      const level = names[which[i] - 1] === 'sky' ? 0 : 1, lean = level * clamp(p.bend * 9, -0.2, 0.2), outside = level && Math.sign(w) === Math.sign(p.turn) ? 1 : 0, berm = outside * 2.4 * ss(0.006, 0.017, Math.abs(p.turn));
      // The nearest path point is up to half a metre away along the road: follow the grade to where this is.
      const a = t.path[Math.max(0, at[i] - 1)], b = t.path[Math.min(t.path.length - 1, at[i] + 1)], on = clamp((x - p.x) * p.dir[0] + (d - p.d) * p.dir[1], -1, 1);
      const road = p.y + ((b.y - a.y) / Math.max(1, b.s - a.s)) * on + lean * clamp(w, -p.half - 2, p.half + 2) * 0.8 + berm * ss(-1.2, 2.2, n) * ss(7.5, 3.4, n) - 0.12 * ss(-0.4, 0.6, n) * ss(2, 0.8, n) * (1 - outside);
      const reach = clamp(Math.abs(y - road) * 1.25, 7, 27);
      y = mix(road, y, ss(1.5 + 3 * ss(0.006, 0.017, Math.abs(p.turn)) * outside, reach + 2, out));
    }
    // Nothing may stand in the arches, or over the bridge.
    if (n < 99 && x > viaduct.x0 + 5 && x < viaduct.x1 - 5) y = mix(y, Math.min(y, T.easy.path[at[i]].y - 3.5), ss(24, 11, Math.abs(d - viaduct.d)));
    G[i] = y;
  }
  return { T, G, near, which, at, names };
}
export function sampler(G) {
  return (x, d) => { const fx = clamp(x - X0, 0, NX - 1.001), fd = clamp(d - D0, 0, ND - 1.001), c = Math.floor(fx), r = Math.floor(fd), u = fx - c, v = fd - r, i = r * NX + c; return (G[i] * (1 - u) + G[i + 1] * u) * (1 - v) + (G[i + NX] * (1 - u) + G[i + NX + 1] * u) * v; };
}

/** Flat triangles over the ground: tidy strips along the trails and water, loose facets everywhere else. */
export function facet({ T, G, near }) {
  const H = sampler(G), pts = [], cell = 3, grid = new Map(), R = rng(5);
  const key = (x, d) => Math.floor(x / cell) + ',' + Math.floor(d / cell);
  const put = (x, d, gap) => {
    if (x < X0 + 1 || x > X0 + NX - 2 || d < D0 + 1 || d > D0 + ND - 2) return false;
    const s = Math.ceil(gap / cell), cx = Math.floor(x / cell), cd = Math.floor(d / cell);
    for (let i = -s; i <= s; i++) for (let j = -s; j <= s; j++) for (const p of grid.get((cx + i) + ',' + (cd + j)) ?? []) if (Math.hypot(p[0] - x, p[1] - d) < gap) return false;
    const p = [x, d, H(x, d)]; pts.push(p); const k = key(x, d); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p); return true;
  };
  for (const [name, t] of Object.entries(T)) {
    for (let i = 0; i < t.path.length;) {
      const p = t.path[i], sharp = Math.abs(p.bend) > 0.008, nx = p.dir[1], nd = -p.dir[0], h = p.half;
      for (const w of [0, h, -h, h + 2.6, -h - 2.6, h + 6.5, -h - 6.5]) {
        const q = [p.x + nx * w, p.d + nd * w]; if (Math.abs(w) > h + 1 && near[Math.round(q[1] - D0) * NX + Math.round(q[0] - X0)] < Math.abs(w) - h - 1.2) continue;
        put(q[0], q[1], Math.abs(w) > h + 3 ? 3 : 1.9);
      }
      // Loose facets on the riding surface, so the light has something to catch.
      for (const w of [0.5, -0.5]) if (R() < 0.7) { const j = w * h * (0.7 + R() * 0.7), a = (R() - 0.5) * 3; put(p.x + nx * j + p.dir[0] * a, p.d + nd * j + p.dir[1] * a, 1.7); }
      let hollow = false; if (name === 'jumps') for (const j of jumps) if (!j.skip && p.d > j.d - 4 && p.d < j.d + j.gap + 14) hollow = true;
      if (name === 'jumps' && Math.abs(p.d - village.ledge) < 3) hollow = true;
      i += hollow ? 2 : sharp || (name === 'easy' && Math.abs((t.path[Math.min(t.path.length - 1, i + 8)].y - 2 * t.path[i].y + t.path[Math.max(0, i - 8)].y)) > 0.4) ? 3 : 5;
    }
  }
  for (const line of [river, gully]) for (let i = 1; i < line.length; i++) {
    const [ax, ay, ah] = line[i - 1], [bx, by, bh] = line[i], l = Math.hypot(bx - ax, by - ay), n = Math.ceil(l / 7);
    for (let k = 0; k < n; k++) { const t = k / n, h = mix(ah, bh, t), x = mix(ax, bx, t), d = mix(ay, by, t), nx = (by - ay) / l, nd = -(bx - ax) / l; for (const w of [0, h - 1, 1 - h, h + 5.5, -h - 5.5]) put(x + nx * w + (R() - 0.5) * 1.6, d + nd * w + (R() - 0.5) * 1.6, 3.2); }
  }
  // The quay is paved: a square grid, and a clean edge over the water.
  const paved = (x, d) => x > plaza.x0 - 1 && x < plaza.x1 + 1 && d > plaza.d0 + 6 && d < plaza.d1 + 9;
  for (let i = pts.length - 1; i >= 0; i--) if (paved(pts[i][0], pts[i][1])) { const p = pts[i], k = key(p[0], p[1]); grid.set(k, grid.get(k).filter(q => q !== p)); pts.splice(i, 1); }
  for (let i = 0; i <= 32; i++) { const x = plaza.x0 + (i * (plaza.x1 - plaza.x0)) / 32; for (let j = 0; j <= 11; j++) put(x, plaza.d0 + 7.5 + (j * (plaza.d1 - 0.4 - plaza.d0 - 7.5)) / 11, 1); put(x, plaza.d1 + 1.2, 1); put(x, plaza.d1 + 8.5, 1); }
  // Everywhere else: closer together where the ground turns.
  const tries = 150000;
  for (let k = 0; k < tries; k++) {
    const x = X0 + 1 + R() * (NX - 3), d = D0 + 1 + R() * (ND - 3), h = H(x, d); if (h < -8.5 && R() > 0.3) continue;
    const q = 5, turn = Math.abs(H(x + q, d) + H(x - q, d) - 2 * h) + Math.abs(H(x, d + q) + H(x, d - q) - 2 * h);
    if (paved(x, d)) continue;
    put(x, d, h < -8.5 ? (inland(x, d) > -26 ? 9 : 34) : turn > 2.2 ? 4.6 : turn > 0.9 ? 7 : 11.5);
  }
  for (const x of [X0 + 1, X0 + NX - 2]) for (let d = D0 + 1; d < D0 + ND - 1; d += 60) put(x, d, 1);
  for (const d of [D0 + 1, D0 + ND - 2]) for (let x = X0 + 1; x < X0 + NX - 1; x += 60) put(x, d, 1);
  const tri = Delaunator.from(pts, p => p[0], p => p[1]).triangles, faces = [];
  for (let i = 0; i < tri.length; i += 3) {
    let [a, b, c] = [tri[i], tri[i + 1], tri[i + 2]]; const A = pts[a], B = pts[b], C = pts[c];
    // World (x, y, -d): counter-clockwise from above.
    if ((B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]) < 0) [b, c] = [c, b];
    faces.push([a, b, c]);
  }
  return { pts, faces };
}
/** Read the triangles back onto the metre grid. Props stand on this. */
export function raster({ pts, faces }) {
  const H = new Float32Array(NX * ND).fill(-13), id = new Int32Array(NX * ND).fill(-1);
  faces.forEach(([a, b, c], f) => {
    const A = pts[a], B = pts[b], C = pts[c], det = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]); if (Math.abs(det) < 1e-9) return;
    for (let r = Math.max(0, Math.ceil(Math.min(A[1], B[1], C[1]) - D0)); r <= Math.min(ND - 1, Math.max(A[1], B[1], C[1]) - D0); r++) for (let q = Math.max(0, Math.ceil(Math.min(A[0], B[0], C[0]) - X0)); q <= Math.min(NX - 1, Math.max(A[0], B[0], C[0]) - X0); q++) {
      const x = q + X0, d = r + D0, u = ((B[1] - C[1]) * (x - C[0]) + (C[0] - B[0]) * (d - C[1])) / det, v = ((C[1] - A[1]) * (x - C[0]) + (A[0] - C[0]) * (d - C[1])) / det, w = 1 - u - v;
      if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue; H[r * NX + q] = u * A[2] + v * B[2] + w * C[2]; id[r * NX + q] = f;
    }
  });
  return { H, id };
}
/** What the tyres ride: the same facets with their creases rounded off. A crease is a kink the bike
 * would be thrown off at speed; the web game's ground has none. Rounding moves the ground a few
 * centimetres, never more than `most`, and leaves real edges (a ledge, the canyon) where they are. */
export function rounded(H, radius = 1.8, most = 0.12) {
  const R = Math.ceil(radius * 2.5), k = []; let total = 0; for (let i = -R; i <= R; i++) { k.push(Math.exp(-i * i / (2 * radius * radius))); total += k[i + R]; }
  const pass = (src, down) => { const o = new Float32Array(src.length); for (let r = 0; r < ND; r++) for (let c = 0; c < NX; c++) { let s = 0; for (let q = -R; q <= R; q++) s += k[q + R] * src[down ? clamp(r + q, 0, ND - 1) * NX + c : r * NX + clamp(c + q, 0, NX - 1)]; o[r * NX + c] = s / total; } return o; };
  const soft = pass(pass(H, false), true);
  return H.map((h, i) => { const off = soft[i] - h; return h + off / (1 + (off / (2 * most)) ** 2); });
}
