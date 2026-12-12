// Headless collision check of the fortress kit against the real sim (src/world/Course + src/sim/step),
// on the Descent and on an Endless window (its curving wall). No renderer.
//  1. Wall-walk surface: every bay's paving reads WALKWAY_H above the bay's sheared foot with the
//     slab's own normal (no cliff-step spike), nothing stands in front of the cornice, and every
//     merlon rail point sits on the merlons.
//  2. Riding the walk: a lane-kept cruise, slides into the merlon breastwork and the rear curb, and
//     charged hops over each, in the bay's own frame.
//  3. Turrets: collider radius against the GLB's stone at every height, walkway clearance, roofs.
//  4. Endless curving wall: wall rides, Rampart Crown onto the walk, merlon grinds to STEP OFF / WASH OFF
//     (and the seed-1234 regressions: a grind rolled straight from z -818 at 14 m/s, a slide washed out toward
//     the walk from z -434 at 25 m/s), a slide into the merlons / curb leaning away from them, a bail tumble kept outside them.
//  5. Aqueduct and standalone parapets, bastion ramp toes / flanks / backs, the escarpment's rock against
//     the cliff GLBs' own triangles (including the Descent's upper terrace at z -388.5).
// Usage: node scripts/sim_collision.mjs [--seed 1234] [--json out.json]
import { createServer } from 'vite';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const seed = Number(arg('--seed', '1234'));
const R = 0.35; // rider radius in collisions()

/** Max stone radius per 0.5 m of height for a turret GLB (masonry only). */
function stoneProfile(file) {
  const b = readFileSync(resolve(root, 'public/assets/models', file));
  const jl = b.readUInt32LE(12);
  const j = JSON.parse(b.subarray(20, 20 + jl).toString('utf8'));
  const bin = 20 + jl + 8;
  const rows = new Float64Array(40);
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
  // a band with no vertex of its own (a plain stretch of drum between two rings of vertices) is
  // the stone of the bands either side of it
  for (let k = 1; k < rows.length - 1; k++) if (rows[k] === 0) {
    let a = k - 1, b = k + 1;
    while (b < rows.length - 1 && rows[b] === 0) b++;
    rows[k] = Math.max(rows[a], rows[b]);
  }
  return (h) => rows[Math.min(rows.length - 1, Math.max(0, Math.floor(h * 2)))];
}

// ------------------------------------------------------------------ cliff GLBs (ground truth for the rock)
const CLIFF_FILES = { cliffA: 'cliff_monolith_a.glb', cliffB: 'cliff_monolith_b.glb', cliffButtress: 'cliff_buttress.glb' };
const cliffMesh = {};
function cliffTris(asset) {
  if (cliffMesh[asset]) return cliffMesh[asset];
  const b = readFileSync(resolve(root, 'public/assets/models', CLIFF_FILES[asset]));
  const jl = b.readUInt32LE(12);
  const j = JSON.parse(b.subarray(20, 20 + jl).toString('utf8'));
  const bin = 20 + jl + 8;
  const pr = j.meshes[0].primitives[0];
  const a = j.accessors[pr.attributes.POSITION], bv = j.bufferViews[a.bufferView];
  const off = bin + (bv.byteOffset || 0) + (a.byteOffset || 0), st = bv.byteStride || 12;
  const ia = j.accessors[pr.indices], ibv = j.bufferViews[ia.bufferView], io = bin + (ibv.byteOffset || 0) + (ia.byteOffset || 0);
  const P = new Float32Array(a.count * 3);
  for (let i = 0; i < a.count; i++) for (let k = 0; k < 3; k++) P[i * 3 + k] = b.readFloatLE(off + i * st + k * 4);
  const I = new Uint32Array(ia.count);
  for (let k = 0; k < ia.count; k++) I[k] = ia.componentType === 5125 ? b.readUInt32LE(io + k * 4) : b.readUInt16LE(io + k * 2);
  return (cliffMesh[asset] = { P, I });
}
/** A placed cliff piece's triangles in world space (as Fortress.placementMatrix draws it: T * R * shear * S). */
const worldRock = new Map();
function rockWorld(p) {
  let w = worldRock.get(p);
  if (w) return w;
  const { P, I } = cliffTris(p.asset);
  const co = Math.cos(p.rotY), si = Math.sin(p.rotY);
  const V = new Float32Array(P.length);
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i] * p.sx, y = P[i + 1] * p.sy, z = P[i + 2] * p.sz;
    V[i] = p.x + x * co + z * si; V[i + 1] = p.y + y - p.shear * z; V[i + 2] = p.z - x * si + z * co;
  }
  worldRock.set(p, (w = { V, I }));
  return w;
}
function clipPoly(poly, ax, lo, sg) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const da = (a[ax] - lo) * sg, db = (b[ax] - lo) * sg;
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) { const t = da / (da - db); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]); }
  }
  return out;
}
/** The rock's triangles within a world z slab [z - r, z + r] (clipped to it). */
function rockSlab(course, z, r) {
  const out = [];
  for (const p of course.placements) {
    if (!CLIFF_FILES[p.asset] || Math.abs(p.z - z) > 90) continue;
    const { V, I } = rockWorld(p);
    for (let k = 0; k < I.length; k += 3) {
      const a = I[k] * 3, b = I[k + 1] * 3, c = I[k + 2] * 3;
      if (Math.max(V[a + 2], V[b + 2], V[c + 2]) < z - r || Math.min(V[a + 2], V[b + 2], V[c + 2]) > z + r) continue;
      const q = clipPoly(clipPoly([[V[a], V[a + 1], V[a + 2]], [V[b], V[b + 1], V[b + 2]], [V[c], V[c + 1], V[c + 2]]], 2, z - r, 1), 2, z + r, -1);
      if (q.length >= 3) out.push(q);
    }
  }
  return out;
}
/** The plan distance from (x, z) to the rock in a slab between heights y0..y1 (0 inside it). */
function rockDist(slab, x, z, y0, y1) {
  let m = Infinity;
  for (const q of slab) {
    const c = clipPoly(clipPoly(q, 1, y0, 1), 1, y1, -1);
    if (c.length < 3) continue;
    let inside = false;
    for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
      const a = c[i], b = c[j];
      if ((a[2] > z) !== (b[2] > z) && x < ((b[0] - a[0]) * (z - a[2])) / (b[2] - a[2]) + a[0]) inside = !inside;
      const ex = b[0] - a[0], ez = b[2] - a[2], l = ex * ex + ez * ez;
      const t = l > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * ex + (z - a[2]) * ez) / l)) : 0;
      m = Math.min(m, Math.hypot(x - a[0] - ex * t, z - a[2] - ez * t));
    }
    if (inside) return 0;
  }
  return m;
}
/** Smallest world x of rock in a slab between heights y0..y1 (the escarpment stands at +x of the ride). */
function rockX(slab, y0, y1) {
  let m = Infinity;
  for (const q of slab) for (const v of clipPoly(clipPoly(q, 1, y0, 1), 1, y1, -1)) if (v[0] < m) m = v[0];
  return m;
}

