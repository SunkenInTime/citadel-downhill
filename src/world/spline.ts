// The procedural level foundation every course is assembled on (Descent, Endless, and whatever
// comes next). Four layers, each pure data + functions, no three imports:
//
//   TrackRecipe      data: elevation, centre line, wall spans, cliff sweep, western ridges
//   TrackSpine       curves evaluated from a recipe: x(z), y(z), heading, weaves, wall lift, cliff line
//   TerrainProfile   the undecorated ground the spine implies (meadow, wall terrace, wall heads, ridges)
//   TerrainComposer  profile + ordered feature stamps -> exact ground height and heightfield rows
//
// plus terrain-adaptive seating (seatOnTerrain / groundSpan / auditSeats) so a kit piece is never
// placed on ground it does not meet, and a sight-line solver (revealCliff) that keeps the
// escarpment off the Citadel from every point of the line.
//
// The sim fixes the retaining wall's face at WALL_X (sim/step, render/WallMoss), so the spine
// curves the riding line, the cliff and the ridges; the wall line itself stays straight and the
// spine's `wallX` is that constant.
import { monotoneCubic } from '../core/math';
import { fbm, vnoise } from '../core/rng';
import {
  WALL_X, TERRACE_FLOOR, WALKWAY_W, HILL_SLOPE, TERRACE_SLOPE, TERRACE_RUN, benchRise, CLIFF_KIT, type Placement, type AssetId,
} from './types';
import { type Stamp, applyStamps, rasterise, sstep, sstep5, L } from './stamps';
import type { Heightfield } from './Heightfield';
import type { Course } from './Course';

export type Knots = ReadonlyArray<readonly [number, number]>;

// ------------------------------------------------------------------------------------ recipe

export interface ElevationRecipe {
  /** [distance down-course (= -z), height] knots through a monotone cubic. */
  knots?: Knots;
  /** Without knots: y0 at z = 0 falling `grade` per metre down-course (and `upGrade` uphill of 0). */
  grade?: number; y0?: number; upGrade?: number;
  /** Cosine crests added to the profile, so retaining walls follow them. */
  crests?: ReadonlyArray<{ z: number; height: number; len: number }>;
  /** Periodic rolling alpine swells / blind brows (endless): y += sum(amp * sin(2*pi*d/wavelength + phase)). */
  swells?: ReadonlyArray<{ amp: number; wavelength: number; phase?: number }>;
}

export interface MeanderWave { amp: number; wavelength: number; phase?: number }

export interface LineRecipe {
  /** [z, x] knots for the riding line's centre (monotone cubic: flat at each apex). */
  knots?: Knots;
  /** Constant centre when no knots. */
  x?: number;
  /** Hard clamp so weaves never leave the meadow or touch the wall guard. */
  clamp: readonly [number, number];
  /**
   * A grand meander laid over the knots (endless): x += sum(amp * cos(2 pi z / wavelength + phase)),
   * so the line sweeps across the meadow in long organic S-curves.
   */
  meander?: MeanderWave | ReadonlyArray<MeanderWave>;
}

export interface WallRecipe {
  /** Retaining wall spans [zTop, zBot] (zTop > zBot). */
  spans: ReadonlyArray<readonly [number, number]>;
  /** Run beyond a wall end over which the hill climbs to the retained terrace (m). */
  approach: number;
  /** Run inside a wall end over which the meadow-side shoulder settles onto the plain bench (m). */
  inset: number;
  /** Width of the grass shoulder that wraps a wall end on the meadow side (m). */
  shoulder: number;
  /**
   * Run over which the emerald bank grows in from each wall end (m, default 70). 0 keeps the full
   * bank right through the ends and their approaches (a provisional horizon head, endless).
   */
  growIn?: number;
  /** Optional 2D horizontal canyon curve: wallX(z) = WALL_X + sum(amp * sin(2*pi*z/wavelength + phase)). */
  curve?: MeanderWave | ReadonlyArray<MeanderWave>;
}

export interface CliffRecipe {
  /** Nominal foot distance uphill of the wall line (m). */
  offset: number;
  /** Extra offset knots [z, dx]: the designed sweep of the escarpment away from the wall. */
  sweep?: Knots;
  /** Seeded wander (endless): the foot swings back into bays and out again. */
  wander?: { amp: number; wavelength: number; seed: number };
}

