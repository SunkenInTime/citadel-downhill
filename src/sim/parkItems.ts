import type { Course } from '../world/Course';
import type { RiderState } from './RiderState';
import type { EventBus } from '../core/events';
import { barThickness, lift, offset, parkItems, type ParkItem } from '../world/course/parkItems';
import { landTricks } from './tricks';
import { resetSurfaces, stepSurfaces } from './surfaces';
import { surfaces } from '../world/course/surfaces';

function reset(i: ParkItem) {
  i.hit = -1;
  i.success = false;
  i.bar = undefined;
}

// An automatic respawn can put the bike centimetres before an obstacle it
// just crossed. Only restore the part of the line that will be ridden again.
export function resetItems(c: Course, fromZ = Infinity) {
  for (const i of parkItems(c)) if (i.z <= fromZ) reset(i);
  resetSurfaces(c, fromZ);
}

function spring(s: RiderState) {
  s.mode = 'air';
  s.skidX = 0;
  // Compress the spring further with the pump button. Carry horizontal momentum.
  s.vy += 8.5 + 5 * s.tuck;
  s.airT = s.coyote = s.lightBuffer = s.preload = 0;
  s.preloadArmed = s.manual = s.softLand = s.scrubbed = s.scrubOwed = false;
  s.popped = true;
  s.entrySpeed = Math.hypot(s.vx, s.vz);
  s.takeoffX = s.x;
  s.takeoffZ = s.z;
  s.takeoffMode = s.tuck > 0.65 ? 'loadedSpring' : 'ground';
  s.predLand.valid = false;
}

/**
 * Canvas throws the bike back up: harder for a dive, and harder again for each bounce in a row, so
 * height is something you build. Tricks finished in the air are paid here as well as on the ground.
 */
function bounce(i: ParkItem, s: RiderState, dt: number, feedback: (text: string) => void, ev?: EventBus) {
  if (s.mode !== 'air' || s.vy >= 0 || (i.hit >= 0 && s.runTime - i.hit < 0.5)) return;
  const away = Math.hypot(s.x - i.x, s.z - i.z), r = i.r!;
  if (away > r) return;
  const top = i.y! - i.sag! * (away / r) ** 2;
  if (s.y > top || s.y - s.vy * dt < top - 0.5) return;
  const fall = -s.vy, dive = s.diving;
  let gain = 0;
  if (ev) {
    const { result, points } = landTricks(s, ev, true, true);
    if (points && result !== 'crash' && result !== 'sketchy') gain = Math.min(4.5, Math.sqrt(points) / 6);
  }
  s.bounces++;
  s.y = top;
  s.vy = Math.min(24, 11 + 1.4 * Math.min(5, s.bounces - 1) + fall * (dive ? 0.32 : 0.06));
  const hs = Math.hypot(s.vx, s.vz) || 1, k = (hs + gain) / hs;
  s.vx *= k; s.vz *= k; s.speed = hs + gain;
  if (i.kick && hs > 4) {
    const v = Math.max(s.speed, i.kick), h = Math.atan2(-s.vx, -s.vz), off = Math.atan2(-(i.toX! - s.x), -(i.toZ! - s.z)) - h;
    // Only for a rider already going that way. Anybody crossing the pad keeps their own line.
    const turn = Math.atan2(Math.sin(off), Math.cos(off)), lean = Math.abs(turn) < 0.9 ? Math.max(-0.3, Math.min(0.3, turn)) : 0;
    s.vx = -Math.sin(h + lean) * v; s.vz = -Math.cos(h + lean) * v; s.speed = v;
    s.heading += lean;
  }
  s.airT = 0; s.coyote = 0; s.lightBuffer = 0;
  s.popped = true; s.preloadArmed = false;
  s.takeoffX = s.x; s.takeoffZ = s.z; s.takeoffMode = 'loadedSpring';
  s.tapped.clear();
  // Whatever height the canvas gave, coming down from it is a hard landing at worst.
  s.softLand = true;
  s.predLand.valid = false;
  i.hit = s.runTime;
  i.success = true;
  ev?.emit({ type: 'bounce', n: s.bounces });
  feedback(s.bounces > 1 ? 'Bounce ×' + s.bounces : dive ? 'Dive bounce' : 'Bounce');
}

function impact(s: RiderState, keep: number) {
  s.speed *= keep;
  s.vx *= keep;
  s.vz *= keep;
  s.boostT = 0;
  s.shake = 0.6;
  s.squashV += 3;
}

