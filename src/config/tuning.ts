// Every physics, assist, camera and score number (GAME_DESIGN §2).
const D = Math.PI / 180;

export const SIM_HZ = 120;
export const DT = 1 / SIM_HZ;

/**
 * Ground handling. There is no auto-pedal: the bike moves only under gravity, the pedals (W / RT)
 * and boosts. Steering is a smoothed handlebar command turned into a path curvature, capped by the
 * front wheel's geometry at walking pace and by tyre grip (lateral accel) at speed; lean follows
 * from the turn (atan(a_lat / G)) rather than driving it. Nothing steers the bike but the player.
 */
export const PHYS = {
  G: 14,
  /**
   * Pedalling: constant-torque launch (m/s^2) until power-limited (P / v), spinning out over the
   * last `pedalFade` m/s below `pedalCeil`. A stamp off the line (0 -> 14 m/s in under 2 s) and a
   * ~22 m/s flat-out cadence; past that only gravity, pumps and boosts add speed.
   */
  pedalLaunch: 8.6,
  pedalPower: 76,
  pedalCeil: 25,
  pedalFade: 4,
  /** Downhill soft cap: 34 m/s at Flow tier 0, +3 per tier, 46 at tier 4. Over the cap, drag ramps in quadratically. */
  softCapBase: 34,
  softCapPerTier: 3,
  softCapMax: 46,
  softCapDrag: 0.09,
  /** Rolling resistance (m/s^2), applied at any speed: a gentle grade never creeps a bike off the line. */
  dragConst: 0.22,
  /** At a standstill the rider has a foot down: below `footSpeed` m/s with no pedal, the bike holds against this much pull (m/s^2). */
  footDown: 1.9,
  footSpeed: 0.7,
  /** Aero drag in the air, as a fraction of riding upright (the soft cap applies in the air too). */
  airDrag: 0.7,
  /**
   * The alpine rush: the hill's own grade (the 40 m mean along the line) pulls this much harder
   * downhill than G alone. Climbs and the faces of rollers are plain gravity.
   */
  gravRush: 2.2,
  /**
   * Aero drag (1/m). On the Descent's mean 5.3 degree grade an upright rider coasts to ~28 m/s and
   * the attack stance (Shift) runs on to ~35; the steep pitches carry both into the soft cap.
   */
  dragUpright: 0.00334,
  dragTuck: 0.00208,
  /** Flow thins the air: each tier takes this fraction off the aero drag (tier 4 tucks to ~45 m/s on the mean grade). */
  flowDraft: 0.09,
  dragBrake: 0.006,
  /** Straight-line braking (m/s^2) at full lever; a hard stop from 18 m/s takes ~2 s. */
  brakeDecel: 9,
  /**
   * Visual lean ceiling (the physics never asks for more than atan(grip / G)): `leanMaxSlow` at
   * `leanMaxSlowSpeed` m/s and below, up to `leanMaxLow` at `leanMaxLowSpeed`, easing to
   * `leanMaxHigh` flat out. The turn itself is the curvature, so the ceiling changes no line.
   */
  leanMaxSlow: 26 * D,
  leanMaxSlowSpeed: 3.5,
  leanMaxLow: 48 * D,
  leanMaxHigh: 44 * D,
  leanMaxLowSpeed: 10,
  leanMaxHighSpeed: 30,
  leanTuckScale: 0.8,
  /** Lean follows the turn at this rate (1/s). */
  leanRate: 15,
  /** Handlebar command response (1/s): instant at walking pace, still crisp (~170 ms to 90%) flat out. */
  steerRateLow: 26,
  steerRateHigh: 13.5,
  steerRateLowSpeed: 4,
  steerRateHighSpeed: 38,
  /** Tightest turn radius (m) the front wheel allows: nimble lining-up at low speed. */
  minRadius: 2.4,
  /** Tyre grip as a lateral-acceleration cap (m/s^2): grass at low and high speed, x stone / tuck. */
  latGripLow: 17.5,
  latGripHigh: 15,
  latGripLowSpeed: 10,
  latGripHighSpeed: 40,
  gripStone: 1.08,
  gripTuck: 0.9,
  /** A berm banked into the turn adds this fraction of its slope's gravity to the grip; off-camber takes it away. */
  bermGrip: 0.85,
  /**
   * What the handlebars show (rad). The front wheel's true angle is atan(wheelbase * curvature),
   * invisible at speed, so the bars also turn with the steer command (`barShow` at `barShowSpeed`
   * and above) and flick the other way as the bike tips in (`barCounter` s of lean rate):
   * counter-steer you can see.
   */
  barShow: 0.15,
  barShowSpeed: 20,
  barCounter: 0.03,
  barMax: 0.6,
  /** Legacy grip ratios (camera / render read lean ranges from these). */
  turnRateMax: 2.4,
  lowSpeedTurn: 0.9,
  muGrass: 1.15,
  muTuck: 0.95,
  muStone: 1.3,
  slideScrub: 0.6,
  carveSnapCharge: 0.8,
  carveSnapWindow: 0.25,
  carveSnapMin: 1.2,
  carveSnapMax: 3,
  tuckEngage: 0.14,
  tuckRelease: 0.11,
  /**
   * Pumping. A face is ground steeper or shallower than the 40 m mean grade by `pumpFace` (slope).
   * Crouched (Shift) down a back-side, gravity on that face bites `pumpDown` times harder; standing
   * tall into the next up-face (within `pumpReleaseTime` of letting go) the climb costs only
   * `pumpReleaseBonus` of its gravity, and staying crouched up it costs `pumpUpPenalty` more.
   */
  pumpFace: 0.03,
  pumpDown: 1.6,
  pumpUpPenalty: 1.2,
  pumpReleaseBonus: 0.3,
  pumpReleaseTime: 0.55,
  /** A pumped roller (crouched down its back-side, tall up the next face) kicks the bike on by this much (m/s). */
  pumpKick: 0.45,
  meanGradeTau: 40, // metres low-pass for crest detection
  /**
   * The bike leaves the ground over a crest when the arc it would fly needs more than `liftOff` x G
   * to follow; the attack stance pushes it into the hill (`liftOffTuck`), so Shift stays planted
   * where an upright rider floats.
   */
  liftOff: 1.3,
  liftOffTuck: 2.2,
  /**
   * Soak: a crest whose unpowered arc stays within `soakHeight` m of the ground and is back on it
   * inside `soakTime` s never leaves it: legs and fork extend down the far side (`soakExtend`, 1/s^2).
   */
  soakHeight: 0.22,
  soakTime: 0.4,
  soakExtend: 30,
  /**
   * Skimming: unpopped airtime under `skimTime` s (a meadow crest at speed) keeps the carve alive,
   * the tyres brushing the grass: lateral authority `skimSteer` (m/s^2) instead of `airSteer`.
   */
  skimTime: 0.45,
  skimSteer: 11,
  /** Bunny hop: a quick tap of Space pops `hopSpeed`; holding Space (or Shift) preloads the fork and
   * releasing adds up to `chargeMax` after `chargeTime` s of compression. */
  hopSpeed: 5.8,
  hopNormalMix: 0.7,
  chargeMax: 3.4,
  chargeTime: 0.38,
  chargeMinHold: 0.25,
  /** A Space hold shorter than this is a tap (no preload). */
  tapTime: 0.1,
  crestWindow: 0.14,
  crestPerfect: 0.06,
  crestMul: 1.4,
  crestFwd: 0.05,
  crestPerfectFwd: 0.05,
  releasePop: 3.2,
  /** Rolling off a kicker's lip unpopped still springs the bike up a little (m/s); popped at the lip, more. */
  lipLift: 1.4,
  lipPop: 1.6,
  /**
   * A pop off a ramp already launching the bike upward (sim/step `capRampPop`): from `rampPopVy[0]`
   * to `rampPopVy[1]` m/s of take-off climb, the pop's added rise eases down to at most
   * `rampPopMin + rampPopGain * vy` m/s, about a quarter more air than rolling off the lip.
   */
  rampPopVy: [3, 6] as const,
  rampPopMin: 0.6,
  rampPopGain: 0.2,
  jumpBuffer: 0.13,
  coyote: 0.11,
  gravRise: 12.5,
  gravFall: 16,
  gravDive: 23.8,
  airSteer: 5,
  /** Mid-air lean (W nose down, S nose up) about the flight path: range, response (1/s), and how fast the bike follows (1/s). */
  airTrim: 34 * D,
  airTrimRate: 9,
  airPitchRate: 8,
  /** Hands off, the bike's nose follows this fraction of the flight path's angle. */
  airFollow: 0.65,
  /**
   * Air whip: the bike thrown out sideways under the rider (yaw) and laid over (roll), radians at a
   * full whip (`s.whip` = +-1). It is a real angle: it builds over `whipBuild` s of a held throw (the
   * longer, the deeper) and comes back square at a finite rate, `whipReturn` s from full, so a whip
   * held late lands crooked. The landing reads it (TRICK.square / crooked / sketchy).
   */
  whipYaw: 0.85,
  whipRoll: 0.45,
  whipBuild: 0.36,
  whipReturn: 0.3,
  /** Right stick X (gamepad): the whip's own axis, past this it owns the whip and the left stick only steers. */
  whipStick: 0.12,
  /**
   * Suspension, as one spring (compression 0 = sagged, 1 = bottomed, below 0 = topped out):
   * natural frequency (rad/s), damping ratio, how far the crouch compresses it, the compression
   * rate a landing adds per m/s of impact, and the rebound a hop throws.
   */
  suspOmega: 21,
  suspZeta: 0.42,
  suspCrouch: 0.6,
  suspAir: -0.28,
  suspLand: 3,
  suspPop: 7,
  /** High-speed rumble through the bars and camera: from `rumbleFrom` m/s to full at `rumbleFull`; the attack stance steadies it. */
  rumbleFrom: 26,
  rumbleFull: 46,
  rumble: 0.34,
  rumbleTuck: 0.55,
  groundStickMinAir: 0.12,
  /** An unpopped skim lands silently under this airtime (s) and impact (m/s): no thump for a meadow ripple. */
  skimLandAir: 0.5,
  skimLandImpact: 3.5,
  predictHorizon: 2.5,
  predictStep: 1 / 60,
  wheelOffset: 0.52,
};

