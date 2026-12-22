// Drive the real room server with several riders. Every scenario has its own room, so all of them
// run at once against one local server.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSim } from './lib_sim.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.RACE_PORT ?? 8799), base = `http://127.0.0.1:${port}`;
const began = performance.now();
const { net, wire, state } = await loadSim({ net: 'net/RaceClient', wire: 'net/protocol', state: 'sim/RiderState' });
const server = spawn(process.execPath, [resolve(root, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '-c', 'server/race/wrangler.toml',
  '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', '0', '--var', 'FASTEST:0.2', '--var', 'READY_MS:2500', '--var', 'ORIGINS:*', '--persist-to', `artifacts/race-server-${process.pid}`],
  { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
let output = '';
server.stdout.on('data', d => output += d);
server.stderr.on('data', d => output += d);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(check, what, ms = 9000) {
  for (const end = performance.now() + ms; performance.now() < end; await sleep(15)) { const v = check(); if (v) return v; }
  assert.fail('Timed out: ' + what);
}
const open = [];
async function join(code, name) {
  const c = new net.RaceClient(base, code, name);
  open.push(c);
  await until(() => c.room || c.reason, name + ' joins');
  return c;
}
const ready = (...all) => all.forEach(c => c.send({ t: 'ready', on: true }));
const racing = (...all) => until(() => all.every(c => c.raceTime() !== null && c.raceTime() > 0.3), 'the start', 8000);

const scenarios = {
  async 'a full race with two people'() {
    const code = wire.newCode(), a = await join(code, 'Ada'), b = await join(code, '<b>Bo</b>');
    await until(() => a.room.racers.length === 2, 'both listed');
    assert.equal(b.me.name, 'bBob', 'Markup is stripped from names');
    ready(a);
    await sleep(150);
    assert.equal(a.raceTime(), null, 'One ready rider must not start the race');
    ready(b);
    await until(() => a.raceTime() !== null && b.raceTime() !== null, 'countdown');
    assert.ok(Math.abs(a.raceTime() - b.raceTime()) < 0.03, 'Clocks agree');
    assert.equal(a.room.racers.length, wire.MIN_FIELD, 'Bots fill the field');
    const late = await join(code, 'Late');
    assert.ok(!late.me.racing, 'A late arrival waits for the next race');
    await racing(a, b);
    // Poses arrive intact and on time, including the host's bots.
    const bot = a.room.racers.find(r => r.bot).slot, got = state.emptySnapshot();
    for (let i = 0; i < 10; i++) {
      const s = state.emptySnapshot(), t = a.raceTime();
      Object.assign(s, { x: -34, y: 100, z: -1560 - 20 * t, vz: -20, speed: 20 });
      a.sendPose(a.room.you, t, s); a.sendPose(bot, t, { ...s, x: -20 });
      b.sendPose(a.room.you, t, { ...s, x: 999 }); // Bo cannot speak for Ada
      await sleep(50);
    }
    assert.ok(b.pose(a.room.you, b.raceTime(), got) && got.x === -34);
    const lag = Math.abs(got.z - (-1560 - 20 * (b.raceTime() - 0.13)));
    assert.ok(lag < 1.5, 'Rival drawn ' + lag.toFixed(2) + ' m from where it was');
    assert.ok(b.pose(bot, b.raceTime(), got) && got.x === -20, 'Bots are relayed');
    assert.ok(late.pose(a.room.you, late.raceTime(), got), 'A waiting rider can watch');
    // The earliest touch on a bridge wins, whoever reports first.
    const t = a.raceTime();
    a.send({ t: 'fall', i: 0, at: t }); await until(() => b.falls.get(0) === t, 'bridge falls');
    b.send({ t: 'fall', i: 0, at: t - 0.2 }); await until(() => a.falls.get(0) === t - 0.2, 'earlier touch wins');
    b.send({ t: 'fall', i: 1, at: t + 60 }); b.send({ t: 'finish', slot: b.room.you, time: 0.01 }); b.send({ t: 'finish', slot: a.room.you, time: t });
    await sleep(150);
    assert.ok(!a.falls.has(1) && a.room.startAt !== null, 'Impossible reports are ignored');
    // A bot's finish arrives first, but Ada crossed before it.
    let order = []; b.onFinish = m => { order = m.order; };
    const crossed = a.raceTime();
    a.send({ t: 'finish', slot: bot, time: crossed + 0.1 });
    await until(() => order.length === 1, 'first home');
    a.send({ t: 'finish', slot: a.room.you, time: crossed });
    await until(() => order.length === 2, 'second home');
    assert.deepEqual(order, [a.room.you, bot], 'A late report still takes its true place');
    b.send({ t: 'finish', slot: b.room.you, time: b.raceTime() });
    await until(() => b.room.results, 'results');
    assert.deepEqual(b.room.results.filter(r => !r.bot).map(r => r.name), ['Ada', 'bBob']);
    assert.ok(b.room.results.slice(3).every(r => r.bot && r.time === null));
    const fresh = await join(code, 'Fresh');
    assert.ok(a.me.ran && !late.me.ran && !fresh.me.ran, 'Only the riders who raced own a result');
    fresh.close();
    await until(() => a.room.racers.length === 3, 'the newcomer leaves');
    ready(a, b, late);
    await until(() => late.raceTime() !== null, 'a rematch includes the late arrival');
    assert.ok(late.me.racing && late.falls.size === 0);
  },
  async 'one person against bots'() {
    const a = await join(wire.newCode(), 'Solo');
    ready(a); await racing(a);
    const bot = a.room.racers.find(r => r.bot).slot;
    a.send({ t: 'finish', slot: bot, time: a.raceTime() });
    a.send({ t: 'finish', slot: a.room.you, time: a.raceTime() });
    await until(() => a.room.results, 'results');
    assert.equal(a.room.results.filter(r => r.time !== null).length, 2);
  },
  async 'the host leaves mid-race'() {
    const code = wire.newCode(), a = await join(code, 'Host'), b = await join(code, 'Next');
    ready(a, b); await racing(a, b);
    const bot = b.room.racers.find(r => r.bot).slot;
    a.close();
    await until(() => b.isHost && b.room.racers.length === wire.MIN_FIELD - 1, 'hand over');
    b.send({ t: 'finish', slot: bot, time: b.raceTime() });
    b.send({ t: 'finish', slot: b.room.you, time: b.raceTime() });
    await until(() => b.room.results, 'results');
    assert.equal(b.room.results.filter(r => r.time !== null).length, 2, 'The new host speaks for the bots');
  },
  async 'the last unready rider leaves'() {
    const code = wire.newCode(), a = await join(code, 'Set'), b = await join(code, 'Idle');
    ready(a); await sleep(100);
    b.send({ t: 'name', name: 'Renamed' });
    await until(() => a.room.racers.some(r => r.name === 'Renamed'), 'new name');
    assert.equal(a.raceTime(), null, 'Changing a name keeps your seat');
    b.close();
    await until(() => a.raceTime() !== null, 'start');
  },
  async 'a rider who never gets ready'() {
    const code = wire.newCode(), a = await join(code, 'Set'), b = await join(code, 'Away');
    ready(a); await until(() => b.leavesIn !== null, 'the clock starts');
    a.send({ t: 'ready', on: false }); await until(() => b.room.goAt === null, 'nobody is ready, so it stops');
    ready(a); await until(() => a.raceTime() !== null, 'the race leaves without them', 4500);
    await until(() => b.room.startAt !== null, 'they hear about it');
    assert.ok(a.me.racing && !b.me.racing && a.isHost);
    assert.equal(a.room.racers.filter(r => r.racing).length, wire.MIN_FIELD);
    await racing(a);
    a.send({ t: 'finish', slot: a.room.you, time: a.raceTime() });
    await until(() => b.room.results, 'the race ends without waiting for them');
    assert.ok(b.room.results.every(r => r.name !== 'Away'));
  },
  async 'a ninth rider'() {
    const code = wire.newCode();
    const all = await Promise.all(Array.from({ length: 8 }, (_, i) => join(code, 'R' + i)));
    assert.equal(new Set(all.map(c => c.room.you)).size, 8, 'Everyone gets a slot of their own');
    assert.equal((await join(code, 'Ninth')).reason, 'full');
    all[3].close();
    await until(() => all[0].room.racers.length === 7, 'seat freed');
    assert.equal((await join(code, 'Tenth')).room.you, all[3].room.you);
  },
  async 'quick race and bad requests'() {
    const quick = async () => (await (await fetch(base + '/api/race/quick')).json()).code;
    const [x, y] = await Promise.all([quick(), quick()]);
    assert.ok(wire.isCode(x) && x === y, 'Two riders looking for a race meet');
    const p = await join(x, 'Early');
    assert.equal(await quick(), x, 'A waiting rider is still findable');
    ready(p);
    await until(() => p.raceTime() !== null, 'the public race starts');
    const next = await Promise.all(Array.from({ length: 2 }, quick));
    assert.ok(next[0] !== x && next[0] === next[1], 'Nobody is sent into a started race, and two riders asking at once still meet');
    // Six more, each connecting before the next asks, fill that same room to eight.
    await join(next[0], 'Q0'); await join(next[1], 'Q1');
    for (let i = 2; i < 8; i++) { const c = await quick(); assert.equal(c, next[0], 'Rider ' + (i + 1) + ' was split off'); await join(c, 'Q' + i); }
    assert.notEqual(await quick(), next[0], 'A full room is passed over');
    assert.equal((await fetch(base + '/api/race/nope1')).status, 404);
    assert.equal((await fetch(base + '/api/race/' + x)).status, 426);
  },
};
let failed = 0;
try {
  for (const end = performance.now() + 40000; ;) {
    try { await fetch(base + '/api/race/x'); break; } catch { /* starting */ }
    if (performance.now() > end || server.exitCode !== null) throw new Error('Server did not start\n' + output);
    await sleep(100);
  }
  console.log('server up at', ((performance.now() - began) / 1000).toFixed(1), 's');
  await Promise.all(Object.entries(scenarios).map(async ([name, run]) => {
    const t = performance.now();
    try { await run(); console.log(`ok   ${name} (${((performance.now() - t) / 1000).toFixed(1)} s)`); }
    catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
  }));
} catch (e) { failed++; console.error(e.message); } finally {
  for (const c of open) c.close();
  // Wrangler runs the server in a child of its own. Stop only the tree this script started.
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
  else server.kill();
  const { rmSync } = await import('node:fs');
  await sleep(300);
  try { rmSync(resolve(root, `artifacts/race-server-${process.pid}`), { recursive: true, force: true }); } catch { /* still closing */ }
}
if (failed && process.argv.includes('-v')) console.log(output.slice(-3000));
console.log(failed ? 'FAIL' : 'PASS', 'in', ((performance.now() - began) / 1000).toFixed(1), 's');
process.exit(failed ? 1 : 0);
