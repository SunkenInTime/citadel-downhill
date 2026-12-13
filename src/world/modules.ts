// Composable, terrain-adaptive level modules: the catalog both the Descent and the Endless phrase
// composer are written in. A module takes a stretch of the spine and does two things together:
// shapes the rideable ground (stamps on the TerrainComposer), and places the grounded hero kit
// that goes with it (seated through spline.seatOnTerrain, turned to the spine's heading).
//
// Rules every module keeps, so modules compose without looking at each other:
//  - it works in spine coordinates (u across the line, d down-course from its start), never raw
//    world coordinates, so it lands on any recipe;
//  - it shapes the ground first and seats its kit after, on the ground as it now stands;
//  - it stays out of the wall guard (stamps fade out WALL_GUARD metres from the face) unless it is
//    a wall module, and a seat pad is the only thing that grades up to masonry;
//  - it returns the stretch it used, so a composer can butt the next one against it.
import type { Course } from './Course';
import { L, S, sstep, sstep5, band, type Stamp } from './stamps';
import { type TrackSpine, type TerrainComposer, type Weave, weaveAt } from './spline';
import { buildGate, buildRamp, buildAqueduct, buildParapet, buildWall, buildCliff, arcRings, gatePillars, buildStoneLine, buildCairn } from './placement';
import { bankStamps } from './wallBank';
import { type Rail, WALL_X, WALKWAY_H } from './types';
import { hash2 } from '../core/rng';
import { clamp } from '../core/math';
import { PHYS } from '../config/tuning';

export interface LevelCtx {
  c: Course;
  spine: TrackSpine;
  ground: TerrainComposer;
  rnd: () => number;
  /** A fresh gate/ring chain id. */
  chain: () => number;
  /** 0 (gentle) .. 2 (expert): scales amplitudes, lips and gaps. */
  difficulty: number;
  alabaster?: boolean;
  /** Stretches of battlement kept clear of turrets (a leap's flight line), [zTop, zBot]. */
  wallClear?: [number, number][];
  /**
   * Where the wall's large turrets stand: every `pitch` metres down from `origin` (the fortress
   * rhythm). Bastions use it to sit between them, so no kicker is ever parked against a turret.
   */
  turretGrid?: { origin: number; pitch: number };
}

export interface ModuleSpan { name: string; z0: number; z1: number }

/** Gate scale on the line: the throat and pillars stand ~20% wider than the kit's nominal arch. */
export const GATE_SCALE = 1.2;

const span = (ctx: LevelCtx, name: string, z0: number, len: number): ModuleSpan => {
  const s = { name, z0, z1: z0 - len };
  ctx.c.layout.push(s);
  return s;
};

/** x range a line sweeps over [z0, z1] (for stamp bounds). */
function lineRange(cx: (z: number) => number, z0: number, z1: number): [number, number] {
  let a = Infinity, b = -Infinity;
  for (let z = z0; z >= z1; z -= 4) { const x = cx(z); if (x < a) a = x; if (x > b) b = x; }
  const x = cx(z1);
  return [Math.min(a, x), Math.max(b, x)];
}

/** Mean grade of the bench (dy per metre down-course) around z. */
const gradeAt = (sp: TrackSpine, z: number, run = 40) => (sp.y(z) - sp.y(z - run)) / run;

// ===================================================================================== flow

/**
 * Pump rollers on the line: a set of swells `wavelength` apart. The first and last are softer, so
 * the set eases in and out of the meadow instead of starting with a bump.
 */
export function rollerRhythm(ctx: LevelCtx, z0: number, o: { count: number; wavelength: number; amp: number; halfW: number; offset?: number; x?: number; name?: string; fixedAmp?: boolean }): ModuleSpan {
  const off = o.offset ?? 0;
  const fixed = o.x;
  const cx = fixed !== undefined ? () => fixed : (z: number) => ctx.spine.x(z) + off;
  const len = o.count * o.wavelength;
  const [a, b] = lineRange(cx, z0, z0 - len);
  const amp = o.fixedAmp ? o.amp : o.amp * (1 + 0.15 * ctx.difficulty);
  ctx.ground.add(L.profile(cx, z0, len, o.halfW, 8, (d) => {
    const i = Math.floor(d / o.wavelength);
    const t = d / o.wavelength - i;
    const k = i === 0 || i === o.count - 1 ? 0.65 : 1;
    return amp * k * (0.5 - 0.5 * Math.cos(t * Math.PI * 2));
  }, a, b, 'rollers'));
  return span(ctx, o.name ?? 'Rollers', z0, len);
}

/** Pump-track band: roller wavelength (m) and height (m) that Shift-timed pumping turns into speed. */
export const PUMP = { wavelength: [20, 26] as const, amp: [0.35, 0.55] as const };

/**
 * Pump track: a long, even set of low rollers sized for pumping rather than jumping (20-26 m apart,
 * 0.35-0.55 m tall, never scaled up by difficulty). Each back-side is steep enough to bite under
 * a crouch (sim PHYS.pumpFace) and each face low enough that a rider standing tall rolls it
 * without leaving the ground, so a timed pump through the whole set keeps adding speed.
 */
export function pumpTrack(ctx: LevelCtx, z0: number, o: { count: number; wavelength?: number; amp?: number; halfW: number; offset?: number; x?: number; name?: string }): ModuleSpan {
  return rollerRhythm(ctx, z0, {
    ...o,
    wavelength: clamp(o.wavelength ?? 22, PUMP.wavelength[0], PUMP.wavelength[1]),
    amp: clamp(o.amp ?? 0.45, PUMP.amp[0], PUMP.amp[1]),
    fixedAmp: true, name: o.name ?? 'Pump Track',
  });
}

/** Default bank of a berm's face where the riding line crosses it (deg). */
const BERM_BANK = 20;

/**
 * Banked-berm height for one turn: the face is raised until the ground under the riding line tilts
 * `bank` degrees into the turn, counting the meadow's own cross-slope there (the hillside already
 * banks a turn whose outside is uphill and works against one whose outside is downhill).
 */
function bermHeight(ctx: LevelCtx, cx: (z: number) => number, z: number, side: number, bank: number, face: number) {
  const x = cx(z), g = ctx.ground.height;
  const natural = ((g(x + 3, z) - g(x - 3, z)) / 6) * side; // rise toward the outside per metre
  const need = Math.tan((bank * Math.PI) / 180) - natural;
  // the face profile w^2 (1.6 - 0.6 w) climbs 1.15 x its mean slope at mid-face (the line)
  return clamp((need * 2 * face) / 1.15, 1.2, 7.5);
}

/**
 * Sweeping banked S-curves: the line weaves `turns` times across `amp` metres, and every turn is a
 * true banked berm: the riding line runs mid-face, tilted `bank` degrees (15-25) into the carve, so
 * the bike's grip (sim PHYS.bermGrip) holds a tighter line at full speed and a power-slide has a
 * wall to push against. `height` is kept for callers and caps the face.
 */
export function bermChain(ctx: LevelCtx, z0: number, o: { turns: number; turnLen: number; amp: number; height: number; halfW: number; name?: string; bank?: number }): ModuleSpan {
  const len = o.turns * o.turnLen;
  const apexes = ctx.spine.weave(z0, len, o.amp, o.turns);
  const [a, b] = lineRange(ctx.spine.x, z0, z0 - len);
  const face = clamp(o.halfW * 0.45, 5, 7.5);
  const bank = clamp(o.bank ?? BERM_BANK, 10, 25);
  for (const ap of apexes) {
    const h = Math.min(bermHeight(ctx, ctx.spine.x, ap.z, ap.side, bank, face), Math.max(o.height, 1.2) * 1.6);
    ctx.ground.add(L.berm(ctx.spine.x, ap.z, o.turnLen * 0.98, o.halfW, h, ap.side, a, b, face));
  }
  return span(ctx, o.name ?? 'Berms', z0, len);
}

/**
 * A second, wider line of banked turns running beside the main one (the meadow carve-and-drift
 * option): its own S-bends `offset` metres off the spine, berms on the outside of each, without
 * bending the spine itself, so the centre line's jumps and gates stay where they are.
 */