/**
 * Power-slide. Brake + steer while grounded at speed whips the rear wheel out: the bike's body yaws
 * `angle` off its travel direction (`heading`), the arc tightens or widens with steer, and letting go
 * of the brake snaps the rear back into grip for a boost. Angles in radians, speeds in m/s.
 */
export const DRIFT = {
  /** Entry: brake (>= `brakeIn`) plus steer (>= `steerIn`) at `minSpeed`, or `carveSpeed` while carving hard. */
  brakeIn: 0.3,
  steerIn: 0.35,
  minSpeed: 7,
  carveSpeed: 6,
  /** Below this the slide stalls out (no boost). */
  exitSpeed: 5.5,
  /** Brake below this counts as released (hysteresis against a trigger's travel). */
  brakeOut: 0.2,
  /** Seconds after a landing before a drift may start. */
  landedMin: 0.12,
  /** Unpopped airtime (s) a slide survives: cresting a roller at speed carries the slide through to the landing. */
  airGrace: 0.8,
  /** Slip angle targets: counter-steer (wide), neutral, steer into the slide (tight). */
  angleMin: 15 * D,
  angleBase: 30 * D,
  angleMax: 42 * D,
  /** Slip-angle response (1/s) going in, and the snap back to grip after release. */
  angleRate: 10,
  snapRate: 16,
  /** Arc turn rate (rad/s) at angleMin and angleMax, capped so lateral accel stays under `latMax` (m/s^2). */
  turnWide: 0.5,
  turnTight: 1.6,
  latMax: 25,
  /** Lean (fraction of the grip carve's max) at angleMin and angleMax. */
  leanWide: 0.5,
  leanTight: 0.95,
  /** Speed scrub (m/s^2) = scrub * (scrubFloor + sin(angle)). Straight braking is ~8.5. */
  scrub: 1.15,
  scrubFloor: 0.3,
  /** Downhill gravity along the slide is multiplied by this. */
  gravAssist: 1.3,
  /** Charge builds over `chargeTime` s at the base angle (deeper = faster), capped at `chargeCap`. */
  chargeTime: 1.0,
  chargeCap: 1.5,
  /** Release boost: committed after `commitT` s with `commitCharge` charge; second tier after `superT` s. */
  commitT: 0.4,
  commitCharge: 0.25,
  superT: 1.0,
  boostMin: 4,
  boostMax: 6,
  /** Charge that earns boostMax. */
  boostFullCharge: 1.25,
  /** Cosmetic: seconds the boost reads as "on" (FOV kick, audio, spray). */
  boostShow: 0.45,
  /** Drift-hop: lateral whip (m/s) toward the inside of the turn, plus extra pop. */
  hopLateral: 2.4,
  hopUp: 0.8,
  /**
   * Crooked landings (TRICK.crooked, a 180 / 540 landed fakie): the bike comes down straight into a
   * slide. Starter charge per radian of the landing's slip angle; for `revertT` s the slide holds
   * without the brake, then (still no brake) the rear swings back into grip at `revertRate` (1/s)
   * with no boost: the revert. The brake held through it is a full slide from there. While the
   * grace runs without the brake, the slide's arc turns at `revertTurn` of its usual rate.
   */
  landCharge: 0.5,
  revertT: 0.3,
  revertRate: 9,
  revertTurn: 0.4,
  /** Render: a landed half-turn (or the slip beyond angleMax) unwinds at this rate (1/s), never slower than `unwindMin` rad/s. */
  unwindRate: 10,
  unwindMin: 3,
  /** Render: the body yaws about this point (m ahead of the bike origin) so the rear swings out. */
  pivotFwd: 0.38,
  /** Render: fraction of the slip angle the fork counter-steers back toward the travel direction. */
  forkFollow: 0.8,
};

