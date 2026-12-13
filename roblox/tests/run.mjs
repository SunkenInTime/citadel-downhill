// Differential replay. Each trajectory is computed by the real web game and
// immediately compared to the Luau build, including the camera and event order.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { web } from '../build/data.mjs';
import { compile, output } from '../build/compile.mjs';

const fast = process.argv.includes('--yard');
if (!process.argv.includes('--compiled')) compile();
const dump = x => {
  if (Array.isArray(x)) return '{' + x.map(dump).join(',') + '}';
  if (x && typeof x === 'object')
    return '{' + Object.entries(x).map(([k, v]) => '[' + JSON.stringify(k) + ']=' + dump(v)).join(',') + '}';
  if (typeof x === 'number' && !Number.isFinite(x)) throw Error('Non-finite state');
  return JSON.stringify(x);
};

const keys = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'speed', 'heading', 'flow', 'score', 'skidX',
  'mode', 'manual', 'gliding', 'drifting', 'reversing', 'shadowed', 'tier', 'finished'];
const cases = [], stream = [];
await web(async load => {
  const state = await load('sim/RiderState');
  const sim = await load('sim/step');
  const items = await load('sim/parkItems');
  const yard = await load('world/course/yard');
  const park = await load('world/course/park');
  const { EventBus } = await load('core/events');
  const coach = await load('ui/PracticeCoach');
  const { CameraDirector } = await load('render/camera/CameraDirector');
  const { Vector3 } = await import('three');
  const { CITADEL_PLACEMENT } = await load('config/look');
  const citadel = new Vector3(...CITADEL_PLACEMENT.pos);
  const dt = 1 / 120;
  const world = yard.buildYard(yard.defaults.map((_, i) => yard.defaultPlot(i)));
  function replay(route, course, start, index, name, speed, actions, ticks = 720) {
    const mode = route === 'yard' || route === 'park' ? 'park' : route;
    course.start = start;
    items.resetItems(course);
    const s = state.createRiderState(start.x, course.heightAt(start.x, start.z, 1e9), start.z, start.heading);
    const normal = course.hf.sample(s.x, s.z, {});
    Object.assign(s, { nx: normal.nx, ny: normal.ny, nz: normal.nz, speed, vz: -speed, zone: course.zoneAt(s.z) });
    const ctx = sim.createSimContext(course, new EventBus(), mode);
    const snap = state.emptySnapshot(), camera = new CameraDirector(1.7);
    const events = [], samples = [];
    ctx.ev.on(e => events.push(e.type));
    const control = state.emptyInput();
    for (let i = 1; i <= ticks; i++) {
      const { light, trick, style } = control;
      if (actions[i]) Object.assign(control, actions[i]);
      control.pitch = control.down - control.up;
      control.lightPressed = control.light && !light;
      control.lightReleased = !control.light && light;
      control.trickPressed = control.trick && !trick;
      control.stylePressed = control.style && !style;
      sim.step(s, control, ctx, dt);
      if (mode === 'park') items.stepItems(course, s, dt, text => events.push(text), ctx.ev);
      state.snapshot(s, snap);
      camera.update({ s: snap, mode: s.mode, airT: s.airT, pred: s.predLand, apexIn: s.apexIn, gliding: s.gliding,
        finished: s.finished, shake: 0, tier: s.tier, course, citadel, classic: false,
        sandbox: route === 'yard', side: false, dt, time: i * dt });
      if (i % 30) continue;
      const { target, surface, crossing } = coach.approaching(course, s);
      const cue = mode === 'park' ? coach.coaching(s, route === 'yard' ? coach.closest(world.spots, s) : undefined,
        route === 'park' ? index : undefined, target, false, surface, crossing).join('|') : '';
      const cam = camera.cam;
      samples.push([...keys.map(k => s[k]), s.trick.pitch, s.trick.yaw, s.trick.name ?? '',
        cam.position.x, cam.position.y, cam.position.z, cam.fov, cue, events.join('|')]);
      events.length = 0;
    }
    cases.push({ route, name, index, speed, actions, samples });
  }
  const pedal = { 1: { up: 1 } };
  for (const [i, piece] of yard.defaults.entries())
    replay('yard', world.course, yard.yardStart(i), i, piece, 0, pedal);
  const special = [
    ['ramp', 17, { 150: { style: true, up: 0, down: 1 }, 210: { style: false, up: 1, down: 0 } }],
    ['hurdle', 10, { 166: { light: true }, 172: { light: false } }],
    ['manual', 10, { 81: { trick: true }, 331: { trick: false } }],
    ['wall', 24, { 300: { light: true }, 306: { light: false } }],
    ['twin', 17, { 185: { steer: 1, light: true }, 192: { light: false, steer: 0 } }],
    ['flat', 0, { 1: { down: 1 }, 120: { down: 0, up: 1 }, 390: { steer: -0.7, down: 1 }, 457: { down: 0, steer: 0 } }],
    ['spring', 10, { 61: { heavy: 1 }, 260: { heavy: 0, trick: true, steer: 1 }, 270: { steer: 0, trick: false } }],
  ];
  for (const [piece, speed, actions] of special) {
    const i = yard.defaults.indexOf(piece);
    replay('yard', world.course, yard.yardStart(i), i, piece + ' input', speed, { ...pedal, ...actions });
  }
  if (fast) return;
  const runs = park.buildPark();
  for (const [i, station] of park.stations.entries())
    replay('park', runs, park.startAt(i), i, station.name, 17, pedal);
  const course = (await load('world/course/descent')).buildDescent();
  for (const [i, z] of [-14, -293, -915, -1410, -2220, -3000].entries()) {
    const start = i === 0 ? course.start : { x: course.lineX(z), z, heading: course.spine.heading(z) };
    replay(i % 2 ? 'flowScore' : 'timeAttack', course, start, i, 'descent ' + z, i ? 24 : 0, pedal);
  }
  const { EndlessGenerator } = await load('world/course/endless');
  const generator = new EndlessGenerator(276);
  const endless = generator.course;
  replay('endless', endless, endless.start, 0, 'seed 276', 14, pedal);
  // Exercise the last fully painted rows (where the flower stencil
  // crosses the horizon) and keep going past the first ring wrap.
  const { hf } = endless;
  const fields = [hf.h, hf.map, hf.ceil].map(array => new Uint32Array(array.buffer));
  for (let z = -44; z >= -560; z -= 4) {
    endless.stream(z);
    const end = generator.rowGen;
    const hashes = fields.map(words => {
      let hash = 2166136261;
      for (let r = end - 4; r < end; r++) {
        const base = hf.idx(0, r);
        for (let col = 0; col < hf.nx; col++) hash = Math.imul(hash ^ words[base + col], 16777619);
      }
      return hash >>> 0;
    });
    stream.push({ z, endRow: end, startRow: hf.rowLo, hashes });
  }
});