export function carveLine(ctx: LevelCtx, z0: number, o: { turns: number; turnLen: number; amp: number; height: number; halfW: number; offset: number; name?: string; bank?: number }): ModuleSpan {
  const len = o.turns * o.turnLen;
  const w: Weave = { z0, z1: z0 - len, amp: o.amp, halfWaves: o.turns };
  const sp = ctx.spine;
  const cx = (z: number) => sp.x(z) + o.offset + weaveAt(w, z);
  const [a, b] = lineRange(cx, z0, z0 - len);
  const face = clamp(o.halfW * 0.45, 5, 7.5);
  const bank = clamp(o.bank ?? 18, 10, 25);
  for (let k = 0; k < o.turns; k++) {
    const zc = z0 - ((k + 0.5) / o.turns) * len;
    const side = Math.sign(o.amp) * (k % 2 ? -1 : 1);
    const h = Math.min(bermHeight(ctx, cx, zc, side, bank, face), Math.max(o.height, 1.2) * 1.6);
    ctx.ground.add(L.berm(cx, zc, o.turnLen * 0.98, o.halfW, h, side, a, b, face));
  }
  return span(ctx, o.name ?? 'Carve Line', z0, len);
}

// ===================================================================================== air

/** Landing face angle of every jump (deg): steep enough to turn a long fall back into speed. */
export const LAND_ANGLE = 27;

export interface Flight { d: number; t: number; vx: number; vy: number }

/**
 * A rider leaving a lip at `v` (m/s) and `angle` (rad), flown on the sim's own gravity (lighter
 * rising than falling, config/tuning PHYS.gravRise / gravFall) until it meets `ground(d)`: height
 * relative to the lip at `d` metres past it. `lift` is any spring off the lip: the sim gives the
 * stone kicker's deck PHYS.lipLift (sim/step: decks of kind 'ramp'), an earth lip none.
 */
export function fly(v: number, angle: number, ground: (d: number) => number, lift = 0): Flight {
  const dt = 0.005;
  let vx = v * Math.cos(angle), vy = v * Math.sin(angle) + lift, d = 0, y = 0, t = 0;
  while (t < 8) {
    vy -= (vy > 0 ? PHYS.gravRise : PHYS.gravFall) * dt;
    // the sim's air drag and downhill soft cap (sim/step air), on the horizontal speed
    const over = vx - PHYS.softCapBase;
    vx = Math.max(1, vx - (PHYS.dragUpright * PHYS.airDrag * vx * vx + (over > 0 ? PHYS.softCapDrag * over * over : 0)) * dt);
    d += vx * dt; y += vy * dt; t += dt;
    if (d > 1 && y <= ground(d)) break;
  }
  return { d, t, vx, vy };
}

/** Run-in over which a jump's speed band is measured: `band` is the speed this far before the lip (m). */
export const RUN_IN = 34;

/**
 * Speed left at a lip for a rider carrying `v` RUN_IN metres before it, coasting upright: the hill's
 * pull along its mean grade (sim PHYS.gravRush), rolling and aero drag, and the climb onto the lip
 * (`rise` above the hillside: kicker faces are plain gravity).
 */
const lipSpeed = (v: number, rise: number, grade: number) =>
  Math.sqrt(Math.max(16, v * v + 2 * RUN_IN * (PHYS.G * PHYS.gravRush * grade - PHYS.dragConst - PHYS.dragUpright * v * v) - 2 * PHYS.G * rise));

export interface LandingHill { at: (f: number) => number; len: number; bottom: number; faceEnd: number; transEnd: number }

/**
 * A landing hill, as height relative to the natural ground at `f` metres past its start (`h0`
 * there), whose local fall per metre is `grade(f)`: a rounded knuckle over `knuckle` m into a
 * straight face at `tanT` (absolute: it holds its angle where the hillside steepens or flattens
 * under it), a long concave transition, then a run-out that still falls (more gently than the
 * hillside) until it meets it, and eases onto it. Integrated from
 * its slope, so height and slope are continuous everywhere.
 */
export function landingHill(h0: number, tanT: number, grade: (f: number) => number, knuckle: number, face: number): LandingHill {
  const step = 0.25;
  const sF = (f: number) => Math.max(0.15, tanT - grade(f));
  // the run-out climbs back to the hillside while still falling (at ~40% of its grade): a rider who
  // goes long past the transition touches down on a gentle downslope, never on a rise
  const rr = (f: number) => clamp(0.6 * grade(f) + 0.02, 0.05, 0.2);
  const fT = knuckle + face;
  // a long concave transition: a rider who goes long still touches down on a falling slope
  const trans = clamp((sF(fT) + rr(fT)) * 32, 10, 20);
  const fR = fT + trans;
  const ease = 12;
  const hs: number[] = [];
  let h = h0, f = 0, bottom = h0, easeAt = Infinity;
  for (let i = 0; i < 6000; i++) {
    hs.push(h);
    let s: number;
    const r = rr(f);
    if (f < fT) s = -sF(f) * sstep(0, knuckle, f);
    else if (f < fR) s = -sF(f) + (sF(f) + r) * sstep(fT, fR, f);
    else {
      // hold the climb until a final ease would just meet the slope, then ease level onto it
      if (easeAt === Infinity && h + (r * ease) / 2 >= 0) easeAt = f;
      s = easeAt === Infinity ? r : r * (1 - sstep(easeAt, easeAt + ease, f));
      if (h >= 0 && f > fR) break;
      if (f > easeAt + ease) break;
    }
    h += s * step;
    f += step;
    bottom = Math.min(bottom, h);
  }
  // the run-out ends exactly on the slope: spread what the ease left over across the climb
  const n = hs.length, iR = Math.min(n - 1, Math.round(fR / step)), rest = hs[n - 1];
  for (let i = iR; i < n; i++) hs[i] -= (rest * (i - iR)) / Math.max(1, n - 1 - iR);
  const len = (n - 1) * step;
  return {
    at: (x: number) => {
      if (x <= 0) return h0;
      if (x >= len) return 0;
      const k = x / step, i = Math.floor(k);
      return hs[i] + (hs[Math.min(n - 1, i + 1)] - hs[i]) * (k - i);
    },
    len, bottom, faceEnd: fT, transEnd: fR,
  };
}

export interface JumpPlan {
  lipZ: number; lipY: number; lipX: number; angle: number; deck: number; land: number; len: number;
  /** Speed band (approach, m/s) the landing face was sized for. */
  band?: [number, number];
  /** Flight time (s) and landing distance (m past the lip) at the band's ends. */
  hang?: [number, number];
  reach?: [number, number];
  /** Landing face: absolute angle (deg) and its stretch past the lip (m); then the transition's end. */
  landAngle?: number;
  face?: [number, number];
  trans?: number;
  /** Deepest cut below the natural ground (m). */
  dig?: number;
}

/** The natural ground along a line before a feature is stamped on it, sampled every metre from z0. */
function groundAlong(ctx: LevelCtx, cx: (z: number) => number, z0: number, len = 360) {
  const n = Math.ceil(len) + 1, hs = new Float64Array(n);
  for (let i = 0; i < n; i++) hs[i] = ctx.ground.height(cx(z0 - i), z0 - i);
  const at = (d: number) => {
    const k = clamp(d, 0, n - 1.001), i = Math.floor(k);
    return hs[i] + (hs[i + 1] - hs[i]) * (k - i);
  };
  /** Local fall per metre (positive downhill) over a 12 m window. */
  const fall = (d: number) => (at(d - 6) - at(d + 6)) / 12;
  return { at, fall };
}

/**
 * Straight centre line through a lip along the spine's heading there: a jump's flight is straight,
 * so its landing is laid along the flight, not along a line that may curve away under it.
 */
function flightLine(sp: TrackSpine, z: number, off: number) {
  const x0 = sp.x(z) + off, k = sp.slope(z);
  return (zz: number) => x0 + k * (z - zz);
}

/**
 * Mountain-bike tabletop: a concave kicker into a broad deck, a rounded knuckle and a straight
 * landing face at LAND_ANGLE (25-30 deg) that runs out through a long transition onto the slope.
 * Sized from the flight on the sim's gravity across the `band` of approach speeds (default
 * 0.8-1.2 x `speed`, measured RUN_IN m before the lip): the slowest clears the deck onto the top of the face and the fastest still
 * lands on it (a popped rider goes long onto the transition, still a downslope), so every speed in
 * the band lands on a steep downslope that turns the fall into speed. A step-down (`stepDown`)
 * has no deck: the face starts at the lip and falls past the slope. The landing may dig at most
 * `maxDrop` m below the natural slope.
 */
