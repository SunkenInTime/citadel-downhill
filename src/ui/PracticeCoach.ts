import type { RiderState } from '../sim/RiderState';
import { stations } from '../world/course/park';
import { lift, type ParkItem } from '../world/course/parkItems';
import type { Surface } from '../world/course/surfaces';
import { inLane, type Piece, type TestSpot } from '../world/course/yard';

// A cue names one input and one visible target. The action changes as the rider approaches.
const keys = {
  pedal: ['W', 'RT', 'Stick ↑'], hop: ['Space', 'A', 'Hop'], tuck: ['Shift', 'LB', 'Pump'],
  brake: ['S', 'LT', 'Stick ↓'], steer: ['A / D', 'Stick', 'Stick'], trick: ['J', 'X', 'Trick'],
  left: ['A', 'Stick ←', 'Stick ←'], right: ['D', 'Stick →', 'Stick →'],
  drift: ['S + D', 'LT + →', 'Stick ↘'], transfer: ['D + Space', '→ + A', '→ + Hop'],
  retry: ['R', 'View', '↻'], map: ['M', 'Menu', 'Map'], none: ['', '', ''],
};
export type Cue = [key: keyof typeof keys, action: string, timing?: 'soon' | 'now'];
export const cap = (cue: Cue, touch: boolean, pad: boolean) => keys[cue[0]][touch ? 2 : pad ? 1 : 0];

export function pastBox(spot: TestSpot, z: number) {
  return spot.zone !== undefined && z < spot.zone.z - spot.zone.length / 2;
}

