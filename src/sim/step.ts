// step(state, input, world, dt): the deterministic 120 Hz riding simulation (GAME_DESIGN §2.3–2.5).
import {
  PHYS, LANDING, GRIND, WALL, BAIL, FLOW, SCORE, GATES, TRICK, DRIFT, TAP,
} from '../config/tuning';
import type { Rail } from '../world/types';
import type { EventBus } from '../core/events';
import { clamp, dampAngle, dampRate, invLerp, lerp, smoothstep, wrapAngle } from '../core/math';
import { type Course, type GroundHit, type RailHit, type CollideHit, type BayHit, drumRadius } from '../world/Course';
import { WALL_X, MERLON_H, WALKWAY_H, BAY, type Collider } from '../world/types';
import { WATCH_OUT } from '../world/placement';
import { treadAt } from '../world/course/surfaces';
import { skid } from './surfaces';
import type { InputFrame, RiderState } from './RiderState';
import { addFlow, bankLine, lineAction, lineTick, loseLine, updateLine } from './flow';
import { predictArc, newPrediction, type Prediction } from './trajectory';
import { trickInput, updateTrick, landTricks, updateManual, resetTricks, rotating, bodyYaw, whipYaw } from './tricks';

export type GameMode = 'timeAttack' | 'flowScore' | 'endless' | 'park';

export interface SimContext {
  course: Course;
  ev: EventBus;
  mode: GameMode;
  pure: boolean;
  /** Races pay more speed for a clean trick than practice does. */
  trickGain: number;
  /** Share of a dive's impact that a downslope landing turns into speed, on top of the usual. */
  slam: number;
  /** A wheels-down landing never throws the rider off, from any height. It only costs speed. */
  gentle: boolean;
  /** 0..1: how well the bike sits in another rider's slipstream. */
  slip: number;
  /** A cached course reuses colliders but every run starts its clock at zero. */
  threadCooldown: WeakMap<Collider, number>;
  /** Scratch, reused every tick. */
  pred: Prediction;
}

export const createSimContext = (course: Course, ev: EventBus, mode: GameMode): SimContext => ({
  course, ev, mode, pure: false, trickGain: 1, slam: 0, gentle: false, slip: 0, pred: newPrediction(), threadCooldown: new WeakMap(),
});

const G = PHYS.G;
const practiceGrace = 0.16;
const hit: GroundHit = { h: 0, nx: 0, ny: 1, nz: 0, stone: false, deck: null, walkway: false };
const hit2: GroundHit = { h: 0, nx: 0, ny: 1, nz: 0, stone: false, deck: null, walkway: false };
const rh: RailHit = { rail: null!, seg: 0, s: 0, dist: 0, px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0 };
const ch: CollideHit = { hit: false, nx: 0, nz: 0, depth: 0, collider: null, wall: false };
const bayHit: BayHit = { bay: null, lx: 0, f: 0, foot: 0 };
/** The most a bike scraping along a wall leans toward it (rad). */
const WALL_SCRAPE_LEAN = 0.12;
/** Stone this close to the rider's body (m) limits the lean toward it: tan(lean) <= gap / LEAN_ARM. */
const LEAN_REACH = 0.8, LEAN_ARM = 1.3;
const ch2: CollideHit = { hit: false, nx: 0, nz: 0, depth: 0, collider: null, wall: false };

const fwdX = (h: number) => -Math.sin(h);
const fwdZ = (h: number) => -Math.cos(h);

/** Flow thins the air: the fraction of aero drag left at this tier. */
const flowDraft = (s: RiderState) => 1 - PHYS.flowDraft * s.tier;

/** Piecewise-linear lookup over sorted [x, y] pairs, clamped at both ends. */
function profile(p: readonly (readonly [number, number])[], x: number) {
  if (x <= p[0][0]) return p[0][1];
  for (let i = 1; i < p.length; i++) {
    if (x <= p[i][0]) return lerp(p[i - 1][1], p[i][1], (x - p[i - 1][0]) / (p[i][0] - p[i - 1][0]));
  }
  return p[p.length - 1][1];
}

/** Where each postern bay (asset `wallC`) starts along the wall, per course (rebuilt when its kit changes). */
const posterns = new WeakMap<Course, { version: number; z: number[] }>();
function posternBays(course: Course) {
  let k = posterns.get(course);
  if (!k || k.version !== course.version) {
    k = { version: course.version, z: [] };
    for (const p of course.placements) if (p.asset === 'wallC' && p.rotY === 0) k.z.push(p.z);
    posterns.set(course, k);
  }
  return k.z;
}

/**
 * The wall's foot as it is built: 24 m bays, each sheared straight between the spine's heights at
 * its two ends, so over a change of grade the masonry's own courses sit a little off the spine.
 */
function wallFoot(course: Course, z: number) {
  for (const w of course.walls) {
    if (z > w.zTop || z < w.zBot) continue;
    const i = Math.min(Math.floor((w.zTop - z) / 24), Math.round((w.zTop - w.zBot) / 24) - 1);
    const z0 = w.zTop - i * 24;
    return lerp(course.wallBase(z0), course.wallBase(z0 - 24), (z0 - z) / 24);
  }
  return course.wallBase(z);
}

/**
 * World X of the masonry a tyre meets `h` metres above the wall's foot at `z`: the kit's own face
 * (battered plinth, plumb curtain, cornice and merlons) and the dressed surround of bay C's postern.
 */
function wallStoneX(course: Course, z: number, h: number) {
  let off = profile(WALL.faceProfile, h);
  if (h < WALL.doorTop + WALL.doorEase && off > WALL.doorFace) {
    const lead = WALL.doorEase * 2;
    for (const z0 of posternBays(course)) {
      const d = z0 - z; // metres down the bay
      if (d < WALL.doorZ0 - lead || d > WALL.doorZ1 + lead) continue;
      const k = smoothstep(WALL.doorZ0 - lead, WALL.doorZ0, d) * (1 - smoothstep(WALL.doorZ1, WALL.doorZ1 + lead, d))
        * (1 - smoothstep(WALL.doorTop, WALL.doorTop + WALL.doorEase, h));
      off -= (off - WALL.doorFace) * k;
    }
  }
  return course.wallX(z) + off;
}

/** The soft cap: by Flow tier, raised for a while by a gate and by a rail (on it and just after). */
function speedCap(s: RiderState) {
  const raise = (s.capBoostT > 0 ? GATES.capRaise : 0) + (s.railBoostT > 0 ? GRIND.capRaise : 0);
  return Math.min(PHYS.softCapMax, PHYS.softCapBase + PHYS.softCapPerTier * s.tier) + raise;
}

/** A successful trick gives a little speed on touchdown in practice.
 * Pay once per flight, with diminishing returns for multiple rotations. */
function trickBoost(ctx: SimContext, points: number) {
  if (!points || ctx.mode !== 'park') return 0;
  const gain = ctx.trickGain * Math.min(2.8, Math.sqrt(points) / 9);
  ctx.ev.emit({ type: 'trickBoost', gain });
  return gain;
}

// ---------------------------------------------------------------- entry point
export function step(s: RiderState, inp: InputFrame, ctx: SimContext, dt: number) {
  const ev = ctx.ev;
  s.t += dt;
  ev.now = s.t;
  // A held brake always stops. A fresh squeeze at rest backs up, even on a
  // slope. Remember the lever through airtime so a landing cannot engage it.
  if (ctx.mode === 'park') {
    if (s.mode === 'ground' && !s.brakeHeld && inp.down > 0.3 && inp.up < 0.1 && s.speed < PHYS.footSpeed) {
      s.reversing = s.started = true;
    }
    s.brakeHeld = inp.down > (s.brakeHeld ? 0.15 : 0.3);
  }
  if (!s.started && (inp.steer !== 0 || inp.up > 0 || inp.heavy > 0 || inp.light || s.speed > 0.5)) s.started = true;
  if (s.started && !s.finished) s.runTime += dt;

  // Heavy: tuck engage / release, charge timer, release timer
  const heavy = inp.heavy > 0.5;
  const wasHeavy = s.heavyHeld > 0;
  if (heavy) s.heavyHeld += dt;
  // a Space preload on the ground or a rail compresses the rider into the bike just like Shift
  const crouch = heavy || ((s.mode === 'ground' || s.mode === 'grind') && s.preloadArmed && inp.light);
  s.tuck = crouch ? Math.min(1, s.tuck + dt / PHYS.tuckEngage) : Math.max(0, s.tuck - dt / PHYS.tuckRelease);
  const heavyReleased = wasHeavy && !heavy;
  const chargeHeld = s.heavyHeld;
  if (heavyReleased) s.heavyReleaseT = 0; else s.heavyReleaseT += dt;
  if (!heavy) s.heavyHeld = 0;

  // Light: jump buffer
  if (inp.lightPressed) s.lightBuffer = PHYS.jumpBuffer;
  else s.lightBuffer = Math.max(0, s.lightBuffer - dt);

  s.boostT = Math.max(0, s.boostT - dt);
  s.capBoostT = Math.max(0, s.capBoostT - dt);
  s.railBoostT = Math.max(0, s.railBoostT - dt);
  s.immune = Math.max(0, s.immune - dt);
  s.railLock = Math.max(0, s.railLock - dt);
  s.transferT = Math.max(0, s.transferT - dt);
  if (s.transferT <= 0) s.transferRail = null;
  // a stone tapped is spent for the flight, and the flight ends wherever the tyres come down
  if (s.mode !== 'air' && s.tapped.size) s.tapped.clear();
  if (!inp.style) s.styleLatch = false;
  s.landedT += dt;
  s.crownT += dt;
  s.bellT += dt;
  s.shake = Math.max(0, s.shake - dt * 1.6);
  s.driftBoostT = Math.max(0, s.driftBoostT - dt);
  s.railSnapT = Math.max(0, s.railSnapT - dt);
  s.railSnapAgo += dt;
  s.wallKickT = Math.max(0, s.wallKickT - dt);
  s.wallSeek = Math.max(0, s.wallSeek - dt);
  // W is the pedal and S the brake, and both are the lean in the air: one held through a take-off
  // is not a lean until it has been let go
  if (s.mode !== 'air') s.pitchLatch = inp.up > 0.5 && inp.pitch < -0.3 ? -1 : inp.down > 0.5 && inp.pitch > 0.3 ? 1 : 0;

  const prevX = s.x, prevZ = s.z, prevY = s.y, prevLean = s.lean;

  switch (s.mode) {
    case 'ground': ground(s, inp, ctx, dt, heavyReleased, chargeHeld); break;
    case 'air': air(s, inp, ctx, dt); break;
    case 'grind': grind(s, inp, ctx, dt); break;
    case 'wall': wall(s, inp, ctx, dt); break;
    case 'bail': bail(s, ctx, dt); break;
  }

  if (s.mode !== 'bail') {
    features(s, ctx, prevX, prevY, prevZ, inp, dt);
    collisions(s, ctx);
  }
  // leaving the ground ends a slide (out of one, the rear wheel snaps back into grip), except a
  // skip over a bump: brief unpopped airtime keeps the slide and its charge alive
  if (s.drifting && s.mode !== 'ground' && !(s.mode === 'air' && !s.popped && s.airT < DRIFT.airGrace)) endDrift(s, ev, 'air');
  if (!s.drifting) s.driftAngle = dampRate(s.driftAngle, 0, DRIFT.snapRate, dt);
  // (off the rail its slide has been handed on to the whip as it left: nothing is held over)
  if (s.mode !== 'grind') {
    s.railSlideT = 0; s.railSlideCharge = 0; s.railWashT = 0; s.railYawV = 0; s.railSteerLatch = 0;
    s.railOffset = 0; s.railLatV = 0; s.railOverhang = 0; s.railScrape = 0;
  }
  // (a hop's direction key is the hop's only while it flies: on the stone it is the slide's latch)
  if (s.mode !== 'air') { s.hopSteerLatch = 0; if (s.mode !== 'grind') s.leftRail = null; }
  updateTrick(s, inp, dt, ev);

  // suspension: one spring carries the crouch, the pop and the landing (the render reads `squash`)
  const om = PHYS.suspOmega;
  const rest = s.mode === 'ground' || s.mode === 'wall' || s.mode === 'grind' ? s.tuck * PHYS.suspCrouch
    : s.mode === 'air' ? PHYS.suspAir + (PHYS.suspCrouch - PHYS.suspAir) * 0.6 * s.tuck : 0;
  s.squashV += ((rest - s.squash) * om * om - 2 * PHYS.suspZeta * om * s.squashV) * dt;
  s.squash += s.squashV * dt;
  if (s.squash > 1.3) { s.squash = 1.3; s.squashV = Math.min(0, s.squashV); }
  if (s.squash < -0.6) { s.squash = -0.6; s.squashV = Math.max(0, s.squashV); }

  // wall bank: a spring onto the face and off it again
  const bw = s.mode === 'wall' ? WALL.bankOmegaIn : WALL.bankOmegaOut;
  s.wallBankV += (((s.mode === 'wall' ? 1 : 0) - s.wallBank) * bw * bw - 2 * WALL.bankZeta * bw * s.wallBankV) * dt;
  s.wallBank = clamp(s.wallBank + s.wallBankV * dt, -0.1, 1.15);
  if (s.mode !== 'wall') {
    s.wallFace = dampRate(s.wallFace, 0, WALL.faceOut, dt);
    s.wallYaw = dampRate(s.wallYaw, 0, 12, dt);
    if (Math.abs(s.wallBank) < 0.002 && Math.abs(s.wallBankV) < 0.02) { s.wallBank = 0; s.wallBankV = 0; }
    if (Math.abs(s.wallFace) < 1e-4) s.wallFace = 0;
  }

  whipBike(s, inp, dt);
  // a landing's yaw left over past the slip angle (a half-turn landed fakie) unwinds on the ground
  if (s.revertYaw !== 0) {
    const r = Math.abs(s.revertYaw), d = Math.max(DRIFT.unwindMin, r * DRIFT.unwindRate) * dt;
    s.revertYaw = r <= d ? 0 : s.revertYaw - Math.sign(s.revertYaw) * d;
  }

  // speed rumble through the bars and the frame (the attack stance steadies it)
  if (s.mode === 'ground' && s.speed > PHYS.rumbleFrom) {
    const k = invLerp(PHYS.rumbleFrom, PHYS.rumbleFull, s.speed) * (1 - PHYS.rumbleTuck * s.tuck);
    s.shake = Math.max(s.shake, PHYS.rumble * k);
  }

  // visual drivetrain state (deterministic, part of the snapshot)
  const TAU = Math.PI * 2;
  if (s.mode !== 'bail') s.wheelSpin = (s.wheelSpin + (s.reversing ? -1 : 1) * (s.speed / 0.35) * dt) % TAU;
  if (s.mode !== 'ground' && s.mode !== 'grind') s.pedaling = false;
  if (s.pedaling) s.pedalPhase = (s.pedalPhase + dt * (3.2 + s.speed * 0.32)) % TAU;
  // Handlebars (+ points the wheel left). The true angle is atan(wheelbase * curvature), nothing at
  // speed, so the bars also show the steer command and flick the other way as the bike tips in:
  // the counter-steer that starts every turn.
  let steerT = 0;
  if (s.mode === 'ground' && !s.drifting) {
    const show = PHYS.barShow * invLerp(4, PHYS.barShowSpeed, s.speed);
    const tip = clamp(((s.lean - prevLean) / dt) * PHYS.barCounter, -0.2, 0.2) * invLerp(5, 14, s.speed);
    steerT = clamp(-Math.atan(1.1 * s.curv) - s.steerCmd * show + tip, -PHYS.barMax, PHYS.barMax);
  }
  s.steerAngle = dampRate(s.steerAngle, steerT, 16, dt);

  // riding fast keeps a little Flow alive, but plain rolling never climbs the tiers on its own
  if (s.mode === 'ground' && s.speed > FLOW.fastSpeed && !s.braking && s.flow < FLOW.passiveCap) {
    addFlow(s, Math.min(FLOW.passiveCap - s.flow, FLOW.gain.speedPerS * invLerp(FLOW.fastSpeed, FLOW.fastSpeed + 8, s.speed) * dt), ev);
  }
  // Flow is kept by riding: with no line open on the ground, what was earned above that ebbs away
  if (s.mode === 'ground' && !s.line.open && s.flow > FLOW.passiveCap && ctx.mode !== 'endless') {
    addFlow(s, -Math.min(s.flow - FLOW.passiveCap, FLOW.idleDecayPerS * dt), ev);
  }

  // flow drains
  if (s.mode === 'ground' && !s.drifting && (s.speed < FLOW.slowSpeed || s.braking) && s.started) addFlow(s, -FLOW.drainSlowPerS * dt, ev);
  if (ctx.mode === 'endless' && s.started) {
    const minutes = s.runTime / 60;
    addFlow(s, -(FLOW.endlessDrainBase + FLOW.endlessDrainPerMin * minutes) * dt, ev);
    if (s.flow <= 0) {
      if (s.stillness === 0) ev.emit({ type: 'stillness', on: true });
      s.stillness += dt;
    }
  }
  const plain = s.mode === 'ground' && !s.manual && !s.draft && !s.drifting && s.landedT > 0.3;
  updateLine(s, dt, plain, ev);

  // shadow-lane state for render (ceiling bake)
  const hh = ctx.course.hf.heightAt(s.x, s.z);
  s.shadowed = s.y + 0.9 - hh < ctx.course.hf.ceilingAt(s.x, s.z);

  s.distance += Math.hypot(s.x - prevX, s.z - prevZ);
  const zi = ctx.course.zoneAt(s.z);
  if (zi > s.zone && ctx.mode !== 'endless') {
    s.zone = zi;
    s.splits.push(s.runTime);
    ev.emit({ type: 'zone', index: zi, name: ctx.course.zones[zi].name, split: s.runTime });
  }
}

/**
 * The air whip: the bike thrown out sideways under the rider. The right stick (pad) owns it when
 * it is thrown; otherwise the steer does, unless F has it driving a spin. It builds toward the
 * throw over PHYS.whipBuild s (held longer, it goes deeper) and comes back square at a finite
 * rate, PHYS.whipReturn s from full, on the ground too: a whip held late lands crooked. A lip
 * scrub throws it to the lean's side at once.
 */
