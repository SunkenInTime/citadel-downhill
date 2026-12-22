// Ground-truth verification: headless Microsoft Edge (local install, real GPU WebGPU) via playwright-core.
// 1. Captures 1920x1080 ?shot=establishing|chase|wide|air into artifacts/shots/.
// 2. Runs a live gameplay drive (steer, pump Heavy, hop Light), records telemetry into artifacts/telemetry.json.
// Usage: node scripts/verify_ground_truth.mjs [--url http://localhost:4173/] [--shots a,b] [--no-drive] [--drive-seconds 3]
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
let url = arg('--url', null);
const shots = (arg('--shots', 'establishing,chase,wide,air') || '').split(',').filter(Boolean);
const doDrive = !args.includes('--no-drive');
const driveSeconds = Number(arg('--drive-seconds', '3'));
const outDir = resolve(root, arg('--out', 'artifacts'));
mkdirSync(resolve(outDir, 'shots'), { recursive: true });

let server = null;
async function startPreview() {
  const port = 4173;
  server = spawn(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort'], { cwd: root, stdio: 'pipe' });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('preview server timeout')), 30000);
    server.stdout.on('data', (d) => { if (String(d).includes('localhost')) { clearTimeout(t); res(); } });
    server.on('exit', (c) => rej(new Error('preview exited ' + c)));
  });
  return `http://localhost:${port}/`;
}

const report = { url: null, backend: null, shots: {}, drive: null, console: [], pageErrors: [], webgpuErrors: [], pass: true, failures: [] };
const fail = (m) => { report.pass = false; report.failures.push(m); console.log('FAIL', m); };