export function tabletopJump(ctx: LevelCtx, z0: number, o: {
  lip: number; ramp: number; speed: number; halfW: number; offset?: number; x?: number; rings?: boolean; name?: string;
  stepDown?: number; double?: number; band?: [number, number]; landAngle?: number; maxDrop?: number;
}): ModuleSpan & { plan: JumpPlan } {
  const sp = ctx.spine;
  const off = o.offset ?? 0;
  const fixed = o.x;
  const lip = o.lip * (1 + 0.12 * ctx.difficulty);
  const ramp = o.ramp;
  const cx = fixed !== undefined ? () => fixed : flightLine(sp, z0 - ramp, off);
  const nat = groundAlong(ctx, cx, z0);
  const lipSlope = (1.8 * lip) / ramp; // d/dd of lip*(d/ramp)^1.8 at the lip
  const angle = Math.atan(lipSlope - nat.fall(ramp - 6));
  const drop = o.stepDown ?? 0;
  const band: [number, number] = o.band ?? [o.speed * 0.8, o.speed * 1.2];
  const theta = o.landAngle ?? LAND_ANGLE;
  const tanT = Math.tan((theta * Math.PI) / 180);
  const sF = Math.max(0.15, tanT - gradeAt(sp, z0 - ramp, 60));
  const maxDrop = o.maxDrop ?? 9;
  const K = 4;
  // the deepest face the run-out has room to climb back from
  const faceMax = (lip + maxDrop) / sF;
  let deck = drop > 0 ? 1.5 : 6;
  let face = Math.min(faceMax, (lip + drop) / sF);
  const hillAt = (dk: number, fc: number) => landingHill(lip, tanT, (f) => nat.fall(ramp + dk + f), K, fc);
  let hill = hillAt(deck, face);
  const prof = (d: number) => {
    if (d <= ramp) return lip * Math.pow(Math.max(0, d) / ramp, 1.8);
    const e = d - ramp;
    return e <= deck ? lip : hill.at(e - deck);
  };
  const lipAbs = nat.at(ramp) + lip;
  const ground = (d: number) => nat.at(ramp + d) + prof(ramp + d) - lipAbs;
  const gIn = gradeAt(sp, z0 - ramp + RUN_IN, 40);
  const vLo = lipSpeed(band[0], lip, gIn), vHi = lipSpeed(band[1], lip, gIn);
  let lo = fly(vLo, angle, ground), hi = fly(vHi, angle, ground);
  for (let pass = 0; pass < 4; pass++) {
    deck = Math.max(drop > 0 ? 1.5 : 3, lo.d - K - 3);
    face = clamp(hi.d + 9 - deck - K, (lip + drop) / sF, Math.max(faceMax, (lip + drop) / sF));
    hill = hillAt(deck, face);
    lo = fly(vLo, angle, ground);
    hi = fly(vHi, angle, ground);
  }
  const len = ramp + deck + hill.len;
  const [a, b] = lineRange(cx, z0, z0 - len);
  // a double: the deck is dug into a rounded gap between the lip and the landing mound (sized as a
  // table, so a rider who comes up short drops into a smooth trough instead of a flat-bottomed pit)
  const gap = drop > 0 ? 0 : Math.min(o.double ?? 0, lip * 0.85);
  const shape = gap > 0 ? (d: number) => {
    const e = d - ramp - 1.2, run = deck - 2.4;
    return prof(d) - (e > 0 && e < run ? gap * Math.sin((Math.PI * e) / run) ** 2 : 0);
  } : prof;
  // the banks either side of a deep landing lie back in proportion to its depth (a hill, not a trench)
  const soft = clamp(-hill.bottom * 2.2, 9, 26);
  ctx.ground.add(L.profile(cx, z0, len, o.halfW, soft, shape, a - soft + 9, b + soft - 9, drop > 0 ? 'stepdown' : gap > 0 ? 'double' : 'tabletop'));
  const lipZ = z0 - ramp, lipX = cx(lipZ);
  const lipY = ctx.ground.height(lipX, lipZ);
  if (o.rings !== false) arcRings(ctx.c, lipX, lipZ, lipY + 0.4, vLo, angle, [0.3, 0.7, 1.1], ctx.chain());
  // the next feature may start where the landing's transition ends: the gentle recovery below it
  // runs on under whatever comes next (stamps add)
  const s = span(ctx, o.name ?? (drop > 0 ? 'Step-down' : 'Tabletop'), z0, Math.min(len, ramp + deck + hill.transEnd + 12));
  const plan: JumpPlan = {
    lipZ, lipY, lipX, angle, deck, land: hill.len, len, band, landAngle: theta,
    hang: [lo.t, hi.t], reach: [lo.d, hi.d], face: [deck + K, deck + hill.faceEnd], trans: deck + hill.transEnd, dig: -hill.bottom,
  };
  ctx.c.jumps.push({ name: s.name, dirX: fixed !== undefined ? 0 : sp.slope(lipZ), ...plan });
  return { ...s, plan };
}

/** Step-down: a kicker straight into a landing face that falls `drop` metres or more below the slope. */
export function stepDownJump(ctx: LevelCtx, z0: number, o: { lip: number; ramp: number; speed: number; halfW: number; drop: number; offset?: number; rings?: boolean; name?: string; band?: [number, number]; landAngle?: number; maxDrop?: number }) {
  return tabletopJump(ctx, z0, { ...o, stepDown: o.drop, name: o.name ?? 'Step-down' });
}

/** The Citadel kicker (the bastion_ramp kit piece): 18 m long, its lip 4.2 m above its sole (Course deck). */
export const STONE_KICKER = { len: 18, lip: 4.2, exp: 1.84 };

/**
 * Citadel Drop: a dressed-stone kicker set square to the line on a graded run-in apron, launching
 * over open meadow onto a sculpted landing hill whose straight face falls at LAND_ANGLE. The big-air
 * feature of the course: sized on the sim's gravity for the `band` of approach speeds, so the
 * slowest rider in it clears the gap onto the top of the face and the fastest still lands on it
 * (popped, onto the transition below it), with two seconds or more of air for spins, flips and
 * whips. A rider short of the band drops off the lip onto the open slope below it (a step-down,
 * never a wall to case).
 */