export const LANDING = {
  butterAlpha: 9 * D,
  /** Butter is flown: the in-air correction alone lands Clean, the last few degrees are the rider's (W / S). */
  butterAlign: 9 * D,
  cleanAlpha: 22 * D,
  heavyAlpha: 46 * D,
  /** A butter landing turns this much of the impact into speed, on top of the hill's payback (`cleanConvert`). */
  butterConvert: 0.5,
  /** A butter landing's flat kick (m/s): the suspension rebounds into the next pedal stroke. */
  butterBoost: 1.5,
  /**
   * The hill's payback. The air gets plain gravity, not the ground's `PHYS.gravRush`, so a jump down
   * the hill would fall behind rolling it. A Clean (or Butter) landing onto a down-slope turns up to
   * `cleanConvert` of its impact into speed, never more than the rush the ground would have paid over
   * the airtime ((gravRush - 1) x G x the hill's base grade between take-off and touchdown): popping
   * a crest or hitting a jump cleanly costs nothing, and a hop on the flat earns nothing.
   */
  cleanConvert: 0.5,
  heavyLoss: 0.3,
  slamLoss: 0.45,
  bailNormal: 19, // tuned up from 15 so an 8 m wall dismount is survivable
  bailMisalign: 55 * D,
  stompConvert: 0.1,
  /** In-air correction: over the last `assistLead` s the nose is eased this far toward the landing's slope. */
  assistLead: 0.4,
  assistAmount: 0.6,
  /** Pitch matched to the landing within this: the suspension soaks a steeper arrival as Clean. */
  matchAlign: 18 * D,
  /** A matched landing soaks this much vertical speed (m/s) as Clean however steep the arrival angle. */
  matchSoak: 8.5,
  matchConvert: 0.25,
  /**
   * Counter-pump: standing tall out of the crouch (letting go of Shift) within `counterWindow` s
   * before touchdown soaks the landing: `absorbSoften` off the arrival angle and `absorb` of the
   * impact. Staying crouched into a flat landing (no down-slope to pump) hits `pumpSlam` times harder.
   */
  counterWindow: 0.3,
  absorbSoften: 6 * D,
  absorb: 0.8,
  pumpSlam: 1.15,
  pumpSlamAngle: 8 * D,
};

/**
 * There is no glide: flight is ballistic (PHYS.gravRise / gravFall, gravDive under Shift) and Space
 * does nothing in the air. These two numbers only keep sim/trajectory's unused glide branch compiling.
 */
export const GLIDE = {
  gravScale: 1,
  sinkCap: 1e9,
};

/**
 * Grinding: the stone slide on a coping of real width. The keys keep their meaning: the ground has
 * the drift angle, the air the whip, and the coping the slide (`railYaw`), all on A / D. Rolled
 * straight a rail is fast and clean (the rail's own slope with the hill's rush, a little friction,
 * the air, a raised soft cap); W pedals and S brakes as on the grass, and the trick button holds a
 * manual. A / D throw the rear across the coping into a slide that scrubs a little and charges
 * while the front tyre carves across the stone toward that side; squared back up it snaps for a
 * boost, and swung key to key it fishtails, snapping at every pass through the line, weaving inside
 * the coping's width. Held to one side the front tyre runs off that edge (or, pegged, the slide
 * washes out) into the air, its yaw carried on as the whip (a WHIP SLIDE on the grass). Space is a
 * real hop (preload, pop, re-land on the same rail; with A / D beside a twin rail, a transfer; in
 * the last metres, an End Pop); the style button with A / D is the same hop across. Shift is only
 * the crouch, and S held in the air refuses a rail. There is no magnet: the tyres meet the stone
 * where the flight actually crosses its top.
 */