try {
  if (!url) url = await startPreview();
  report.url = url;
  const browser = await chromium.launch({
    executablePath: EDGE,
    headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-sandbox', '--enable-features=WebGPU', '--disable-frame-rate-limit', '--disable-gpu-vsync'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

  const watch = (page, tag) => {
    page.on('console', (m) => {
      const t = m.type();
      if (t === 'error' || t === 'warning') {
        const text = m.text();
        report.console.push({ tag, type: t, text: text.slice(0, 400) });
        if (/webgpu|wgsl|validation|GPU/i.test(text) && t === 'error') report.webgpuErrors.push(text.slice(0, 400));
      }
    });
    page.on('pageerror', (e) => report.pageErrors.push({ tag, text: String(e).slice(0, 400) }));
  };

  for (const name of shots) {
    const page = await ctx.newPage();
    watch(page, 'shot:' + name);
    const t0 = Date.now();
    await page.goto(`${url}?shot=${name}`, { waitUntil: 'load' });
    try {
      await page.waitForFunction(() => window.__telemetry && (window.__telemetry.shotReady || window.__telemetry.errors.length > 0), null, { timeout: 120000 });
    } catch { fail(`shot ${name}: not ready in time`); }
    await page.waitForTimeout(400);
    const tel = await page.evaluate(() => window.__telemetry);
    const file = resolve(outDir, 'shots', `${name}.png`);
    await page.screenshot({ path: file });
    report.backend = tel.backend;
    report.shots[name] = { file, ms: Date.now() - t0, drawCalls: tel.drawCalls, drawCallsPeak: tel.drawCallsPeak, wideRenders: tel.wideRenders, triangles: tel.triangles, fps: tel.fps, frameMs: tel.frameMs, errors: tel.errors, shot: await page.evaluate(() => window.__shot) };
    console.log(`shot ${name}: ${file} draws=${tel.drawCalls} (peak ${tel.drawCallsPeak}, wide map drawn ${tel.wideRenders}x) tris=${tel.triangles} fps=${tel.fps}`);
    if (tel.errors.length) fail(`shot ${name}: ${tel.errors.join(' | ')}`);
    await page.close();
  }

  if (doDrive) {
    const page = await ctx.newPage();
    watch(page, 'drive');
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__telemetry && window.__telemetry.ready, null, { timeout: 120000 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: resolve(outDir, 'shots', 'title.png') });
    await page.locator('.modes button', { hasText: 'Time Attack' }).click();
    await page.waitForTimeout(300);
    const start = await page.evaluate(() => JSON.parse(JSON.stringify(window.__telemetry)));
    const samples = [];
    const t0 = Date.now();
    const total = driveSeconds * 1000;
    // scripted drive: pedal + steer left/right, pump with Heavy, hop with Light, a restart check at the end
    const plan = [
      [0, 'down', 'ArrowUp'], [900, 'down', 'ArrowLeft'], [1150, 'up', 'ArrowLeft'], [1250, 'down', 'ArrowRight'], [1500, 'up', 'ArrowRight'],
      [1600, 'down', 'ShiftLeft'], [2150, 'up', 'ShiftLeft'], [2170, 'press', 'Space'], [2500, 'down', 'ArrowRight'], [2700, 'up', 'ArrowRight'],
      [2750, 'down', 'ArrowLeft'], [2950, 'up', 'ArrowLeft'], [2990, 'up', 'ArrowUp'],
    ];
    let pi = 0;
    while (Date.now() - t0 < total) {
      const el = Date.now() - t0;
      while (pi < plan.length && plan[pi][0] * (total / 3000) <= el) {
        const [, act, key] = plan[pi++];
        if (act === 'down') await page.keyboard.down(key); else if (act === 'up') await page.keyboard.up(key); else await page.keyboard.press(key);
      }
      const s = await page.evaluate(() => ({ t: performance.now(), r: { ...window.__telemetry.rider }, fps: window.__telemetry.fps, draws: window.__telemetry.drawCalls, nan: window.__telemetry.nanCount }));
      samples.push(s);
      await page.waitForTimeout(100);
    }
    await page.screenshot({ path: resolve(outDir, 'shots', 'drive.png') });
    const end = await page.evaluate(() => JSON.parse(JSON.stringify(window.__telemetry)));
    // instant restart timing
    await page.keyboard.press('KeyR');
    await page.waitForTimeout(150);
    const afterR = await page.evaluate(() => ({ rider: { ...window.__telemetry.rider }, restartMs: window.__telemetry.restartMs }));
    const dz = start.rider.z - end.rider.z;
    const travelled = end.rider.distance - start.rider.distance;
    report.drive = {
      seconds: driveSeconds,
      start: start.rider, end: end.rider, distanceZ: +dz.toFixed(2), travelled: +travelled.toFixed(2), maxSpeed: Math.max(...samples.map((s) => s.r.speed)),
      modes: [...new Set(samples.map((s) => s.r.mode))],
      fps: end.fps, frameMs: end.frameMs, cpuRenderMs: end.cpuRenderMs, simTickMs: end.simTickMs, ticks: end.ticks - start.ticks,
      drawCalls: end.drawCalls, drawCallsPeak: end.drawCallsPeak, wideRenders: end.wideRenders - start.wideRenders, triangles: end.triangles, nanCount: end.nanCount, backend: end.backend,
      events: end.events.slice(-40), errors: end.errors, assetErrors: end.assetErrors, restart: afterR,
      samples: samples.map((s) => ({ z: s.r.z, speed: s.r.speed, mode: s.r.mode, fps: s.fps })),
    };
    console.log(`drive: travelled=${travelled.toFixed(1)} m, dz=${dz.toFixed(1)} m, vmax=${report.drive.maxSpeed}, fps=${end.fps}, draws=${end.drawCalls} (peak ${end.drawCallsPeak}, wide map redrawn ${end.wideRenders - start.wideRenders}x), backend=${end.backend}, nan=${end.nanCount}, restart=${afterR.restartMs} ms`);
    if (end.backend !== 'webgpu') fail('backend is not WebGPU: ' + end.backend);
    if (!(travelled > 8 && dz > 3)) fail('rider did not progress down-course');
    if (end.nanCount > 0) fail('NaN in rider snapshot');
    if (end.errors.length) fail('runtime errors: ' + end.errors.join(' | '));
    await page.close();
  }
  await browser.close();
} catch (e) {
  fail('harness: ' + (e && e.stack || e));
} finally {
  if (report.pageErrors.length) fail(`${report.pageErrors.length} page errors`);
  if (report.webgpuErrors.length) fail(`${report.webgpuErrors.length} WebGPU console errors`);
  const consoleErrors = report.console.filter((c) => c.type === 'error');
  if (consoleErrors.length) fail(`${consoleErrors.length} console errors`);
  writeFileSync(resolve(outDir, 'telemetry.json'), JSON.stringify(report, null, 2));
  console.log(report.pass ? 'PASS' : 'FAIL', '->', resolve(outDir, 'telemetry.json'));
  if (server) server.kill();
  process.exitCode = report.pass ? 0 : 1;
}
