// Cloud Line from every sort of start: slow, flat out, rolling, off to one side. They all have to make the whole chain.
// node scripts/sim_cloudline.mjs
import assert from 'node:assert/strict';
import { loadSim } from './lib_sim.mjs'; import { build } from '../art/world/build.mjs';
const w = build({ quick: true }), m = await loadSim({ t: 'config/tuning', i: 'world/course/island', st: 'sim/step', it: 'sim/parkItems', ev: 'core/events', rs: 'sim/RiderState', tr: 'world/course/raceTrack' });
const c = m.i.loadIsland(w.course, w.grid), { DT } = m.t; const stops = w.L.items.filter(o => o[1] !== 24 && (o[0] === 'canvas' && o.length > 6 || o[0] === 'boost')).map(o => ({ x: o[1], d: -o[3] })).sort((a, b) => a.d - b.d);
const tally = {}; let all = 0, ok = 0;
for (const cruise of [16, 20, 24, 28]) for (const x of [28, 32, 36]) for (const d0 of [5, 20, 42]) for (const v0 of [0, 14]) { m.it.resetItems(c); const e = new m.ev.EventBus(), ctx = m.st.createSimContext(c, e, 'park'); ctx.trickGain = m.tr.RACE.trickGain; ctx.slam = m.tr.RACE.slam;
  const s = m.rs.createRiderState(x, c.heightAt(x, -d0, 1e9), -d0, 0), i = m.rs.emptyInput(); s.started = true; s.speed = v0; s.vz = -v0; let b = 0, k = 0; e.on(v => { if (v.type === 'bounce') { b++; log.push((s.x).toFixed(0) + ',' + (-s.z).toFixed(0)); } if (v.type === 'land' || v.type === 'bail') log.push(v.type + (s.x).toFixed(0) + ',' + (-s.z).toFixed(0) + ',y' + s.y.toFixed(0)); }); const log = [];
  for (let n = 0; n < 70 / DT && -s.z < 850 && s.mode !== 'bail'; n++) { while (k < stops.length - 1 && stops[k].d < -s.z + 1) k++; const g = w.ground.T.sky.path.find(q => q.d > -s.z + 7) || stops[k], want = Math.atan2(-(g.x - s.x), g.d + s.z), err = Math.atan2(Math.sin(want - s.heading), Math.cos(want - s.heading));
   i.steer = Math.max(-1, Math.min(1, -err * 3.6)); i.up = s.mode === 'air' || s.speed < cruise ? 1 : 0; i.pitch = -i.up; m.st.step(s, i, ctx, DT); m.it.stepItems(c, s, DT, () => {}, e); if (b < 11 && s.y < 100 && -s.z < 600) break; }
  if (b < 11) console.log('lost', cruise, x, d0, v0, 'after', b, 'at x' + s.x.toFixed(0), 'd' + (-s.z).toFixed(0), log.join(' ')); all++; tally[b] = (tally[b] ?? 0) + 1; if (b >= 11) ok++; }
console.log('all 11 bounces:', ok, 'of', all, 'bounces reached', JSON.stringify(tally));
assert.equal(ok, all, 'Somebody fell off Cloud Line'); console.log('PASS');
