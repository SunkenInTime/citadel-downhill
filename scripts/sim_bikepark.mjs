// Ride each line of the bike park headless: straight inputs, no steering tricks, to show that every
// gap can be made and every short jump is caught.
import assert from 'node:assert/strict';
import { loadSim } from './lib_sim.mjs';
const m = await loadSim({ t: 'config/tuning', p: 'world/course/bikePark', st: 'sim/step', it: 'sim/parkItems', ev: 'core/events', rs: 'sim/RiderState' });
const { DT } = m.t, park = m.p.buildBikePark(), c = park.course, verbose = process.argv.includes('-v');
function ride(name, x, z, speed, goals, { until = -318, seconds = 60, dive = false } = {}) {
  m.it.resetItems(c);
  const e = new m.ev.EventBus(), ctx = m.st.createSimContext(c, e, 'park'), s = m.rs.createRiderState(x, c.heightAt(x, z, 1e9), z, 0), i = m.rs.emptyInput();
  s.speed = speed; s.vz = -speed; s.started = true;
  const log = []; let top = 0, bounces = 0, low = 0;
  e.on(v => { if (['bounce', 'latch', 'unlatch', 'land', 'bail'].includes(v.type)) { log.push(`${v.type}${v.n ?? ''}${v.grade ? ' ' + v.grade : ''}${v.type === 'bail' ? ' ' + s.bailReason : ''} z${s.z.toFixed(0)} y${s.y.toFixed(0)} ${s.speed.toFixed(0)}m/s`); if (v.type === 'bounce') bounces++; } });
  let k = 0;
  for (let n = 0; n < seconds / DT && s.z > until && s.mode !== 'bail'; n++) {
    while (k < goals.length && goals[k].done(s)) k++;
    const g = goals[Math.min(k, goals.length - 1)], dx = g.x - s.x, dz = g.z - s.z, want = Math.atan2(-dx, -dz);
    const err = Math.atan2(Math.sin(want - s.heading), Math.cos(want - s.heading));
    i.steer = Math.max(-1, Math.min(1, -err * 3)); i.down = 0; i.up = s.speed < (g.v ?? 24) ? 1 : 0; i.pitch = -i.up;
    if (Math.abs(err) > 0.5 && s.speed > 13 && s.mode === 'ground') { i.up = 0; i.down = 0.25; }
    if (s.speed > (g.v ?? 99) + 3 && s.mode === 'ground') { i.up = 0; i.down = 0.28; }
    m.st.step(s, i, ctx, DT); m.it.stepItems(c, s, DT, () => {}, e);
    top = Math.max(top, s.speed); if (s.y < 0.5 && s.z > until + 12) low += DT;
  }
  console.log(`${name.padEnd(12)} ${s.t.toFixed(1)} s, top ${top.toFixed(0)} m/s, ${bounces} bounces, ${low.toFixed(1)} s on the ground early, ends z${s.z.toFixed(0)} y${s.y.toFixed(1)}`);
  if (verbose) console.log('   ' + log.join('\n   '));
  return { s, bounces, low, log };
}
const near = (x, z, r = 9, v) => ({ x, z, v, done: s => Math.hypot(s.x - x, s.z - z) < r });
const jumps = ride('jumps', 0, 10, 0, [{ x: 0, z: -500, done: () => false }]);
const slow = ride('jumps slow', 0, 10, 0, [{ x: 0, z: -500, v: 13, done: () => false }]);
const easy = ride('easy', -20, 10, 0, [near(-20, -62, 9, 14), near(-120, -84, 9, 14), near(-34, -140, 9, 14), near(-124, -196, 9, 14), near(-40, -262, 9, 14), near(-40, -400)]);
const sky = ride('sky', 20, 10, 0, [near(20, -86, 10, 20), near(25, -109, 7), near(32, -146, 7), near(41, -185, 7), near(44, -225, 7), near(38, -266, 7), near(32, -300), near(27, -400)]);
assert.ok(easy.low < 0.5, 'The easy road should never drop anyone off it');
assert.ok(jumps.low < 0.5 && !jumps.log.some(l => l.startsWith('bail')), 'Holding pedal should clear every jump');
assert.ok(sky.bounces >= 4, 'The trampolines should chain');
assert.ok(!slow.log.some(l => l.startsWith('bail')) && slow.s.z < -300, 'Coming up short should land on a trampoline, not the ground');
for (const r of [easy, sky]) assert.ok(r.s.z < -300, 'Should reach the plaza');
console.log('PASS', park.slabs.length, 'slabs', park.guards.length, 'guards', park.tramps.length, 'trampolines');
