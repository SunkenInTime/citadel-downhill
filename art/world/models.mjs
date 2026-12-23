// The finished models. Building them needs Baku, so a packed copy lives in the repo (art/models.zst)
// and anybody can build the game without it. After changing a kit: node art/world/models.mjs --save
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { zstdCompressSync, zstdDecompressSync, constants } from 'node:zlib';
const here = path.dirname(fileURLToPath(import.meta.url)), packed = path.join(here, '../models.zst'), fresh = path.join(here, '../../artifacts/island/meshes');
/** Models straight from Baku win over the packed copy. */
export function models() {
  const all = fs.existsSync(packed) ? JSON.parse(zstdDecompressSync(fs.readFileSync(packed))) : {};
  if (fs.existsSync(fresh)) for (const f of fs.readdirSync(fresh)) { const m = JSON.parse(fs.readFileSync(path.join(fresh, f), 'utf8')); all[m.name] = m; }
  return Object.values(all);
}
if (process.argv.includes('--save')) {
  const list = models().filter(m => !['Pine', 'PineSnow', 'Rock', 'Crate'].includes(m.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
  fs.writeFileSync(packed, zstdCompressSync(JSON.stringify(Object.fromEntries(list.map(m => [m.name, m]))), { params: { [constants.ZSTD_c_compressionLevel]: 19 } }));
  console.log(list.length, 'models,', Math.round(fs.statSync(packed).size / 1024), 'KB');
}
