// Cloud Line. Rather than guess at gaps, ride it: send a rider off the top and hang each landing
// where they come down. Writes skyline.json, which course.mjs builds from. node art/world/sky.mjs
import fs from 'node:fs'; import path from 'node:path';
import { root, build } from './build.mjs'; import { loadSim } from '../../scripts/lib_sim.mjs';
const file = path.join(root, 'art/world/skyline.json');
fs.writeFileSync(file, '[]\n');
const w = build({ quick: true }), sim = await loadSim({ t: 'config/tuning', i: 'world/course/island', p: 'world/course/parkItems', st: 'sim/step', it: 'sim/parkItems', ev: 'core/events', rs: 'sim/RiderState' });
const { DT } = sim.t, c = sim.i.loadIsland(w.course, w.grid), H = w.H, e = new sim.ev.EventBus(), ctx = sim.st.createSimContext(c, e, 'park');
ctx.trickGain = 1.5; ctx.slam = 0.3;
const s = sim.rs.createRiderState(32, c.heightAt(32, -44, 1e9), -44, 0), inp = sim.rs.emptyInput(), stops = [];
s.started = true; s.speed = 9; s.vz = -9;
// Out over the east cliffs, along them, then home to the harbour.
const drift = d => (d < 300 ? 0.27 : d < 470 ? 0.1 : d < 640 ? -0.06 : d < 800 ? -0.3 : -0.16);
const plan = ['perch', 'balloon', 'balloon', 'balloon', 'isle', 'balloon', 'balloon', 'balloon', 'balloon', 'isle', 'balloon', 'balloon', 'balloon', 'last'];
const line = d => 203 + (62 - 203) * Math.max(0, (d - 90) / 756) + 17 * Math.sin(Math.PI * Math.min(1, Math.max(0, (d - 90) / 756)));
let k = 0, hold = 0;
for (let n = 0; n < 90 / DT && k < plan.length && s.mode !== 'bail'; n++) {
  const d = -s.z, want = -drift(d), err = Math.atan2(Math.sin(want - s.heading), Math.cos(want - s.heading));
  inp.steer = Math.max(-1, Math.min(1, -err * 3)); inp.up = s.speed < 22 ? 1 : 0; inp.pitch = -inp.up;
  hold = s.mode === 'air' ? hold + DT : 0;
  if (s.mode === 'air' && s.vy < 0 && hold > 0.5) {
    const kind = plan[k], g = H(s.x, d), landing = Math.max(line(d), g + 7);
    if (s.y <= landing + 0.05) {
      const v = Math.hypot(s.vx, s.vz), ux = s.vx / v, uz = s.vz / v, yaw = Math.atan2(-ux, -uz), stop = { kind, x: s.x, y: s.y - 0.25, d, yaw };
      if (kind !== 'isle' && kind !== 'last') stop.kind = s.y - g > 30 ? 'balloon' : 'perch';
      // Riders leave the summit at every speed there is, and the fast ones come down ten metres further on. A bounce always
      // throws the same distance, so the difference stays with them: the first few are big, and set back.
      stop.size = [1.4, 1.35, 1.35, 1.3][k];
      const on = kind === 'isle' || kind === 'last' ? 10 : [5.5, 4, 4, 4][k] ?? 1; stop.x += ux * on; stop.d -= uz * on; stop.over = +(s.y - g).toFixed(1);
      if (kind === 'isle' || kind === 'last') {
        c.decks.push({ kind: 'box', name: 'isle', x: stop.x, z: -stop.d, y0: stop.y, rotY: yaw, cos: Math.cos(yaw), sin: Math.sin(yaw), halfW: 13, len: 16, slope: 0, rampH: 0, rampExp: 1 });
        if (kind === 'isle') c.decks.push({ kind: 'ramp', name: 'ramp', x: stop.x + ux * 4, z: -stop.d + uz * 4, y0: stop.y - 0.02, rotY: yaw, cos: Math.cos(yaw), sin: Math.sin(yaw), halfW: 4, len: 9, slope: 0, rampH: 2, rampExp: 1.84 });
        if (kind === 'isle') Object.assign(sim.p.placeItem(c, 'boost', stop.x + ux * 0.8, -stop.d + uz * 0.8, 900 + k), { y: stop.y });
      } else Object.assign(sim.p.placeItem(c, 'canvas', stop.x, -stop.d, 900 + k), { y: stop.y, r: (stop.kind === 'balloon' ? 7.8 : 7.6) * (stop.size ?? 1), sag: 0.3, kick: 24, toX: s.x - Math.sin(-drift(d + 45)) * 50, toZ: s.z - Math.cos(drift(d + 45)) * 50 });
      c.reindex(); stops.push(stop); k++; hold = 0; console.log(k, stop.kind, 'x', stop.x.toFixed(0), 'd', stop.d.toFixed(0), 'y', stop.y.toFixed(0), 'over ground', stop.over, 'speed', s.speed.toFixed(0));
    }
  }
  sim.st.step(s, inp, ctx, DT); sim.it.stepItems(c, s, DT, () => {}, e);
}
console.log('ended', s.mode, s.bailReason ?? '', 'x', s.x.toFixed(0), 'd', (-s.z).toFixed(0));
fs.writeFileSync(file, JSON.stringify(stops.map(o => ({ ...o, x: +o.x.toFixed(2), y: +o.y.toFixed(2), d: +o.d.toFixed(2), yaw: +o.yaw.toFixed(3) })), null, 1) + '\n');
