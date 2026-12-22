// Deterministic rider state (pure data, no three imports).
import type { Collider, Rail, Ring } from '../world/types';
import { DRIFT, GRIND, PHYS, TRICK, WALL } from '../config/tuning';

export interface InputFrame {
  steer: number; // -1 left .. +1 right
  up: number; // pedal (W / RT), 0..1
  down: number; // brake / slide (S / LT), 0..1
  /** Fore-aft lean in the air: -1 nose down .. +1 nose up. The keyboard mirrors S - W; a pad uses the stick. */
  pitch: number;
  heavy: number; // crouch / pump / attack stance, 0..1
  light: boolean;
  lightPressed: boolean;
  lightReleased: boolean;
  trick: boolean;
  trickPressed: boolean;
  style: boolean;
  stylePressed: boolean;
  /** The bike under the rider, -1 left .. +1 right (gamepad right stick X): the air whip on its own axis. 0 hands it to the steer. */
  bikeX: number;
}

export const emptyInput = (): InputFrame => ({
  steer: 0, up: 0, down: 0, pitch: 0, heavy: 0, light: false, lightPressed: false, lightReleased: false,
  trick: false, trickPressed: false, style: false, stylePressed: false, bikeX: 0,
});

export type Mode = 'ground' | 'air' | 'grind' | 'wall' | 'bail';

export type TrickName =
  | 'Barspin' | 'Tailwhip' | 'Tabletop' | 'X-up' | '180' | '360' | '540' | '720' | '900' | '1080'
  | 'Backflip' | 'Frontflip' | 'Double Backflip' | 'Double Frontflip' | 'Banner' | 'Manual';

export interface TrickState {
  /** The bar / frame / hold trick in hand (E), or the Banner. Rotations run beside it. */
  name: TrickName | null;
  t: number;
  dur: number; // 0 = hold trick
  dir: number;
  /** Visual rotations (radians). `yaw` and `pitch` are the flown spin and flip angles. */
  yaw: number;
  pitch: number;
  roll: number;
  fork: number;
  frame: number;
  arms: number;
  /** Driven rotations (F + direction): rate (rad/s, + yaw turns left, + pitch is a backflip) and the direction driving each last tick (-1, 0, +1). */
  yawV: number;
  yawDrive: number;
  pitchV: number;
  pitchDrive: number;
  /** The way the yaw was last driven (-1, 0, +1, as `yawV`): a spin come to rest on a half-turn still knows which way it was going. */
  lastSpinDir: number;
  /** A tapped spin's half-turn (+-PI, rad) it coasts onto and stops at (TRICK.revertTap), 0 when it coasts free. */
  yawGoal: number;
  /** Body english for the rig, 0..1: hands off the bars, feet off the pedals, curled in. */
  hands: number;
  feet: number;
  curl: number;
  /** A buffered press waiting for a free hand: 1 = trick (E), 2 = style (F), and the seconds it has left. */
  queued: number;
  queuedT: number;
  done: TrickName[];
  pending: { name: TrickName; score: number }[];
}

export interface LineState {
  open: boolean;
  sum: number;
  kinds: Set<string>;
  idle: number;
  mult: number;
  repeats: Map<string, number>;
  total: number;
}