export interface RidgeLayer { x: number; half: number; height: readonly [number, number]; wavelength: number }
export interface RidgeRecipe extends RidgeLayer {
  /** A second, higher ridge behind the rim: the left horizon reads in two layers. */
  far?: RidgeLayer;
  seed: number;
}

/**
 * Everything that makes one course different from another, as data. A new course (Steep Canyon,
 * Flow Park...) is a new recipe plus a module script; nothing in the engine changes.
 */
export interface TrackRecipe {
  name: string;
  seed: number;
  elevation: ElevationRecipe;
  line: LineRecipe;
  /** Nominal rideable width either side of the line (m). */
  width: number;
  /** Meadow cross slope toward -X near the wall, and the gentler valley grade beyond x = -60. */
  crossSlope: number;
  valleyGrade: number;
  wall: WallRecipe;
  cliff: CliffRecipe;
  ridge: RidgeRecipe;
}

// ------------------------------------------------------------------------------------ spine

export interface Weave { z0: number; z1: number; amp: number; halfWaves: number }
export interface Apex { z: number; side: number }

export class TrackSpine {
  readonly recipe: TrackRecipe;
  /** Harmonic terms driving the 2D horizontal canyon curve (empty on Descent). */
  readonly wallCurveTerms: ReadonlyArray<{ amp: number; wavelength: number; phase: number }>;
  private wallCurveEval: ((z: number) => number) | null = null;
  private wallSlopeEval: ((z: number) => number) | null = null;
  private elev: (d: number) => number;
  private line: (z: number) => number;
  private sweep: ((z: number) => number) | null;
  /** Local S-bends laid onto the line by modules (berm chains, slaloms). */
  weaves: Weave[] = [];

  constructor(recipe: TrackRecipe) {
    this.recipe = recipe;
    const wc = recipe.wall.curve;
    if (wc) {
      const list = Array.isArray(wc) ? wc : [wc];
      const terms = list.map((m) => ({ amp: m.amp, wavelength: m.wavelength, phase: m.phase ?? 0 }));
      this.wallCurveTerms = terms;
      const pre = terms.map((t) => ({ a: t.amp, k: (Math.PI * 2) / t.wavelength, ph: t.phase }));
      // Zero-offset at z = 0 so the start line always aligns squarely with WALL_X before curving
      let at0 = 0;
      for (let i = 0; i < pre.length; i++) at0 += pre[i].a * Math.sin(pre[i].ph);
      this.wallCurveEval = (z) => {
        let v = WALL_X - at0;
        for (let i = 0; i < pre.length; i++) v += pre[i].a * Math.sin(z * pre[i].k + pre[i].ph);
        return v;
      };
      this.wallSlopeEval = (z) => {
        let v = 0;
        for (let i = 0; i < pre.length; i++) v += pre[i].a * pre[i].k * Math.cos(z * pre[i].k + pre[i].ph);
        return v;
      };
    } else {
      this.wallCurveTerms = [];
    }
    const e = recipe.elevation;
    if (e.knots) {
      const f = monotoneCubic(e.knots.map((k) => k[0]), e.knots.map((k) => k[1]));
      this.elev = f;
    } else {
      const y0 = e.y0 ?? 300, g = e.grade ?? 0.09, up = e.upGrade ?? g;
      const sw = e.swells;
      if (sw && sw.length) {
        const terms = sw.map((w) => ({ a: w.amp, k: (Math.PI * 2) / w.wavelength, ph: w.phase ?? 0 }));
        this.elev = (d) => {
          let y = d >= 0 ? y0 - g * d : y0 - up * d;
          for (let i = 0; i < terms.length; i++) {
            const t = terms[i];
            y += t.a * Math.sin(d * t.k + t.ph);
          }
          return y;
        };
      } else {
        this.elev = (d) => (d >= 0 ? y0 - g * d : y0 - up * d);
      }
    }
    const ln = recipe.line;
    if (ln.knots) {
      // knots arrive as [z, x] with z descending; the cubic wants ascending abscissae
      const ks = [...ln.knots].sort((a, b) => a[0] - b[0]);
      this.line = monotoneCubic(ks.map((k) => k[0]), ks.map((k) => k[1]));
    } else {
      const x = ln.x ?? -20;
      this.line = () => x;
    }
    if (ln.meander) {
      const base = this.line;
      const list = Array.isArray(ln.meander) ? ln.meander : [ln.meander];
      const terms = list.map((m) => ({ a: m.amp, k: (Math.PI * 2) / m.wavelength, ph: m.phase ?? 0 }));
      this.line = (z) => {
        let v = base(z);
        for (let i = 0; i < terms.length; i++) {
          const t = terms[i];
          v += t.a * Math.cos(z * t.k + t.ph);
        }
        return v;
      };
    }
    const sw = recipe.cliff.sweep;
    if (sw && sw.length > 1) {
      const ks = [...sw].sort((a, b) => a[0] - b[0]);
      this.sweep = monotoneCubic(ks.map((k) => k[0]), ks.map((k) => k[1]));
    } else this.sweep = null;
  }

