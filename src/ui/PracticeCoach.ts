import type { RiderState } from '../sim/RiderState';
import type { Course } from '../world/Course';
import type { NamedGap } from '../world/types';
import { stations, startAt } from '../world/course/park';
import { needles, piers, stoneRows } from '../world/course/parkStone';
import { offset, parkItems, type ParkItem } from '../world/course/parkItems';
import { surfaces, type Surface } from '../world/course/surfaces';
import { inLane, type Piece, type TestSpot } from '../world/course/yard';

// A cue names one input and one visible target. The action changes as the rider approaches.
const keys = {
  pedal: ['W', 'RT', 'Stick ↑'], hop: ['Space', 'A', 'Hop'], tuck: ['Shift', 'LB', 'Pump'],
  brake: ['S', 'LT', 'Stick ↓'], steer: ['A / D', 'Stick', 'Stick'], trick: ['J', 'X', 'Trick'],
  left: ['A', 'Stick ←', 'Stick ←'], right: ['D', 'Stick →', 'Stick →'],
  drift: ['S + D', 'LT + →', 'Stick ↘'], transfer: ['D + Space', '→ + A', '→ + Hop'],
  transferLeft: ['A + Space', '← + A', '← + Hop'],
  flip: ['K + S', 'Y + ↓', 'Spin + ↓'],
  retry: ['R', 'View', '↻'], map: ['M', 'Menu', 'Grid'], none: ['', '', ''],
};
export type Cue = [key: keyof typeof keys, action: string, timing?: 'soon' | 'now'];
export const cap = (cue: Cue, touch: boolean, pad: boolean) => keys[cue[0]][touch ? 2 : pad ? 1 : 0];

export function pastBox(spot: TestSpot, z: number) {
  return spot.zone !== undefined && z < spot.zone.z - spot.zone.length / 2;
}

// Before the bike moves, show the goal beside the start control.
const starts: Record<Piece, string> = {
  ramp: 'Ride up the blue ramp to measure your jump',
  gap: 'Build speed to jump the gap',
  ledge: 'Stay between the blue edges',
  curve: 'Ride onto the rail and let it turn the bike',
  landing: 'Try a trick and land in the green box',
  chute: 'Jump between the towers · land a trick for speed',
  drop: 'Roll over the edge and land level',
  brake: 'Pedal to the stripe, then stop in the green box',
  rail: 'Ride straight onto the blue rail',
  twin: 'Grind the first rail, then hop right',
  wall: 'Take the angled ramp onto the right wall',
  rollers: 'Build speed on each downslope',
  pipe: 'Carve up one wall and back down the other',
  bank: 'Climb the right bank and turn back down',
  bridge: 'Ride the middle or a blue edge. Hop at yellow.',
  steps: 'Ride up or hop over the steps',
  cones: 'Pass the first red block on the left',
  gates: 'Ride between all three pairs of pillars',
  towers: 'Pass close to a pillar for a near miss',
  flat: 'Ride freely or try a braking slide',
  boost: 'Ride over the arrows for a boost',
  spring: 'Crouch on the purple spring for more lift',
  hurdle: 'Hop over the red bar at the yellow stripe',
  duck: 'Crouch to fit under the blue bar',
  seesaw: 'Hop at yellow for air or ride the board down',
  manual: 'Wheelie or hop over the bumps',
  ice: 'The ice slopes left · drift right for a boost',
  sweep: 'Ride past the moving red shield',
  shutter: 'Red arrows mean hop. Blue arrows mean duck.',
  collapse: 'Cross before the bridge falls away',
  belt: 'Steer against the belt or hop over it',
};

export function closest(spots: TestSpot[], s: RiderState) {
  if (Math.cos(s.heading) < 0.15) return;
  let best: TestSpot | undefined;
  let score = Infinity;
  for (const spot of spots) {
    const away = Math.abs(s.x - spot.x), d = s.z - spot.z;
    if (!inLane(spot, s.x) || s.z < spot.end - 5 || d > 65) continue;
    const cost = away * 5 + Math.max(d, 0);
    if (cost < score) { best = spot; score = cost; }
  }
  return best;
}

