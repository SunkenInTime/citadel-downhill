// The sea, the lake, the river. Flat painted facets like everything else: foam where it meets the
// land, turquoise in the shallows, blue beyond. Roblox's own water cost more to draw than the whole island.
import { clamp, mix, ss, noise, rng, inland, LAKE_Y } from './terrain.mjs';
import { lake, river } from './plan.mjs';
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)), FOAM = hex('#f2fdff'), SHALLOW = hex('#6fe3dc'), MID = hex('#2fb9dd'), DEEP = hex('#2688cf'), FAR = hex('#2a7cc4');
const blend = (a, b, k) => a.map((x, i) => x + (b[i] - x) * clamp(k)), q = c => c.map(x => clamp(Math.round(x / 2) * 2, 0, 255));
export const TILE = 600; // metres: a part may be 2048 studs across at most
export function sea(H, encode) {
  const out = [], place = [], R = rng(31);
  const wave = (x, d) => 0.34 * noise(x / 19, d / 19, 90) + 0.2 * noise(x / 8, d / 8, 91);
  for (let i = -1; i < 1; i++) for (let j = -1; j < 2; j++) {
    const x0 = i * TILE, d0 = j * TILE + 60, step = 12.5, n = TILE / step, v = [], t = [], c = [], pts = [];
    for (let r = 0; r <= n; r++) for (let k = 0; k <= n; k++) { const edge = r === 0 || k === 0 || r === n || k === n, x = x0 + k * step + (edge ? 0 : (R() - 0.5) * step * 0.62), d = d0 + r * step + (edge ? 0 : (R() - 0.5) * step * 0.62); pts.push([x, d, edge ? 0 : wave(x, d)]); }
    const ids = new Map(), id = p => { if (!ids.has(p)) { ids.set(p, ids.size); v.push(pts[p][0], pts[p][2], -pts[p][1]); } return ids.get(p); };
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) {
      const a = r * (n + 1) + k, b = a + 1, e = a + n + 1, f = e + 1;
      for (const tri of (r + k) % 2 ? [[a, b, e], [b, f, e]] : [[a, b, f], [a, f, e]]) {
        const depth = tri.map(p => H(pts[p][0], pts[p][1])); if (Math.min(...depth) > 1.2) continue;
        // (x, y, -d): turn it to face up
        const [A, B, C] = tri.map(p => pts[p]), up = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]) < 0 ? tri : [tri[0], tri[2], tri[1]]; const flip = [up[0], up[2], up[1]];
        const tone = 1 + (R() - 0.5) * 0.07;
        for (const p of flip) { const e0 = -inland(pts[p][0], pts[p][1]) , h = H(pts[p][0], pts[p][1]); let col = blend(SHALLOW, MID, ss(4, 42, e0)); col = blend(col, DEEP, ss(40, 190, e0)); col = blend(col, FAR, ss(180, 330, e0)); if (h > -1.6) col = blend(col, FOAM, ss(-1.6, -0.3, h)); t.push(id(p)); c.push(...q(col.map(x => x * tone))); }
      }
    }
    if (t.length) out.push({ ...encode(`Sea_${i + 1}${j + 1}`, v, t, c), water: 'sea' });
  }
  { // open water, one tile used everywhere else
    const v = [], t = [], c = [], n = 12, s = TILE / n; for (let r = 0; r <= n; r++) for (let k = 0; k <= n; k++) { const edge = r === 0 || k === 0 || r === n || k === n; v.push(k * s - TILE / 2 + (edge ? 0 : (R() - 0.5) * s * 0.5), edge ? 0 : (R() - 0.5) * 1.6, r * s - TILE / 2 + (edge ? 0 : (R() - 0.5) * s * 0.5)); }
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) { const a = r * (n + 1) + k, b = a + 1, e = a + n + 1, f = e + 1; for (const tri of [[a, e, b], [b, e, f]]) { const col = q(FAR.map(x => x * (1 + (R() - 0.5) * 0.08))); t.push(...tri); c.push(...col, ...col, ...col); } }
    out.push(encode('SeaFar', v, t, c)); for (let i = -4; i < 4; i++) for (let j = -4; j < 6; j++) if (!(i >= -1 && i < 1 && j >= -1 && j < 2)) place.push(['SeaFar', (i + 0.5) * TILE, 0, -((j + 0.5) * TILE + 60), 0, 1, '', 0]);
  }
  { // the lake
    const v = [lake.x, LAKE_Y - 0.4, -lake.d], t = [], c = [], n = 22, rings = [0.45, 0.8, 1.14]; for (const k of rings) for (let i = 0; i < n; i++) { const a = ((i + k) / n) * Math.PI * 2, r = (lake.r + 4) * k * (1 + (R() - 0.5) * 0.06); v.push(lake.x + Math.cos(a) * r, LAKE_Y - 0.4 + (R() - 0.5) * 0.24, -(lake.d + (Math.sin(a) * r) / 1.15)); }
    const tone = [hex('#48c3e6'), hex('#5fd2ea'), hex('#8ee9ee'), FOAM], add = (tri, ks) => { t.push(...tri); const m = 1 + (R() - 0.5) * 0.08; for (const k of ks) c.push(...q(tone[k].map(x => x * m))); };
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; add([0, 1 + j, 1 + i], [0, 1, 1]); for (let r = 0; r < 2; r++) { const a = 1 + r * n + i, b = 1 + r * n + j, e = a + n, f = b + n; add([a, b, f], [r + 1, r + 1, r + 2]); add([a, f, e], [r + 1, r + 2, r + 2]); } }
    // Counter-clockwise from above, whichever way the ring ran.
    for (let i = 0; i < t.length; i += 3) { const [A, B, C] = [0, 1, 2].map(k => [v[t[i + k] * 3], v[t[i + k] * 3 + 2]]); if ((B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]) < 0) { [t[i + 1], t[i + 2]] = [t[i + 2], t[i + 1]]; for (let k = 0; k < 3; k++) [c[i * 3 + 3 + k], c[i * 3 + 6 + k]] = [c[i * 3 + 6 + k], c[i * 3 + 3 + k]]; } }
    out.push({ ...encode('Lake', v, t, c), water: 'still' });
  }
  { // the river: a ribbon down the canyon floor, white where it falls
    const pts = []; for (let i = 1; i < river.length; i++) { const [ax, ay, ah] = river[i - 1], [bx, by, bh] = river[i], l = Math.hypot(bx - ax, by - ay), n = Math.ceil(l / 9); for (let k = 0; k < n; k++) { const u = k / n; pts.push([mix(ax, bx, u), mix(ay, by, u), mix(ah, bh, u) * 0.86 + 1, (bx - ax) / l, (by - ay) / l]); } }
    let y = LAKE_Y - 0.5; const v = [], t = [], c = [], fall = []; for (const p of pts) { const bed = Math.min(H(p[0], p[1]), H(p[0] + p[4] * 3, p[1] - p[3] * 3), H(p[0] - p[4] * 3, p[1] + p[3] * 3)) + 1.1, was = y; y = Math.min(y, Math.max(bed, 0.2)); fall.push(was - y); for (const s of [-1, 0, 1]) v.push(p[0] + p[4] * p[2] * s, y + (s ? 0 : 0.25), -(p[1] - p[3] * p[2] * s)); }
    for (let i = 0; i < pts.length - 1; i++) for (const s of [0, 1]) { const a = i * 3 + s, b = a + 1, e = a + 3, f = b + 3, white = ss(1.5, 5, fall[i + 1]); for (const tri of [[a, e, b], [b, e, f]]) { const A = [v[tri[0] * 3], v[tri[0] * 3 + 2]], B = [v[tri[1] * 3], v[tri[1] * 3 + 2]], C = [v[tri[2] * 3], v[tri[2] * 3 + 2]]; const w = (B[1] - A[1]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[1] - A[1]) < 0 ? [tri[0], tri[2], tri[1]] : tri; const col = q(blend(blend(MID, SHALLOW, R()), FOAM, white * 0.85 + R() * 0.2).map(x => x)); t.push(...w); c.push(...col, ...col, ...col); } }
    out.push({ ...encode('River', v, t, c), water: 'still' });
  }
  return { meshes: out, place };
}