function whipBike(s: RiderState, inp: InputFrame, dt: number) {
  let target = 0, build = 1 / PHYS.whipBuild;
  if (s.scrubT > 0) {
    s.scrubT = Math.max(0, s.scrubT - dt);
    target = Math.abs(s.lean) > 0.05 ? Math.sign(s.lean) : Math.sign(s.steerCmd) || 1;
    build = 1 / TRICK.scrubSnap;
  } else if (s.mode === 'air' && s.takeoffMode === 'grind' && !s.transferRail && (s.airT <= 0.08 || !s.popped)) {
    // Off a rail its slide is the whip from the first tick, held while the hands decide. A step
    // down off the merlons onto the wall-walk (not popped) stays as it left: square, to come down
    // along the lane.
    target = s.whip;
  } else if (s.mode === 'air' && s.airT > 0.08 && (s.popped || s.airT > PHYS.skimTime) && !s.transferRail) {
    // (a rail transfer's hop is a step across, the bike kept square to land on the coping)
    // (a spin's direction key is the spin, and stays so while it coasts: A / D still held after a
    // tapped 180 is let go must not whip the bike on past the half-turn into Sketchy)
    const spin = (inp.style && Math.abs(inp.steer) > 0.4) || s.trick.yaw !== 0 || s.trick.yawV !== 0;
    // (nor is the key that threw a hop across off the coping, until it is let go)
    target = Math.abs(inp.bikeX) > PHYS.whipStick ? inp.bikeX : spin || s.hopSteerLatch !== 0 ? 0 : inp.steer;
    target = clamp(target, -1, 1);
  }
  const out = target !== 0 && (s.whip === 0 || Math.sign(target) === Math.sign(s.whip)) && Math.abs(target) > Math.abs(s.whip);
  const prev = s.whip;
  const d = (out ? build : 1 / PHYS.whipReturn) * dt;
  s.whip = s.whip < target ? Math.min(target, s.whip + d) : Math.max(target, s.whip - d);
  s.whipV = (s.whip - prev) / dt;
}

// ---------------------------------------------------------------- ground
/** Walk the bike back with both feet down. Keep the camera and bars facing
 * the approach, including when the rear wheel brushes a pillar. */
function backUp(s: RiderState, inp: InputFrame, course: Course, dt: number) {
  const target = s.brakeHeld && inp.up < 0.1 ? 4.5 * clamp(inp.down, 0, 1) : 0;
  s.speed += clamp(target - s.speed, -22 * dt, 10 * dt);
  s.pedaling = s.braking = s.manual = s.draft = s.preloadArmed = false;
  s.lightBuffer = s.preload = s.brakeLever = s.carveCharge = s.pumpPhase = 0;
  s.steerCmd = dampRate(s.steerCmd, clamp(inp.steer, -1, 1), PHYS.steerRateLow, dt);
  s.curv = s.steerCmd / 2;
  s.heading = wrapAngle(s.heading + s.speed * s.curv * dt);
  s.lean = dampRate(s.lean, 0, PHYS.leanRate, dt);
  const fx = fwdX(s.heading), fz = fwdZ(s.heading);
  s.skidX = skid(s, treadAt(course, s.x, s.z), dt);
  s.vx = -s.speed * fx + s.skidX;
  s.vz = -s.speed * fz;
  const x = s.x + s.vx * dt, z = s.z + s.vz * dt;
  course.groundAt(x, z, s.y + 0.4, hit);
  // Stop short of backing over a drop. A deck sinking beneath the rider
  // still has to let the bike fall, so only block a step off solid ground.
  if (hit.h < s.y - 0.5 && course.groundAt(s.x, s.z, s.y + 0.4, hit2).h >= s.y - 0.5) {
    s.speed = s.vx = s.vy = s.vz = 0;
  } else {
    s.x = x; s.z = z; s.vy = (hit.h - s.y) / dt; s.y = hit.h;
    s.nx = hit.nx; s.ny = hit.ny; s.nz = hit.nz; s.stone = hit.stone;
    s.pitch = dampRate(s.pitch, Math.atan2(-s.nx * fx - s.nz * fz, s.ny), 20, dt);
  }
  if (!target && !s.speed) s.reversing = false;
}

function ground(s: RiderState, inp: InputFrame, ctx: SimContext, dt: number, heavyReleased: boolean, chargeHeld: number) {
  const ev = ctx.ev;
  const course = ctx.course;
  if (s.reversing) return backUp(s, inp, course, dt);
  let v = s.speed;

  const manual = updateManual(s, inp, dt, 0, ev);
  const tread = ctx.mode === 'park' ? treadAt(course, s.x, s.z) : undefined;
  const traction = tread?.kind === 'ice' ? tread.setting / 100 : 1;
  // (at low speed the ceiling comes down: a tight turn at a jog is steered with the bars, the bike
  // tipped in under an upright rider, not laid over)
  const leanMax = Math.min(lerp(PHYS.leanMaxSlow, PHYS.leanMaxLow, invLerp(PHYS.leanMaxSlowSpeed, PHYS.leanMaxLowSpeed, v)),
    lerp(PHYS.leanMaxLow, PHYS.leanMaxHigh, invLerp(PHYS.leanMaxLowSpeed, PHYS.leanMaxHighSpeed, v)))
    * (1 - (1 - PHYS.leanTuckScale) * s.tuck);
  // Handlebar: the stick / A-D is smoothed into a steer command (snappy slow, weightier fast). No
  // hidden assists: the only override is the soft edge of the world.
  let steer = clamp(inp.steer, -1, 1);
  const [bx0] = course.boundsX;
  if (s.x < bx0 + 25) steer = Math.max(steer, invLerp(bx0 + 25, bx0, s.x) * 0.8);
  const steerRate = lerp(PHYS.steerRateLow, PHYS.steerRateHigh, invLerp(PHYS.steerRateLowSpeed, PHYS.steerRateHighSpeed, v));
  s.steerCmd = dampRate(s.steerCmd, steer, steerRate, dt);
  // power-slide: brake + steer at speed whips the rear out; releasing the brake snaps it back for a boost
  v = driftControl(s, inp, ctx, v, leanMax, dt);

  let omega: number;
  if (s.drifting) {
    omega = driftTurn(s, inp, v, leanMax, dt) * Math.sqrt(traction);
    s.curv = omega / Math.max(v, 1);
  } else {
    // Steer asks for a curvature; the front wheel caps it at walking pace (min radius) and the tyres
    // cap it at speed (lateral grip). Lean is the result of the turn, not its cause.
    let grip = lerp(PHYS.latGripLow, PHYS.latGripHigh, invLerp(PHYS.latGripLowSpeed, PHYS.latGripHighSpeed, v))
      * (s.stone ? PHYS.gripStone : 1) * lerp(1, PHYS.gripTuck, s.tuck) * (manual ? 1 - TRICK.manualSteer : 1);
    // a berm banked into the turn holds the tyres (its slope's gravity turns the bike); off-camber lets go
    const camber = (s.nx * Math.cos(s.heading) - s.nz * Math.sin(s.heading)) / Math.max(0.3, s.ny); // + = falls away to the right
    grip = Math.max(grip * 0.55, grip + PHYS.bermGrip * G * camber * Math.sign(s.steerCmd)) * traction;
    // Small corrections between practice pieces should fit inside one lane.
    // Fade the extra steering out before reaching downhill cruising speed.
    const slow = ctx.mode === 'park' ? invLerp(16, 9, v) : 0;
    grip *= 1 + 0.45 * slow;
    const kMax = Math.min(1 / (PHYS.minRadius - 0.6 * slow), grip / Math.max(v * v, 0.01));
    s.curv = s.steerCmd * kMax;
    omega = v * s.curv;
    if (slow && v < 2.5) omega += s.steerCmd * 1.6 * (1 - v / 2.5);
    const aLat = v * omega;
    const prevLean = s.lean;
    s.lean = dampRate(s.lean, clamp(Math.atan(aLat / G), -leanMax, leanMax), PHYS.leanRate, dt);

    // carve snap: charge while near the grip limit, release on a lean reversal
    const strong = Math.abs(s.lean) > leanMax * 0.55;
    if (strong) {
      const sg = Math.sign(s.lean);
      if (s.carveSign !== 0 && sg !== s.carveSign && s.sinceLeanFlip < PHYS.carveSnapWindow && s.carveCharge > 0.15) {
        const gain = lerp(PHYS.carveSnapMin, PHYS.carveSnapMax, Math.min(1, s.carveCharge));
        v += gain;
        ev.emit({ type: 'carveSnap', gain });
        addFlow(s, FLOW.gain.carveSnap, ev);
        lineAction(s, 'carveSnap', SCORE.carveSnap, ev);
        s.carveCharge = 0;
      }
      s.carveSign = sg;
      s.sinceLeanFlip = 0;
    } else s.sinceLeanFlip += dt;
    if (Math.sign(prevLean) !== Math.sign(s.lean) && Math.abs(prevLean) > 0.01) s.sinceLeanFlip = Math.min(s.sinceLeanFlip, 0);

    // riding the grip limit at speed: the tyres hum (audio) and the carve charges
    const ratio = Math.abs(aLat) / grip;
    s.slide = ratio > 0.9 && v > 12 ? Math.max(s.slide, (ratio - 0.9) * 4) : Math.max(0, s.slide - dt * 3);
    if (ratio > 0.8 && v > 10) s.carveCharge = Math.min(1, s.carveCharge + dt / PHYS.carveSnapCharge);
    else if (!strong) s.carveCharge = Math.max(0, s.carveCharge - dt * 0.5);
  }
  s.heading = wrapAngle(s.heading - omega * dt);

  const fx = fwdX(s.heading), fz = fwdZ(s.heading);
  const slopeF = -(s.nx * fx + s.nz * fz) / Math.max(0.2, s.ny);
  const sinT = slopeF / Math.sqrt(1 + slopeF * slopeF);
  // Gravity in two parts. The hill itself (the 40 m mean grade along the line) pulls `gravRush`
  // times harder downhill: the alpine rush. The face under the wheels (steeper or shallower than
  // that mean) is what a pump works: crouched down a back-side it bites harder, standing tall into
  // the next up-face the climb costs less, and staying crouched up it costs more.
  const sinM = s.meanSlope / Math.sqrt(1 + s.meanSlope * s.meanSlope);
  let aHill = -G * sinM;
  if (aHill > 0) aHill *= PHYS.gravRush * (s.drifting ? DRIFT.gravAssist : 1);
  const aRaw = -G * (sinT - sinM); // + on a back-side, - on an up-face
  let aFace = aRaw;
  // Carving crouched up a ramp's deck or into a lip is the scrub's set-up, not a pump done wrong:
  // the climb costs what it costs standing (no crouch penalty), so Shift + A / D can be held all the
  // way up and the lip scrubs instead of the face eating the speed.
  // (a kicker's deck is never a roller to pump: crouched up it is the attack stance, carving or not)
  const carving = Math.abs(s.steerCmd) > TRICK.scrubSetupSteer || Math.abs(s.lean) > TRICK.scrubLean;
  const scrubSetup = s.lastRamp === 0 || (carving && s.apexIn < TRICK.scrubSetupApex);
  if (aFace > 0) aFace *= 1 + PHYS.pumpDown * s.tuck;
  else aFace *= s.heavyReleaseT < PHYS.pumpReleaseTime ? PHYS.pumpReleaseBonus : scrubSetup ? 1 : 1 + PHYS.pumpUpPenalty * s.tuck;
  const aSlope = aHill + aFace;
  const face = PHYS.pumpFace * G; // a face worth pumping, as an acceleration

  // pump rhythm ticks: a tucked back-side then an untucked climb counts as one pumped roller
  if (aRaw > face && s.tuck > 0.6) s.pumpPhase = Math.min(1, s.pumpPhase + dt * 2.5);
  if (aRaw < -face) {
    if (s.pumpPhase > 0.4 && s.tuck < 0.4) {
      s.pumpStreak++;
      v += PHYS.pumpKick;
      s.squashV -= 3;
      ev.emit({ type: 'pump', good: true, streak: s.pumpStreak });
      addFlow(s, FLOW.gain.pump, ev);
      if (s.pumpStreak % 3 === 0) {
        ev.emit({ type: 'rhythm' });
        addFlow(s, FLOW.gain.rhythm, ev);
        lineAction(s, 'rhythm', 60, ev);
      }
      s.pumpPhase = 0;
    } else if (s.tuck > 0.6 && s.pumpPhase < 0.2) {
      s.pumpPhase = -1;
    }
  }
  if (s.pumpPhase < 0 && aRaw > face) { s.pumpStreak = 0; s.pumpPhase = 0; }

  // a drift holds the brake but is not braking: it scrubs gently and never drains Flow
  const brake = clamp(inp.down, 0, 1);
  s.braking = brake > 0.3 && !s.drifting;
  s.brakeLever = brake;
  // Pedalling is the player's alone (W / Up): a constant-torque launch, then power-limited, spinning
  // out past pedalCeil. Nothing pushes the bike when nothing is held.
  const pedal = clamp(inp.up, 0, 1);
  const spin = clamp((PHYS.pedalCeil - v) / PHYS.pedalFade, 0, 1);
  // (the legs keep turning for as long as W is held, spun out or not: past pedalCeil the stroke
  // adds nothing, `spin` is 0, but a rider who is asked to pedal is seen and heard to, ever faster
  // with the bike. `pedaling` only feeds the cranks, the rig and the drivetrain's sound.)
  // In practice the rider can pedal a wheelie. Holding the button from the
  // start used to raise and drop the wheel on every crossing of 6 m/s.
  s.pedaling = pedal > 0.1 && !s.braking && !s.drifting && (!manual || ctx.mode === 'park') && s.tuck < 0.5;
  const aPedal = s.pedaling ? pedal * Math.min(PHYS.pedalLaunch, PHYS.pedalPower / Math.max(v, 1)) * spin * (manual ? 0.7 : 1) : 0;
  // standing tall into an up-face is part of the pump, not sitting up into the wind: the stance's
  // aero holds through the release
  const aero = Math.max(s.tuck, 1 - s.heavyReleaseT / PHYS.pumpReleaseTime);
  let ca = s.braking ? PHYS.dragBrake : lerp(PHYS.dragUpright, PHYS.dragTuck, aero) * flowDraft(s);
  if (manual) ca *= 1 + TRICK.manualDrag;
  if (s.draft) ca *= 1 - WALL.draftDrag;
  ca *= 1 - 0.6 * ctx.slip;
  // stopped with no pedal, the rider has a foot down: only a real hill rolls the bike off
  const foot = v < PHYS.footSpeed && pedal < 0.1 && !s.drifting;
  let aDrag = (foot ? PHYS.footDown : PHYS.dragConst) + ca * v * v;
  const cap = speedCap(s);
  if (v > cap) aDrag += PHYS.softCapDrag * (v - cap) * (v - cap);
  const aBrake = s.braking ? PHYS.brakeDecel * brake * traction : 0;
  const aBoost = s.boostT > 0 ? GATES.boost / GATES.boostTime : 0;
  const aScrub = s.drifting ? DRIFT.scrub * (DRIFT.scrubFloor + Math.sin(Math.abs(s.driftAngle))) : 0;
  // resistances only ever stop the bike; they never push it backwards
  v = Math.max(0, v + (aSlope + aPedal + aBoost - aDrag - aBrake - aScrub) * dt);
  s.speed = v;

  // move along the surface
  const inv = 1 / Math.sqrt(1 + slopeF * slopeF);
  s.vx = v * fx * inv; s.vy = v * slopeF * inv; s.vz = v * fz * inv;
  if (tread || s.skidX) {
    s.skidX = skid(s, tread, dt);
    s.vx += s.skidX;
    s.vy -= s.skidX * s.nx / Math.max(0.2, s.ny);
  }
  const nx = s.x + s.vx * dt, nz = s.z + s.vz * dt;
  course.groundAt(nx, nz, s.y + 0.4, hit);
  s.x = nx; s.z = nz;
  // Take-off test on smoothed curvature (the triangle mesh has kinks at every edge).
  const h0 = hit.h;
  const ha = course.groundAt(nx + fx * 1.5, nz + fz * 1.5, s.y + 1, hit2).h;
  const hb = course.groundAt(nx - fx * 1.5, nz - fz * 1.5, s.y + 1, hit2).h;
  const kappa = ((ha - h0) - (h0 - hb)) / (1.5 * 1.5);
  const dropAway = h0 < s.y - 0.6;
  // the attack stance pushes the bike into the hill: crouched, it stays planted where an upright rider floats
  // A crest lookahead that extends off a tilting board would launch and immediately
  // re-land the bike on the same plank. Let dropAway detect the actual edge.
  const crest = !hit.deck?.moving && v > 5 && -kappa * v * v > G * lerp(PHYS.liftOff, PHYS.liftOffTuck, s.tuck)
    && slopeF > (ha - h0) / 1.5 + 0.02;
  if (dropAway || (crest && !soaks(s, course, nx, nz))) {
    s.y = s.y + s.vy * dt - 0.5 * G * dt * dt;
    takeOff(s, ctx, false);
    // Space pressed on the very tick the tyres leave (the last metre before a lip skips like
    // this) is still a hop: it arms here and the coyote window pops it on the release
    if (inp.lightPressed) { s.preloadArmed = true; s.preload = 0; }
  } else {
    // legs and fork follow a ripple down its far side instead of leaving the ground
    if (crest) s.squashV -= PHYS.soakExtend * dt;
    s.y = h0;
    s.nx = hit.nx; s.ny = hit.ny; s.nz = hit.nz; s.stone = hit.stone;
    // Follow the angle painted on a wall ramp as the front tyre rolls up
    // it. Steering away cuts the assist, and it ends at the lip.
    if (ctx.mode === 'park' && hit.deck?.wallRide && !s.drifting && !s.braking && steer >= 0 &&
        Math.abs(wrapAngle(s.heading - hit.deck.rotY)) < 0.65) {
      s.heading = dampAngle(s.heading, hit.deck.rotY, 9, dt);
    }
    if (hit.deck && hit.deck.kind === 'ramp') s.lastRamp = 0; else s.lastRamp += dt;
  }
  if (s.mode !== 'ground') return;
  if (s.softLand && s.landedT > 0.3) s.softLand = false;
  s.pitch = dampRate(s.pitch, Math.atan(slopeF) + (manual ? TRICK.manualPitch : 0), 20, dt);
  if (s.drifting) {
    // charge builds faster the deeper the slide; a clean slide keeps the line alive and feeds Flow
    s.driftT += dt;
    s.driftCharge = Math.min(DRIFT.chargeCap, s.driftCharge + (dt / DRIFT.chargeTime) * (Math.abs(s.driftAngle) / DRIFT.angleBase));
    lineTick(s, 'drift', SCORE.driftPerS * Math.max(0.5, v / 18), dt);
    addFlow(s, FLOW.gain.driftPerS * dt, ev);
    s.shake = Math.max(s.shake, 0.06 + 0.1 * Math.min(1, Math.abs(s.driftAngle) / DRIFT.angleMax));
  }
  s.coyote = ctx.mode === 'park' ? practiceGrace : PHYS.coyote;

  // crest detection: slope relative to the 40 m mean grade, plus a short look-ahead for the apex
  const meanK = Math.min(1, (v * dt) / PHYS.meanGradeTau);
  s.meanSlope += (slopeF - s.meanSlope) * meanK;
  const rel = slopeF - s.meanSlope;
  if (s.relSlopePrev > 0.004 && rel <= 0) s.sinceApex = 0; else s.sinceApex += dt;
  s.relSlopePrev = rel;
  s.apexIn = Infinity;
  if (v > 3) {
    let prevRel = rel, prevH = s.y;
    for (let k = 1; k <= 16; k++) {
      const d = v * k * 0.012;
      const hx = s.x + fx * d, hz = s.z + fz * d;
      course.groundAt(hx, hz, s.y + 1 + d * 0.5, hit2);
      const segSlope = (hit2.h - prevH) / (v * 0.012);
      const r2 = segSlope - s.meanSlope;
      if (prevRel > 0.004 && r2 <= 0) { s.apexIn = k * 0.012; break; }
      // lip of a ramp / kicker: surface vanishes ahead
      if (hit2.h < prevH - 0.5) { s.apexIn = k * 0.012; break; }
      prevRel = r2; prevH = hit2.h;
    }
  }

  // wall draft
  s.draft = course.wallAt(s.z) && s.x > course.wallX(s.z) - WALL.draftDist && v > 14;
  if (s.draft) lineTick(s, 'draft', SCORE.draftPerS, dt);

  // bell
  if (inp.stylePressed && !inp.trick) {
    s.bellT = 0;
    ev.emit({ type: 'bell' });
  }

  // Jumps. Space is a bunny hop that pops on release: a quick tap is a plain hop, holding it
  // compresses the fork (preload) and the release pops higher. A Shift crouch is a preload too, so
  // Space while crouched pops at once. Mid-slide, Space is an instant drift-hop.
  const nearApex = Math.min(s.apexIn, s.sinceApex) <= PHYS.crestWindow;
  const shiftCharge = inp.heavy > 0.5 && chargeHeld >= PHYS.chargeMinHold ? Math.min(1, chargeHeld / PHYS.chargeTime) : 0;
  if (inp.lightPressed) { s.preloadArmed = true; s.preload = 0; }
  // Space pressed just before touchdown and still held: the preload starts on landing
  else if (!s.preloadArmed && inp.light && s.lightBuffer > 0) { s.preloadArmed = true; s.preload = 0; }
  if (s.preloadArmed && inp.light) s.preload += dt;
  const released = s.preloadArmed && !inp.light;
  if (s.lightBuffer > 0 && s.started && s.drifting) {
    driftHop(s, ctx, shiftCharge);
  } else if (inp.lightPressed && s.started && shiftCharge > 0) {
    hop(s, ctx, 'light', shiftCharge);
  } else if (released && s.started) {
    hop(s, ctx, 'light', preloadCharge(s.preload));
  } else if (!s.preloadArmed && s.lightBuffer > 0 && s.started) {
    // tapped in the air just before touchdown: hop straight off the landing
    hop(s, ctx, 'light', 0);
  } else if (heavyReleased && chargeHeld >= PHYS.chargeMinHold && nearApex) {
    hop(s, ctx, 'release', Math.max(0.6, Math.min(1, chargeHeld / PHYS.chargeTime)));
  }

  // record safe ground for respawns
  if (s.landedT > 0.5 && Math.floor(s.t * 4) !== Math.floor((s.t - dt) * 4) && !hit.deck) {
    s.safe.push({ x: s.x, y: s.y, z: s.z, heading: s.heading, speed: s.speed });
    if (s.safe.length > 60) s.safe.shift();
  }
}

