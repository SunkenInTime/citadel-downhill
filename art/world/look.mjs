// A quick shaded map of the ground, to judge the shape before anything is built on it.
import { createRequire } from 'node:module'; import fs from 'node:fs';
const { createCanvas } = createRequire(new URL('../../roblox/package.json', import.meta.url))('@napi-rs/canvas');
import { sculpt, facet, raster, NX, ND, X0, D0 } from './terrain.mjs';
console.time('sculpt'); const s = sculpt(); console.timeEnd('sculpt'); console.time('facet'); const m = facet(s); console.timeEnd('facet'); console.time('raster'); const { H } = raster(m); console.timeEnd('raster');
console.log(m.pts.length, 'points', m.faces.length, 'faces'); let worst = 0, sum = 0, n = 0; for (let i = 0; i < H.length; i++) if (s.near[i] < -0.5) { const e = Math.abs(H[i] - s.G[i]); worst = Math.max(worst, e); sum += e; n++; } console.log('trail error mean', (sum / n).toFixed(3), 'worst', worst.toFixed(2));
for (const [k, t] of Object.entries(s.T)) { let drop = 0; for (let i = 1; i < t.path.length; i++) drop = Math.max(drop, t.path[i - 1].y - t.path[i].y); console.log(k, t.path.length, 'm,', t.path[0].y.toFixed(0), 'to', t.path.at(-1).y.toFixed(0), 'steepest', (drop * 100).toFixed(0) + '%', 'cut/fill', Math.max(...t.path.map(p => Math.abs(p.y - 0))).toFixed(0)); }
const c = createCanvas(NX, ND), g = c.getContext('2d'); 
for (const [a, b, e] of m.faces) { const A = m.pts[a], B = m.pts[b], C = m.pts[e], u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], v = [C[0] - A[0], C[1] - A[1], C[2] - A[2]], nx = u[1] * v[2] - u[2] * v[1], nd = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0], l = Math.hypot(nx, nd, nz) || 1;
  const up = Math.abs(nz) / l, li = Math.max(0, (nx * -0.5 + nd * -0.35 + Math.abs(nz) * 0.75) / l), y = (A[2] + B[2] + C[2]) / 3, cx = (A[0] + B[0] + C[0]) / 3, cd = (A[1] + B[1] + C[1]) / 3, near = s.near[Math.round(cd - D0) * NX + Math.round(cx - X0)];
  let col = y < 0 ? [40, 120, 190] : near < 0.5 ? [214, 160, 110] : up < 0.72 ? [140, 126, 150] : y > 150 ? [240, 246, 255] : y < 5.5 ? [250, 220, 150] : [120, 195, 85]; col = col.map(q => q * (0.35 + 0.8 * li));
  g.fillStyle = g.strokeStyle = `rgb(${col.map(Math.round)})`; g.beginPath(); for (const P of [A, B, C]) g.lineTo(P[0] - X0, P[1] - D0); g.closePath(); g.fill(); g.stroke(); }
fs.mkdirSync('artifacts/island/shots', { recursive: true }); fs.writeFileSync('artifacts/island/shots/map.png', c.toBuffer('image/png'));
