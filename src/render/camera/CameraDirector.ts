// Camera director: a chase rig built in the rider's own moving frame (GAME_DESIGN §1.8).
//
// The camera is never a point chasing the rider through the world: a spring on world position trails
// a moving target by 2v/omega (6 m back and 2.5 m up at 28 m/s with the old 9 rad/s spring), which
// shrank the rider to a tenth of the frame, drowned the speed, and dragged the view to the wrong side
// of every carve. Here the rig is a boom (azimuth, length, height) hung on the rider, and only those
// few numbers are smoothed, so the rider keeps their size and their place at any speed and every
// deliberate move of the camera reads as a move:
//   - the boom trails the travel direction on a damped spring. It never leads a turn and it never
//     reads the steer or the lean: the bike turns and leans first, inside a steady frame, and the
//     camera comes round behind it;
//   - the horizon is level. Leaning, carving, sliding and flying do not roll it; only a wall-ride
//     tips it, a little, while the bike is banked onto the stone;
//   - the lens widens, the boom drops toward the grass and gives a little with every surge and brake;
//   - a slide carries the camera to its outside; a jump lifts it and tips it onto the landing; a
//     wall-ride steps it off the masonry; a landing dips it like a suspension.
// The rider's height is followed by a filter with no lag on a steady grade, so the camera holds its
// line down a slope and the rider visibly works the terrain inside the frame instead of being pinned.
import { PerspectiveCamera, Vector3 } from 'three/webgpu';
import { CAMERA, DRIFT } from '../../config/tuning';
import { CITADEL_PLACEMENT } from '../../config/look';
import { damp, clamp, lerp, wrapAngle, smoothstep } from '../../core/math';
import type { RiderSnapshot, Mode } from '../../sim/RiderState';
import type { Course } from '../../world/Course';
import { WALL_THICK, WALL_X } from '../../world/types';
import { surfaces } from '../../world/course/surfaces';

const D = Math.PI / 180;

/**
 * The chase rig. Speeds in m/s, lengths in m, angles in degrees unless a name says otherwise.
 * (config/tuning's CAMERA keeps the lens limits, the opening sweep and the classic camera.)
 */
