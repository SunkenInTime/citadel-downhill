// Headless rampart sanity run: the real sim (src/sim/step.ts) on the real Descent course, no renderer.
// 1. Wall rides entered at several points along both wall spans, hands off: every watch turret must be
//    swelled round and every large turret kicked off from, with no bail and no jolt in the line.
// 2. Merlon-rail grinds ridden to the rail's end at a large turret: rolled straight hands off (to the
//    STEP OFF), fishtailed (A / D swung through the line), and an end pop (Space pressed, let go).
// 3. Wash-offs: a slide held pegged on the merlons from several points before a large turret, both
//    ways (toward the walk and the meadow), never into the stone.
// Clearances are measured against the turret models' own radius at the rider's height (pass
// --models to read another kit, e.g. blender/fortress/v7), not against the colliders.
// Usage: node scripts/sim_rampart.mjs [--models public/assets/models] [--json out.json]
import { createServer } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const modelDir = resolve(root, arg('--models', 'public/assets/models'));

/** Max stone radius per 0.5 m of height for a turret GLB (masonry only: moss and grass skirts are soft). */
function stoneProfile(file) {
  const b = readFileSync(resolve(modelDir, file));
  const jl = b.readUInt32LE(12);
  const j = JSON.parse(b.subarray(20, 20 + jl).toString('utf8'));
  const bin = 20 + jl + 8;
  const rows = new Float64Array(48);
  for (const m of j.meshes) for (const pr of m.primitives) {
    if (!/Stone|Trim/.test(j.materials[pr.material].name)) continue;
    const a = j.accessors[pr.attributes.POSITION], bv = j.bufferViews[a.bufferView];
    const stride = bv.byteStride || 12, off = bin + (bv.byteOffset || 0) + (a.byteOffset || 0);
    for (let i = 0; i < a.count; i++) {
      const x = b.readFloatLE(off + i * stride), y = b.readFloatLE(off + i * stride + 4), z = b.readFloatLE(off + i * stride + 8);
      const k = Math.floor(y * 2);
      if (k >= 0 && k < rows.length) rows[k] = Math.max(rows[k], Math.hypot(x, z));
    }
  }
  return (h) => rows[Math.min(rows.length - 1, Math.max(0, Math.floor(h * 2)))];
}