export interface RiderState {
  t: number;
  mode: Mode;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  /** Heading: forward = (-sin h, 0, -cos h). Positive turns left. */
  heading: number;
  speed: number;
  lean: number; // + = right
  pitch: number; // + = nose up (visual)
  nx: number; ny: number; nz: number; // ground normal
  stone: boolean;
  tuck: number;
  heavyHeld: number;
  heavyReleaseT: number;
  lightBuffer: number;
  coyote: number;
  airT: number;
  popped: boolean;
  crest: 'none' | 'pop' | 'perfect';
  apexIn: number; // predicted time to next crest apex (s), Infinity if none
  sinceApex: number;
  meanSlope: number;
  relSlopePrev: number;
  carveCharge: number;
  carveSign: number;
  sinceLeanFlip: number;
  pumpStreak: number;
  pumpPhase: number; // accumulates while pumping a face
  pumpGood: number;
  rollerHigh: number;
  slide: number;
  /** Smoothed handlebar command (-1..1) and the path curvature it asks for (1/m, + = right). */
  steerCmd: number;
  curv: number;
  /** Bunny-hop preload: Space pressed on the ground and still held (seconds compressed). */
  preloadArmed: boolean;
  preload: number;
  /** Suspension: compression (0 sagged, 1 bottomed, below 0 topped out) and its rate (1/s). */
  squash: number;
  squashV: number;
  braking: boolean;
  /** Backing up in practice keeps the bike facing forward. Speed stays a magnitude. */
  reversing: boolean;
  brakeHeld: boolean;
  /** Sideways momentum carried by a slippery surface or conveyor, in world m/s. */
  skidX: number;
  /** Brake lever as held (0..1); `braking` is the lever past its bite point outside a slide. */
  brakeLever: number;
  pedaling: boolean;
  pedalPhase: number;
  wheelSpin: number;
  steerAngle: number;
  // power-slide (DRIFT in tuning)
  drifting: boolean;
  /** +1 sliding through a right-hand turn, -1 left. */
  driftDir: number;
  /** Signed slip angle (rad): the bike's body yaws to heading - driftAngle, so the rear kicks out. */
  driftAngle: number;
  driftT: number;
  /** 0..DRIFT.chargeCap, built while the slide is held; spent on the release boost. */
  driftCharge: number;
  /** Cosmetic: counts down from DRIFT.boostShow after a release boost. */
  driftBoostT: number;
  // air
  /** There is no glide (flight is ballistic). `gliding` stays false and `glideCharge` full: the cape, audio and wind still read them. */
  glideCharge: number;
  gliding: boolean;
  entrySpeed: number;
  diving: boolean;
  trimPitch: number;
  /** Lean input held through the take-off (the pedal or brake key): ignored in the air until let go. -1, 0, +1. */
  pitchLatch: number;
  /**
   * Air whip: the bike thrown out under the rider, -1 left .. +1 right (x PHYS.whipYaw / whipRoll
   * radians), and its rate (1/s). Built by a held throw, returned at a finite rate: a real angle the
   * landing reads.
   */
  whip: number;
  whipV: number;
  /** Signed carve (+ turning right) the bike left the ground with, -1..1: a spin the same way spins up faster. */
  lipWindUp: number;
  /** This take-off was a lip scrub (once per take-off), and the seconds its whip is still being thrown. */
  scrubbed: boolean;
  scrubT: number;
  /** The scrub's score is still to come: paid once the flight is more than a skim, dropped if it touches down silently. */
  scrubOwed: boolean;
  /** Sim time (s) the last scrub was thrown: a skim back onto the same ramp's deck carries it on, it is not a second one. */
  scrubAt: number;
  /** Seconds a crooked or fakie landing's slide holds without the brake (the revert's grace). */
  revertT: number;
  /** Render: body yaw (rad, + nose left) a landing left beyond the slip angle (a half-turn landed fakie), unwinding to 0. */
  revertYaw: number;
  predLand: { t: number; x: number; y: number; z: number; nx: number; ny: number; nz: number; valid: boolean };
  // grind
  rail: Rail | null;
  railS: number;
  railDir: number;
  railT: number;
  merlonAcc: number;
  /** Seconds for which the tyres take no coping (after washing or stepping off one on purpose). */
  railLock: number;
  /**
   * Where the front tyre is across the coping (m, + right of travel, from the rail's centre line:
   * the stone's own half-width either side, nothing pulling it back to the middle) and its
   * sideways speed (m/s). Past the edge the bike rides off it.
   */
  railOffset: number;
  railLatV: number;
  /** The rear tyre swung out past the coping's edge (m, signed like railOffset), and how hard it scrapes the arris (0..1). */
  railOverhang: number;
  railScrape: number;
  /**
   * The stone slide: the bike thrown across the coping (rad, + nose right of the line, as
   * `driftAngle` and the whip), its rate (1/s), seconds continuously past GRIND.slideFrom, the
   * charge built while sliding (0..1), seconds pegged at the edge (past GRIND.washTime it washes
   * out), and the snap's cosmetic flash (counts down from GRIND.snapShow).
   */
  railYaw: number;
  railYawV: number;
  railSlideT: number;
  railSlideCharge: number;
  railWashT: number;
  railSnapT: number;
  /** Seconds since the last snap paid (GRIND.snapRecover). */
  railSnapAgo: number;
  /** Heading and pitch shown on the rail, damped toward its chord (its knots never snap the bike or the camera). */
  railHeading: number;
  railPitch: number;
  /** A / D held through a square latch (-1, 0, +1): not a slide until it has been let go. */
  railSteerLatch: number;
  /** Washed off a rail: the drop that follows is a hard landing at worst, never a bail (held until the tyres have stayed down a moment). */
  softLand: boolean;
  /** Rail transfer (Space or RMB + A / D beside a parallel rail): the rail the hop was aimed at (scored as a transfer if it lands there), and seconds that holds. */
  transferRail: Rail | null;
  transferT: number;
  /** The style button held through a transfer's take-off: not a spin until it has been let go. */
  styleLatch: boolean;
  /** A / D held through a hop across off the coping (-1, 0, +1): the direction was the hop's, not air steer, until it is let go. */
  hopSteerLatch: number;
  /** The rail the tyres just left: not taken again until they have risen GRIND.separation clear of its top (a hop), so a roll off its end or its side never catches it again. */
  leftRail: Rail | null;
  /** Stones (cairns, parapet copings) the tyres have tapped this flight: one tap each. Cleared on touching down. */
  tapped: Set<Collider>;
  // wall
  wallT: number;
  wallH: number;
  wallFromRamp: number;
  lastRamp: number;
  /** Bank onto the face, 0 upright .. 1 tyres on the stone: a spring (WALL.bankOmega*), with its rate. */
  wallBank: number;
  wallBankV: number;
  /** Render: how far toward +X of the sim's line the stone the tyres ride on is (m), and the line's yaw (rad). */
  wallFace: number;
  wallYaw: number;
  /** Cosmetic: counts down from WALL.kickShow after a Space kick-out. */
  wallKickT: number;
  /** Lateral speed (m/s) the tyres are still closing on the stone with after an entry; 0 once planted. */
  wallIn: number;
  /** Seconds left in which a hop aimed at the rampart is taken onto it however it arrives. */
  wallSeek: number;
  /** Seconds since a Rampart Crown hop. */
  crownT: number;
  /** 1 while the tyres are on stone, 0 while they arc through the air round a watch turret. */
  wallGrip: number;
  // bail
  bailT: number;
  bailReason: string;
  immune: number;
  safe: { x: number; y: number; z: number; heading: number; speed: number }[];
  // flow & scoring
  flow: number;
  tier: number;
  line: LineState;
  score: number;
  gateChain: number;
  gateLastChain: number;
  ringChain: number;
  /** The chain of the last wind ring flown through (-1 none): consecutive rings of one chain count up. */
  ringLastChain: number;
  /** Wind rings already flown through this run: a respawn behind them does not score them again. */
  collectedRings: Set<Ring>;
  boostT: number;
  /** Canopies and balloons bounced off since the tyres last touched anything solid. */
  bounces: number;
  capBoostT: number;
  /** Seconds left of the rail's raised soft cap (GRIND.capRaise): held while grinding, carried GRIND.capCarry s after. */
  railBoostT: number;
  trick: TrickState;
  manual: boolean;
  draft: boolean;
  shadowed: boolean;
  takeoffZ: number;
  takeoffX: number;
  takeoffMode: Mode | 'loadedSpring';
  stillness: number;
  distance: number;
  bellT: number;
  shake: number;
  landedT: number;
  landGrade: string;
  finished: boolean;
  started: boolean;
  runTime: number;
  zone: number;
  splits: number[];
  gatesPassed: number;
  ringsPassed: number;
}