  /** Elevation of the bench at the wall line (the wall's base). */
  y = (z: number): number => {
    let y = this.elev(-z);
    const cr = this.recipe.elevation.crests;
    if (cr) for (const c of cr) {
      const t = (z - c.z) / c.len;
      if (t > -1 && t < 1) y += c.height * (0.5 + 0.5 * Math.cos(t * Math.PI));
    }
    return y;
  };

  /** World X of the retaining wall's meadow face at z (WALL_X when straight). */
  wallX = (z: number): number => (this.wallCurveEval ? this.wallCurveEval(z) : WALL_X);
  /** Horizontal slope d(wallX)/dz at z (0 when straight). */
  wallSlope = (z: number): number => (this.wallSlopeEval ? this.wallSlopeEval(z) : 0);
  /** Sim heading tangent to the wall running toward -Z (0 when straight). */
  wallHeading = (z: number): number => (this.wallSlopeEval ? -Math.atan(this.wallSlopeEval(z)) : 0);

  /** Centre of the riding line (shifts with wallX(z) when the canyon curves). */
  x = (z: number): number => {
    const shift = this.wallX(z) - WALL_X;
    let x = this.line(z);
    for (let i = 0; i < this.weaves.length; i++) x += weaveAt(this.weaves[i], z);
    const [a, b] = this.recipe.line.clamp;
    const clamped = x < a ? a : x > b ? b : x;
    return clamped + shift;
  };

  /** dx per metre travelled down-course. */
  slope(z: number) { return (this.x(z - 1.5) - this.x(z + 1.5)) / 3; }
  /** Sim heading that follows the line (0 = straight down -Z, + turns toward -X). */
  heading(z: number) { return -Math.atan(this.slope(z)); }
  /** Signed curvature (1/m): + bends toward +X. */
  curvature(z: number) {
    const a = this.x(z + 4), b = this.x(z), c = this.x(z - 4);
    return (a - 2 * b + c) / 16;
  }

  /**
   * Lay an S-bend onto the line between z0 and z0 - len: `halfWaves` alternating turns of `amp`
   * metres, eased in and out. Returns each turn's apex and the side its outside (berm) is on.
   */
  weave(z0: number, len: number, amp: number, halfWaves: number): Apex[] {
    const w: Weave = { z0, z1: z0 - len, amp, halfWaves };
    this.weaves.push(w);
    const out: Apex[] = [];
    for (let k = 0; k < halfWaves; k++) {
      const t = (k + 0.5) / halfWaves;
      out.push({ z: z0 - t * len, side: Math.sign(amp) * (k % 2 ? -1 : 1) });
    }
    return out;
  }
  /** Forget weaves fully uphill of zCut (endless pruning). */
  pruneWeaves(zCut: number) { this.weaves = this.weaves.filter((w) => w.z1 < zCut); }