const server = await createServer({ root, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
let failed = false;
try {
  const load = (p) => server.ssrLoadModule(p);
  const { buildDescent } = await load('/src/world/course/descent.ts');
  const { step, createSimContext } = await load('/src/sim/step.ts');
  const { createRiderState, emptyInput } = await load('/src/sim/RiderState.ts');
  const { EventBus } = await load('/src/core/events.ts');
  const { DT } = await load('/src/config/tuning.ts');
  const { WALL_X, MERLON_H, BAY } = await load('/src/world/types.ts');

  const course = buildDescent();
  const prof = { turretL: stoneProfile('fortress_turret_large.glb'), turretLB: stoneProfile('fortress_turret_large_b.glb'), turretS: stoneProfile('fortress_turret_small.glb') };
  const turrets = course.placements.filter((p) => p.asset === 'turretL' || p.asset === 'turretLB' || p.asset === 'turretS');
  /** Gap (m) between a point and the nearest turret's stone at that height; negative is inside it. */
  const stoneGap = (x, y, z) => {
    let best = Infinity, who = null;
    for (const t of turrets) {
      if (Math.abs(t.z - z) > 14) continue;
      const h = (y - t.y) / t.sy;
      if (h < 0 || h > 18.2) continue;
      const gap = Math.hypot(x - t.x, z - t.z) - prof[t.asset](h) * t.sx;
      if (gap < best) { best = gap; who = t; }
    }
    return { gap: best, who };
  };

  /** The collider's stone radius over a rider's height (its measured profile when it has one, as Course.collide reads it). */
  const drumR = (c, y) => {
    if (!c.prof) return c.r;
    const at = (h) => { const p = c.prof; if (h <= p[0][0]) return p[0][1]; for (let i = 1; i < p.length; i++) if (h <= p[i][0]) return p[i - 1][1] + (p[i][1] - p[i - 1][1]) * (h - p[i - 1][0]) / (p[i][0] - p[i - 1][0]); return p[p.length - 1][1]; };
    const a = y - c.foot, b = a + 1.6;
    let m = Math.max(at(a), at(b));
    for (const [h, r] of c.prof) if (h > a && h < b) m = Math.max(m, r);
    return m;
  };
  const run = (label, init, input, seconds) => {
    const ev = new EventBus();
    const log = [];
    const s = createRiderState(init.x, init.y, init.z, 0);
    ev.on((e) => { if (['wallStart', 'wallEnd', 'bail', 'latch', 'unlatch', 'land', 'callout'].includes(e.type)) log.push({ t: +s.t.toFixed(2), z: +s.z.toFixed(1), ...e }); });
    const ctx = createSimContext(course, ev, 'timeAttack');
    Object.assign(s, { vx: init.vx ?? 0, vy: init.vy ?? 0, vz: init.vz, speed: Math.hypot(init.vx ?? 0, init.vz), mode: 'air', started: true, airT: 0.3 });
    const inp = emptyInput();
    let minGap = Infinity, minAt = null, maxJolt = 0, prevX = s.x, prevDX = 0, wallTicks = 0, modes = new Set(), wallDist = 0, grindDist = 0, watchPassed = 0;
    const seenWatch = new Set();
    /** Gap to the nearest large-turret collider (rider radius 0.35) once off the rail or the face: below 0 the sim is shoving the rider. */
    let minCollider = Infinity;
    for (let i = 0; i < seconds / DT; i++) {
      input?.(s, inp, i * DT);
      const z0 = s.z;
      step(s, inp, ctx, DT);
      modes.add(s.mode);
      if (s.mode === 'bail') break;
      if (s.mode === 'wall') wallDist += z0 - s.z;
      if (s.mode === 'air' || s.mode === 'ground') {
        for (const c of course.colliders) {
          if (c.name !== 'turret' || Math.abs(c.z - s.z) > 12 || s.y > c.y1 - 0.15 || s.y + 1.6 < c.y0) continue;
          minCollider = Math.min(minCollider, Math.hypot(s.x - c.x, s.z - c.z) - drumR(c, s.y) - 0.35);
        }
      }
      if (s.mode === 'grind') grindDist += Math.abs(z0 - s.z);
      if (s.mode === 'wall' || s.mode === 'grind' || s.mode === 'air') {
        const g = stoneGap(s.x, s.y + 0.5, s.z);
        if (g.gap < minGap) { minGap = g.gap; minAt = { z: +s.z.toFixed(1), h: +(s.y - course.wallBase(s.z)).toFixed(1), mode: s.mode, asset: g.who?.asset }; }
        if (s.mode === 'wall' && g.who?.asset === 'turretS' && Math.abs(g.who.z - s.z) < 0.4 && !seenWatch.has(g.who)) { seenWatch.add(g.who); watchPassed++; }
      }
      // lateral jolt on the wall line: second difference of x per tick (a smooth swell stays tiny)
      if (s.mode === 'wall') { const dx = s.x - prevX; if (wallTicks++ > 2) maxJolt = Math.max(maxJolt, Math.abs(dx - prevDX)); prevDX = dx; } else { prevDX = 0; wallTicks = 0; }
      prevX = s.x;
      if (!Number.isFinite(s.x + s.y + s.z)) { log.push({ type: 'NaN' }); break; }
    }
    // a hands-off rider left to roll will sooner or later meet a gate or a turret on the meadow: only a
    // bail on the wall or rail, or within 1.2 s of leaving it, is the feature's doing
    const left = log.filter((e) => e.type === 'wallEnd' || e.type === 'unlatch').map((e) => e.t).pop();
    const bailT = log.filter((e) => e.type === 'bail').map((e) => e.t)[0];
    const bails = bailT !== undefined && (left === undefined || bailT - left < 1.2) ? 1 : 0;
    const out = { label, bail: bails ? s.bailReason : null, laterBail: !bails && s.mode === 'bail' ? `${s.bailReason} ${(bailT - left).toFixed(1)} s after leaving, hands off` : null, wallDist: +wallDist.toFixed(1), grindDist: +grindDist.toFixed(1), watchPassed, minStoneGap: +minGap.toFixed(2), minAt, minTurretCollider: Number.isFinite(minCollider) ? +minCollider.toFixed(2) : null, maxJoltCm: +(maxJolt * 100).toFixed(2), modes: [...modes], events: log.map((e) => `${e.t}s z${e.z} ${e.type}${e.text ? ':' + e.text : ''}${e.grade ? ':' + e.grade : ''}`) };
    failed = failed || bails > 0;
    return out;
  };

  const results = [];
  const base = (z) => course.wallBase(z);
  /** Fishtail on a rail: A / D swung key to key every 0.5 s. */
  const fishtail = (s, t) => (s.mode === 'grind' ? (Math.floor(t / 0.5) % 2 ? -1 : 1) : 0);
  // 1. wall rides: enter 5 m up the face at a shallow angle, 22 m/s, hands off
  for (const z of [-712, -806, -1000, -1290, -1700, -2100, -2500, -2890]) {
    results.push(run(`wall ride from z=${z}`, { x: WALL_X - 1.4, y: base(z) + 5, z, vx: 5.5, vz: -22, vy: 1 }, null, 14));
  }
  // and held high (steer up) so the line passes the watch turrets' crowns and tops out over the wall
  results.push(run('wall ride from z=-1000, held up', { x: WALL_X - 1.4, y: base(-1000) + 6, z: -1000, vx: 5.5, vz: -22, vy: 2 }, (s, inp) => { inp.steer = s.mode === 'wall' ? 1 : 0; }, 10));
  // 2. merlon rail grinds: drop onto the rail a few metres past a large turret, ride to its end at the next one
  const rails = course.rails.filter((r) => r.merlon && r.length > 30);
  for (const r of [rails[2], rails[5], rails[Math.min(rails.length - 1, 12)]].filter(Boolean)) {
    const z = r.maxZ - 6;
    const init = { x: WALL_X + (BAY.merlonX[0] + BAY.merlonX[1]) / 2, y: base(z) + MERLON_H + 0.4, z, vz: -18, vy: -0.5 };
    results.push(run(`rail grind from z=${z.toFixed(0)} (rail ${r.id}, ${r.length.toFixed(0)} m), rolled straight, no exit`, init, null, 12));
    results.push(run(`rail grind from z=${z.toFixed(0)}, fishtailed, no exit`, init, (s, inp, t) => { inp.steer = fishtail(s, t); }, 12));
    let held = false;
    results.push(run(`rail grind from z=${z.toFixed(0)}, end pop steering to the walk`, init, (s, inp) => {
      const left = s.rail ? (s.railDir > 0 ? s.rail.length - s.railS : s.railS) : 99;
      inp.steer = s.mode === 'grind' && left < 6 ? -1 : 0;
      // Space pressed with 3 m to go, let go at 1.6 m: the pop
      const want = s.mode === 'grind' && left < 3 && left >= 1.6;
      inp.lightPressed = want && !held; inp.light = want; held = want;
    }, 12));
    // wash-offs: thrown full one way from a few points down the rail, held pegged
    for (const side of [1, -1]) for (const d of [8, 20, 34]) {
      if (d > r.length - 8) continue;
      const zw = r.maxZ - d;
      // (held from the latch on, through the drop and the landing: the whip carried into the slide)
      let on = false;
      results.push(run(`rail wash-off ${side > 0 ? 'toward the walk' : 'toward the meadow'} from z=${zw.toFixed(0)} (rail ${r.id})`, { ...init, z: zw, y: base(zw) + MERLON_H + 0.4 }, (s, inp) => { on = on || s.mode === 'grind'; inp.steer = on && s.mode !== 'ground' ? side : 0; }, 6));
    }
  }
  for (const r of results) {
    console.log(`${r.bail ? 'BAIL(' + r.bail + ')' : 'ok  '} ${r.label}${r.laterBail ? ` [later: ${r.laterBail}]` : ''}: wall ${r.wallDist} m, grind ${r.grindDist} m, watch turrets passed ${r.watchPassed}, min stone gap ${r.minStoneGap} m${r.minAt ? ` (${r.minAt.asset} z=${r.minAt.z} h=${r.minAt.h} ${r.minAt.mode})` : ''}, large-turret collider gap after leaving ${r.minTurretCollider ?? 'n/a'} m, max lateral jolt on the face ${r.maxJoltCm} cm/tick²`);
    console.log('      ' + r.events.join(' | '));
  }
  const out = arg('--json', null);
  if (out) writeFileSync(resolve(out), JSON.stringify({ models: modelDir, results }, null, 2));
} catch (e) {
  failed = true;
  console.log('harness:', e && e.stack || e);
} finally {
  await server.close();
  process.exit(failed ? 1 : 0);
}