export function createRiderState(x: number, y: number, z: number, heading: number): RiderState {
  return {
    t: 0, mode: 'ground', x, y, z, vx: 0, vy: 0, vz: 0, heading, speed: 0, lean: 0, pitch: 0,
    nx: 0, ny: 1, nz: 0, stone: false, tuck: 0, heavyHeld: 0, heavyReleaseT: 9, lightBuffer: 0, coyote: 0,
    airT: 0, popped: false, crest: 'none', apexIn: Infinity, sinceApex: 9, meanSlope: 0, relSlopePrev: 0,
    carveCharge: 0, carveSign: 0, sinceLeanFlip: 9, pumpStreak: 0, pumpPhase: 0, pumpGood: 0, rollerHigh: 0, slide: 0,
    steerCmd: 0, curv: 0, preloadArmed: false, preload: 0, squash: 0, squashV: 0, braking: false, brakeLever: 0,
    reversing: false, brakeHeld: false, skidX: 0, pedaling: false, pedalPhase: 0, wheelSpin: 0, steerAngle: 0,
    drifting: false, driftDir: 0, driftAngle: 0, driftT: 0, driftCharge: 0, driftBoostT: 0,
    glideCharge: 1.6, gliding: false, entrySpeed: 0, diving: false, trimPitch: 0, pitchLatch: 0, whip: 0, whipV: 0,
    lipWindUp: 0, scrubbed: false, scrubT: 0, scrubOwed: false, scrubAt: -1e9, revertT: 0, revertYaw: 0,
    predLand: { t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, valid: false },
    rail: null, railS: 0, railDir: 1, railT: 0, merlonAcc: 0, railLock: 0, railOffset: 0, railLatV: 0, railOverhang: 0, railScrape: 0,
    railYaw: 0, railYawV: 0, railSlideT: 0, railSlideCharge: 0, railWashT: 0, railSnapT: 0, railSnapAgo: 9, railHeading: heading, railPitch: 0, railSteerLatch: 0,
    softLand: false,
    transferRail: null, transferT: 0, styleLatch: false, hopSteerLatch: 0, leftRail: null, tapped: new Set(),
    wallT: 0, wallH: 0, wallFromRamp: 9, lastRamp: 9, wallBank: 0, wallBankV: 0, wallFace: 0, wallYaw: 0, wallKickT: 0, wallIn: 0, wallSeek: 0, crownT: 9, wallGrip: 0,
    bailT: 0, bailReason: '', immune: 0, safe: [],
    flow: 0, tier: 0,
    line: { open: false, sum: 0, kinds: new Set(), idle: 0, mult: 1, repeats: new Map(), total: 0 },
    score: 0, gateChain: 0, gateLastChain: -1, ringChain: 0, ringLastChain: -1, collectedRings: new Set(), boostT: 0, bounces: 0, capBoostT: 0, railBoostT: 0,
    trick: {
      name: null, t: 0, dur: 0, dir: 1, yaw: 0, pitch: 0, roll: 0, fork: 0, frame: 0, arms: 0,
      yawV: 0, yawDrive: 0, lastSpinDir: 0, yawGoal: 0, pitchV: 0, pitchDrive: 0, hands: 0, feet: 0, curl: 0, queued: 0, queuedT: 0, done: [], pending: [],
    },
    manual: false, draft: false, shadowed: false, takeoffZ: 0, takeoffX: 0, takeoffMode: 'ground', stillness: 0,
    distance: 0, bellT: 9, shake: 0, landedT: 9, landGrade: '', finished: false, started: false, runTime: 0,
    zone: 0, splits: [], gatesPassed: 0, ringsPassed: 0,
  };
}

