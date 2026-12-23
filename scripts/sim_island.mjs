// Ride every line of Crown Island headless, with ordinary inputs. node scripts/sim_island.mjs [-v]
// --coins also lays the coins along the lines they rode, so a coin is always somewhere a bike can go.
import assert from 'node:assert/strict';
import fs from 'node:fs'; import { loadSim } from './lib_sim.mjs'; import { build } from '../art/world/build.mjs';
const w = build({ quick: process.argv.includes('--bare') }), m = await loadSim({ t: 'config/tuning', i: 'world/course/island', st: 'sim/step', it: 'sim/parkItems', ev: 'core/events', rs: 'sim/RiderState', tr: 'world/course/raceTrack' });
const c = m.i.loadIsland(w.course, w.grid), { DT } = m.t, T = w.ground.T, verbose = process.argv.includes('-v');
export function ride(name, start, aim, { until = 975, seconds = 200, cruise = () => 24 } = {}) {
  m.it.resetItems(c); const e = new m.ev.EventBus(), ctx = m.st.createSimContext(c, e, 'park'); ctx.trickGain = m.tr.RACE.trickGain; ctx.slam = m.tr.RACE.slam;
  const s = m.rs.createRiderState(start.x, c.heightAt(start.x, -start.d, 1e9), -start.d, 0), i = m.rs.emptyInput(); s.started = true; s.speed = start.v ?? 0; s.vz = -s.speed;
  const trace = [], log = [], n = { bounce: 0, bail: 0, latch: 0 }; let top = 0, big = 0, air = 0;
  e.on(v => { if (n[v.type] !== undefined) n[v.type]++; if (['bounce', 'latch', 'unlatch', 'land', 'bail', 'respawn'].includes(v.type)) log.push(`${(s.t).toFixed(1)}s ${v.type}${v.n ?? ''} ${v.grade ?? ''}${v.type === 'bail' ? s.bailReason : ''} x${s.x.toFixed(0)} d${(-s.z).toFixed(0)} y${s.y.toFixed(0)} ${s.speed.toFixed(0)}m/s`); });
  for (let k = 0; k < seconds / DT && -s.z < until; k++) {
    const g = aim(s), want = Math.atan2(-(g.x - s.x), g.d + s.z), err = Math.atan2(Math.sin(want - s.heading), Math.cos(want - s.heading)), v = cruise(s, err);
    // Brake in a straight line (with the bars turned it is a slide). W stays down in the air: the nose follows the landing.
    i.steer = Math.max(-1, Math.min(1, -err * 3.6)); i.down = s.speed > v + 1 && s.mode === 'ground' && Math.abs(i.steer) < 0.34 ? 0.8 : 0; i.up = s.mode === 'air' || s.speed < v ? 1 : 0; i.pitch = -i.up;
    m.st.step(s, i, ctx, DT); m.it.stepItems(c, s, DT, () => {}, e); top = Math.max(top, s.speed); air = s.mode === 'air' ? air + DT : 0; big = Math.max(big, air);
    if (k % 6 === 0) trace.push([s.x, s.y + 1, s.z, s.mode === 'air' ? 1 : 0]);
    if (s.mode === 'bail' && !start.go) break;
  }
  console.log(`${name.padEnd(17)} ${s.t.toFixed(1)} s, top ${top.toFixed(0)} m/s, longest air ${big.toFixed(1)} s, bounces ${n.bounce}, grinds ${n.latch}, crashes ${n.bail}, ends x${s.x.toFixed(0)} d${(-s.z).toFixed(0)}`);
  if (verbose) console.log('   ' + log.join('\n   ')); return { s, n, log, big, trace };
}
const follow = path => { let k = 0; return s => { while (k < path.length - 1 && Math.hypot(path[k].x - s.x, path[k].d + s.z) < 7 + s.speed * 0.5) k++; return path[k]; }; };
/** As fast as every bend in the next 90 m allows, braking for it in time. */
const bendy = path => { let at = 0; return s => { while (at < path.length - 1 && (path[at + 1].x - s.x) ** 2 + (path[at + 1].d + s.z) ** 2 <= (path[at].x - s.x) ** 2 + (path[at].d + s.z) ** 2) at++; let v = 24; for (let j = at; j < Math.min(path.length, at + 90); j++) v = Math.min(v, Math.sqrt(9.5 / Math.max(Math.abs(path[j].bend), 0.004) + 9 * (j - at))); return v; }; };
const stops = w.L.items.filter(o => o[1] !== 24 && (o[0] === 'canvas' && o.length > 6 || o[0] === 'boost')).map(o => ({ x: o[1], d: -o[3] })).sort((a, b) => a.d - b.d);
/** Up the marked trail to the ramp, as anybody would, and then from one stop to the next. */
const hop = () => { let k = 0; return s => { const on = T.sky.path.find(p => p.d > -s.z + 7); if (on) return on; while (k < stops.length - 1 && stops[k].d < -s.z + 1) k++; return stops[k].d < -s.z + 1 ? { x: 44, d: 990 } : stops[k]; }; };
const R = {}; const E = T.easy.path, J = T.jumps.path;
R.easy = ride('Royal Road', { x: -32, d: 20 }, follow(E), { cruise: bendy(E), until: 975 });
R.jumps = ride('Dragon Run', { x: 0, d: 10 }, follow(J), { cruise: () => 28 });
R.roofs = ride('  over the roofs', { x: 0, d: 10 }, follow(J), { cruise: s => (-s.z > 540 ? 25 : 28) });
R.slow = ride('  slowly', { x: 0, d: 10 }, follow(J), { cruise: () => 13 });
R.sky = ride('Cloud Line', { x: 32, d: 20 }, hop());
R.sky2 = ride('  slow start', { x: 32, d: 48 }, hop());
R.sky3 = ride('  flat out', { x: 32, d: 5, v: 16 }, hop());
R.sky4 = ride('  never lifting', { x: 32, d: 12 }, hop(), { cruise: () => 28 });
if (process.argv.includes('--coins')) {
  const coins = [], put = p => { if (!coins.some(c => Math.hypot(c[0] - p[0], c[1] - p[1], c[2] - p[2]) < 4)) coins.push(p.slice(0, 3).map(x => +x.toFixed(2))); };
  for (const t of [R.easy.trace, R.jumps.trace, R.sky.trace]) {
    let last = null, gone = 0, air = 0;
    for (const p of t) {
      if (last) gone += Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]); last = p; air = p[3] ? air + 1 : 0;
      if (-p[2] < 56 || -p[2] > 960) continue;
      // Every flight worth the name, and a short row now and then on the ground.
      if (p[3] ? air > 3 && gone > 8 : gone > 6 && Math.floor(-p[2] / 34) % 3 === 0) { put(p); gone = 0; }
    }
  }
  fs.writeFileSync(new URL('../art/world/coins.json', import.meta.url), JSON.stringify(coins) + '\n'); console.log(coins.length, 'coins');
}
if (!process.argv.includes('--look')) {
  for (const [k, r] of Object.entries(R)) { assert.equal(r.n.bail, 0, k + ' should not crash'); assert.ok(-r.s.z > 970, k + ' should reach the harbour'); }
  assert.ok(R.sky.n.bounce >= 9, 'Cloud Line should chain'); assert.ok(R.jumps.big > 2.5, 'Dragon Run should fly'); console.log('PASS');
}
