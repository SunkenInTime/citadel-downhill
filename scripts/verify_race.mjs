// The race in real browsers, against the real room server.
// Build first: npx vite build --outDir artifacts/race-dist
//   node scripts/verify_race.mjs          two riders and three bots, start to finish at full speed (about 100 s)
//   node scripts/verify_race.mjs --perf   what the rivals cost in frame time (about 25 s)
//   node scripts/verify_race.mjs --menu   from the title into a race, out again, and on to the Descent (about 40 s)
//   node scripts/verify_race.mjs --look   one rider hops between sections and takes a picture of each (about 30 s)
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), look = process.argv.includes('--look'), perf = process.argv.includes('--perf');
const out = resolve(root, 'artifacts/race'); mkdirSync(out, { recursive: true });
const rooms = Number(process.env.RACE_PORT ?? 8797), port = Number(process.env.PORT ?? 4187), base = `http://127.0.0.1:${port}/`;
const began = performance.now(), at = () => ((performance.now() - began) / 1000).toFixed(1) + ' s';
const run = (args, env = {}) => {
  const p = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', ...env } });
  p.said = '';
  for (const stream of [p.stdout, p.stderr]) stream.on('data', d => { p.said = (p.said + d).slice(-1500); });
  return p;
};
const state = `artifacts/race-server-${process.pid}`;
const procs = [
  run(['node_modules/wrangler/bin/wrangler.js', 'dev', '-c', 'server/race/wrangler.toml', '--ip', '127.0.0.1', '--port', String(rooms), '--inspector-port', '0', '--var', 'ORIGINS:*', '--persist-to', state]),
  run(['node_modules/vite/bin/vite.js', 'preview', '--bypass-lock', '--outDir', 'artifacts/race-dist', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { RACE_SERVER: `http://127.0.0.1:${rooms}` }),
];
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** Wait for a server, but give up at once if it has exited, and say what it printed. */
const up = async (url, p) => {
  for (const end = performance.now() + 15000; performance.now() < end && p.exitCode === null; await sleep(100)) {
    try { await fetch(url, { signal: AbortSignal.timeout(2000) }); return; } catch { /* starting */ }
  }
  throw new Error(`Not up: ${url} (exit ${p.exitCode})\n${p.said}`);
};
const browsers = [];
let failed = false;
try {
  await Promise.all([up(`http://127.0.0.1:${rooms}/api/race/x`, procs[0]), up(base, procs[1])]);
  const errors = [];
  async function rider(name, query) {
    // Each rider keeps a browser profile between runs, so shaders are compiled once and not every time.
    // Pass --cold to start from nothing, as a first-time visitor does.
    const profile = resolve(root, 'artifacts/race-profiles', name);
    if (process.argv.includes('--cold')) rmSync(profile, { recursive: true, force: true });
    const context = await chromium.launchPersistentContext(profile, {
      executablePath: process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, viewport: { width: 1280, height: 720 },
      args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-sandbox', ...(perf ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : [])],
    });
    browsers.push(context);
    await context.addInitScript(n => localStorage.setItem('citadel-downhill:name', n), name);
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(name + ': ' + e.message));
    page.on('console', m => { if (/^\[citadel\]/.test(m.text())) console.log(name, m.text()); if (m.type() === 'error') errors.push(name + ': ' + m.text()); });
    await page.goto(base + query);
    await page.waitForFunction(query => (query ? window.__game?.race?.client?.room : window.__telemetry?.ready) || window.__telemetry?.errors.length, query, { timeout: 90000 });
    assert.deepEqual(await page.evaluate(() => window.__telemetry.errors), []);
    console.log(name, 'took', (await page.evaluate(() => performance.now()) / 1000).toFixed(1), 's from opening the link to the lobby');
    return page;
  }
  const pilot = page => page.evaluate(() => {
    const g = window.__game, bot = g.race.debug.pilot();
    g.input.frame = o => { if (g.race.racing) Object.assign(o, bot.drive(g.course, g.s, 1 / 120)); };
  });
  const status = page => page.evaluate(() => {
    const g = window.__game, t = window.__telemetry;
    return { d: Math.round(-1240 - g.s.z), v: +g.s.speed.toFixed(1), t: +(g.race.time ?? -99).toFixed(2), run: +g.s.runTime.toFixed(2), mode: g.s.mode, slip: +g.ctx.slip.toFixed(2),
      place: g.race.debug.place, fps: t.fps, p95: t.frameMs.p95, max: t.frameMs.max, draws: t.drawCalls, tris: t.triangles, nan: t.nanCount, errors: t.errors, results: g.race.client?.room?.results ?? null,
      others: g.race.client?.room?.racers.length };
  });
  if (process.argv.includes('--menu')) {
    const page = await rider('Dara', ''), race = page.locator('.modes button', { hasText: 'Race' });
    await race.click();
    await page.waitForFunction(() => window.__game.race.client?.room, null, { timeout: 60000 });
    const code = new URL(page.url()).searchParams.get('race');
    assert.match(code, /^[A-Z]{5}$/, 'The address becomes the invite link');
    console.log('title to lobby', code, 'at', at());
    // Typing in the name box must not reach the bike or the HUD.
    await page.locator('.rc-name input').fill('');
    await page.locator('.rc-name input').pressSequentially('Hop Shaw');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__game.race.client.me?.name === 'Hop Shaw');
    assert.ok(await page.evaluate(() => window.__game.hud.visible && window.__game.race.time === null), 'Typing toggled something');
    for (const [name, width, height] of [['phone', 390, 844], ['phone-wide', 844, 390]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${out}/menu-${name}.png` });
      const box = await page.locator('.rc-card').boundingBox();
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, name + ' card runs off the screen');
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__game.race.time > 0.2, null, { timeout: 9000 });
    await page.keyboard.down('w');
    await page.waitForFunction(() => window.__game.s.speed > 8);
    await page.keyboard.press('r');
    await page.waitForFunction(() => window.__game.s.mode === 'bail');
    await page.waitForFunction(() => window.__game.s.mode === 'ground');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => window.__game.s.z);
    await page.screenshot({ path: out + '/menu-pause.png' });
    await page.waitForTimeout(300);
    assert.ok(await page.evaluate(() => window.__game.s.z) < before, 'The race carries on behind the menu');
    await page.keyboard.up('w');
    await page.click('[data-do=leave]');
    await page.waitForFunction(() => window.__game.state === 'title');
    assert.equal(new URL(page.url()).search, '');
    await page.locator('.modes button', { hasText: 'Time Attack' }).click();
    await page.keyboard.down('w');
    await page.waitForFunction(() => window.__game.s.z < -25, null, { timeout: 15000 });
    assert.ok(await page.evaluate(() => { const g = window.__game; return g.course === g.descent && g.ctx.trickGain === 1 && g.ctx.slip === 0; }), 'The Descent keeps its own course and rules');
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.querySelector('.hud-clock')).opacity), '0', 'The Descent lost its clock');
    await page.screenshot({ path: out + '/menu-descent.png' });
    await page.keyboard.up('w');
    await page.keyboard.press('Escape');
    await race.click();
    await page.waitForFunction(() => window.__game.race.client?.room, null, { timeout: 60000 });
    console.log('back in a second race at', at());
  } else if (perf) {
    const page = await rider('Dara', '?race=BCDFG');
    console.log('in the lobby at', at());
    await page.click('[data-do=ready]');
    await page.waitForFunction(() => window.__game.race.time > 0.5, null, { timeout: 9000 });
    // Sit on the line with the bots parked alongside. Alternate so drift cannot favour either side.
    const measure = shown => page.evaluate(async shown => {
      const g = window.__game, R = g.view.rivals;
      R.real ??= R.update.bind(R);
      R.update = shown ? R.real : () => R.hide();
      const wait = ms => new Promise(r => setTimeout(r, ms));
      await wait(400);
      const f0 = window.__telemetry.frames, t0 = performance.now();
      await wait(2000);
      return { ms: (performance.now() - t0) / (window.__telemetry.frames - f0), tris: window.__telemetry.triangles, draws: window.__telemetry.drawCalls };
    }, shown);
    await page.evaluate(() => { const g = window.__game; g.race.rideBots = () => {}; g.view.updateResolution = () => {}; });
    const sum = { true: [], false: [] };
    for (const shown of [true, false, true, false]) sum[shown].push(await measure(shown));
    for (const k of ['true', 'false']) console.log(k === 'true' ? '4 rivals ' : 'no rivals', (sum[k].reduce((a, r) => a + r.ms, 0) / 2).toFixed(2), 'ms/frame', JSON.stringify(sum[k]));
  } else if (look) {
    const page = await rider('Dara', '?race=BCDFG');
    console.log('in the lobby at', at());
    await page.waitForTimeout(500);
    await page.screenshot({ path: out + '/look-lobby.png' });
    await page.click('[data-do=ready]');
    await page.waitForFunction(() => window.__game.race.time > -1.6, null, { timeout: 9000 });
    await page.screenshot({ path: out + '/look-countdown.png' });
    await pilot(page);
    await page.waitForFunction(() => window.__game.race.time > 2.2);
    await page.screenshot({ path: out + '/look-start.png' });
    for (const [name, d, brave, x, up] of [['bend', 125, 1], ['fork', 350, 1], ['square', 700, 1], ['street', 756, 0], ['square2', 948, 0], ['roofs', 712, 1, -65], ['needle', 1165, 1], ['ramp', 1236, 1, -34], ['bounce', 1290, 1, -34, 9], ['bridges', 1335, 0], ['rail', 1600, 1]]) {
      await page.evaluate(([d, brave, x, up]) => {
        const g = window.__game, s = g.s, bot = g.race.debug.pilot(!!brave), t = g.race.debug.tracks[brave ? 0 : 1], m = (t.x(d + 1) - t.x(d - 1)) / 2;
        g.input.frame = o => Object.assign(o, bot.drive(g.course, g.s, 1 / 120));
        s.z = -1240 - d; s.x = x ?? t.x(d); s.y = g.course.hf.heightAt(s.x, s.z) + (up ?? 0); s.mode = up ? 'air' : 'ground'; s.heading = -Math.atan(m); s.speed = 30; s.vy = up ? 2 : 0; s.vz = -30 / Math.hypot(1, m); s.vx = x ? 0 : -m * s.vz; if (x) s.heading = 0; s.safe.length = 0; s.drifting = false; g.capeReset = true; g.view.director.reset(g.camInput(0));
      }, [d, brave, x, up]);
      await page.waitForTimeout(750);
      await page.screenshot({ path: `${out}/look-${name}.png` });
      console.log(name.padEnd(9), JSON.stringify(await status(page)));
    }
  } else {
    const code = 'HJKMN', [a, b] = await Promise.all(['Ada', 'Bo'].map(name => rider(name, '?race=' + code)));
    console.log('both in the lobby at', at());
    await a.waitForFunction(() => window.__game.race.client.room.racers.length === 2);
    await a.screenshot({ path: out + '/lobby.png' });
    await Promise.all([pilot(a), pilot(b)]);
    await a.keyboard.press('Enter'); await b.keyboard.press('Enter');
    await a.waitForFunction(() => window.__game.race.time !== null, null, { timeout: 5000 });
    console.log('countdown at', at());
    const log = [];
    let shot = 0;
    for (;;) {
      await sleep(1000);
      const [x, y] = await Promise.all([status(a), status(b)]);
      log.push([x, y]);
      if (x.t > shot * 6 + 1 && !x.results) { shot++; await Promise.all([a.screenshot({ path: `${out}/a-${String(shot).padStart(2, '0')}.png` }), b.screenshot({ path: `${out}/b-${String(shot).padStart(2, '0')}.png` })]); }
      if (log.length % 6 === 0) console.log(`t ${x.t}  Ada ${x.d} m ${x.v} m/s P${x.place} ${x.fps} fps p95 ${x.p95}ms slip ${x.slip} | Bo ${y.d} m ${y.v} m/s P${y.place} ${y.fps} fps p95 ${y.p95}ms slip ${y.slip}`);
      if ((x.results && y.results) || log.length > 130) break;
    }
    await sleep(700);
    await Promise.all([a.screenshot({ path: out + '/results.png' }), b.screenshot({ path: out + '/results-b.png' })]);
    const [x, y] = await Promise.all([status(a), status(b)]);
    console.log('results', JSON.stringify(x.results));
    assert.ok(x.results && JSON.stringify(x.results) === JSON.stringify(y.results), 'Both riders see the same results');
    assert.ok(x.results.filter(r => !r.bot).every(r => r.time > 35), 'Both riders finished');
    assert.ok(log.some(([x]) => x.place !== log[0][0].place) || log.some(([, y]) => y.place !== log[0][1].place), 'Places changed during the race');
    assert.equal(x.nan + y.nan, 0);
  }
  assert.deepEqual(errors, []);
} catch (e) { failed = true; console.error('FAIL', e.message); } finally {
  await Promise.all(browsers.map(b => b.close()));
  for (const p of procs) if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' }); else p.kill();
  await sleep(300);
  try { rmSync(resolve(root, state), { recursive: true, force: true }); } catch { /* still closing */ }
}
console.log(failed ? 'FAIL' : 'PASS', at());
process.exit(failed ? 1 : 0);
