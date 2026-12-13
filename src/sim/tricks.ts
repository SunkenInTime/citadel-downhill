// Tricks and the manual (GAME_DESIGN §2.3 "Tricks", "Manual").
// Two channels run side by side in the air, so moves combine instead of queueing:
//  - rotations (style: right mouse / K / F + a direction): spins and flips that are driven, not
//    played back. Held, the direction keeps accelerating the turn; let go and the bike coasts, and
//    the in-air correction only squares up the last of it. How far it goes is how long and how
//    early it was driven; a tap is a 180 (it coasts onto the half-turn and stops there);
//  - the trick in hand (trick: left mouse / J / E + a direction: barspin, tailwhip, tabletop,
//    X-up) or the Banner (style alone).
// The bike's yaw at touchdown (the spin's residual plus the whip, see `bodyYaw`) decides how it
// lands: square, crooked into a slide, fakie into a revert, Sketchy, or down.
// Nothing is banked until the wheels are down.
import { TRICK, SCORE, FLOW, PHYS } from '../config/tuning';
import { wrapAngle } from '../core/math';
import type { EventBus } from '../core/events';
import type { InputFrame, RiderState, TrickName, TrickState } from './RiderState';
import { addFlow, lineAction, lineTick } from './flow';

const TAU = Math.PI * 2;

const BASE: Record<TrickName, number> = {
  Barspin: SCORE.barspin, Tailwhip: SCORE.tailwhip, Tabletop: SCORE.tabletop, 'X-up': SCORE.xup,
  '180': SCORE.spin180, '360': SCORE.spin360, '540': SCORE.spin540, '720': SCORE.spin720, '900': SCORE.spin900, '1080': SCORE.spin1080,
  Backflip: SCORE.backflip, Frontflip: SCORE.frontflip,
  'Double Backflip': SCORE.doubleFlip, 'Double Frontflip': SCORE.doubleFlip * 1.15,
  Banner: SCORE.banner, Manual: 0,
};

/** A spin by its half-turns (1 = 180). */
const SPINS: TrickName[] = ['180', '360', '540', '720', '900', '1080'];
export const spinName = (half: number): TrickName => SPINS[Math.min(SPINS.length, Math.max(1, half)) - 1];

const lrOf = (inp: InputFrame) => (Math.abs(inp.steer) > 0.4 ? Math.sign(inp.steer) : 0);
/** +1 leaning back (nose up), -1 forward. */
const udOf = (inp: InputFrame) => (Math.abs(inp.pitch) > 0.4 ? Math.sign(inp.pitch) : 0);

/** A rotation is turning, or has come to rest off square. */
export const rotating = (k: TrickState) => k.yawV !== 0 || k.pitchV !== 0 || k.yaw !== 0 || k.pitch !== 0;

function start(s: RiderState, name: TrickName, dur: number, dir: number) {
  const k = s.trick;
  k.name = name; k.t = 0; k.dur = dur; k.dir = dir;
}

/** Air and rail: read the buttons. Presses are buffered so one that lands mid-trick is not lost. */
export function trickInput(s: RiderState, inp: InputFrame) {
  const k = s.trick;
  if (inp.trickPressed) { k.queued = 1; k.queuedT = TRICK.buffer; }
  else if (inp.stylePressed) { k.queued = 2; k.queuedT = TRICK.buffer; }
  if (!k.queued) return;
  const lr = lrOf(inp), ud = udOf(inp);
  if (k.queued === 2) {
    // F + a direction drives a rotation (updateTrick reads it every tick); F alone unfurls the
    // Banner. The press stays live for its buffer, so F then a direction a moment later is still
    // the rotation (the drive folds the Banner away).
    if (s.mode === 'air' && !s.gliding && (lr || ud)) { k.queued = 0; return; }
    if (!lr && !ud && !k.name && !rotating(k)) start(s, 'Banner', 0, 1);
    return;
  }
  // E: the trick in hand
  if (k.name && k.name !== 'Banner') return;
  if (k.name === 'Banner') k.name = null;
  k.queued = 0;
  if (lr) start(s, 'Barspin', TRICK.barspin, lr);
  else if (ud < 0) start(s, 'Tailwhip', TRICK.tailwhip, 1);
  else if (ud > 0) start(s, 'Tabletop', 0, 1);
  else start(s, 'X-up', 0, 1);
}

function award(s: RiderState, name: TrickName, value: number) {
  s.trick.pending.push({ name, score: value });
}

const approach = (v: number, target: number, step: number) =>
  v < target ? Math.min(target, v + step) : Math.max(target, v - step);