export const RIG = {
  /**
   * speed -> [vertical FOV, boom length, height over the ground under the camera, hips' height in
   * the frame (0 top .. 1 bottom)]. Faster is wider, a little further, lower and deeper in the frame:
   * the lens runs 54 -> 76 degrees and the boom 4.5 -> 5.2 m, so the rider stays big at any speed.
   */
  table: [
    [0, 54, 4.5, 1.95, 0.66],
    [12, 60, 4.6, 1.85, 0.67],
    [24, 68, 4.85, 1.65, 0.69],
    [36, 76, 5.2, 1.5, 0.705],
  ] as const,
  /** Lens and boom springs (rad/s): the lens opens quickly and closes slowly, like breath. */
  fovOpen: 4.2,
  fovClose: 2.0,
  boomSpring: 4.5,

  /**
   * Surge: longitudinal acceleration (m/s^2, smoothed over `accelTau` s) lets the boom out and opens
   * the lens; braking closes both. A pedal stamp is ~8, the brake ~-9, a boost saturates it.
   */
  accelTau: 0.12,
  surgeBoom: 0.055,
  surgeBoomMax: 0.85,
  surgeBoomMin: -0.45,
  surgeFov: 0.24,
  surgeFovMax: 4.5,
  surgeFovMin: -2.5,
  /** The surge spring is a little underdamped so a boost overshoots once and settles. */
  surgeSpring: 7.5,
  surgeDamping: 0.72,
  /** Game's `fovKick` (degrees, from gates / pops / drift boosts) reaches the lens in `kickIn` s, x `kickGain`. */
  kickIn: 0.05,
  kickOut: 0.32,
  kickGain: 1.5,

  /**
   * Boom azimuth: the travel direction through two equal lags in a row (a critically damped
   * follow, built so that it cannot overshoot: the boom only ever points where the bike has
   * already pointed). The rate (1/s) runs from `yawSlow` at walking pace to `yawFast` at
   * `yawSpeed[1]` m/s, and `yawAir` in flight. In a steady turn the boom trails by 2 x turn rate /
   * rate: a few degrees in a fast carve, more in a tight slow one, so the bike is seen to turn
   * before the world does. The follow quickens with the square of the trail (`yawLeash`, degrees:
   * twice as quick there), so a walking-pace U-turn cannot leave the camera looking at the bike's flank.
   */
  yawSlow: 6.5,
  yawFast: 12,
  yawSpeed: [3, 20] as const,
  yawAir: 6,
  yawLeash: 12,

  /** Rider height: position and vertical-speed time constants of the lag-free follower. */
  heightTau: 0.16,
  climbTau: 0.22,
  /** How far the rider may run from their place in the frame (hips' height) before the camera tilts after them. */
  frameTop: 0.34,
  frameBottom: 0.8,
  pitchTau: 0.07,
  /** Share of the ground's fall between rider and camera that the camera rides up: 1 = rig parallel to the slope. */
  slopeFollow: 0.8,
  slopeTau: 0.22,
  slopeMax: 0.62,
  /** Crest: metres the ground ahead drops below the bike's tangent -> metres of extra height, so the far side shows. */
  crestLook: [0.55, 6, 22] as const,
  crestGain: 0.4,
  crestMax: 1.4,
  crestTau: 0.3,
  /** Never closer to the grass than this. */
  clearance: 0.55,

  /** The horizon eases onto the wall-ride's tilt and back to level over this long (s). Nothing else rolls it. */
  rollTau: 0.2,

  /**
   * Power-slide: the boom's target turns with the bike's body by this share of the slip angle (the
   * body is yawed into the turn, so the camera comes round to the outside of the arc behind the
   * rear wheel), eases back and up, and the lens opens with charge. It rides the same spring as the
   * rest of the boom, so it arrives as a swing and never as a cut.
   */
  driftSwing: 0.34,
  driftBack: 0.55,
  driftUp: 0.18,
  driftFov: 3,
  driftIn: 0.28,
  driftOut: 0.45,
  swingMax: 16,

  /** Air: taken as a jump once the flight is this long (s); the rig then lifts, backs off and opens. */
  airPredict: 0.5,
  airRise: 0.9,
  airBack: 0.7,
  airFov: 3,
  airIn: 0.3,
  airOut: 0.35,
  /** In flight the rig tips with the trajectory: metres of height per metre of boom per unit of descent slope, clamped. */
  airTilt: 0.7,
  airTiltUp: -0.15,
  airTiltDown: 0.65,
  /** The predicted landing is kept above this height in the frame, as long as the rider stays below `airRiderTop`. */
  landingFrame: 0.8,
  airRiderTop: 0.24,

  /**
   * Wall ride / rail: the camera steps `wallSide` m off the masonry (a rail stays behind the line,
   * the stone slide swinging the boom as a drift does) and drops to `wallHeight` over
   * the tyres' line, so it looks up at the banked rider with the wall running away ahead; the view
   * turns back `wallRecentre` of the side angle (the rider sits right of centre, the meadow and the
   * Citadel fill the left); and the horizon tips a subtle `wallRoll` degrees with the rider's bank,
   * top away from the wall, the one time it leaves level. On the wall the rider's body lies out
   * sideways, so the framing point drops to `wallAnchor` m over the tyres and sits at `wallHips` of
   * the frame.
   */
  wallSide: 3.2,
  wallHeight: 0.55,
  wallRecentre: 0.6,
  wallRoll: 6,
  wallBack: -0.7,
  wallAnchor: 0.35,
  wallHips: 0.62,
  wallIn: 0.22,
  wallOut: 0.38,
  /** The camera stays this far out from the wall face. */
  wallGap: 1.0,

  /** Landing: a suspension dip. Impact speed along the ground normal (m/s) -> downward kick, on a soft spring. */
  thumpKick: 0.4,
  thumpKickMax: 5,
  thumpSpring: 13,
  thumpDamping: 0.5,
  thumpFov: 0.25,

  /**
   * Composition, inside a course `grandeur` hint only (the Reveal): with the Citadel nearly dead
   * ahead the view leans this far toward it, slowly. Everywhere else the view looks straight down
   * the boom.
   */
  citadelCone: 30,
  citadelGain: 0.5,
  citadelMax: 7,
  citadelTau: 1.4,
  /** `grandeur` course hints tighten the lens by this much and dolly back to hold the rider's size: the Citadel grows. */
  grandFov: 9,
  grandTau: 0.9,

  /** Classic camera (C): a plain, higher chase with none of the staging. speed -> FOV. */
  classicFov: [56, 70] as const,
  classicHips: 0.63,

  /** A jump of the rider further than this in one frame is a teleport: the rig re-seats instead of sweeping. */
  teleport: 12,
};

export interface CamInput {
  s: RiderSnapshot;
  mode: Mode;
  airT: number;
  pred: { valid: boolean; t: number; x: number; y: number; z: number };
  apexIn: number;
  gliding: boolean;
  finished: boolean;
  shake: number;
  tier: number;
  course: Course;
  citadel: Vector3;
  classic: boolean;
  sandbox?: boolean;
  side?: boolean;
  dt: number;
  time: number;
}

/** Damped spring state. */
interface Spring { x: number; v: number }

/** Implicit damped spring toward `target`: stable at any dt, exact enough at 30..240 Hz. */
function spring(s: Spring, target: number, omega: number, zeta: number, dt: number) {
  if (dt <= 0) return s.x;
  const f = 1 + 2 * dt * zeta * omega;
  const hoo = dt * omega * omega;
  const hhoo = dt * hoo;
  const inv = 1 / (f + hhoo);
  const x = (f * s.x + dt * s.v + hhoo * target) * inv;
  s.v = (s.v + hoo * (target - s.x)) * inv;
  s.x = x;
  return x;
}