/** Snapshot copy for render interpolation (only continuous fields). */
export interface RiderSnapshot {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  heading: number; lean: number; pitch: number; speed: number;
  tuck: number; pedalPhase: number; wheelSpin: number; steerAngle: number;
  nx: number; ny: number; nz: number;
  trickYaw: number; trickPitch: number; trickRoll: number; trickFork: number; trickFrame: number; arms: number;
  /** Wall ride: bank 0 upright .. 1 on the face, 0/1 riding it, the +X offset to the stone (m), the line's yaw, the kick-out whip (1 -> 0). */
  wallRoll: number; wallOn: number; wallFace: number; wallYaw: number; wallKick: number;
  /** 1 tyres on stone, 0 in the air round a turret. */
  wallGrip: number;
  /** Power-slide: signed slip angle (rad), 0/1 drifting, charge, and the release-boost flash (1 -> 0). */
  driftAngle: number; drift: number; driftCharge: number; driftBoost: number;
  /** Suspension compression, air whip (-1..1), 0/1 airborne, 0/1 pedalling, 0/1 manual, 0..1 slide. */
  squash: number; whip: number; air: number; pedal: number; manual: number; slide: number;
  /** 0/1 this air is a lip scrub (its whip lays the bike over more than it turns it); a landing's yaw still unwinding (rad, + nose left). */
  scrub: number; revertYaw: number;
  /** Trick body english, 0..1: hands off, feet off, curled. */
  trickHands: number; trickFeet: number; trickCurl: number;
  /** The rider's own inputs, for the body: handlebar command (-1 left .. +1 right) and the brake lever (0..1, straight braking only). */
  steer: number; brake: number;
  /** Rail: 0/1 on it, the stone slide's angle (rad, + nose right), its charge (0..1), the snap's flash (1 -> 0), and the rear tyre scraping past the coping's edge (0..1). */
  grind: number; railYaw: number; railCharge: number; railSnap: number; railScrape: number;
}

export const emptySnapshot = (): RiderSnapshot => ({
  x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, heading: 0, lean: 0, pitch: 0, speed: 0, tuck: 0, pedalPhase: 0,
  wheelSpin: 0, steerAngle: 0, nx: 0, ny: 1, nz: 0, trickYaw: 0, trickPitch: 0, trickRoll: 0, trickFork: 0, trickFrame: 0, arms: 0,
  wallRoll: 0, wallOn: 0, wallFace: 0, wallYaw: 0, wallKick: 0, wallGrip: 0,
  driftAngle: 0, drift: 0, driftCharge: 0, driftBoost: 0,
  squash: 0, whip: 0, air: 0, pedal: 0, manual: 0, slide: 0, scrub: 0, revertYaw: 0, trickHands: 0, trickFeet: 0, trickCurl: 0,
  steer: 0, brake: 0, grind: 0, railYaw: 0, railCharge: 0, railSnap: 0, railScrape: 0,
});