export function citadelKicker(ctx: LevelCtx, z0: number, o: {
  band: [number, number]; runIn?: number; sx?: number; offset?: number; x?: number; name?: string;
  landAngle?: number; maxDrop?: number; rings?: boolean; halfW?: number;
}): ModuleSpan & { plan: JumpPlan } {
  const sp = ctx.spine;
  const runIn = o.runIn ?? 26;
  const sx = o.sx ?? 1.15;
  const zp = z0 - runIn; // the kicker's toe (its pivot)
  const rot = sp.heading(zp - STONE_KICKER.len / 2);
  const co = Math.cos(rot), si = Math.sin(rot);
  const fx = -si, fz = -co;
  const x = o.x ?? sp.x(zp) + (o.offset ?? 0);
  const halfW = 4 * sx;
  const h = ctx.ground.height;
  // one plane under apron and kicker: the natural grade read along the run, level across it
  const across = (f: number) => {
    let sum = 0;
    for (const q of [-1, -0.5, 0, 0.5, 1]) sum += h(x + fx * f + q * halfW * co, zp + fz * f - q * halfW * si);
    return sum / 5;
  };
  const L18 = STONE_KICKER.len;
  const yHead = across(-runIn), yLip = across(L18);
  const slope = (yLip - yHead) / (runIn + L18);
  const yPivot = yHead + slope * runIn;
  const fc = (L18 - runIn) / 2;
  ctx.ground.add(L.pad(x + fx * fc, zp + fz * fc, yPivot + slope * fc, halfW + 1.6, 8, { rotY: rot, halfL: (runIn + L18) / 2, slope, tag: 'kicker-apron' }));
  buildRamp(ctx.c, x, zp, rot, { sx, y: yPivot - 0.04, slope, apron: runIn, name: o.name ?? 'Citadel Drop' });
  // the flight: off the stone lip, over the open slope, onto the landing hill
  const lipX = x + fx * L18, lipZ = zp + fz * L18;
  const lipY = yPivot + slope * L18 + STONE_KICKER.lip;
  const lipSlope = (STONE_KICKER.lip * STONE_KICKER.exp) / L18;
  const angle = Math.atan(lipSlope + slope);
  const k = -fx / Math.max(0.2, -fz); // x per metre down-course along the flight
  const cx = (zz: number) => lipX + k * (lipZ - zz);
  const nat = groundAlong(ctx, cx, lipZ);
  const theta = o.landAngle ?? LAND_ANGLE;
  const tanT = Math.tan((theta * Math.PI) / 180);
  const sF = Math.max(0.15, tanT - gradeAt(sp, lipZ - 30, 60));
  const maxDrop = o.maxDrop ?? 9;
  const K = 4;
  let gapLen = 6, face = 12;
  const hillAt = (gl: number, fc: number) => landingHill(0, tanT, (f) => nat.fall(gl + f), K, fc);
  let hill = hillAt(gapLen, face);
  const prof = (d: number) => (d <= gapLen ? 0 : hill.at(d - gapLen));
  // height relative to the lip: the meadow under it as it lies, then the landing cut into it
  const ground = (d: number) => nat.at(d) + prof(d) - lipY;
  const gIn = gradeAt(sp, lipZ + RUN_IN, 40);
  const vLo = lipSpeed(o.band[0], STONE_KICKER.lip, gIn), vHi = lipSpeed(o.band[1], STONE_KICKER.lip, gIn);
  let lo = fly(vLo, angle, ground, PHYS.lipLift), hi = fly(vHi, angle, ground, PHYS.lipLift);
  for (let pass = 0; pass < 4; pass++) {
    gapLen = Math.max(4, lo.d - K - 4);
    face = clamp(hi.d + 9 - gapLen - K, 6, maxDrop / sF);
    hill = hillAt(gapLen, face);
    lo = fly(vLo, angle, ground, PHYS.lipLift);
    hi = fly(vHi, angle, ground, PHYS.lipLift);
  }
  const len = gapLen + hill.len;
  const lw = o.halfW ?? 8;
  const [a, b] = lineRange(cx, lipZ, lipZ - len);
  const soft = clamp(-hill.bottom * 2.2, 9, 26);
  ctx.ground.add(L.profile(cx, lipZ, len, lw, soft, prof, a - soft + 9, b + soft - 9, 'drop-landing'));
  if (o.rings !== false) arcRings(ctx.c, lipX, lipZ, lipY, vLo, angle, [0.4, 0.9, 1.4], ctx.chain());
  const s = span(ctx, o.name ?? 'Citadel Drop', z0, runIn + L18 + Math.min(len, gapLen + hill.transEnd + 12));
  const plan: JumpPlan = {
    lipZ, lipY, lipX, angle, deck: gapLen, land: hill.len, len: runIn + L18 + len, band: o.band, landAngle: theta,
    hang: [lo.t, hi.t], reach: [lo.d, hi.d], face: [gapLen + K, gapLen + hill.faceEnd], trans: gapLen + hill.transEnd, dig: -hill.bottom,
  };
  ctx.c.jumps.push({ name: s.name, dirX: k, ...plan });
  return { ...s, plan };
}

/**
 * Kicker over a short ravine with an updraft in it: hit the lip, glide the gap. The ravine is cut
 * across the line only, and kept clear of the wall guard.
 */
export function gapJump(ctx: LevelCtx, z0: number, o: { lip: number; ramp: number; gap: number; depth: number; halfW: number; name?: string; points?: number }): ModuleSpan {
  const sp = ctx.spine;
  const lipZ = z0 - o.ramp;
  const x = sp.x(lipZ);
  const lip = o.lip * (1 + 0.1 * ctx.difficulty);
  ctx.ground.add(L.profile(() => x, z0, o.ramp + 3, o.halfW, 6, (d) => (d <= o.ramp ? lip * Math.pow(d / o.ramp, 1.7) : lip * (1 - (d - o.ramp) / 3)), x, x, 'gap-kicker'));
  const zA = lipZ - 3, zB = zA - o.gap;
  const xa = x - o.halfW - 6, xb = Math.min(x + o.halfW + 6, ctx.spine.wallX(lipZ) - 30);
  const floorAt = (z: number) => ctx.ground.height(x, z) - o.depth;
  const fA = floorAt(zA), fB = floorAt(zB);
  ctx.ground.add(L.ravine(xa, xb, zA - 4, zB + 4, (z) => fA + ((z - zA) / (zB - zA)) * (fB - fA), 10, 6));
  const mid = (zA + zB) / 2, yMid = ctx.ground.height(x, mid);
  ctx.c.updrafts.push({ x, z: mid, r: 12, y0: yMid - 10, y1: yMid + o.depth + 40 });
  ctx.c.gaps.push({ name: o.name ?? 'Gap', x, halfW: o.halfW, zTop: zA, zBot: zB, points: o.points ?? 300 });
  return span(ctx, o.name ?? 'Gap', z0, o.ramp + 3 + o.gap + 30);
}

// ===================================================================================== kit

/**
 * Seat a gate: read the ground under both footings, take their mean, grade a pad round each pillar
 * to it (the downhill footing gets fill, the uphill one cut), then stand the gate square to the
 * line. The rideable throat between the pillars is left untouched. Gates default to GATE_SCALE:
 * a 22 m clear throat, so a rider carving through at 40 m/s or spinning a trick in the air under
 * the arch has room either side of the line.
 */
export function seatGate(ctx: LevelCtx, x: number, z: number, index: number, chain: number, o: { scale?: number; rotY?: number; name?: string; finish?: boolean; alabaster?: boolean } = {}) {
  const s = o.scale ?? GATE_SCALE;
  const rot = o.rotY ?? 0;
  const pil = gatePillars(x, z, s, rot);
  const hs = pil.map(([px, pz]) => ctx.ground.height(px, pz));
  const y = (hs[0] + hs[1]) / 2;
  for (const [px, pz] of pil) ctx.ground.add(L.pad(px, pz, y + 0.2, 3.3 * s, 4.5 * s, { tag: 'gate-footing' }));
  buildGate(ctx.c, x, z, index, chain, { scale: s, rotY: rot, y: y - 0.25, name: o.name, finish: o.finish, alabaster: o.alabaster ?? ctx.alabaster });
}

/**
 * Gate slalom: `count` gates rotated square to the curve of the line. `swing` alternates them
 * either side of the line (0 = on the line itself, for a slalom laid on a weave).
 */
export function gateSlalom(ctx: LevelCtx, z0: number, o: { count: number; spacing: number; swing: number; scale?: number; name?: string; lead?: number; chain?: number; at?: number[] }): ModuleSpan {
  const chain = o.chain ?? ctx.chain();
  const lead = o.lead ?? o.spacing / 2;
  for (let i = 0; i < o.count; i++) {
    // `at`: explicit stations, for a slalom threaded between other features
    const z = o.at ? o.at[i] : z0 - lead - i * o.spacing;
    const x = ctx.spine.x(z) + (o.swing ? (i % 2 ? o.swing : -o.swing) : 0);
    seatGate(ctx, x, z, i, chain, { scale: o.scale, rotY: ctx.spine.heading(z), name: i === 0 && o.name ? o.name : 'Gate' });
  }
  return span(ctx, o.name ?? 'Slalom', z0, lead + (o.count - 1) * o.spacing + o.spacing / 2);
}

/** Bastion geometry: how a kicker meets the wall (sim/step tryWall entry window, WALL in config/tuning). */
export const BASTION = {
  /**
   * Yaw into the wall (rad): 19 deg. The lip has to stand clear of the sediment bank (3.5 m off the
   * face), and the 4.2 m climb leaves a rider ~15 m/s at the lip, so it takes this much angle to
   * cross into the sim's entry window (2.2 m off the face, 1.5 m up: sim/step tryWall) in flight.
   */
  yaw: -0.33,
  /** Clearance from the wall face to the kicker's wall-side lip edge (m): past the sediment bank's toe. */
  clear: 3.5,
  /** Run-in apron graded on one plane with the kicker (m). */
  runIn: 30,
  /**
   * The kicker's pivot stands this far down-course of a large turret (m): the run-in passes the
   * turret, and the flight (~14 m past the lip at any speed: 4.8 m to cross at 19 deg) meets the
   * face midway between the second and third watch turrets after it.
   */
  afterTurret: 29,
};

