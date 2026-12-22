// Bundle the headless simulation once and import it. Loading the same modules one at a time through
// Vite's dev server takes about ten seconds before a test can start.
import { mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';

const root = resolve(fileURLToPath(import.meta.url), '../..');

/** `modules` maps a name to a path under src/. Returns each module's exports, sharing one copy of the sim. */
export async function loadSim(modules) {
  const id = '\0sim-entry';
  const bundle = await rolldown({
    input: id, cwd: root, logLevel: 'warn', platform: 'node',
    transform: { define: { 'import.meta.env': '{}' } },
    plugins: [{
      name: 'sim-entry',
      resolveId: source => source === id ? id : undefined,
      load: source => source === id
        ? Object.entries(modules).map(([name, path]) => `export * as ${name} from ${JSON.stringify(resolve(root, 'src', path + '.ts'))};`).join('\n')
        : undefined,
    }],
  });
  const dir = resolve(root, 'artifacts/sim-bundle');
  mkdirSync(dir, { recursive: true });
  // A name per process keeps checks that run side by side out of each other's way.
  const file = resolve(dir, `sim-${process.pid}.mjs`);
  await bundle.write({ file, format: 'esm', codeSplitting: false });
  await bundle.close();
  try { return await import(pathToFileURL(file).href); } finally { rmSync(file, { force: true }); }
}