export function stepItems(c: Course, s: RiderState, dt: number, feedback: (text: string, miss?: boolean) => void, ev?: EventBus) {
  stepSurfaces(c, s, dt, feedback);
  if (s.mode === 'bail') return;
  // Canvas works whichever way the bike is going.
  if (s.mode !== 'air') s.bounces = 0;
  else for (const i of parkItems(c)) if (i.kind === 'canvas') bounce(i, s, dt, feedback, ev);
  // Turn around and ride back to the approach to try a piece again without a full reset.
  if (s.vz >= 0 || s.reversing) {
    for (const i of parkItems(c)) if (i.kind !== 'canvas' && (i.hit >= 0 || i.bar) && s.z > i.z + 8) reset(i);
    return;
  }
  const t = s.runTime;
  for (const i of parkItems(c)) {
    if (i.kind === 'canvas') continue;
    if (i.kind === 'shutter' && !i.bar && i.hit < 0 && Math.abs(s.x - i.x) < 10 &&
        s.z >= i.z && s.z - i.z <= Math.max(7, -s.vz)) {
      const from = lift(i, t);
      i.bar = { high: from >= 0.94, from, at: t };
    }
    if (i.hit >= 0 || s.z > i.z || s.z - s.vz * dt + 0.01 < i.z) continue;
    const dx = Math.abs(s.x - i.x - offset(i, t));
    if (dx > 6) continue;
    const y = s.y - c.hf.heightAt(s.x, s.z);
    const h = lift(i, t);
    const clearance = y + 1.92 - 0.62 * s.tuck;
    let label: string;
    let clipped = false;
    switch (i.kind) {
      case 'spring':
      case 'boost':
        if (dx > 2.6 || s.mode !== 'ground') continue;
        if (i.kind === 'spring') {
          spring(s);
          ev?.emit({ type: 'pop', speed: s.speed, crest: 'perfect' });
          label = s.tuck > 0.65 ? 'Loaded spring' : 'Spring launch';
        } else {
          s.boostT = Math.max(s.boostT, 1.1);
          s.capBoostT = Math.max(s.capBoostT, 2);
          label = 'Speed boost';
        }
        break;
      case 'needle':
        if (dx > i.r!) continue;
        s.boostT = Math.max(s.boostT, 1);
        s.capBoostT = Math.max(s.capBoostT, 2.5);
        s.speed += 2.5; s.vz -= 2.5;
        ev?.emit({ type: 'thread' });
        label = 'Needle threaded';
        break;
      case 'hurdle':
        if (dx > 4.5) continue;
        clipped = y < 0.68;
        label = clipped ? 'Hit the bar · hop at the stripe' : 'Bar cleared';
        break;
      case 'duck':
        clipped = clearance > 1.55 && y < 2.65;
        label = clipped ? 'Hit the bar · crouch earlier' : y >= 2.65 ? 'Over the top' : 'Ducked under';
        break;
      case 'sweep':
        if (dx > 3.7) continue;
        clipped = dx <= 2.25 && y < 2.6;
        label = clipped ? 'Hit the shield · steer around it' : 'Close call';
        break;
      case 'shutter':
        clipped = clearance > h && y < h + barThickness;
        label = clipped ? h > 1 ? 'Hit blue · crouch earlier' : 'Hit red · hop at yellow'
          : y >= h + barThickness ? 'Over the bar' : 'Under the bar';
        break;
      case 'manual':
        if (dx > 3.6) continue;
        clipped = !s.manual && y < 0.24;
        label = clipped ? 'Bump · hold a wheelie or hop' : s.manual ? 'Front wheel clear' : 'Bump cleared';
        break;
    }
    i.hit = t;
    i.success = !clipped;
    if (clipped) impact(s, i.kind === 'manual' ? 0.68 : 0.54);
    feedback(label, clipped);
  }
}

/**
 * What one rider has hit so far. Obstacles keep that on the course itself, so a race with several
 * simulated riders swaps each one's memory in for its own step. Falling bridges stay shared.
 */
export class ItemMemory {
  private items: { hit: number; success: boolean; bar: ParkItem['bar'] }[];
  private floors: { touching: boolean; fell: boolean; exited: boolean }[];

  constructor(private c: Course) {
    this.items = parkItems(c).map(() => ({ hit: -1, success: false, bar: undefined }));
    this.floors = surfaces(c).map(() => ({ touching: false, fell: false, exited: false }));
  }

  /** Exchange this memory with the one on the course. Call again to put things back. */
  swap() {
    parkItems(this.c).forEach((i, k) => {
      const m = this.items[k];
      [i.hit, m.hit] = [m.hit, i.hit];
      [i.success, m.success] = [m.success, i.success];
      [i.bar, m.bar] = [m.bar, i.bar];
    });
    surfaces(this.c).forEach((f, k) => {
      const m = this.floors[k];
      [f.touching, m.touching] = [m.touching, f.touching];
      [f.fell, m.fell] = [m.fell, f.fell];
      [f.exited, m.exited] = [m.exited, f.exited];
    });
  }
}