/**
 * One rotation axis for a tick. Driven (`u` = -1 / +1 in the axis's own sense) it accelerates
 * toward `u * max` (against the turn that is a brake), and the first tick of a drive kicks `kick`
 * in at once. Coasting it loses `coast` of its rate per second, and once within
 * TRICK.squareWindow of a square (a multiple of `step`) ahead of it, the in-air correction eases it
 * in; one turning slower than `settle` (rad/s) settles back onto the square it just passed.
 */
function drive(angle: number, vel: number, u: number, prev: number, accel: number, max: number, kick: number, coast: number, step: number, settle: number, dt: number, goal = 0): [number, number] {
  if (u !== 0) {
    if (u !== prev) vel += u * kick;
    vel = approach(vel, u * max, accel * dt);
    return [angle + vel * dt, vel];
  }
  if (vel === 0 && angle === 0) return [0, 0];
  vel *= Math.exp(-coast * dt);
  const dir = Math.sign(vel) || 1;
  const ahead = (dir > 0 ? Math.ceil(angle / step - 1e-9) : Math.floor(angle / step + 1e-9)) * step;
  const behind = ahead - dir * step;
  let target = NaN;
  // a tapped spin: on round to its half-turn, at no less than `revertRate`, and settled there
  let floor = 2.5;
  if (goal !== 0) { target = goal; floor = TRICK.revertRate; }
  else if (Math.abs(ahead - angle) <= TRICK.squareWindow) target = ahead;
  else if (Math.abs(angle - behind) <= TRICK.squareWindow && Math.abs(vel) < settle) target = behind;
  if (Number.isNaN(target)) {
    if (Math.abs(vel) < 0.05) vel = 0;
    return [angle + vel * dt, vel];
  }
  const rem = target - angle;
  if (rem === 0) return [target, 0];
  const want = Math.sign(rem) * Math.min(Math.max(Math.abs(vel), floor), Math.max(1.5, Math.abs(rem) * TRICK.rotEase));
  vel = approach(vel, want, 40 * dt);
  const next = angle + vel * dt;
  if (Math.abs(target - next) < 0.002 || Math.sign(target - next) !== Math.sign(rem)) return [target, 0];
  return [next, vel];
}