export const GRIND = {
  /**
   * Touchdown: the tyre's path this tick is swept through each coping's top (only while it comes
   * down onto it, relative to the stone's own slope: a hop never takes the rail it is rising off).
   * It may land up to `touchdownMargin` m past either edge (the tyre's own width and a little
   * forgiveness: it lands on the edge), at most `maxAngle` off the line. `lateralKeep` of the
   * arrival's sideways speed carries on across the coping.
   */
  touchdownMargin: 0.13,
  lateralKeep: 0.12,
  /** A tyre found up to this far (m) under the top on the tick it crosses onto it (off a ramp's lip, between two ticks) still lands on it. */
  contactSink: 0.06,
  /** The rail just left is taken again only once the tyres have been this far (m) over its top: a hop comes back down on it, a roll off its end or side never does. */
  separation: 0.04,
  maxAngle: 50 * D,
  /** A latch within `cleanOffset` m of the coping's middle and `cleanAngle` of its line is a CLEAN LATCH. */
  cleanOffset: 0.15,
  cleanAngle: 15 * D,
  /**
   * Across the coping: A / D push the front tyre sideways at `steerAccel` m/s^2 against
   * `lateralDrag` (1/s) of its own sideways speed: a held key settles at steerAccel / lateralDrag
   * (0.8 m/s) within a tenth of a second and reaches a 0.3 m edge from the middle in about 0.5 s,
   * while a fishtail's keys swapped every 0.4 s or quicker weave within about 0.25 m of the middle.
   * A manual steers `manualCarve` as much. Nothing pulls it back to the middle. Past the edge it
   * rides off sideways at the larger of its own sideways speed and `rideOffOut` m/s, `rideOffUp`
   * m/s up.
   */
  steerAccel: 8,
  lateralDrag: 10,
  manualCarve: 0.6,
  rideOffOut: 1.8,
  rideOffUp: 0.6,
  /** The rear tyre (2 x PHYS.wheelOffset behind the front) swung this far (m) past the edge scrapes it at full (sparks, the rear wheel's drop). */
  fullScrape: 0.22,
  cleanBonus: 0.03,
  /** A latch keeps its speed turned onto the rail, a clean one `cleanBonus` more; an angled one at least `latchKeep` of the horizontal speed. */
  latchKeep: 0.96,
  /** Down a rail the hill's rush pulls as it does on the ground (PHYS.gravRush); a climbing rail is plain gravity. */
  gravRush: PHYS.gravRush,
  /** Rolling resistance on the rail (m/s^2): a flat rail is never a brake. */
  friction: 0.1,
  /** The soft cap is this much higher (m/s) on a rail and for `capCarry` s after leaving it. */
  capRaise: 3,
  capCarry: 2.5,
  dropSpeed: 5,
  /**
   * Space on the rail is a real hop: pressed it preloads (as on the ground), let go it pops
   * `exitUp` m/s (plus up to `hopCharge` m/s from a full preload) off the coping into the air,
   * carrying `popSpeed` m/s more along the exit, A / D aiming it up to `exitAim` off the line.
   * Square on a straight rail it comes back down on the same one (the tyres take the stone again
   * only once they are coming down onto it).
   */
  exitUp: 5.5,
  hopCharge: 1.6,
  exitAim: 25 * D,
  /**
   * End Pop: the hop inside the last `endPopDist` m of the rail (or `endPopTime` s of travel, when
   * that is longer: the window does not shrink to a few frames at speed) adds `endPopSpeed` m/s
   * along the exit and `endPopUp` m/s of extra height.
   */
  endPopDist: 3,
  endPopTime: 0.16,
  endPopSpeed: 3.5,
  endPopUp: 1.6,
  /** A hop anywhere else along the rail still carries this much (m/s) along the exit. */
  popSpeed: 1.2,
  /**
   * The stone slide (`railYaw`, rad, + nose right of the line as the drift's slip angle and the
   * air whip). A / D throw the bike across the coping: to `yawFast` in about `yawFastT` s, then it
   * creeps deeper toward `yawMax` over `yawDeepT` s more. Let go, it squares up at `yawReturn` x
   * its own angle per second (never slower than `yawReturnMin` rad/s, about 0.25 s from 30
   * degrees); the other key swings it through the line at `yawCounter` rad/s and on into the other
   * side. A pad's right stick X sets the depth (a half throw holds half the angle).
   */
  yawFast: 30 * D,
  yawFastT: 0.2,
  yawMax: 55 * D,
  yawDeepT: 0.6,
  yawReturn: 4,
  yawReturnMin: 2.1,
  yawCounter: 6,
  /** Steer under this (abs) is no throw: the bike squares up. */
  yawDead: 0.15,
  /** Past `slideFrom` it is a slide: it scrubs `scrub * sin|railYaw|` m/s^2 and builds `railSlideCharge` (to 1 in `chargeTime` s at `yawFast`, deeper faster). */
  slideFrom: 10 * D,
  scrub: 3,
  chargeTime: 0.9,
  /**
   * The snap: a slide held `snapCommit` s or more (a quick fishtail tap counts) and squared back inside `snapAngle` (let go, or
   * swung through the line onto the other side) pays `snapMin` .. `snapMax` m/s by its charge,
   * Flow `snapFlow`, and a cosmetic flash of `snapShow` s. The rear tyre needs a moment to bite
   * again: a snap within `snapRecover` s of the last pays that share of the time since (a fast
   * fishtail is a rhythm, not a rocket).
   */
  snapAngle: 8 * D,
  snapCommit: 0.15,
  snapMin: 2.0,
  snapMax: 3.5,
  snapFlow: [3, 5] as const,
  snapShow: 0.45,
  snapRecover: 2.4,
  /**
   * Pegged within `washBand` of `yawMax` for `washTime` s the slide washes out: the bike drops off
   * the side its nose is over, `washOut` m/s sideways and `washUp` up, keeping `washKeep` of its
   * speed, its yaw carried into the air whip (lands crooked: a WHIP SLIDE), the tyres taking no
   * coping for `washLock` s, the drop a hard landing at worst. Riding off the edge is the same drop.
   */
  washBand: 3 * D,
  washTime: 0.25,
  washOut: 3.4,
  washUp: 1.4,
  washKeep: 0.96,
  washLock: 0.7,
  /** On the merlons within this many seconds of travel of a large turret's drum, a wash-off goes to the wall-walk (at `walkOut`), never into the stone. */
  washTurretLook: 1.7,
  /** No wash-off inside the last this-many seconds of an aqueduct's or the merlons' rail (a gap or a turret past its end): the bike hangs on to its end. */
  washEndLook: 1,
  /**
   * The latch keeps the rider's attitude. The bike's yaw off the rail's line (its travel, whip and
   * spin) under `latchSquare` rolls on straight; out to `latchSlideMax` it lands already sliding at
   * that angle, `latchCharge` charge per radian to start; a half-turn (TRICK.halfWindow) lands a
   * stone revert, seeded at `revertYaw` the way it was spinning with `revertCharge`.
   */
  latchSquare: 8 * D,
  latchSlideMax: 60 * D,
  latchCharge: 0.5,
  revertYaw: 40 * D,
  revertCharge: 0.35,
  /** Heading and pitch shown on the rail are damped toward the rail's chord at these rates (1/s): its 5 m knots never snap the bike or the camera. */
  headingRate: 14,
  pitchRate: 12,
  /** The bike is seen to lean into the slide this far (rad) at `yawMax`, and into a carve across the coping this far at 1.2 m/s sideways. */
  leanShow: 14 * D,
  carveLean: 8 * D,
  /**
   * Rail transfer (Space or the style button with A / D beside a parallel rail): the search looks
   * `transferLook` s ahead for another rail `transferLat` m to the side being steered (at least
   * `transferSteer`), within `transferDy` m of height and `transferAngle` of the line. The hop pops
   * `transferUp` m/s and carries `transferCarry` m/s more along; its sideways throw is solved once,
   * at take-off, for the target's coping `transferShort` x its half-width inside the near edge.
   * From there it is an ordinary flight (the A / D that threw it is not air steer until let go): no
   * pull toward the target, it scores RAIL TRANSFER if it comes down there. A hop that would come
   * down on the target (falling onto it in the rails' own frame) in under `transferMinT` s, or need
   * more than `transferLatMax` m/s sideways to reach it, is not a transfer: it is a plain hop (the
   * style button's is a low one, `transferUp`).
   */
  transferLook: 0.28,
  transferMinT: 0.14,
  transferLatMax: 12,
  transferLat: [1.4, 4.8] as const,
  transferSteer: 0.25,
  transferDy: 1.8,
  transferAngle: 40 * D,
  transferUp: 3.4,
  transferCarry: 1.0,
  transferShort: 0.4,
  /** Stone joints the tyres knock over (m apart): merlons, and the coping stones of a parapet. The knees take `jointKick`, `jointSlide` x more at full slide. */
  merlonPitch: 2.2,
  jointPitch: 3,
  jointKick: 1.2,
  jointSlide: 1.5,
  /**
   * A stretch of merlon rail ends at a large turret. The grind steps off ahead of it, onto the
   * wall-walk behind the merlons, with a hop of `walkUp`: timed to be down on the paving, in the
   * lane between the drum and the curb, `stepOffMargin` m before the turret's crown reaches over
   * the walk. `walkOut` m/s is the sideways throw where there is no bay to aim at.
   */
  stepOffMargin: 1.5,
  walkOut: 5.5,
  walkUp: 2.2,
  walkLock: 0.7,
};

