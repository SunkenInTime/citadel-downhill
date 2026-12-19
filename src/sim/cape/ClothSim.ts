// The hero cape (GAME_DESIGN §1.7): a 13 x 17 position-based cloth in world space, pinned along
// the collar arc. Pure TypeScript; the render layer feeds anchors and colliders and reads
// positions and fold values.
//
// What keeps it a mantle and never a string:
//  - Battens. Every row carries one-sided minimum-chord constraints across its quarter, half and
//    full width. Cloth may arch, ripple and gather, but a row can no longer roll up into a rope.
//  - Tethers. No particle may be further from its collar pin than the cloth between them is long,
//    so hard acceleration cannot stretch the cape into a rubber band.
//  - A wake, not a wind tunnel. The torso shelters the cloth from the headwind (never from the
//    cross-breeze), and the flow the cloth feels saturates with speed. So the cape always keeps
//    some hang: it drapes over the back, the breeze carries the free half off the right shoulder,
//    and it shows its broad face to a camera that sits level with it instead of lying edge-on.
//  - Coherent waves. The air carries a travelling wave field (phase = k * s - integral of omega)
//    that the cloth follows the way a flag follows a vortex street: a long S, a shorter second
//    crest crossing it on the other diagonal, a flutter along the trailing third, and a steady
//    camber across the width. Phases are integrated, so a change of speed bends the frequency
//    without scrambling the wave.
//  - Paced pins. The renderer poses the rider once a frame and then runs every tick that frame
//    owes. The collar covers that distance at the rider's pace, tick by tick, instead of all of it
//    in the first tick (which used to yank the top rows taut and then crumple them, every frame).
import { QUALITY } from '../../config/quality';

/** Cloth, wind and wave constants of the cape (the sim and CapeView read these, nothing else does). */
export const CAPE_CLOTH = {
  cols: 13,
  rows: 17,
  length: 1.08,
  /**
   * The cut: a yoke. The collar is barely wider than the 0.26 m the anchors pin it to (a soft
   * gather, not a hood of spare cloth at the neck), it widens fast to cover the shoulders, then
   * runs out to the hem: width = top + (bottom - top) * t^yoke.
   */
  widthTop: 0.28,
  widthBottom: 0.9,
  yoke: 0.75,
  /** Two substeps per 120 Hz tick. */
  substeps: 2,
  iterations: 5,
  /** Clearance the cloth keeps from the rider's back and the ground (m), and extra on capsules. */
  skin: 0.03,
  capsulePad: 0.045,
  /**
   * The collar sets the cloth down the back: the first `neckRows` rows may stand no higher up the
   * spine than their own pin, plus `neckRise` m per row. Nothing climbs the neck into a hood.
   */
  neckRows: 5,
  neckRise: [0.012, 0.03] as const,
  /** Velocity kept by cloth resting on the rider (per substep). */
  contactKeep: 0.8,
  /** Drift lost per substep relative to the rider's frame. */
  damping: 0.008,

  // --- per-iteration stiffness: [against stretch, against compression]
  warp: [1, 0.5] as const, // collar to hem
  weft: [1, 0.3] as const, // across (compression eases to `weftSlack` when the air is still)
  weftSlack: 0.06,
  shear: [0.5, 0.12] as const,
  /** Fold resistance across two cells: stiff across the width (it holds the cape open), soft along the length (it lets the S through). */
  bendWeft: 0.45,
  bendWarp: 0.2,
  /**
   * Minimum chord of a row as a fraction of its cloth: quarter, half and full width. `batten` is
   * the cape held open by the wind; `battenRest` is all it keeps in still air, where it is free to
   * hang in pleats. `openAt` is the flow (fraction of the cap) over which one becomes the other.
   */
  batten: [0.965, 0.9, 0.8] as const,
  battenRest: [0.9, 0.76, 0.6] as const,
  openAt: [0.14, 0.55] as const,
  battenK: 0.7,
  tetherSlack: 1.03,
  /**
   * Wool's own bending stiffness at the scale of one cell. The distance constraints above cannot
   * see a single particle pushed out of the cloth's plane (a bend constraint spans it), so in
   * still air, where the weft gives way, a row used to buckle into cell-sized dimples that the
   * sun drew as orange peel. Each substep the cloth's out-of-plane bi-Laplacian is relaxed by this
   * much: a one-cell buckle is gone in a few ticks, the long S-waves (8-9 cells) barely feel it.
   * [still air, held open by the wind].
   */
  dimple: [0.3, 0.1] as const,
  /**
   * The rider's back field is binned at 4 cm and max-dilated: a terraced surface. Cloth resting on
   * it took every terrace as a dent. The sim collides with a smoothed copy, never lower than the
   * real surface by more than this (m), so the cloth still keeps most of its skin off the shirt.
   */
  backSmoothDrop: 0.012,

  // --- air
  /** Normal drag per areal mass (1/m), and the linear floor (m/s) that damps slow cloth. */
  drag: 0.95,
  dragFloor: 1.5,
  /**
   * Skin drag along the cloth, as a fraction of the normal drag. A cape hangs in a plane that holds
   * the cross-breeze, so the normal load alone can never carry it off the shoulder: this is what
   * streams it, and what keeps it in tension like a banner.
   */
  skinDrag: 0.3,
  maxAccel: 120,
  /** Flow the cloth feels: U^2 / (U + knee), then saturating at `cap` (m/s). */
  flowKnee: 4,
  flowCap: 6.8,
  /** Headwind left in the torso's wake, and the distances from the spine where the wake ends (m). */
  wake: 0.25,
  wakeNear: 0.16,
  wakeFar: 0.6,
  /** Air that moves even when nothing else does (m/s): the cloth breathes at a standstill. */
  breathe: 0.7,
  /**
   * Vertical wind the cloth feels per m/s of *change* in the rider's vertical speed: take-off snaps
   * the cape down, the fall floats it up. A steady descent lifts nothing, so on the long downhill
   * the cape keeps its hang instead of rising level with the lens.
   */
  jumpGain: 0.6,
  /** Limits of that wind (m/s), down and up. Up is kept small: over a crest the cape floats, it does not fly up over the rider's head. */
  jumpWind: [-8, 2.6] as const,
  /**
   * How much of the rider's vertical acceleration the cloth is carried with. In the air the rider
   * falls as fast as the cloth does, so a real cape is weightless there: it stops hanging, streams
   * dead level and turns edge-on to the chase camera, which is exactly the string we are rid of.
   * Carried with most of that acceleration the cape keeps most of its weight on the rider's back
   * through every jump and over every roller (and take-off still snaps it down, a quarter as hard).
   */
  vertFollow: 0.75,
  /**
   * Ceiling: past the collar rows the cloth may stand no higher above its own pin than
   * `ceil[0] + ceil[1] * (distance behind it)` m. It may float over a crest; it may not stand up
   * over the rider's head. Glide and updraft raise it by `ceilLift`.
   */
  ceil: [0.07, 0.3] as const,
  ceilLift: 0.5,
  ceilK: 0.6,
  /** Lateral wind per m/s^2 of cornering (s), its lag (s) and its cap as a fraction of the flow. */
  sweep: 0.42,
  sweepLag: 0.14,
  sweepMax: 0.85,
  /** Slow side-to-side wander of the stream (rad). */
  meander: 0.1,

  // --- wave field (fractions of the local flow speed, normal to the cloth)
  s1: { amp: 0.9, lambda: 0.62, skew: 0.7 },
  s2: { amp: 0.5, lambda: 0.36, skew: -1.1 },
  flutter: { amp: 1.0, lambda: 0.3, skew: 2.6, from: 0.58 },
  camber: 0.4,
  lift: 0,
  /** Frequencies (Hz): base + perSpeed * speed, capped. */
  f1: [0.7, 0.085, 3.4] as const,
  f3: [3.2, 0.14, 8.5] as const,

  // --- glide
  /** How much wider the hem cuts while gliding (the cape opens into a wing). */
  glideSpread: 0.55,
  glideMatch: 0.05,
  glideLift: 0.12,
  /** Shape matching may not move a particle faster than this (m/s). */
  matchSpeed: 7,

  // --- render-side hem (CapeView)
  hemRound: 0.14,
  hemRoundPow: 2.4,
  hemWave: 0.012,
};

