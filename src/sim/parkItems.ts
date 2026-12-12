import type { Course } from '../world/Course';
import type { RiderState } from './RiderState';
import type { EventBus } from '../core/events';
import { addFlow } from './flow';
import { lift, offset, parkItems } from '../world/course/parkItems';

export function resetItems(c: Course) {
  for (const i of parkItems(c)) {
    i.hit = -1;
    i.success = false;
    i.streak = 0;
  }
}

function spring(s: RiderState) {
  s.mode = 'air';
  s.vy += 11.5;
  s.airT = s.coyote = s.lightBuffer = s.preload = 0;
  s.preloadArmed = s.manual = s.softLand = s.scrubbed = s.scrubOwed = false;
  s.popped = true;
  s.entrySpeed = Math.hypot(s.vx, s.vz);
  s.takeoffX = s.x;
  s.takeoffZ = s.z;
  s.takeoffMode = 'ground';
  s.predLand.valid = false;
}

function boost(s: RiderState) {
  s.boostT = Math.max(s.boostT, 1.1);
  s.capBoostT = Math.max(s.capBoostT, 2);
}

export function stepItems(c: Course, s: RiderState, dt: number, feedback: (text: string) => void, ev?: EventBus) {
  if (s.mode === 'bail' || s.vz >= 0) return;
  const t = s.runTime;
  for (const i of parkItems(c)) {
    if (i.hit >= 0 || s.z > i.z || s.z - s.vz * dt + 0.01 < i.z) continue;
    const dx = Math.abs(s.x - i.x - offset(i, t));
    if (dx > 6) continue;
    const y = s.y - c.hf.heightAt(s.x, s.z);
    const h = lift(i, t);
    const clearance = y + 1.92 - 0.62 * s.tuck;
    let label: string;
    let score = 100;
    let clipped = false;
    switch (i.kind) {
      case 'spring':
      case 'boost':
        if (dx > 2.6 || s.mode !== 'ground') continue;
        if (i.kind === 'spring') {
          spring(s);
          ev?.emit({ type: 'pop', speed: s.speed, crest: 'perfect' });
          label = 'SPRING';
        } else {
          boost(s);
          label = 'EXPRESS';
        }
        break;
      case 'hurdle':
        if (dx > 4.5) continue;
        clipped = y < 0.68;
        label = 'CLEARED';
        break;
      case 'duck':
        clipped = clearance > 1.55 && y < 2.65;
        label = y >= 2.65 ? 'OVER THE TOP' : 'LOW LINE';
        break;
      case 'sweep':
        if (dx > 3.7) continue;
        clipped = dx <= 2.25 && y < 2.6;
        label = 'CLOSE CALL';
        score = 200;
        break;
      case 'shutter':
      case 'lock':
        clipped = clearance > h && y < h + 2.8;
        label = i.kind === 'lock' ? 'OPEN SESAME' : 'THREADED';
        break;
      default:
        if (dx > (i.kind === 'drift' ? 3.3 : 2.1) || Math.abs(y + 1 - h) > 1.8) continue;
        switch (i.kind) {
          case 'crown': label = 'CROWN'; score = 300; break;
          case 'key': label = 'UNLOCKED'; break;
          case 'manual':
            if (!s.manual) { feedback('LIFT THE FRONT'); continue; }
            label = 'WHEEL SEAL';
            break;
          case 'drift':
            if (!s.drifting) { feedback('SLIDE THROUGH'); continue; }
            label = 'SKID SEAL';
            score = 250;
            break;
          case 'relay':
            i.streak = i.previous?.success && t - i.previous.hit <= 2 ? i.previous.streak + 1 : 1;
            score *= i.streak;
            label = 'RELAY ×' + i.streak;
            break;
          case 'kite': {
            let last = i.previous;
            while (last && !last.success) last = last.previous;
            i.streak = (last?.streak ?? 0) + 1;
            if (i.streak % 3 === 0) boost(s);
            label = i.streak % 3 === 0 ? 'TAILWIND' : 'KITE ×' + i.streak;
            break;
          }
        }
    }
    i.hit = t;
    i.success = !clipped;
    if (clipped) {
      // Breakaway training obstacles cost momentum, never a forced respawn.
      s.speed *= 0.54;
      s.vx *= 0.54;
      s.vz *= 0.54;
      s.boostT = 0;
      s.shake = 0.6;
      feedback('CLIPPED');
    } else {
      s.score += score;
      if (ev) {
        addFlow(s, 4, ev);
        if (i.kind !== 'spring') ev.emit({ type: 'bell' });
      }
      feedback(label + '  +' + score);
    }
  }
}
