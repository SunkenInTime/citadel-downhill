// Colour for the ground: one flat tone a facet, blended between neighbours by region, then shaded in
// the hollows. Same palette family as the models.
import { NX, ND, X0, D0, clamp, mix, ss, noise, rng, sampler } from './terrain.mjs';
import { TOP, village, plaza, lake } from './plan.mjs';
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)), C = Object.fromEntries(Object.entries({
  snow: '#cbd9ee', snowBlue: '#a9c1e6', packed: '#8db1e4', packedEdge: '#5f88cb',
  high: '#5bbd84', highLight: '#86d38f', mid: '#74c84c', midLight: '#98d052', gold: '#d39a3f', goldLight: '#dcae52', goldGreen: '#a9b04a', coast: '#8fd34f', coastLight: '#b0d65a',
  sand: '#e6c481', sandWet: '#e9bf80', bed: '#4fb9c2', bedDeep: '#2b7fae',
  rockHigh: '#9a93b8', rockHighDark: '#7d76a2', rockWarm: '#d99268', rockWarmDark: '#b9704f', rockWarmLight: '#eeb184', rockSea: '#a99cab', rockSeaDark: '#87799a',
  dirt: '#e0a869', dirtEdge: '#b97d4b', clay: '#e38a5c', clayEdge: '#bd6040', cobble: '#c9b394', cobbleEdge: '#a8927c', plank: '#cfa873', square: '#bcb6c6', squareB: '#aaa4ba', quay: '#d0b384', quayB: '#bf9d6d', river: '#4a7f97', wall: '#d9c6a4', wallB: '#c4ad8c',
}).map(([k, v]) => [k, hex(v)]));
export const tones = C;
const blend = (a, b, k) => a.map((x, i) => x + (b[i] - x) * clamp(k));

export function shade(H) { // how open the sky is at a point, 0..1
  const dirs = Array.from({ length: 12 }, (_, i) => [Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6)]), steps = [2.5, 6, 12, 22, 38];
  return (x, d, y) => { let s = 0; for (const [a, b] of dirs) { let m = 0; for (const q of steps) m = Math.max(m, (H(x + a * q, d + b * q) - y) / q); s += 1 - m / Math.sqrt(1 + m * m); } return s / dirs.length; };
}
export function paint({ T, near, which, at }, { pts, faces }, H) {
  const R = rng(17), open = shade(H), sky = pts.map(p => (p[2] < -9 ? 1 : open(p[0], p[1], p[2] + 0.15)));
  const names = Object.keys(T), colors = [];
  for (const [a, b, c] of faces) {
    const A = pts[a], B = pts[b], E = pts[c], x = (A[0] + B[0] + E[0]) / 3, d = (A[1] + B[1] + E[1]) / 3, y = (A[2] + B[2] + E[2]) / 3;
    const u = [B[0] - A[0], B[2] - A[2], -(B[1] - A[1])], v = [E[0] - A[0], E[2] - A[2], -(E[1] - A[1])], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1, up = n[1] / l;
    const i = clamp(Math.round(d - D0), 0, ND - 1) * NX + clamp(Math.round(x - X0), 0, NX - 1), off = near[i], line = which[i] ? names[which[i] - 1] : '', r = R(), w = noise(x / 26, d / 26, 40), q = noise(x / 9, d / 9, 41);
    const snowy = ss(150, 163, y + w * 9 + q * 3), town = ss(575, 625, d + w * 24) * ss(880, 845, d + w * 20), shore = ss(850, 900, d + w * 30);
    let g = blend(C.high, C.highLight, 0.5 + w * 0.6 + (r - 0.5) * 0.5);
    g = blend(g, blend(C.mid, C.midLight, 0.45 + w * 0.7 + (r - 0.5) * 0.5), ss(330, 420, d + w * 40));
    g = blend(g, blend(q > 0.35 ? C.goldGreen : C.gold, C.goldLight, 0.4 + w * 0.7 + (r - 0.5) * 0.6), town);
    g = blend(g, blend(C.coast, C.coastLight, 0.5 + w * 0.7 + (r - 0.5) * 0.4), shore);
    g = blend(g, blend(C.snow, C.snowBlue, 0.25 + q * 0.6), snowy > 0.5 ? 1 : 0);
    const band = noise(Math.floor((y + noise(x / 40, d / 40, 43) * 5) / 3.4) * 7.7, 3, 44);
    const warm = ss(300, 380, d + w * 20) * ss(900, 840, d), sea = ss(24, 4, y);
    let rock = blend(C.rockHigh, C.rockHighDark, 0.5 + band * 0.9); rock = blend(rock, blend(blend(C.rockWarm, C.rockWarmDark, band * 1.4), C.rockWarmLight, -band * 1.4), warm); rock = blend(rock, blend(C.rockSea, C.rockSeaDark, 0.5 + band), sea * (1 - warm * 0.5));
    let col = blend(g, rock, ss(0.8, 0.7, up + q * 0.03));
    if (y < 5.8 && d > 880 && up > 0.8) col = blend(col, blend(C.sand, C.sandWet, ss(1.6, 0.2, y) + (r - 0.5) * 0.2), ss(5.8, 4.2, y + w));
    if (y < 0.3) col = blend(blend(C.sandWet, C.bed, ss(0.3, -1.5, y)), C.bedDeep, ss(-2, -8, y));
    if (Math.hypot(x - lake.x, (d - lake.d) * 1.15) < lake.r + 2 && y < 143) col = blend(C.bed, C.bedDeep, ss(142, 138, y));
    if (off < 2.3 && up > 0.62) {
      const edge = off > -0.2, high = snowy > 0.5;
      let road = line === 'jumps' ? (edge ? C.clayEdge : C.clay) : edge ? C.dirtEdge : C.dirt;
      if (high) road = edge ? C.packedEdge : C.packed;
      if ((d > village.from - 8 && d < village.to + 2 && line === 'jumps') || (line === 'easy' && d > 618 && d < 735)) road = edge ? C.cobbleEdge : blend(C.cobble, C.cobbleEdge, r * 0.4);
      if (y < 6 && d > 945) road = C.plank;
      col = blend(road, blend(road, [255, 240, 200], 0.4), (r - 0.4) * 0.5);
    }
    if (Math.hypot(x, d + 4) < 60 && y > TOP - 0.8 && y < TOP + 1.4) col = r > 0.5 ? C.square : C.squareB;
    if (d > plaza.d0 - 2 && d < plaza.d1 + 1 && x > plaza.x0 && x < plaza.x1 && y > 3.6 && !(off < 0)) col = blend((Math.floor((x - plaza.x0) / 7.625) + Math.floor((d - plaza.d0 - 7.5) / 8.23)) % 2 ? C.quay : C.quayB, C.sand, Math.abs(x) > 116 || d < plaza.d0 + 8 ? 0.8 : (r - 0.5) * 0.25);
    if (d > plaza.d1 - 0.6 && d < plaza.d1 + 9 && x > plaza.x0 && x < plaza.x1 && y > -9 && up < 0.7) col = blend(C.wall, C.wallB, Math.floor((x - plaza.x0) / 7.625) % 2);
    const t = 1 + (r - 0.5) * 0.09;
    for (const [k, p] of [[a, A], [b, B], [c, E]]) {
      const s = 0.42 + 0.58 * clamp(sky[k] * 1.12), depth = [0.1, 0.09, 0.3];
      colors.push(...col.map((z, j) => clamp(Math.round((z * t * (s + (1 - s) * depth[j])) / 3) * 3, 0, 255)));
      void p;
    }
  }
  return colors;
}
