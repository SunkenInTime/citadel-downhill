// Builds Crown Island: ground, course and scenery, written as compact data for the game and as a
// plain place for a quick look. node art/world/build.mjs
import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { sculpt, facet, raster, rounded, sampler, smoothTable, NX, ND, X0, D0 } from './terrain.mjs';
import { spine } from './plan.mjs';
import { layout } from './course.mjs'; import { plant } from './plant.mjs'; import { paint } from './paint.mjs'; import { models } from './models.mjs'; import { sea } from './sea.mjs';
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), out = path.join(root, 'artifacts/island');
export function build({ quick = false } = {}) {
  const ground = sculpt(), tris = facet(ground), { H: facets } = raster(tris), H = sampler(facets), grid = rounded(facets);
  // The hill's own fall, every 10 m: a landing pays back speed for it.
  const base = Array.from({ length: Math.ceil(ND / 10) + 1 }, (_, i) => +smoothTable(spine, D0 + i * 10, 40).toFixed(2));
  const L = layout({ T: ground.T, H }); const course = () => ({ nx: NX, nz: ND, x0: X0, z0: -D0, start: { x: 0, y: 200, z: 0, heading: 0 }, base, decks: L.decks, rails: L.rails, items: L.items, posts: L.posts, blocks: L.blocks });
  if (quick) return { ground, grid, H, L, course: course() };
  const counts = plant(L, ground, H);
  const colors = paint(ground, tris, H), meshes = chunks(tris, colors);
  for (const m of models()) meshes.push(encode(m.name, m.v, m.t, m.c));
  const water = sea(H, encode); meshes.push(...water.meshes); L.props.push(...water.place);
  const have = new Set(meshes.map(m => m.id)), missing = [...new Set(L.props.map(p => p[0]).filter(m => m[0] !== '@' && !have.has(m)))];
  return { ground, grid, H, L, counts, meshes, missing, course: course() };
}
/** One mesh: positions about the middle of its box, shared colours, two index lists. */
export function encode(id, v, t, c) {
  const lo = [0, 1, 2].map(k => { let m = Infinity; for (let i = k; i < v.length; i += 3) m = Math.min(m, v[i]); return m; }), hi = [0, 1, 2].map(k => { let m = -Infinity; for (let i = k; i < v.length; i += 3) m = Math.max(m, v[i]); return m; });
  const size = hi.map((h, k) => Math.max(h - lo[k], 0.001)), center = hi.map((h, k) => (h + lo[k]) / 2), pal = new Map(), corner = [], rgb = [];
  for (let i = 0; i < c.length; i += 3) { const key = (c[i] << 16) | (c[i + 1] << 8) | c[i + 2]; if (!pal.has(key)) { pal.set(key, pal.size); rgb.push(c[i], c[i + 1], c[i + 2]); } corner.push(pal.get(key)); }
  return { id, v, t, corner, rgb, size, center };
}
function chunks({ pts, faces }, colors) {
  const tile = 190, bins = new Map();
  faces.forEach((f, i) => { const y = Math.max(...f.map(k => pts[k][2])); if (y < -9.5) return; const x = (pts[f[0]][0] + pts[f[1]][0] + pts[f[2]][0]) / 3, d = (pts[f[0]][1] + pts[f[1]][1] + pts[f[2]][1]) / 3, k = Math.floor((x - X0) / tile) + '_' + Math.floor((d - D0) / tile); if (!bins.has(k)) bins.set(k, []); bins.get(k).push(i); });
  return [...bins].map(([k, list]) => { const ids = new Map(), v = [], t = [], c = []; for (const i of list) faces[i].forEach((p, j) => { if (!ids.has(p)) { ids.set(p, ids.size); v.push(pts[p][0], pts[p][2], -pts[p][1]); } t.push(ids.get(p)); c.push(colors[i * 9 + j * 3], colors[i * 9 + j * 3 + 1], colors[i * 9 + j * 3 + 2]); }); return { ...encode('Ground_' + k, v, t, c), ground: true }; });
}