const results = [];
let failed = false;
const report = (name, ok, detail) => {
  results.push({ name, ok, detail });
  if (!ok) failed = true;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`);
};
const f2 = (v) => (Number.isFinite(v) ? +v.toFixed(3) : v);

const server = await createServer({ root, server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
try {
  const load = (p) => server.ssrLoadModule(p);
  const { buildDescent } = await load('/src/world/course/descent.ts');
  const { EndlessGenerator } = await load('/src/world/course/endless.ts');
  const { step, createSimContext } = await load('/src/sim/step.ts');
  const { createRiderState, emptyInput } = await load('/src/sim/RiderState.ts');
  const { EventBus } = await load('/src/core/events.ts');
  const { DT } = await load('/src/config/tuning.ts');
  const { WALKWAY_H, MERLON_H, BAY } = await load('/src/world/types.ts');
  const { drumRadius } = await load('/src/world/Course.ts');

  const glb = { turretL: stoneProfile('fortress_turret_large.glb'), turretLB: stoneProfile('fortress_turret_large_b.glb'), turretS: stoneProfile('fortress_turret_small.glb') };
  // the Endless window streamed on as a rider would take it, so its wall runs well past the start
  // (its last few bays stand at the window's provisional closing head: tests keep clear of them)
  const endless = new EndlessGenerator(seed).course;
  for (let z = 0; z >= -400; z -= 8) endless.stream(z);
  const courses = [['Descent', buildDescent()], ['Endless', endless]];
  const hit = { h: 0, nx: 0, ny: 1, nz: 0, stone: false, deck: null, walkway: false };
  const ch = { hit: false, nx: 0, nz: 0, depth: 0, collider: null, wall: false };
  const bh = { bay: null, lx: 0, f: 0, foot: 0 };
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

  /** Bay frame <-> world. */
  const bayPoint = (b, lx, f) => ({ x: b.x + lx * b.cos - f * b.sin, z: b.z - lx * b.sin - f * b.cos, foot: b.y + b.shear * f });
  const bayHeading = (b) => Math.atan2(b.sin, b.cos); // heading whose forward is the bay's local -Z

  /** Run the sim from a state; `ctl(s, inp, t)` drives it, `tick(s, t)` observes. Returns the event log. */
  const ride = (course, init, ctl, seconds, tick) => {
    const ev = new EventBus();
    const s = createRiderState(init.x, init.y, init.z, init.heading ?? 0);
    const log = [];
    ev.on((e) => { if (['bail', 'land', 'latch', 'unlatch', 'wallStart', 'wallEnd', 'callout'].includes(e.type)) log.push({ t: +s.t.toFixed(2), ...e, mode: s.mode, x: s.x, y: s.y, z: s.z, heading: s.heading }); });
    const ctx = createSimContext(course, ev, 'timeAttack');
    Object.assign(s, { started: true, speed: init.speed ?? 0, vx: init.vx ?? 0, vy: init.vy ?? 0, vz: init.vz ?? 0, mode: init.mode ?? 'ground' });
    if (s.mode === 'ground') { course.groundAt(s.x, s.z, s.y + 0.4, hit); s.y = hit.h; s.nx = hit.nx; s.ny = hit.ny; s.nz = hit.nz; }
    if (s.mode === 'air') s.airT = 0.3;
    const inp = emptyInput();
    let prevLight = false;
    for (let i = 0; i < seconds / DT; i++) {
      Object.assign(inp, emptyInput());
      ctl?.(s, inp, i * DT);
      inp.lightPressed = inp.light && !prevLight; inp.lightReleased = !inp.light && prevLight; prevLight = inp.light;
      step(s, inp, ctx, DT);
      tick?.(s, i * DT);
      if ((s.mode === 'bail' && !init.tumble) || !Number.isFinite(s.x + s.y + s.z)) break;
      if (s.mode === 'bail' && s.bailT > 0.75) break;
    }
    return { s, log, bail: log.find((e) => e.type === 'bail') };
  };
  const evs = (log) => log.map((e) => `${e.t}s ${e.type}${e.text ? ':' + e.text : ''}${e.grade ? ':' + e.grade : ''}`).join(' | ');

  for (const [mode, course] of courses) {
    const bays = course.wallBays;
    // ------------------------------------------------------------------ 1. surface
    {
      let n = 0, maxErr = 0, minNy = 1, maxNorm = 0, buried = 0, phantom = 0, pts = 0;
      /** The paving's top at a point, independently: the highest slab of any bay whose run covers it (two overlap inside a bend). */
      const slabTop = (x, z) => {
        let best = null;
        for (const b of bays) {
          const dx = x - b.x, dz = z - b.z;
          const lx = dx * b.cos - dz * b.sin, f = -(dx * b.sin + dz * b.cos);
          if (f < 0 || f > b.len || lx < BAY.slabX[0] || lx > BAY.slabX[1]) continue;
          const y = b.y + b.shear * f + WALKWAY_H;
          if (!best || y > best.y) { const g = b.shear, l = Math.hypot(1, g); best = { y, n: [(b.sin * g) / l, 1 / l, (b.cos * g) / l] }; }
        }
        return best;
      };
      for (const b of bays) {
        for (let f = 0.25; f < b.len; f += 0.5) {
          for (const lx of [0.6, 1.6, 2.4, 3.3, 4.2, 5.2, 5.98]) {
            const p = bayPoint(b, lx, f);
            const want = slabTop(p.x, p.z);
            course.groundAt(p.x, p.z, p.foot + 13.09, hit);
            if (hit.deck) continue; // The Leap's ramp stands on the walk
            n++;
            if (hit.h > want.y + 0.01) { buried++; continue; } // a wall head's grass shoulder over the paving
            maxErr = Math.max(maxErr, Math.abs(hit.h - want.y));
            minNy = Math.min(minNy, hit.ny);
            maxNorm = Math.max(maxNorm, Math.abs(hit.nx - want.n[0]), Math.abs(hit.ny - want.n[1]), Math.abs(hit.nz - want.n[2]));
          }
          // in front of the cornice there is no paving, whoever is up at walkway height (a wall
          // head's grass shoulder, banked up over the masonry, is real ground)
          const q = bayPoint(b, 0.3, f);
          // (a watch turret standing proud of the face has its own roof there)
          if (course.colliders.some((c) => c.prof && Math.hypot(q.x - c.x, q.z - c.z) < c.prof[c.prof.length - 1][1] + 0.1)) continue;
          pts++;
          course.groundAt(q.x, q.z, q.foot + 13.09, hit);
          if (hit.walkway || Math.abs(hit.h - (q.foot + WALKWAY_H)) < 0.05) phantom++;
        }
      }
      report(`${mode}: wall-walk paving (${bays.length} bays, ${n} points)`, maxErr < 0.002 && minNy > 0.95 && maxNorm < 1e-6,
        `height error max ${f2(maxErr * 100)} cm (paving = foot + ${WALKWAY_H}), min ny ${f2(minNy)}, max normal deviation from the slab's ${maxNorm.toExponential(1)}, buried under a head's shoulder ${buried}`);
      report(`${mode}: no paving in front of the cornice`, phantom === 0, `${phantom} of ${pts} points at bay x 0.3 (walkway height) read a floor at the paving`);
      let railErr = 0, railPts = 0;
      for (const r of course.rails) {
        if (!r.merlon) continue;
        for (let k = 0; k < r.pts.length; k += 3) {
          if (!course.bayAt(r.pts[k], r.pts[k + 2], bh)) continue;
          railPts++;
          railErr = Math.max(railErr, Math.abs(bh.lx - (BAY.merlonX[0] + BAY.merlonX[1]) / 2), Math.abs(r.pts[k + 1] - bh.foot - MERLON_H));
        }
      }
      report(`${mode}: merlon rails on the merlons`, railErr < 0.02, `${railPts} rail points, worst offset from bay x ${(BAY.merlonX[0] + BAY.merlonX[1]) / 2} (the merlons' middle) / foot + ${MERLON_H}: ${f2(railErr * 100)} cm`);
    }

    // ------------------------------------------------------------------ 2. riding the walk
    // bays clear of the wall heads and The Leap, spread along the wall (Endless: the most curved first)
    const wallEnd = Math.min(...course.walls.map((w) => w.zBot));
    const clearOfHead = (z) => z - wallEnd > 100;
    const walkBays = bays.filter((b, i) => i > 1 && clearOfHead(b.z) && !course.decks.some((d) => Math.abs(d.z - b.z) < 60 && d.name === 'The Leap'));
    const pick = mode === 'Endless'
      ? [...walkBays].sort((a, b) => Math.abs(b.sin) - Math.abs(a.sin)).slice(0, 5)
      : [0.15, 0.3, 0.45, 0.6, 0.75, 0.9].map((q) => walkBays[Math.floor(q * (walkBays.length - 1))]);
    const lxOf = (s) => (course.bayAt(s.x, s.z, bh) ? bh : null);
    const keep = (target, kp = 1.2) => (s, inp) => {
      const b = lxOf(s);
      if (!b || s.mode !== 'ground') return;
      const vl = s.vx * b.bay.cos - s.vz * b.bay.sin;
      inp.steer = Math.max(-1, Math.min(1, kp * (target - b.lx) - 0.35 * vl));
    };
    for (const b of pick) {
      const tag = `${mode} bay z${b.z.toFixed(0)} (yaw ${(bayHeading(b) * 57.3).toFixed(1)}°)`;
      const heading = bayHeading(b);
      const start = (lx, f, speed) => { const p = bayPoint(b, lx, f); return { x: p.x, y: p.foot + WALKWAY_H, z: p.z, heading, speed }; };
      // a cruise down the clear lane beside the curb, three bays on: wheels on the paving, slab normal
      {
        let maxErr = 0, minNy = 1, maxNx = 0, lxMin = 9, lxMax = -9, ticks = 0, grass = 0;
        const r = ride(course, start(4.9, 2, 14), keep(4.9), 4.5, (s) => {
          const q = lxOf(s);
          if (!q || s.mode !== 'ground') return;
          ticks++;
          // (where a bay's chord sags under the spine the terrace's grass stands over its paving: the
          // wheels ride the visible top)
          const terrace = course.hf.heightAt(s.x, s.z), pave = q.foot + WALKWAY_H;
          if (terrace > pave) grass++;
          maxErr = Math.max(maxErr, Math.abs(s.y - Math.max(pave, terrace)));
          minNy = Math.min(minNy, s.ny); maxNx = Math.max(maxNx, Math.abs(s.nx));
          lxMin = Math.min(lxMin, q.lx); lxMax = Math.max(lxMax, q.lx);
        });
        report(`${tag}: cruise along the curb lane`, !r.bail && maxErr < 0.005 && minNy > 0.95 && ticks > 300,
          `${ticks} grounded ticks, wheel height error max ${f2(maxErr * 100)} cm${grass ? ` (${grass} ticks on terrace grass standing over a sagging bay's paving)` : ''}, min ny ${f2(minNy)}, max |nx| ${f2(maxNx)}, lane x ${f2(lxMin)}..${f2(lxMax)}${r.bail ? ', BAIL ' + r.s.bailReason : ''}`);
      }
      // steering into the merlon breastwork, and into the rear curb: they scrape along it, never through it
      // (the bike leans away from the stone it scrapes, never into it: lean + is to the rider's
      // right, and down the bay the curb is on the right, the merlons on the left)
      for (const [side, lx0, steer] of [['merlons', 2.6, -0.6], ['curb', 4.2, 0.6]]) {
        let worst = side === 'merlons' ? 9 : -9, contact = 0, leanIn = -9;
        const r = ride(course, start(lx0, 3, 13), (s, inp) => { inp.steer = s.mode === 'ground' ? steer : 0; }, 1.0, (s) => {
          const q = lxOf(s);
          if (!q || q.f > b.len - 3) return;
          const h = s.y - q.foot;
          if (h < WALKWAY_H - 0.1 || h > 13.0) return;
          // (in contact: held against the stone's face this tick)
          const touching = side === 'merlons' ? q.lx < BAY.merlonX[1] + R + 0.005 : q.lx > BAY.curbX[0] - R - 0.005;
          if (side === 'merlons') worst = Math.min(worst, q.lx); else worst = Math.max(worst, q.lx);
          if (touching && s.mode === 'ground') { contact++; leanIn = Math.max(leanIn, side === 'merlons' ? -s.lean : s.lean); }
        });
        const limit = side === 'merlons' ? BAY.merlonX[1] + R - 0.005 : BAY.curbX[0] - R + 0.005;
        const ok = side === 'merlons' ? worst >= limit : worst <= limit;
        report(`${tag}: steer into the ${side}`, ok && contact > 0 && leanIn <= 0.121, `${side === 'merlons' ? 'min' : 'max'} bay x ${f2(worst)} (stone face ${side === 'merlons' ? BAY.merlonX[1] : BAY.curbX[0]} ∓ ${R} rider), ${contact} ticks in contact, leaning into it at most ${f2(leanIn * 57.3)}°${r.bail ? `, bailed (${r.s.bailReason}): a head-on hit` : ', slid'}`);
      }
      // a bail against the merlons, ridden at them steeply: the tumble stays on the walk's side of them
      {
        let minLx = 9, tumble = 0;
        const r = ride(course, { ...start(3.2, 3, 14), heading: heading + 50 / 57.3, tumble: true }, null, 1.6, (s) => {
          const q = lxOf(s);
          if (!q || s.mode !== 'bail') return;
          tumble++;
          minLx = Math.min(minLx, q.lx);
        });
        void r;
        // (within a few cm: near a bay joint in a bend the tumble is pushed off the deeper of two bays)
        report(`${tag}: bail tumble against the merlons`, tumble > 20 && minLx >= BAY.merlonX[1] + R - 0.05, `${tumble} tumble ticks, nearest bay x ${f2(minLx)} (merlons' face ${BAY.merlonX[1]} + ${R})`);
      }
      // charged hops: over the curb onto the terrace, over the breastwork toward the meadow
      for (const [side, lx0, steer] of [['curb', 4.3, 0.55], ['merlons', 2.5, -0.55]]) {
        let inside = 0, minClear = 9;
        const r = ride(course, start(lx0, 2, 13), (s, inp, t) => {
          // (off the ground the rider pushes for it: with no grind magnet to drag the hop sideways
          // onto the merlons' rail, a half stick in the air drifts too slowly to clear before a turret)
          inp.steer = s.mode === 'air' ? Math.sign(steer) : steer;
          inp.light = t > 0.05 && t < 0.5;
        }, 2.2, (s) => {
          const q = lxOf(s);
          if (!q) return;
          const h = s.y - q.foot;
          // (the collision band tops out at the merlons' top less 0.25 m: the Crown and the rail's exits clear it)
          const [x0, x1, top] = side === 'curb' ? [BAY.curbX[0], BAY.curbX[1], BAY.curbTop - 0.05] : [BAY.merlonX[0], BAY.merlonX[1], MERLON_H - 0.25];
          if (q.lx > x0 - R + 0.01 && q.lx < x1 + R - 0.01) { minClear = Math.min(minClear, h - top); if (h < top - 0.01 && h > WALKWAY_H - 0.1) inside++; }
        });
        const q = lxOf(r.s);
        const where = q ? `ended at bay x ${f2(q.lx)}, ${f2(r.s.y - q.foot)} m up, mode ${r.s.mode}` : `ended off the bay (${r.s.mode})`;
        // (pressed against the merlons the hop goes straight up and drifts over them on air steer
        // alone: where a turret's drum stands within that flight, the hop meets the drum first,
        // in the air above the merlons, not their stone)
        const turretFirst = side === 'merlons' && r.bail && (r.s.bailReason === 'turret' || r.s.bailReason === 'watch') && q && r.s.y - q.foot > MERLON_H;
        const crossed = q ? (side === 'curb' ? q.lx > BAY.curbX[1] : q.lx < BAY.merlonX[0] || turretFirst) : true;
        report(`${tag}: hop over the ${side}`, inside === 0 && crossed, `${where}; lowest pass over the ${side} ${f2(minClear)} m above its collision top, ticks inside its stone ${inside}${r.bail ? `, then bail (${r.s.bailReason}) at ${r.bail.t}s` : ''} [${evs(r.log)}]`);
      }
    }

    // ------------------------------------------------------------------ 3. turrets
    {
      const turrets = course.placements.filter((p) => p.asset === 'turretL' || p.asset === 'turretLB' || p.asset === 'turretS');
      let over = 0, under = 0, n = 0, roofs = 0, roofOk = 0, walkClear = 0, walkN = 0;
      const walkFail = [], roofFail = [];
      for (const p of turrets) {
        const c = course.colliders.find((k) => k.prof && Math.abs(k.x - p.x) < 1e-6 && Math.abs(k.z - p.z) < 1e-6);
        if (!c) continue;
        const top = p.asset === 'turretS' ? 14 : 18;
        for (let h = 3.25; h < top - 0.25; h += 0.5) {
          // collider stone at a 0-height probe vs the model's own stone in that band
          const y = p.y + h * p.sy;
          let Rc = c.prof[c.prof.length - 1][1];
          for (let i = 1; i < c.prof.length; i++) if (h * p.sy <= c.prof[i][0]) { const a = c.prof[i - 1], b2 = c.prof[i]; Rc = a[1] + (b2[1] - a[1]) * (h * p.sy - a[0]) / (b2[0] - a[0]); break; }
          const Rg = glb[p.asset](h) * p.sx;
          n++; over = Math.max(over, Rc - Rg); under = Math.max(under, Rg - Rc);
          void y;
        }
        // the roof carries a rider coming down onto it, on its recessed deck inside the crenellated
        // ring (GLB: 16.96 / 13.14 under merlons to 18 / 14); the ring stands round them and its own
        // top carries whoever is up on it
        roofs++;
        const deck = p.y + (p.asset === 'turretS' ? 13.14 : 16.96 * p.sy);
        const onDeck = Math.abs(course.groundAt(p.x + 0.5, p.z, c.y1 + 0.2, hit).h - deck) < 0.01;
        // (probed on the meadow side of the drum, clear of the bay's own merlons)
        course.bayAt(p.x, p.z, bh);
        const mx = -bh.bay.cos, mz = bh.bay.sin;
        course.collide(p.x + mx * (c.roofR - 0.3), deck, p.z + mz * (c.roofR - 0.3), R, ch);
        const ringIn = ch.hit && ch.collider === c && ch.nx * mx + ch.nz * mz < -0.99;
        const ringTop = Math.abs(course.groundAt(p.x + mx * (c.roofR + 0.2), p.z + mz * (c.roofR + 0.2), c.y1 + 0.2, hit).h - c.y1) < 1e-6;
        const out = c.prof[c.prof.length - 1][1] + R - 0.1;
        course.collide(p.x + mx * out, deck + 0.1, p.z + mz * out, R, ch);
        const ringOut = ch.hit && ch.collider === c && ch.nx * mx + ch.nz * mz > 0.99;
        if (onDeck && ringIn && ringTop && ringOut) roofOk++;
        else if (roofFail.length < 3) roofFail.push(`${p.asset} z${p.z.toFixed(0)}: deck ${onDeck}, ring from inside ${ringIn}, ring top ${ringTop}, from outside ${ringOut}`);
        // on the wall-walk beside the drum: the gap the collider leaves matches the model's stone there
        if (course.bayAt(p.x, p.z, bh)) {
          const yW = bh.foot + WALKWAY_H;
          let Rg = 0;
          for (let hh = yW; hh <= yW + 1.6; hh += 0.1) Rg = Math.max(Rg, glb[p.asset]((hh - p.y) / p.sy) * p.sx);
          const ang = Math.atan2(-bh.bay.sin, bh.bay.cos); // bay +x in world
          const d = Rg + R + 0.03;
          course.collide(p.x + Math.cos(ang) * d, yW, p.z + Math.sin(ang) * d, R, ch);
          walkN++;
          if (!(ch.hit && ch.collider === c)) walkClear++;
          else if (walkFail.length < 3) walkFail.push(`${p.asset} z${p.z.toFixed(0)} walk at h/sy ${f2((yW - p.y) / p.sy)}: stone ${f2(Rg)} m, pushed ${f2(ch.depth)} m`);
        }
      }
      report(`${mode}: turret drum radius vs the models (${turrets.length} turrets, ${n} heights from 3.25 m)`, over < 0.25 && under < 0.25,
        `collider wider than the stone by at most ${f2(over)} m, stone outside the collider by at most ${f2(under)} m`);
      report(`${mode}: turret roofs: the recessed deck carries a rider, its crenellated ring stands round it`, roofOk === roofs, `${roofOk} / ${roofs}${roofFail.length ? ' — ' + roofFail.join('; ') : ''}`);
      report(`${mode}: walkway beside a turret drum is clear 3 cm past its stone`, walkClear === walkN, `${walkClear} / ${walkN}${walkFail.length ? ' — ' + walkFail.join('; ') : ''}`);
      // riding the curb lane past every large turret on a stretch of wall: never touches it
      const large = turrets.filter((p) => p.asset !== 'turretS' && course.bayAt(p.x, p.z, bh) && bh.f > 2 && bh.f < bh.bay.len - 2).slice(0, 4);
      for (const p of large) {
        course.bayAt(p.x, p.z, bh);
        const b = bh.bay, f0 = Math.max(0.5, bh.f - 10);
        const q = bayPoint(b, 5.0, f0);
        let touch = 0;
        const r = ride(course, { x: q.x, y: q.foot + WALKWAY_H, z: q.z, heading: bayHeading(b), speed: 12 }, keep(5.0, 2), 1.6, (s) => {
          course.collide(s.x, s.y, s.z, R, ch);
          if (ch.hit && ch.collider?.name === 'turret') touch++;
        });
        report(`${mode}: curb lane past the large turret at z${p.z.toFixed(0)}`, !r.bail && touch === 0, `${touch} ticks touching its drum${r.bail ? ', BAIL ' + r.s.bailReason : ''}`);
      }
    }

    // ------------------------------------------------------------------ 4. wall rides, crown, merlon grinds (Endless: curving)
    if (mode === 'Endless') {
      const zs = [];
      for (const b of [...bays].sort((a, c) => Math.abs(c.sin) - Math.abs(a.sin))) {
        const z = b.z - 6;
        if (course.wallAt(z + 30) && clearOfHead(z - 60) && !zs.some((q) => Math.abs(q - z) < 60)) zs.push(z);
        if (zs.length >= 4) break;
      }
      for (const z of zs) {
        const ws = course.wallSlope(z), inv = 1 / Math.hypot(1, ws);
        const fwd = [-ws * inv, -inv], nrm = [inv, -ws * inv];
        const wx = course.wallX(z), base = course.wallBase(z);
        for (const held of [false, true]) {
          let headErr = 0, crownLand = null, crowned = false, prevMode = 'air';
          const init = { x: wx - 1.4 * nrm[0], y: base + 5 + (held ? 1 : 0), z: z - 1.4 * nrm[1], vx: 22 * fwd[0] + 5.5 * nrm[0], vz: 22 * fwd[1] + 5.5 * nrm[1], vy: held ? 2 : 1, mode: 'air', speed: 22 };
          const r = ride(course, init, (s, inp) => { if (held) inp.steer = s.mode === 'wall' ? 1 : 0; }, held ? 8 : 6, (s) => {
            if (s.mode === 'wall') headErr = Math.max(headErr, Math.abs(wrap(s.heading - Math.atan2(-s.vx, -s.vz))));
            if (s.mode === 'air' && s.crownT === 0) crowned = true;
            // the first tick down after the Crown: on the paving, pointing along the wall's line
            if (crowned && !crownLand && s.mode === 'ground' && prevMode === 'air' && course.bayAt(s.x, s.z, bh)) {
              crownLand = { lx: bh.lx, dy: s.y - bh.foot - WALKWAY_H, head: wrap(s.heading - Math.atan(course.wallSlope(s.z))) };
            }
            prevMode = s.mode;
          });
          const ends = r.log.filter((e) => e.type === 'wallEnd');
          const wallBail = r.bail && (!ends.length || r.bail.t - ends[ends.length - 1].t < 1.2);
          const crownOk = !crowned || (crownLand && Math.abs(crownLand.dy) < 0.005 && crownLand.lx > BAY.merlonX[1] && crownLand.lx < BAY.curbX[0] && Math.abs(crownLand.head) < 0.02);
          report(`Endless: wall ride z${z.toFixed(0)} (wall yaw ${(Math.atan(ws) * 57.3).toFixed(1)}°)${held ? ', held up' : ''}`, !wallBail && headErr < 1e-6 && crownOk,
            `heading vs velocity on the face ${headErr.toExponential(1)} rad${crowned ? `, Crown landing ${crownLand ? `bay x ${f2(crownLand.lx)}, ${f2(crownLand.dy * 100)} cm off the paving, heading ${f2(crownLand.head * 57.3)}° off the wall line` : 'none'}` : ''}${r.bail ? `, bail (${r.s.bailReason}) at ${r.bail.t}s${wallBail ? ' ON THE FEATURE' : ', hands off long after'}` : ''} [${evs(r.log)}]`);
        }
      }
      // merlon grinds: rolled straight to the STEP OFF before a large turret, and held in a slide to a WASH OFF
      const rails = course.rails.filter((r) => r.merlon && r.length > 40 && clearOfHead(r.minZ)).sort((a, b) => b.maxZ - a.maxZ).slice(0, 4);
      for (const rail of rails) {
        const k = 3; // a few metres into the rail
        const p = [rail.pts[k], rail.pts[k + 1], rail.pts[k + 2]], q = [rail.pts[k + 3], rail.pts[k + 4], rail.pts[k + 5]];
        const l = Math.hypot(q[0] - p[0], q[2] - p[2]);
        const t = [(q[0] - p[0]) / l, (q[2] - p[2]) / l];
        const init = { x: p[0], y: p[1] + 0.4, z: p[2], vx: 18 * t[0], vz: 18 * t[1], vy: -0.5, mode: 'air', speed: 18 };
        for (const hands of ['rolled straight', 'washed out']) {
          let walkLand = null;
          const r = ride(course, init, (s, inp) => { if (hands === 'washed out') inp.steer = s.mode === 'grind' ? 1 : 0; }, 10);
          const off = r.log.find((e) => e.text === 'STEP OFF' || e.text === 'WASH OFF');
          const land = off && r.log.find((e) => e.type === 'land' && e.t > off.t);
          if (land && course.bayAt(land.x, land.z, bh)) walkLand = { lx: bh.lx, dy: land.y - bh.foot - WALKWAY_H };
          const bailNear = r.bail && off && r.bail.t - off.t < 1.2;
          report(`Endless: merlon grind z${rail.maxZ.toFixed(0)} (${rail.length.toFixed(0)} m), ${hands}`, !!off && !bailNear,
            `${off ? off.text : 'no exit'}${walkLand ? `, landed at bay x ${f2(walkLand.lx)} ${walkLand.lx > BAY.slabX[0] ? `${f2(walkLand.dy * 100)} cm off the paving` : '(meadow side)'}` : ''}${r.bail ? `, bail ${r.s.bailReason} at ${r.bail.t}s` : ''} [${evs(r.log)}]`);
        }
      }
    }

    // ------------------------------------------------------------------ 5. parapets, ramps, rock
    {
      const par = course.colliders.filter((c) => c.name === 'parapet');
      let solid = 0, clear = 0, top = 0;
      for (const c of par) {
        const dy = 0;
        const yMid = (c.y0 + c.y1) / 2 + 0.25 + dy; // the deck / ground a rider stands on
        // (across the stone in its own frame: a drystone course follows a curving line, turned off -Z)
        for (const sg of [-1, 1]) {
          const at = (d) => [c.x + sg * d * c.cos, c.z - sg * d * c.sin];
          const [xi, zi] = at(c.halfX + R - 0.05);
          course.collide(xi, c.y1 - 0.7, zi, R, ch);
          if (ch.hit && ch.collider === c && Math.sign(ch.nx) === sg) solid++;
          const [xo, zo] = at(c.halfX + R + 0.05);
          course.collide(xo, c.y1 - 0.7, zo, R, ch);
          if (!(ch.hit && ch.collider === c)) clear++;
        }
        course.collide(c.x, c.y1 + 0.02, c.z, R, ch);
        if (!(ch.hit && ch.collider === c)) top++;
        void yMid;
      }
      report(`${mode}: parapet stone (${par.length} colliders: aqueduct deck edges and standalone)`, solid === par.length * 2 && clear === par.length * 2 && top === par.length,
        `side-on 5 cm into the stone pushes back out the same side ${solid}/${par.length * 2}, 5 cm clear is free ${clear}/${par.length * 2}, over the top (rail height) is free ${top}/${par.length}`);
      // a rider on an aqueduct deck carving into its parapet stays on the deck
      // (decks whose ground is generated: the rider starts on the deck)
      const aq = course.decks.filter((d) => d.kind === 'box' && course.groundAt(d.x + 1.5, d.z + d.len * 0.6, d.y0 + 5, hit).deck === d).slice(0, 3);
      for (const d of aq) {
        let maxLx = 0, ticks = 0;
        const z0 = d.z + d.len * 0.6;
        const yd = d.y0 - (z0 - d.z) * d.slope; // the deck at z0 (`slope` is per metre of -Z)
        const r = ride(course, { x: d.x + 1.5, y: yd, z: z0, heading: 0, speed: 14 }, (s, inp) => { inp.steer = s.mode === 'ground' ? 0.35 : 0; }, 1.2, (s) => {
          if (s.mode === 'ground' && Math.abs(s.z - d.z) < d.len && Math.abs(s.y - (d.y0 - (s.z - d.z) * d.slope)) < 0.05) { ticks++; maxLx = Math.max(maxLx, s.x - d.x); }
        });
        report(`${mode}: aqueduct ${d.name} z${d.z.toFixed(0)}: carve into the parapet`, ticks > 20 && maxLx <= 4.1 - 0.32 - R + 0.005, `${ticks} ticks on the deck, max deck x ${f2(maxLx)} (parapet's inner face ${4.1 - 0.32} - ${R} rider)${r.bail ? `, bailed ${r.s.bailReason}: head-on` : ', slid along it'}`);
      }
      // bastion ramps: straight up the toe without a snag; flanks and back are stone below the deck
      const ramps = course.decks.filter((d) => d.kind === 'ramp');
      for (const d of ramps.slice(0, 6)) {
        const fwd = [-d.sin, -d.cos], rt = [d.cos, -d.sin];
        const at = (lx, lf) => [d.x + rt[0] * lx + fwd[0] * lf, d.z + rt[1] * lx + fwd[1] * lf];
        const [x0, z0] = at(0, -6);
        let snag = 0, minDy = 9, onDeck = 0;
        const r = ride(course, { x: x0, y: 0, z: z0, heading: d.rotY, speed: 15 }, null, 1.6, (s) => {
          course.collide(s.x, s.y, s.z, R, ch);
          if (ch.hit && !ch.collider && !ch.wall) snag++;
          if (s.mode === 'ground') { course.groundAt(s.x, s.z, s.y + 0.4, hit); if (hit.deck === d) { onDeck++; minDy = Math.min(minDy, s.y - hit.h); } }
        });
        const [fx, fz] = at(d.halfW + 0.2, d.len * 0.6);
        const lf6 = d.len * 0.6, yFoot = d.y0 + d.slope * lf6;
        course.collide(fx, yFoot, fz, R, ch);
        const flank = ch.hit && ch.nx * rt[0] + ch.nz * rt[1] > 0.99;
        const [bx, bz] = at(0, d.len + 0.2);
        course.collide(bx, d.y0 + d.slope * d.len, bz, R, ch);
        const back = ch.hit && ch.nx * fwd[0] + ch.nz * fwd[1] > 0.99;
        const [tx, tz] = at(d.halfW + 0.2, 1);
        course.collide(tx, d.y0, tz, R, ch);
        const toe = !ch.hit || ch.collider !== null || ch.wall;
        report(`${mode}: ramp ${d.name} z${d.z.toFixed(0)}`, snag === 0 && onDeck > 30 && flank && back && toe && !r.bail,
          `toe run: ${onDeck} ticks on the deck, ${snag} wedge pushes${r.bail ? ', BAIL ' + r.s.bailReason : ''}; flank solid ${flank}, back solid ${back}, toe corner free ${toe}`);
      }
      // The escarpment against the cliff GLBs' own triangles. Across the terrace toward the rock, every
      // ~17 m of the wall: where collide() first meets a 'cliff' rock, the rider's true clearance
      // from the real basalt over their body (wheels + 0.25 m to the head), in plan. Never inside the
      // stone, and short of it by at most the face's jag within a 1 m slice. (Where the probe line
      // never meets rock within the rider, neither may collide().)
      const rocks = course.rocks;
      const crossing = (z) => {
        const slab = rockSlab(course, z, R);
        let xc = null, xg = null, gap = null;
        for (let x = course.wallX(z) + 8; x < course.wallX(z) + 220; x += 0.05) {
          const y = course.groundAt(x, z, 1e9, hit).h;
          if (xc === null) {
            course.collide(x, y, z, R, ch);
            if (ch.hit && ch.collider?.name === 'cliff') { xc = x; gap = rockDist(rockSlab(course, z, 3), x, z, y + 0.25, y + 1.6) - R; }
          }
          if (xg === null && rockX(slab, y + 0.25, y + 1.6) < x + R) xg = x;
          if (xc !== null && xg !== null) break;
        }
        return { xc, xg, gap };
      };
      {
        const zs = [];
        const zHi = Math.max(...rocks.map((k) => k.z)) - 20, zLo = Math.min(...rocks.map((k) => k.z)) + 20;
        for (let z = zHi; z > zLo && zs.length < 60; z -= 17.3) if (mode === 'Descent' || clearOfHead(z)) zs.push(z);
        const g = [], miss = [];
        let worst = null;
        for (const z of zs) {
          const { xc, xg, gap } = crossing(z);
          if (xc === null && xg === null) continue;
          if (xc === null) { miss.push(`z${z.toFixed(1)}: collide never, rock at x ${f2(xg)}`); continue; }
          g.push(gap);
          if (!worst || Math.abs(gap) > Math.abs(worst.g)) worst = { z, g: gap };
        }
        g.sort((a, b) => a - b);
        report(`${mode}: escarpment rock vs the cliff GLBs (${rocks.length} pieces, ${g.length} crossings of the terrace)`, g.length > 10 && miss.length === 0 && g[0] >= -0.15 && g[g.length - 1] <= 1.2,
          `at first contact the rider stands ${f2(g[0])}..${f2(g[g.length - 1])} m clear of the real basalt (median ${f2(g[g.length >> 1])}, widest at z${worst?.z.toFixed(1)})${miss.length ? '; MISSED ' + miss.join(', ') : ''}`);
      }
      if (mode === 'Descent') {
        // The upper terrace at z -388.5, where revealCliff stepped the escarpment back after it was
        // laid: the grass is open right up to the basalt, and the basalt is solid. (The course's
        // bound, x 90, stops a rider just short of it here: ridden square at it, nothing stops them first.)
        const z = -388.5, { xc, xg, gap } = crossing(z);
        const stale = course.collide(84.68, course.groundAt(84.68, z, 1e9, hit).h, z, R, ch).hit;
        let maxX = -Infinity;
        const r = ride(course, { x: 80, y: 0, z, heading: -Math.PI / 2, speed: 7 }, (s, inp) => { inp.up = 0.4; }, 3, (s) => {
          if (Math.abs(s.z - z) < 3 && s.mode !== 'bail') maxX = Math.max(maxX, s.x);
        });
        const stopped = r.s.bailReason === 'cliff' || r.s.bailReason === 'bounds';
        report(`Descent: upper terrace at z -388.5 is open grass up to the basalt`, xc !== null && xg !== null && gap >= -0.15 && gap <= 1.0 && !stale && stopped && maxX >= Math.min(xc, course.boundsX[1]) - 0.5,
          `the basalt stands within the rider from x ${f2(xg)}, collide meets it at x ${f2(xc)} (${f2(gap)} m clear of the stone); x 84.68 (the old stale collider) ${stale ? 'BLOCKED' : 'clear'}; ridden square at it the rider reached x ${f2(maxX)}, then ${r.s.bailReason || 'rode on'} (bound x ${course.boundsX[1]})`);
      }
      // glancing runs at the face from the terrace: the rider slides along the real rock, never into it
      let tried = 0, worstPen = -9, met = 0;
      const bails = [];
      const slabs = new Map();
      const slabAt = (z) => { const k = Math.round(z * 4) / 4; let v = slabs.get(k); if (!v) slabs.set(k, (v = rockSlab(course, k, R))); return v; };
      for (const c of rocks) {
        if (tried >= 9) break;
        for (const lz of [-c.halfZ * 0.4, 0, c.halfZ * 0.4]) {
          const zw = c.z + lz * c.cos; // the piece's origin plane at local z = lz
          if (mode === 'Endless' && !clearOfHead(zw)) continue;
          const { xg } = crossing(zw);
          if (xg === null) continue;
          const x = xg - 2.5, z = zw;
          if (course.bayAt(x, z, bh) && bh.lx < 7) continue;
          tried++;
          let touched = false;
          const g = course.groundAt(x, z, 1e9, hit).h;
          // at the rock 65° off square, quick enough to reach it up the terrace: a glancing blow, it slides
          const into = Math.atan2(-c.cos, c.sin), off = (lz > 0 ? -1 : 1) * 65 / 57.3;
          const r = ride(course, { x, y: g, z, heading: into + off, speed: 12 }, (s, inp) => { inp.up = 1; }, 1.6, (s) => {
            if (s.mode === 'bail') return;
            const pen = s.x + R - rockX(slabAt(s.z), s.y + 0.25, s.y + 1.6);
            if (pen > -0.3) touched = true;
            worstPen = Math.max(worstPen, pen);
          });
          // (a bail against the rock is a hit on its face: the tick it happens is the bail, not a push)
          if (touched || r.s.bailReason === 'cliff') met++;
          if (r.bail) bails.push(r.s.bailReason);
        }
      }
      report(`${mode}: escarpment rock, glancing runs (${tried} at the face)`, worstPen <= 0.15 && met > tried / 2,
        `${met} runs reached the face, deepest the rider got into the real basalt ${f2(worstPen)} m, bails: ${bails.join(', ') || 'none'}`);
    }
  }

  // ------------------------------------------------------------------ Endless seed regressions
  if (seed === 1234) {
    /** A fresh Endless course streamed past z (the generator prunes what lies far behind the rider). */
    const endlessAt = (z) => { const c = new EndlessGenerator(seed).course; for (let q = 0; q >= z - 300; q -= 8) c.stream(q); return c; };
    const latch = (course, z0, v) => {
      let best = null;
      for (const r of course.rails) { if (!r.merlon) continue; for (let k = 0; k < r.pts.length - 3; k += 3) { const d = Math.abs(r.pts[k + 2] - z0); if (!best || d < best.d) best = { d, r, k }; } }
      const { r, k } = best;
      const p = [r.pts[k], r.pts[k + 1], r.pts[k + 2]], q = [r.pts[k + 3], r.pts[k + 4], r.pts[k + 5]];
      const l = Math.hypot(q[0] - p[0], q[2] - p[2]), t = [(q[0] - p[0]) / l, (q[2] - p[2]) / l];
      return { x: p[0], y: p[1] + 0.4, z: p[2], vx: v * t[0], vz: v * t[1], vy: -0.5, mode: 'air', speed: v };
    };
    const drums = (course, s) => {
      let gap = Infinity;
      for (const c of course.colliders) {
        if ((c.name !== 'turret' && c.name !== 'watch') || Math.abs(c.z - s.z) > 12 || s.y > c.y1 - 0.15 || s.y + 1.6 < c.y0) continue;
        gap = Math.min(gap, Math.hypot(s.x - c.x, s.z - c.z) - drumRadius(c, s.y) - R);
      }
      return gap;
    };
    for (const [z0, v, hands, want] of [[-818, 14, 'rolled straight', 'STEP OFF'], [-818, 25, 'rolled straight', 'STEP OFF'], [-434, 25, 'washed to the walk', 'WASH OFF'], [-434, 14, 'washed to the walk', 'WASH OFF'], [-434, 25, 'washed to the meadow', 'WASH OFF']]) {
      const course = endlessAt(z0);
      let off = null, gap = Infinity;
      const r = ride(course, latch(course, z0, v), (s, inp) => {
        if (s.mode !== 'grind') return;
        if (hands !== 'rolled straight') inp.steer = hands === 'washed to the walk' ? 1 : -1;
      }, 8, (s, t) => {
        if (off === null && s.mode === 'air' && s.rail === null && s.t > 0.1) off = t;
        if (off !== null && t - off < 1.5 && (s.mode === 'air' || s.mode === 'ground')) gap = Math.min(gap, drums(course, s));
      });
      const ev = r.log.find((e) => e.text === 'STEP OFF' || e.text === 'WASH OFF');
      const land = ev && r.log.find((e) => e.type === 'land' && e.t > ev.t);
      const lxL = land && course.bayAt(land.x, land.z, bh) ? bh.lx : null;
      const bailNear = r.bail && ev && r.bail.t - ev.t < 1.5;
      report(`Endless seed 1234: merlon grind from z ${z0} at ${v} m/s, ${hands}`, !!ev && (want === 'STEP OFF' ? ev.text === want : true) && !bailNear && gap > -0.01,
        `${ev ? `${ev.text} at z ${f2(ev.z)}` : 'no exit'}${land ? `, landed at z ${f2(land.z)}${lxL !== null ? ` bay x ${f2(lxL)}` : ''}` : ''}, nearest pass of a turret drum over the next 1.5 s ${f2(gap)} m${r.bail ? `, bail ${r.s.bailReason} at ${r.bail.t}s` : ''} [${evs(r.log)}]`);
    }
  }
  const out = arg('--json', null);
  if (out) writeFileSync(resolve(out), JSON.stringify(results, null, 2));
  console.log(failed ? `\n${results.filter((r) => !r.ok).length} of ${results.length} checks failed` : `\nall ${results.length} checks passed`);
} catch (e) {
  failed = true;
  console.log('harness:', (e && e.stack) || e);
} finally {
  await server.close();
  process.exit(failed ? 1 : 0);
}