/** Preload (0..1) from how long Space was held compressed; a tap earns none. */
const preloadCharge = (held: number) => clamp((held - PHYS.tapTime) / PHYS.chargeTime, 0, 1);

/**
 * A crest the legs and fork can follow: the arc the bike would fly from (x, z) stays within
 * PHYS.soakHeight of the ground and is back on it inside PHYS.soakTime. Kicker lips always launch.
 */
function soaks(s: RiderState, course: Course, x: number, z: number): boolean {
  if (s.lastRamp < 0.15) return false;
  const steps = 5;
  for (let k = 1; k <= steps; k++) {
    const t = (PHYS.soakTime * k) / steps;
    const y = s.y + s.vy * t - 0.5 * PHYS.gravFall * t * t;
    const clear = y - course.groundAt(x + s.vx * t, z + s.vz * t, y + 1, hit2).h;
    if (clear > PHYS.soakHeight) return false;
    if (clear <= 0) return true;
  }
  return false;
}

/**
 * Off a ramp face that is already throwing the bike upward (`vy0`, m/s), a pop adds a share of that
 * throw instead of a second full launch: a full preload at a lip (up to ~13 m/s with the crest
 * bonus) on top of the ramp's own launch nearly doubled the air and carried popped riders past
 * every landing. Below `PHYS.rampPopVy[0]` (flat ground, rollers, crests) the pop is untouched; by
 * `rampPopVy[1]` the added rise is held to `rampPopMin + rampPopGain * vy0`.
 */
function capRampPop(vy0: number, vy: number) {
  const [lo, hi] = PHYS.rampPopVy;
  const t = clamp((vy0 - lo) / (hi - lo), 0, 1);
  const k = t * t * (3 - 2 * t);
  const add = vy - vy0;
  if (k <= 0 || add <= 0) return vy;
  const capped = Math.min(add, PHYS.rampPopMin + PHYS.rampPopGain * vy0);
  return vy0 + add + (capped - add) * k;
}

/** Pop off the ground. `charge` 0..1 is the preload (Space hold or Shift crouch). */
function hop(s: RiderState, ctx: SimContext, kind: 'light' | 'release', charge: number) {
  const ev = ctx.ev;
  const timing = Math.min(s.apexIn, s.sinceApex);
  s.crest = timing <= PHYS.crestPerfect ? 'perfect' : timing <= PHYS.crestWindow ? 'pop' : 'none';
  s.preloadArmed = false;
  s.preload = 0;
  const vy0 = s.vy;
  let imp = kind === 'light' ? PHYS.hopSpeed + PHYS.chargeMax * charge : PHYS.releasePop * charge;
  // off a kicker's lip the ramp throws the bike as well
  if (s.lastRamp < 0.15) imp += PHYS.lipPop;
  // Carving at the rampart, the hop goes up the wall: the meadow lies below the wall's foot, so it
  // pops whatever it takes to clear the plinth.
  const course = ctx.course;
  const wxHop = course.wallX(s.z);
  const wsHop = course.wallSlope(s.z);
  const invHop = wsHop === 0 ? 1 : 1 / Math.hypot(1, wsHop);
  const vInHop = s.vx * invHop - s.vz * wsHop * invHop;
  // (on the sediment bank the rider can stand a little behind the wall line, against the battered plinth)
  const wallHop = kind === 'light' && (s.steerCmd > 0.25 || vInHop > 2.5) && s.speed >= WALL.entrySpeed && (wxHop - s.x) * invHop < WALL.hopReach && (s.x - wxHop) * invHop < 0.9
    && course.wallAt(s.z) && course.wallAt(s.z - 6);
  if (wallHop) {
    const rise = course.wallBase(s.z) + WALL.entryMin + WALL.hopClear - s.y;
    imp = Math.min(WALL.hopUpMax, Math.max(imp, Math.sqrt(2 * PHYS.gravRise * Math.max(0.2, rise))));
  }
  let fwd = 1;
  if (s.crest !== 'none') {
    imp *= PHYS.crestMul;
    fwd += PHYS.crestFwd + (s.crest === 'perfect' ? PHYS.crestPerfectFwd : 0);
  }
  const dx = PHYS.hopNormalMix * s.nx, dy = PHYS.hopNormalMix * s.ny + (1 - PHYS.hopNormalMix), dz = PHYS.hopNormalMix * s.nz;
  const l = Math.hypot(dx, dy, dz);
  s.vx = s.vx * fwd + (dx / l) * imp;
  s.vy = s.vy * fwd + (dy / l) * imp;
  s.vz = s.vz * fwd + (dz / l) * imp;
  if (!wallHop) s.vy = capRampPop(vy0, s.vy);
  s.speed *= fwd;
  if (wallHop) { s.vx += WALL.hopIn; s.wallSeek = WALL.seekTime; }
  s.lightBuffer = 0;
  s.squashV -= PHYS.suspPop * (0.6 + 0.4 * charge);
  takeOff(s, ctx, true);
  ev.emit({ type: 'pop', crest: s.crest, speed: s.speed });
  if (s.crest !== 'none') {
    addFlow(s, s.crest === 'perfect' ? FLOW.gain.perfect : FLOW.gain.crestPop, ev);
    lineAction(s, s.crest === 'perfect' ? 'perfect' : 'crestPop', s.crest === 'perfect' ? SCORE.perfect : SCORE.crestPop, ev);
    ev.emit({ type: 'callout', text: s.crest === 'perfect' ? 'PERFECT POP' : 'CREST POP' });
  }
}

// ---------------------------------------------------------------- power-slide
/**
 * Drift entry and exit for this tick. Entry: brake + steer while grounded at speed (or already
 * carving hard). Steer is free once sliding (a keyboard's A/D is always full into or full counter).
 * Exit: releasing the brake snaps the rear back into grip, with a whip boost once the slide was
 * committed; stalling below DRIFT.exitSpeed just ends it. Returns the speed after any release boost.
 */
function driftControl(s: RiderState, inp: InputFrame, ctx: SimContext, v: number, leanMax: number, dt: number): number {
  const ev = ctx.ev;
  const steer = clamp(inp.steer, -1, 1);
  if (!s.drifting) {
    if (s.manual || !s.started || s.landedT < DRIFT.landedMin || (ctx.mode === 'park' && v < 10)) return v;
    if (inp.down < DRIFT.brakeIn || Math.abs(steer) < DRIFT.steerIn) return v;
    const carving = Math.abs(s.lean) > leanMax * 0.55 && Math.sign(s.lean) === Math.sign(steer);
    if (v < DRIFT.minSpeed && !(carving && v >= DRIFT.carveSpeed)) return v;
    s.drifting = true;
    s.driftDir = steer > 0 ? 1 : -1;
    s.driftT = 0;
    s.driftCharge = 0;
    s.carveCharge = 0;
    ev.emit({ type: 'driftStart', dir: s.driftDir });
    return v;
  }
  // the soft course bounds: never slide out of the world
  const offCourse = s.x < ctx.course.boundsX[0] + 25 && s.driftDir < 0;
  if (v < DRIFT.exitSpeed) { endDrift(s, ev, 'slow'); return v; }
  // landed crooked or fakie: the slide holds for its grace without the brake. Caught with the brake
  // it is a full slide from here; still let go when the grace runs out, the rear swings back in.
  if (s.revertT > 0 && !offCourse) {
    if (inp.down >= DRIFT.brakeIn) { s.revertT = 0; return v; }
    s.revertT = Math.max(0, s.revertT - dt);
    if (s.revertT === 0) endDrift(s, ev, 'revert');
    return v;
  }
  if (inp.down < DRIFT.brakeOut || offCourse) return v + releaseDrift(s, ev, 'short');
  return v;
}

/**
 * Arc and slip angle while sliding. Steering into the drift deepens the slip angle and tightens the
 * arc; counter-steering flattens it into a wide, fast sweep. Returns the turn rate (rad/s, + = right).
 */
function driftTurn(s: RiderState, inp: InputFrame, v: number, leanMax: number, dt: number): number {
  const into = clamp(inp.steer, -1, 1) * s.driftDir; // +1 into the slide, -1 full counter-steer
  const mag = into >= 0 ? lerp(DRIFT.angleBase, DRIFT.angleMax, into) : lerp(DRIFT.angleBase, DRIFT.angleMin, -into);
  // (a landed slide in its grace, brake not held: the rear is already swinging back into line)
  const grace = s.revertT > 0;
  s.driftAngle = grace ? dampRate(s.driftAngle, 0, DRIFT.revertRate, dt) : dampRate(s.driftAngle, s.driftDir * mag, DRIFT.angleRate, dt);
  const depth = invLerp(DRIFT.angleMin, DRIFT.angleMax, Math.abs(s.driftAngle));
  s.lean = dampRate(s.lean, s.driftDir * leanMax * lerp(DRIFT.leanWide, DRIFT.leanTight, depth), PHYS.leanRate, dt);
  s.slide = Math.max(s.slide, 0.3 + 0.7 * depth);
  const rate = Math.min(lerp(DRIFT.turnWide, DRIFT.turnTight, depth), DRIFT.latMax / Math.max(v, 4)) * (grace ? DRIFT.revertTurn : 1);
  return s.driftDir * rate;
}

/**
 * Snap back into grip. A committed slide pays out a whip boost scaled by its charge (two tiers);
 * anything shorter just ends with `fallback`. Returns the speed gained.
 */
function releaseDrift(s: RiderState, ev: EventBus, fallback: 'short' | 'hop'): number {
  const committed = s.driftT >= DRIFT.commitT && s.driftCharge >= DRIFT.commitCharge;
  if (!committed) { endDrift(s, ev, fallback); return 0; }
  const charge = s.driftCharge;
  const tier = s.driftT >= DRIFT.superT ? 'super' : 'boost';
  const gain = lerp(DRIFT.boostMin, DRIFT.boostMax, Math.min(1, charge / DRIFT.boostFullCharge));
  s.drifting = false;
  s.revertT = 0;
  s.driftCharge = 0;
  s.carveCharge = 0;
  s.driftBoostT = DRIFT.boostShow;
  addFlow(s, tier === 'super' ? FLOW.gain.superWhip : FLOW.gain.driftBoost, ev);
  lineAction(s, tier === 'super' ? 'superWhip' : 'driftBoost', tier === 'super' ? SCORE.superWhip : SCORE.driftBoost, ev);
  ev.emit({ type: 'driftBoost', gain, charge, tier, stone: s.stone });
  return gain;
}

/** End a slide without a payout. */
function endDrift(s: RiderState, ev: EventBus, reason: 'short' | 'slow' | 'air' | 'hop' | 'revert') {
  if (!s.drifting) return;
  s.drifting = false;
  s.revertT = 0;
  s.driftCharge = 0;
  s.carveCharge = 0;
  ev.emit({ type: 'driftEnd', reason });
}

/**
 * Space mid-slide: pop out of the drift with a lateral whip toward the inside of the turn (onto a
 * kicker or a rail). A committed slide still pays its boost, carried into the air along the line.
 */
function driftHop(s: RiderState, ctx: SimContext, charge: number) {
  const ev = ctx.ev;
  const dir = s.driftDir;
  const gain = releaseDrift(s, ev, 'hop');
  if (gain > 0) {
    const k = (s.speed + gain) / Math.max(s.speed, 1);
    s.vx *= k; s.vz *= k;
    s.speed += gain;
  }
  hop(s, ctx, 'light', charge);
  // right of travel is (-vz, vx) / |v|; the whip throws toward the inside of the turn
  const hs = Math.hypot(s.vx, s.vz) || 1;
  const rx = -s.vz / hs, rz = s.vx / hs;
  s.vx += rx * dir * DRIFT.hopLateral; s.vz += rz * dir * DRIFT.hopLateral;
  s.vy += DRIFT.hopUp;
  s.entrySpeed = Math.hypot(s.vx, s.vz);
  lineAction(s, 'driftHop', SCORE.driftHop, ev);
  ev.emit({ type: 'driftHop', dir });
}

function takeOff(s: RiderState, ctx: SimContext, popped: boolean) {
  s.skidX = 0;
  // rolled off a kicker's lip unpopped: the ramp still springs the bike up a little
  if (!popped && s.lastRamp < 0.15) s.vy += PHYS.lipLift;
  // the carve the bike leaves the ground in winds up a spin thrown the same way (+ = turning right)
  s.lipWindUp = clamp(0.5 * (s.speed * s.curv) / TRICK.windUpOmega + 0.5 * s.lean / TRICK.windUpLean, -1, 1);
  s.scrubbed = false;
  s.scrubT = 0;
  s.scrubOwed = false;
  // Lip scrub: crouched and carving over a lip without popping it, the rider lays the bike flat and
  // keeps it low. Part of the throw is held down and turned along the line instead. Held low, the
  // tyres can skim straight back onto a kicker's still-rising deck and leave it again a tick later:
  // that is the same scrub carried on to the lip (kept low again, its speed not paid twice).
  if (!popped && s.tuck > TRICK.scrubTuck && (Math.abs(s.lean) > TRICK.scrubLean || Math.abs(s.steerCmd) > TRICK.scrubSteer) && s.vy > TRICK.scrubVy) {
    const carried = s.t - s.scrubAt < TRICK.scrubCarry;
    s.scrubAt = s.t;
    const shaved = s.vy * TRICK.scrubShave;
    s.vy -= shaved;
    const hs = Math.hypot(s.vx, s.vz);
    const add = carried ? 0 : clamp(shaved * TRICK.scrubFwd, TRICK.scrubFwdMin, TRICK.scrubFwdMax);
    if (hs > 1 && add > 0) { const k = (hs + add) / hs; s.vx *= k; s.vz *= k; s.speed = hs + add; }
    s.scrubbed = true;
    s.scrubT = TRICK.scrubHold;
    // (paid once the flight is more than a skim: one that touches straight back down is the same lip)
    s.scrubOwed = true;
  }
  s.mode = 'air';
  s.airT = 0;
  s.popped = popped;
  // (a hop of the rider's own is no longer the drop off a rail)
  if (popped) s.softLand = false;
  s.entrySpeed = Math.hypot(s.vx, s.vz);
  s.takeoffX = s.x; s.takeoffZ = s.z; s.takeoffMode = 'ground';
  s.wallFromRamp = s.lastRamp < 0.3 ? 0 : 9;
  s.predLand.valid = false;
  s.manual = false;
}

