// What makes speed visible: small things close to the wheels. Ruts and chips painted into the trails, tufts and
// stones along their edges, a stake with the line's colour every few metres, and three coloured paths over the
// summit to the gates. All of it is baked into the ground tiles, so it costs triangles and no draw calls.
import { clamp, mix, ss, noise, rng, NX, ND, X0, D0 } from './terrain.mjs';
import { village, viaduct, canyon, plaza, TOP } from './plan.mjs';
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const TINT = { easy: hex('#35c46a'), jumps: hex('#ff8f34'), sky: hex('#9a62f5') };
const scale = (c, k) => c.map(v => clamp(Math.round(v * k), 0, 255));

/** Triangles as { p: [[x, y, d] x3], c: [r, g, b] }. */
export function detail({ T, near }, H, C) {
  const R = rng(91), out = [];
  const off = (x, d) => near[clamp(Math.round(d - D0), 0, ND - 1) * NX + clamp(Math.round(x - X0), 0, NX - 1)];
  // Seen from above, whichever way round the corners come.
  const flat = (pts, c, up = 0.05) => { const q = pts.map(([x, d]) => [x, H(x, d) + up, d]); for (let i = 1; i < q.length - 1; i++) { const [a, b, e] = [q[0], q[i], q[i + 1]], turn = (b[0] - a[0]) * (e[2] - a[2]) - (b[2] - a[2]) * (e[0] - a[0]); out.push({ p: turn > 0 ? [a, b, e] : [a, e, b], c }); } };
  const solid = (pts, tris, mid, c) => { for (const [i, j, k, tone = 1] of tris) { let [a, b, e] = [pts[i], pts[j], pts[k]]; const u = b.map((v, n) => v - a[n]), w = e.map((v, n) => v - a[n]); u[2] *= -1; w[2] *= -1; const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], o = a.map((v, q) => v - mid[q]); o[2] *= -1; if (n[0] * o[0] + n[1] * o[1] + n[2] * o[2] < 0) [b, e] = [e, b]; out.push({ p: [a, b, e], c: scale(c, tone) }); } };
  const deck = (x, d) => (x > viaduct.x0 - 1 && x < viaduct.x1 + 1 && Math.abs(d - viaduct.d) < 14) || (Math.abs(x - 24) < 30 && d > canyon.d0 - 3 && d < canyon.d1 + 2) || (Math.abs(x - village.x) < 7.5 && d > village.ledge && d < village.to);
  const ground = (name, x, d) => {
    const y = H(x, d);
    if (y > 152) return 'snow'; if (y < 6 && d > 945) return 'plank';
    if ((name === 'jumps' && d > village.from - 8 && d < village.to + 2) || (name === 'easy' && d > 618 && d < 735)) return 'cobble';
    return name === 'jumps' ? 'clay' : 'dirt';
  };
  const base = { snow: C.packed, clay: C.clay, dirt: C.dirt, cobble: C.cobble, plank: C.plank };

  for (const name of ['easy', 'jumps']) {
    const { path } = T[name];
    let nextStake = 4, nextTuft = [2, 4];
    for (let i = 4; i < path.length - 4; i++) {
      const p = path[i], [dx, dd] = p.dir, nx = dd, nd = -dx, at = (w, a) => [p.x + nx * w + dx * a, p.d + nd * w + dd * a];
      // ---- on the trail: long thin marks lying the way you ride
      for (let n = R() < 0.62 ? 2 : 1; n > 0; n--) {
        const w = (R() * 2 - 1) * (p.half - 0.5), [x, d] = at(w, R()); if (off(x, d) > -0.4 || deck(x, d) || d > plaza.d0) continue;
        const kind = ground(name, x, d), long = 0.5 + R() * 1.3, wide = 0.14 + R() * 0.32, dark = R() < 0.68, k = dark ? 0.86 - R() * 0.1 : 1.1 + R() * 0.06, skew = (R() - 0.5) * 0.25;
        flat([at(w - wide / 2, -long * 0.32), at(w + skew, -long / 2), at(w + wide / 2, -long * 0.1), at(w + skew * 0.4, long / 2)], scale(base[kind], k));
      }
      // ---- the two lines everybody takes, worn a little darker
      if (i % 3 === 0) for (const w of [-0.55, 0.6]) {
        const wob = noise(i / 21, 3, 8) * 1.6, a = at(w + wob, 0); if (off(...a) > -1 || deck(...a) || a[1] > plaza.d0 || R() < 0.25) continue;
        flat([at(w + wob - 0.11, -1), at(w + wob + 0.11, -0.9), at(w + wob + 0.1, 1), at(w + wob - 0.09, 0.9)], scale(base[ground(name, ...a)], 0.88), 0.045);
      }
      // ---- both edges
      for (const s of [-1, 1]) {
        const e = s > 0 ? 1 : 0;
        if (i >= nextTuft[e]) {
          nextTuft[e] = i + 2.4 + R() * 2.6;
          const [x, d] = at(s * (p.half + 0.35 + R() * 1.1), R()); if (off(x, d) > 0.1 && off(x, d) < 2.4 && !deck(x, d) && d < plaza.d0) {
            const y = H(x, d) - 0.04, kind = ground(name, x, d);
            if (kind === 'snow' || R() < 0.3) { // a lump of snow, or a stone
              const r = 0.2 + R() * 0.26, h = r * (0.7 + R() * 0.5), a0 = R() * 6, ring = [0, 1, 2, 3].map(q => [x + Math.cos(a0 + q * 1.57) * r * (0.8 + R() * 0.4), y, d + Math.sin(a0 + q * 1.57) * r * (0.8 + R() * 0.4)]), top = [x + (R() - 0.5) * r * 0.5, y + h, d + (R() - 0.5) * r * 0.5];
              solid([...ring, top], [[0, 1, 4, 1], [1, 2, 4, 0.86], [2, 3, 4, 0.76], [3, 0, 4, 0.92]], [x, y, d], kind === 'snow' ? (R() < 0.75 ? hex('#e4edf8') : hex('#8b86b4')) : hex(kind === 'clay' ? '#a8674c' : '#a3948c'));
            } else { // blades
              const c = hex(d > 575 && d < 845 ? (R() < 0.5 ? '#d9a43c' : '#b08a3a') : R() < 0.5 ? '#4fae3c' : '#7bcb48');
              for (let q = 0; q < 5; q++) { const a = R() * 6.28, r = 0.12 + R() * 0.2, h = 0.32 + R() * 0.34, bx = x + Math.cos(a) * r, bd = d + Math.sin(a) * r, t = [bx + Math.cos(a) * 0.16, y + h, bd + Math.sin(a) * 0.16], u = -Math.sin(a) * 0.07, v = Math.cos(a) * 0.07, tone = 0.84 + R() * 0.3; for (const f of [1, -1]) { const A = [bx + u, y, bd + v], B = [bx - u, y, bd - v]; out.push({ p: f > 0 ? [A, B, t] : [B, A, t], c: scale(c, tone) }); } }
            }
          }
        }
      }
      if (i >= nextStake) { // stakes in pairs, so the road reads as a corridor
        nextStake = i + 9;
        for (const s of [-1, 1]) {
          const [x, d] = at(s * (p.half + 1.5), 0); if (off(x, d) < 1 || deck(x, d) || d > plaza.d0 - 4 || p.s < 10) continue;
          const y = H(x, d) - 0.1, r = 0.075, box = (y0, y1, q) => [[-q, y0, -q], [q, y0, -q], [q, y0, q], [-q, y0, q], [-q, y1, -q], [q, y1, -q], [q, y1, q], [-q, y1, q]].map(([a, b, c]) => [x + a, b, d + c]);
          const sides = [[0, 1, 5, 1], [0, 5, 4, 1], [1, 2, 6, 0.86], [1, 6, 5, 0.86], [2, 3, 7, 0.78], [2, 7, 6, 0.78], [3, 0, 4, 0.92], [3, 4, 7, 0.92]], lid = [[4, 5, 6, 1.1], [4, 6, 7, 1.1]];
          solid(box(y, y + 0.72, r), sides, [x, y + 0.36, d], hex('#5b4660')); solid(box(y + 0.72, y + 1.06, r * 1.25), [...sides, ...lid], [x, y + 0.89, d], TINT[name]);
        }
      }
    }
  }
  // ---- over the summit: packed snow with a coloured edge, from where you stand to each gate and through it
  for (const [name, gate] of [['easy', -32], ['jumps', 0], ['sky', 32]]) {
    const line = d => gate * ss(-2, 30, d), step = 2;
    for (let d = 4; d < 46; d += step) {
      const a = line(d), b = line(d + step), w = 3.6; if (Math.abs(H(a, d) - TOP) > 2.5) continue;
      // The three run together near the start: only draw what is this line's own.
      const lo = gate > 0 ? Math.max(a - w, gate ? 3.6 : -99) : a - w, hi = gate < 0 ? Math.min(a + w, -3.6) : a + w; if (hi - lo < 0.6) continue;
      const lo2 = gate > 0 ? Math.max(b - w, 3.6) : b - w, hi2 = gate < 0 ? Math.min(b + w, -3.6) : b + w, k = 1 + (R() - 0.5) * 0.08, m = (lo + hi) / 2, m2 = (lo2 + hi2) / 2;
      flat([[lo, d], [m, d], [m2, d + step], [lo2, d + step]], scale(C.packed, k), 0.04); flat([[m, d], [hi, d], [hi2, d + step], [m2, d + step]], scale(C.packed, k * 0.97), 0.04);
      for (const [e, e2] of [[lo, lo2], [hi, hi2]]) if (Math.round(d / step) % 3) flat([[e - 0.22, d + 0.1], [e + 0.22, d + 0.1], [e2 + 0.22, d + step - 0.1], [e2 - 0.22, d + step - 0.1]], TINT[name], 0.06);
      if (Math.round(d / step) % 4 === 2 && d > 12) { const c = (a + b) / 2, h = d + 1; flat([[c - 1, h - 0.9], [c, h + 0.1], [c, h + 0.8], [c - 1, h - 0.2]], TINT[name], 0.065); flat([[c, h + 0.1], [c + 1, h - 0.9], [c + 1, h - 0.2], [c, h + 0.8]], scale(TINT[name], 0.92), 0.065); }
    }
  }
  return out;
}