const luau = process.env.LUAU || (process.platform === 'win32' && fs.existsSync(path.join(output, 'tools/luau/luau.exe'))
  ? path.join(output, 'tools/luau/luau.exe') : 'luau');
const test = path.join(output, 'parity.luau');
fs.writeFileSync(path.join(output, 'fixtures.luau'), 'return ' + dump({ keys, cases, stream }) + '\n');
fs.copyFileSync(new URL('./parity.luau', import.meta.url), test);
// The cape renderer's inner loop uses native Luau vectors. Feed it the
// same compiled constants as the reference cape on the command line.
const solver = fs.readFileSync(new URL('../src/client/CapeCloth.luau', import.meta.url), 'utf8');
const standalone = solver.replace(/local E = game:GetService\("ReplicatedStorage"\).Engine\r?\nlocal K = require\(E.sim.cape.ClothSim\)/,
  'local K = require("./generated/Engine/sim/cape/ClothSim")');
if (solver === standalone) throw Error('Cannot resolve the cloth tuning for the CLI');
fs.writeFileSync(path.join(output, 'CapeCloth.luau'), standalone);
fs.copyFileSync(new URL('./cloth.luau', import.meta.url), path.join(output, 'cloth.luau'));
for (const file of ['cloth.luau', test]) {
  const proc = spawnSync(luau, ['-O2', file], { stdio: 'inherit', timeout: 240000, cwd: output });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) process.exit(proc.status ?? 1);
}