function payScrub(s: RiderState, ev: EventBus) {
  s.scrubOwed = false;
  addFlow(s, FLOW.gain.scrub, ev);
  lineAction(s, 'scrub', SCORE.scrub, ev);
  ev.emit({ type: 'callout', text: 'SCRUB' });
}

// ---------------------------------------------------------------- air
function air(s: RiderState, inp: InputFrame, ctx: SimContext, dt: number) {
  const ev = ctx.ev;
  const course = ctx.course;
  s.airT += dt;
  s.wallFromRamp += dt;
  // coyote: a late Light press still counts as a ground hop
  // (a preload released just after rolling off a lip pops too)
  const lateRelease = s.preloadArmed && !inp.light;
  const grace = ctx.mode === 'park' ? practiceGrace : PHYS.coyote;
  if (!s.popped && s.coyote > 0 && (inp.lightPressed || lateRelease) && s.airT < grace) {
    const vy0 = Math.max(s.vy, 0);
    s.vy = capRampPop(vy0, vy0 + (PHYS.hopSpeed + (lateRelease ? PHYS.chargeMax * preloadCharge(s.preload) : 0)) * 0.9);
    s.preloadArmed = false;
    s.popped = true;
    s.lightBuffer = 0;
    ev.emit({ type: 'pop', crest: 'none', speed: s.speed });
  }
  s.coyote = Math.max(0, s.coyote - dt);
  if (s.airT >= grace) s.preloadArmed = false;
  // Tyre tap: Space with the tyres just over a stone's top knocks the bike back up off it. Over open
  // meadow it does nothing here (the buffer waits for the landing's hop, as ever).
  if (s.lightBuffer > 0 && s.airT > 0.02) tyreTap(s, ctx);
  const spin = inp.style && !s.styleLatch;
  // The A / D that threw a hop across off the coping is the hop's: it is air steer again once let go.
  let steerIn = inp.steer;
  if (s.hopSteerLatch !== 0) {
    if (Math.abs(steerIn) < 0.3 || Math.sign(steerIn) !== s.hopSteerLatch) s.hopSteerLatch = 0;
    else steerIn = 0;
  }

  // Flight is ballistic. Space does nothing up here: there is no glide, no float and no updraft
  // lift, so the arc is the same whether it is held or not. Gravity is only ever traded upward, by
  // the Shift dive.
  s.gliding = false;
  s.diving = inp.heavy > 0.5;
  const skim = !s.popped && s.airT < PHYS.skimTime;
  let hs = Math.hypot(s.vx, s.vz);
  s.vy -= (s.diving ? PHYS.gravDive : s.vy > 0 ? PHYS.gravRise : PHYS.gravFall) * dt;
  // air control. Skimming a crest (short, unpopped) the tyres still brush the grass and the carve
  // carries on; a spin's direction key is the spin, not the line. A step down off the merlons onto
  // the wall-walk (off a rail, not popped) is aimed at the lane past the turrets: it flies as aimed.
  if (hs > 0.5 && !(s.takeoffMode === 'grind' && !s.popped)) {
    const rx = -s.vz / hs, rz = s.vx / hs; // right vector of travel... (rotate fwd by -90 deg)
    const a = (skim ? PHYS.skimSteer : PHYS.airSteer) * (spin && (rotating(s.trick) || Math.abs(inp.steer) > 0.4) ? 0 : steerIn);
    s.vx += rx * a * dt; s.vz += rz * a * dt;
  }
  if (s.scrubOwed && s.airT >= PHYS.groundStickMinAir) payScrub(s, ev);
  if (s.airT > 0.15) lineTick(s, 'air', SCORE.airPerS, dt);
  hs = Math.hypot(s.vx, s.vz);
  // the air is not free: drag, and the same soft cap as on the ground, so a hill cannot be hopped faster than ridden
  if (hs > 1) {
    const over = hs - speedCap(s);
    const a = PHYS.dragUpright * PHYS.airDrag * flowDraft(s) * hs * hs + (over > 0 ? PHYS.softCapDrag * over * over : 0);
    const k = Math.max(0, 1 - (a * dt) / hs);
    s.vx *= k; s.vz *= k; hs *= k;
  }
  if (hs > 0.5) s.heading = Math.atan2(-s.vx, -s.vz);
  s.speed = hs;
  // a skim keeps the lean it left the ground with
  if (!skim) s.lean = dampRate(s.lean, steerIn * 0.25, 6, dt);

  // trick input
  trickInput(s, inp);

  // prediction + landing assist + pitch
  predictArc(course, s.x, s.y, s.z, s.vx, s.vy, s.vz, s.diving, false, ctx.pred);
  const p = ctx.pred;
  s.predLand.valid = p.valid; s.predLand.t = p.t; s.predLand.x = p.x; s.predLand.y = p.y; s.predLand.z = p.z;
  s.predLand.nx = p.nx; s.predLand.ny = p.ny; s.predLand.nz = p.nz;
  // Lean: W pushes the nose down, S pulls it up, about the flight path. Match the landing yourself.
  let leanIn = clamp(inp.pitch, -1, 1);
  // Pedaling again while a practice flip is unwinding should behave like
  // holding the pedal at takeoff, not pitch the front wheel into the floor.
  if (ctx.mode === 'park' && s.trick.pitchV && inp.up > 0.5 && leanIn < -0.3) s.pitchLatch = -1;
  if (s.pitchLatch !== 0) {
    if (Math.abs(leanIn) > 0.3 && Math.sign(leanIn) === s.pitchLatch) leanIn = 0; else s.pitchLatch = 0;
  }
  if (spin || s.trick.pitchV !== 0) leanIn = 0; // F + W / S is the flip
  s.trimPitch = dampRate(s.trimPitch, leanIn * PHYS.airTrim, PHYS.airTrimRate, dt);
  let targetPitch = Math.atan2(s.vy, Math.max(hs, 1)) * PHYS.airFollow + s.trimPitch;
  if (p.valid && p.t < LANDING.assistLead) {
    const fx = fwdX(s.heading), fz = fwdZ(s.heading);
    const surf = Math.atan(-(p.nx * fx + p.nz * fz) / Math.max(0.2, p.ny));
    const k = LANDING.assistAmount * (1 - p.t / LANDING.assistLead);
    targetPitch = lerp(targetPitch, surf + s.trimPitch * 0.5, k);
  }
  s.pitch = dampRate(s.pitch, targetPitch, PHYS.airPitchRate, dt);

  // onto a coping where this tick's flight meets its top (S held refuses it)
  if (inp.down < 0.3 && s.railLock <= 0 && stoneContact(s, ctx, inp, dt)) return;

  // move
  s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;

  // wall-ride entry
  if (tryWall(s, ctx)) return;

  // landing
  course.groundAt(s.x, s.z, s.y + 0.3, hit);
  if (s.y <= hit.h) {
    s.y = hit.h;
    land(s, ctx, hit, inp);
  }
}

/**
 * Onto a coping where the flight actually meets it: this tick's path swept through the top of every
 * rail near the rider, each chord its own plane (the stone's slope along it, level across it). The
 * tyres take the stone only coming down onto it relative to that slope, so a hop never takes the
 * rail it is rising off, and lands on it again coming back down. A touchdown up to
 * GRIND.touchdownMargin past either edge lands on the edge; anywhere across the top it stays where
 * it is (no pull to the middle), with a little of its sideways speed. True if it latched (or bailed
 * onto the stone).
 */
function stoneContact(s: RiderState, ctx: SimContext, inp: InputFrame, dt: number): boolean {
  const course = ctx.course;
  const hs = Math.hypot(s.vx, s.vz);
  if (hs < 0.5) return false;
  const travel = hs * dt;
  let first = Infinity, best: Rail | null = null, bestS = 0, lat = 0, latV = 0, along = 1;
  for (const rail of course.railsNear(s.z)) {
    // (down off the merlons onto the wall-walk: the parapet just left is not taken again from the paving)
    if (rail.merlon && s.crownT < 1.2) continue;
    const margin = ctx.mode === 'park' && !rail.merlon ? 0.34 : GRIND.touchdownMargin;
    const reach = rail.halfWidth + margin + travel;
    if (s.x < rail.minX - reach || s.x > rail.maxX + reach || s.z < rail.minZ - reach || s.z > rail.maxZ + reach || s.y > rail.maxY + 4) continue;
    const p = rail.pts;
    for (let i = 0; i + 5 < p.length; i += 3) {
      const ax = p[i], ay = p[i + 1], az = p[i + 2];
      const dx = p[i + 3] - ax, dy = p[i + 4] - ay, dz = p[i + 5] - az;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      // u along the chord, its right (-uz, ux); k the stone's rise per horizontal metre
      const ux = dx / len, uz = dz / len, k = dy / len;
      const d0 = (s.x - ax) * ux + (s.z - az) * uz;
      if (d0 < -reach || d0 > len + reach) continue;
      const va = s.vx * ux + s.vz * uz;
      const height = s.y - (ay + d0 * k);
      if (rail === s.leftRail) {
        // (the rail just left: only once the tyres have risen clear of it, coming back down)
        if (d0 < 0 || d0 > len || height < GRIND.separation) continue;
        s.leftRail = null;
      }
      // how fast the tyres close on the stone's own plane (a hop rising off it is never closing)
      const closing = va * k - s.vy;
      // (a hair under the top counts: off a ramp's lip the crossing can fall between two ticks)
      if (closing <= 0 || height < -GRIND.contactSink || height > closing * dt) continue;
      const tc = Math.max(0, height / closing);
      if (tc >= first) continue;
      const d = d0 + va * tc;
      if (d < 0 || d > len) continue;
      const vl = -s.vx * uz + s.vz * ux;
      const l = -(s.x - ax) * uz + (s.z - az) * ux + vl * tc;
      if (Math.abs(l) > rail.halfWidth + margin) continue;
      first = tc; best = rail; lat = l; latV = vl; along = va;
      bestS = rail.cum[i / 3] + (d / len) * Math.hypot(len, dy);
    }
  }
  if (!best) return false;
  const ang = Math.acos(clamp(Math.abs(along) / hs, 0, 1));
  if (ang > GRIND.maxAngle) return false;
  course.railPoint(best, bestS, rh);
  const dir = along >= 0 ? 1 : -1;
  // Leave one tyre's width on the landing side for the residual sideways
  // speed to bleed off. There is no centering force after contact.
  const practice = ctx.mode === 'park' && !best.merlon;
  const edge = best.halfWidth - (practice ? 0.16 : 0);
  latch(s, ctx, rh, ang, inp, clamp(lat * dir, -edge, edge), (practice ? clamp(latV, -9, 9) : latV) * dir);
  return true;
}

/** The front tyre on the coping (`rh`, the rail at the rider) at `railOffset` across it, moving along it and across it. */
function onStone(s: RiderState) {
  const dir = s.railDir, hl = Math.hypot(rh.tx, rh.tz) || 1;
  // right of travel is (-tz, tx)
  const rx = (-rh.tz * dir) / hl, rz = (rh.tx * dir) / hl;
  s.x = rh.px + rx * s.railOffset; s.y = rh.py; s.z = rh.pz + rz * s.railOffset;
  s.vx = rh.tx * dir * s.speed + rx * s.railLatV;
  s.vy = rh.ty * dir * s.speed;
  s.vz = rh.tz * dir * s.speed + rz * s.railLatV;
}

/** The rear tyre (2 x PHYS.wheelOffset behind the front, swung out by the slide) past the coping's edge: what scrapes it. */
function rearOverhang(s: RiderState) {
  const hw = s.rail!.halfWidth;
  // (nose right, + railYaw, swings the rear out to the left)
  const rear = s.railOffset - 2 * PHYS.wheelOffset * Math.sin(s.railYaw);
  s.railOverhang = rear - clamp(rear, -hw, hw);
  s.railScrape = Math.min(1, Math.abs(s.railOverhang) / GRIND.fullScrape);
}

/**
 * Onto the coping. The rider's attitude is kept: the bike's yaw off the rail's line as it arrives
 * (its travel, the whip and the spin) under GRIND.latchSquare rolls on straight; out to
 * GRIND.latchSlideMax it lands already sliding at that angle with a starter charge; a half-turn
 * lands a stone revert (sliding the way it was spinning, the 180 paid); grossly sideways is
 * Sketchy, and past that a bail. The knees take what the drop onto the stone actually was.
 */
function latch(s: RiderState, ctx: SimContext, r: RailHit, ang: number, inp: InputFrame, offset: number, latV: number) {
  const ev = ctx.ev;
  const along = s.vx * r.tx + s.vy * r.ty + s.vz * r.tz;
  s.railDir = along >= 0 ? 1 : -1;
  // The carve onto the rail is turned along it, not projected onto it (a 30 degree entry would
  // throw away 13% of the speed): a clean latch keeps all of it and a little more, an angled one
  // nearly all.
  const hs = Math.hypot(s.vx, s.vz);
  const clean = Math.abs(offset) < GRIND.cleanOffset && ang < GRIND.cleanAngle;
  const v = clean ? Math.max(Math.abs(along), hs) * (1 + GRIND.cleanBonus) : Math.max(Math.abs(along), hs * GRIND.latchKeep);
  // the drop onto the stone, across the rail's own line (what the knees take)
  const impact = Math.max(0, -(s.vy - along * r.ty));
  const transfer = s.transferRail === r.rail;
  // The bike's yaw off the rail's line, + nose left (a transfer's hop is aimed across: its travel
  // is not an attitude, only its whip and spin are)
  const tdx = r.tx * s.railDir, tdz = r.tz * s.railDir;
  const lineH = Math.atan2(-tdx, -tdz);
  const travelOff = transfer || hs < 0.5 ? 0 : wrapAngle(s.heading - lineH);
  const spinDir = s.trick.lastSpinDir || Math.sign(s.trick.yawV);
  // (the yaw is read with the travel folded in: landTricks judges the bike against the rail, not its arc)
  const heading0 = s.heading;
  s.heading = lineH;
  s.trick.yaw += travelOff;
  const o0 = wrapAngle(bodyYaw(s));
  const { result: touch, points } = landTricks(s, ev, true, ctx.mode === 'park');
  s.speed = Math.max(v, GRIND.dropSpeed + 1);
  s.mode = 'grind';
  s.rail = r.rail;
  s.railS = r.s;
  s.railT = 0;
  s.merlonAcc = 0;
  s.railHeading = lineH;
  s.railPitch = Math.atan2(r.ty * s.railDir, Math.hypot(r.tx, r.tz));
  s.transferRail = null; s.transferT = 0;
  s.scrubbed = false; s.scrubT = 0; s.scrubOwed = false; s.lipWindUp = 0;
  s.softLand = false;
  s.preloadArmed = false; s.preload = 0; s.lightBuffer = 0;
  s.railSlideT = 0; s.railSlideCharge = 0; s.railWashT = 0; s.railYawV = 0; s.railSteerLatch = 0;
  s.whip = 0; s.whipV = 0;
  // where it came down across the stone, still drifting a little the way it was moving
  s.railOffset = offset;
  s.railLatV = latV * GRIND.lateralKeep;
  // (the style button still held from the air is not a hop across until it has been let go)
  if (inp.style) s.styleLatch = true;
  onStone(s);
  if (touch === 'crash' && s.immune <= 0) { s.heading = heading0; s.mode = 'air'; s.rail = null; doBail(s, ctx, 'trick'); return; }
  // (on the stone the heading is the rail's line: the approach angle lives in railYaw / revertYaw now)
  // what the bike is drawn at goes on through the latch: a slide seeded from it, the rest unwinding (revertYaw)
  let o = o0;
  if (touch === 'revert') {
    const dir = spinDir || -Math.sign(o) || 1;
    if (Math.sign(o) === dir) o -= dir * Math.PI * 2;
    s.railYaw = dir * GRIND.revertYaw;
    s.railSlideCharge = GRIND.revertCharge;
    addFlow(s, FLOW.gain.revert, ev);
    lineAction(s, 'revert', SCORE.revert, ev);
    ev.emit({ type: 'callout', text: 'REVERT' });
  } else if (Math.abs(o) >= GRIND.latchSquare) {
    // crooked onto the stone: already sliding (Sketchy lands at the edge of it, about to wash out)
    const slip = Math.min(Math.abs(o), touch === 'sketchy' ? GRIND.yawMax : GRIND.latchSlideMax);
    s.railYaw = -Math.sign(o) * Math.min(slip, GRIND.yawMax);
    s.railSlideCharge = Math.min(1, GRIND.latchCharge * Math.abs(s.railYaw));
  } else {
    s.railYaw = 0;
    // A / D still held from the approach (or the hop across) is not a slide until it has been let go
    if (Math.abs(inp.steer) > 0.4) s.railSteerLatch = Math.sign(inp.steer);
  }
  s.revertYaw = o + s.railYaw;
  rearOverhang(s);
  if (touch === 'sketchy') {
    // (the tyres are still scrabbling for the stone: nothing is charged, and the rear has yet to bite)
    s.railSlideCharge = 0; s.railSnapAgo = 0;
    s.speed *= 1 - TRICK.sketchyLoss;
    addFlow(s, FLOW.sketchy, ev);
    ev.emit({ type: 'callout', text: 'SKETCHY' });
  }
  s.squashV += 1 + impact * PHYS.suspLand * 0.8;
  ev.emit({ type: 'latch', clean, rail: r.rail.id, impact });
  const gain = trickBoost(ctx, points);
  if (gain) { s.speed += gain; onStone(s); }
  if (transfer) {
    const worth = repeatWorth(s, 'railTransfer', SCORE.railTransfer);
    lineAction(s, 'railTransfer', SCORE.railTransfer, ev, false);
    addFlow(s, FLOW.gain.railTransfer, ev);
    ev.emit({ type: 'callout', text: 'RAIL TRANSFER', value: worth });
  }
  if (clean) { lineAction(s, 'cleanLatch', SCORE.cleanLatch, ev); ev.emit({ type: 'callout', text: 'CLEAN LATCH' }); }
  ev.emit({ type: 'callout', text: r.rail.name.toUpperCase() });
  checkGap(s, ctx);
}