export class CameraDirector {
  readonly cam: PerspectiveCamera;
  private init = false;
  // rider tracking
  private yS = 0;
  private vyS = 0;
  private prevX = 0;
  private prevY = 0;
  private prevZ = 0;
  private prevSpeed = 0;
  private prevMode: Mode = 'ground';
  private prevVel = new Vector3();
  private accel = 0;
  // boom
  private yawLag = 0;
  private boomYaw = 0;
  private swing = 0;
  private dist: Spring = { x: 4.2, v: 0 };
  private height: Spring = { x: 1.9, v: 0 };
  private fov: Spring = { x: 52, v: 0 };
  private surge: Spring = { x: 0, v: 0 };
  private thump: Spring = { x: 0, v: 0 };
  private rise = 0;
  private crest = 0;
  private side = 0;
  private sideSign = -1;
  private dollySide = 1;
  private hips = 0.66;
  // view
  private bias = 0;
  private roll = 0;
  private pitchS = 0;
  private kick = 0;
  private w = { air: 0, drift: 0, wall: 0, rail: 0, grand: 0, finish: 0 };
  /** Opening sweep: -1 = holding the establishing pose; 0..1 sweeping; 1 done. */
  opening = 1;
  private openPos = new Vector3();
  private openYaw = 0;
  private openPitch = 0;
  private openFov = 38;
  private vista = false;
  private vistaTime = 0;
  private readonly still = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** Lens punch in degrees, set by the game on gates, pops and drift boosts; it decays here. */
  fovKick = 0;
  /** A knock through the rig (a rail's stone joint, a latch): the landing's suspension dip, `amount` m/s into it. */
  jolt(amount: number) { this.thump.v -= amount; }
  /**
   * Debug/telemetry: last framing. Angles in radians: `travel` is the rider's direction of travel,
   * `boomYaw` the boom's azimuth, `yaw` the view's (boom + wall side-step + composition), `roll`
   * the horizon's (0 = level).
   */
  readonly last = { hipsY: 0.66, travel: 0, boomYaw: 0, yaw: 0, roll: 0, dist: 0, fov: 0 };

  constructor(aspect: number) {
    this.cam = new PerspectiveCamera(50, aspect, CAMERA.near, CAMERA.far);
    this.cam.rotation.order = 'YXZ';
  }

  /** Hold a posed camera until released: the title vista, or the long-lens opening of a first run. */
  startOpening(course: Course, rider: Vector3, pose: 'title' | 'opening' = 'opening') {
    this.opening = -1;
    this.vista = pose === 'title';
    this.vistaTime = 0;
    const p = shotPose(pose, course, rider);
    this.openPos.copy(p.pos);
    this.openYaw = p.yaw;
    this.openPitch = p.pitch;
    this.openFov = p.fov;
  }
  releaseOpening() { if (this.opening < 0) this.opening = 0; }

  reset(inp: CamInput) { this.init = false; this.update(inp); }