/** What is ahead of the bike, including when it has crossed into another lane. */
export function approaching(c: Course, s: RiderState) {
  let target: ParkItem | undefined;
  let surface: Surface | undefined;
  if (Math.cos(s.heading) < 0.15 || s.reversing) return { target, surface, crossing: undefined };
  for (const i of parkItems(c)) {
    const d = s.z - i.z;
    if (i.hit >= 0 || d < 0 || d > 60 || Math.abs(i.x - s.x) > 10) continue;
    // At a fork on Express Post, aim for the pad beside the bar even
    // when the previous pad has left the bike heading straight at the bar.
    if (!target || i.z > target.z || (i.z === target.z && i.kind === 'boost')) target = i;
  }
  for (const m of surfaces(c)) {
    const d = s.z - m.z;
    if (d > 46 || d < -m.length || Math.abs(m.x - s.x) > (d > 0 ? 9 : m.halfW + 0.5)) continue;
    if (!surface || m.z > surface.z) surface = m;
  }
  const crossing = c.gaps.find(g => g.crossing && Math.abs(g.x - s.x) < g.halfW + 1.5 &&
    s.z >= g.zTop && s.z <= g.zTop + Math.max(24, s.speed * 1.1));
  return { target, surface, crossing };
}

// A tap keeps turning the bars briefly after release. Account for that
// motion and avoid asking for violent corrections right at an obstacle.
function aim(s: RiderState, x: number, seconds: number, goal: string, narrow = false): Cue {
  const correction = (x - s.x) / Math.max(narrow ? 0.6 : 0.75, seconds) - s.vx - s.steerCmd;
  const tolerance = narrow ? 2.6 : 3;
  if (correction > tolerance) return ['right', 'Tap right · ' + goal];
  if (correction < -tolerance) return ['left', 'Tap left · ' + goal];
  return ['none', 'Release steering · ' + goal];
}

function itemCue(s: RiderState, target: ParkItem, downhill: boolean): Cue {
  const d = s.z - target.z;
  const seconds = d / Math.max(5, -s.vz);
  switch (target.kind) {
    case 'canvas': case 'needle': return ['none', 'Ride on'];
    case 'boost': return downhill ? aim(s, target.x, seconds, 'aim for the blue arrows')
      : ['pedal', 'Ride over the blue arrows for speed'];
    case 'spring': return d > Math.max(11, s.speed * 0.58) ? ['pedal', 'Ride onto the purple pad']
      : ['tuck', 'Hold now to compress the spring', 'now'];
    case 'hurdle': return d <= Math.max(9, s.speed * 0.59) ? ['hop', 'Tap now to clear the bar', 'now'] : ['hop', 'Tap at the yellow stripe to hop', 'soon'];
    case 'duck': return d > Math.max(11, -s.vz * 0.58) ? ['pedal', 'Ride to the stripe before crouching']
      : ['tuck', 'Hold now to fit under the blue bar', 'now'];
    case 'manual': return ['trick', s.manual ? 'Keep holding through the bumps' : 'Hold while pedaling to wheelie', d < 15 ? 'now' : 'soon'];
    case 'sweep': {
      // Aim for open ground when the bike gets there, not where the shield is now.
      const dx = offset(target, s.runTime + seconds);
      const side = dx > 0 ? Math.min(0, dx - 4.5) : Math.max(0, dx + 4.5);
      return aim(s, target.x + side, seconds, 'dodge the moving shield');
    }
    case 'shutter': {
      if (!target.bar) return ['pedal', 'Watch the bar · hop red or duck blue'];
      if (target.bar.high) return ['tuck', 'Hold to duck under blue', 'now'];
      return d <= Math.max(4, -s.vz * 0.61) ? ['hop', 'Tap now to hop over red', 'now'] : ['hop', 'Get ready to hop over red', 'soon'];
    }
  }
}

