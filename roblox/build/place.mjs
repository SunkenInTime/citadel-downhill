import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compile, output, root } from './compile.mjs';
import { bake } from './data.mjs';
import { damask } from './damask.mjs';
import { sky } from './sky.mjs';
import { ui } from './interface.mjs';
import { models } from './models.mjs';

if (!process.argv.includes('--place-only')) {
  // A mesh can change its number of chunks when rebuilt. Rojo includes
  // every file in the generated tree, including any obsolete chunks.
  const generated = path.resolve(output, 'generated');
  if (path.relative(root, generated) !== path.join('artifacts', 'roblox', 'generated'))
    throw Error('Invalid build output');
  fs.rmSync(generated, { recursive: true, force: true });
  compile();
  await bake();
  await sky();
  await damask();
  await ui();
  await models();
}

const local = path.join(output, 'tools/rojo/rojo.exe');
const rojo = process.env.ROJO || (process.platform === 'win32' && fs.existsSync(local) ? local : 'rojo');
const target = path.join(output, 'Citadel-Downhill.rbxl');
const result = spawnSync(rojo, ['build', 'default.project.json', '-o', target], {
  cwd: path.join(root, 'roblox'), stdio: 'inherit',
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(1);
console.log(target, (fs.statSync(target).size / 1048576).toFixed(1), 'MiB');