  // ---------------------------------------------------------------- wall
  wallAt(z: number) {
    for (const [a, b] of this.recipe.wall.spans) if (z <= a && z >= b) return true;
    return false;
  }
  /** Signed distance to the nearest wall end: >0 inside a span, <0 outside (m). */
  private wallDist(z: number) {
    let best = -Infinity;
    for (const [a, b] of this.recipe.wall.spans) {
      const d = Math.min(a - z, z - b);
      if (d > best) best = d;
    }
    return best;
  }
  /**
   * How far the retained terrace has grown at z, 0..1: 1 along a wall, easing to 0 over `approach`
   * beyond each end (quintic: no kink where it starts).
   */
  wallK(z: number) {
    const d = this.wallDist(z);
    if (d >= 0) return 1;
    return 1 - sstep5(0, this.recipe.wall.approach, -d);
  }
  /**
   * Meadow-side lift at the wall line (m). Beyond a wall end the shoulder carries the terrace's
   * height over the wall line and down to the meadow; inside the wall it settles onto the plain
   * bench over `inset` metres, so the masonry emerges from the hillside instead of starting with a
   * 12 m face and a gap beside it.
   */
  wallLift(z: number) {
    const d = this.wallDist(z);
    // the shoulder carries the terrace floor over the wall line, level with the recessed walk
    const top = TERRACE_FLOOR;
    if (d >= 0) return top * (1 - sstep(0, this.recipe.wall.inset, d));
    return top * this.wallK(z);
  }
  /** Terrace growth along a span (the grass bank fills in over 70 m from each end). */
  terraceGrown(z: number) {
    const g = this.recipe.wall.growIn ?? 70;
    if (g <= 0) return 1;
    const d = this.wallDist(z);
    return d <= 0 ? 0 : sstep(0, g, d);
  }

  // ---------------------------------------------------------------- cliff
  /** Foot of the escarpment at z and the yaw that turns a piece square to it. */
  cliffLine = (z: number): { x: number; yaw: number } => {
    const x = this.cliffX(z);
    const dx = (this.cliffX(z - 4) - this.cliffX(z + 4)) / 8;
    return { x, yaw: -Math.atan(dx) };
  };
  cliffX(z: number) {
    const c = this.recipe.cliff;
    let x = this.wallX(z) + c.offset;
    if (this.sweep) x += this.sweep(z);
    if (c.wander) {
      const n = vnoise(z / c.wander.wavelength, 3.3, c.wander.seed) * 0.65 + vnoise(z / (c.wander.wavelength * 0.43), 9.1, c.wander.seed + 1) * 0.35;
      x += c.wander.amp * sstep(0.38, 0.8, n);
    }
    return x;
  }
}

/** Lateral offset a weave lays onto a line at z (0 outside it). */
export function weaveAt(w: Weave, z: number) {
  if (z > w.z0 || z < w.z1) return 0;
  const t = (w.z0 - z) / (w.z0 - w.z1);
  const env = sstep(0, 0.5 / w.halfWaves, t) * sstep(1, 1 - 0.5 / w.halfWaves, t);
  return w.amp * Math.sin(Math.PI * w.halfWaves * t) * (0.35 + 0.65 * env);
}

// ------------------------------------------------------------------------------------ profile

/** Integral of (1 - smoothstep(a, b, t)) from s to x: a rise that levels out between a and b. */
function levelled(x: number, s: number, a: number, b: number) {
  if (x <= s) return 0;
  let g = Math.min(x, a) - s;
  if (x > a) {
    const xb = Math.min(x, b), u = (xb - a) / (b - a);
    g += (xb - a) - (b - a) * (u * u * u - (u * u * u * u) / 2);
  }
  return g;
}

/**
 * The undecorated ground a spine implies. Meadow below the wall (cross slope, valley grade,
 * organic swell, the western ridges), the grass terrace the wall retains up to the cliff foot, and
 * the wall heads: wherever a span ends, the hillside wraps over the wall line and down to the
 * meadow as one continuous shoulder (no vertical face, no gap beside the end turret).
 */
export class TerrainProfile {
  readonly spine: TrackSpine;
  private cZ = NaN;
  private cBy = 0;
  private cWx = 0;
  private cShift = 0;
  private cRH0 = 0;
  private cRH1 = 0;
  private cLift = 0;
  private cInWall = false;
  private cStepX = 0;
  private cWallK = 0;
  private cGrown = 0;

  constructor(spine: TrackSpine) { this.spine = spine; }

