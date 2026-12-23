// Everything the game needs, as compressed text it can unpack without the network:
// Mesh (geometry), Height (the ground, one sample a metre) and World (what goes where).
import fs from 'node:fs'; import path from 'node:path'; import { zstdCompressSync, constants } from 'node:zlib';
import { build, encode, out, root } from './build.mjs';
import { NX, ND } from './terrain.mjs';
import { TOP, trails, plaza } from './plan.mjs';
const SMALL = new Set('Grass FlowersRed FlowersYellow FlowersBlue Bush BushFlower Fern Mushroom Log Stump Reeds RockA Crystal Lounger Sandcastle Barrels Crates Surfboards Bench'.split(' '));
const NEAR = /^(Pine|Oak|Autumn|Birch|Blossom|Palm|RockB|RockC|LampPost|Fence|Parasol|Stall|Well|Cart|SignArrow|Brazier|Rowboat|Buoy)/, TREE = /^(Pine|Oak|Autumn|Birch|Blossom|Palm)/;
/** From across the island a tree is a coloured diamond. */
const FAR = { Pine: [[47, 143, 107], 2.1, 0.12, 1], PineSnow: [[205, 226, 245], 1.9, 0.12, 1], Oak: [[112, 196, 76], 3, 0.32, 0.95], AutumnA: [[242, 138, 46], 3, 0.32, 0.95], AutumnB: [[221, 80, 60], 2.6, 0.32, 1], AutumnC: [[250, 200, 60], 3, 0.32, 0.95], Birch: [[165, 220, 88], 1.8, 0.35, 1], Blossom: [[255, 170, 200], 2.6, 0.35, 0.95], Palm: [[90, 190, 90], 3, 0.62, 1] };
const HIGH = { PineA: 7, PineB: 10, PineC: 14, PineSnowA: 8, PineSnowB: 10, OakA: 7.5, OakB: 8.5, AutumnA: 8, AutumnB: 9.5, AutumnC: 7.5, Birch: 9, Blossom: 6, PalmA: 8, PalmB: 11 };
export const CELL = 120;
function woods(id, list) {
  const v = [], t = [], c = [];
  for (const [m, x, y, z, yaw, s] of list) {
    const f = FAR[m] ?? FAR[Object.keys(FAR).filter(k => m.startsWith(k)).sort((a, b) => b.length - a.length)[0]], [rgb, r0, lo, hi] = f, h = HIGH[m] * s, r = r0 * s, b = v.length / 3, pine = m.startsWith('Pine');
    for (let k = 0; k < 4; k++) v.push(x + Math.cos(yaw + k * 1.571) * r, y + h * (pine ? 0.16 : (lo + hi) / 2), z + Math.sin(yaw + k * 1.571) * r); v.push(x, y + h * hi, z); if (!pine) v.push(x, y + h * lo, z);
    for (let k = 0; k < 4; k++) { const n = (k + 1) % 4, li = [1, 0.8, 0.68, 0.88][k]; t.push(b + n, b + k, b + 4); for (let q = 0; q < 3; q++) c.push(...rgb.map(a => Math.min(255, Math.round((a * li * (q === 2 ? 1.08 : 0.9)) / 4) * 4))); if (!pine) { t.push(b + k, b + n, b + 5); for (let q = 0; q < 3; q++) c.push(...rgb.map(a => Math.round((a * 0.6) / 4) * 4)); } }
  }
  return encode(id, v, t, c);
}
export function assemble(w, coins = []) {
  const cells = new Map(), always = [], signs = [], rails = [], sails = [], key = (x, z) => Math.floor(x / CELL) + '_' + Math.floor(z / CELL);
  for (const p of w.L.props) {
    if (p[0] === '@sign') { signs.push(p.slice(1)); continue; } if (p[0] === '@sails') { sails.push(p.slice(1)); continue; } if (p[0] === '@rail') { rails.push([p[1], p[2], -p[3], p[4], p[5], -p[6]]); continue; }
    const small = SMALL.has(p[0]); if (!small && !NEAR.test(p[0])) { always.push(p); continue; }
    const k = key(p[1], p[3]); if (!cells.has(k)) { const [i, j] = k.split('_').map(Number); cells.set(k, { x: (i + 0.5) * CELL, z: (j + 0.5) * CELL, near: [], small: [] }); }
    cells.get(k)[small ? 'small' : 'near'].push(p);
  }
  const meshes = [...w.meshes]; for (const [k, c] of cells) { const trees = c.near.filter(p => TREE.test(p[0])); if (trees.length) { c.far = 'Woods_' + k; meshes.push(woods(c.far, trees)); } }
  const used = new Set([...always, ...[...cells.values()].flatMap(c => [...c.near, ...c.small])].map(p => p[0])); for (const m of meshes) if (/^(Mum|Baby|Egg)/.test(m.id)) used.add(m.id); for (const m of ['BikeFrame', 'BikeTrim', 'BikeFork', 'BikeWheel', 'BikeCrank', 'BikePedal', 'Coin', 'WindmillSails', 'Gondola', 'Gull']) used.add(m);
  // What anybody sees from the start line loads first. The rest arrives while they ride.
  const first = /^(EggShell|EggMark|EggCradle|Mum)/; const soon = new Set([...used].filter(m => first.test(m)).concat(['BikeFrame', 'BikeTrim', 'BikeFork', 'BikeWheel', 'BikeCrank', 'BikePedal', 'Coin'])); for (const p of [...always, ...[...cells.values()].flatMap(c => [...c.near, ...c.small])]) if (Math.hypot(p[1], p[3] + 30) < 150) soon.add(p[0]);
  const rank = m => (m.ground || m.water || m.id === 'SeaFar' ? 0 : soon.has(m.id) ? 1 : m.id.startsWith('Woods_') ? 3 : 2);
  const keep = meshes.filter(m => m.ground || m.water || m.id.startsWith('Woods_') || used.has(m.id)).sort((a, b) => rank(a) - rank(b)), bytes = [], table = []; let at = 0;
  for (const m of keep) {
    const nv = m.v.length / 3, nt = m.t.length / 3, nc = m.rgb.length / 3; if (nv > 65535 || nc > 65535 || nt > 20000) throw Error(m.id + ' is too big');
    const b = Buffer.alloc(nv * 6 + nc * 3 + nt * 12); let o = 0;
    for (let i = 0; i < m.v.length; i++) { b.writeUInt16LE(Math.round(((m.v[i] - m.center[i % 3]) / m.size[i % 3] + 0.5) * 65535), o); o += 2; }
    for (const q of m.rgb) b[o++] = q; for (const q of m.t) { b.writeUInt16LE(q, o); o += 2; } for (const q of m.corner) { b.writeUInt16LE(q, o); o += 2; }
    table.push([m.id, at, nv, nt, nc, ...m.center.map(q => +q.toFixed(4)), ...m.size.map(q => +q.toFixed(4)), m.ground ? 1 : m.water === 'sea' ? 2 : m.water ? 3 : 0]); at += b.length; bytes.push(b);
  }
  // Heights in 2.5 mm steps (coarser and the tyres feel the grain), each as the change from its neighbour, high bytes first.
  const h = Buffer.alloc(NX * ND * 2); for (let r = 0; r < ND; r++) { let last = 0; for (let c = 0; c < NX; c++) { const q = Math.round((w.grid[r * NX + c] + 40) * 400), e = (q - last) & 0xffff; last = q; h[r * NX + c] = e >> 8; h[NX * ND + r * NX + c] = e & 255; } }
  const world = { first: keep.filter(m => rank(m) < 2).length, course: w.course, meshes: table, always, cells: [...cells.values()], signs, rails, sails, coins, cable: w.L.cable.map(p => [p[0], p[1], -p[2]]), top: TOP,
    lines: Object.entries(trails).map(([id, t]) => ({ id, name: t.name })), paths: Object.fromEntries(['easy', 'jumps'].map(k => [k, w.ground.T[k].path.filter((_, i) => i % 12 === 0).map(p => [+p.x.toFixed(1), +p.y.toFixed(1), +(-p.d).toFixed(1)])])), plaza };
  const dir = path.join(out, 'Data'); fs.rmSync(dir, { recursive: true, force: true }); const sizes = {};
  const put = (name, raw) => { const text = zstdCompressSync(raw, { params: { [constants.ZSTD_c_compressionLevel]: 19 } }).toString('base64'), n = Math.ceil(text.length / 160000), to = path.join(dir, name); fs.mkdirSync(to, { recursive: true }); for (let i = 0; i < n; i++) fs.writeFileSync(path.join(to, i + 1 + '.txt'), (i ? '' : n + ':') + text.slice(i * 160000, (i + 1) * 160000)); sizes[name] = Math.round(text.length / 1024) + ' KB'; };
  put('Mesh', Buffer.concat(bytes)); put('Height', h); put('World', Buffer.from(JSON.stringify(world)));
  console.log(keep.length, 'meshes', world.first, 'before the start,', table.reduce((a, m) => a + m[3], 0), 'unique triangles;', always.length, 'always,', cells.size, 'cells;', JSON.stringify(sizes));
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.join(root, 'art/world/pack.mjs')) { const f = path.join(root, 'art/world/coins.json'); assemble(build(), fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : []); }