function surfaceCue(s: RiderState, m: Surface, downhill: boolean): Cue {
  const d = s.z - m.z;
  switch (m.kind) {
    case 'belt': {
      if (Math.abs(s.x - m.x) > m.halfW) return s.x > m.x
        ? ['left', 'Steer left onto the belt'] : ['right', 'Steer right onto the belt'];
      if (s.speed > 21 && !m.approach) {
        if (d > s.speed * 0.38) return ['hop', 'Hop the belt or lean against the arrows', 'soon'];
        if (d > 0) return ['hop', 'Hop now to skip the belt', 'now'];
        if (d < -m.length + 5) return ['pedal', 'Keep the bike straight as you exit'];
      }
      const dir = Math.sign(m.setting);
      if (d > 6) return ['pedal', 'Ride toward the moving arrows'];
      const counter = -(s.vx - s.skidX) * dir;
      if (d < -m.length + 9) return counter > 4
        ? [dir > 0 ? 'right' : 'left', 'Tap back to straighten up']
        : ['none', 'Let go of steering as you exit'];
      // Leave time for the rider to release the key and the steering to settle.
      if (counter > Math.max(0.6, Math.abs(m.setting) - 4.5)) return ['none', 'Let go of steering to hold this angle'];
      return dir > 0 ? ['left', 'Tap left against the belt'] : ['right', 'Tap right against the belt'];
    }
    case 'seesaw': {
      const pivot = d + m.length / 2;
      if (pivot > s.speed * 0.3) return ['hop', 'Hop at yellow or ride it down', 'soon'];
      if (pivot > -2 && s.speed > 4) return ['hop', 'Hop now before it tips', 'now'];
      return ['pedal', 'Ride down the lowered end'];
    }
    case 'collapse':
      if (m.fell) return ['pedal', 'Ride up the far slope to get out'];
      if (d > 0) return ['pedal', 'Build speed before the first panel'];
      if (d > -6) return ['hop', 'Hop off the third panel', 'soon'];
      if (d > -18) return ['hop', 'Hop ahead of the falling panels', 'now'];
      return ['pedal', 'Keep pedaling to the far side'];
    case 'ice':
      if (m.approach) return ['pedal', 'Low grip on the approach · steer early'];
      if (s.drifting) return s.driftT > 0.42 ? ['none', 'Release the brake for a boost']
        : ['brake', 'Hold the slide on the ice'];
      if (downhill) {
        // Point slightly uphill on entry. Release early to give the bars
        // time to straighten for the hurdle beyond the ice.
        const lead = d < 8 && d >= -20 ? Math.sign(m.crossSlope) * 3.5 : 0;
        const correction = lead - (s.vx - s.skidX) - (s.x - m.x) * 0.6;
        if (correction > 2.6) return ['right', 'Tap right to line up with the hurdle'];
        if (correction < -2.6) return ['left', 'Tap left to line up with the hurdle'];
        if (d > 8) return ['pedal', m.crossSlope > 0 ? 'Ice slopes left · stay high' : 'Ice slopes right · stay high'];
        return ['none', 'Release steering · look for the red bar'];
      }
      if (s.driftBoostT > 0 || d < -10) return s.vx > 2.3
        ? ['left', 'Steer back to straighten up']
        : ['pedal', 'Pedal off the ice'];
      return d > 3 ? ['pedal', 'Ride up to the ice'] : ['drift', 'Brake and turn right to slide', 'now'];
  }
}