  private prepZ(z: number) {
    const sp = this.spine, r = sp.recipe, R = r.ridge;
    this.cZ = z;
    this.cBy = sp.y(z);
    const wx = sp.wallX(z);
    this.cWx = wx;
    this.cShift = wx - WALL_X;
    const roll0 = sstep(0.2, 0.8, fbm(z / R.wavelength, 3.7 + R.seed * 0.1, 2, R.seed));
    this.cRH0 = R.height[0] + (R.height[1] - R.height[0]) * roll0;
    if (R.far) {
      const s1 = R.seed + 17;
      const roll1 = sstep(0.2, 0.8, fbm(z / R.far.wavelength, 3.7 + s1 * 0.1, 2, s1));
      this.cRH1 = R.far.height[0] + (R.far.height[1] - R.far.height[0]) * roll1;
    } else {
      this.cRH1 = 0;
    }
    this.cLift = sp.wallLift(z);
    this.cInWall = sp.wallAt(z);
    this.cStepX = sp.wallCurveTerms.length ? wx + 3.2 : wx + 1;
    this.cWallK = sp.wallK(z);
    this.cGrown = sp.terraceGrown(z);
  }

  /** Western rim and the ridge behind it: the left horizon in two rolling layers. */
  ridge(x: number, z: number): number {
    if (z !== this.cZ) this.prepZ(z);
    const R = this.spine.recipe.ridge;
    const rx = x - this.cShift;
    const t0 = (rx - R.x) / R.half;
    let h = 0;
    if (t0 < 1.6 && t0 > -2.2) {
      const k = (t0 > 0 ? Math.exp(-t0 * t0 * 1.5) : Math.exp(-t0 * t0 * 2.6)) * (1 - sstep(1.2, 1.6, t0));
      h = this.cRH0 * k;
    }
    if (R.far) {
      const F = R.far;
      const t1 = (rx - F.x) / F.half;
      let f = 0;
      if (t1 < 1.6 && t1 > -2.2) {
        const k = (t1 > 0 ? Math.exp(-t1 * t1 * 1.5) : Math.exp(-t1 * t1 * 2.6)) * (1 - sstep(1.2, 1.6, t1));
        f = this.cRH1 * k;
      }
      // the two crests overlap as one landform: the higher rules, the lower still swells it
      h = (h > f ? h : f) + 0.25 * (h < f ? h : f);
    }
    return h;
  }

  /** Terrace above the wall-walk, `grown` 0 = plain bench, 1 = the full emerald bank. */
  terrace(x: number, z: number, grown = 1) {
    if (z !== this.cZ) this.prepZ(z);
    const d = x - this.cWx;
    const e = d - WALKWAY_W;
    let full = 0;
    if (e > 0) {
      const k = 2.5;
      const bank = (v: number) => TERRACE_SLOPE * (v - k * (1 - Math.exp(-v / k)));
      // past the cliff foot the ground levels into a gentle shoulder that is flat by the edge of
      // the height array, so far cliff pieces stand on the same ground the renderer draws
      const rx = WALL_X + d;
      full = e <= TERRACE_RUN ? bank(e) : bank(TERRACE_RUN) + 0.14 * levelled(rx, WALL_X + WALKWAY_W + TERRACE_RUN, 140, 212);
    }
    full += sstep(9, 16, d) * (fbm(x / 23, z / 23, 2, 7) - 0.5) * 1.8;
    return benchRise(d) + (full - benchRise(d)) * grown;
  }

  height = (x: number, z: number): number => {
    if (z !== this.cZ) this.prepZ(z);
    const r = this.spine.recipe;
    const by = this.cBy;
    const wx = this.cWx;
    const rx = x - this.cShift;
    if (x <= wx) {
      let h = by + (Math.max(rx, -60) - WALL_X) * r.crossSlope + Math.min(0, rx + 60) * r.valleyGrade;
      const fade = sstep(wx - 3, wx - 14, x);
      if (fade > 0) h += fade * ((fbm(x / 55, z / 55, 3, 1) - 0.5) * 2.2 + (vnoise(x / 16, z / 16, 2) - 0.5) * 0.5);
      h += this.ridge(x, z);
      const lift = this.cLift;
      if (lift > 0.001) h += lift * (1 - sstep(0, r.wall.shoulder, wx - x));
      return h;
    }
    // inside the wall body: the step between meadow and walk (hidden inside the 5 m masonry).
    // On a curved wall, recess the step to wx + 2.6 so diagonal heightfield triangles never poke through the face.
    if (this.cInWall && x <= this.cStepX) return by + this.cLift;
    const k = this.cWallK;
    // the terrace floor sits WALK_RECESS below the walk's paving: nothing coplanar with the crest
    const target = by + TERRACE_FLOOR + this.terrace(x, z, this.cGrown);
    if (k >= 1) return target;
    const hill = by + (x - wx) * HILL_SLOPE;
    return hill + (target - hill) * k;
  };
}

