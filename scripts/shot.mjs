// Look-dev capture: posed ?shot= stills with optional ?debug=1&t.<name>= overrides, from headless Edge.
// Serves the current dist/ (run `npx vite build` first) on its own port, so it never collides with
// scripts/verify_ground_truth.mjs.
// Usage: node scripts/shot.mjs --out artifacts/shots/it [--dist <saved dist dir>] -v "name|shot|extra query" [-v ...]
//   e.g. node scripts/shot.mjs --out artifacts/shots/x -v "est_yaw12|establishing|debug=1&t.citYaw=12"
//   shot "live" loads the title screen instead of a posed still; shot "start" then begins a run and
//   lets the rider roll straight for --roll-ms (default 2600) before the capture.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const variants = [];
for (let i = 0; i < args.length; i++) if (args[i] === '-v') variants.push(args[i + 1].split('|'));
const outDir = resolve(arg('--out', resolve(root, 'artifacts/lookdev')));
const port = Number(arg('--port', '4181'));
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
mkdirSync(outDir, { recursive: true });

// --dist <dir> serves another build (a saved copy of dist/) instead of the project's current one
const dist = arg('--dist', null);
const server = spawn(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', ...(dist ? ['--outDir', resolve(dist).split('\\').join('/')] : [])], { cwd: root, stdio: 'pipe' });
let failed = false;
try {
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('preview server timeout')), 30000);
    server.stdout.on('data', (d) => { if (String(d).includes('localhost')) { clearTimeout(t); res(); } });
    let errOut = '';
    server.stderr.on('data', (d) => { errOut += String(d); });
    server.on('exit', (c) => rej(new Error('preview exited ' + c + ' ' + errOut.slice(0, 400))));
  });
  const browser = await chromium.launch({
    executablePath: EDGE, headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-sandbox', '--enable-features=WebGPU', '--disable-frame-rate-limit', '--disable-gpu-vsync'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  for (const [name, shot, extra = ''] of variants) {
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 300)); });
    page.on('pageerror', (e) => errs.push(String(e).slice(0, 300)));
    const live = shot === 'live' || shot === 'start';
    const q = [live ? '' : `shot=${shot}`, extra].filter(Boolean).join('&');
    await page.goto(`http://localhost:${port}/?${q}`, { waitUntil: 'load' });
    const ready = live ? 'ready' : 'shotReady';
    try {
      await page.waitForFunction((k) => window.__telemetry && (window.__telemetry[k] || window.__telemetry.errors.length > 0), ready, { timeout: 120000 });
    } catch { errs.push('not ready in time'); }
    await page.waitForTimeout(live ? 800 : 400);
    if (shot === 'start') {
      // the first seconds of a run, hands off: the rider rolls straight down the fall line from the start gate
      await page.locator('.modes button', { hasText: 'Time Attack' }).click();
      await page.keyboard.down('ArrowUp');
      await page.waitForTimeout(Number(arg('--roll-ms', '2600')));
      await page.keyboard.up('ArrowUp');
    }
    const tel = await page.evaluate(() => window.__telemetry);
    await page.screenshot({ path: resolve(outDir, `${name}.png`) });
    const all = [...errs, ...tel.errors];
    if (all.length) failed = true;
    console.log(`${name}: draws=${tel.drawCalls} tris=${tel.triangles} fps=${tel.fps} p95=${tel.frameMs.p95}${all.length ? ' ERRORS ' + all.join(' | ') : ''}`);
    await page.close();
  }
  await browser.close();
} catch (e) {
  failed = true;
  console.log('harness:', e && e.stack || e);
} finally {
  server.kill();
  process.exitCode = failed ? 1 : 0;
}