/** Advance the rotations, the trick in hand and the rig's body english. */
export function updateTrick(s: RiderState, inp: InputFrame, dt: number, ev: EventBus) {
  const k = s.trick;
  void ev;
  if (k.queuedT > 0) { k.queuedT -= dt; if (k.queuedT <= 0) { k.queuedT = 0; k.queued = 0; } }
  const ease = (x: number) => x * x * (3 - 2 * x);

  // rotations: + yaw turns left, so D (steer +1) drives the yaw negative
  const air = s.mode === 'air';
  if (air) {
    // (F held through a rail transfer's take-off is the transfer, not a spin, until let go)
    const style = inp.style && !s.gliding && !s.styleLatch;
    const yawU = style ? -lrOf(inp) : 0, pitchU = style ? udOf(inp) : 0;
    if ((yawU || pitchU) && k.name === 'Banner') { k.name = null; k.arms = 0; }
    // a spin thrown the way the take-off was carving is already wound up
    const wound = yawU !== 0 && -yawU === Math.sign(s.lipWindUp) ? 1 + TRICK.windUp * Math.min(1, Math.abs(s.lipWindUp)) : 1;
    // close to touchdown a spin may square up onto a half-turn too: landed fakie, it reverts
    const half = s.predLand.valid && s.predLand.t < TRICK.halfLead;
    // Tap = 180: let go of a spin still short of `revertTap` (and still turning that way) and it
    // coasts onto the half-turn ahead of it and stops there; driven again, the goal is dropped.
    if (yawU) k.yawGoal = 0;
    else if (k.yawDrive && Math.abs(k.yaw) < TRICK.revertTap && Math.sign(k.yawV) === Math.sign(k.yaw)) k.yawGoal = Math.sign(k.yaw) * Math.PI;
    [k.yaw, k.yawV] = drive(k.yaw, k.yawV, yawU, k.yawDrive, TRICK.spinAccel * wound, TRICK.spinMax, TRICK.spinKick * wound,
      TRICK.coastDamp, half ? Math.PI : TAU, half ? TRICK.halfSettle : TRICK.settle, dt, k.yawGoal);
    [k.pitch, k.pitchV] = drive(k.pitch, k.pitchV, pitchU, k.pitchDrive, TRICK.flipAccel, TRICK.flipMax, TRICK.flipKick,
      TRICK.flipCoast, TAU, TRICK.settle, dt);
    k.yawDrive = yawU; k.pitchDrive = pitchU;
    // (the way it was driven: a coast eased back onto the square it just passed is not a turn the other way)
    if (yawU) k.lastSpinDir = yawU;
  } else {
    k.yawDrive = 0; k.pitchDrive = 0; k.yawGoal = 0;
  }
  const spinning = k.yawV !== 0, flipping = k.pitchV !== 0;

  // the trick in hand. Held tricks build fast and come back square at a finite rate (holdReturn
  // from full): a tabletop let go late is still laid over when the wheels touch.
  const tableBack = (TRICK.table / TRICK.holdReturn) * dt, barsBack = (TRICK.xup / TRICK.holdReturn) * dt;
  let hands = 0, feet = 0;
  if (!k.name) {
    k.roll = approach(k.roll, 0, tableBack);
    k.fork = approach(k.fork, 0, barsBack);
    k.frame *= Math.exp(-dt * 18); k.arms *= Math.exp(-dt * 8);
  } else {
    k.t += dt;
    const p = k.dur > 0 ? Math.min(1, k.t / k.dur) : 1;
    switch (k.name) {
      case 'Barspin': k.fork = ease(p) * TAU * k.dir; hands = p > 0.05 && p < 0.86 ? 1 : 0; break;
      case 'Tailwhip': k.frame = ease(p) * TAU; feet = p > 0.03 && p < 0.88 ? 1 : 0; break;
      case 'Tabletop':
        if (inp.trick) k.roll += (TRICK.table - k.roll) * Math.min(1, dt * 11);
        else k.roll = approach(k.roll, 0, tableBack);
        break;
      case 'X-up':
        if (inp.trick) k.fork += (TRICK.xup - k.fork) * Math.min(1, dt * 13);
        else k.fork = approach(k.fork, 0, barsBack);
        break;
      case 'Banner': k.arms += ((inp.style ? 1 : 0) - k.arms) * Math.min(1, dt * 8); break;
    }
    const hold = k.dur === 0;
    if (!hold && p >= 1) finish(s);
    else if (hold) {
      const held = k.name === 'Banner' ? inp.style : inp.trick;
      if (!held && k.t > 0.12) finish(s);
    }
  }
  // body english: hands leave the bars as they spin, feet leave the pedals as the frame whips, and
  // the rider curls in to turn a flip faster
  const curl = flipping ? 1 : spinning ? 0.45 : k.name === 'Tabletop' ? 0.35 : 0;
  k.hands += (hands - k.hands) * Math.min(1, dt * 26);
  k.feet += (feet - k.feet) * Math.min(1, dt * 22);
  k.curl += (curl - k.curl) * Math.min(1, dt * 12);
}

function finish(s: RiderState) {
  const k = s.trick;
  const name = k.name!;
  let value = BASE[name];
  if (name === 'Tabletop') value += SCORE.tabletopPerS * k.t;
  if (name === 'Banner') value += SCORE.bannerPerS * k.t;
  award(s, name, value);
  k.name = null;
  k.frame = 0;
  if (name === 'Barspin') k.fork = 0;
}

/** Drop everything in hand without banking it (bail, respawn). */
export function resetTricks(k: TrickState) {
  k.name = null;
  k.pending.length = 0;
  k.yaw = k.yawV = k.yawDrive = k.lastSpinDir = k.yawGoal = 0;
  k.pitch = k.pitchV = k.pitchDrive = 0;
  k.fork = k.frame = k.roll = k.arms = 0;
  k.hands = k.feet = k.curl = 0;
  k.queued = 0; k.queuedT = 0;
}

/** The whip's yaw (rad, + nose left) as the landing reads it: a scrub lays the bike over more than it turns it. */
export const whipYaw = (s: RiderState) => -s.whip * PHYS.whipYaw * (s.scrubbed ? TRICK.scrubYaw : 1);

/** The bike's whole yaw off its travel (rad, + nose left, unwrapped): the spin flown so far and the whip. */
export const bodyYaw = (s: RiderState) => s.trick.yaw + whipYaw(s);

export type Touchdown = 'ok' | 'crooked' | 'revert' | 'sketchy' | 'crash';