// ------------------------------------------------------------------------------------ composer

/**
 * Profile + an ordered stack of feature stamps. `height` is the exact ground (the same arithmetic
 * the rasteriser runs per cell, clamped to the height array's x range like the GPU sampler), so
 * every placement can be seated before a single row is rasterised.
 */
export class TerrainComposer {
  readonly profile: TerrainProfile;
  readonly hf: Heightfield;
  stamps: Stamp[] = [];
  private xMin: number;
  private xMax: number;

  constructor(profile: TerrainProfile, hf: Heightfield) {
    this.profile = profile;
    this.hf = hf;
    this.xMin = hf.x0;
    this.xMax = hf.colX(hf.nx - 1);
  }

  add(...s: Stamp[]) { for (const t of s) this.stamps.push(t); }

  height = (x: number, z: number): number => {
    let extra = 0;
    if (x > this.xMax) x = this.xMax;
    else if (x < this.xMin) { extra = (x - this.xMin) * 0.035; x = this.xMin; }
    return applyStamps(this.stamps, x, z, this.profile.height(x, z), this.profile.spine.wallX) + extra;
  };

  rasterise(r0: number, r1: number) { rasterise(this.hf, r0, r1, this.profile.height, this.stamps, this.profile.spine.wallX); }

  /** Drop stamps wholly uphill of zCut (endless). */
  prune(zCut: number) { this.stamps = this.stamps.filter((s) => s.z1 < zCut); }
}

// ------------------------------------------------------------------------------------ seating

export interface Footprint {
  x: number; z: number;
  /** Disc radius, or half width across a rectangle. */
  r: number;
  /** Rectangle half length along the piece's local Z. */
  halfL?: number;
  rotY?: number;
}

/** Ground under and around a footprint: lowest, highest, mean and centre height. */
export function groundSpan(height: (x: number, z: number) => number, f: Footprint, rings = [0.5, 1]) {
  let min = Infinity, max = -Infinity, sum = 0, n = 0;
  const co = Math.cos(f.rotY ?? 0), si = Math.sin(f.rotY ?? 0);
  const sample = (lx: number, lz: number) => {
    const h = height(f.x + lx * co + lz * si, f.z - lx * si + lz * co);
    if (h < min) min = h;
    if (h > max) max = h;
    sum += h; n++;
  };
  if (f.halfL === undefined) {
    for (const q of rings) for (let a = 0; a < 12; a++) sample(Math.cos((a / 12) * Math.PI * 2) * f.r * q, Math.sin((a / 12) * Math.PI * 2) * f.r * q);
  } else {
    for (const q of [-1, -0.5, 0, 0.5, 1]) for (const p of [-1, 0, 1]) sample(p * f.r, q * f.halfL);
  }
  const center = height(f.x, f.z);
  return { min, max, mean: sum / n, center };
}

export interface SeatOpts extends Footprint {
  /** Blend distance from the footprint back into the natural ground (m). */
  skirt: number;
  /** Which ground level the piece takes: mean (default) cuts and fills equally. */
  level?: 'mean' | 'min' | 'max' | 'center';
  /** Grade along the piece's local -Z (dy per metre), e.g. a ramp's run-in following the fall line. */
  slope?: number;
  /** Earth is graded this far above the returned base, burying the foundation's edge (m). */
  bury?: number;
  /** Seat pads normally grade right up to masonry (no wall guard). */
  protect?: boolean;
  tag?: string;
}

/**
 * Terrain-adaptive seating: read the ground round a footprint, choose the base height, and grade a
 * pad so the earth meets the foundation all the way round (cut on the high side, fill on the low
 * side, a soft shoulder back into the slope). Returns the y the piece is placed at. By
 * construction nothing seated this way can float or stand in a trench.
 */
export function seatOnTerrain(g: TerrainComposer, o: SeatOpts): number {
  const span = groundSpan(g.height, o);
  const y = o.level === 'min' ? span.min : o.level === 'max' ? span.max : o.level === 'center' ? span.center : span.mean;
  g.add(L.pad(o.x, o.z, y + (o.bury ?? 0.15), o.r, o.skirt, { rotY: o.rotY, halfL: o.halfL, slope: o.slope, protect: o.protect, tag: o.tag }));
  return y;
}