const K = CAPE_CLOTH;

/**
 * Dorsal height-field in a bone's frame: for a point at (lateral, up) the cloth must stay at least
 * `z` out along the dorsal axis. It is the rider's back as an impenetrable surface: a particle
 * found forward of it is always put back out through the back, never through the chest.
 */
export interface BackField {
  /** Frame origin and unit axes in world space: lateral, up, dorsal (out of the back). */
  o: [number, number, number];
  ax: [number, number, number];
  ay: [number, number, number];
  az: [number, number, number];
  x0: number; y0: number; cell: number; nx: number; ny: number;
  /** Dorsal height per cell (row-major, ny rows of nx). */
  z: Float32Array;
}

export interface CapeDrive {
  /** Collar anchors (world): left, centre, right. */
  al: [number, number, number];
  ac: [number, number, number];
  ar: [number, number, number];
  /** Rider frame: back (points behind the rider), up, right. */
  back: [number, number, number];
  up: [number, number, number];
  right: [number, number, number];
  /** Rider world velocity. */
  vel: [number, number, number];
  /** Velocity of a frozen reference frame (verification shots): anchors still, air still moving. */
  frameVel: [number, number, number];
  /** Ambient wind (world). */
  wind: [number, number, number];
  torsoA: [number, number, number];
  torsoB: [number, number, number];
  torsoR: number;
  /** Dorsal fields (torso, hips). */
  backs: BackField[];
  /** Capsules, 7 floats each: a(3), b(3), radius. World space. */
  capsules: Float32Array;
  capsuleCount: number;
  /** Ellipsoids, 15 floats each: centre(3), three unit axes(9), radii(3). World space. */
  ellipsoids: Float32Array;
  ellipsoidCount: number;
  groundY: number;
  speed: number;
  glide: number; // 0..1
  tuck: number;
  grind: number;
  updraft: number;
  still: number;
  chargeLeft: number; // glide charge fraction remaining
  time: number;
}

/** Constraint kinds. */
const Kind = { Weft: 0, Warp: 1, Shear: 2, BendWeft: 3, BendWarp: 4, Batten: 5, Tether: 6 } as const;

const smooth = (a: number, b: number, x: number) => {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
  return t * t * (3 - 2 * t);
};
const TAU = Math.PI * 2;

/** Smoothed copies of the rider's back fields (they are built once per rider, so cache by array). */
const smoothBacks = new WeakMap<Float32Array, Float32Array>();
function smoothBack(f: BackField): Float32Array {
  let s = smoothBacks.get(f.z);
  if (s) return s;
  const { nx, ny, z } = f;
  let a = new Float32Array(z);
  // two passes of a 3x3 box: the 4 cm terraces become one continuous surface
  for (let pass = 0; pass < 2; pass++) {
    const b = new Float32Array(a.length);
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        let sum = 0, cnt = 0;
        for (let dj = -1; dj <= 1; dj++)
          for (let di = -1; di <= 1; di++) {
            const x = i + di, y = j + dj;
            if (x >= 0 && x < nx && y >= 0 && y < ny) { sum += a[y * nx + x]; cnt++; }
          }
        b[j * nx + i] = sum / cnt;
      }
    a = b;
  }
  for (let k = 0; k < a.length; k++) { const lo = z[k] - K.backSmoothDrop; if (a[k] < lo) a[k] = lo; }
  s = a;
  smoothBacks.set(f.z, s);
  return s;
}
const widthAt = (t: number) => K.widthTop + (K.widthBottom - K.widthTop) * Math.pow(t, K.yoke);

export class ClothSim {
  readonly cols = K.cols;
  readonly rows = K.rows;
  readonly n: number;
  readonly pos: Float32Array;
  readonly prev: Float32Array;
  readonly vel: Float32Array;
  /** 0..1 per particle: how sharply the cloth is folded there. */
  readonly fold: Float32Array;
  readonly invMass: Float32Array;
  /** 0..1: how hard the air is working the cloth (the view scales its hem ripple by it). */
  energy = 0;
  /** The live constants (debug consoles may edit the wind and wave values in place). */
  readonly tuning = CAPE_CLOTH;

  // constraints (struct of arrays)
  private nc = 0;
  private ci!: Uint16Array;
  private cj!: Uint16Array;
  private ci3!: Uint16Array;
  private cj3!: Uint16Array;
  private cWi!: Float32Array;
  private cWj!: Float32Array;
  private ck!: Uint8Array;
  /** Indices of BendWeft / BendWarp constraints for the end-of-step fold pass. */
  private bendIdx!: Uint16Array;
  /** Rest length in the flat pattern, split across / along the cloth so the glide can widen it. */
  private cu!: Float32Array;
  private cv!: Float32Array;
  /** Row (of the lower end) the constraint belongs to, and its scale (batten fraction, tether slack). */
  private cr!: Uint8Array;
  private cs!: Float32Array;
  /** Tethers only: the collar half-width under the pin, which the glide does not widen. */
  private cx!: Float32Array;
  /** Rest length and squared rest length this tick. */
  private cl!: Float32Array;
  private cl2!: Float32Array;
  private cL0!: Float32Array;
  /** Per-iteration stiffness against stretch and against compression (0 = that side is free). */
  private kS!: Float32Array;
  private kC!: Float32Array;

  /** Per-tick precomputed collider caches (avoid recomputing capsule/ellipsoid/back invariants 2000x per tick). */
  private capCache = new Float32Array(8 * 10); // ax,ay,az, bx,by,bz, invL2, r, r2, pad
  private capN = 0;
  private elCache = new Float32Array(4 * 18); // cx,cy,cz, ax(3), ay(3), az(3), r0,r1,r2, invR0,invR1,invR2
  private elN = 0;
  private backZ: Float32Array[] = [];
  private backFlat = new Float32Array(4 * 16); // o(3), ax(3), ay(3), az(3), x0, y0, cell, invCell
  private backDim = new Int32Array(4 * 2);     // nx, ny
  private backN = 0;
  private nearFlow = [0, 0, 0];
  private farFlow = [0, 0, 0];

  /** Rest offsets in the rider frame (right, up, back): the hanging pattern and the glide wing. */
  private wing: Float32Array;
  private hang: Float32Array;
  /** Collar anchors (left, centre, right) the pins were last set to: where the cloth 'is' until the next tick. */
  readonly anchorPrev = new Float32Array(9);
  private acc: Float32Array;
  private shelter: Float32Array;
  private touch: Uint8Array;
  private triW: Float32Array;
  /** unDimple scratch: per-particle normal and out-of-plane Laplacian. */
  private dnrm: Float32Array;
  private dlap: Float32Array;
  /** Per quad: rest triangle area, the three wave phases at rest, and their envelopes. */
  private qArea: Float32Array;
  private qP1: Float32Array;
  private qP2: Float32Array;
  private qP3: Float32Array;
  private qE: Float32Array;
  private qF: Float32Array;
  private qStatic: Float32Array;
  private qWave: Float32Array;
  private rowS: Float32Array;
  private rowK: Float32Array;
  private tmp = [0, 0, 0];
  private spine = [0, 1, 0];
  private initialised = false;
  // integrated phases and filters
  private ph1 = 0;
  private ph2 = 1.3;
  private ph3 = 0.4;
  private phM = 0;
  private phG = 0;
  private spread = 0;
  /** 0 in still air (the cape hangs in pleats) .. 1 held open by the wind. */
  private open = 0;
  private bat = [0, 0, 0];
  private velPrev = [0, 0, 0];
  private accLat = [0, 0, 0];
  private vyLP = 0;
  /** The rider's vertical acceleration, lightly smoothed (it arrives once a frame). */
  private accY = 0;
  private ceilSlope = 0.3;
  // --- pacing. The renderer poses the rider once a frame and then runs however many 120 Hz ticks
  // that frame owes: two at 60 fps, one or two at 90, none on some frames at 144. The pose is the
  // rider at the *end* of the frame; a tick that ends `owed` seconds short of it must pin the
  // collar where the rider was then, `owed` seconds of travel back. So the pins move at the
  // rider's own velocity whatever the frame rate, and the colliders (posed for the end of the
  // frame) are met through the same `lag`.
  private seenTime = NaN;
  private owed = 0;
  private pinTo = new Float32Array(9);
  private lag = [0, 0, 0];