/**
 * Bastion wall-ride: a stone kicker set at 19 deg to the wall with a long graded apron in line
 * with it, so from the meadow it reads as one designed launch: a short-cropped lane running up to
 * the toe, the kicker standing proud of a flat pad with both flanks clear, and its lip well off the
 * wall foot. Apron and kicker share one plane (graded along the run, level across), so the toe is
 * flush and no flank is buried. The pivot snaps to the large-turret rhythm (ctx.turretGrid) and the
 * stretch of wall it launches at is kept free of culvert bays.
 */
export function bastionWallRide(ctx: LevelCtx, z: number, o: { rotY?: number; sx?: number; x?: number; runIn?: number; name?: string; snap?: boolean } = {}): ModuleSpan & { pivot: number } {
  const sp = ctx.spine;
  const rot = o.rotY ?? BASTION.yaw, sx = o.sx ?? 0.9;
  const co = Math.cos(rot), si = Math.sin(rot);
  const fx = -si, fz = -co;
  const halfW = 4 * sx;
  const runIn = o.runIn ?? BASTION.runIn;
  // snap between large turrets, onto a stretch where the wall stands at full height
  let zp = z;
  const grid = ctx.turretGrid;
  if (grid && o.snap !== false) {
    const at = (kk: number) => grid.origin - kk * grid.pitch - BASTION.afterTurret;
    // (never uphill of z: the stretch above belongs to whatever was laid before)
    let k = Math.ceil((grid.origin - BASTION.afterTurret - z) / grid.pitch - 1e-6);
    for (let i = 0; i < 6 && !(sp.wallAt(at(k) + runIn) && sp.wallAt(at(k) - 90) && sp.wallLift(at(k) + runIn) < 0.3); i++) k++;
    zp = at(k);
  }
  const lipX = sp.wallX(zp) - BASTION.clear - halfW * co;
  const x = o.x ?? lipX - fx * 18;
  const h = ctx.ground.height;
  // one plane: the natural grade read along the run, from the apron's head to under the lip
  const across = (f: number) => {
    let sum = 0;
    for (const q of [-1, -0.5, 0, 0.5, 1]) sum += h(x + fx * f + q * halfW * co, zp + fz * f - q * halfW * si);
    return sum / 5;
  };
  const yHead = across(-runIn), yLip = across(18);
  const slope = (yLip - yHead) / (runIn + 18);
  const yPivot = yHead + slope * runIn;
  const fc = (18 - runIn) / 2;
  ctx.ground.add(L.pad(x + fx * fc, zp + fz * fc, yPivot + slope * fc, halfW + 1.6, 8, { rotY: rot, halfL: (runIn + 18) / 2, slope, tag: 'bastion-apron' }));
  buildRamp(ctx.c, x, zp, rot, { sx, y: yPivot - 0.04, slope, apron: runIn, wallRide: true, name: o.name ?? 'Bastion' });
  // the face it launches at, and the bays beside the apron, carry no culvert
  const zLip = zp + fz * 18;
  ctx.c.culvertFree.push([zp + runIn + 8, zLip - 70]);
  const s = span(ctx, o.name ?? 'Bastion', zp + runIn, runIn + 22);
  return { ...s, pivot: zp };
}

/**
 * Low stone parapet grind line with an earth ollie-ramp onto its uphill end. The ground under it
 * is graded to one straight plane so the rail's 0.75 m holds along its whole length.
 */
export function parapetGrindLine(ctx: LevelCtx, z0: number, o: { len: number; offset?: number; x?: number; name?: string }): ModuleSpan {
  const lead = 12;
  const zTop = z0 - lead, zBot = zTop - o.len;
  const x = o.x ?? ctx.spine.x(zTop) + (o.offset ?? 0);
  const h = ctx.ground.height;
  const ya = h(x, zTop), yb = h(x, zBot);
  const slope = (yb - ya) / o.len;
  ctx.ground.add(L.pad(x, (zTop + zBot) / 2, (ya + yb) / 2 - 0.05, 1.8, 4, { halfL: o.len / 2 + 1, slope, tag: 'parapet', protect: true }));
  const rail = buildParapet(ctx.c, x, zTop, zBot, o.name ?? 'Parapet');
  ollieRamp(ctx, () => x, rail);
  return span(ctx, o.name ?? 'Parapet', z0, lead + o.len + 10);
}

// ===================================================================================== verge
// Things beside things: drystone field walls, twin walls to transfer between, cairns, side hits and
// a hip, laid off the line in the meadow's own stone and turf, so a rider can leave the line for
// them and come back without the line ever needing them.

/**
 * A frozen copy of the line `off` metres off the spine between zA and zB (zA > zB), sampled every
 * 2 m: what is built on it keeps its place when a later module weaves the spine.
 */
function frozenLine(sp: TrackSpine, zA: number, zB: number, off: number): (z: number) => number {
  const n = Math.max(2, Math.ceil((zA - zB) / 2) + 1);
  const xs = new Float64Array(n);
  for (let i = 0; i < n; i++) xs[i] = sp.x(zA - ((zA - zB) * i) / (n - 1)) + off;
  return (z) => {
    const k = clamp(((zA - z) / (zA - zB)) * (n - 1), 0, n - 1.0001), i = Math.floor(k);
    return xs[i] + (xs[i + 1] - xs[i]) * (k - i);
  };
}

/**
 * Grade a bed along `cx` from zTop to zBot, `halfW` either side, level across: the meadow's own
 * height there (read across the bed), smoothed along it over +-`smooth` m, so a wall laid on it
 * follows the contour without picking up every roller. Returns the bed's height by z.
 */
function gradeBed(ctx: LevelCtx, cx: (z: number) => number, zTop: number, zBot: number, halfW: number, smooth = 8): (z: number) => number {
  const h = ctx.ground.height;
  const n = Math.max(2, Math.ceil(zTop - zBot) + 1);
  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const z = zTop - i, x = cx(z);
    raw[i] = (h(x - halfW, z) + h(x, z) + h(x + halfW, z)) / 3;
  }
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0, w = 0;
    for (let j = -smooth; j <= smooth; j++) {
      const wt = smooth + 1 - Math.abs(j);
      sum += raw[Math.min(n - 1, Math.max(0, i + j))] * wt;
      w += wt;
    }
    ys[i] = sum / w;
  }
  const y = (z: number) => {
    const k = clamp(zTop - z, 0, n - 1.0001), i = Math.floor(k);
    return ys[i] + (ys[i + 1] - ys[i]) * (k - i);
  };
  const [a, b] = lineRange(cx, zTop, zBot);
  ctx.ground.add(L.bed(cx, zTop, zBot, halfW, 3, y, a, b, 'drystone-bed'));
  return y;
}

/**
 * Knots no more than `step` m apart along a line and its bed, from zA down to zB (for
 * buildStoneLine). Each course is a straight chord: where the bed sags between two knots the knots
 * are let down by the sag, so no course ever bridges a hollow.
 */
function stoneKnots(cx: (z: number) => number, bed: (z: number) => number, zA: number, zB: number, step = 5) {
  const n = Math.max(1, Math.ceil((zA - zB) / step));
  const zs: number[] = [], ys: number[] = [];
  for (let i = 0; i <= n; i++) { zs.push(zA + ((zB - zA) * i) / n); ys.push(bed(zs[i])); }
  const sag = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    for (let q = 1; q < 8; q++) {
      const t = q / 8, z = zs[i] + (zs[i + 1] - zs[i]) * t;
      sag[i] = Math.max(sag[i], ys[i] + (ys[i + 1] - ys[i]) * t - bed(z));
    }
  }
  return zs.map((z, i) => [cx(z), ys[i] - Math.max(i > 0 ? sag[i - 1] : 0, i < n ? sag[i] : 0), z] as [number, number, number]);
}