/**
 * Tyre tap (a stone bonk): Space in the air with the tyres just over a cairn's top or a parapet's
 * coping (within `reach` m above it, `below` under it, inside its footprint grown by `margin`)
 * knocks the bike back up off the stone. Up here Space does nothing else. The bounce is absolute,
 * never stacked: vy = clamp(max(vy, 0) x `keepUp` + `popUp`, `popMin`, `popMax`), so tap after tap
 * never climbs. The tap kicks `kick` m/s along (never past the soft cap), compresses the fork
 * (`squash`), and the tyres take no coping for `lock` s so a coping bonk bounces off it. One tap
 * per stone per flight.
 */
export const TAP = {
  reach: 0.85,
  below: 0.25,
  margin: 0.6,
  keepUp: 0.25,
  popUp: 6.2,
  popMin: 5.5,
  popMax: 7.2,
  kick: 0.8,
  squash: 5,
  lock: 0.22,
};

export const WALL = {
  /** Rideable band of the face (m above the wall's foot): above the rubble plinth and its buttress stubs, below the cornice. */
  yMin: 3.1,
  yMax: 9,
  entrySpeed: 13,
  /** Entry window: within `entryDist` m of the wall line, at least `entryMin` m up (a low entry is lifted into the band). */
  entryDist: 2,
  entryMin: 0.4,
  angleMin: 8 * D,
  angleMax: 40 * D,
  /**
   * A hop while carving into the rampart within `hopReach` m goes up the wall: enough pop to clear
   * the plinth by `hopClear` m (the meadow lies below the wall's foot), a shove toward the face
   * (`hopIn`, m/s), and for `seekTime` s the entry takes the bike however it arrives.
   */
  hopReach: 3.6,
  hopClear: 1.1,
  hopUpMax: 11,
  hopIn: 2.6,
  seekTime: 0.9,
  seekAngle: 58 * D,
  /** Entry carries the approach up the face: vertical speed (m/s) from the side-on speed, capped. */
  entryLiftK: 0.6,
  entryLiftMax: 5,
  /** The sim's line: distance (m) of the bike origin from the wall's collision plane (WALL_X). */
  faceGap: 0.45,
  /** Sideways approach onto that line (1/s) after a mid-air entry: on it in ~0.15 s, never a snap. */
  faceRate: 16,
  /** The tyres cross the last of the gap to the stone in about `plantTime` s, and peel off it at `faceOut` (1/s). */
  plantTime: 0.2,
  faceOut: 7,
  /**
   * How long the face holds the bike: gravity starts at `gravStart` x G and ramps to full over
   * `holdSlow` s at `holdSlowSpeed` m/s, `holdFast` s at `holdFastSpeed` and above. Speed is hold.
   */
  gravStart: 0.28,
  holdSlow: 1.3,
  holdFast: 2.7,
  holdSlowSpeed: 13,
  holdFastSpeed: 30,
  /** Steering into the wall climbs it (m/s^2 at `steerSpeed` m/s, scaling with speed); away drops down it. */
  steerVert: 7.5,
  steerSpeed: 22,
  heavyDrop: 3,
  /** Climbing spends this fraction of the height's energy from the forward speed; dropping down the face pays `dropGain` of it back. */
  climbCost: 0.6,
  dropGain: 1.6,
  /** Rolling resistance and aero on the masonry, as a fraction of riding upright on turf. */
  dragConst: 0.05,
  dragK: 0.4,
  kickOut: 7.5,
  kickUp: 5.5,
  /** Speed (m/s) a Space kick-out adds along the line, and the cosmetic whip time (s). */
  kickBoost: 1.5,
  kickShow: 0.5,
  /**
   * Rampart Crown: ridden up over the cornice to within `crownLip` m of the merlon tops, the bike
   * hops (up, in; m/s) over them onto the wall-walk.
   */
  crownLip: 0.2,
  crownUp: 4.2,
  crownIn: 5.4,
  /** Bank spring (render bank 0 -> 1): natural frequency (rad/s) and damping ratio, in and out. */
  bankOmegaIn: 26,
  bankOmegaOut: 15,
  bankZeta: 0.72,
  /** The bank itself: the bike rolls this far from upright (rad), tyres on the stone, rider out over the meadow. */
  bank: 73 * D,
  /**
   * Where the stone the tyres ride on really is: metres behind WALL_X by height above the wall's
   * foot, the proudest masonry per 0.25 m measured off the three fortress_wall_bay models (battered
   * plinth, plumb curtain at +0.99, corbel table from 11.5 m, merlons). [height, offset] pairs.
   */
  faceProfile: [
    [2, 0.76], [2.25, 0.79], [2.5, 0.83], [2.75, 0.86], [3, 0.875], [3.25, 0.905], [3.5, 0.925], [3.75, 0.95], [4, 0.97], [4.25, 0.985], [4.5, 0.99],
    [11.4, 0.99], [11.5, 0.94], [11.75, 0.78], [12, 0.63], [12.25, 0.47], [12.6, 0.47], [12.75, 0.5], [13.5, 0.5], [13.6, 0.53], [14, 0.55],
  ] as const,
  /** Tyre skin clearance off that stone (m): flush, never buried. */
  faceSkin: 0.012,
  /** Tyres within `gripNear` m of stone are on it (dust, sparks, full bank); by `gripFar` they are in the air round a turret. */
  gripNear: 0.015,
  gripFar: 0.1,
  /**
   * The postern doorway of bay C (asset `wallC`): its dressed surround stands at `doorFace` m
   * behind WALL_X from `doorZ0` to `doorZ1` m down the bay, up to `doorTop` m. The line swells over it.
   */
  doorFace: 0.56,
  doorZ0: 10.2,
  doorZ1: 14.4,
  doorTop: 5.3,
  doorEase: 1.2,
  /**
   * Watch turrets (fortress_turret_small): stone radius as a fraction of the collider's, by height
   * above the foot [height, fraction] (flared base, plumb shaft, corbelled crown), and the width of
   * the swell the line takes round one, in shaft radii and at least `watchSigmaMin` m.
   */
  watchProfile: [[1.5, 1.19], [2.7, 1.19], [3.5, 0.835], [11.3, 0.82], [12.2, 1], [14, 1]] as const,
  watchSigma: 1.35,
  watchSigmaMin: 1.5,
  /** ...and at least this many seconds of travel, so the swell never becomes a flick at speed. */
  watchSigmaV: 0.075,
  /** How much of the line's sideways slope the bike yaws with as it swells round a turret. */
  yawFollow: 0.9,
  /** Large turret or wall's end ahead: the ride kicks off `kickLook` s of travel (plus `kickLookMin` m) short of it, sideways at `kickAuto` x kickOut. */
  kickLook: 0.75,
  kickLookMin: 3,
  kickAuto: 1.5,
  draftDist: 3,
  draftDrag: 0.05,
  crownHeight: 10,
};