/**
 * Touchdown (or a latch onto a rail or the wall). The bike's yaw off its travel (`bodyYaw`, wrapped):
 * within TRICK.square it lands as flown; to TRICK.crooked, or within TRICK.halfWindow of a half-turn,
 * it lands into a slide or a revert (the caller seeds it); to TRICK.sketchyYaw Sketchy and
 * everything in the air is lost; past that it comes down sideways. A flip within TRICK.snapAngle of
 * square lands, past TRICK.crashAngle it is a bail. A timed trick still turning, or a tabletop still
 * laid flat past TRICK.tableSketchy, is Sketchy. Only the ground takes a fakie (`allowFakie`): backwards
 * onto a rail or the wall there is nothing to revert on, and it is read as any other yaw that far off.
 */
export function landTricks(s: RiderState, ev: EventBus, allowFakie: boolean, practice: boolean) {
  const k = s.trick;
  const body = bodyYaw(s);
  const yawOff = Math.abs(wrapAngle(body));
  let result: Touchdown;
  if (yawOff <= TRICK.square) result = 'ok';
  else if (yawOff <= TRICK.crooked) result = 'crooked';
  else if (allowFakie && Math.PI - yawOff <= TRICK.halfWindow) result = 'revert';
  // In practice a spin that comes up short but still lands wheels down
  // scrubs speed and forfeits the trick. An unfinished flip can still bail.
  else if (yawOff <= TRICK.sketchyYaw || (practice && allowFakie)) result = 'sketchy';
  else result = 'crash';
  const flipOff = Math.abs(k.pitch - Math.round(k.pitch / TAU) * TAU);
  if (flipOff > TRICK.crashAngle) result = 'crash';
  else if (flipOff > TRICK.snapAngle && result !== 'crash') result = 'sketchy';
  const clean = () => result === 'ok' || result === 'crooked' || result === 'revert';
  if (Math.abs(k.roll) > TRICK.tableSketchy && clean()) result = 'sketchy';
  if (k.name) {
    const hold = k.dur === 0;
    const remaining = hold ? 0 : k.dur - k.t;
    const rotLeft = remaining > 0 ? (remaining / k.dur) * TAU : 0;
    if (hold || remaining <= TRICK.completeWindow || rotLeft <= TRICK.snapAngle) finish(s);
    else {
      if (k.name === 'Barspin') k.fork = 0;
      k.name = null;
      if (clean()) result = 'sketchy';
    }
  }
  let points = 0;
  if (clean()) {
    const flips = Math.round(k.pitch / TAU);
    if (flips) {
      const two = Math.abs(flips) >= 2;
      const name: TrickName = flips > 0 ? (two ? 'Double Backflip' : 'Backflip') : two ? 'Double Frontflip' : 'Frontflip';
      award(s, name, BASE[name] * (two ? Math.abs(flips) - 1 : 1));
    }
    // a whip is not a spin: only the turn flown with F counts, to the nearest half-turn the whole bike landed on
    const half = k.yaw === 0 ? 0 : Math.round(Math.abs(body) / Math.PI);
    if (half) {
      const name = spinName(half);
      award(s, name, BASE[name] * (half > 6 ? half / 6 : 1));
    }
    for (const p of k.pending) {
      points += p.score;
      lineAction(s, 'trick:' + p.name, p.score, ev, false);
      addFlow(s, Math.min(FLOW.gain.trickMax, FLOW.gain.trickMin + p.score / 120), ev);
      ev.emit({ type: 'trick', name: p.name, score: p.score });
      k.done.push(p.name);
      if (k.done.length > 64) k.done.shift();
    }
  }
  k.pending.length = 0;
  k.yaw = k.yawV = k.yawDrive = k.lastSpinDir = k.yawGoal = 0;
  k.pitch = k.pitchV = k.pitchDrive = 0;
  // (a tabletop or X-up still out comes back square on the ground at its own rate)
  k.frame = 0;
  return { result, points };
}

/** Ground: lift the front wheel while the trick button is held above 6 m/s. */
export function updateManual(s: RiderState, inp: InputFrame, dt: number, pitchChange: number, ev: EventBus): boolean {
  if (inp.trick && s.speed > TRICK.manualMinSpeed) {
    if (Math.abs(pitchChange) > TRICK.manualLoopPitch) {
      s.manual = false;
      addFlow(s, FLOW.sketchy, ev);
      ev.emit({ type: 'land', grade: 'sketchy', impact: 0, stomp: false });
      return false;
    }
    if (!s.manual) ev.emit({ type: 'callout', text: 'MANUAL' });
    s.manual = true;
    lineTick(s, 'manual', SCORE.manualPerS, dt);
    return true;
  }
  s.manual = false;
  return false;
}