/**
 * Grade the toe into the approach and seat the lip on the first coping chord. Work
 * in absolute heights: a fixed bump on the meadow can be below or above the stone
 * once the bed is graded, especially on a staggered pair.
 */
function ollieRamp(ctx: LevelCtx, cx: (z: number) => number, rail: Rail, halfW = 1.6, soft = 3) {
  const [, y, zTop, , y1, z1] = rail.pts;
  const slope = (y1 - y) / (z1 - zTop);
  const run = 16;
  const [a, b] = lineRange(cx, zTop + run, zTop);
  const toe = ctx.ground.height(cx(zTop + run), zTop + run);
  const rise = y + slope * run + 0.05 - toe;
  ctx.ground.add({
    x0: a - halfW - soft, x1: b + halfW + soft, z0: zTop + run, z1: zTop - 1, tag: 'ollie',
    fn(x, z, h) {
      const d = z - zTop;
      const k = band(x - cx(z), halfW, soft) * sstep(-1, 1, d) * (1 - sstep(run - 4, run, d));
      const target = y + slope * d + 0.05 - 0.022 * d - (rise - 0.022 * run) * sstep(3, run, d);
      return h + (target - h) * k;
    },
  });
}

/**
 * Earth run-out past a rail's downhill end at zBot: the wall dies into a low bank that falls away
 * over 10 m, so a pop off the end comes down on a downslope, never on a step.
 */
function runOutRamp(ctx: LevelCtx, cx: (z: number) => number, zBot: number, halfW = 1.6, soft = 2.5) {
  const [a, b] = lineRange(cx, zBot, zBot - 10.5);
  ctx.ground.add(L.profile(cx, zBot - 0.3, 10.5, halfW, soft, (d) => 0.5 * (1 - sstep(0, 10.5, d)), a, b, 'runout'));
}

/** A cairn seated on a small level pad (the turf wraps its foot). Returns its top (world y). */
export function cairnAt(ctx: LevelCtx, x: number, z: number, rotY = 0, scale = 1) {
  const h = ctx.ground.height;
  const y = (h(x, z) + h(x - 0.8, z) + h(x + 0.8, z) + h(x, z - 0.8) + h(x, z + 0.8)) / 5;
  ctx.ground.add(L.pad(x, z, y, 1.0 * scale, 1.6, { tag: 'cairn' }));
  return buildCairn(ctx.c, x, z, rotY, { scale });
}

/**
 * Drystone field wall: a long low wall of the parapet's dressed stone laid `offset` m off the line
 * (`len` 70-140 m), kinking with it, broken by `gaps` short hop gaps (3.5-5.5 m), so a grind pops
 * the gap and latches again. Its courses sit on a graded bed; an earth ollie ramp runs onto its
 * uphill end and its downhill end dies into a falling run-out. `cairns` stands a cairn on the far
 * shoulder of each gap.
 */
export function drystoneWall(ctx: LevelCtx, z0: number, o: { len: number; offset: number; gaps?: number; gapLen?: number; name?: string; runOut?: boolean; cairns?: boolean }): ModuleSpan {
  const lead = 12;
  const zTop = z0 - lead, zBot = zTop - o.len;
  const cx = frozenLine(ctx.spine, zTop + 14, zBot - 14, o.offset);
  const bed = gradeBed(ctx, cx, zTop, zBot, 1.8);
  if (o.runOut !== false) runOutRamp(ctx, cx, zBot);
  const nGap = clamp(Math.round(o.gaps ?? 1), 0, 2);
  const gl = clamp(o.gapLen ?? 4.5, 3.5, 5.5);
  // the gaps split the wall into even runs (a grind settles before each hop)
  const runLen = (o.len - nGap * gl) / (nGap + 1);
  const name = o.name ?? 'Drystone Wall';
  for (let k = 0, z = zTop; k <= nGap; k++, z -= runLen + gl) {
    const rail = buildStoneLine(ctx.c, stoneKnots(cx, bed, z, z - runLen), name);
    if (k === 0) ollieRamp(ctx, cx, rail);
  }
  if (o.cairns) {
    // on the far shoulder of each gap, clear of the hop itself
    const out = o.offset < 0 ? -1 : 1;
    for (let k = 1; k <= nGap; k++) {
      const zg = zTop - k * runLen - (k - 0.5) * gl;
      cairnAt(ctx, cx(zg) + out * 3.4, zg - 1.5, 0.4 * k);
    }
  }
  return span(ctx, name, z0, lead + o.len + 10);
}

/**
 * Twin walls: two drystone walls `gap` m apart (2.6-3.2, centre to centre) side by side for `len`
 * m (60-110), on one shared bed, the second staggered `stagger` m down-course (negative: the left
 * one is). Ride one, Space or RMB + A / D across to the other (sim/step railTransfer), and back.
 */
export function parallelRails(ctx: LevelCtx, z0: number, o: { len: number; offset: number; gap?: number; stagger?: number; name?: string }): ModuleSpan {
  const lead = 12;
  const gap = clamp(o.gap ?? 2.9, 2.6, 3.2), st = o.stagger ?? 0;
  const zTop = z0 - lead, zBot = zTop - o.len - Math.abs(st);
  const mid = frozenLine(ctx.spine, zTop + 14, zBot - 14, o.offset);
  const bed = gradeBed(ctx, mid, zTop, zBot, gap / 2 + 1.4);
  const name = o.name ?? 'Twin Walls';
  for (const side of [-1, 1]) {
    const cx = (z: number) => mid(z) + (side * gap) / 2;
    const a = zTop - ((side > 0) === (st > 0) ? Math.abs(st) : 0), b = a - o.len;
    // (narrow ramps: each stays off its twin's stones, 2.9 m across)
    runOutRamp(ctx, cx, b, 1.1, 0.9);
    const rail = buildStoneLine(ctx.c, stoneKnots(cx, bed, a, b), name);
    ollieRamp(ctx, cx, rail, 1.1, 0.9);
  }
  return span(ctx, name, z0, lead + o.len + Math.abs(st) + 10);
}

/**
 * Side hit: a small sculpted turf kicker (lip 1.2-1.8 m, `halfW` 3.5-4.5) on a flank of the line,
 * toe at (x, z), facing `rotY` (sim heading; default the line's), with a long soft back that falls
 * away to the meadow. Carve wide onto it for a quick pop without leaving the corridor.
 */
export function sideHit(ctx: LevelCtx, x: number, z: number, o: { lip?: number; halfW?: number; len?: number; rotY?: number } = {}) {
  const lip = clamp(o.lip ?? 1.5, 1.2, 1.8), hw = clamp(o.halfW ?? 4, 3.5, 4.5), len = o.len ?? 7, back = 14;
  const k = -Math.tan(o.rotY ?? ctx.spine.heading(z)); // x per metre down-course
  const cx = (zz: number) => x + k * (z - zz);
  const [a, b] = lineRange(cx, z, z - len - back);
  ctx.ground.add(L.profile(cx, z, len + back, hw, 2.5, (d) => (d <= len ? lip * Math.pow(d / len, 1.7) : lip * (1 - sstep(0, back, d - len))), a, b, 'side-hit'));
  return { lipX: cx(z - len), lipZ: z - len };
}

/** Tight linked turns: berms 45-55 m a turn, 11-14 m of weave, banked 22-25 deg. Carve hard, snap, or slide them. */
export function tightBerms(ctx: LevelCtx, z0: number, o: { turns: number; turnLen?: number; amp?: number; bank?: number; halfW?: number; name?: string }): ModuleSpan {
  const amp = o.amp ?? 12;
  return bermChain(ctx, z0, {
    turns: o.turns, turnLen: clamp(o.turnLen ?? 50, 45, 55), amp: (Math.sign(amp) || 1) * clamp(Math.abs(amp), 11, 14),
    height: 6, halfW: o.halfW ?? 15, bank: clamp(o.bank ?? 24, 22, 25), name: o.name ?? 'Tight Berms',
  });
}