export const TRICK = {
  barspin: 0.32,
  tailwhip: 0.46,
  /**
   * Rotations (F + a direction) are driven, not committed: holding F with A / D accelerates the
   * spin at `spinAccel` (rad/s^2) up to `spinMax` (rad/s), F with S / W the flip at `flipAccel` up to
   * `flipMax`; the first touch of a direction kicks in `spinKick` / `flipKick` (rad/s) at once, so
   * a tap turns a 180 or a slow 360 (and, on a jump with the air for it, a backflip). Let go and the
   * bike coasts, losing `coastDamp` (a spin) or `flipCoast` (a flip: the whole body is in it) of its
   * rate per second; driving against the turn brakes it. Coasting within `squareWindow` rad of square (or of
   * a half-turn, for a spin inside `halfLead` s of touchdown) the in-air correction eases it in at
   * `rotEase` (1/s).
   */
  spinAccel: 24,
  spinMax: 14,
  spinKick: 2.6,
  flipAccel: 19,
  flipMax: 10,
  flipKick: 4.8,
  coastDamp: 0.9,
  flipCoast: 0.3,
  squareWindow: 40 * D,
  halfLead: 0.35,
  /** A coasting turn slower than this (rad/s) settles back onto the square it just passed; inside `halfLead` of touchdown, slower than `halfSettle` (the rider checks a spin that went a little past fakie). */
  settle: 1.5,
  halfSettle: 4,
  rotEase: 9,
  /**
   * Tap = 180: a spin let go with less than `revertTap` rad turned (a tap, ~0.2 s of drive) coasts
   * onto the half-turn and stops there, never under `revertRate` rad/s on the way, so it lands fakie
   * into a revert on any jump with the air for it instead of drifting on past it into Sketchy.
   * Driven further it coasts free (360, 540, 720 by how long it was held).
   */
  revertTap: 80 * D,
  revertRate: 4.5,
  /** Carve wind-up: a spin started the way the take-off carve was turning spins up this much faster (at a full carve). */
  windUp: 0.32,
  /** The take-off's carve that counts as full: turn rate (rad/s) and lean (rad). */
  windUpOmega: 0.6,
  windUpLean: 0.55,
  completeWindow: 0.2,
  /**
   * Touchdown, by the bike's yaw off its travel (spin residual and whip together): within `square`
   * it lands as flown; to `crooked` (or within `halfWindow` of a half-turn: landed fakie) it lands
   * straight into a slide (DRIFT.landCharge); to `sketchyYaw` Sketchy; past it a bail. A flip
   * within `snapAngle` of square lands; past `crashAngle` it is a bail; between, Sketchy.
   */
  square: 15 * D,
  crooked: 58 * D,
  halfWindow: 40 * D,
  sketchyYaw: 100 * D,
  snapAngle: 50 * D,
  crashAngle: 105 * D,
  /**
   * WHIP SLIDE: a crooked landing the whip did at least `whipSlideShare` of, whipped at least
   * `whipSlideMin` deep (a nudge under TRICK.square lands square and never reads as one).
   */
  whipSlideShare: 0.5,
  whipSlideMin: 22 * D,
  /** X-up: how far the bars cross (rad). */
  xup: 1.4,
  /** Tabletop roll (rad) held, and the seconds a full tabletop or X-up takes to come back square. */
  table: 1.3,
  holdReturn: 0.28,
  /** Touchdown with the bike still laid over (tabletop roll, rad): past `tableHeavy` a grade worse, past `tableSketchy` Sketchy. Bars still crossed past `xupHeavy`: a grade worse. */
  tableHeavy: 0.45,
  tableSketchy: 0.95,
  xupHeavy: 0.8,
  /**
   * Lip scrub: cresting a lip unpopped, crouched (`tuck`) and carving (leaning past `lean` rad or
   * steering past `steer`) with `vy` m/s of throw, the bike is laid flat over it: `shave` of the
   * throw is kept down, and `fwd` of the shaved vertical speed comes back along the line (clamped to
   * `fwdMin..fwdMax` m/s). Shift + A / D can be held the whole way up: on a ramp's deck, or
   * carving (steer past `setupSteer`, or the lean) within `setupApex` s of any other lip, the crouch
   * costs the climb nothing extra (no PHYS.pumpUpPenalty).
   */
  scrubTuck: 0.4,
  scrubLean: 0.18,
  scrubSteer: 0.35,
  scrubVy: 1.8,
  scrubSetupSteer: 0.25,
  scrubSetupApex: 0.35,
  /** A scrub thrown again within this many seconds (a skim back onto the deck) is the same one: no second speed. */
  scrubCarry: 0.3,
  scrubShave: 0.38,
  scrubFwd: 0.5,
  scrubFwdMin: 0.8,
  scrubFwdMax: 1.8,
  /** Seconds the scrub's whip is thrown for (to full in `scrubSnap` s). */
  scrubHold: 0.16,
  scrubSnap: 0.08,
  /** A scrub lays the bike over rather than turning it: only this share of its whip counts as yaw at touchdown. */
  scrubYaw: 0.35,
  /** A trick button pressed while another trick is spinning (or just before take-off) waits this long (s). */
  buffer: 0.28,
  sketchyLoss: 0.25,
  repeatScale: 0.7,
  manualMinSpeed: 6,
  manualDrag: 0.1,
  manualSteer: 0.6,
  /** The nose lifted in a manual (rad). */
  manualPitch: 0.32,
  manualLoopPitch: 18 * D,
};