export function coaching(s: RiderState, spot: TestSpot | undefined, line: number | undefined,
  target: ParkItem | undefined, waiting: boolean, surface?: Surface, gap?: NamedGap): Cue {
  if (s.mode === 'bail') return ['retry', 'Reset for another try'];
  if (s.reversing) return ['steer', 'Backing up · steer to line up'];
  if (s.mode === 'wall') return s.wallT < 0.55 ? ['none', 'On the wall · lean in to climb'] : ['hop', 'Kick off to land'];
  if (!waiting && gap && (s.mode === 'ground' || s.mode === 'grind') && s.speed > 2) {
    const d = s.z - gap.zTop, size = Math.round(gap.zTop - gap.zBot);
    if (gap.crossing === 'rail' && s.mode !== 'grind') return ['hop', 'Hop up onto the blue ledge'];
    if (d <= Math.max(5, Math.min(0.54 * s.speed, 0.94 * s.speed - size + 1))) {
      return ['hop', 'Tap now · clear ' + size + ' m', 'now'];
    }
    return ['hop', size + ' m gap · hop at yellow', 'soon'];
  }
  if (s.mode === 'grind') {
    if (spot?.piece === 'curve' && s.z > spot.end + 15) return ['none', 'Stay on the rail as it bends'];
    if (spot?.piece === 'twin' && s.x < spot.x + 1) return ['transfer', 'Hop right onto the other rail'];
    if (s.rail?.deck && s.railDir > 0 && s.railS < s.rail.length / 3 &&
      s.rail.length - s.railS > s.speed * 1.32 + 2) {
      const leftEdge = s.x < (line === undefined ? spot?.x ?? 0 : startAt(line).x);
      return leftEdge ? ['transfer', 'Hop across to the right edge'] : ['transferLeft', 'Hop across to the left edge'];
    }
    if (line === 14 && s.rail) {
      if (s.rail.name === 'Outbound') return s.railS < 34 ? ['none', 'Look for a second rail on the right']
        : ['transfer', 'Hop right onto the bypass', 'now'];
      if (s.rail.name === 'Bypass') return s.railS < 130 ? ['none', 'Stay on until the left rail returns']
        : ['transferLeft', 'Hop back to the left rail', 'now'];
    }
    if (s.rail?.deck || line === 15) return ['none', 'Stay on blue · hop at yellow'];
    return ['hop', 'Tap to jump off the rail', 'soon'];
  }
  if (s.mode === 'air' && (s.airT > 0.09 || s.popped)) {
    if (s.transferRail) return ['none', 'Release steering to settle on the rail'];
    if (s.trick.yawV || s.trick.pitchV) return ['none', 'Release to finish the rotation'];
    if (s.trick.pitch || s.trick.yaw) return ['none', 'Keep the wheels level'];
    if (s.trick.name || s.trick.pending.length) return ['none', spot?.piece === 'landing' ? 'Land in the green box' : 'Level the bike for landing'];
    if (s.predLand.valid && s.predLand.t < 0.42) return ['none', 'Keep the wheels level'];
    // A brief change in the remaining flight time must not suggest a
    // backflip halfway through a short ledge hop. Use the whole arc.
    if (s.takeoffMode === 'loadedSpring' || (s.takeoffMode === 'grind' && s.predLand.valid && s.airT + s.predLand.t > 1.2)) {
      return s.airT < 0.38 ? ['flip', 'Release pedal · start a backflip'] : ['none', 'Level the bike for landing'];
    }
    return ['trick', 'Tap for a trick · land clean for speed'];
  }
  if (waiting) return ['pedal', spot ? spot.extra === 'ice' ? 'Low grip on the approach · steer early'
    : starts[spot.extra ?? spot.piece] : line === undefined ? 'Start riding' : stations[line].hint];
  if (s.speed < 0.1 && s.started && !s.pedaling) return ['brake', s.brakeHeld ? 'Release, then hold again to reverse' : 'Hold to reverse'];
  if (s.speed < 1 && spot?.piece !== 'brake') return ['pedal', 'Pedal to keep moving'];
  if (surface && (!target || target.z < surface.z)) return surfaceCue(s, surface, line !== undefined);
  if (s.drifting && (!target || s.z - target.z > 20)) return s.driftT > 0.42
    ? ['none', 'Release the brake for a boost'] : ['brake', 'Keep the slide going'];
  if (target) return itemCue(s, target, line !== undefined);
  if (line !== undefined) {
    const start = startAt(line), d = start.z - s.z;
    if (line === 10) {
      const gate = needles.find(g => g.distance > d);
      if (!gate) return ['pedal', 'Ride to the finish'];
      return aim(s, start.x + gate.dx, (gate.distance - d) / Math.max(10, -s.vz), gate.width + ' m opening', true);
    }
    if (line === 11) {
      if (d > 350) return ['pedal', 'Ride to the finish'];
      if (Math.abs(s.x - start.x) > 1.5) return [s.x < start.x ? 'right' : 'left', 'Line up with the next pair'];
      return d < 160 ? ['pedal', 'Stay centered between the towers'] : ['pedal', 'Roll off the ramp and trick between the towers'];
    }
    if (line === 12) {
      const row = stoneRows.find(r => r.distance > d);
      if (!row) return ['pedal', 'Ride to the finish'];
      if (Math.abs(s.x - start.x - row.opening) < 1.6) return ['pedal', 'Ride through the green opening'];
      if (row.distance - d < Math.max(5, -s.vz * 0.61)) return ['hop', 'Tap now to clear the stones', 'now'];
      return ['hop', row.opening < 0 ? 'Hop at yellow or take the left gap' : 'Hop at yellow or take the right gap', 'soon'];
    }
    if (line === 13 || line === 14 || line === 15) return ['pedal', 'Ride onto the blue ledge to grind'];
    if (line === 16) {
      const pier = piers.find(p => p.distance > d);
      if (pier) return aim(s, start.x + pier.dx, (pier.distance - d) / Math.max(5, -s.vz), 'follow the blue dashes');
      return aim(s, s.x, 0, 'ride to the finish');
    }
    if (line === 17) return ['pedal', 'Ride the middle or either blue edge'];
    if (line === 18) return ['pedal', stations[line].hint];
    if (line === 19) {
      // Anticipate the turn and let the bars straighten before reaching
      // the next ramp. Waiting to cross its centre overshoots at speed.
      const time = Math.max(0.5, (d > 221 ? 410 - d : d > 80 ? 197 - d : 43 - d) / Math.max(8, s.speed));
      const correction = (start.x + 1 - s.x) / time - s.vx;
      if (d > 80 && (d < 187 || d > 221)) {
        if (correction > 3.3) return ['right', 'Turn back toward the wall'];
        if (correction < -3.3) return ['left', 'Steer left to straighten up'];
      }
      if (d > 221) return ['pedal', 'Follow the wall to the finish'];
      return ['pedal', 'Follow the ramp arrows onto the wall'];
    }
    const action = (['tuck', 'pedal', 'steer', 'steer', 'brake', 'steer', 'hop', 'steer', 'hop', 'pedal'] as const)[line];
    return action ? [action, stations[line].hint] : ['pedal', 'Keep pedaling down the course'];
  }
  if (!spot) return ['map', 'Choose another obstacle or keep riding'];
  const d = s.z - spot.z;
  // A cross belt can push a straight run clear of the ramp. Only cue a launch
  // when the wheels can still reach the lip.
  if (spot.ramp && Math.abs(s.x - spot.ramp.x) > spot.ramp.halfW) {
    if (d > 0) return s.x > spot.x ? ['left', 'Steer left to line up with the ramp']
      : ['right', 'Steer right to line up with the ramp'];
    return ['retry', spot.extra === 'belt' ? 'Missed the ramp · steer against the belt' : 'Missed the ramp · line up with the arrows'];
  }
  switch (spot.piece) {
    case 'ramp': case 'gap':
      if (d < -12) return ['retry', 'Retry the jump or ride on'];
      return d < -7 ? ['hop', 'Tap now for extra height', 'now'] : ['hop', 'Tap at the yellow lip for extra height', 'soon'];
    case 'landing': return spot.zone && s.z < spot.zone.z + 5
      ? ['retry', 'Try another landing']
      : ['pedal', 'Ride up the ramp toward the green box'];
    case 'brake':
      if (s.speed === 0 && s.z <= spot.z + 5) return ['retry', 'Try a different braking point'];
      if (pastBox(spot, s.z)) return ['brake', 'Keep braking to measure your stop'];
      return d > 3 ? ['pedal', 'Pedal to the yellow stripe'] : ['brake', 'Hold to stop inside the green box', 'now'];
    case 'drop': return ['pedal', 'Roll over the yellow edge'];
    case 'ledge': return ['steer', 'Stay between the blue lines'];
    case 'rail': case 'twin': case 'curve': return ['pedal', 'Line up with the blue top to grind'];
    case 'wall': return d > 4 ? ['pedal', 'Approach the ramp straight on']
      : d > -18 ? ['pedal', 'Follow the arrows onto the wall'] : ['pedal', 'Ride away or retry the wall'];
    case 'rollers': {
      const phase = (-d + 1) % 22;
      if (d > 0) return ['pedal', 'Pedal toward the first blue crest'];
      return phase > 11 ? ['tuck', 'Hold on the downslope'] : ['none', 'Release as you climb'];
    }
    case 'pipe': case 'bank': return Math.abs(s.x - spot.x) < 3
      ? ['steer', 'Carve up the blue edge']
      : [s.x > spot.x ? 'left' : 'right', 'Turn back down the bank'];
    case 'bridge': return d < -45 ? ['pedal', 'Ride to the end of the bridge']
      : ['pedal', 'Take the middle or either blue edge'];
    case 'steps':
      if (d < -3) return ['pedal', 'Ride up the blue steps'];
      return d > 5 ? ['hop', 'Hop at the yellow stripe or roll up the steps', 'soon']
        : ['hop', 'Tap now to jump the first step', 'now'];
    case 'cones': return ['steer', 'Weave left and right around the red blocks'];
    case 'gates': return ['pedal', 'Stay between the pillars'];
    case 'towers': return ['steer', 'Skim a pillar for a near miss'];
    case 'chute': return d > -12 ? ['pedal', 'Aim between the towers · roll off the lip']
      : ['retry', 'Try another trick between the towers'];
    case 'flat':
      if (s.driftBoostT > 0 || d < 0) return Math.abs(s.vx) > 4
        ? [s.vx > 0 ? 'left' : 'right', 'Steer back to straighten up']
        : ['pedal', 'Ride freely or try a different turn'];
      return s.speed < 12 ? ['pedal', 'Build speed for a slide'] : ['drift', 'Brake and steer right to slide'];
    default: return ['retry', 'Try again or ride on to the next obstacle'];
  }
}