  constructor() {
    const { cols, rows } = this;
    this.n = cols * rows;
    const n = this.n;
    this.pos = new Float32Array(n * 3);
    this.prev = new Float32Array(n * 3);
    this.vel = new Float32Array(n * 3);
    this.fold = new Float32Array(n);
    this.invMass = new Float32Array(n);
    this.wing = new Float32Array(n * 3);
    this.hang = new Float32Array(n * 3);
    this.acc = new Float32Array(n * 3);
    this.shelter = new Float32Array(n).fill(1);
    this.touch = new Uint8Array(n);
    this.triW = new Float32Array(n);
    this.dnrm = new Float32Array(n * 3);
    this.dlap = new Float32Array(n);
    this.rowS = new Float32Array(rows).fill(1);
    this.rowK = new Float32Array(rows).fill(1);
    for (let r = 0; r < rows; r++) {
      const t = r / (rows - 1);
      const w = widthAt(t);
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const u = c / (cols - 1) - 0.5;
        this.invMass[i] = r === 0 ? 0 : 1;
        // hanging layout (right, up, back)
        this.hang[i * 3] = u * w;
        this.hang[i * 3 + 1] = -t * K.length;
        this.hang[i * 3 + 2] = 0.12 + 0.05 * t;
        // glide wing: a canopy off the shoulders, falling away behind so its whole upper face is turned
        // to the chase camera; the crown billows, the tips reach wide and hang low
        const un = 2 * u;
        this.wing[i * 3] = u * w * (1 + K.glideSpread * t);
        this.wing[i * 3 + 1] = -0.3 * t + 0.11 * Math.sin(Math.PI * t) - 0.26 * un * un * t;
        this.wing[i * 3 + 2] = 0.1 + t * K.length * 0.88;
      }
    }
    // --- constraints
    const I: number[] = [], J: number[] = [], Kd: number[] = [], U: number[] = [], V: number[] = [], R: number[] = [], S: number[] = [], X: number[] = [];
    const add = (i: number, j: number, kind: number, scale = 1) => {
      const du = Math.abs(this.hang[i * 3] - this.hang[j * 3]);
      const dv = Math.hypot(this.hang[i * 3 + 1] - this.hang[j * 3 + 1], this.hang[i * 3 + 2] - this.hang[j * 3 + 2]);
      I.push(i); J.push(j); Kd.push(kind); U.push(du); V.push(dv); S.push(scale);
      R.push(Math.max(Math.floor(i / cols), Math.floor(j / cols)));
      X.push(kind === Kind.Tether ? Math.abs(this.hang[i * 3]) : 0);
    };
    const q = (cols - 1) / 4, half = (cols - 1) / 2;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (c + 1 < cols) add(i, i + 1, Kind.Weft);
        if (r + 1 < rows) add(i, i + cols, Kind.Warp);
        if (c + 1 < cols && r + 1 < rows) { add(i, i + cols + 1, Kind.Shear); add(i + 1, i + cols, Kind.Shear); }
        if (c + 2 < cols) add(i, i + 2, Kind.BendWeft);
        if (r + 2 < rows) add(i, i + 2 * cols, Kind.BendWarp);
      }
    for (let r = 1; r < rows; r++) {
      const o = r * cols;
      // battens: `scale` holds which span it is (0 quarter, 1 half, 2 full), read in restLengths
      for (let k = 0; k < 4; k++) add(o + Math.round(k * q), o + Math.round((k + 1) * q), Kind.Batten, 0);
      add(o, o + half, Kind.Batten, 1);
      add(o + half, o + cols - 1, Kind.Batten, 1);
      add(o, o + cols - 1, Kind.Batten, 2);
      for (let c = 0; c < cols; c++) if (r > 1) add(c, o + c, Kind.Tether, K.tetherSlack);
    }
    this.nc = I.length;
    this.ci = Uint16Array.from(I); this.cj = Uint16Array.from(J); this.ck = Uint8Array.from(Kd);
    this.ci3 = new Uint16Array(this.nc);
    this.cj3 = new Uint16Array(this.nc);
    this.cWi = new Float32Array(this.nc);
    this.cWj = new Float32Array(this.nc);
    const bends: number[] = [];
    for (let k = 0; k < this.nc; k++) {
      this.ci3[k] = this.ci[k] * 3;
      this.cj3[k] = this.cj[k] * 3;
      const wi = this.invMass[this.ci[k]], wj = this.invMass[this.cj[k]];
      const w = wi + wj;
      if (w > 0) { this.cWi[k] = wi / w; this.cWj[k] = wj / w; }
      if (this.ck[k] === Kind.BendWeft || this.ck[k] === Kind.BendWarp) bends.push(k);
    }
    this.bendIdx = Uint16Array.from(bends);
    this.cu = Float32Array.from(U); this.cv = Float32Array.from(V); this.cr = Uint8Array.from(R); this.cs = Float32Array.from(S); this.cx = Float32Array.from(X);
    this.cl = new Float32Array(this.nc);
    this.cl2 = new Float32Array(this.nc);
    this.cL0 = new Float32Array(this.nc);
    for (let k = 0; k < this.nc; k++) this.cL0[k] = Math.sqrt(U[k] * U[k] + V[k] * V[k]);
    this.kS = new Float32Array(this.nc);
    this.kC = new Float32Array(this.nc);
    for (let k = 0; k < this.nc; k++) {
      switch (this.ck[k]) {
        case Kind.Weft: this.kS[k] = K.weft[0]; this.kC[k] = K.weft[1]; break;
        case Kind.Warp: this.kS[k] = K.warp[0]; this.kC[k] = K.warp[1]; break;
        case Kind.Shear: this.kS[k] = K.shear[0]; this.kC[k] = K.shear[1]; break;
        case Kind.BendWeft: this.kC[k] = K.bendWeft; break;
        case Kind.BendWarp: this.kC[k] = K.bendWarp; break;
        case Kind.Batten: this.kC[k] = K.battenK; break;
        default: this.kS[k] = 1; // tether: only ever too long
      }
    }
    // --- per quad: rest area and the wave field's fixed part
    const nq = (cols - 1) * (rows - 1);
    this.qArea = new Float32Array(nq); this.qP1 = new Float32Array(nq); this.qP2 = new Float32Array(nq); this.qP3 = new Float32Array(nq);
    this.qE = new Float32Array(nq); this.qF = new Float32Array(nq); this.qStatic = new Float32Array(nq); this.qWave = new Float32Array(nq);
    for (let r = 0; r < rows - 1; r++)
      for (let c = 0; c < cols - 1; c++) {
        const k = r * (cols - 1) + c;
        const v = (r + 0.5) / (rows - 1), un = (2 * (c + 0.5)) / (cols - 1) - 1;
        const s = v * K.length;
        const w = widthAt(v);
        this.qArea[k] = 0.5 * (w / (cols - 1)) * (K.length / (rows - 1));
        this.qP1[k] = (TAU * s) / K.s1.lambda + K.s1.skew * un;
        this.qP2[k] = (TAU * s) / K.s2.lambda + K.s2.skew * un;
        this.qP3[k] = (TAU * s) / K.flutter.lambda + K.flutter.skew * un;
        // the S grows from nothing at the collar; the flutter lives on the trailing third, corners most
        this.qE[k] = Math.pow(v, 1.1);
        const h = smooth(K.flutter.from, 1, v);
        this.qF[k] = h * h * (0.65 + 0.35 * Math.abs(un));
        // camber: crown up, selvedges down (a pair of trailing vortices off the shoulders)
        this.qStatic[k] = smooth(0.04, 0.4, v) * Math.cos(Math.PI * un);
      }
    // every vertex gets the mean of its triangles' loads, so the selvedge is driven like the middle
    const cnt = new Float32Array(n);
    for (let r = 0; r < rows - 1; r++)
      for (let c = 0; c < cols - 1; c++) {
        const i0 = r * cols + c;
        cnt[i0] += 1; cnt[i0 + 1] += 2; cnt[i0 + cols] += 2; cnt[i0 + cols + 1] += 1;
      }
    for (let i = 0; i < n; i++) this.triW[i] = 1 / cnt[i];
  }

  private anchorAt(c: number, k: number, out: number[]) {
    // shallow arc through left, centre, right (quadratic), blended between the pins' last place and this tick's by k
    const u = c / (this.cols - 1);
    const b0 = (1 - u) * (1 - u), b1 = 2 * u * (1 - u), b2 = u * u;
    // quadratic through points: P(u) with P(0)=L, P(.5)=C, P(1)=R -> control = 2C - (L+R)/2
    const to = this.pinTo;
    for (let a = 0; a < 3; a++) {
      const ctrl = 2 * to[3 + a] - 0.5 * (to[a] + to[6 + a]);
      const cur = b0 * to[a] + b1 * ctrl + b2 * to[6 + a];
      const pl = this.anchorPrev[a], pc = this.anchorPrev[3 + a], pr = this.anchorPrev[6 + a];
      const pctrl = 2 * pc - 0.5 * (pl + pr);
      const prv = b0 * pl + b1 * pctrl + b2 * pr;
      out[a] = prv + (cur - prv) * k;
    }
  }

  /** Precompute per-tick capsule, ellipsoid, and back-field invariants once instead of per-particle per-iteration. */
  private prepColliders(d: CapeDrive) {
    const m = K.skin;
    const cp = d.capsules;
    const cn = d.capsuleCount;
    if (cn * 10 > this.capCache.length) this.capCache = new Float32Array(cn * 10);
    const cc = this.capCache;
    const acY = d.ac[1];
    for (let k = 0; k < cn; k++) {
      const o = k * 7, c = k * 10;
      const ax = cp[o], ay = cp[o + 1], az = cp[o + 2];
      const bx = cp[o + 3] - ax, by = cp[o + 4] - ay, bz = cp[o + 5] - az;
      const l2 = bx * bx + by * by + bz * bz;
      const drop = acY - (ay > cp[o + 4] ? ay : cp[o + 4]);
      const r = cp[o + 6] + m + K.capsulePad * smooth(0.2, 0.42, drop);
      cc[c] = ax; cc[c + 1] = ay; cc[c + 2] = az;
      cc[c + 3] = bx; cc[c + 4] = by; cc[c + 5] = bz;
      cc[c + 6] = l2 > 1e-9 ? 1 / l2 : 0;
      cc[c + 7] = r; cc[c + 8] = r * r;
    }
    this.capN = cn;

    const el = d.ellipsoids;
    const en = d.ellipsoidCount;
    if (en * 18 > this.elCache.length) this.elCache = new Float32Array(en * 18);
    const ec = this.elCache;
    for (let k = 0; k < en; k++) {
      const o = k * 15, c = k * 18;
      for (let j = 0; j < 12; j++) ec[c + j] = el[o + j];
      const r0 = el[o + 12] + m + K.capsulePad, r1 = el[o + 13] + m, r2 = el[o + 14] + m;
      ec[c + 12] = r0; ec[c + 13] = r1; ec[c + 14] = r2;
      ec[c + 15] = 1 / r0; ec[c + 16] = 1 / r1; ec[c + 17] = 1 / r2;
    }
    this.elN = en;

    const bn = d.backs.length;
    this.backZ.length = bn;
    if (bn * 16 > this.backFlat.length) this.backFlat = new Float32Array(bn * 16);
    if (bn * 2 > this.backDim.length) this.backDim = new Int32Array(bn * 2);
    const bf = this.backFlat, bd = this.backDim;
    for (let k = 0; k < bn; k++) {
      const f = d.backs[k];
      this.backZ[k] = smoothBack(f);
      const b = k * 16;
      bf[b] = f.o[0]; bf[b + 1] = f.o[1]; bf[b + 2] = f.o[2];
      bf[b + 3] = f.ax[0]; bf[b + 4] = f.ax[1]; bf[b + 5] = f.ax[2];
      bf[b + 6] = f.ay[0]; bf[b + 7] = f.ay[1]; bf[b + 8] = f.ay[2];
      bf[b + 9] = f.az[0]; bf[b + 10] = f.az[1]; bf[b + 11] = f.az[2];
      bf[b + 12] = f.x0; bf[b + 13] = f.y0; bf[b + 14] = f.cell; bf[b + 15] = 1 / f.cell;
      bd[k * 2] = f.nx; bd[k * 2 + 1] = f.ny;
    }
    this.backN = bn;
  }

  /** Push all free particles out of the rider and bike, then enforce the dorsal fields and the ground. */
  private collideAll(d: CapeDrive) {
    const pos = this.pos, touch = this.touch;
    const cols = this.cols, rows = this.rows;
    const m = K.skin;
    const lg = this.lag;
    const lg0 = lg[0], lg1 = lg[1], lg2 = lg[2];
    const cc = this.capCache, cn = this.capN;
    const ec = this.elCache, en = this.elN;
    const bf = this.backFlat, bd = this.backDim, bn = this.backN, backZ = this.backZ;
    const sp = this.spine;
    const sp0 = sp[0], sp1 = sp[1], sp2 = sp[2];
    const neckRows = K.neckRows, neckRise0 = K.neckRise[0], neckRise1 = K.neckRise[1];
    const ceil0 = K.ceil[0], ceilSlope = this.ceilSlope, ceilK = K.ceilK;
    const groundMin = d.groundY + 0.03;

    for (let row = 1; row < rows; row++) {
      const rowBase = row * cols;
      const isNeck = row <= neckRows;
      const neckLimit = neckRise0 + neckRise1 * row;
      for (let col = 0; col < cols; col++) {
        const i = rowBase + col;
        const i3 = i * 3;
        const x0 = pos[i3] + lg0, y0 = pos[i3 + 1] + lg1, z0 = pos[i3 + 2] + lg2;
        let px = x0, py = y0, pz = z0;
        for (let k = 0; k < cn; k++) {
          const c = k * 10;
          const ax = cc[c], ay = cc[c + 1], az = cc[c + 2];
          const bx = cc[c + 3], by = cc[c + 4], bz = cc[c + 5];
          const invL2 = cc[c + 6];
          let t = invL2 > 0 ? ((px - ax) * bx + (py - ay) * by + (pz - az) * bz) * invL2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = px - (ax + bx * t), qy = py - (ay + by * t), qz = pz - (az + bz * t);
          const q2 = qx * qx + qy * qy + qz * qz;
          if (q2 < cc[c + 8] && q2 > 1e-12) {
            const ql = Math.sqrt(q2);
            const k2 = (cc[c + 7] - ql) / ql;
            px += qx * k2; py += qy * k2; pz += qz * k2;
          }
        }
        for (let k = 0; k < en; k++) {
          const c = k * 18;
          const dx = px - ec[c], dy = py - ec[c + 1], dz = pz - ec[c + 2];
          const u = (dx * ec[c + 3] + dy * ec[c + 4] + dz * ec[c + 5]) * ec[c + 15];
          const v = (dx * ec[c + 6] + dy * ec[c + 7] + dz * ec[c + 8]) * ec[c + 16];
          const w = (dx * ec[c + 9] + dy * ec[c + 10] + dz * ec[c + 11]) * ec[c + 17];
          const l2 = u * u + v * v + w * w;
          if (l2 < 1 && l2 > 1e-12) {
            const l = Math.sqrt(l2);
            const g = (1 - l) / l;
            const du = u * g * ec[c + 12], dv = v * g * ec[c + 13], dw = w * g * ec[c + 14];
            px += du * ec[c + 3] + dv * ec[c + 6] + dw * ec[c + 9];
            py += du * ec[c + 4] + dv * ec[c + 7] + dw * ec[c + 10];
            pz += du * ec[c + 5] + dv * ec[c + 8] + dw * ec[c + 11];
          }
        }
        const pin = col * 3;
        if (isNeck) {
          const hgt = (px - lg0 - pos[pin]) * sp0 + (py - lg1 - pos[pin + 1]) * sp1 + (pz - lg2 - pos[pin + 2]) * sp2;
          const over = hgt - neckLimit;
          if (over > 0) { px -= sp0 * over; py -= sp1 * over; pz -= sp2 * over; }
        } else {
          const dx = px - lg0 - pos[pin], dz = pz - lg2 - pos[pin + 2];
          const over = py - lg1 - pos[pin + 1] - (ceil0 + ceilSlope * Math.sqrt(dx * dx + dz * dz));
          if (over > 0) py -= over * ceilK;
        }
        for (let k = 0; k < bn; k++) {
          const b = k * 16;
          const rx = px - bf[b], ry = py - bf[b + 1], rz = pz - bf[b + 2];
          const invCell = bf[b + 15];
          const ly = rx * bf[b + 6] + ry * bf[b + 7] + rz * bf[b + 8];
          const ny = bd[k * 2 + 1];
          let gy = (ly - bf[b + 13]) * invCell;
          if (gy < -1.5 || gy > ny + 0.5) continue;
          const lx = rx * bf[b + 3] + ry * bf[b + 4] + rz * bf[b + 5];
          const nx = bd[k * 2];
          const gxRaw = (lx - bf[b + 12]) * invCell;
          const over = gxRaw < 0 ? -gxRaw : gxRaw > nx - 1 ? gxRaw - (nx - 1) : 0;
          const cell = bf[b + 14];
          if (over * cell > 0.22) continue;
          const lz = rx * bf[b + 9] + ry * bf[b + 10] + rz * bf[b + 11];
          gy = gy < 0 ? 0 : gy > ny - 1.001 ? ny - 1.001 : gy;
          const gx = gxRaw < 0 ? 0 : gxRaw > nx - 1.001 ? nx - 1.001 : gxRaw;
          const ix = gx | 0, iy = gy | 0;
          const fx = gx - ix, fy = gy - iy;
          const zf = backZ[k];
          const base = iy * nx + ix;
          const z00 = zf[base], z10 = zf[base + 1], z01 = zf[base + nx], z11 = zf[base + nx + 1];
          const need = (z00 * (1 - fx) + z10 * fx) * (1 - fy) + (z01 * (1 - fx) + z11 * fx) * fy + m - over * cell * 1.6;
          if (lz < need) { const k2 = need - lz; px += bf[b + 9] * k2; py += bf[b + 10] * k2; pz += bf[b + 11] * k2; }
        }
        if (py < groundMin) py = groundMin;
        if (px !== x0 || py !== y0 || pz !== z0) {
          pos[i3] = px - lg0; pos[i3 + 1] = py - lg1; pos[i3 + 2] = pz - lg2;
          touch[i] = 1;
        }
      }
    }
  }

  /**
   * Out-of-plane bi-Laplacian relaxation (see K.dimple). Per particle: the normal from its
   * neighbours, and L = how far the mean of its neighbours (along each grid axis) stands out of
   * its plane. Then each free particle moves along its normal by -k * (L - mean of neighbours' L).
   * A one-cell zigzag has the largest bi-Laplacian (16x a four-cell wave, ~75x the long S), so the
   * dimples go and the travelling folds stay. Lengths change only to second order.
   */
  private unDimple(k: number) {
    if (k <= 0) return;
    const { pos, cols, rows, invMass, dnrm, dlap } = this;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c, i3 = i * 3;
        const il = (c > 0 ? i - 1 : i) * 3, ir = (c < cols - 1 ? i + 1 : i) * 3;
        const iu = (r > 0 ? i - cols : i) * 3, id = (r < rows - 1 ? i + cols : i) * 3;
        const ax = pos[ir] - pos[il], ay = pos[ir + 1] - pos[il + 1], az = pos[ir + 2] - pos[il + 2];
        const bx = pos[id] - pos[iu], by = pos[id + 1] - pos[iu + 1], bz = pos[id + 2] - pos[iu + 2];
        let nx = by * az - bz * ay, ny = bz * ax - bx * az, nz = bx * ay - by * ax;
        const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        dnrm[i3] = nx; dnrm[i3 + 1] = ny; dnrm[i3 + 2] = nz;
        let lx = 0, ly = 0, lz = 0, axes = 0;
        if (c > 0 && c < cols - 1) {
          lx += 0.5 * (pos[il] + pos[ir]) - pos[i3]; ly += 0.5 * (pos[il + 1] + pos[ir + 1]) - pos[i3 + 1]; lz += 0.5 * (pos[il + 2] + pos[ir + 2]) - pos[i3 + 2];
          axes++;
        }
        if (r > 0 && r < rows - 1) {
          lx += 0.5 * (pos[iu] + pos[id]) - pos[i3]; ly += 0.5 * (pos[iu + 1] + pos[id + 1]) - pos[i3 + 1]; lz += 0.5 * (pos[iu + 2] + pos[id + 2]) - pos[i3 + 2];
          axes++;
        }
        dlap[i] = axes ? (lx * nx + ly * ny + lz * nz) / axes : 0;
      }
    for (let r = 1; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (invMass[i] === 0) continue;
        let b = 0, axes = 0;
        if (c > 0 && c < cols - 1) { b += 0.5 * (dlap[i - 1] + dlap[i + 1]) - dlap[i]; axes++; }
        if (r < rows - 1) { b += 0.5 * (dlap[i - cols] + dlap[i + cols]) - dlap[i]; axes++; }
        if (!axes) continue;
        // L lies along this particle's normal; its bi-Laplacian is +4a on a zigzag crest of height a
        const m = -k * (b / axes);
        const i3 = i * 3;
        pos[i3] += dnrm[i3] * m; pos[i3 + 1] += dnrm[i3 + 1] * m; pos[i3 + 2] += dnrm[i3 + 2] * m;
      }
  }

  reset(d: CapeDrive) {
    this.lag[0] = 0; this.lag[1] = 0; this.lag[2] = 0;
    for (let i = 0; i < this.n; i++) {
      for (let a = 0; a < 3; a++) {
        const v = d.ac[a] + this.hang[i * 3] * d.right[a] + this.hang[i * 3 + 1] * d.up[a] + this.hang[i * 3 + 2] * d.back[a];
        this.pos[i * 3 + a] = v;
        this.prev[i * 3 + a] = v;
        this.vel[i * 3 + a] = d.vel[a] - d.frameVel[a];
      }
    }
    this.prepColliders(d);
    this.collideAll(d);
    for (let i = this.cols; i < this.n; i++) {
      this.prev[i * 3] = this.pos[i * 3]; this.prev[i * 3 + 1] = this.pos[i * 3 + 1]; this.prev[i * 3 + 2] = this.pos[i * 3 + 2];
    }
    for (let a = 0; a < 3; a++) {
      this.anchorPrev[a] = d.al[a]; this.anchorPrev[3 + a] = d.ac[a]; this.anchorPrev[6 + a] = d.ar[a];
      this.velPrev[a] = d.vel[a]; this.accLat[a] = 0;
    }
    this.vyLP = d.vel[1];
    this.accY = 0;
    this.spread = 0;
    this.seenTime = d.time;
    this.owed = 0;
    this.pinTo.set(this.anchorPrev);
    this.initialised = true;
  }

  /** This tick's rest lengths: the glide widens the cut, the collar gathers the first rows. */
  private restLengths(d: CapeDrive) {
    const { rows, rowS, rowK, cl, cl2, cL0, cu, cv, cs, cx, cr, ck } = this;
    const pinned = Math.hypot(d.ar[0] - d.al[0], d.ar[1] - d.al[1], d.ar[2] - d.al[2]) / K.widthTop;
    const gather = pinned < 1 ? pinned : 1;
    const spread = this.spread;
    const flatSpread = spread < 1e-6;
    for (let r = 0; r < rows; r++) {
      const v = r / (rows - 1);
      rowS[r] = 1 + spread * K.glideSpread * v;
      // a batten asks for no more width than the collar lets the cloth have this close to it
      rowK[r] = gather + (1 - gather) * smooth(0, 0.3, v);
    }
    const o = this.open, bat = this.bat, kC = this.kC;
    // in still air the weft gives way under compression, and the cape hangs in pleats
    const weftC = K.weftSlack + (K.weft[1] - K.weftSlack) * o;
    for (let a = 0; a < 3; a++) bat[a] = K.battenRest[a] + (K.batten[a] - K.battenRest[a]) * o;
    if (flatSpread) {
      for (let k = 0; k < this.nc; k++) {
        const kind = ck[k];
        const L = cL0[k];
        const target = kind === Kind.Batten ? L * rowK[cr[k]] * bat[cs[k]] : L * cs[k];
        cl[k] = target;
        cl2[k] = target * target;
        if (kind === Kind.Weft) kC[k] = weftC;
      }
    } else {
      for (let k = 0; k < this.nc; k++) {
        const r = cr[k];
        const kind = ck[k];
        const s = kind === Kind.Warp || kind === Kind.BendWarp || kind === Kind.Shear ? 0.5 * (rowS[r] + rowS[r - (kind === Kind.BendWarp ? 2 : 1)]) : rowS[r];
        const u = cu[k] * s + cx[k] * (s - 1), v = cv[k];
        const L = Math.sqrt(u * u + v * v);
        const target = kind === Kind.Batten ? L * rowK[r] * bat[cs[k]] : L * cs[k];
        cl[k] = target;
        cl2[k] = target * target;
        if (kind === Kind.Weft) kC[k] = weftC;
      }
    }
  }

  /** One 120 Hz tick. */
  step(d: CapeDrive, dt: number) {
    if (!this.initialised) this.reset(d);
    const subs = QUALITY.cape.substeps;
    const iters = QUALITY.cape.iterations;
    const h = dt / subs;
    const { pos, prev, vel, invMass, n, cols, rows, acc, shelter, touch } = this;
    const tmp = this.tmp;
    // velocity of the rider's frame in sim space (zero in a frozen still, where the air moves instead)
    const rvx = d.vel[0] - d.frameVel[0], rvy = d.vel[1] - d.frameVel[1], rvz = d.vel[2] - d.frameVel[2];

    {
      // a new pose from the renderer: it owes the sim the time since the last one (the renderer's
      // own accumulator, mirrored: it never banks more than 50 ms of a frame)
      if (d.time !== this.seenTime) {
        const span = d.time - this.seenTime;
        this.owed = span > 0 && span < 0.25 ? this.owed + (span < 0.05 ? span : 0.05) : dt;
        this.seenTime = d.time;
      }
      this.owed -= dt;
      if (this.owed < 0) this.owed = 0; else if (this.owed > 4 * dt) this.owed = 4 * dt;
      // where the collar was `owed` seconds before the pose
      const lg = this.lag, to = this.pinTo;
      lg[0] = rvx * this.owed; lg[1] = rvy * this.owed; lg[2] = rvz * this.owed;
      for (let a = 0; a < 3; a++) { to[a] = d.al[a] - lg[a]; to[3 + a] = d.ac[a] - lg[a]; to[6 + a] = d.ar[a] - lg[a]; }
      // --- a teleport (respawn, a cut) carries the cloth with it instead of tearing it across the map
      const jx = to[3] - this.anchorPrev[3] - rvx * dt, jy = to[4] - this.anchorPrev[4] - rvy * dt, jz = to[5] - this.anchorPrev[5] - rvz * dt;
      if (jx * jx + jy * jy + jz * jz > 0.64) {
        for (let i = 0; i < n; i++) {
          pos[i * 3] += jx; pos[i * 3 + 1] += jy; pos[i * 3 + 2] += jz;
          prev[i * 3] += jx; prev[i * 3 + 1] += jy; prev[i * 3 + 2] += jz;
        }
        for (let a = 0; a < 9; a += 3) { this.anchorPrev[a] += jx; this.anchorPrev[a + 1] += jy; this.anchorPrev[a + 2] += jz; }
        for (let a = 0; a < 3; a++) this.velPrev[a] = d.vel[a];
      }
    }

    // --- cornering: the rider's lateral acceleration, lagged, becomes a wind toward the outside of the turn
    {
      const ax = (d.vel[0] - this.velPrev[0]) / dt, az = (d.vel[2] - this.velPrev[2]) / dt;
      const vyStep = d.vel[1] - this.velPrev[1];
      this.velPrev[0] = d.vel[0]; this.velPrev[1] = d.vel[1]; this.velPrev[2] = d.vel[2];
      const sp = Math.hypot(d.vel[0], d.vel[2]);
      let lx = 0, lz = 0;
      if (sp > 1.5 && ax * ax + az * az < 120 * 120) {
        const fx = d.vel[0] / sp, fz = d.vel[2] / sp;
        const along = ax * fx + az * fz;
        lx = ax - along * fx; lz = az - along * fz;
      }
      const kf = 1 - Math.exp(-dt / K.sweepLag);
      this.accLat[0] += (lx - this.accLat[0]) * kf;
      this.accLat[2] += (lz - this.accLat[2]) * kf;
      this.vyLP += (d.vel[1] - this.vyLP) * (1 - Math.exp(-dt / 0.7));
      let ay = vyStep / dt;
      ay = ay < -40 ? -40 : ay > 60 ? 60 : ay;
      this.accY += (ay - this.accY) * (1 - Math.exp(-dt / 0.05));
    }

    // --- phases
    const U0 = d.speed;
    const lively = (1 - 0.5 * d.tuck) * (d.still > 0 ? 0.35 : 1);
    const spent = d.glide > 0 && d.chargeLeft < 0.2 ? 1 : 0;
    const f1 = Math.min(K.f1[2], K.f1[0] + K.f1[1] * U0);
    const f3 = Math.min(K.f3[2], K.f3[0] + K.f3[1] * U0) + spent * 5.5 + d.grind * 3;
    this.ph1 = (this.ph1 + TAU * f1 * dt) % TAU;
    this.ph2 = (this.ph2 + TAU * (f1 * 1.62 + 0.25) * dt) % TAU;
    this.ph3 = (this.ph3 + TAU * f3 * dt) % TAU;
    this.phM = (this.phM + TAU * 0.41 * dt) % (TAU * 64);
    this.phG = (this.phG + dt) % 4096;
    const gust = 1 + 0.24 * Math.sin(this.phG * 1.13) + 0.14 * Math.sin(this.phG * 2.71 + 1.1);

    // --- glide: the cut opens into a wing (and closes again as the charge runs out)
    const open = Math.max(d.glide * (d.chargeLeft < 0.15 ? d.chargeLeft / 0.15 : 1), 0.5 * d.updraft);
    this.spread += (open - this.spread) * (1 - Math.exp(-dt / (open > this.spread ? 0.16 : 0.3)));
    this.restLengths(d);

    // --- the flow the cloth feels. Headwind is what the rider makes; the torso shelters the cloth
    // from that part only, so near the back the cross-breeze has the cape to itself.
    const hx0 = -d.vel[0], hz0 = -d.vel[2];
    const jw = K.jumpGain * (this.vyLP - d.vel[1]);
    const hy = (jw < K.jumpWind[0] ? K.jumpWind[0] : jw > K.jumpWind[1] ? K.jumpWind[1] : jw) + d.updraft * 6;
    const mA = (K.meander * Math.sin(this.phM) + 0.5 * K.meander * Math.sin(this.phM * 2.63 + 0.8)) * (1 - 0.6 * d.glide);
    const cm = Math.cos(mA), sm = Math.sin(mA);
    const hx = hx0 * cm - hz0 * sm, hz = hx0 * sm + hz0 * cm;
    const flowOf = (k: number, out: number[]) => {
      const x = d.wind[0] + hx * k, y = d.wind[1] + hy * k, z = d.wind[2] + hz * k;
      const U = Math.sqrt(x * x + y * y + z * z);
      const e = (U * U) / (U + K.flowKnee);
      const Ue = K.flowCap * (1 - Math.exp(-e / K.flowCap));
      const s = U > 1e-5 ? Ue / U : 0;
      out[0] = x * s; out[1] = y * s; out[2] = z * s;
      return Ue;
    };
    const near = this.nearFlow, far = this.farFlow;
    const UeNear = flowOf(K.wake, near);
    const UeFar = flowOf(1, far);
    // cornering sweep, capped against the flow it bends
    {
      let sx = -K.sweep * this.accLat[0], sz = -K.sweep * this.accLat[2];
      const sl = Math.hypot(sx, sz), cap = K.sweepMax * UeFar + 0.5;
      if (sl > cap) { sx *= cap / sl; sz *= cap / sl; }
      near[0] += sx * 0.6; near[2] += sz * 0.6; far[0] += sx; far[2] += sz;
    }
    this.energy += (Math.min(1, UeFar / K.flowCap) * lively - this.energy) * Math.min(1, dt * 6);
    this.open = Math.max(smooth(K.openAt[0], K.openAt[1], this.energy), this.spread);

    // --- shelter per particle: distance from the spine
    {
      const ax = d.torsoA[0] - this.lag[0], ay = d.torsoA[1] - this.lag[1], az = d.torsoA[2] - this.lag[2];
      const bx = d.torsoB[0] - this.lag[0] - ax, by = d.torsoB[1] - this.lag[1] - ay, bz = d.torsoB[2] - this.lag[2] - az;
      const l2 = bx * bx + by * by + bz * bz;
      for (let i = 0; i < n; i++) {
        const px = pos[i * 3] - ax, py = pos[i * 3 + 1] - ay, pz = pos[i * 3 + 2] - az;
        let t = l2 > 1e-9 ? (px * bx + py * by + pz * bz) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = px - bx * t, qy = py - by * t, qz = pz - bz * t;
        shelter[i] = smooth(K.wakeNear, K.wakeFar, Math.sqrt(qx * qx + qy * qy + qz * qz));
      }
    }

    // --- wave field this tick (dimensionless, per quad)
    {
      const a1 = K.s1.amp * gust * lively, a2 = K.s2.amp * gust * lively;
      const a3 = K.flutter.amp * lively * (0.35 + 0.65 * Math.min(1, U0 / 16)) * (1 + spent + 0.8 * d.grind);
      const cam = K.camber * (1 + 0.9 * d.glide + 0.6 * d.updraft) * (0.9 + 0.1 * gust);
      const lift = K.lift + K.glideLift * Math.max(d.glide, d.updraft) - 0.06 * d.tuck;
      const taut = 1 - 0.35 * this.spread;
      const { qP1, qP2, qP3, qE, qF, qStatic, qWave, ph1, ph2, ph3 } = this;
      for (let k = 0; k < qWave.length; k++) {
        qWave[k] = taut * qE[k] * (a1 * Math.sin(qP1[k] - ph1) + a2 * Math.sin(qP2[k] - ph2))
          + a3 * qF[k] * Math.sin(qP3[k] - ph3) + cam * qStatic[k] + lift;
      }
    }

    const gravity = -9.81 * (d.still > 0 ? 1.2 : 1) + K.vertFollow * this.accY;
    this.ceilSlope = K.ceil[1] + K.ceilLift * Math.max(d.glide, d.updraft);
    // the spine, pelvis to head: the direction the collar may not let cloth climb
    {
      const sx = d.torsoB[0] - d.torsoA[0], sy = d.torsoB[1] - d.torsoA[1], sz = d.torsoB[2] - d.torsoA[2];
      const sl = Math.sqrt(sx * sx + sy * sy + sz * sz);
      if (sl > 1e-6) { this.spine[0] = sx / sl; this.spine[1] = sy / sl; this.spine[2] = sz / sl; } else { this.spine[0] = 0; this.spine[1] = 1; this.spine[2] = 0; }
    }
    const damp = 1 - K.damping;
    const matchW = d.glide > 0 ? K.glideMatch * this.spread : 0;
    const matchMax = K.matchSpeed * h;
    this.prepColliders(d);
    const { ci, cj, ci3, cj3, cWi, cWj, cl, cl2, kS, kC, nc, qArea, qWave, triW } = this;
    const nearX = near[0], nearY = near[1], nearZ = near[2];
    const dfx = far[0] - nearX, dfy = far[1] - nearY, dfz = far[2] - nearZ;
    const dUe = UeFar - UeNear;
    const third = 1 / 3;

    for (let sStep = 0; sStep < subs; sStep++) {
      const kPin = (sStep + 1) / subs;
      // --- air load per triangle: drag along the normal on the flow, the wave and the cloth's own motion
      acc.fill(0);
      for (let r = 0; r < rows - 1; r++)
        for (let c = 0; c < cols - 1; c++) {
          const q = r * (cols - 1) + c;
          const i0 = r * cols + c;
          const wave = qWave[q], rest = qArea[q];
          for (let tri = 0; tri < 2; tri++) {
            const a = tri === 0 ? i0 : i0 + 1, b = i0 + cols, cc = tri === 0 ? i0 + 1 : i0 + cols + 1;
            const a3 = a * 3, b3 = b * 3, c3 = cc * 3;
            const ex = pos[b3] - pos[a3], ey = pos[b3 + 1] - pos[a3 + 1], ez = pos[b3 + 2] - pos[a3 + 2];
            const fx = pos[c3] - pos[a3], fy = pos[c3 + 1] - pos[a3 + 1], fz = pos[c3 + 2] - pos[a3 + 2];
            // outer normal: the side turned from the rider (up, once the cape flies)
            let nx = ey * fz - ez * fy, ny = ez * fx - ex * fz, nz = ex * fy - ey * fx;
            const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (nl < 1e-9) continue;
            nx /= nl; ny /= nl; nz /= nl;
            let ratio = (0.5 * nl) / rest;
            if (ratio > 1.5) ratio = 1.5;
            const sh = (shelter[a] + shelter[b] + shelter[cc]) * third;
            // air relative to the cloth, in the rider's frame
            const vx = nearX + dfx * sh - ((vel[a3] + vel[b3] + vel[c3]) * third - rvx);
            const vy = nearY + dfy * sh - ((vel[a3 + 1] + vel[b3 + 1] + vel[c3 + 1]) * third - rvy);
            const vz = nearZ + dfz * sh - ((vel[a3 + 2] + vel[b3 + 2] + vel[c3 + 2]) * third - rvz);
            const vn = vx * nx + vy * ny + vz * nz + wave * (UeNear + dUe * sh + K.breathe);
            const f = ratio * vn * (Math.abs(vn) + K.dragFloor);
            // what is left of the flow runs along the cloth and drags it downstream
            const flowN = vn - wave * (UeNear + dUe * sh + K.breathe);
            const tx = vx - flowN * nx, ty = vy - flowN * ny, tz = vz - flowN * nz;
            const ft = ratio * K.skinDrag * (Math.sqrt(tx * tx + ty * ty + tz * tz) + K.dragFloor);
            const gx = f * nx + ft * tx, gy = f * ny + ft * ty, gz = f * nz + ft * tz;
            acc[a3] += gx; acc[a3 + 1] += gy; acc[a3 + 2] += gz;
            acc[b3] += gx; acc[b3 + 1] += gy; acc[b3 + 2] += gz;
            acc[c3] += gx; acc[c3 + 1] += gy; acc[c3 + 2] += gz;
          }
        }
      // --- predict
      for (let i = 0; i < n; i++) {
        const i3 = i * 3;
        prev[i3] = pos[i3]; prev[i3 + 1] = pos[i3 + 1]; prev[i3 + 2] = pos[i3 + 2];
        touch[i] = 0;
        if (invMass[i] === 0) continue;
        const s = K.drag * triW[i];
        let ax = acc[i3] * s, ay = acc[i3 + 1] * s, az = acc[i3 + 2] * s;
        const al = Math.sqrt(ax * ax + ay * ay + az * az);
        if (al > K.maxAccel) { const k = K.maxAccel / al; ax *= k; ay *= k; az *= k; }
        // drift is damped relative to the rider's frame, never against the world
        vel[i3] = rvx + (vel[i3] - rvx) * damp + ax * h;
        vel[i3 + 1] = rvy + (vel[i3 + 1] - rvy) * damp + (ay + gravity) * h;
        vel[i3 + 2] = rvz + (vel[i3 + 2] - rvz) * damp + az * h;
        pos[i3] += vel[i3] * h; pos[i3 + 1] += vel[i3 + 1] * h; pos[i3 + 2] += vel[i3 + 2] * h;
      }
      // --- pins
      for (let c = 0; c < cols; c++) {
        this.anchorAt(c, kPin, tmp);
        pos[c * 3] = tmp[0]; pos[c * 3 + 1] = tmp[1]; pos[c * 3 + 2] = tmp[2];
      }
      // --- glide: ease toward the wing, never faster than cloth can move
      if (matchW > 0) {
        const pose = this.wing;
        const mc = (cols >> 1) * 3;
        const cx0 = pos[mc], cy0 = pos[mc + 1], cz0 = pos[mc + 2];
        for (let i = cols; i < n; i++) {
          const i3 = i * 3;
          let mx = (cx0 + pose[i3] * d.right[0] + pose[i3 + 1] * d.up[0] + pose[i3 + 2] * d.back[0] - pos[i3]) * matchW;
          let my = (cy0 + pose[i3] * d.right[1] + pose[i3 + 1] * d.up[1] + pose[i3 + 2] * d.back[1] - pos[i3 + 1]) * matchW;
          let mz = (cz0 + pose[i3] * d.right[2] + pose[i3 + 1] * d.up[2] + pose[i3 + 2] * d.back[2] - pos[i3 + 2]) * matchW;
          const ml = Math.sqrt(mx * mx + my * my + mz * mz);
          if (ml > matchMax) { const k = matchMax / ml; mx *= k; my *= k; mz *= k; }
          pos[i3] += mx; pos[i3 + 1] += my; pos[i3 + 2] += mz;
        }
      }
      // --- constraints
      for (let it = 0; it < iters; it++) {
        for (let k = 0; k < nc; k++) {
          const wi = cWi[k], wj = cWj[k];
          if (wi === 0 && wj === 0) continue;
          const i3 = ci3[k], j3 = cj3[k];
          const dx = pos[i3] - pos[j3], dy = pos[i3 + 1] - pos[j3 + 1], dz = pos[i3 + 2] - pos[j3 + 2];
          const len2 = dx * dx + dy * dy + dz * dz;
          if (len2 < 1e-14) continue;
          const stiff = len2 > cl2[k] ? kS[k] : kC[k];
          if (stiff === 0) continue;
          const len = Math.sqrt(len2);
          const s = stiff * (1 - cl[k] / len);
          const si = s * wi, sj = s * wj;
          pos[i3] -= dx * si; pos[i3 + 1] -= dy * si; pos[i3 + 2] -= dz * si;
          pos[j3] += dx * sj; pos[j3 + 1] += dy * sj; pos[j3 + 2] += dz * sj;
        }
        // last iteration: relax cell-scale buckles out of the cloth's plane before the colliders
        if (it === iters - 1) this.unDimple(K.dimple[0] + (K.dimple[1] - K.dimple[0]) * this.open);
        // Run colliders mid-solve and on the final iteration (2x instead of 5x per substep):
        // cuts collision CPU by 60% with identical final-iteration non-penetration.
        if (it === 2 || it === iters - 1) this.collideAll(d);
      }
      // --- velocities
      const vMax = 45;
      for (let i = 0; i < n; i++) {
        const i3 = i * 3;
        let vx = (pos[i3] - prev[i3]) / h - rvx, vy = (pos[i3 + 1] - prev[i3 + 1]) / h - rvy, vz = (pos[i3 + 2] - prev[i3 + 2]) / h - rvz;
        const vl = Math.sqrt(vx * vx + vy * vy + vz * vz);
        if (!(vl === vl)) { this.reset(d); return; }
        // cloth resting on the rider rides with the rider; nothing moves faster than cloth can
        let keep = touch[i] ? K.contactKeep : 1;
        if (vl * keep > vMax) keep = vMax / vl;
        if (invMass[i] === 0) keep = 1;
        vx *= keep; vy *= keep; vz *= keep;
        vel[i3] = vx + rvx; vel[i3 + 1] = vy + rvy; vel[i3 + 2] = vz + rvz;
      }
    }
    this.anchorPrev.set(this.pinTo);
    // --- fold: how far the cloth is doubled over two cells, either way
    const fold = this.fold;
    fold.fill(0);
    const bendIdx = this.bendIdx;
    for (let bi = 0; bi < bendIdx.length; bi++) {
      const k = bendIdx[bi];
      const i3 = ci3[k], j3 = cj3[k];
      const dx = pos[i3] - pos[j3], dy = pos[i3 + 1] - pos[j3 + 1], dz = pos[i3 + 2] - pos[j3 + 2];
      const comp = (1 - Math.sqrt(dx * dx + dy * dy + dz * dz) / cl[k]) * 3;
      const mid = (ci[k] + cj[k]) >> 1;
      if (comp > fold[mid]) fold[mid] = comp > 1 ? 1 : comp;
    }
  }
}