// ---------------------------------------------------------------- landing
function land(s: RiderState, ctx: SimContext, g: GroundHit, inp: InputFrame) {
  const ev = ctx.ev;
  const vx = s.vx, vy = s.vy, vz = s.vz;
  const vn = -(vx * g.nx + vy * g.ny + vz * g.nz);
  const tx = vx + vn * g.nx, ty = vy + vn * g.ny, tz = vz + vn * g.nz;
  const vt = Math.hypot(tx, ty, tz);
  let alpha = Math.atan2(Math.max(vn, 0), Math.max(vt, 0.1));
  // Absorbing the landing: a counter-pump (standing tall out of the crouch into it) takes the sting
  // out of the arrival angle. Space has no say in a landing, as it has none in the flight.
  const absorbed = inp.heavy <= 0.5 && s.heavyReleaseT < LANDING.counterWindow;
  if (absorbed) alpha = Math.max(0, alpha - LANDING.absorbSoften);
  const fx = fwdX(s.heading), fz = fwdZ(s.heading);
  const surfPitch = Math.atan(-(g.nx * fx + g.nz * fz) / Math.max(0.2, g.ny));
  let misalign = Math.abs(wrapAngle(s.pitch - surfPitch));
  const downslope = (tx * g.nx + tz * g.nz) > 0 || surfPitch < -0.02;
  const stomp = inp.heavy > 0.5 && downslope;
  // Pumping down into a landing with no down-slope to pump slams the bike into the ground. That is
  // a crouch thrown in the air just before touchdown, not an attack stance held since the ground.
  const slammed = inp.heavy > 0.5 && !downslope && s.heavyHeld < Math.min(s.airT, LANDING.counterWindow + 0.1);
  if (slammed) alpha += LANDING.pumpSlamAngle;
  const impact = slammed ? vn * LANDING.pumpSlam : absorbed ? vn * LANDING.absorb : vn;
  s.mode = 'ground';
  s.nx = g.nx; s.ny = g.ny; s.nz = g.nz; s.stone = g.stone;
  s.landedT = 0;
  s.squashV += Math.max(0, impact) * PHYS.suspLand;
  // a skim over a meadow ripple is not a landing: no grade, no thump
  const idle = !s.trick.name && !rotating(s.trick) && s.trick.pending.length === 0;
  const silent = !s.popped && idle && (s.airT < PHYS.groundStickMinAir || (s.airT < PHYS.skimLandAir && vn < PHYS.skimLandImpact));
  let speed = vt;
  // The hill's payback: the air had plain gravity where the ground has the rush. Onto a down-slope
  // a real impact is turned back into what the ground would have paid over the airtime: the rush
  // on the hill's own grade between take-off and touchdown (the course's base elevation, not a
  // ramp's face or a landing's dig).
  const run = Math.hypot(s.x - s.takeoffX, s.z - s.takeoffZ);
  // (a gap already awarded parks takeoffZ far away: no payback measured from there)
  const fall = run > 1 && run < 1e4 ? (ctx.course.wallBase(s.takeoffZ) - ctx.course.wallBase(s.z)) / run : 0;
  const owed = (PHYS.gravRush - 1) * G * Math.max(0, fall / Math.sqrt(1 + fall * fall)) * s.airT;
  const payback = downslope && !slammed ? Math.min(LANDING.cleanConvert * Math.max(0, vn), owed) : 0;
  if (s.scrubOwed && !silent) payScrub(s, ev);
  s.scrubOwed = false;
  if (silent) {
    s.speed = vt;
    s.landGrade = '';
  } else {
    // the bike's yaw off its travel as the tyres touch (the spin's residual and the whip), read
    // before the tricks are banked
    const body = bodyYaw(s), whipPart = whipYaw(s), spinDir = s.trick.lastSpinDir || Math.sign(s.trick.yawV), spinRest = wrapAngle(s.trick.yaw);
    const { result: trick, points } = landTricks(s, ev, true, ctx.mode === 'park');
    if (trick === 'crash' && s.immune <= 0) {
      // came down sideways or on its back
      s.speed = vt * (1 - LANDING.slamLoss);
      doBail(s, ctx, 'trick');
      return;
    }
    let grade: 'butter' | 'clean' | 'heavy' | 'slam' | 'sketchy';
    // wheels matched to the slope: the suspension soaks a steeper arrival one grade better
    const matched = misalign <= LANDING.matchAlign;
    if (alpha <= LANDING.butterAlpha && misalign <= LANDING.butterAlign) grade = 'butter';
    else if (alpha <= LANDING.cleanAlpha || impact < (matched ? LANDING.matchSoak : 5.5)) grade = 'clean'; // small hops never punish
    else if (alpha <= LANDING.heavyAlpha) grade = matched ? 'clean' : 'heavy';
    else if (ctx.mode === 'park' && !slammed && misalign < Math.PI / 6 && impact <= LANDING.bailNormal + 5) {
      // A wheels-down drop into a bank can have a large normal velocity
      // even when the bike is aligned. Let the suspension take that hit.
      grade = 'heavy';
    } else grade = matched && impact <= LANDING.bailNormal ? 'heavy' : 'slam';
    // touching down still laid over (a tabletop) or with the bars crossed (an X-up): a grade worse
    if (Math.abs(s.trick.roll) > TRICK.tableHeavy || Math.abs(s.trick.fork) > TRICK.xupHeavy) grade = grade === 'butter' ? 'clean' : grade === 'clean' ? 'heavy' : grade;
    if (grade === 'butter') {
      // the drop is turned into speed and the suspension rebounds into the next pedal stroke
      // (a real landing's worth: a skim off a ripple earns next to nothing)
      speed = vt + payback + LANDING.butterConvert * vn + LANDING.butterBoost * invLerp(1.5, 6, vn);
      addFlow(s, FLOW.gain.butter, ev);
      lineAction(s, 'butter', SCORE.butter, ev);
    } else if (grade === 'clean') {
      speed = vt + Math.max(payback, matched && !slammed ? LANDING.matchConvert * vn : 0);
      if (s.airT > 0.3) lineAction(s, 'clean', SCORE.clean, ev);
      if (s.airT > 0.3 && s.popped) addFlow(s, FLOW.gain.clean, ev);
    } else if (grade === 'heavy') {
      speed = vt * (1 - LANDING.heavyLoss * invLerp(LANDING.cleanAlpha, LANDING.heavyAlpha, alpha));
      addFlow(s, FLOW.heavyLanding, ev);
    } else {
      speed = vt * (1 - LANDING.slamLoss);
      // (coming off the rampart is survivable from any height on its face: a hard landing, not a bail)
      // (and so is slipping off a rail: losing the balance costs the rail and a hard landing, no more)
      if ((impact > LANDING.bailNormal || misalign > LANDING.bailMisalign) && s.immune <= 0 && s.takeoffMode !== 'wall' && !s.softLand && !ctx.gentle) {
        s.speed = speed;
        doBail(s, ctx, 'slam');
        return;
      }
    }
    if (stomp) {
      speed += (LANDING.stompConvert + (grade === 'slam' ? 0 : ctx.slam)) * vn;
      if (ctx.slam && vn > 5 && grade !== 'slam') ev.emit({ type: 'slam', gain: ctx.slam * vn });
    }
    if (trick === 'sketchy') {
      grade = 'sketchy';
      speed *= 1 - TRICK.sketchyLoss;
      addFlow(s, FLOW.sketchy, ev);
      if (misalign > LANDING.bailMisalign * 1.6 && s.immune <= 0) { s.speed = speed; doBail(s, ctx, 'sketchy'); return; }
    }
    if (trick === 'crooked' || trick === 'revert') landSlide(s, ev, body, whipPart, spinDir, trick === 'revert');
    // (square or Sketchy, the last of the spin's turn comes round on the tyres instead of popping)
    else s.revertYaw = spinRest;
    s.landGrade = grade;
    s.shake = grade === 'butter' ? 0 : Math.min(1, impact / 14) * (grade === 'clean' ? 0.4 : 0.8);
    ev.emit({ type: 'land', grade, impact, stomp });
    if (grade === 'butter' || grade === 'clean') speed += trickBoost(ctx, points);
    if (grade === 'butter') ev.emit({ type: 'callout', text: stomp ? 'BUTTER STOMP' : 'BUTTER' });
    else if (grade === 'sketchy') ev.emit({ type: 'callout', text: 'SKETCHY' });
    checkGap(s, ctx);
  }
  s.speed = Math.max(0, speed);
  if (vt > 0.5) s.heading = Math.atan2(-tx, -tz);
  // crowned onto the wall-walk: the bike straightens down it rather than running off its back edge
  // (along the wall's own line: on a curving Endless wall that is not world -Z)
  if (g.walkway && s.crownT < 2) {
    const along = Math.atan(ctx.course.wallSlope(s.z));
    s.heading = -tx * Math.sin(along) - tz * Math.cos(along) >= 0 ? along : wrapAngle(along + Math.PI);
    s.steerCmd = 0;
  }
  s.pitch = surfPitch;
  s.diving = false;
  // (softLand holds until the tyres have stayed down a moment: a touch on a sliver of cornice on
  // the way down the wall is not the end of the drop; ground() lets it go)
  s.scrubbed = false;
  s.lipWindUp = 0;
  s.transferRail = null; s.transferT = 0;
}

/**
 * Touchdown crooked (TRICK.crooked) or fakie (a half-turn): the tyres bite with the bike turned off
 * its travel, so it lands straight into a slide, the slip seeded from the landing's own yaw and a
 * starter charge with it. For DRIFT.revertT s it holds without the brake; caught with the brake it
 * is a full slide (and its boost), let go it swings back into line: the revert. A half-turn keeps
 * coming round the way it was spinning; whatever is past the slip angle unwinds on the tyres.
 */
function landSlide(s: RiderState, ev: EventBus, body: number, whipPart: number, spinDir: number, revert: boolean) {
  let o = wrapAngle(body); // + nose left of travel
  let dir: number; // the slide's side: + the nose points right of travel (DRIFT: body = heading - driftAngle)
  if (revert) {
    dir = spinDir || -Math.sign(o) || 1;
    if (Math.sign(o) === dir) o -= dir * Math.PI * 2;
  } else dir = -Math.sign(o) || 1;
  const slip = clamp(Math.abs(o), DRIFT.angleMin, DRIFT.angleMax);
  s.drifting = true;
  s.driftDir = dir;
  s.driftAngle = dir * slip;
  s.revertYaw = o + s.driftAngle;
  s.driftT = 0;
  s.driftCharge = Math.min(DRIFT.chargeCap, DRIFT.landCharge * slip);
  s.carveCharge = 0;
  s.revertT = DRIFT.revertT;
  s.whip = 0; s.whipV = 0;
  ev.emit({ type: 'driftStart', dir });
  if (revert) {
    addFlow(s, FLOW.gain.revert, ev);
    lineAction(s, 'revert', SCORE.revert, ev);
    ev.emit({ type: 'callout', text: 'REVERT' });
  } else if (whipPart * o > 0 && Math.abs(whipPart) >= Math.max(TRICK.whipSlideMin, TRICK.whipSlideShare * Math.abs(o)) && (s.airT > 0.3 || s.takeoffMode === 'grind')) {
    // (a stone slide washed out or popped off is a whip however short the drop to the grass)
    addFlow(s, FLOW.gain.whipSlide, ev);
    lineAction(s, 'whipSlide', SCORE.whipSlide, ev);
    ev.emit({ type: 'callout', text: 'WHIP SLIDE' });
  }
}

function checkGap(s: RiderState, ctx: SimContext) {
  for (const gp of ctx.course.gaps) {
    if (s.takeoffZ >= gp.zTop - 2 && s.takeoffZ < gp.zTop + 40 && s.z <= gp.zBot && s.z > gp.zBot - 60 && Math.abs(s.x - gp.x) < gp.halfW + 3) {
      lineAction(s, 'gap:' + gp.name, gp.points, ctx.ev, false);
      ctx.ev.emit({ type: 'callout', text: gp.name.toUpperCase(), value: gp.points });
      s.takeoffZ = 1e9;
      return;
    }
  }
}

// ---------------------------------------------------------------- grind
/** What a move that pays less each time it is repeated in a line (flow.ts `lineAction`) is worth right now. */
const repeatWorth = (s: RiderState, kind: string, value: number) =>
  Math.round(value * Math.pow(0.7, s.line.open ? s.line.repeats.get(kind) ?? 0 : 0));

const walkV: [number, number, number] = [0, 0, 0];
const near: Collider[] = [];

/**
 * Seconds from leaving a rail at `vy0` (m/s, absolute) until the bike is `drop` m below the rail's
 * own line, which falls at `vr` m/s (the rail's slope at the bike's speed), as the walk under it does.
 */
function dropTime(vy0: number, vr: number, drop: number) {
  const gR = PHYS.gravRise, gF = PHYS.gravFall;
  let t = 0, h = 0;
  if (vy0 > 0) { t = vy0 / gR; h = vy0 * t - 0.5 * gR * t * t - vr * t; }
  const w = Math.min(vy0, 0) - vr; // rising (+) or sinking against the rail's line as the fall starts
  return t + (w + Math.sqrt(w * w + 2 * gF * Math.max(0, h + drop))) / gF;
}

/**
 * Off the merlons onto the wall-walk past a large turret, into `out` (vx, vy, vz): the bike touches
 * down `dropTime` later, a run of `v` on, in the lane between the drum's shaft and the rear curb
 * (the corbelled crown overhangs it, but above a rider down on the paving). With no turret (`c`
 * null), in the lane between the merlons and the curb, outside every watch turret's drum the run
 * meets in the next second and a half: false if a large turret stands in that run (the step-off
 * takes the bike past it), or the touchdown is not on the paving's open lane. False with no bay.
 */
function walkOff(s: RiderState, course: Course, c: Collider | null, v: number, ux: number, uz: number, vr: number, up: number, out: [number, number, number]) {
  const tf = dropTime(vr + up, vr, MERLON_H - WALKWAY_H);
  let inner: number = BAY.merlonX[1];
  if (c) {
    if (!course.bayAt(c.x, c.z, bayHit)) return false;
    inner = bayHit.lx + drumRadius(c, bayHit.foot + WALKWAY_H);
  } else {
    const reach = v * (tf + 1.5);
    for (const w of course.colliders) {
      if (w.name !== 'watch' && w.name !== 'turret') continue;
      const ahead = (w.x - s.x) * ux + (w.z - s.z) * uz;
      if (ahead < -w.r || ahead > reach + w.r || Math.abs((w.z - s.z) * ux - (w.x - s.x) * uz) > w.r + 8) continue;
      if (w.name === 'turret') return false;
      if (course.bayAt(w.x, w.z, bayHit)) inner = Math.max(inner, bayHit.lx + drumRadius(w, bayHit.foot + WALKWAY_H));
    }
  }
  const lo = inner + 0.35 + 0.1, hi = BAY.curbX[0] - 0.35 - 0.05;
  const lx = lo < hi ? (lo + hi) / 2 : hi;
  const gx = s.x + ux * v * tf, gz = s.z + uz * v * tf;
  if (!course.bayAt(gx, gz, bayHit)) return false;
  const b = bayHit.bay!;
  const tx = b.x + lx * b.cos - bayHit.f * b.sin, tz = b.z - lx * b.sin - bayHit.f * b.cos;
  if (!c) {
    // (the lane itself, open paving at the walk's own height: not a stair, a plinth or a drum's foot)
    const g = course.groundAt(tx, tz, bayHit.foot + WALKWAY_H + 0.6, hit2);
    if (!g.walkway || Math.abs(g.h - (bayHit.foot + WALKWAY_H)) > 0.15) return false;
    course.collide(tx, g.h, tz, 0.45, ch2);
    if (ch2.hit) return false;
  }
  out[0] = (tx - s.x) / tf;
  out[2] = (tz - s.z) / tf;
  out[1] = vr + up;
  return true;
}

/**
 * Whether a slip off the merlons at (vx, vy, vz) drops clear of every turret drum: its flight down,
 * and a moment's run on from where it lands.
 */
function slipClear(s: RiderState, course: Course, vx: number, vy: number, vz: number, vr: number) {
  // (the whole drop off the merlons to the meadow, about 1.4 s, and a moment's run on)
  const T = 1.7, dt = 0.04, reach = Math.hypot(vx, vz) * T + 8;
  near.length = 0;
  for (const c of course.colliders) {
    if ((c.name === 'turret' || c.name === 'watch') && Math.abs(c.z - s.z) < reach && Math.abs(c.x - s.x) < reach) near.push(c);
  }
  if (!near.length) return true;
  let x = s.x, y = s.y, z = s.z, w = vy, landed = -1;
  for (let t = dt; t <= T; t += dt) {
    x += vx * dt; z += vz * dt;
    if (landed < 0) {
      w -= (w > 0 ? PHYS.gravRise : PHYS.gravFall) * dt;
      y += w * dt;
      // (down onto the paving or the meadow, not the merlons it leaves from: the rail's line falls at vr)
      const g = course.groundAt(x, z, y + 0.4, hit2).h;
      if (y <= g && g < s.y + vr * t - 0.5) {
        y = g; landed = t;
      }
    } else {
      if (t - landed > 0.3) break;
      y = course.groundAt(x, z, y + 0.4, hit2).h;
    }
    for (let i = 0; i < near.length; i++) {
      const c = near[i];
      // (skimming a drum's roof is as good as meeting it: the bike comes down on it or off its edge)
      if (y > c.y1 + 0.4 || y + 1.6 < c.y0) continue;
      const R = drumRadius(c, Math.min(y, c.y1 - 0.2)) + 0.35 + 0.1;
      const dx = x - c.x, dz = z - c.z;
      if (dx * dx + dz * dz < R * R) return false;
    }
  }
  return true;
}