export const BAIL = {
  headOnSpeed: 6,
  tumble: 0.8,
  respawnBack: 15,
  respawnSpeedFrac: 0.6,
  respawnSpeedMin: 10,
  immunity: 1,
  flowLoss: 40,
};

export const FLOW = {
  tiers: [25, 50, 75] as const,
  gain: {
    butter: 6, crestPop: 4, perfect: 6, grindPerS: 5, wallPerS: 6,
    gate: 4, ring: 2, trickMin: 3, trickMax: 10, carveSnap: 2, rhythm: 5,
    driftPerS: 2.5, driftBoost: 4, superWhip: 7, speedPerS: 0.9,
    /** A popped air landed Clean, and each pumped roller (the rhythm pays again every third). */
    clean: 2, pump: 1,
    /** A lip scrub, a half-turn landed into a revert, a whip landed crooked into a slide. */
    scrub: 3, revert: 4, whipSlide: 4,
    /** Space across to a parallel rail, and a tyre tap off a stone. */
    railTransfer: 4, bonk: 4,
  },
  /**
   * Riding at this speed or faster (m/s) feeds Flow (`gain.speedPerS`, full 8 m/s above), but only
   * up to `passiveCap`: plain fast rolling keeps a little Flow alive, it never climbs the tiers.
   */
  fastSpeed: 30,
  passiveCap: 15,
  /**
   * Flow is earned and kept by riding: on the ground with no line open (nothing expressive for
   * SCORE.lineGap s), Flow above `passiveCap` ebbs at this rate (per s). Endless has its own drain.
   */
  idleDecayPerS: 2.5,
  drainSlowPerS: 4,
  slowSpeed: 12,
  heavyLanding: -5,
  sketchy: -10,
  endlessDrainBase: 1.5,
  endlessDrainPerMin: 0.5,
  stillness: 3,
};

