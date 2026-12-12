// Run against a built preview. Optional first argument is the site origin.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';

const output = 'artifacts/park';
mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-sandbox'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const shot = name => page.screenshot({ path: output + '/' + name + '.png' });
  const press = key => page.keyboard.press(key);
  const ready = () => page.waitForFunction(() => window.__telemetry?.ready, null, { timeout: 150000 });
  await page.goto(new URL('?park=22', process.argv[2] || 'http://localhost:4173/').href);
  await ready();
  const selected = page.locator('.park-list [aria-pressed=true]');
  assert.match(await selected.textContent(), /22/);
  await shot('picker');
  await press('Enter');
  await page.keyboard.down('w');
  await page.waitForFunction(() => window.__game.s.mode === 'air');
  await shot('spring');
  await press('r');
  await page.waitForFunction(() => window.__game.s.runTime < 1 && window.__game.s.mode === 'ground');
  await page.waitForFunction(() => window.__game.state === 'stations', null, { timeout: 60000 });
  await page.keyboard.up('w');
  await shot('finish');
  assert.match(await page.locator('.park-menu p').textContent(), /pts/);
  assert.ok(await page.evaluate(() => window.__game.s.score >= 1200), 'Crown route missed too many pickups');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('portrait');
  await selected.tap();
  await shot('touch-start');
  await page.locator('.park-bar nav button').last().tap();
  await page.waitForURL('**/?park=23', { timeout: 5000 });
  assert.equal(new URL(page.url()).searchParams.get('park'), '23');
  await shot('touch');
  await page.setViewportSize({ width: 1280, height: 800 });
  await press('Escape');
  await page.locator('.park-list button').first().click();
  for (let i = 1; i <= 30; i++) {
    if (i > 1) await press(']');
    assert.equal(new URL(page.url()).searchParams.get('park'), String(i));
    await page.waitForFunction(() => window.__game.s.runTime > 1.15);
    await shot('line-' + i);
    const { mode, speed, z } = await page.evaluate(() => window.__telemetry.rider);
    console.log(i, mode, speed, z);
    assert.ok(speed > 0 && Number.isFinite(z));
  }
  await press(']');
  assert.equal(new URL(page.url()).searchParams.get('park'), '1');
  await press('Escape');
  await press('Escape');
  await page.locator('.modes button').first().click();
  await page.keyboard.down('w');
  await page.waitForFunction(() => window.__game.s.z < -30);
  await shot('descent');
  assert.equal(await page.evaluate(() => window.__game.course === window.__game.descent), true);
  const t = await page.evaluate(() => window.__telemetry);
  assert.equal(t.backend, 'webgpu');
  assert.equal(t.nanCount, 0);
  assert.deepEqual([...errors, ...t.errors, ...t.assetErrors], []);
  console.log('Playground passed');
} finally {
  await browser.close();
}
