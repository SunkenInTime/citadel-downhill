// Race the Gauntlet headless: the whole field of bots shares one set of bridges, as in a real race.
import assert from 'node:assert/strict';
import { loadSim } from './lib_sim.mjs';

const { tuning, race, track, rules, items, floors, stepper, itemStep, events, state, bots } = await loadSim({
  tuning: 'config/tuning', race: 'world/course/race', track: 'world/course/raceTrack', rules: 'sim/raceRules', items: 'world/course/parkItems', floors: 'world/course/surfaces',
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
    ctx.slam = RACE.slam;
    const s = createRiderState(at.x, course.heightAt(at.x, at.z, 1e9), at.z, 0);
    s.started = true;
    const bot = new RaceBot(skill), log = [], splits = [];
    ev.on(e => { if (e.type === 'bail') log.push(`bail ${s.bailReason} @${Math.round(RACE.z0 - s.z)} x${s.x.toFixed(0)} ${s.speed.toFixed(0)}m/s`);
      if (e.type === 'bounce') log.push(`bounce ${e.n} @${Math.round(RACE.z0 - s.z)} vy${s.vy.toFixed(0)}`);
      if (e.type === 'slam') log.push(`slam +${e.gain.toFixed(1)} @${Math.round(RACE.z0 - s.z)}`);
      if (e.type === 'thread') log.push(`threaded @${Math.round(RACE.z0 - s.z)}`);
      if (e.type === 'trickBoost') log.push(`trick +${e.gain.toFixed(1)} m/s @${Math.round(RACE.z0 - s.z)}`);
      if (e.type === 'land' && e.grade !== 'clean') log.push(`${e.grade} landing @${Math.round(RACE.z0 - s.z)} ${s.speed.toFixed(0)}m/s`);
      if (e.type === 'zone') splits.push(`${raceSections[e.index].name} ${e.split.toFixed(1)}s ${s.speed.toFixed(0)}m/s`); });
    let top = 0, clips = 0, off = 0, wide = 0, at10 = -1, out = 0;
    for (let i = 0; i < 120 / DT && !s.finished && RACE.z0 - s.z < track.raceLength + 30; i++) {
      step(s, bot.drive(course, s, DT), ctx, DT);
      stepItems(course, s, DT, (text, miss) => { if (miss) { clips++; log.push(`${text} @${Math.round(RACE.z0 - s.z)}`); } }, ev);
      out = rules.keepOnTrack(s, ctx, out, DT);
      top = Math.max(top, s.speed);
      const m = Math.floor((RACE.z0 - s.z) / 10);
      if (trace && m !== at10 && m * 10 >= trace[0] && m * 10 <= trace[1]) { at10 = m; log.push(`  d${m * 10} x${s.x.toFixed(1)} v${s.speed.toFixed(0)} ${s.mode} head${(s.heading * 57.3).toFixed(0)} steer${bot.inp.steer.toFixed(2)} y+${(s.y - course.hf.heightAt(s.x, s.z)).toFixed(1)} drift${s.drifting} brake${bot.inp.down}`); }
      const past = track.offTrack(s.x, s.z);
      if (past > 30 && wide <= 30) log.push(`ran ${s.mode} off the track @${Math.round(RACE.z0 - s.z)} ${s.speed.toFixed(0)}m/s`);
      wide = past; if (past > 30) off += DT;
    }
    surfaces(course).forEach((m, i) => { if (m.started >= 0) falls[i] = Math.min(falls[i] ?? Infinity, m.started); });
    return { s, log, splits, top, clips, off };
  };
  // --flair 0|1 rides the same field with nobody or everybody doing tricks. Each run is independent,
  // so compare them as parallel processes.
  const arg = process.argv.indexOf('--flair');
  const flair = arg < 0 ? undefined : Number(process.argv[arg + 1]);
  // --only gaps|flow|careful sends everybody the same way, to weigh one route against another.
  const pick = process.argv.indexOf('--only'), only = pick < 0 ? '' : process.argv[pick + 1];
  const how = k => ({ brave: only ? only !== 'flow' : k % 3 !== 2, careful: only === 'careful' });
  const span = process.argv.indexOf('--trace'), trace = span < 0 ? null : process.argv[span + 1].split('-').map(Number);
  const falls = [];
  const times = [];
  for (let k = 0; k < RACE.riders; k++) {
    const r = ride(k, { delay: (k % 3 - 1) * 0.04, lane: gridSlot(k).x - track.tracks[0].x(0), flair: flair ?? k % 2, ...how(k) }, falls);
    times.push(r.s.runTime);
    console.log(`#${k} ${r.s.finished ? r.s.runTime.toFixed(2) + ' s' : 'DNF @' + Math.round(RACE.z0 - r.s.z)} top ${r.top.toFixed(0)} m/s clips ${r.clips} off ${r.off.toFixed(1)} s`);
    if (process.argv.includes('-v')) console.log('   ' + r.splits.join(' | ') + '\n   ' + r.log.join('\n   '));
    assert.ok(r.s.finished, `Rider ${k} never reached the Gatehouse`);
  }
  console.log('mean', (times.reduce((a, b) => a + b) / times.length).toFixed(2), 's · checked in', ((performance.now() - t0) / 1000).toFixed(1), 's');
  assert.ok(Math.max(...times) - Math.min(...times) < 35, 'One mistake should not put a rider out of the race');
}
