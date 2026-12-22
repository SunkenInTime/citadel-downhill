// Race the Gauntlet headless: the whole field of bots shares one set of bridges, as in a real race.
import assert from 'node:assert/strict';
import { loadSim } from './lib_sim.mjs';

const { tuning, race, items, floors, stepper, itemStep, events, state, bots } = await loadSim({
  tuning: 'config/tuning', race: 'world/course/race', items: 'world/course/parkItems', floors: 'world/course/surfaces',
  stepper: 'sim/step', itemStep: 'sim/parkItems', events: 'core/events', state: 'sim/RiderState', bots: 'sim/raceBot',
});
const { DT } = tuning, { RACE, buildRace, gridSlot, raceSections } = race, { parkItems } = items, { surfaces } = floors;
const { createSimContext, step } = stepper, { resetItems, stepItems } = itemStep;
const { EventBus } = events, { createRiderState } = state, { RaceBot } = bots;
{
  const t0 = performance.now();
  const course = buildRace();
  console.log('built in', Math.round(performance.now() - t0), 'ms · items', parkItems(course).length, '· bridges', surfaces(course).length);

  // Obstacle hits are per rider. Falling bridges are shared, so carry the earliest start across riders.
  const ride = (slot, skill, falls) => {
    resetItems(course);
    surfaces(course).forEach((m, i) => { m.started = falls[i] ?? -1; });
    const at = gridSlot(slot), ev = new EventBus(), ctx = createSimContext(course, ev, 'park');
    ctx.trickGain = RACE.trickGain;
    const s = createRiderState(at.x, course.heightAt(at.x, at.z, 1e9), at.z, 0);
    s.started = true;
    const bot = new RaceBot(skill), log = [], splits = [];
    ev.on(e => { if (e.type === 'bail') log.push(`bail ${s.bailReason} @${Math.round(RACE.z0 - s.z)} u${(s.x - RACE.x).toFixed(1)} ${s.speed.toFixed(0)}m/s`);
      if (e.type === 'trickBoost') log.push(`trick +${e.gain.toFixed(1)} m/s @${Math.round(RACE.z0 - s.z)}`);
      if (e.type === 'land' && e.grade !== 'clean') log.push(`${e.grade} landing @${Math.round(RACE.z0 - s.z)} ${s.speed.toFixed(0)}m/s`);
      if (e.type === 'zone') splits.push(`${raceSections[e.index].name} ${e.split.toFixed(1)}s ${s.speed.toFixed(0)}m/s`); });
    let top = 0, clips = 0;
    for (let i = 0; i < 180 / DT && !s.finished; i++) {
      step(s, bot.drive(course, s, DT), ctx, DT);
      stepItems(course, s, DT, (text, miss) => { if (miss) { clips++; log.push(`${text} @${Math.round(RACE.z0 - s.z)}`); } }, ev);
      top = Math.max(top, s.speed);
    }
    surfaces(course).forEach((m, i) => { if (m.started >= 0) falls[i] = Math.min(falls[i] ?? Infinity, m.started); });
    return { s, log, splits, top, clips };
  };
  // --flair 0|1 rides the same field with nobody or everybody doing tricks. Each run is independent,
  // so compare them as parallel processes.
  const arg = process.argv.indexOf('--flair');
  const flair = arg < 0 ? undefined : Number(process.argv[arg + 1]);
  const falls = [];
  const times = [];
  for (let k = 0; k < RACE.riders; k++) {
    const r = ride(k, { delay: (k % 3 - 1) * 0.04, lane: gridSlot(k).x - RACE.x, flair: flair ?? k % 2 }, falls);
    times.push(r.s.runTime);
    console.log(`#${k} ${r.s.finished ? r.s.runTime.toFixed(2) + ' s' : 'DNF @' + Math.round(RACE.z0 - r.s.z)} top ${r.top.toFixed(0)} m/s clips ${r.clips}`);
    if (process.argv.includes('-v')) console.log('   ' + r.splits.join(' | ') + '\n   ' + r.log.join('\n   '));
    assert.ok(r.s.finished, `Rider ${k} never reached the Gatehouse`);
  }
  console.log('mean', (times.reduce((a, b) => a + b) / times.length).toFixed(2), 's · checked in', ((performance.now() - t0) / 1000).toFixed(1), 's');
  assert.ok(Math.max(...times) - Math.min(...times) < 25, 'One mistake should not put a rider out of the race');
}