export const SCORE = {
  lineGap: 1.4,
  multPerKind: 0.5,
  multCap: 8,
  airPerS: 10,
  crestPop: 50, perfect: 100,
  butter: 150, clean: 50,
  grindPerS: 30, cleanLatch: 50, endPop: 75, railTransfer: 200, railSnap: 120, bonk: 120,
  /** A stone slide scores this many times the rolling grind per second at full depth. */
  railSlideScore: 1.6,
  wallPerS: 60, crown: 200,
  gateBase: 100, ringBase: 75,
  thread: 100, threadDist: 1.2, threadSpeed: 18,
  barspin: 150, tailwhip: 250, tabletop: 100, tabletopPerS: 80, xup: 80,
  spin180: 120, spin360: 300, spin540: 550, spin720: 800, spin900: 1100, spin1080: 1500,
  backflip: 400, frontflip: 500, doubleFlip: 1200, banner: 100, bannerPerS: 100,
  scrub: 60, revert: 90, whipSlide: 90,
  manualPerS: 20, draftPerS: 15, carveSnap: 25,
  driftPerS: 40, driftBoost: 120, superWhip: 250, driftHop: 60,
};

export const GATES = {
  boost: 3,
  boostTime: 0.5,
  capRaise: 2,
  capTime: 4,
  ringBoost: 2,
  ringRadius: 2.5,
};

export const CAMERA = {
  // speed -> [vFOV, distance, height, lookAhead]. Close and low behind the bike, the lens opening
  // with speed all the way to the 46 m/s cap: the rider stays big in the frame and the ground
  // rushes at the edges.
  table: [
    [0, 54, 3.7, 1.1, 4],
    [14, 62, 4.1, 1.18, 8],
    [24, 70, 4.5, 1.24, 12],
    [34, 77, 4.9, 1.3, 15],
    [46, 83, 5.2, 1.34, 17],
  ] as const,
  posSpring: 11,
  verticalTau: 0.35,
  rollLean: 0.35,
  rollCross: 0.25,
  rollMax: 14 * D,
  rollTau: 0.18,
  fovWiden: 0.6,
  fovNarrow: 1.2,
  lateralLead: 0.08,
  classicHeight: 2.4,
  classicDistance: 6.0,
  carveLean: 0.7,
  carveHold: 0.6,
  carveSpeed: 16,
  carveYaw: 12 * D,
  carveHeight: 0.9,
  carveDist: 3.8,
  /** Power-slide framing: a touch back and up, a small look into the turn, FOV with charge. */
  driftBack: 0.7,
  driftUp: 0.2,
  driftYaw: 7 * D,
  driftFov: 3,
  airPredict: 0.6,
  airRise: 1.2,
  airBack: 1.5,
  airFov: 4,
  grandFov: 42,
  citadelBiasYaw: 9 * D,
  citadelBiasCone: 35 * D,
  citadelBiasTau: 1.5,
  shakeMaxDeg: 0.8,
  shakeMaxPos: 0.04,
  shakeDecay: 1.6,
  openingSweep: 1.6,
  near: 0.1,
  far: 9000,
  hipsFrac: 0.72,
};

/**
 * Where the title card is staged: out on the meadow below The Reveal, the one stretch of the
 * Descent from which the whole Citadel (Mega-Arch, dome, towers) stands clear of the escarpment.
 * From the start line the arch is behind 2.6 km of cliff whatever the camera does.
 */
export const TITLE_VISTA = { x: -95, z: -2413, heading: 0 };

export const CAPE_SIM = {
  cols: 11,
  rows: 15,
  length: 1.05,
  widthTop: 0.42,
  widthBottom: 0.78,
  substeps: 2,
  iterations: 4,
  shearCompliance: 1e-4,
  bendCompliance: 5e-3,
  glideCompliance: 2e-3,
  rho: 1.2,
  cd: 1.6,
  mass: 0.18,
  turbWavelength: 0.5,
  turbAmp: 0.12,
  verticalWindScale: 1.5,
  damping: 0.02,
  /** Clearance the cloth keeps from every collider (m). */
  skin: 0.028,
  /** Collar seated just behind and above the shoulder line (torso frame: dorsal, up). */
  collarBack: 0.04,
  collarUp: 0.02,
  /**
   * The oblique alpine breeze the cape rides: an up-slope wind toward the cliff (+X) with a little
   * lift, growing with speed so the cape always streams off the rider's right/rear shoulder
   * (frames 01 / 06 / 14) instead of trailing edge-on to the chase camera. m/s, and per m/s of speed.
   */
  breeze: [2.7, 0.45, 0.3] as const,
  breezePerSpeed: [0.3, 0.03, 0] as const,
  /** Tangential (skin) drag as a fraction of the normal drag coefficient. */
  skinDrag: 0.3,
  /** Fraction of the breeze left when the wind dies (stillness). */
  breezeStill: 0.2,
  /**
   * Hem. `hemFlutter`: extra turbulence on the last third of the cloth, a shorter wave running
   * across the trailing edge (the sim's part of the ripple). `hemRound` / `hemRoundPow`: how much
   * shorter the corners are cut than the centre line. `hemWave`: amplitude (m) of the render-side
   * travelling ripple at the edge, and how strongly its troughs read as gathered folds.
   */
  hemFlutter: 0.55,
  hemRound: 0.14,
  hemRoundPow: 2.4,
  hemWave: 0.03,
  hemWaveFold: 9,
};

export const ENDLESS = {
  windowRows: 1280,
  chunk: 4,
  aheadRows: 640,
};