// Before the bike moves, show the goal beside the start control. Avoid giving a second
// key to press until the rider is approaching the point where they will actually use it.
const starts: Record<Piece, string> = {
  ramp: 'Ride up the blue ramp to measure your jump',
  gap: 'Build speed to jump the gap',
  ledge: 'Stay between the blue edges',
  curve: 'Ride onto the rail and let it turn the bike',
  landing: 'Aim to land in the green box',
  drop: 'Roll over the edge and land level',
  brake: 'Pedal to the stripe, then stop in the green box',
  rail: 'Ride straight onto the blue rail',
  twin: 'Grind the first rail, then hop right',
  wall: 'Take the angled ramp onto the right wall',
  rollers: 'Build speed on each downslope',
  pipe: 'Carve up one wall and back down the other',
  bank: 'Climb the right bank and turn back down',
  bridge: 'Hop over the break in the bridge',
  steps: 'Ride up or hop over the steps',
  cones: 'Pass the first red block on the left',
  gates: 'Ride between all three pairs of pillars',
  towers: 'Pass close to a pillar for a near miss',
  flat: 'Ride freely or try a braking slide',
  boost: 'Ride over the arrows for a boost',
  spring: 'Crouch on the purple spring for more lift',
  hurdle: 'Hop over the red bar at the yellow stripe',
  duck: 'Crouch to fit under the blue bar',
  seesaw: 'Go fast to launch or brake past the pivot',
  manual: 'Keep the front wheel up over the bumps',
  ice: 'Slide on the ice and release for a boost',
  sweep: 'Ride past the moving red shield',
  shutter: 'Pass under the gate when it lifts',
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

function itemCue(s: RiderState, target: ParkItem): Cue {
  const d = s.z - target.z;
  switch (target.kind) {
    case 'boost': return ['pedal', 'Ride over the blue arrows for speed'];
    case 'spring': return d > 11 ? ['pedal', 'Ride onto the purple pad']
      : ['tuck', 'Hold now to compress the spring', 'now'];
    case 'hurdle': return d <= 10 ? ['hop', 'Tap now to clear the bar', 'now'] : ['hop', 'Tap at the yellow stripe to hop', 'soon'];
    case 'duck': return d > 11 ? ['pedal', 'Ride to the stripe before crouching']
      : ['tuck', 'Hold now to fit under the blue bar', 'now'];
    case 'manual': return !s.manual && (d > 11 || s.speed < 7)
      ? ['pedal', 'Build speed before the bumps']
      : ['trick', 'Hold to wheelie over the bumps'];
    case 'sweep': return ['steer', 'Pass beside the moving red shield'];
    case 'shutter': {
      if (d > 15) return ['pedal', 'Ride toward the moving gate'];
      // Estimate arrival if the rider pedals from here. A constant-speed estimate swings
      // through dozens of gate phases when starting or nearly stopped.
      const accel = Math.min(8, 68 / Math.max(1, s.speed));
      const eta = 2 * d / (s.speed + Math.sqrt(s.speed ** 2 + 2 * accel * d) || 1);
      const h = lift(target, s.runTime + eta);
      if (h > 2) return ['pedal', 'Ride through the open gate'];
      if (h > 1.4 && d < 5 && s.speed > 5) return ['tuck', 'Hold to tuck under the bars'];
      return ['brake', 'Slow down until the gate lifts'];
    }
  }
}

function surfaceCue(s: RiderState, m: Surface): Cue {
  const d = s.z - m.z;
  switch (m.kind) {
    case 'belt': {
      if (Math.abs(s.x - m.x) > m.halfW) return s.x > m.x
        ? ['left', 'Steer left onto the belt'] : ['right', 'Steer right onto the belt'];
      const dir = Math.sign(m.setting);
      if (d > 6) return ['pedal', 'Ride toward the moving arrows'];
      const counter = -s.vx * dir;
      if (d < -m.length + 9) return counter > 4
        ? [dir > 0 ? 'right' : 'left', 'Tap back to straighten up']
        : ['none', 'Let go of steering as you exit'];
      // Leave time for the rider to release the key and the steering to settle.
      if (counter > Math.max(0.6, Math.abs(m.setting) - 4.5)) return ['none', 'Let go of steering to hold this angle'];
      return dir > 0 ? ['left', 'Tap left against the belt'] : ['right', 'Tap right against the belt'];
    }
    case 'seesaw':
      if (d > -7) return ['pedal', 'Keep speed to launch off the end'];
      if (m.fell || s.speed < 3.1 || m.boards[0].deck.slope < m.grade) return ['pedal', 'Ride down the lowered end'];
      return ['brake', 'Brake here to tip the board down'];
    case 'collapse':
      if (m.fell) return ['pedal', 'Ride up the far slope to get out'];
      if (d > 0) return ['pedal', 'Build speed before the first panel'];
      return ['hop', 'Hop ahead of the falling panels'];
    case 'ice':
      if (m.approach) return ['pedal', 'Low grip on the approach · steer early'];
      if (s.drifting) return s.driftT > 0.42 ? ['none', 'Release the brake for a boost']
        : ['brake', 'Hold the slide on the ice'];
      if (s.driftBoostT > 0 || d < -10) return s.vx > 2.3
        ? ['left', 'Steer back to straighten up']
        : ['pedal', 'Pedal off the ice'];
      return d > 3 ? ['pedal', 'Ride up to the ice'] : ['drift', 'Brake and turn right to slide', 'now'];
  }
}

export function coaching(s: RiderState, spot: TestSpot | undefined, line: number | undefined,
  target: ParkItem | undefined, waiting: boolean, surface?: Surface): Cue {
  if (s.mode === 'bail') return ['retry', 'Reset for another try'];
  if (s.mode === 'wall') return ['hop', 'Hop off the wall to land'];
  if (s.mode === 'grind') {
    if (spot?.piece === 'curve' && s.z > spot.end + 15) return ['none', 'Stay on the rail as it bends'];
    if (spot?.piece === 'twin' && s.x < spot.x + 1) return ['transfer', 'Hop right onto the other rail'];
    if (line === 14) return ['hop', 'Hold a direction and hop to the next rail'];
    return ['hop', 'Tap to jump off the rail'];
  }
  if (s.mode === 'air' && (s.airT > 0.09 || s.popped)) {
    if (spot?.piece === 'landing') return ['none', 'Land in the green box'];
    if (s.transferRail) return ['none', 'Release steering to settle on the rail'];
    if (s.trick.name || s.trick.pending.length) return ['none', 'Level the bike for landing'];
    if (s.predLand.valid && s.predLand.t < 0.42) return ['none', 'Keep the wheels level'];
    return ['trick', 'Tap in the air for a bike trick'];
  }
  if (waiting) return ['pedal', spot ? spot.extra === 'ice' ? 'Low grip on the approach · steer early'
    : starts[spot.extra ?? spot.piece] : line === undefined ? 'Start riding' : stations[line].hint];
  if (s.speed < 1 && spot?.piece !== 'brake') return ['pedal', 'Pedal to keep moving'];
  if (surface && (!target || target.z < surface.z)) return surfaceCue(s, surface);
  if (s.drifting && (!target || s.z - target.z > 20)) return s.driftT > 0.42
    ? ['none', 'Release the brake for a boost'] : ['brake', 'Keep the slide going'];
  if (target) return itemCue(s, target);
  if (line !== undefined) {
    const action = (['tuck', 'trick', 'steer', 'steer', 'brake', 'steer', 'hop', 'steer', 'hop', 'trick',
      'steer', 'steer', 'hop', 'trick', 'hop', 'hop', 'steer', 'hop', 'steer', 'right'] as const)[line];
    return [action ?? 'steer', stations[line].hint];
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
      : d > -4 ? ['right', 'Steer right onto the angled ramp', 'now'] : ['none', 'Let go of steering to meet the wall'];
    case 'rollers': {
      const phase = (-d + 1) % 22;
      if (d > 0) return ['pedal', 'Pedal toward the first blue crest'];
      return phase > 11 ? ['tuck', 'Hold on the downslope'] : ['none', 'Release as you climb'];
    }
    case 'pipe': case 'bank': return Math.abs(s.x - spot.x) < 3
      ? ['steer', 'Carve up the blue edge']
      : [s.x > spot.x ? 'left' : 'right', 'Turn back down the bank'];
    case 'bridge': return d < -33 ? ['pedal', 'Ride to the end of the bridge']
      : d < -21 ? ['hop', 'Tap now to clear the gap', 'now'] : ['hop', 'Hop at the yellow stripe', 'soon'];
    case 'steps':
      if (d < -3) return ['pedal', 'Ride up the blue steps'];
      return d > 5 ? ['hop', 'Hop at the yellow stripe or roll up the steps', 'soon']
        : ['hop', 'Tap now to jump the first step', 'now'];
    case 'cones': return ['steer', 'Weave left and right around the red blocks'];
    case 'gates': return ['pedal', 'Stay between the pillars'];
    case 'towers': return ['steer', 'Skim a pillar for a near miss'];
    case 'flat':
      if (s.driftBoostT > 0 || d < 0) return Math.abs(s.vx) > 4
        ? [s.vx > 0 ? 'left' : 'right', 'Steer back to straighten up']
        : ['pedal', 'Ride freely or try a different turn'];
      return s.speed < 12 ? ['pedal', 'Build speed for a slide'] : ['drift', 'Brake and steer right to slide'];
    default: return ['retry', 'Try again or ride on to the next obstacle'];
  }
}