  update(inp: CamInput) {
    const { s, dt, course } = inp;
    // a broken rider state (NaN from the sim) must not poison the rig: hold the last good frame
    if (!(Number.isFinite(s.x + s.y + s.z + s.vx + s.vy + s.vz + s.heading + s.speed + s.lean) && Number.isFinite(dt))) return;
    const sp = s.speed;
    const mode = inp.mode;
    const classic = inp.classic;
    const onGround = mode === 'ground';
    const inAir = mode === 'air';

    // a respawn, a restart or a debug teleport: re-seat rather than sweep across the map
    if (this.init && Math.hypot(s.x - this.prevX, s.y - this.prevY, s.z - this.prevZ) > RIG.teleport) this.init = false;
    const first = !this.init;

    // --- speed -> lens, boom, framing
    const T = RIG.table;
    let i = 0;
    while (i < T.length - 2 && sp > T[i + 1][0]) i++;
    const k = clamp((sp - T[i][0]) / (T[i + 1][0] - T[i][0]), 0, 1);
    let fovT = lerp(T[i][1], T[i + 1][1], k);
    let distT = lerp(T[i][2], T[i + 1][2], k);
    let heightT = lerp(T[i][3], T[i + 1][3], k);
    let hipsT = lerp(T[i][4], T[i + 1][4], k);
    if (classic) {
      fovT = lerp(RIG.classicFov[0], RIG.classicFov[1], smoothstep(0, 34, sp));
      distT = CAMERA.classicDistance;
      heightT = CAMERA.classicHeight;
      hipsT = RIG.classicHips;
    }

    // --- what the rider is doing, as smooth weights
    const w = this.w;
    const predAir = inAir && inp.pred.valid ? inp.airT + inp.pred.t : 0;
    const wantAir = inAir && (predAir > RIG.airPredict || inp.gliding) ? 1 : 0;
    // (a stone slide is staged as the drift is)
    const railSlide = mode === 'grind' ? Math.min(1, Math.abs(s.railYaw) / (30 * D)) : 0;
    const wantDrift = onGround && s.drift > 0.5 ? 1 : railSlide;
    const wantWall = mode === 'wall' ? 1 : 0;
    const wantRail = mode === 'grind' ? 1 : 0;
    const hint = course.hintAt(s.z);
    const wantGrand = hint && hint.kind === 'grandeur' ? 1 : 0;
    if (first) { w.air = wantAir; w.drift = wantDrift; w.wall = wantWall; w.rail = wantRail; w.grand = wantGrand; w.finish = inp.finished ? 1 : 0; }
    w.air = damp(w.air, wantAir, wantAir ? RIG.airIn : RIG.airOut, dt);
    w.drift = damp(w.drift, wantDrift, wantDrift ? RIG.driftIn : RIG.driftOut, dt);
    w.wall = damp(w.wall, wantWall, wantWall ? RIG.wallIn : RIG.wallOut, dt);
    w.rail = damp(w.rail, wantRail, wantRail ? RIG.wallIn : RIG.wallOut, dt);
    w.grand = damp(w.grand, wantGrand, RIG.grandTau, dt);
    w.finish = damp(w.finish, inp.finished ? 1 : 0, 0.6, dt);
    const staged = classic ? 0 : 1;

    // --- rates: surge (m/s^2) and climb, from the drawn snapshots
    if (first) {
      this.accel = 0;
      this.yS = s.y; this.vyS = s.vy;
    } else if (dt > 1e-5) {
      const accRaw = clamp((sp - this.prevSpeed) / dt, -40, 40);
      this.accel = damp(this.accel, accRaw, RIG.accelTau, dt);
      // height follower: predict with the smoothed climb rate, correct toward the rider. On a
      // steady grade the prediction is exact, so the camera never hangs above a descent.
      const climbRaw = clamp((s.y - this.prevY) / dt, -40, 40);
      this.vyS = damp(this.vyS, climbRaw, RIG.climbTau, dt);
      this.yS += this.vyS * dt;
      this.yS = damp(this.yS, s.y, RIG.heightTau, dt);
    }

    // --- landing: a suspension dip from the impact along the ground normal
    if (!first && this.prevMode === 'air' && mode !== 'air' && mode !== 'bail') {
      const pv = this.prevVel;
      const vn = Math.max(0, -(pv.x * s.nx + pv.y * s.ny + pv.z * s.nz));
      const hit = Math.min(RIG.thumpKickMax, vn * RIG.thumpKick);
      this.thump.v -= hit;
      this.kick += hit * RIG.thumpFov;
    }
    if (!first && mode === 'bail' && this.prevMode !== 'bail') this.thump.v -= 1.6;
    const dip = first ? ((this.thump.x = 0), (this.thump.v = 0), 0) : spring(this.thump, 0, RIG.thumpSpring, RIG.thumpDamping, dt);

    // --- surge: the boom lets out and the lens opens with acceleration
    const surgeT = clamp(this.accel * RIG.surgeBoom, RIG.surgeBoomMin, RIG.surgeBoomMax) * staged;
    const surge = first ? ((this.surge.x = 0), (this.surge.v = 0), 0) : spring(this.surge, surgeT, RIG.surgeSpring, RIG.surgeDamping, dt);
    fovT += clamp(this.accel * RIG.surgeFov, RIG.surgeFovMin, RIG.surgeFovMax) * staged;

    // --- staging: slide, flight, wall
    const charge = Math.max(Math.min(1, s.driftCharge / DRIFT.chargeCap), s.railCharge);
    distT += (w.drift * RIG.driftBack + w.air * RIG.airBack + w.wall * RIG.wallBack) * staged;
    heightT += w.drift * RIG.driftUp * staged;
    fovT += (w.drift * RIG.driftFov * charge + w.air * RIG.airFov) * staged;
    heightT = lerp(heightT, RIG.wallHeight, Math.max(w.wall, w.rail * 0.5) * staged);
    if (hint && hint.kind === 'raise') heightT += hint.amount;
    if (inp.sandbox) {
      // See the run-up and the take-off mark over the rider's shoulders. Reserve room
      // for the thumb controls on tall screens and for one line of coaching below.
      const tall = 1 - smoothstep(0.65, 1.15, this.cam.aspect);
      const short = smoothstep(1.8, 2.15, this.cam.aspect);
      distT += 1.55 + tall * 0.46;
      heightT += 1.68;
      fovT = Math.max(fovT, 59) + 8 * tall;
      hipsT = 0.645 - 0.07 * tall - 0.065 * short;
    }
    // grandeur: a longer lens from further back holds the rider's size and brings the Citadel up
    const fovWide = fovT;
    fovT -= RIG.grandFov * w.grand * staged;
    distT *= Math.tan((fovWide * D) / 2) / Math.tan((fovT * D) / 2);

    // --- boom azimuth: trail the travel direction. Nothing here reads the steer, the lean or the
    // turn rate, so the camera cannot move before the bike's path does; it follows the heading the
    // bike has actually taken, through two lags: it starts from rest and it never overshoots.
    const travel = s.heading;
    // the slide: round to the outside by a share of the slip angle (slip + = a right-hand slide, yaw + = left)
    const swingT = clamp(-(s.driftAngle + s.railYaw) * RIG.driftSwing, -RIG.swingMax * D, RIG.swingMax * D) * staged;
    if (first) { this.swing = swingT; this.yawLag = this.boomYaw = travel + swingT; }
    this.swing = damp(this.swing, swingT, Math.abs(swingT) > Math.abs(this.swing) ? RIG.driftIn : RIG.driftOut, dt);
    // (a hop off a meadow crest is still a carve: only a real flight slackens the boom)
    const flying = inAir && wantAir === 1;
    const yawT = travel + this.swing;
    const leash = wrapAngle(yawT - this.boomYaw) / (RIG.yawLeash * D);
    const yawRate = (flying ? RIG.yawAir : lerp(RIG.yawSlow, RIG.yawFast, smoothstep(RIG.yawSpeed[0], RIG.yawSpeed[1], sp))) * (1 + leash * leash);
    const yawK = 1 - Math.exp(-yawRate * dt);
    this.yawLag = wrapAngle(this.yawLag + wrapAngle(yawT - this.yawLag) * yawK);
    this.boomYaw = wrapAngle(this.boomYaw + wrapAngle(this.yawLag - this.boomYaw) * yawK);
    const by = this.boomYaw;
    const fx = -Math.sin(by), fz = -Math.cos(by);
    const rx = Math.cos(by), rz = -Math.sin(by);

    // --- lens and boom springs
    if (first) { this.dist.x = distT; this.dist.v = 0; this.height.x = heightT; this.height.v = 0; this.fov.x = fovT; this.fov.v = 0; this.hips = hipsT; this.kick = 0; }
    const dist = spring(this.dist, distT, RIG.boomSpring, 1, dt) + surge;
    const height = spring(this.height, heightT, RIG.boomSpring, 1, dt);
    const fovBase = spring(this.fov, fovT, fovT > this.fov.x ? RIG.fovOpen : RIG.fovClose, 1, dt);
    this.kick = damp(this.kick, this.fovKick * RIG.kickGain, this.fovKick * RIG.kickGain > this.kick ? RIG.kickIn : RIG.kickOut, dt);
    this.fovKick = damp(this.fovKick, 0, RIG.kickOut, dt);
    let fov = fovBase + this.kick;
    this.hips = damp(this.hips, hipsT, 0.4, dt);

    // --- side step off the wall (always on the rider's right)
    if (mode === 'wall') this.sideSign = -1;
    const sideT = this.sideSign * RIG.wallSide * w.wall * staged;
    this.side = first ? sideT : damp(this.side, sideT, 0.12, dt);
    const side = this.side;

    // --- height of the rig: ride the slope under the boom on the ground, the trajectory in the air
    const gRider = course.heightAt(s.x, s.z, s.y + 1);
    const tailX = s.x - fx * dist, tailZ = s.z - fz * dist;
    let riseT: number;
    if (onGround) {
      const gTail = course.heightAt(tailX, tailZ, s.y + 3);
      riseT = clamp(gTail - gRider, -RIG.slopeMax * dist, RIG.slopeMax * dist) * RIG.slopeFollow;
    } else {
      const vh = Math.max(4, Math.hypot(s.vx, s.vz));
      const fall = clamp(-s.vy / vh, RIG.airTiltUp, RIG.airTiltDown);
      riseT = inAir ? fall * dist * RIG.airTilt + w.air * RIG.airRise * staged : 0;
    }
    // crest: where the ground ahead drops away under the bike's tangent, rise to see the far side
    let crestT = 0;
    if (onGround && !classic) {
      const ahead = clamp(sp * RIG.crestLook[0], RIG.crestLook[1], RIG.crestLook[2]);
      const hx = -Math.sin(travel), hz = -Math.cos(travel);
      const grade = -(s.nx * hx + s.nz * hz) / Math.max(0.3, s.ny);
      const gAhead = course.heightAt(s.x + hx * ahead, s.z + hz * ahead, s.y + 3);
      crestT = clamp((s.y + grade * ahead - gAhead) * RIG.crestGain, 0, RIG.crestMax) * smoothstep(4, 12, sp);
    }
    if (first) { this.rise = riseT; this.crest = crestT; }
    this.rise = damp(this.rise, riseT, inAir ? 0.3 : RIG.slopeTau, dt);
    this.crest = damp(this.crest, crestT, crestT > this.crest ? RIG.crestTau * 0.6 : RIG.crestTau, dt);

    let px = tailX + rx * side;
    let pz = tailZ + rz * side;
    let py = this.yS + height + this.rise + this.crest + dip;
    // keep out of the masonry: on the meadow side of the wall unless the rider is up on the walkway
    const wxCam = course.wallX(pz);
    if (course.wallAt(pz) && s.x < course.wallX(s.z) - 0.2 && py < course.wallTop(pz) + 0.5) px = Math.min(px, wxCam - RIG.wallGap);
    const gCam = course.heightAt(px, pz, py + 2);
    py = Math.max(py, gCam + RIG.clearance);
    if (inp.sandbox && !inp.side) {
      // Cutting across a halfpipe can put a ridge *between* a clear camera
      // and a clear rider. Keep the sightline to the bike above the terrain.
      const y = s.y + 0.65;
      for (let i = 1; i < 12; i++) {
        const t = i / 12;
        const ground = course.hf.heightAt(lerp(s.x, px, t), lerp(s.z, pz, t));
        py = Math.max(py, y + (ground + 0.2 - y) / t);
      }
    }

    // --- view direction
    // yaw: straight along the boom, turned back toward the rider after a side step off the wall
    // (side < 0: the camera stands to the rider's left, so the view turns right, yaw negative)
    const sideYaw = Math.atan2(side, dist) * RIG.wallRecentre;
    // the Citadel, on the one stretch the course stages it (a `grandeur` hint): lean the view a
    // few degrees its way. It is measured off the boom, not off the bike, so steering never moves
    // it on its own; anywhere else the view is exactly the boom's.
    const citBearing = Math.atan2(-(inp.citadel.x - s.x), -(inp.citadel.z - s.z));
    const citDiff = wrapAngle(citBearing - by);
    const biasT = clamp(citDiff * RIG.citadelGain, -RIG.citadelMax * D, RIG.citadelMax * D)
      * (1 - smoothstep(RIG.citadelCone * 0.6 * D, RIG.citadelCone * D, Math.abs(citDiff))) * (1 - w.drift) * (1 - w.wall) * staged * w.grand;
    this.bias = first ? biasT : damp(this.bias, biasT, RIG.citadelTau, dt);
    let yaw = by + sideYaw + this.bias;

    // pitch: the rider's (smoothed) hips sit at their height in the frame; the horizon holds while
    // the rider themself moves inside the frame over rollers, drops and jumps
    const tanHalf = Math.tan((fov * D) / 2);
    const horiz = Math.hypot(s.x - px, s.z - pz);
    const anchorUp = lerp(0.95, RIG.wallAnchor, w.wall * staged);
    const elevAnchor = Math.atan2(this.yS + anchorUp - py, horiz);
    const elevRider = Math.atan2(s.y + anchorUp - py, horiz);
    const hipsFrac = lerp(this.hips, RIG.wallHips, w.wall * staged) - (inAir ? 0.04 * w.air : 0);
    let pitch = elevAnchor + Math.atan((hipsFrac - 0.5) * 2 * tanHalf);
    // flight: tip down until the predicted landing is in the frame, without losing the rider off the top
    if (inAir && inp.pred.valid && w.air > 0.01) {
      const elevLand = Math.atan2(inp.pred.y + 0.3 - py, Math.max(2, Math.hypot(inp.pred.x - px, inp.pred.z - pz)));
      const maxPitch = elevLand + Math.atan((RIG.landingFrame - 0.5) * 2 * tanHalf);
      const minPitch = elevRider + Math.atan((RIG.airRiderTop - 0.5) * 2 * tanHalf);
      if (pitch > maxPitch) pitch = lerp(pitch, Math.max(maxPitch, minPitch), w.air);
    }
    // the rider never leaves their band of the frame
    const top = elevRider + Math.atan((lerp(RIG.frameTop, RIG.airRiderTop, w.air) - 0.5) * 2 * tanHalf);
    const bottom = elevRider + Math.atan((RIG.frameBottom - 0.5) * 2 * tanHalf);
    pitch = clamp(pitch, top, bottom);

    // finish shot: low and to the side, looking up at the arch
    if (w.finish > 0.01) {
      const e = smoothstep(0, 1, w.finish);
      px = lerp(px, s.x + 7, e); py = lerp(py, s.y + 0.5, e); pz = lerp(pz, s.z - 3, e);
      py = Math.max(py, course.heightAt(px, pz, py + 2) + RIG.clearance * 0.8);
      const cx = inp.citadel.x + 85 * CITADEL_PLACEMENT.scale - px, cy = inp.citadel.y + 350 * CITADEL_PLACEMENT.scale - py, cz = inp.citadel.z - pz;
      yaw += wrapAngle(Math.atan2(-cx, -cz) - yaw) * e;
      pitch = lerp(pitch, Math.atan2(cy, Math.hypot(cx, cz)) * 0.7, e);
      fov = lerp(fov, 58, e);
    }

    // roll: the horizon is level. The lean, the carve, the cross slope, a slide and a jump leave
    // it alone; only a wall-ride tips it, with the bike banked onto the stone.
    // (rollT + = the camera's top to the right; a wall on the right banks it left, away from the stone)
    const rollT = w.wall * RIG.wallRoll * this.sideSign * D * staged * (1 - smoothstep(0, 1, w.finish));
    this.roll = first ? -rollT : damp(this.roll, -rollT, RIG.rollTau, dt);
    // off the wall the tilt eases out and then is exactly level again, not asymptotically so
    if (wantWall === 0 && Math.abs(this.roll) < 2e-4) this.roll = 0;

    if (first) this.pitchS = pitch;
    this.pitchS = damp(this.pitchS, pitch, RIG.pitchTau, dt);
    if (inp.sandbox) this.pitchS = clamp(this.pitchS, top, bottom);
    this.init = true;

    let cy = yaw, cp = this.pitchS, cr = this.roll, cf = fov;
    // opening sweep from the establishing composition
    if (this.opening < 1) {
      if (this.opening >= 0) this.opening = Math.min(1, this.opening + dt / CAMERA.openingSweep);
      const e = this.opening < 0 ? 0 : smoothstep(0, 1, this.opening);
      px = lerp(this.openPos.x, px, e); py = lerp(this.openPos.y, py, e); pz = lerp(this.openPos.z, pz, e);
      // Never allow the opening sweep to clip underground through an intervening hill crest
      const gSweep = course.heightAt(px, pz, py + 4);
      py = Math.max(py, gSweep + RIG.clearance);
      cy = this.openYaw + wrapAngle(cy - this.openYaw) * e;
      cp = lerp(this.openPitch, cp, e);
      cr = lerp(0, cr, e);
      cf = lerp(this.openFov, cf, e);
      if (this.vista && this.opening < 0) {
        // Slow lateral dolly with a small crane rise. Orbit the flowers, keeping
        // the skyline nearly locked. Respect the ground along the whole arc.
        if (!this.still) this.vistaTime += dt;
        const t = this.vistaTime * 0.14;
        // A tall viewport needs room above the city for the title and a
        // centred rider below it. Shift the lens only on this held shot.
        const tall = 1 - smoothstep(0.58, 1.18, this.cam.aspect);
        const narrow = 1 - smoothstep(1, 1.72, this.cam.aspect);
        px += 1.18 * Math.sin(t) * (1 - tall) - 2.45 * tall;
        pz += 1.15 * Math.sin(t * 0.68);
        py = Math.max(py + 0.27 * (1 - Math.cos(t)), course.heightAt(px, pz) + RIG.clearance);
        cy += 0.012 * Math.sin(t) + narrow * 0.106 - 0.193 * tall;
        cf += 1.3 * Math.cos(t * 0.68) + 28 * tall;
        cp += 0.279 * tall;
      }
    }

    this.cam.position.set(px, py, pz);
    this.cam.rotation.set(cp, cy, cr, 'YXZ');
    this.cam.fov = cf;
    if (first || !inp.side) this.dollySide = 1;
    if (inp.side) {
      // A lateral dolly shows the wheel contacts and the floor behind the bike.
      // Keep the regular chase rig warm so the rider can cut back mid-jump.
      const narrow = 1 - smoothstep(0.55, 1.3, this.cam.aspect);
      const height = Math.max(s.y, course.hf.heightAt(s.x, s.z));
      let aimX = s.x, aimY = s.y + 1.3, aimZ = s.z - 5;
      let reach = 14 + 2 * narrow, eyeY = height + 7 + 5 * narrow, eyeZ = s.z + 6 + 10 * narrow;
      let lens = 48 + 12 * narrow;
      // Hold a little wider at the moving decks. The pivot and both ends stay
      // fixed in the frame as the rider crosses, so the rotation is visible.
      for (const m of surfaces(course)) {
        if (m.kind !== 'seesaw' && m.kind !== 'collapse') continue;
        const half = m.length / 2, mid = m.z - half;
        const outside = Math.abs(mid - s.z) - half;
        const k = (1 - smoothstep(0, 33, outside)) * (1 - smoothstep(4, 10, Math.abs(s.x - m.x))) * (1 - narrow);
        if (k <= 0) continue;
        const z = clamp(mid, s.z - half, s.z + half);
        const y = m.base + m.grade * (m.z - z);
        aimX = lerp(aimX, m.x, k);
        aimY = lerp(aimY, y + (m.kind === 'seesaw' ? m.setting : 0), k);
        aimZ = lerp(aimZ, z, k);
        reach = lerp(reach, 19, k);
        eyeY = lerp(eyeY, y + 9, k);
        eyeZ = lerp(eyeZ, z + 4, k);
        lens = lerp(lens, clamp(2 * Math.atan((half + 6) / (20 * this.cam.aspect)) / D, 45, 80), k);
      }
      // Check the final boom, including the wider view of moving decks. Choose
      // a side before the wall enters the shot and hold it to avoid rapid cuts.
      const wallX = course.wallX(eyeZ);
      if (course.walls.some(w => s.z - 40 <= w.zTop && Math.max(s.z, eyeZ) >= w.zBot)) {
        if (s.x > course.wallX(s.z) + WALL_THICK / 2) this.dollySide = 1;
        else if (aimX + reach > wallX - RIG.wallGap) this.dollySide = -1;
      }
      const eyeX = aimX + this.dollySide * reach;
      eyeY = Math.max(eyeY, course.heightAt(eyeX, eyeZ, eyeY + 2) + RIG.clearance);
      this.cam.position.set(eyeX, eyeY, eyeZ);
      this.cam.lookAt(aimX, aimY, aimZ);
      this.cam.fov = lens;
      cf = this.cam.fov;
    }
    this.cam.updateProjectionMatrix();
    this.cam.updateMatrixWorld(true);
    this.publish(s.x, s.y, s.z);
    const last = this.last;
    last.hipsY = hipsFrac; last.travel = travel; last.boomYaw = by; last.yaw = cy; last.roll = cr; last.dist = dist; last.fov = cf;

    this.prevX = s.x; this.prevY = s.y; this.prevZ = s.z;
    this.prevSpeed = sp; this.prevMode = mode;
    this.prevVel.set(s.vx, s.vy, s.vz);
  }