/** Natural grade (dy per metre of travel along local -Z after rotY) under a footprint's length. */
export function gradeAlong(height: (x: number, z: number) => number, x: number, z: number, rotY: number, len: number) {
  const fx = -Math.sin(rotY), fz = -Math.cos(rotY);
  return (height(x + fx * len, z + fz * len) - height(x, z)) / len;
}

// ------------------------------------------------------------------------------------ audit

/** Foundation reach below each footed kit piece's origin (m): ground lower than this shows a gap. */
const FOOT: Partial<Record<AssetId, { r: number; reach: number }>> = {
  turretL: { r: 6.2, reach: 2.2 }, turretLB: { r: 6.2, reach: 2.2 }, turretS: { r: 2.6, reach: 2.2 },
};

export interface SeatReport { checked: number; worst: number; floating: { asset: string; x: number; z: number; drop: number }[] }

/**
 * Measure every footed piece against the ground the renderer will draw: the lowest ground round
 * its foundation relative to how far the foundation reaches. Stored on the course for verification.
 */
export function auditSeats(c: Course, height: (x: number, z: number) => number): SeatReport {
  const rep: SeatReport = { checked: 0, worst: 0, floating: [] };
  const note = (asset: string, x: number, z: number, drop: number) => {
    rep.worst = Math.min(rep.worst, drop);
    if (drop < 0) rep.floating.push({ asset, x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10, drop: Math.round(drop * 100) / 100 });
  };
  for (const p of c.placements) {
    const f = FOOT[p.asset];
    if (f) {
      rep.checked++;
      const r = f.r * Math.max(p.sx, p.sz);
      let worst = Infinity;
      for (const q of [0.6, 1, 1.25]) for (let a = 0; a < 24; a++) {
        const x = p.x + Math.cos((a / 24) * Math.PI * 2) * r * q, z = p.z + Math.sin((a / 24) * Math.PI * 2) * r * q;
        if (x > c.wallX(z) + 0.5 && c.wallAt(z)) continue; // behind the face the terrace stands higher
        worst = Math.min(worst, height(x, z) - (p.y - f.reach));
      }
      note(p.asset, p.x, p.z, worst);
    } else if (p.asset === 'gate') {
      rep.checked++;
      const co = Math.cos(p.rotY), si = Math.sin(p.rotY);
      for (const s of [-1, 1]) {
        const px = p.x + s * 11.37 * p.sx * co, pz = p.z - s * 11.37 * p.sx * si;
        let worst = Infinity;
        for (let a = 0; a < 12; a++) worst = Math.min(worst, height(px + Math.cos(a) * 2.4 * p.sx, pz + Math.sin(a) * 2.4 * p.sx) - (p.y - 0.5));
        note('gate', px, pz, worst);
      }
    } else if (p.asset === 'ramp' && p.x < c.wallX(p.z)) {
      // (a ramp on the wall-walk stands on the walk, not on the height array)
      rep.checked++;
      const co = Math.cos(p.rotY), si = Math.sin(p.rotY);
      let worst = Infinity;
      for (let f2 = 0; f2 <= 18; f2 += 3) for (const s of [-4, 4]) {
        const lx = s * p.sx;
        worst = Math.min(worst, height(p.x + lx * co - f2 * si, p.z - lx * si - f2 * co) - (p.y + p.shear * f2 - 0.5));
      }
      note('ramp', p.x, p.z, worst);
    } else if (p.asset === 'parapet') {
      // a stone course (a parapet, a drystone wall's chord): both foot edges along its length
      rep.checked++;
      const co = Math.cos(p.rotY), si = Math.sin(p.rotY), half = p.sz / 2;
      let worst = Infinity;
      const n = Math.max(2, Math.ceil(p.sz / 1.5));
      for (let i = 0; i <= n; i++) for (const lx of [-0.28, 0.28]) {
        const zl = -half + (p.sz * i) / n;
        worst = Math.min(worst, height(p.x + lx * co + zl * si, p.z - lx * si + zl * co) - (p.y - p.shear * zl));
      }
      note('parapet', p.x, p.z, worst);
    } else if (p.asset === 'cairn') {
      rep.checked++;
      const co = Math.cos(p.rotY), si = Math.sin(p.rotY), r = 0.62 * p.sx;
      let worst = Infinity;
      for (const [lx, lz] of [[0, 0], [-r, -r], [r, -r], [-r, r], [r, r]]) worst = Math.min(worst, height(p.x + lx * co + lz * si, p.z - lx * si + lz * co) - p.y);
      note('cairn', p.x, p.z, worst);
    } else if (p.asset === 'aqueduct') {
      rep.checked++;
      const half = 18 * p.sz;
      let worst = Infinity;
      for (const dz of [half - 1.6, -half + 1.6]) worst = Math.min(worst, height(p.x, p.z + dz) - (p.y - p.shear * dz - 18));
      note('aqueduct', p.x, p.z, worst);
    }
  }
  return rep;
}