/** Natural ground from (ox, oz) along the unit direction (gx, gz), sampled every metre (and a little behind). */
function groundAlongDir(ctx: LevelCtx, ox: number, oz: number, gx: number, gz: number, len = 300) {
  const n = Math.ceil(len) + 13, hs = new Float64Array(n);
  for (let i = 0; i < n; i++) hs[i] = ctx.ground.height(ox + gx * (i - 12), oz + gz * (i - 12));
  const at = (d: number) => {
    const k = clamp(d + 12, 0, n - 1.001), i = Math.floor(k);
    return hs[i] + (hs[i + 1] - hs[i]) * (k - i);
  };
  return { at, fall: (d: number) => (at(d - 6) - at(d + 6)) / 12 };
}

/** Yaw of a hip's landing lanes off the take-off heading (deg). */
export const HIP_ANGLE = 24;

/**
 * Hip jump: one concave take-off lip square to the line, fanning out into two landing lanes turned
 * `hip` deg (22-26) left and right of it, each a straight LAND_ANGLE face sized for the `band` like
 * a tabletop's. Carve a little left or right up the kicker and the flight meets that lane's face;
 * straight on, the ridge between the lanes still falls away under the wheels (a shallower landing).
 */
export function hipJump(ctx: LevelCtx, z0: number, o: {
  lip: number; ramp: number; band: [number, number]; halfW?: number; hip?: number; offset?: number; name?: string; landAngle?: number; maxDrop?: number;
}): ModuleSpan & { lanes: (JumpPlan & { gx: number; gz: number })[] } {
  const sp = ctx.spine;
  const lip = o.lip * (1 + 0.12 * ctx.difficulty);
  const ramp = o.ramp, halfW = o.halfW ?? 7;
  const th = (clamp(o.hip ?? HIP_ANGLE, 22, 26) * Math.PI) / 180;
  const name = o.name ?? 'Hip';
  // the kicker: straight along the line's heading at the lip
  const k0 = sp.slope(z0 - ramp), nf = Math.hypot(1, k0);
  const fx = k0 / nf, fz = -1 / nf, rx = -fz, rz = fx;
  const Lz = z0 - ramp / nf, Lx = sp.x(Lz) + (o.offset ?? 0);
  const toeX = Lx - fx * ramp, toeZ = Lz - fz * ramp;
  const h = ctx.ground.height;
  const lipSlope = (1.8 * lip) / ramp;
  const theta = o.landAngle ?? LAND_ANGLE, tanT = Math.tan((theta * Math.PI) / 180);
  const maxDrop = o.maxDrop ?? 7, K = 4;
  const gIn = gradeAt(sp, Lz + RUN_IN, 40);
  const vLo = lipSpeed(o.band[0], lip, gIn), vHi = lipSpeed(o.band[1], lip, gIn);
  const lipAbs = h(Lx, Lz) + lip;
  type Lane = { gx: number; gz: number; P: number; hill: LandingHill; plan: JumpPlan };
  const lanes: Lane[] = [];
  for (const side of [-1, 1]) {
    const gx = fx * Math.cos(th) + rx * Math.sin(th) * side, gz = fz * Math.cos(th) + rz * Math.sin(th) * side;
    const nat = groundAlongDir(ctx, Lx, Lz, gx, gz);
    // carving across the kicker at the lane's yaw, the rider meets a lip that much shallower
    const angle = Math.atan(lipSlope * Math.cos(th) - nat.fall(0));
    const sF = Math.max(0.15, tanT - (nat.at(10) - nat.at(50)) / 40);
    const faceMax = (lip + maxDrop) / sF;
    let P = 4, face = Math.min(faceMax, lip / sF);
    const hillAt = (p: number, fc: number) => landingHill(lip, tanT, (f) => nat.fall(p + f), K, fc);
    let hill = hillAt(P, face);
    const ground = (d: number) => nat.at(d) + (d <= P ? lip : hill.at(d - P)) - lipAbs;
    let lo = fly(vLo, angle, ground), hi = fly(vHi, angle, ground);
    for (let pass = 0; pass < 4; pass++) {
      P = Math.max(3, lo.d - K - 3);
      face = clamp(hi.d + 9 - P - K, lip / sF, Math.max(faceMax, lip / sF));
      hill = hillAt(P, face);
      lo = fly(vLo, angle, ground);
      hi = fly(vHi, angle, ground);
    }
    const plan: JumpPlan = {
      lipZ: Lz, lipY: lipAbs, lipX: Lx, angle, deck: P, land: hill.len, len: ramp + P + hill.len, band: o.band, landAngle: theta,
      hang: [lo.t, hi.t], reach: [lo.d, hi.d], face: [P + K, P + hill.faceEnd], trans: P + hill.transEnd, dig: -hill.bottom,
    };
    lanes.push({ gx, gz, P, hill, plan });
    ctx.c.jumps.push({ name: `${name} ${side < 0 ? 'left' : 'right'}`, dirX: gx / -gz, ...plan });
  }
  const soft = clamp(Math.max(...lanes.map((l) => -l.hill.bottom)) * 2.2, 9, 26);
  // bounds: the kicker and both lanes out to their run-outs, with the banks
  let x0 = Math.min(toeX, Lx), x1 = Math.max(toeX, Lx), zEnd = Lz, zLay = Lz;
  for (const l of lanes) {
    const e = l.P + l.hill.len;
    x0 = Math.min(x0, Lx + l.gx * e); x1 = Math.max(x1, Lx + l.gx * e);
    zEnd = Math.min(zEnd, Lz + l.gz * e);
    zLay = Math.min(zLay, Lz + l.gz * (l.P + l.hill.transEnd + 12));
  }
  const pad = halfW + soft + 1;
  const stamp: Stamp = {
    x0: x0 - pad, x1: x1 + pad, z0: toeZ + 1, z1: zEnd - pad, tag: 'hip',
    fn: (x, z, hh) => {
      const px = x - toeX, pz = z - toeZ;
      const a = px * fx + pz * fz;
      if (a < 0) return hh;
      const u = px * rx + pz * rz;
      const kick = (a <= ramp ? lip * Math.pow(a / ramp, 1.8) : lip) * band(u, halfW, soft);
      if (a <= ramp) return hh + kick;
      // past the lip: the lanes, each weighed by how far inside it the point lies; between them the
      // ridge takes their mean (a little higher than either: it is nearer the lip along each lane)
      const qx = x - Lx, qz = z - Lz;
      let ws = 0, vs = 0, wm = 0;
      for (const l of lanes) {
        const fa = qx * l.gx + qz * l.gz, fu = -qx * l.gz + qz * l.gx;
        const w = band(fu, halfW, soft);
        if (w <= 0) continue;
        const v = fa <= l.P ? lip : l.hill.at(fa - l.P);
        ws += w; vs += w * v; wm = Math.max(wm, w);
      }
      const lane = ws > 1e-6 ? (wm * vs) / ws : 0;
      const t = sstep(ramp, ramp + 3, a);
      return hh + kick * (1 - t) + lane * t;
    },
  };
  ctx.ground.add(stamp);
  const s = span(ctx, name, z0, z0 - zLay);
  // (left lane first; each with its flight direction, a unit vector in plan)
  return { ...s, lanes: lanes.map((l) => ({ ...l.plan, gx: l.gx, gz: l.gz })) };
}

/** How far the ground is cut below an aqueduct deck just past its abutments (m). */
const DECK_RELIEF = 1.4;

export interface ViaductGap { after: number; len: number; name: string; points: number; updraft?: boolean }

/**
 * Adaptive viaduct: carries the line over a ravine of any length and grade on Citadel aqueduct
 * spans. The deck runs straight between the ground at its two abutments; the ravine's floor is cut
 * to an absolute line below the deck so every 18 m pier is buried at least `pierBury` metres
 * (nothing floats on any terrain); the approaches are graded onto the deck; broken spans become
 * named gaps with an updraft. The ravine's uphill bank is clipped so it never comes within
 * `wallClear` of the retaining wall.
 */