export function snapshot(s: RiderState, o: RiderSnapshot) {
  o.x = s.x; o.y = s.y; o.z = s.z; o.vx = s.vx; o.vy = s.vy; o.vz = s.vz;
  o.heading = s.heading; o.lean = s.lean; o.pitch = s.pitch; o.speed = s.speed; o.tuck = s.tuck;
  o.pedalPhase = s.pedalPhase; o.wheelSpin = s.wheelSpin; o.steerAngle = s.steerAngle;
  o.nx = s.nx; o.ny = s.ny; o.nz = s.nz;
  o.trickYaw = s.trick.yaw; o.trickPitch = s.trick.pitch; o.trickRoll = s.trick.roll; o.trickFork = s.trick.fork; o.trickFrame = s.trick.frame; o.arms = s.trick.arms;
  o.wallRoll = s.wallBank; o.wallOn = s.mode === 'wall' ? 1 : 0; o.wallFace = s.wallFace; o.wallYaw = s.wallYaw;
  o.wallKick = s.wallKickT > 0 ? s.wallKickT / WALL.kickShow : 0;
  o.wallGrip = s.mode === 'wall' ? s.wallGrip : 0;
  o.driftAngle = s.driftAngle; o.drift = s.drifting ? 1 : 0; o.driftCharge = s.driftCharge;
  o.driftBoost = s.driftBoostT > 0 ? s.driftBoostT / DRIFT.boostShow : 0;
  o.squash = s.squash; o.whip = s.whip; o.air = s.mode === 'air' ? 1 : 0; o.pedal = s.pedaling ? 1 : 0;
  o.manual = s.manual ? 1 : 0; o.slide = s.slide;
  o.scrub = s.scrubbed && s.mode === 'air' ? 1 : 0; o.revertYaw = s.revertYaw;
  o.trickHands = s.trick.hands; o.trickFeet = s.trick.feet; o.trickCurl = s.trick.curl;
  o.steer = s.mode === 'ground' ? s.steerCmd : 0;
  o.brake = (s.mode === 'ground' || s.mode === 'grind') && s.braking ? s.brakeLever : 0;
  const rail = s.mode === 'grind';
  o.grind = rail ? 1 : 0; o.railYaw = s.railYaw; o.railCharge = rail ? s.railSlideCharge : 0;
  o.railSnap = s.railSnapT > 0 ? s.railSnapT / GRIND.snapShow : 0;
  o.railScrape = rail ? s.railScrape : 0;
  return o;
}

const lerpA = (a: number, b: number, t: number) => {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};

/** The bike's yaw off the line as drawn (rad, + nose left): the spin, the whip, a landing's leftover past the slip angle, the slip and the stone slide. */
export const drawnYaw = (sn: RiderSnapshot) =>
  sn.trickYaw - sn.whip * PHYS.whipYaw * (1 - sn.scrub * (1 - TRICK.scrubYaw)) + sn.revertYaw - sn.driftAngle - sn.railYaw;

export function lerpSnapshot(a: RiderSnapshot, b: RiderSnapshot, t: number, o: RiderSnapshot) {
  for (const k in o) {
    const key = k as keyof RiderSnapshot;
    if (key === 'heading' || key === 'pedalPhase' || key === 'wheelSpin' || key === 'trickYaw' || key === 'trickPitch' || key === 'trickRoll' || key === 'trickFork' || key === 'trickFrame') {
      o[key] = lerpA(a[key], b[key], t);
    } else {
      o[key] = a[key] + (b[key] - a[key]) * t;
    }
  }
  // A touchdown hands the spin's yaw over to the slide (`trickYaw` to `driftAngle` + `revertYaw`)
  // a whole turn apart: the same pose, but blended part by part it would swing round through
  // forward. The bike turns the short way between the two ticks.
  const spin = lerpA(a.trickYaw, b.trickYaw, 1) - a.trickYaw;
  const drawn = spin + (drawnYaw(b) - b.trickYaw) - (drawnYaw(a) - a.trickYaw);
  const turn = Math.round(drawn / (Math.PI * 2)) * Math.PI * 2;
  if (turn !== 0) o.revertYaw -= turn * t;
  return o;
}