/**
 * The stone slide's angle for this tick (GRIND.yaw*). A / D throw the bike across the coping (a
 * pad's right stick X, on its own axis, sets how deep); let go it squares up; the other key swings
 * it through the line and on into the other side.
 */
function slideYaw(s: RiderState, steer: number, dt: number) {
  const y = s.railYaw, a = Math.abs(y);
  let next: number;
  if (Math.abs(steer) > GRIND.yawDead) {
    const want = Math.sign(steer);
    const depth = Math.min(1, (Math.abs(steer) - GRIND.yawDead) / (0.85 - GRIND.yawDead));
    if (y !== 0 && Math.sign(y) !== want) next = y + want * GRIND.yawCounter * dt;
    else {
      const fastTo = GRIND.yawFast * depth, maxTo = GRIND.yawMax * depth;
      let m = a;
      if (m < fastTo) m = Math.min(fastTo, m + (GRIND.yawFast / GRIND.yawFastT) * dt);
      else if (m < maxTo) m = Math.min(maxTo, m + ((GRIND.yawMax - GRIND.yawFast) / GRIND.yawDeepT) * dt);
      // (a stick eased back from a deeper throw settles to its shallower angle)
      else m = Math.max(maxTo, m - Math.max(GRIND.yawReturnMin, m * GRIND.yawReturn) * dt);
      next = want * m;
    }
  } else {
    const d = Math.max(GRIND.yawReturnMin, a * GRIND.yawReturn) * dt;
    next = a <= d ? 0 : y - Math.sign(y) * d;
  }
  s.railYawV = (next - y) / dt;
  s.railYaw = next;
}

/**
 * Hand the stone slide on as the bike leaves the rail: its angle becomes the air whip (it lands
 * crooked, the WHIP SLIDE), past the whip's reach the rest unwinds as drawn yaw; `square` (a step
 * off to the wall-walk, a transfer) lets it all unwind instead. A change of heading as the bike
 * leaves (an aimed exit) is drawn the same way: the body turns onto it, it does not jump.
 */
function shedSlide(s: RiderState, square: boolean, headingWas: number) {
  const w = square ? 0 : clamp(s.railYaw / PHYS.whipYaw, -1, 1);
  s.whip = w; s.whipV = 0;
  s.revertYaw += w * PHYS.whipYaw - s.railYaw + wrapAngle(headingWas - s.heading);
  s.railYaw = 0; s.railYawV = 0;
}

/**
 * The snap: a committed slide squared back up (let go, or swung through the line) bites and pays
 * GRIND.snapMin .. snapMax m/s by its charge, Flow and a line action. Returns the speed gained.
 */
function railSnap(s: RiderState, ev: EventBus): number {
  const committed = s.railSlideT >= GRIND.snapCommit;
  const charge = s.railSlideCharge;
  s.railSlideT = 0; s.railSlideCharge = 0;
  if (!committed) return 0;
  const gain = lerp(GRIND.snapMin, GRIND.snapMax, charge) * Math.min(1, s.railSnapAgo / GRIND.snapRecover);
  s.railSnapAgo = 0;
  s.railSnapT = GRIND.snapShow;
  s.squashV -= 2.5;
  addFlow(s, lerp(GRIND.snapFlow[0], GRIND.snapFlow[1], charge), ev);
  const worth = repeatWorth(s, 'railSnap', SCORE.railSnap);
  lineAction(s, 'railSnap', SCORE.railSnap, ev);
  ev.emit({ type: 'railSnap', gain, charge });
  ev.emit({ type: 'callout', text: 'RAIL SNAP', value: worth });
  return gain;
}

/**
 * On the stone: a coping of real width. Rolling straight the rail is fast and clean: the rail's own
 * slope (down it, the hill's rush as on the ground), a little friction, the soft cap raised; W
 * pedals and S brakes as on the grass, and the trick button holds a manual. A / D throw the rear
 * into a slide across the coping (`slideYaw`): it scrubs a little and charges, and squared back up
 * it snaps for a boost (`railSnap`); fishtailed key to key it snaps at every swing through the
 * line. The same keys carve the front tyre across the stone (`railOffset`, nothing pulling it back
 * to the middle): a fishtail weaves inside the coping's width, one side held rides off that edge
 * into the air with the slide's yaw as the whip, as does a slide held pegged (a wash-off). Space is
 * a real hop (preloaded while held, as on the ground); Space or the style button with A / D beside
 * a twin rail is a transfer across (the style button's, with no twin, a low hop aimed off the line).
 * Shift is only the crouch.
 */
function grind(s: RiderState, inp: InputFrame, ctx: SimContext, dt: number) {
  const ev = ctx.ev;
  const course = ctx.course;
  const r = s.rail!;
  const hw = r.halfWidth;
  course.railPoint(r, s.railS, rh);
  const dir = s.railDir;
  s.railT += dt;
  const rawSteer = clamp(inp.steer, -1, 1);
  // (A / D held through a square latch is neither slide nor carve until it has been let go)
  let carve = rawSteer;
  if (s.railSteerLatch !== 0) {
    if (Math.abs(rawSteer) < 0.3 || Math.sign(rawSteer) !== s.railSteerLatch) s.railSteerLatch = 0;
    else carve = 0;
  }
  // a pad's right stick X sets the slide's depth on its own axis; the left stick carves and slides
  const steer = Math.abs(inp.bikeX) > PHYS.whipStick ? clamp(inp.bikeX, -1, 1) : carve;
  const manual = updateManual(s, inp, dt, 0, ev);

  // ---- the slide, and the snap as it squares up
  const prevYaw = s.railYaw;
  slideYaw(s, steer, dt);
  const ay = Math.abs(s.railYaw);
  const through = prevYaw !== 0 && Math.sign(s.railYaw) !== Math.sign(prevYaw);
  if (s.railSlideT > 0 && (through || (Math.abs(prevYaw) >= GRIND.snapAngle && ay < GRIND.snapAngle))) s.speed += railSnap(s, ev);
  const sliding = ay > GRIND.slideFrom;
  if (sliding) {
    s.railSlideT += dt;
    s.railSlideCharge = Math.min(1, s.railSlideCharge + (dt / GRIND.chargeTime) * Math.min(1.6, ay / GRIND.yawFast));
  }
  const depth = Math.min(1, ay / GRIND.yawMax);

  // ---- across the coping: the front tyre carves toward the key held, against its own sideways
  // speed, and nothing brings it back to the middle
  s.railLatV += (GRIND.steerAccel * carve * (manual ? GRIND.manualCarve : 1) - GRIND.lateralDrag * s.railLatV) * dt;
  s.railOffset += s.railLatV * dt;

  // ---- speed: the rail's own slope (down it, the hill's rush as on the ground), a little
  // friction and the air (the rail stance is the tuck's: rolled straight, a rail runs as fast as
  // the grass tucked beside it); a slide scrubs; W pedals and S brakes as on the grass; the soft
  // cap as on the ground, raised on the rail
  s.railBoostT = GRIND.capCarry;
  const ty = rh.ty * dir;
  let slopePull = -G * ty;
  if (slopePull > 0) slopePull *= GRIND.gravRush;
  const pedal = clamp(inp.up, 0, 1), brake = clamp(inp.down, 0, 1);
  s.braking = brake > 0.3;
  s.brakeLever = brake;
  s.pedaling = pedal > 0.1 && !s.braking && !manual && !sliding && s.tuck < 0.5;
  const spinOut = clamp((PHYS.pedalCeil - s.speed) / PHYS.pedalFade, 0, 1);
  const aPedal = s.pedaling ? pedal * Math.min(PHYS.pedalLaunch, PHYS.pedalPower / Math.max(s.speed, 1)) * spinOut : 0;
  const cap = speedCap(s);
  let a = slopePull + aPedal - GRIND.friction - PHYS.dragTuck * flowDraft(s) * (manual ? 1 + TRICK.manualDrag : 1) * s.speed * s.speed
    - GRIND.scrub * Math.sin(ay) - (s.braking ? PHYS.brakeDecel * brake : 0);
  const over = s.speed - cap;
  if (over > 0) a -= PHYS.softCapDrag * over * over;
  s.speed = Math.max(0, s.speed + a * dt);
  const remaining = dir > 0 ? r.length - s.railS : s.railS;
  lineTick(s, sliding ? 'railSlide' : 'grind', SCORE.grindPerS * (s.speed / 20) * (1 + (SCORE.railSlideScore - 1) * depth), dt);
  addFlow(s, FLOW.gain.grindPerS * dt, ev);
  // stone joints under the tyres: the merlons' gaps, a parapet's coping stones. The knees take
  // them, harder across the stone in a slide.
  s.merlonAcc += s.speed * dt;
  const pitch = r.merlon ? GRIND.merlonPitch : GRIND.jointPitch;
  if (s.merlonAcc > pitch) {
    s.merlonAcc -= pitch;
    s.squashV += GRIND.jointKick * (1 + GRIND.jointSlide * depth);
    ev.emit({ type: 'railJoint', merlon: !!r.merlon, slide: depth });
  }
  const headingWas = s.heading;
  // right of travel along the rail here is (-tz, tx) (horizontal, unit)
  const hl = Math.hypot(rh.tx, rh.tz) || 1;
  const rx = (-rh.tz * dir) / hl, rz = (rh.tx * dir) / hl;
  const leave = (vx: number, vy: number, vz: number, popped: boolean, endPop: boolean, square = false) => {
    s.vx = vx; s.vy = vy; s.vz = vz;
    s.mode = 'air';
    s.airT = 0; s.popped = popped; s.coyote = 0;
    s.entrySpeed = Math.hypot(vx, vz); s.takeoffZ = s.z; s.takeoffX = s.x; s.takeoffMode = 'grind';
    s.leftRail = r;
    s.rail = null;
    s.manual = false;
    if (Math.hypot(vx, vz) > 0.5) s.heading = Math.atan2(-vx, -vz);
    shedSlide(s, square, headingWas);
    ev.emit({ type: 'unlatch', endPop });
  };
  // off along the rail (aimed by A / D up to GRIND.exitAim), still carrying its drift across the stone
  const exitTo = (up: number, add: number, endPop = false) => {
    const tx = rh.tx * dir, tz = rh.tz * dir;
    const aim = rawSteer * GRIND.exitAim;
    const c = Math.cos(-aim), sn = Math.sin(-aim);
    const ex = tx * c + tz * sn, ez = -tx * sn + tz * c;
    const v = s.speed + add;
    leave(ex * v + rx * s.railLatV, rh.ty * dir * v + up, ez * v + rz * s.railLatV, up > 0, endPop);
  };
  const popOff = (up: number, add: number, endPop: boolean, charge: number) => {
    s.squashV -= PHYS.suspPop * (0.6 + 0.4 * charge);
    exitTo(up, add, endPop);
    s.coyote = 0;
    ev.emit({ type: 'pop', crest: 'none', speed: s.speed });
  };

  // ---- Space: a real hop. Pressed it preloads (the crouch), let go it pops; Shift already
  // crouched pops at once. Beside a twin rail with A / D toward it, it is a transfer across.
  if (inp.lightPressed) { s.preloadArmed = true; s.preload = 0; }
  else if (!s.preloadArmed && inp.light && s.lightBuffer > 0) { s.preloadArmed = true; s.preload = 0; }
  if (s.preloadArmed && inp.light) s.preload += dt;
  const shiftCharge = inp.heavy > 0.5 && s.heavyHeld >= PHYS.chargeMinHold ? Math.min(1, s.heavyHeld / PHYS.chargeTime) : 0;
  const released = s.preloadArmed && !inp.light;
  // (a press in the first 0.08 s on the stone is held, not dropped: it goes the moment the tyres
  // have bitten, a tap let go as a hop and Shift already crouched as its pop)
  const settled = s.railT > 0.08, justSettled = settled && s.railT - dt <= 0.08;
  if ((released || (shiftCharge > 0 && (inp.lightPressed || (justSettled && s.preloadArmed)))) && settled) {
    const charge = released ? preloadCharge(s.preload) : shiftCharge;
    s.preloadArmed = false; s.preload = 0; s.lightBuffer = 0;
    // a committed slide snaps as the tyres leave the stone (paid along the exit)
    if (s.railSlideT > 0) s.speed += railSnap(s, ev);
    if (Math.abs(rawSteer) >= GRIND.transferSteer && railTransfer(s, ctx, r, dir, rawSteer)) return;
    const endPop = remaining < Math.max(GRIND.endPopDist, s.speed * GRIND.endPopTime);
    if (endPop) {
      lineAction(s, 'endPop', SCORE.endPop, ev);
      ev.emit({ type: 'callout', text: 'END POP', value: SCORE.endPop });
    }
    const up = ctx.mode === 'park' ? 6.4 : GRIND.exitUp;
    popOff(up + GRIND.hopCharge * charge + (endPop ? GRIND.endPopUp : 0), endPop ? GRIND.endPopSpeed : GRIND.popSpeed, endPop, charge);
    return;
  }
  // ---- the style button with A / D: the same hop across, low (to a twin rail if there is one)
  if (inp.style && !s.styleLatch && Math.abs(rawSteer) >= GRIND.transferSteer && s.railT > 0.08) {
    s.styleLatch = true;
    s.preloadArmed = false; s.preload = 0; s.lightBuffer = 0;
    if (s.railSlideT > 0) s.speed += railSnap(s, ev);
    if (railTransfer(s, ctx, r, dir, rawSteer)) return;
    popOff(GRIND.transferUp, GRIND.popSpeed, false, 0);
    s.hopSteerLatch = Math.sign(rawSteer);
    return;
  }

  // ---- Off the side: the front tyre carved past the coping's edge, or the slide held pegged at
  // its edge for GRIND.washTime (a wash-off, off the side the nose is over). The bike drops off
  // that side down to the deck or the meadow, its yaw carried into the whip: it lands crooked,
  // into a WHIP SLIDE. It keeps its speed and its line; the drop is never a bail.
  if (ay >= GRIND.yawMax - GRIND.washBand) s.railWashT += dt; else s.railWashT = 0;
  const edge = Math.abs(s.railOffset) > hw;
  if (edge || s.railWashT >= GRIND.washTime) {
    const side = edge ? Math.sign(s.railOffset) : Math.sign(s.railYaw);
    if (slipOff(s, ctx, r, side, edge, remaining, leave)) return;
    // (held on: on the merlons where the drop is not clear, and in a rail's last second)
    if (edge) { s.railOffset = clamp(s.railOffset, -hw, hw); s.railLatV = 0; }
  }
  if (s.speed < GRIND.dropSpeed) {
    // too slow to hold the stone: off it, to the side the tyre is nearer
    if (slipOff(s, ctx, r, Math.sign(s.railOffset) || 1, true, Infinity, leave)) return;
    exitTo(0.5, 0);
    s.railLock = Math.max(s.railLock, GRIND.washLock);
    return;
  }
  // A large turret stands where this stretch of parapet ends, and a rail's end throws the rider
  // straight on: into the drum, a bail every time. Step off ahead of it instead, onto the wall-walk
  // behind the merlons, early enough to pass behind the turret (forgiving, like the wall ride's
  // kick-off from the face below).
  if (r.merlon) {
    const v = s.speed, vr = rh.ty * dir * v;
    const hx = rh.tx * dir, hz = rh.tz * dir, ul = Math.hypot(hx, hz) || 1, ux = hx / ul, uz = hz / ul;
    // how long the drop to the paving takes (the rail and the walk fall together along the wall)
    const tf = dropTime(vr + GRIND.walkUp, vr, MERLON_H - WALKWAY_H);
    for (const c of course.colliders) {
      if (c.name !== 'turret' || s.y > c.y1) continue;
      const ahead = (c.x - s.x) * ux + (c.z - s.z) * uz;
      // Its corbelled crown overhangs the walk: the bike is down on the paving (its head under the
      // corbels) a margin before the crown's reach, wherever across the walk the flight goes.
      const crown = Math.max(drumRadius(c, s.y - (MERLON_H - WALKWAY_H)), drumRadius(c, s.y + 0.2));
      if (ahead <= 0 || ahead > v * tf + crown + 0.35 + GRIND.stepOffMargin) continue;
      if (Math.abs((c.z - s.z) * ux - (c.x - s.x) * uz) > crown + 1) continue;
      let vx: number, vy: number, vz: number;
      if (walkOff(s, course, c, v, ux, uz, vr, GRIND.walkUp, walkV)) {
        vx = walkV[0]; vy = walkV[1]; vz = walkV[2];
      } else {
        const ws = course.wallSlope(s.z), inv = 1 / Math.hypot(1, ws);
        vx = ux * v + GRIND.walkOut * inv; vz = uz * v - GRIND.walkOut * ws * inv; vy = vr + GRIND.walkUp;
      }
      // it touches down along the walk's line, not angled at the curb, and square
      s.crownT = 0;
      leave(vx, vy, vz, false, false, true);
      s.entrySpeed = v;
      s.railLock = GRIND.walkLock;
      s.immune = Math.max(s.immune, 0.6);
      ev.emit({ type: 'callout', text: 'STEP OFF' });
      return;
    }
  }
  s.railS += dir * s.speed * dt;
  if (s.railS < 0 || s.railS > r.length) {
    course.railPoint(r, s.railS, rh);
    exitTo(0.4, 0);
    // A press or preload released just past the end of the coping still
    // counts, like a bunny hop at the lip of a dirt jump.
    if (ctx.mode === 'park') { s.popped = false; s.coyote = practiceGrace; }
    return;
  }
  course.railPoint(r, s.railS, rh);
  onStone(s);
  rearOverhang(s);
  // the line shown is damped onto the rail's chord (and the carve across it): its knots never snap
  // the bike or the camera
  s.railHeading = dampAngle(s.railHeading, Math.atan2(-s.vx, -s.vz), GRIND.headingRate, dt);
  s.railPitch = dampRate(s.railPitch, Math.atan2(s.vy, Math.hypot(s.vx, s.vz)), GRIND.pitchRate, dt);
  s.heading = wrapAngle(s.railHeading);
  s.pitch = dampRate(s.pitch, s.railPitch + (manual ? TRICK.manualPitch : 0), 20, dt);
  // the bike leans into its slide, and into the carve
  s.lean = dampRate(s.lean, (s.railYaw / GRIND.yawMax) * GRIND.leanShow + clamp(s.railLatV / 1.2, -1, 1) * GRIND.carveLean, 12, dt);
}

