// Follow the on-screen directions with a human reaction delay. Check actual item
// crossings, rail contacts, wall transitions and stopping distance in the 120 Hz sim.
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
try {
  const load = name => server.ssrLoadModule('/src/' + name + '.ts');
  const { DT } = await load('config/tuning');
  const { buildYard, defaults, defaultPlot, yardStart } = await load('world/course/yard');
  const { buildPark, laneAt, runLength, startAt, stations } = await load('world/course/park');
  const { downhillBarLead, parkItems } = await load('world/course/parkItems');
  const { piers, stoneRows } = await load('world/course/parkStone');
  const { createSimContext, step } = await load('sim/step');
  const { stepItems, resetItems } = await load('sim/parkItems');
  const { surfaces } = await load('world/course/surfaces');
  const { EventBus } = await load('core/events');
  const { emptyInput, createRiderState } = await load('sim/RiderState');
  const { approaching, coaching, closest } = await load('ui/PracticeCoach');
  const layout = defaults.map((_, i) => defaultPlot(i));
  // Brake box remains available in the editor alongside the 30 stock spots.
  layout[1].piece = 'brake';
  const { course, spots } = buildYard(layout);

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

  function rider(c, start, speed = 0, dx = 0, mode = 'park') {
    c.start = start;
    resetItems(c);
    const s = createRiderState(start.x + dx, c.heightAt(start.x + dx, start.z), start.z, 0);
    s.speed = speed;
    s.vz = -speed;
    const ev = new EventBus(), ctx = createSimContext(c, ev, mode);
    const events = [], notes = [];
    ev.on(e => events.push(e.type));
    const tick = input => {
      step(s, input, ctx, DT);
      if (mode === 'park') stepItems(c, s, DT, text => notes.push(text), ev);
    };
    return { s, tick, events, notes };
  }

  // Respond to the same prompts as the player. Keep pedaling except when
  // braking, tap hops for 1/15 s, and release a trick once the cue changes.
  function controls(delayMs, tapTicks = 8) {
    const delay = Math.round(delayMs / (1000 * DT)), queue = [];
    const input = emptyInput();
    let previous, hop = -100;
    return ([key, , when]) => {
      const tick = queue.length;
      queue.push(when === 'soon' ? 'pedal' : key);
      const action = queue[tick - delay] ?? 'pedal';
      input.down = Number(action === 'brake' || action === 'drift' || action === 'flip');
      input.up = 1 - input.down;
      input.pitch = input.down - input.up;
      input.steer = ['left', 'transferLeft'].includes(action) ? -1 : ['right', 'drift', 'transfer'].includes(action) ? 1 : 0;
      input.trickPressed = action === 'trick' && !input.trick;
      input.trick = action === 'trick';
      input.stylePressed = action === 'flip' && !input.style;
      input.style = action === 'flip';
      input.heavy = Number(action === 'tuck');
      if (['hop', 'transfer', 'transferLeft'].includes(action) && action !== previous) hop = tick;
      input.lightPressed = tick === hop;
      input.lightReleased = tick === hop + tapTicks;
      input.light = tick - hop < tapTicks;
      previous = action;
      return input;
    };
  }

  function follow(spot, delayMs, strategy = 'follow') {
    const { s, tick, events } = rider(course, yardStart(spot.index));
    const respond = controls(strategy === 'follow' ? delayMs : 0);
    const floor = surfaces(course).find(m => m.x === spot.x && m.z === spot.z);
    let minY = 0, maxY = 0, exitX, exitSpeed, seeTip = false;
    for (let i = 0; i < 10 / DT; i++) {
      const { target, surface, crossing } = approaching(course, s);
      const d = spot.z - s.z;
      const cue = coaching(s, closest(spots, s), undefined, target, !i, surface, crossing);
      tick(respond(strategy === 'follow' ? cue : [strategy === 'brake' && d >= 1 ? 'brake' : 'pedal']));
      maxY = Math.max(s.y, maxY);
      minY = Math.min(s.y, minY);
      const exit = spot.piece === 'manual' ? spot.z - spot.end : 20;
      if (d >= exit && exitX === undefined) { exitX = s.x - spot.x; exitSpeed = s.speed; }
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
    if (spot.piece === 'seesaw') assert.ok(events.includes('pop') && result.maxY > 4 && result.distance > 24, name + ' missed the pivot hop');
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
  const roll = ride('seesaw', 'pedal');
  assert.ok(roll.seeTip && roll.distance > 24, 'The board should tip underneath a pedaling rider');
  assert.equal(roll.landings, 0, 'Rolling across the board should keep the wheels planted');
  assert.ok(ride('seesaw').maxY > roll.maxY + 1, 'Hopping at the pivot should launch higher');
  assert.ok(ride('belt', 'pedal').exitX > 5, 'The unopposed belt should carry the bike sideways');
  assert.ok(ride('manual').exitSpeed > ride('manual', 'pedal').exitSpeed + 2, 'Wheelies should preserve momentum');
  assert.ok(ride('spring').maxY > ride('spring', 'pedal').maxY + 1, 'Compressing the pad should launch higher');
  assert.ok(ride('ice', 'brake').distance > ride('flat', 'brake').distance + 8, 'Ice should lengthen a stop');
  assert.ok(ride('ice', 'pedal').exitX < -1, 'A straight approach should start sliding down the bank');
  console.log('Contact, launch, steering and stopping comparisons passed');

  const startOf = piece => yardStart(spots.find(p => p.piece === piece).index);
  const pedal = { ...emptyInput(), up: 1, pitch: -1 };
  const brake = { ...emptyInput(), down: 1, pitch: 1 };
  // A straight run off a belt brushes the right tower while the tyres
  // still slide. The bike should keep its deflection on the next tick.
  {
    const { course: brush } = buildYard([{ piece: 'towers', size: 2, approach: 24, extra: 'belt' }], 0);
    const { s, tick } = rider(brush, yardStart(0), 24);
    let slid = false;
    for (let i = 0; i < 2 / DT && s.vx >= 0; i++) {
      tick(pedal);
      if (s.vx > 3) slid = true;
    }
    assert.ok(slid && s.vx < -2 && s.mode === 'ground', 'Expected a glancing hit after sliding right');
    const deflected = s.vx;
    tick(pedal);
    assert.ok(Math.abs(s.vx - deflected) < 0.25, 'Residual skid should not send the bike back into the tower');
  }
  for (const mode of ['park', 'timeAttack']) {
    const { s, tick } = rider(course, startOf('flat'), 8, 0, mode);
    for (let i = 0; i < 2 / DT; i++) tick(brake);
    assert.ok(s.speed === 0 && !s.reversing, 'Holding the brake must stop the bike');
    const stopped = s.z;
    tick(emptyInput());
    for (let i = 0; i < 1 / DT; i++) tick(brake);
    if (mode !== 'park') assert.equal(s.z, stopped, 'Reverse should stay in the sandbox');
    else {
      assert.ok(s.reversing && s.z > stopped + 3, 'Pressing again at rest should reverse');
      for (let i = 0; i < 1 / DT; i++) tick(pedal);
      assert.ok(!s.reversing && s.vz < -4, 'Pedaling should pull away again');
    }
  }
  for (const side of [-1, 1]) {
    const start = startOf('rail');
    const { s, tick } = rider(course, start, 17, side * 0.7);
    const steer = { ...pedal, steer: side };
    for (let i = 0; i < 4 / DT && start.z - s.z < 49; i++) tick(pedal);
    assert.ok(s.mode === 'grind' && s.railOffset * side > 0.3, 'Catch an edge without snapping to the center');
    for (let i = 0; i < 0.55 / DT; i++) tick(steer);
    assert.ok(s.mode !== 'grind' && s.mode !== 'bail', 'Deliberate steering should still leave the rail');

    const bridge = startOf('bridge');
    const ride = rider(course, bridge, 17, 4.1 * side);
    const respond = controls(200);
    for (let i = 0; i < 6 / DT && bridge.z - ride.s.z < 91; i++) {
      const { target, surface, crossing } = approaching(course, ride.s);
      ride.tick(respond(coaching(ride.s, closest(spots, ride.s), undefined, target, !i, surface, crossing)));
    }
    assert.ok(ride.events.includes('railTransfer') && ride.s.mode === 'grind' && (ride.s.x - bridge.x) * side < -3,
      'Roll on, transfer across the bridge, then clear the gap on the opposite rail');
  }
  console.log('Braking, reverse, free rail exits and transfers in both directions passed');

  // Isolate the final tick of a spin, a steep wheels-down drop and a
  // failed flip. Only the recoverable landings change in the sandbox.
  function touchdown(yaw, pitch, vy, mode = 'park') {
    const { s, tick, events } = rider(course, startOf('flat'), 15, 0, mode);
    Object.assign(s, { mode: 'air', y: 0.02, vy, popped: true, airT: 0.8, takeoffZ: s.z + 13, takeoffX: s.x });
    Object.assign(s.trick, { yaw, pitch });
    tick(pedal);
    assert.ok(!events.includes('trickBoost'), 'A rough landing must not give a speed reward');
    return s.mode === 'bail' ? s.bailReason : s.landGrade;
  }
  assert.equal(touchdown(1.95, 0, -4), 'sketchy');
  assert.equal(touchdown(0, 0, -20.6), 'heavy');
  assert.equal(touchdown(0, Math.PI, -4), 'trick');
  assert.equal(touchdown(0, 0, -26), 'slam');
  assert.equal(touchdown(1.95, 0, -4, 'timeAttack'), 'trick');
  assert.equal(touchdown(0, 0, -20.6, 'timeAttack'), 'slam');

  function towerJump(trick) {
    const { s, tick, events } = rider(course, startOf('chute'));
    for (let i = 0; i < 6 / DT && !events.includes('land'); i++) {
      const tap = trick && s.mode === 'air' && s.airT >= 0.2 && s.airT < 0.2 + DT;
      tick({ ...pedal, trick: tap, trickPressed: tap });
    }
    assert.equal(s.landGrade, 'clean');
    assert.equal(events.filter(t => t === 'trickBoost').length, Number(trick));
    return s.speed;
  }
  assert.ok(towerJump(true) > towerJump(false) + 1, 'A clean trick should leave the tower jump faster');
  console.log('Landing recovery, failed rotations and clean trick speed passed');

  const park = buildPark();
  function downhill(number, delayMs, strategy = 'follow') {
    const line = number - 1, start = startAt(line), name = stations[line].name + ' at ' + delayMs + ' ms';
    const { s, tick, events, notes } = rider(park, start, 17);
    const respond = controls(delayMs, strategy === 'stripe' ? 16 : 8);
    const onLine = o => Math.abs(o.x - start.x) < 10 && o.z < start.z && o.z > start.z - runLength;
    const items = parkItems(park).filter(onLine);
    const floors = surfaces(park).filter(onLine);
    let lowest = 0, passed = 0;
    for (let i = 0; i < 24 / DT && start.z - s.z < runLength && s.mode !== 'bail'; i++) {
      const { target, surface, crossing } = approaching(park, s);
      const lane = laneAt(line, s.x);
      let cue = coaching(s, undefined, lane, target, !i, surface, crossing);
      if (strategy === 'stripe') {
        // A rider following the painted marks may never look at the HUD.
        const bar = items.find(t => s.z >= t.z && s.z - t.z <= downhillBarLead);
        const row = number === 13 && stoneRows.some(r => {
          const d = r.distance - (start.z - s.z);
          return d >= 0 && d <= r.lead;
        });
        cue = [row ? 'hop' : !bar ? 'pedal' : bar.kind === 'duck' || bar.bar?.high ? 'tuck' : 'hop'];
      }
      tick(strategy === 'pedal' ? pedal : respond(cue));
      lowest = Math.min(lowest, s.y - park.hf.heightAt(s.x, s.z));
      assert.equal(laneAt(line, s.x), line, name + ' left the course');
      if (number === 17 && passed < piers.length && start.z - s.z >= piers[passed].distance) {
        assert.ok((s.x - start.x) * Math.sign(piers[passed].dx) > 4.5, name + ' missed the weave');
        passed++;
      }
    }
    assert.ok(start.z - s.z >= runLength, name + ' stopped at ' + (start.z - s.z).toFixed(1) + ' m ' + s.bailReason);
    if (strategy === 'pedal') return floors;
    const count = type => events.filter(t => t === type).length;
    for (const item of items) {
      // A successful dodge can leave the shield or alternate path untouched.
      const avoid = number === 24 || (number === 21 && item.kind === 'hurdle');
      assert.ok(item.success || (avoid && item.hit < 0), name + ' missed ' + item.kind + ' ' + item.index);
    }
    if (number === 12) assert.ok(count('trickBoost') >= 2, name + ' should land both tricks');
    if (number === 13) assert.equal(count('pop'), stoneRows.length, name + ' should hop each stone row');
    if (number === 15) assert.equal(count('railTransfer'), 2, name);
    if (number === 16) assert.equal(count('latch'), 4, name + ' should grind all four segments');
    if (number === 17) assert.equal(passed, piers.length, name + ' should pass each pier');
    if (number === 18) assert.ok(count('pop') >= 2 && lowest >= -0.1, name + ' missed a bridge hop');
    if (number === 20) assert.equal(count('wallStart'), 2, name);
    if (number === 21) assert.equal(notes.filter(n => n === 'Speed boost').length, 6, name);
    if (number === 22) {
      assert.equal(notes.filter(n => n === 'Loaded spring').length, 4, name);
      assert.equal(count('trickBoost'), 4, name + ' should land all four flips cleanly');
    }
    if (number === 25) assert.ok(notes.includes('Over the bar') && notes.includes('Under the bar'), name);
    if (number === 28) assert.ok(count('pop') >= 4, name + ' should hop all four pivots');
    if (number === 29) assert.ok(floors.every(m => m.exited && !m.fell), name + ' fell through');
    if (number === 30) assert.equal(count('pop'), 6, name + ' should hop all six belts');
  }
  for (const ms of [100, 200, 300]) {
    for (const n of [11, 12, 13, 15, 16, 17, 18, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]) downhill(n, ms);
    console.log('Full downhill courses passed at ' + ms + ' ms');
  }
  for (const n of [13, 23, 25]) for (const ms of [0, 100, 200]) downhill(n, ms, 'stripe');
  assert.ok(downhill(29, 0, 'pedal').at(-1).fell, 'At cruising speed the final crossing should require a hop');
  console.log('Painted takeoff marks and falling road timing passed');
} finally {
  await server.close();
}
