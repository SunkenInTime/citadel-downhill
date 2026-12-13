// Follow the on-screen directions with a human reaction delay. Check actual item
// crossings, rail contacts, wall transitions and stopping distance in the 120 Hz sim.
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
try {
  const load = name => server.ssrLoadModule('/src/' + name + '.ts');
  const { DT } = await load('config/tuning');
  const { buildYard, defaults, defaultPlot, yardStart } = await load('world/course/yard');
  const { createSimContext, step } = await load('sim/step');
  const { stepItems, resetItems } = await load('sim/parkItems');
  const { surfaces } = await load('world/course/surfaces');
  const { EventBus } = await load('core/events');
  const { emptyInput, createRiderState } = await load('sim/RiderState');
  const { coaching, closest } = await load('ui/PracticeCoach');
  const { course, spots } = buildYard(defaults.map((_, i) => defaultPlot(i)));

  // Before contact, steer onto the belt even when the tread moves that same way.
  // Once aligned, the cue should counteract the motion instead.
  const belt = surfaces(course).find(m => m.kind === 'belt');
  for (const direction of [-1, 1]) {
    const s = createRiderState(belt.x - direction * (belt.halfW + 2), 0, belt.z + 3, 0);
    const surface = { ...belt, setting: direction * 5 };
    const advice = () => coaching(s, closest(spots, s), undefined, undefined, false, surface)[0];
    s.speed = 12;
    assert.equal(advice(), direction > 0 ? 'right' : 'left');
    s.x = belt.x;
    assert.equal(advice(), direction > 0 ? 'left' : 'right');
  }

  function follow(spot, delayMs, strategy = 'follow') {
    resetItems(course);
    const start = course.start = yardStart(spot.index);
    const s = createRiderState(start.x, 0, start.z, 0);
    const input = emptyInput(), ev = new EventBus(), ctx = createSimContext(course, ev, 'park');
    const events = [];
    const floor = surfaces(course).find(m => m.x === spot.x && m.z === spot.z);
    let minY = 0, maxY = 0, exitX, exitSpeed, seeTip = false;
    ev.on(e => events.push(e.type));
    const delay = Math.round(delayMs / (1000 * DT));
    const queue = [];
    let prev, hop = -100;
    for (let tick = 0; tick < 10 / DT; tick++) {
      const target = spot.targets.find(t => s.z >= t.z && t.hit < 0);
      const d = spot.z - s.z;
      const active = floor && d >= -46 && d < floor.length && Math.abs(floor.x - s.x) <= floor.halfW + 0.5;
      const [key, , when] = coaching(s, closest(spots, s), undefined, target, !tick, active ? floor : undefined);
      queue.push(when === 'soon' ? 'pedal' : key);
      let action = queue[tick - delay] ?? 'pedal';
      if (strategy !== 'follow') action = strategy === 'brake' && d >= 1 ? 'brake' : 'pedal';
      input.down = Number(action === 'brake' || action === 'drift');
      input.up = 1 - input.down;
      input.pitch = input.down - input.up;
      input.steer = action === 'left' ? -1 : ['right', 'drift', 'transfer'].includes(action) ? 1 : 0;
      input.trick = action === 'trick' && spot.piece === 'manual';
      input.heavy = Number(action === 'tuck');
      if ((action === 'hop' || action === 'transfer') && action !== prev) hop = tick;
      input.lightPressed = tick === hop;
      input.lightReleased = tick === hop + 6;
      input.light = tick - hop < 6;
      prev = action;
      step(s, input, ctx, DT);
      stepItems(course, s, DT, () => {}, ev);
      maxY = Math.max(s.y, maxY);
      minY = Math.min(s.y, minY);
      if (d >= 20 && exitX === undefined) { exitX = s.x - spot.x; exitSpeed = s.speed; }
      if (floor?.kind === 'seesaw' && floor.boards[0].deck.slope < -0.15) seeTip = true;
      if (s.mode === 'wall') assert.equal(closest(spots, s)?.piece, 'wall', 'Wall ride lost its label');
      if (s.mode === 'bail' || d > 44) break;
      if (strategy === 'brake' && s.braking && s.speed < 0.2) break;
      if (!floor && spot.piece !== 'spring' && s.z < spot.end - 4) break;
      if (spot.piece === 'brake' && s.braking && s.speed < 0.2) break;
      if (spot.piece === 'ice' && events.includes('driftBoost')) break;
    }
    const name = spot.piece + ' at ' + delayMs + ' ms';
    const result = { minY, maxY, exitX, exitSpeed, seeTip, distance: spot.z - s.z,
      landings: events.filter(type => type === 'land').length };
    if (strategy !== 'follow') return result;
    assert.ok(!events.includes('bail'), name + ' crashed');
    for (const target of spot.targets) assert.ok(target.success, name + ' missed ' + target.kind);
    if (spot.piece === 'brake') {
      assert.ok(s.speed < 0.2 && Math.abs(s.z - spot.zone.z) <= spot.zone.length / 2, name + ' missed the box');
    }
    if (spot.piece === 'wall') assert.ok(events.includes('wallStart'), name + ' missed the wall');
    if (spot.piece === 'twin') assert.ok(events.includes('railTransfer') && events.filter(e => e === 'latch').length >= 2, name);
    if (spot.piece === 'ice' || spot.piece === 'flat') assert.ok(events.includes('driftBoost'), name + ' no boost');
    if (spot.piece === 'belt') assert.ok(Math.abs(exitX) < 2, name + ' off centre by ' + exitX);
    if (spot.piece === 'seesaw') assert.ok(seeTip && result.distance > 24, name + ' missed the pivot');
    if (spot.piece === 'collapse') assert.ok(floor.exited && !floor.fell, name + ' fell through');
    return result;
  }

  for (const piece of ['hurdle', 'duck', 'twin', 'wall', 'ice', 'manual', 'shutter', 'brake', 'seesaw', 'collapse', 'belt', 'spring', 'flat']) {
    for (const ms of [100, 200, 300]) follow(spots.find(p => p.piece === piece), ms);
    console.log(piece + ' passed at 100, 200 and 300 ms');
  }

  // Each alternative changes a physical measurement. Exercise the same course after
  // retries, including recovery of the moving decks from their previous poses.
  const ride = (piece, how) => follow(spots.find(p => p.piece === piece), 200, how);
  assert.ok(ride('collapse', 'brake').minY < -2, 'Braking should drop the bike into the trench');
  assert.ok(ride('collapse', 'pedal').minY > -0.5, 'Retry should restore the bridge');
  const fast = ride('seesaw', 'pedal');
  assert.equal(fast.landings, 1, 'The bike should stay on the board until it leaves the edge');
  assert.ok(fast.maxY > ride('seesaw').maxY, 'Rushing the board should launch higher');
  assert.ok(ride('belt', 'pedal').exitX > 5, 'The unopposed belt should carry the bike sideways');
  assert.ok(ride('manual').exitSpeed > ride('manual', 'pedal').exitSpeed + 2, 'Wheelies should preserve momentum');
  assert.ok(ride('spring').maxY > ride('spring', 'pedal').maxY + 1, 'Compressing the pad should launch higher');
  assert.ok(ride('ice', 'brake').distance > ride('flat', 'brake').distance + 8, 'Ice should lengthen a stop');
  console.log('Contact, launch, steering and stopping comparisons passed');
} finally {
  await server.close();
}