export function adaptiveViaduct(ctx: LevelCtx, z0: number, o: {
  spans: number; spanLen?: number; gaps?: ViaductGap[]; depth: number; halfW: number; bankSoft?: number;
  x?: number; wallClear?: number; pierBury?: number; name?: string; floorBerms?: number;
}): ModuleSpan & { x: number; deckY: (z: number) => number } {
  const sp = ctx.spine;
  const g = ctx.ground;
  const L36 = o.spanLen ?? 36;
  const name = o.name ?? 'Aqueduct';
  // span layout
  const spans: [number, number][] = [];
  const gapAt = new Map<number, ViaductGap>();
  for (const gp of o.gaps ?? []) gapAt.set(gp.after, gp);
  let z = z0;
  const gapZ: { gp: ViaductGap; zTop: number; zBot: number }[] = [];
  for (let i = 0; i < o.spans; i++) {
    spans.push([z, z - L36]);
    z -= L36;
    const gp = gapAt.get(i + 1);
    if (gp && i < o.spans - 1) { gapZ.push({ gp, zTop: z, zBot: z - gp.len }); z -= gp.len; }
  }
  const zA = z0, zB = z;
  let minWall = Infinity;
  for (let zz = zA; zz >= zB; zz -= 16) minWall = Math.min(minWall, sp.wallX(zz));
  const soft = o.bankSoft ?? 18;
  const x = o.x ?? Math.min(sp.x(z0), minWall - (o.wallClear ?? 16) - 10);
  const yA = g.height(x, zA + 1), yB = g.height(x, zB - 1);
  const deckY = (zz: number) => yA + ((zz - zA) / (zB - zA)) * (yB - yA);
  const slope = (yB - yA) / (zA - zB); // dy per metre of -Z
  // abutments: grade the approach lane flush with the deck, a couple of metres wider than it so
  // the meadow's bank stands back from the parapet ends
  g.add(L.pad(x, zA + 9, yA - 0.1 - 9 * slope, 6.6, 8, { halfL: 10, slope, tag: 'abutment' }));
  g.add(L.pad(x, zB - 9, yB - 0.1 + 9 * slope, 6.6, 8, { halfL: 10, slope, tag: 'abutment' }));
  // the ravine: absolute floor `depth` below the deck, never deeper than the piers can reach
  const pierBury = o.pierBury ?? 3;
  const depth = Math.min(o.depth, 18 - pierBury - 1);
  const xa = x - o.halfW;
  const xb = Math.min(x + o.halfW, minWall - (o.wallClear ?? 16) - soft);
  const endSoft = 40;
  g.add(L.ravine(xa, xb, zA - 6 - endSoft, zB + 6 + endSoft, (zz) => deckY(zz) - depth, soft, endSoft, true));
  // berms along the floor for the line that stays low
  const nb = o.floorBerms ?? 0;
  const fl = (zA - zB - 2 * (6 + endSoft)) / Math.max(1, nb);
  for (let i = 0; i < nb; i++) {
    const zc = zA - 6 - endSoft - fl * (i + 0.5);
    g.add(S.berm((xa + xb) / 2, zc, (xb - xa) / 2 - 2, fl * 0.9, 3.0, i % 2 ? -1 : 1));
  }
  // relief under each end of the deck: the earth falls away beneath the stone within a few metres
  // of the abutment (cut only), so no turf or grass blade ever stands at deck level beside or under it
  const relief = (zc: number) => g.add(L.pad(x, zc, deckY(zc) - DECK_RELIEF, 4.5 + 2.4, 3, { halfL: 6, slope, cutOnly: true, tag: 'deck-relief' }));
  relief(zA - 9.5);
  relief(zB + 9.5);
  buildAqueduct(ctx.c, x, spans, deckY, name, { alabaster: ctx.alabaster });
  for (const { gp, zTop, zBot } of gapZ) {
    ctx.c.gaps.push({ name: gp.name, x, halfW: 5, zTop, zBot, points: gp.points });
    if (gp.updraft) {
      const zm = (zTop + zBot) / 2;
      ctx.c.updrafts.push({ x, z: zm, r: 11, y0: deckY(zm) - 30, y1: deckY(zm) + 30 });
    }
  }
  const s = span(ctx, name, z0, zA - zB);
  return { ...s, x, deckY };
}

/**
 * Rampart leap: a slim ramp on the wall-walk itself and a named gap scored for clearing the
 * battlements ahead. Flight is ballistic (no glide), so `gap` is sized for what a bike carries off
 * the ramp at wall-walk speeds (20 m/s lands ~22 m past the lip, 25 m/s ~31 m). The stretch of
 * wall a fast rider can still be flying over (`clearTo`) stands turret-free. The updraft is kept
 * for the birds that wheel over it. The wall stays whole.
 */
export function rampartLeap(ctx: LevelCtx, z: number, o: { gap: number; name?: string; points?: number; clearTo?: number } ): ModuleSpan {
  const sp = ctx.spine;
  const x = sp.wallX(z) + 3.6;
  const slope = (sp.y(z - 18) - sp.y(z)) / 18;
  // its toe sits flush on the wall-walk's paving slab
  buildRamp(ctx.c, x, z, 0, { sx: 0.6, y: sp.y(z) + WALKWAY_H - 0.02, slope, name: o.name ?? 'The Leap' });
  const zTop = z - 22, zBot = zTop - o.gap;
  const zm = (zTop + zBot) / 2;
  // the flight line along the battlements stands clear: no turret between the lip and the landing
  (ctx.wallClear ??= []).push([z - 6, o.clearTo !== undefined ? Math.min(zBot - 12, o.clearTo) : zBot - 12]);
  ctx.c.updrafts.push({ x: sp.wallX(zm) + 3, z: zm, r: 13, y0: sp.y(zm) - 10, y1: sp.y(zm) + WALKWAY_H + 40 });
  ctx.c.gaps.push({ name: o.name ?? 'The Leap', x: sp.wallX(zm) + 3, halfW: 8, zTop, zBot, points: o.points ?? 1000 });
  return { name: o.name ?? 'The Leap', z0: z, z1: zBot };
}

// ===================================================================================== frame

/**
 * Western rim corridor: rolling knolls along the rim crest beyond the rideable meadow, so the left
 * horizon always has a layered, rolling silhouette with the spruce showing over it. Seeded by
 * absolute position, so streamed chunks join without seams.
 */
export function ridgeCorridor(ctx: LevelCtx, z0: number, z1: number, o: { seed: number; x?: number; pitch?: number; height?: readonly [number, number] } ): void {
  const pitch = o.pitch ?? 130;
  const hx = o.x ?? ctx.spine.recipe.ridge.x;
  const [h0, h1] = o.height ?? [5, 14];
  for (let k = Math.ceil(-z0 / pitch); -k * pitch > z1; k++) {
    const r = (n: number) => hash2(k, n, o.seed);
    const cz = -k * pitch + (r(1) - 0.5) * pitch * 0.6;
    const shift = ctx.spine.wallX(cz) - WALL_X;
    const cx = Math.min(-222, hx - 20 + (r(2) - 0.5) * 70) + shift;
    ctx.ground.add(L.knoll(cx, cz, 55 + r(3) * 50, 70 + r(4) * 80, h0 + (h1 - h0) * r(5)));
  }
}

/** The fortress: wall spans from the recipe, heads buried in the hillside, turrets kept clear of it. */
export function fortressWall(ctx: LevelCtx, o: { rhythm?: (z: number) => number; watch?: (z: number) => number; turretEvery?: number; spans?: ReadonlyArray<readonly [number, number]> } = {}) {
  const sp = ctx.spine;
  const clear = (z: number) => (ctx.wallClear ?? []).some(([a, b]) => z <= a && z >= b);
  for (const [a, b] of o.spans ?? sp.recipe.wall.spans) {
    const pieces = buildWall(ctx.c, a, b, {
      seed: Math.round(-a), rhythm: o.rhythm, watch: o.watch, turretEvery: o.turretEvery,
      alabaster: ctx.alabaster, endCap: false,
      // a turret is left out where the head's shoulder buries it or a leap's flight line passes
      bury: (z) => (clear(z) ? Infinity : sp.wallLift(z)),
    });
    // the sediment banked against the foot is ground: rideable, grassed, and seated on the meadow
    ctx.ground.add(...bankStamps(pieces, ctx.ground.profile.height, ctx.ground.stamps, sp.wallX));
  }
}

/** The escarpment along the spine's cliff line. */
export function escarpment(ctx: LevelCtx, zTop: number, zBot: number) {
  buildCliff(ctx.c, zTop, zBot, ctx.spine.recipe.seed, ctx.spine.cliffLine);
}