/**
 * Off the side of the coping (`side` +1 right of travel): ridden off its edge (`edge`, carrying
 * its own sideways speed, at least GRIND.rideOffOut) or a slide washed out (GRIND.washOut). True
 * if it left. On the merlons it waits where the drop is not clear: a large turret close ahead
 * (the STEP OFF takes it down onto the walk instead), a watch turret's drum the drop would meet, a
 * wall-walk lane that is not open; nor does it go in the last second of an aqueduct's or the
 * merlons' rail (what lies past its end, an aqueduct's gap, is met off its end with the pop still in
 * hand, not from the deck beside it; a meadow wall has only grass beside it). Toward the wall-walk
 * it drops square into the lane between the merlons and the curb.
 */
function slipOff(s: RiderState, ctx: SimContext, r: Rail, side: number, edge: boolean, remaining: number,
  leave: (vx: number, vy: number, vz: number, popped: boolean, endPop: boolean, square?: boolean) => void): boolean {
  const course = ctx.course, ev = ctx.ev;
  const dir = s.railDir;
  const tx = rh.tx * dir, tz = rh.tz * dir;
  const hl = Math.hypot(tx, tz) || 1;
  const v = s.speed * GRIND.washKeep;
  // (off the merlons it is a 14 m drop beside the rampart's face: thrown clear of it as a wash-off is)
  const out = Math.max(side * s.railLatV, edge && !r.merlon ? GRIND.rideOffOut : GRIND.washOut);
  let toWalk: Collider | null = null, wait = (r.deck || r.merlon) && remaining < s.speed * GRIND.washEndLook, walk = false;
  const vr = rh.ty * dir * v;
  // right of travel is (-tz, tx)
  let vx = tx * v - (tz / hl) * side * out, vz = tz * v + (tx / hl) * side * out, vy = vr + (edge ? GRIND.rideOffUp : GRIND.washUp);
  if (r.merlon) {
    const ux = tx / hl, uz = tz / hl;
    for (const c of course.colliders) {
      if (c.name !== 'turret') continue;
      const ahead = (c.x - s.x) * ux + (c.z - s.z) * uz;
      if (Math.abs((c.z - s.z) * ux - (c.x - s.x) * uz) > c.r + 2.5) continue;
      // (the drop is still to come: a drum whose top is below the rail here may not be by the time the bike reaches it)
      if (ahead > 0 && ahead <= c.r + s.speed * GRIND.washTurretLook) toWalk = c;
    }
    if (toWalk) wait = true;
    else {
      // Toward the wall-walk: the walk is a lane between the merlons and the curb, no place for a
      // slide. The bike drops into the lane and touches down square along it. Where the lane is
      // not open (a large turret ahead, a stair, a drum's foot), it hangs on.
      const ws = course.wallSlope(s.z), inv = 1 / Math.hypot(1, ws);
      if ((-uz * side) * inv + (ux * side) * (-ws * inv) > 0) {
        if (walkOff(s, course, null, v, ux, uz, vr, GRIND.walkUp, walkV)) { walk = true; vx = walkV[0]; vy = walkV[1]; vz = walkV[2]; }
        else wait = true;
      }
      // every drum the drop would pass on its way down (a watch turret's crown under the rail, or
      // the drum it stands against further down) is waited out
      if (!slipClear(s, course, vx, vy, vz, vr)) wait = true;
    }
  }
  if (wait) return false;
  leave(vx, vy, vz, !walk, false, walk);
  s.railLock = Math.max(s.railLock, GRIND.washLock);
  s.immune = Math.max(s.immune, 0.6);
  s.softLand = true;
  s.lean = (walk ? 1 : side) * 0.25;
  if (walk) s.crownT = 0;
  ev.emit({ type: 'callout', text: 'WASH OFF' });
  return true;
}

const tq: RailHit = { rail: null!, seg: 0, s: 0, dist: 0, px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0 };

/**
 * Space or the style button with A / D toward a parallel rail: a rail transfer. Looks
 * GRIND.transferLook s down the rail for another one off to the side being steered and, if there is
 * one, hops across: up off the coping, carrying a little more speed along, the sideways throw solved
 * once, now, for where the target will be when the hop comes down on it. After that it is an
 * ordinary flight; it scores as a transfer if it lands there. `rh` holds this rail at the rider.
 * Returns false if there is none.
 */
function railTransfer(s: RiderState, ctx: SimContext, r: Rail, dir: number, steer: number): boolean {
  const course = ctx.course, ev = ctx.ev;
  const tx = rh.tx * dir, ty = rh.ty * dir, tz = rh.tz * dir;
  const hl = Math.hypot(tx, tz) || 1, ux = tx / hl, uz = tz / hl;
  const v = s.speed, vAlong = v + GRIND.transferCarry, hv = vAlong * hl;
  // The two edges of a bridge are 8.2 m apart. A low shuffle between
  // neighbouring rails would fall short here, so use a full bunny hop.
  const acrossDeck = ctx.mode === 'park' && r.deck;
  const vy0 = vAlong * ty + (acrossDeck ? 5.9 : ctx.mode === 'park' ? 4.7 : GRIND.transferUp);
  // Look at the landing, which can be on the far side of a break.
  const look = acrossDeck ? hv * dropTime(vy0, vAlong * ty, 0) : v * hl * GRIND.transferLook;
  const px = s.x + ux * look, pz = s.z + uz * look, py = s.y + (ty / hl) * look;
  const latMin = GRIND.transferLat[0], latMax = acrossDeck ? 9 : GRIND.transferLat[1];
  const cosMax = Math.cos(GRIND.transferAngle);
  let best: Rail | null = null, bestLat = 0;
  for (const o of course.railsNear(pz)) {
    if (o === r || !course.nearestOnRail(o, px, py, pz, latMax + GRIND.transferDy, tq)) continue;
    const dx = tq.px - px, dz = tq.pz - pz;
    // right of travel is (-uz, ux)
    const lat = -dx * uz + dz * ux, al = dx * ux + dz * uz;
    if (Math.abs(al) > 1.5 || Math.abs(lat) < latMin || Math.abs(lat) > latMax || Math.abs(tq.py - py) > GRIND.transferDy) continue;
    const th = Math.hypot(tq.tx, tq.tz) || 1, along = (tq.tx * ux + tq.tz * uz) / th;
    if (Math.abs(along) < cosMax) continue;
    if (Math.abs(steer) >= GRIND.transferSteer && Math.sign(steer) !== Math.sign(lat)) continue;
    // and it runs on far enough ahead to come down on
    if ((along > 0 ? o.length - tq.s : tq.s) < (acrossDeck ? 1 : v * 0.6 + 2)) continue;
    if (!best || Math.abs(lat) < Math.abs(bestLat)) { best = o; bestLat = lat; }
  }
  if (!best) return false;
  // the hop, flown on the sim's gravity until it falls back onto the target's coping, from the
  // rider's straight line on. Down a hill the whole hop is falling in world terms: it is the drop
  // through the target's own height (both rails falling together) that is the touchdown.
  let y = s.y, vy = vy0, t = 0, T = 0, above = -Infinity;
  const step = 0.01;
  while (t < 1.4) {
    vy -= (vy > 0 ? PHYS.gravRise : PHYS.gravFall) * step;
    y += vy * step; t += step;
    course.nearestOnRail(best, s.x + ux * hv * t, y, s.z + uz * hv * t, 60, tq);
    const rel = y - tq.py - 0.03;
    if (rel <= 0 && above > 0 && t >= GRIND.transferMinT) { T = t; break; }
    above = rel;
  }
  if (T <= 0) return false;
  const qx = s.x + ux * hv * T, qz = s.z + uz * hv * T;
  course.nearestOnRail(best, qx, y, qz, 60, tq);
  // aimed a little inside the target's near edge (right of travel is (-uz, ux)): the coping's
  // width is the margin, the hop has no help once it has left
  const short = Math.sign(bestLat) * best.halfWidth * (ctx.mode === 'park' ? 0.15 : 1 - GRIND.transferShort);
  const latX = (tq.px + uz * short - qx) / T, latZ = (tq.pz - ux * short - qz) / T;
  if (Math.hypot(latX, latZ) > GRIND.transferLatMax) return false;
  s.vx = ux * hv + latX; s.vz = uz * hv + latZ; s.vy = vy0;
  s.mode = 'air';
  s.airT = 0; s.popped = true; s.coyote = 0;
  s.speed = s.entrySpeed = Math.hypot(s.vx, s.vz);
  s.takeoffX = s.x; s.takeoffZ = s.z; s.takeoffMode = 'grind';
  s.rail = null;
  s.railLock = 0;
  s.transferRail = best; s.transferT = T + 0.25;
  s.leftRail = r;
  s.hopSteerLatch = Math.sign(steer);
  s.manual = false;
  const headingWas = s.heading;
  s.heading = Math.atan2(-s.vx, -s.vz);
  // (the hop across is a step, kept square to come down on the coping: any slide unwinds)
  shedSlide(s, true, headingWas);
  s.squashV -= PHYS.suspPop * 0.5;
  s.lean = Math.sign(bestLat) * 0.15;
  // (it scores on the latch: a hop that never makes the other rail is not a transfer)
  ev.emit({ type: 'unlatch', endPop: false });
  ev.emit({ type: 'railTransfer', dir: Math.sign(bestLat) });
  ev.emit({ type: 'pop', crest: 'none', speed: s.speed });
  return true;
}

const tap = { c: null as Collider | null, top: 0 };

/**
 * Tyre tap: Space in the air with the tyres just over a stone's top (a cairn, a parapet's coping)
 * knocks the bike back up off it. The bounce is absolute (TAP: never stacked), the speed is kept
 * with a small kick along, and each stone takes one tap a flight. A coping tapped is bounced off,
 * not ground: the tyres take no coping for a moment.
 */
function tyreTap(s: RiderState, ctx: SimContext) {
  const ev = ctx.ev;
  ctx.course.stoneTop(s.x, s.y, s.z, TAP.margin, TAP.below, TAP.reach, s.tapped, tap);
  const c = tap.c;
  if (!c) return;
  s.tapped.add(c);
  s.lightBuffer = 0;
  s.preloadArmed = false;
  if (s.y < tap.top + 0.02) s.y = tap.top + 0.02;
  s.vy = clamp(Math.max(s.vy * TAP.keepUp, 0) + TAP.popUp, TAP.popMin, TAP.popMax);
  const hs = Math.hypot(s.vx, s.vz);
  if (hs > 0.5) {
    const add = Math.max(0, Math.min(TAP.kick, speedCap(s) - hs)), k = (hs + add) / hs;
    s.vx *= k; s.vz *= k; s.speed = hs + add;
  }
  s.squashV -= TAP.squash;
  s.railLock = Math.max(s.railLock, TAP.lock);
  s.popped = true; s.coyote = 0;
  addFlow(s, FLOW.gain.bonk, ev);
  const worth = repeatWorth(s, 'bonk', SCORE.bonk);
  lineAction(s, 'bonk', SCORE.bonk, ev, false);
  ev.emit({ type: 'bonk', x: s.x, y: tap.top, z: s.z, parapet: c.name === 'parapet' });
  ev.emit({ type: 'callout', text: 'TYRE TAP', value: worth });
}

// ---------------------------------------------------------------- wall ride
/**
 * Onto the rampart: airborne beside the wall, moving into it at a shallow angle and fast enough.
 * The side-on speed is not thrown away: it carries the bike up the face.
 */
function tryWall(s: RiderState, ctx: SimContext): boolean {
  const course = ctx.course;
  if (!course.wallAt(s.z) || !course.wallAt(s.z - 6)) return false;
  const hs = Math.hypot(s.vx, s.vz);
  const approach = ctx.mode === 'park' && (s.wallFromRamp < 1.6 || s.wallSeek > 0);
  if (hs < WALL.entrySpeed - (approach ? 2 : 0)) return false;
  const wx = course.wallX(s.z);
  const ws = course.wallSlope(s.z);
  const inv = ws === 0 ? 1 : 1 / Math.hypot(1, ws);
  const dist = (wx - s.x) * inv;
  // (the masonry stands up to ~1 m behind the wall line, so a hop that brushed the battered plinth
  // can be that far in and still take the face)
  if (dist < -1.1 || dist > WALL.entryDist + (approach ? 1.2 : 0)) return false;
  const h = s.y - course.wallBase(s.z);
  if (h < WALL.entryMin || h > WALL.yMax + 2) return false;
  // a hop aimed at the wall is taken however it arrives (it may already have brushed the face)
  const seek = s.wallSeek > 0;
  const vIn = s.vx * inv - s.vz * ws * inv;
  const vTan = -s.vx * ws * inv - s.vz * inv;
  if (vIn <= (seek ? -1 : 0)) return false;
  const ang = Math.atan2(vIn, Math.max(0.01, vTan));
  if (ang > (seek || approach ? WALL.seekAngle : WALL.angleMax)) return false;
  if (!seek && ang < WALL.angleMin * (ctx.pure ? 1 : 0.5)) return false;
  s.wallSeek = 0;
  s.softLand = false;
  s.transferRail = null; s.transferT = 0;
  s.scrubbed = false; s.scrubT = 0; s.scrubOwed = false; s.lipWindUp = 0;
  const { result, points } = landTricks(s, ctx.ev, false, ctx.mode === 'park');
  if (result === 'crash' && s.immune <= 0) { doBail(s, ctx, 'trick'); return true; }
  s.mode = 'wall';
  s.wallT = 0;
  // a low entry is lifted into the rideable band, above the rubble plinth
  const lift = Math.min(WALL.entryLiftMax, vIn * WALL.entryLiftK);
  const need = h < WALL.yMin + 0.8 ? Math.sqrt(2 * G * 0.6 * (WALL.yMin + 0.8 - h)) : 0;
  s.vy = Math.min(9, Math.max(s.vy + lift * 0.5, lift, need));
  // the tyres cross what is left of the gap at the speed they came in with
  s.wallIn = clamp(Math.max(Math.max(vIn, 0), (dist + 1.45) / WALL.plantTime), 7, 20);
  s.speed = hs + trickBoost(ctx, points);
  s.vx = -ws * inv * s.speed;
  s.vz = -inv * s.speed;
  s.heading = Math.atan(ws);
  s.squashV += 5;
  ctx.ev.emit({ type: 'wallStart' });
  ctx.ev.emit({ type: 'callout', text: 'WALL RIDE' });
  return true;
}

/** A large turret, or the wall's end, close enough ahead that the ride has to come off the face. */
function wallBlocked(s: RiderState, course: Course, look: number) {
  if (!course.wallAt(s.z - look)) return true;
  for (const c of course.colliders) {
    if (c.name !== 'turret') continue;
    const dz = s.z - c.z;
    if (dz > 0 && dz < c.r + look && s.y < c.y1) return true;
  }
  return false;
}

