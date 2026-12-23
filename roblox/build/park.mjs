// The Crown Island place: the shared physics, the packed island and the Luau in roblox/park.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compile, output, root } from './compile.mjs';

const out = path.join(root, 'artifacts/park'), engine = path.join(out, 'Engine');
if (!process.argv.includes('--place-only')) {
  fs.rmSync(engine, { recursive: true, force: true });
  compile(engine);
}
// The ground, the scenery and the models, unless they are packed already.
if (!process.argv.includes('--place-only') || !fs.existsSync(path.join(root, 'artifacts/island/Data/World'))) {
  if (spawnSync(process.execPath, [path.join(root, 'art/world/pack.mjs')], { cwd: root, stdio: 'inherit' }).status !== 0) process.exit(1);
}
const local = path.join(output, 'tools/rojo/rojo.exe');
const rojo = process.env.ROJO || (process.platform === 'win32' && fs.existsSync(local) ? local : 'rojo');
const target = path.join(out, process.argv.find(a => a.endsWith('.rbxl')) ?? 'CrownIsland.rbxl');
const done = spawnSync(rojo, ['build', 'park.project.json', '-o', target], { cwd: path.join(root, 'roblox/park'), stdio: 'inherit' });
if (done.status !== 0) process.exit(1);
console.log(target, (fs.statSync(target).size / 1048576).toFixed(2), 'MiB');