  /** What the post chain needs to keep the rider sharp inside the motion blur (render/post/Pipeline). */
  private publish(x: number, y: number, z: number) {
    const p = this.cam.position;
    this.cam.userData.riderDist = Math.max(1, Math.hypot(x - p.x, y + 0.9 - p.y, z - p.z));
  }

  /** Place the camera for a deterministic verification shot. */
  applyShot(name: string, course: Course, rider: Vector3, heading = 0) {
    const p = shotPose(name, course, rider, heading);
    this.cam.position.copy(p.pos);
    this.cam.rotation.set(p.pitch, p.yaw, p.roll, 'YXZ');
    this.cam.fov = p.fov;
    this.cam.updateProjectionMatrix();
    this.cam.updateMatrixWorld(true);
    this.publish(rider.x, rider.y, rider.z);
    this.opening = 1;
    this.init = false;
  }
}

/** Reference shot recipes (GAME_DESIGN §4.3), tuned against the frames. */
export function shotPose(name: string, course: Course, rider: Vector3, heading = 0) {
  const g = (x: number, z: number) => course.heightAt(x, z);
  const pos = new Vector3();
  let yaw = 0, pitch = 0, roll = 0, fov = 50;
  const hz = (fovDeg: number, frac: number) => Math.atan((frac - 0.5) * 2 * Math.tan((fovDeg * D) / 2));
  switch (name) {
    case 'rail':
    case 'railSide':
    case 'railFish':
    case 'railFishSide': {
      // look-dev of the stone slide: from behind and a little left and above the line, or square
      // off its right side, close
      const fx = -Math.sin(heading), fz = -Math.cos(heading), rx = Math.cos(heading), rz = -Math.sin(heading);
      fov = 45;
      if (!name.endsWith('Side')) { pos.set(rider.x - fx * 4.6 - rx * 1.1, rider.y + 2.1, rider.z - fz * 4.6 - rz * 1.1); yaw = heading - 8 * D; pitch = -19 * D; }
      else { pos.set(rider.x + rx * 4.2 + fx * 0.3, rider.y + 1.3, rider.z + rz * 4.2 + fz * 0.3); yaw = heading + 90 * D; pitch = -10 * D; }
      break;
    }
    case 'establishing': {
      // low in the grass behind the rider, tilted well up: the Mega-Arch whole in the upper frame,
      // the escarpment closing the right, the wall on the diagonal (frame 01)
      // The embankment rises sharply on the right. Set up on its valley
      // side and compose against the actual elevation of the contact patch.
      fov = 60;
      pos.set(rider.x - 2.5, 0, rider.z + 11.5);
      pos.y = g(pos.x, pos.z) + 0.9;
      yaw = -7 * D;
      pitch = Math.atan2(rider.y - pos.y, 11.5) + hz(fov, 0.89);
      break;
    }
    case 'title': {
      // The title card (rider at TITLE_VISTA): low in the grass 14.5 m behind the rider and a little
      // uphill. The whole Citadel stands right of centre with the Mega-Arch clear of the escarpment,
      // the cliff closes the right edge, the alpine range sits low on the left, and the upper left
      // third is clean sky for the lettering.
      fov = 51;
      pos.set(rider.x + 2.45, 0, rider.z + 14.5);
      pos.y = g(pos.x, pos.z) + 0.9;
      yaw = 0;
      pitch = hz(fov, 0.78);
      break;
    }
    case 'opening': {
      // First run, at the start line: a long lens from low in the grass 42 m behind the rider, the
      // cliff a dark curtain on the right and the Citadel's spires over the meadow's edge. The
      // camera sweeps from here into the chase.
      fov = 25;
      const az = -8 * D, d = 42;
      pos.set(rider.x - Math.sin(az) * d, 0, rider.z + Math.cos(az) * d);
      pos.y = g(pos.x, pos.z) + 0.75;
      yaw = 5.5 * D;
      const feet = Math.atan2(rider.y - pos.y, d);
      pitch = feet + hz(fov, 0.87);
      break;
    }
    case 'chase': {
      // behind the rear wheel at about hip height, looking a little down and across to the wall:
      // the rider right of centre, the wall on the diagonal with its shadow lying along its foot,
      // and the left of the frame open for the bike's own shadow and the furrow (frame 05)
      fov = 70;
      pos.set(rider.x - 1.5, 0, rider.z + 3.3);
      pos.y = g(pos.x, pos.z) + 1.45;
      yaw = -22 * D;
      pitch = -7 * D;
      roll = -14 * D;
      break;
    }
    case 'wide': {
      fov = 68;
      pos.set(rider.x - 0.4, 0, rider.z + 5.5);
      pos.y = g(pos.x, pos.z) + 1.6;
      yaw = -9 * D;
      pitch = 2 * D;
      roll = 3 * D;
      break;
    }
    case 'air':
    default: {
      // from behind and a little above, tilted up: the rider low in the frame against the whole
      // Mega-Arch, crown included
      fov = 68;
      pos.set(rider.x - 1.5, rider.y + 1.2, rider.z + 6.5);
      yaw = -6 * D;
      pitch = 7 * D;
      break;
    }
  }
  return { pos, yaw, pitch, roll, fov };
}