function wall(s: RiderState, inp: InputFrame, ctx: SimContext, dt: number) {
  const ev = ctx.ev;
  const course = ctx.course;
  s.wallT += dt;
  const heavy = inp.heavy > 0.5;
  // Speed is hold: the faster the bike, the longer the face carries it before gravity is whole again.
  const hold = lerp(WALL.holdSlow, WALL.holdFast, invLerp(WALL.holdSlowSpeed, WALL.holdFastSpeed, s.speed));
  const gScale = lerp(WALL.gravStart, 1, Math.min(1, s.wallT / hold));
  // steering into the wall climbs it, away drops down it, harder the faster the bike
  s.vy += (clamp(inp.steer, -1, 1) * WALL.steerVert * Math.min(1.4, s.speed / WALL.steerSpeed) - G * gScale - (heavy ? WALL.heavyDrop : 0)) * dt;
  // height is energy: a climb is paid for in speed and a drop down the face pays it back, with interest
  const v0 = Math.max(s.speed, 6);
  const drag = WALL.dragConst + PHYS.dragUpright * WALL.dragK * flowDraft(s) * (heavy ? 0.6 : 1) * s.speed * s.speed;
  s.speed = Math.max(0, s.speed - (drag + ((s.vy > 0 ? WALL.climbCost : WALL.dropGain) * G * s.vy) / v0) * dt);
  const ws = course.wallSlope(s.z);
  const inv = ws === 0 ? 1 : 1 / Math.hypot(1, ws);
  s.z -= inv * s.speed * dt;
  s.y += s.vy * dt;
  s.vz = -inv * s.speed; s.vx = -ws * inv * s.speed;
  // the heading of that velocity (atan2(-vx, -vz)): along the wall's own line
  s.heading = ws === 0 ? 0 : Math.atan(ws);
  const base = wallFoot(course, s.z);
  let h = s.y - base;
  // the merlon tops are as high as the face goes
  const top = MERLON_H - WALL.crownLip;
  // The line swells out round each slim watch turret engaged in the wall, and back onto the face.
  // `bump` is the same swell for the tyres: how far the turret's own stone stands proud of the
  // face at this height, eased in and out so they roll up onto the drum and off it again.
  const stone = wallStoneX(course, s.z, h);
  let swell = 0, bump = 0, slope = 0, gap = 0, watchNear = false;
  for (const c of course.colliders) {
    if (c.name !== 'watch') continue;
    const dz = s.z - c.z;
    if (dz > -1 && dz < c.r + 2 + s.speed * 0.6) watchNear = true;
    if (dz > 14 || dz < -14) continue;
    swell = Math.max(swell, (WATCH_OUT + 0.2) * Math.exp(-(dz * dz) / (2 * 2.3 * 2.3)));
    const R = c.r * profile(WALL.watchProfile, s.y - (c.y0 + 2));
    const proud = stone - (c.x - R);
    if (proud <= 0) continue;
    // The swell is sized for the wheels, not the bike's middle: over the drum's crown both tyres
    // touch it, a wheelbase apart, and the crown itself stands in the gap between them.
    const half = PHYS.wheelOffset;
    const drumAt = (d: number) => (d < R && d > -R ? Math.max(0, stone - c.x + Math.sqrt(R * R - d * d)) : 0);
    const sg = Math.max(WALL.watchSigmaMin, WALL.watchSigma * R, WALL.watchSigmaV * s.speed);
    let b = Math.max(0, proud - (R - Math.sqrt(Math.max(0, R * R - half * half)))) * Math.exp(-(dz * dz) / (2 * sg * sg));
    const sl = (b * dz) / (sg * sg); // d(bump) per metre of travel (travel is -z: rising on the way in)
    // each wheel sits `lever` further out or in than the middle as the bike points along its line;
    // neither is ever inside the drum's stone
    const lever = sl * half * WALL.yawFollow;
    const front = drumAt(dz - half), rear = drumAt(dz + half);
    b = Math.max(b, front - lever, rear + lever);
    if (b > bump) { bump = b; slope = sl; gap = Math.min(b + lever - front, b - lever - rear); }
  }
  const wxNow = course.wallX(s.z);
  s.x = dampRate(s.x, wxNow - (WALL.faceGap + swell) / inv, WALL.faceRate, dt);
  // Render: where the stone under the tyres is, as an offset toward +X from the sim's line. The
  // tyres close on it at the speed the bike came in with, easing into the contact, then stay planted.
  const want = (stone - bump - WALL.faceSkin - s.x) * inv;
  if (s.wallIn > 0) {
    const left = want - s.wallFace;
    s.wallFace = Math.min(want, s.wallFace + Math.min(s.wallIn, 1 + left * 28) * dt);
    if (want - s.wallFace < 0.004) s.wallIn = 0;
  } else s.wallFace = want;
  // tyres on stone (the face, the postern's surround, the crown of a drum), or in the air on the
  // way onto one of them
  const plain = wxNow + profile(WALL.faceProfile, h);
  const lift = plain - stone, full = plain - (wxNow + WALL.doorFace);
  const air = Math.max(gap, lift > 0 ? Math.min(lift, Math.max(0, full - lift)) : 0);
  s.wallGrip = s.wallIn > 0 ? 0 : 1 - smoothstep(WALL.gripNear, WALL.gripFar, air);
  // and the bike points along its line as that swells out and back (+ = nose away from the wall);
  // only the entry is eased, a lag here would swing a wheel into the drum
  const yawT = Math.atan(slope) * WALL.yawFollow;
  s.wallYaw = s.wallT < 0.2 ? dampRate(s.wallYaw, yawT, 30, dt) : yawT;
  s.wallH = h;
  s.pitch = dampRate(s.pitch, Math.atan2(s.vy, Math.max(s.speed, 4)), 12, dt);
  // the sim's lean only feeds the camera's roll here; the bank itself is `wallBank`
  s.lean = dampRate(s.lean, 1, 10, dt);
  lineTick(s, 'wall', SCORE.wallPerS, dt);
  addFlow(s, FLOW.gain.wallPerS * dt, ev);
  s.shake = Math.max(s.shake, 0.1);
  trickInput(s, inp);

  // Off the face: along the wall at the bike's speed plus `vxOut` square to it (+ into the wall).
  // The wall's normal is (inv, -ws * inv): on a curving wall a kick goes square off the stone.
  const leave = (vxOut: number, vyAdd: number) => {
    s.mode = 'air';
    s.vx = -ws * inv * s.speed + vxOut * inv; s.vz = -inv * s.speed - vxOut * ws * inv;
    s.vy += vyAdd;
    s.airT = 0; s.popped = true; s.coyote = 0;
    s.entrySpeed = s.speed;
    s.takeoffZ = s.z; s.takeoffX = s.x; s.takeoffMode = 'wall';
    s.lean = -0.25;
    s.predLand.valid = false;
    // the first moment off the face is never a bail (a watch turret's drum may be right there)
    s.immune = Math.max(s.immune, 0.35);
    ev.emit({ type: 'wallEnd', crown: false });
  };
  // far enough ahead that the kick clears a large turret's drum
  const blocked = wallBlocked(s, course, WALL.kickLookMin + s.speed * WALL.kickLook);
  // Rampart Crown: ridden all the way up the face, the bike hops the merlons onto the wall-walk,
  // far enough in to land clear of the watch turrets' drums. Never into a large turret: short of
  // one, the ride holds the merlon line.
  if (h >= top) {
    if (s.vy > -0.5 && !blocked) {
      s.mode = 'air';
      s.y = base + top;
      s.vx = -ws * inv * s.speed + WALL.crownIn * inv; s.vz = -inv * s.speed - WALL.crownIn * ws * inv;
      s.vy = WALL.crownUp;
      s.airT = 0; s.popped = true; s.coyote = 0;
      s.entrySpeed = s.speed;
      s.takeoffZ = s.z; s.takeoffX = s.x; s.takeoffMode = 'wall';
      s.lean = 0.2;
      s.predLand.valid = false;
      s.railLock = Math.max(s.railLock, 1.2);
      s.immune = Math.max(s.immune, 1.2);
      s.crownT = 0;
      s.squashV -= PHYS.suspPop * 0.7;
      lineAction(s, 'crown', SCORE.crown, ev);
      ev.emit({ type: 'wallEnd', crown: true });
      ev.emit({ type: 'callout', text: 'RAMPART CROWN', value: SCORE.crown });
      return;
    }
    h = top; s.y = base + top; s.vy = Math.min(s.vy, 0);
  }
  // Space: kick out off the face with a whip
  if (s.lightBuffer > 0 && s.wallT > 0.1) {
    s.lightBuffer = 0;
    s.speed += WALL.kickBoost;
    s.wallKickT = WALL.kickShow;
    s.squashV -= PHYS.suspPop * 0.8;
    leave(-WALL.kickOut, WALL.kickUp);
    ev.emit({ type: 'pop', crest: 'none', speed: s.speed });
    return;
  }
  // turrets / wall end ahead: auto kick-off (forgiving)
  if (blocked) {
    s.wallKickT = WALL.kickShow * 0.6;
    leave(-WALL.kickOut * WALL.kickAuto, WALL.kickUp * 0.7);
    s.immune = Math.max(s.immune, 0.6);
    ctx.ev.emit({ type: 'callout', text: 'KICK OFF' });
    return;
  }
  // too low or too slow: the bike peels off the face (pushing off harder if a tower stands just ahead)
  if ((h < WALL.yMin - 0.15 && s.vy <= 0) || s.speed < 8) {
    const tower = wallBlocked(s, course, 3 + s.speed * 2);
    if (tower || watchNear) {
      s.immune = Math.max(s.immune, 0.6);
      leave(-WALL.kickOut * (tower ? WALL.kickAuto : 0.8), 1.5);
    } else leave(-2.5, 0);
  }
}

// ---------------------------------------------------------------- bail
export function doBail(s: RiderState, ctx: SimContext, reason = 'crash') {
  const ev = ctx.ev;
  s.bailReason = reason;
  s.reversing = false;
  endDrift(s, ev, 'air');
  s.mode = 'bail';
  s.skidX = 0;
  s.bailT = 0;
  s.shake = 0.8;
  s.rail = null;
  s.railYaw = 0; s.railYawV = 0; s.railSlideT = 0; s.railSlideCharge = 0; s.railWashT = 0;
  resetTricks(s.trick);
  s.revertYaw = 0;
  s.transferRail = null; s.transferT = 0;
  s.scrubbed = false; s.scrubT = 0; s.scrubOwed = false; s.lipWindUp = 0;
  addFlow(s, -BAIL.flowLoss, ev);
  loseLine(s, ev);
  ev.emit({ type: 'bail' });
  ev.emit({ type: 'callout', text: 'BAIL' });
  s.entrySpeed = s.speed;
}

function bail(s: RiderState, ctx: SimContext, dt: number) {
  const course = ctx.course;
  s.bailT += dt;
  // tumble: slide to a stop along the ground
  s.speed = Math.max(0, s.speed - 18 * dt);
  const fx = fwdX(s.heading), fz = fwdZ(s.heading);
  s.x += fx * s.speed * dt; s.z += fz * s.speed * dt;
  // the tumble meets the same stone as the ride: it slides along a merlon or a drum, never through
  // it (and never bails again: it is already a bail)
  course.collide(s.x, s.y, s.z, 0.35, ch);
  if (ch.hit) {
    s.x += ch.nx * ch.depth; s.z += ch.nz * ch.depth;
    // what was carrying it into the stone stops; what runs along it keeps going
    const vn = fx * ch.nx + fz * ch.nz;
    if (vn < 0) {
      const ax = fx - ch.nx * vn, az = fz - ch.nz * vn, al = Math.hypot(ax, az);
      s.speed *= al;
      if (al > 1e-3) s.heading = Math.atan2(-ax, -az);
    }
  }
  course.groundAt(s.x, s.z, s.y + 0.5, hit);
  if (s.y > hit.h) { s.vy -= G * dt; s.y = Math.max(hit.h, s.y + s.vy * dt); } else s.y = hit.h;
  s.trick.roll = s.bailT * 9;
  s.lean = Math.sin(s.bailT * 11) * 0.8;
  if (s.bailT >= 0.8) respawn(s, ctx);
}

function respawn(s: RiderState, ctx: SimContext) {
  const course = ctx.course;
  let spot = s.safe.length ? s.safe[s.safe.length - 1] : null;
  for (let i = s.safe.length - 1; i >= 0; i--) {
    const p = s.safe[i];
    if (Math.hypot(p.x - s.x, p.z - s.z) >= BAIL.respawnBack) { spot = p; break; }
  }
  if (!spot) spot = { x: course.start.x, y: 0, z: course.start.z, heading: course.start.heading, speed: 0 };
  const x = Math.max(course.boundsX[0] + 30, spot.x);
  s.x = x; s.z = spot.z;
  course.groundAt(s.x, s.z, 1e9, hit);
  s.y = hit.h;
  s.nx = hit.nx; s.ny = hit.ny; s.nz = hit.nz;
  s.heading = spot.heading;
  s.speed = Math.max(BAIL.respawnSpeedMin, BAIL.respawnSpeedFrac * s.entrySpeed);
  s.mode = 'ground';
  s.immune = BAIL.immunity;
  resetTricks(s.trick);
  s.lean = 0;
  s.landedT = 0;
  s.squash = 0; s.squashV = 0; s.whip = 0; s.whipV = 0; s.drifting = false; s.driftAngle = 0;
  s.revertT = 0; s.revertYaw = 0; s.scrubbed = false; s.scrubT = 0; s.scrubOwed = false; s.lipWindUp = 0;
  s.railYaw = 0; s.railYawV = 0; s.railSlideT = 0; s.railSlideCharge = 0; s.railWashT = 0; s.railSnapT = 0; s.softLand = false;
  s.transferRail = null; s.transferT = 0;
  // (the rings already flown stay flown: riding back through them is not a chain)
  s.ringChain = 0; s.ringLastChain = -1;
  s.safe.length = Math.max(0, s.safe.indexOf(spot));
  ctx.ev.emit({ type: 'respawn' });
}

// ---------------------------------------------------------------- features & collisions
function features(s: RiderState, ctx: SimContext, px: number, py: number, pz: number, inp: InputFrame, dt: number) {
  const course = ctx.course;
  const ev = ctx.ev;
  // gates (swept across the gate plane)
  for (const g of course.gates) {
    if (!(pz > g.z && s.z <= g.z)) continue;
    const inside = Math.abs(s.x - g.x) < g.halfW && s.y < g.y + 19;
    if (!inside) {
      if (g.chain === s.gateLastChain) s.gateChain = 0;
      continue;
    }
    if (g.finish) {
      if (!s.finished) {
        s.finished = true;
        bankLine(s, ev);
        ev.emit({ type: 'finish', time: s.runTime, score: s.score });
      }
      continue;
    }
    if (g.chain === s.gateLastChain && g.index === s.gateChain) s.gateChain++;
    else s.gateChain = g.index === 0 ? 1 : 1;
    s.gateLastChain = g.chain;
    s.boostT = GATES.boostTime;
    s.capBoostT = GATES.capTime;
    s.gatesPassed++;
    addFlow(s, FLOW.gain.gate, ev);
    lineAction(s, 'gate', SCORE.gateBase * s.gateChain, ev);
    ev.emit({ type: 'gate', index: s.gateChain - 1, chain: g.chain });
  }
  // wind rings
  for (const r of course.rings) {
    if (!(pz > r.z && s.z <= r.z)) continue;
    const d = Math.hypot(s.x - r.x, s.y + 0.9 - r.y);
    if (d > r.r + GATES.ringRadius * 0.4 || s.collectedRings.has(r)) continue;
    s.collectedRings.add(r);
    s.ringChain = r.chain === s.ringLastChain ? s.ringChain + 1 : 1;
    s.ringLastChain = r.chain;
    s.ringsPassed++;
    const hs = Math.hypot(s.vx, s.vz) || 1;
    s.vx += (s.vx / hs) * GATES.ringBoost; s.vz += (s.vz / hs) * GATES.ringBoost;
    s.speed += GATES.ringBoost;
    addFlow(s, FLOW.gain.ring, ev);
    lineAction(s, 'ring', SCORE.ringBase * s.ringChain, ev);
    ev.emit({ type: 'ring', index: r.index, chain: r.chain });
  }
  // threads
  if (s.speed > SCORE.threadSpeed && (s.mode === 'ground' || s.mode === 'air')) {
    for (const c of course.colliders) {
      if (!c.thread) continue;
      const dz = Math.abs(s.z - c.z);
      if (dz > 6) continue;
      const r = c.kind === 'cyl' ? c.r : c.halfX;
      const d = c.kind === 'cyl' ? Math.hypot(s.x - c.x, s.z - c.z) - r : Math.abs(s.x - c.x) - c.halfX;
      if (d > 0 && d < SCORE.threadDist + 0.35 && s.y < c.y1) {
        const last = ctx.threadCooldown.get(c) ?? -9;
        if (s.t - last > 2) {
          ctx.threadCooldown.set(c, s.t);
          lineAction(s, 'thread', SCORE.thread, ev);
          ev.emit({ type: 'thread' });
          ev.emit({ type: 'callout', text: 'THREAD' });
        }
      }
    }
  }
  // bounds
  const [bx0, bx1] = course.boundsX;
  if ((s.x < bx0 || s.x > bx1) && s.immune <= 0) doBail(s, ctx, 'bounds');
  if (s.y < course.hf.heightAt(s.x, s.z) - 6 && s.mode !== 'grind') doBail(s, ctx, 'under');
}

function collisions(s: RiderState, ctx: SimContext) {
  if (s.mode === 'grind' || s.mode === 'wall') return;
  const course = ctx.course;
  course.collide(s.x, s.y, s.z, 0.35, ch);
  if (ch.hit) {
    const vn = -(s.vx * ch.nx + s.vz * ch.nz);
    // a hop aimed at the rampart may brush the wall or a watch turret's drum on its way onto the face
    const seeking = s.wallSeek > 0 && (ch.wall || ch.collider?.name === 'watch');
    // (out of the stone either way: a bail tumbles on from its face, not from inside it)
    s.x += ch.nx * ch.depth;
    s.z += ch.nz * ch.depth;
    // A guard rail keeps a rider on the road: it turns the bike along itself and keeps most of the speed.
    if (ch.collider?.name === 'guard' && vn > 0) {
      let tx = -ch.nz, tz = ch.nx;
      const along = s.vx * tx + s.vz * tz, was = Math.hypot(s.vx, s.vz);
      if (along < 0 || (Math.abs(along) < 0.3 * was && s.steerCmd * (tx * Math.cos(s.heading) - tz * Math.sin(s.heading)) < 0)) { tx = -tx; tz = -tz; }
      let keep = Math.max(Math.abs(along), 0.65 * was);
      // Stalled where two rails meet: off the rail, back toward the road.
      if (was < 3.5) { tx = ch.nx; tz = ch.nz; keep = 5; }
      s.vx = tx * keep; s.vz = tz * keep; s.speed = keep; s.skidX = 0;
      if (s.mode === 'ground') s.heading = Math.atan2(-tx, -tz);
      s.shake = Math.max(s.shake, Math.min(0.5, vn / 20));
      return;
    }
    if (vn > BAIL.headOnSpeed && s.immune <= 0 && !seeking) {
      // glancing blows at speed along the wall are slides, not bails
      const hs = Math.hypot(s.vx, s.vz) || 1;
      if (vn / hs > 0.45) {
        doBail(s, ctx, ch.wall ? 'wall' : ch.collider ? ch.collider.name : 'collide');
        return;
      }
    }
    if (vn > 0) {
      const pushX = ch.nx * vn;
      s.vx += pushX; s.vz += ch.nz * vn;
      // Use the opposing impulse to stop the slide first. The next ground
      // tick adds any remaining skid separately from the bike's motion.
      if (s.skidX * pushX < 0) {
        const slide = Math.abs(s.skidX);
        s.skidX += clamp(pushX, -slide, slide);
      }
      const rideX = s.vx - s.skidX;
      const hs = Math.hypot(rideX, s.vz);
      s.speed = hs;
      if (hs > 0.5 && s.mode === 'ground' && !s.reversing) s.heading = Math.atan2(-rideX, -s.vz);
    }
  }
  if (s.mode === 'ground') leanOffStone(s, course);
}

/**
 * Riding along stone (a merlon breastwork, the curb, a drum, the rock), the bike never leans into
 * it further than the gap allows: whatever the steer asks, the bars and the shoulder stay out of
 * the stone, down to WALL_SCRAPE_LEAN scraping along it. Right of travel is (cos h, -sin h); the
 * stone's normal points away from it.
 */
function leanOffStone(s: RiderState, course: Course) {
  course.collide(s.x, s.y, s.z, 0.35 + LEAN_REACH, ch2);
  if (!ch2.hit) return;
  const gap = Math.max(0, LEAN_REACH - ch2.depth);
  const max = Math.max(WALL_SCRAPE_LEAN, Math.atan(gap / LEAN_ARM));
  const right = ch2.nx * Math.cos(s.heading) - ch2.nz * Math.sin(s.heading);
  if (right < -0.2) s.lean = Math.min(s.lean, max); // the stone on the right
  else if (right > 0.2) s.lean = Math.max(s.lean, -max); // on the left
}