// ------------------------------------------------------------------------------------ sight lines

export interface V3 { x: number; y: number; z: number }

/** Does the segment o + t*d (t in [0, len]) pass through a cliff piece's envelope? */
function rayHitsPiece(p: Placement, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, len: number) {
  const k = CLIFF_KIT[p.asset];
  if (!k) return false;
  const co = Math.cos(p.rotY), si = Math.sin(p.rotY);
  const lx0 = ox - p.x, lz0 = oz - p.z;
  // world -> local (inverse yaw); shear widens the vertical range a little
  const o0 = lx0 * co - lz0 * si, o1 = oy - p.y, o2 = lx0 * si + lz0 * co;
  const d0 = dx * co - dz * si, d1 = dy, d2 = dx * si + dz * co;
  const sh = Math.abs(p.shear) * (k.width / 2) * p.sz;
  const mn0 = 0, mx0 = k.depth * p.sx;
  const mn1 = -k.skirt * p.sy - sh, mx1 = k.height * p.sy + sh;
  const mn2 = -(k.width / 2) * p.sz, mx2 = (k.width / 2) * p.sz;
  let t0 = 0, t1 = len;
  const slab = (o: number, d: number, mn: number, mx: number) => {
    if (Math.abs(d) < 1e-9) return o >= mn && o <= mx;
    let a = (mn - o) / d, b = (mx - o) / d;
    if (a > b) { const q = a; a = b; b = q; }
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    return t0 <= t1;
  };
  return slab(o0, d0, mn0, mx0) && slab(o1, d1, mn1, mx1) && slab(o2, d2, mn2, mx2);
}

/**
 * Keep the escarpment off a landmark from every viewpoint: each cliff piece that stands across a
 * sight line from a viewer to a target point first steps down (the escarpment falls in height
 * toward the landmark, as a real ridge does), and if it still blocks at `minScale` of its height,
 * steps back from the wall until it clears. Returns how many pieces it changed.
 */
export function revealCliff(c: Course, height: (x: number, z: number) => number, viewers: V3[], targets: V3[], o: { minScale?: number; step?: number } = {}) {
  const minScale = o.minScale ?? 0.5, stepX = o.step ?? 10;
  let changed = 0;
  const blocked = (p: Placement) => {
    for (const v of viewers) {
      if (v.z < p.z - 60) continue; // piece behind the viewer
      for (const t of targets) {
        if (p.z < t.z) continue;
        const dx = t.x - v.x, dy = t.y - v.y, dz = t.z - v.z;
        const len = Math.hypot(dx, dy, dz);
        if (rayHitsPiece(p, v.x, v.y, v.z, dx / len, dy / len, dz / len, len)) return true;
      }
    }
    return false;
  };
  for (const p of c.placements) {
    if (!CLIFF_KIT[p.asset]) continue;
    const sy0 = p.sy;
    let moved = false;
    for (let it = 0; it < 80 && blocked(p); it++) {
      moved = true;
      if (p.sy > sy0 * minScale) p.sy = Math.max(sy0 * minScale, p.sy * 0.93);
      else {
        p.x += stepX;
        p.y = height(p.x + 3, p.z) - 4.5;
      }
    }
    if (moved) changed++;
  }
  return changed;
}

/** Viewpoints along a spine's riding line (chase-camera height), every `step` metres. */
export function lineViewers(spine: TrackSpine, height: (x: number, z: number) => number, z0: number, z1: number, step = 40, offsets = [-12, 0, 12], eye = 3.4): V3[] {
  const out: V3[] = [];
  for (let z = z0; z > z1; z -= step) for (const off of offsets) {
    const x = spine.x(z) + off;
    out.push({ x, y: height(x, z) + eye, z });
  }
  return out;
}
