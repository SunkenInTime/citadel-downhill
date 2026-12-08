// The rideable world: heightfield plus structures, with the spatial queries the sim needs.
// Pure TypeScript (sim/ and world/ never import three, render, audio or ui).
import { Heightfield, type SurfaceSample } from './Heightfield';
import {
  type Collider, type Deck, type Gate, type Placement, type Rail, type Ring, type Updraft,
  type WallSpan, type Zone, type CameraHint, type ShadowCaster, type NamedGap, type JumpInfo, type WallBay,
  type RockPiece, WALL_X, WALKWAY_H, MERLON_H, BAY, CLIFF_KIT,
} from './types';
import type { TrackSpine, SeatReport } from './spline';
import { WALL } from '../config/tuning';
import { CLIFF_FACE_DATA, CLIFF_FACE_STEP, CLIFF_FACE_BAND, CLIFF_FACE_Y0, CLIFF_FACE_BANDS } from './cliffFace';

/** Each cliff piece's measured face, decoded once (empty bands read as the piece's back: no rock). */
const cliffFaces = new Map<string, Float32Array | null>();
function cliffFace(asset: string): Float32Array | null {
  let f = cliffFaces.get(asset);
  if (f === undefined) {
    const s = CLIFF_FACE_DATA[asset], k = CLIFF_KIT[asset as keyof typeof CLIFF_KIT];
    f = null;
    if (s && k) {
      f = new Float32Array(s.length / 2);
      for (let i = 0; i < f.length; i++) {
        const c = s.substr(i * 2, 2);
        f[i] = c === 'zz' ? k.depth : parseInt(c, 36) / 10;
      }
    }
    cliffFaces.set(asset, f);
  }
  return f;
}
/** A rider's wheels ride over rock lower than this (m): a buried toe in the grass is not a wall. */
const ROCK_FOOT = 0.25;

export interface GroundHit extends SurfaceSample {
  stone: boolean;
  deck: Deck | null;
  walkway: boolean;
}

export interface RailHit {
  rail: Rail;
  seg: number;
  s: number;
  dist: number;
  px: number; py: number; pz: number;
  tx: number; ty: number; tz: number;
}

export interface CollideHit {
  hit: boolean;
  nx: number;
  nz: number;
  depth: number;
  collider: Collider | null;
  wall: boolean;
}

const BUCKET = 32;

/** A point in a wall bay's own frame (Course.bayAt). */
export interface BayHit {
  bay: WallBay | null;
  /** Across from the bay's meadow face line (+ into the wall), and along it (m from its uphill end). */
  lx: number;
  f: number;
  /** Height of the bay's foot here (its sheared base line). */
  foot: number;
}

/** Piecewise-linear lookup over sorted [x, y] pairs, clamped at both ends. */
function lerpTable(p: readonly (readonly [number, number])[], x: number) {
  if (x <= p[0][0]) return p[0][1];
  for (let i = 1; i < p.length; i++) {
    if (x <= p[i][0]) return p[i - 1][1] + (p[i][1] - p[i - 1][1]) * ((x - p[i - 1][0]) / (p[i][0] - p[i - 1][0]));
  }
  return p[p.length - 1][1];
}
/** Largest value of a piecewise-linear table over [a, b] (at an end or a knot inside). */
function tableMax(p: readonly (readonly [number, number])[], a: number, b: number) {
  let m = Math.max(lerpTable(p, a), lerpTable(p, b));
  for (const [k, v] of p) if (k > a && k < b && v > m) m = v;
  return m;
}
/**
 * The bay's meadow face as a collision line (bay-frame x by height above its foot): the kit's own
 * stone (WALL.faceProfile: battered plinth, plumb curtain, corbelled cornice, merlons). Below the
 * plinth it holds the face line itself, where the rubble footing and the sediment bank against it
 * meet the meadow (the same line the wall ride and its entry are tuned to).
 */
const BAY_FACE: readonly (readonly [number, number])[] = [[1.5, 0], ...WALL.faceProfile];
/** The proudest masonry (smallest bay-frame x) over heights [a, b] above the foot. */
function bayFace(a: number, b: number) {
  let m = Math.min(lerpTable(BAY_FACE, a), lerpTable(BAY_FACE, b));
  for (const [k, v] of BAY_FACE) if (k > a && k < b && v < m) m = v;
  return m;
}
/** A rider's height for collisions (m above the feet). */
export const RIDER_H = 1.6;
/** A drum's stone radius over a rider's body with their feet at `y` (its measured profile where it has one). */
export function drumRadius(c: Collider, y: number) {
  return c.prof ? tableMax(c.prof, y - c.foot!, y + RIDER_H - c.foot!) : c.r;
}

export class Course {
  readonly kind: 'descent' | 'endless';
  readonly hf: Heightfield;
  seed = 0;
  placements: Placement[] = [];
  rails: Rail[] = [];
  decks: Deck[] = [];
  colliders: Collider[] = [];
  gates: Gate[] = [];
  rings: Ring[] = [];
  updrafts: Updraft[] = [];
  walls: WallSpan[] = [];
  zones: Zone[] = [];
  hints: CameraHint[] = [];
  gaps: NamedGap[] = [];
  /** Every jump as laid (lip, launch, landing face and the speed band it was sized for). */
  jumps: JumpInfo[] = [];
  /** Fast meadow line centre (daisy drift) for camera/gate funnel hints. */
  lineX: (z: number) => number = () => -15;
  /** Hard lateral bounds of the rideable meadow. */
  boundsX: [number, number] = [-170, 90];
  casters: ShadowCaster[] = [];
  start = { x: -8, z: -10, heading: 0 };
  finishZ: number | null = null;
  /** World z the Citadel is anchored to (endless drags it along). */
  citadelZ = 0;
  /** Bumped when placements / features change. */
  version = 0;
  /** Meadow height at the wall face. */
  wallBase: (z: number) => number = () => 0;
  /** World X of the retaining wall's meadow face at z (constant WALL_X on Descent, 2D S-curve on Endless). */
  wallX: (z: number) => number = () => WALL_X;
  /** Horizontal slope d(wallX)/dz of the retaining wall at z (0 on Descent). */
  wallSlope: (z: number) => number = () => 0;
  /** Harmonic curve terms driving wallX(z) = WALL_X + sum(amp * sin(z * 2pi/wavelength + phase)), mirrored on the GPU. */
  wallCurve: ReadonlyArray<{ amp: number; wavelength: number; phase: number }> = [];
  /** Height used while placing features (endless: exact stamp evaluation ahead of rasterisation). */
  placeHeight: ((x: number, z: number) => number) | null = null;
  /** Endless streaming hook. */
  stream: ((riderZ: number) => void) | null = null;
  /** The parametric spine the course was assembled on (world/spline). */
  spine: TrackSpine | null = null;
  /** Terrain-adaptive seating audit of every footed kit piece (world/spline auditSeats). */
  seatReport: SeatReport | null = null;
  /** Which module laid down each stretch of the course, uphill to downhill. */
  layout: { name: string; z0: number; z1: number }[] = [];
  /**
   * Stretches of wall [zTop, zBot] where no culvert bay may stand: a bastion's run-in, kicker and
   * the face its flight meets read as one designed piece, never a ramp parked against a drain.
   */
  culvertFree: [number, number][] = [];

  /** The straight bays of every wall as placed (rebuilt from `placements` by reindex). */
  wallBays: WallBay[] = [];
  /** The escarpment pieces' rock colliders (rebuilt from `placements` by reindex; not in `colliders`). */
  rocks: Collider[] = [];

  private railB = new Map<number, Rail[]>();
  private deckB = new Map<number, Deck[]>();
  private colB = new Map<number, Collider[]>();
  private bayB = new Map<number, WallBay[]>();
  private tmp: SurfaceSample = { h: 0, nx: 0, ny: 1, nz: 0 };
  private bhs: BayHit[] = [0, 1, 2, 3].map(() => ({ bay: null, lx: 0, f: 0, foot: 0 }));
  private deckLx = 0;

  constructor(kind: 'descent' | 'endless', hf: Heightfield) {
    this.kind = kind;
    this.hf = hf;
  }

  private static add<T>(m: Map<number, T[]>, z0: number, z1: number, v: T) {
    const a = Math.floor(-Math.max(z0, z1) / BUCKET) - 1, b = Math.floor(-Math.min(z0, z1) / BUCKET) + 1;
    for (let k = a; k <= b; k++) {
      let arr = m.get(k);
      if (!arr) m.set(k, (arr = []));
      arr.push(v);
    }
  }
  private static get<T>(m: Map<number, T[]>, z: number): T[] | undefined {
    return m.get(Math.floor(-z / BUCKET));
  }

  /** Rebuild the spatial buckets after features change. */
  reindex() {
    this.railB.clear();
    this.deckB.clear();
    this.colB.clear();
    for (const r of this.rails) Course.add(this.railB, r.minZ, r.maxZ, r);
    for (const d of this.decks) {
      const ext = d.kind === 'ramp' ? d.len + d.halfW : d.len + d.halfW;
      Course.add(this.deckB, d.z - ext, d.z + ext, d);
    }
    for (const c of this.colliders) {
      const ext = c.kind === 'cyl' ? Math.max(c.r, c.prof ? tableMax(c.prof, -1e9, 1e9) : 0) : Math.max(c.halfX, c.halfZ) * 1.5;
      Course.add(this.colB, c.z - ext, c.z + ext, c);
    }
    // the wall-walk reads the bays as they were placed, so it stays in step with endless pruning
    this.bayB.clear();
    this.wallBays = [];
    for (const p of this.placements) {
      if ((p.asset !== 'wall' && p.asset !== 'wallB' && p.asset !== 'wallC') || p.corner) continue;
      const b: WallBay = { x: p.x, y: p.y, z: p.z, cos: Math.cos(p.rotY), sin: Math.sin(p.rotY), len: 24 * p.sz, shear: p.shear };
      this.wallBays.push(b);
      const zEnd = p.z - b.len * b.cos;
      Course.add(this.bayB, Math.min(p.z, zEnd) - 9, Math.max(p.z, zEnd) + 9, b);
    }
    // the escarpment's rock, read off the pieces where they finally stand (revealCliff steps them
    // down and back after they are laid; endless pruning drops them with their placements)
    this.rocks = [];
    for (const p of this.placements) {
      const k = CLIFF_KIT[p.asset], face = k && cliffFace(p.asset);
      if (!k || !face) continue;
      const halfZ = (k.width / 2) * p.sz, halfX = k.depth * p.sx;
      // the piece is sheared along its width: its foot runs that much higher and lower at the ends
      const lean = Math.abs(p.shear) * halfZ;
      const cos = Math.cos(p.rotY), sin = Math.sin(p.rotY);
      const rock: RockPiece = { face, slices: face.length / CLIFF_FACE_BANDS, sx: p.sx, sy: p.sy, sz: p.sz, y: p.y, shear: p.shear };
      const c: Collider = {
        kind: 'rock', x: p.x, z: p.z, r: 0, halfX, halfZ, cos, sin, thread: false, name: 'cliff',
        y0: p.y - k.skirt * p.sy - lean - 2, y1: p.y + k.height * p.sy + lean, rock,
      };
      this.rocks.push(c);
      // (the piece runs from its origin plane back into the hill: x 0..halfX, z +-halfZ, turned)
      const ext = Math.abs(halfX * sin) + Math.abs(halfZ * cos) + 1;
      Course.add(this.colB, p.z - ext, p.z + ext, c);
    }
    this.walls.sort((a, b) => b.zTop - a.zTop);
    this.version++;
  }

  wallAt(z: number): boolean {
    const w = this.walls;
    for (let i = 0; i < w.length; i++) if (z <= w[i].zTop && z >= w[i].zBot) return true;
    return false;
  }

  wallTop(z: number) { return this.wallBase(z) + WALKWAY_H; }

  /**
   * The wall bays standing at (x, z), each in its own frame, into `out` (returns how many). Each bay
   * is a straight sheared chord, so on a curving Endless wall this is the stone as built, not the
   * smooth `wallX` line. Where two chords meet at an angle, near the joint both bays' stone is there
   * (the point is read against each); in the sliver past both ends on the outside of a bend it is
   * read against the nearer one.
   */
  baysAt(x: number, z: number, out: BayHit[]): number {
    const bs = Course.get(this.bayB, z);
    if (!bs) return 0;
    // (the sliver outside a bend is at most ~0.4 m long at the back of the walk)
    let n = 0, near: WallBay | null = null, nearOver = 0.6, nearLx = 0, nearF = 0;
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      const dx = x - b.x, dz = z - b.z;
      const lx = dx * b.cos - dz * b.sin;
      if (lx < -6 || lx > 12) continue;
      const f = -(dx * b.sin + dz * b.cos);
      const over = f < 0 ? -f : f > b.len ? f - b.len : 0;
      if (over === 0 && n < out.length) {
        const h = out[n++];
        h.bay = b; h.lx = lx; h.f = f; h.foot = b.y + b.shear * f;
      } else if (over > 0 && over < nearOver) {
        near = b; nearOver = over; nearLx = lx; nearF = f;
      }
    }
    if (n === 0 && near) {
      const h = out[n++];
      h.bay = near; h.lx = nearLx; h.f = nearF; h.foot = near.y + near.shear * Math.min(near.len, Math.max(0, nearF));
    }
    return n;
  }

  /** The wall bay at (x, z) whose stone stands highest there (see baysAt), in its own frame. */
  bayAt(x: number, z: number, out: BayHit): boolean {
    const n = this.baysAt(x, z, this.bhs);
    out.bay = null;
    for (let i = 0; i < n; i++) {
      const h = this.bhs[i];
      if (!out.bay || h.foot > out.foot) { out.bay = h.bay; out.lx = h.lx; out.f = h.f; out.foot = h.foot; }
    }
    return out.bay !== null;
  }

  /** Ramp deck height `lf` metres up its run (no lateral test). */
  private static rampTop(d: Deck, lf: number) {
    const t = Math.min(1, Math.max(0, lf / d.len));
    return d.y0 + Math.min(d.len, Math.max(0, lf)) * d.slope + d.rampH * Math.pow(t, d.rampExp);
  }

  /** Deck height at (x,z) or NaN. Also writes the deck normal into tmp. */
  private deckHeight(d: Deck, x: number, z: number, out: SurfaceSample): number {
    const dx = x - d.x, dz = z - d.z;
    // local: lx along right, lf along forward (-Z rotated by rotY)
    const lx = dx * d.cos - dz * d.sin;
    const lf = -(dx * d.sin + dz * d.cos);
    this.deckLx = lx;
    if (Math.abs(lx) > d.halfW) return NaN;
    if (d.kind === 'box') {
      if (Math.abs(lf) > d.len) return NaN;
      const h = d.y0 + lf * d.slope;
      // normal: gradient along forward direction
      const fx = -d.sin, fz = -d.cos;
      const g = d.slope;
      const l = Math.sqrt(1 + g * g);
      out.nx = -fx * g / l; out.ny = 1 / l; out.nz = -fz * g / l;
      return h;
    }
    if (lf < 0 || lf > d.len) return NaN;
    const t = lf / d.len;
    // `slope` on a ramp is the grade it is seated on (dy per metre of local -Z): the wedge follows
    // the hillside so its whole sole meets the ground, and the lip stays rampH above it
    const h = d.y0 + lf * d.slope + d.rampH * Math.pow(t, d.rampExp);
    const g = d.slope + (d.rampH * d.rampExp * Math.pow(Math.max(t, 1e-4), d.rampExp - 1)) / d.len;
    const fx = -d.sin, fz = -d.cos;
    const l = Math.sqrt(1 + g * g);
    out.nx = -fx * g / l; out.ny = 1 / l; out.nz = -fz * g / l;
    return h;
  }

  /**
   * Ground under (x, z) for something at height `yRef`. On a wall bay the wall-walk is the kit's own
   * stone: the paving slab (WALKWAY_H) and, for whoever is already up at their height, the tops of
   * the breastwork's merlons and of the rear curb. Nothing stands in front of the cornice: off the
   * coping it is the meadow below.
   */
  groundAt(x: number, z: number, yRef: number, out: GroundHit): GroundHit {
    let sx = x;
    let pave = -Infinity, paveBay: WallBay | null = null, meadow = false;
    const hs = this.bhs, nb = this.baysAt(x, z, hs);
    for (let i = 0; i < nb; i++) {
      const foot = hs[i].foot, lx = hs[i].lx;
      const high = yRef > foot + WALKWAY_H - 1.6;
      if (high && lx >= BAY.slabX[0] && lx <= BAY.slabX[1]) {
        let p = foot + WALKWAY_H;
        // a raised top carries only what is already up at its height (a wheel on the paving reads
        // 0.4 m up: it meets the curb's face, it does not climb it)
        if (lx >= BAY.merlonX[0] && lx <= BAY.merlonX[1] && yRef >= foot + MERLON_H + 0.1) p = foot + MERLON_H;
        else if (lx >= BAY.curbX[0] && lx <= BAY.curbX[1] && yRef >= foot + BAY.curbTop + 0.1) p = foot + BAY.curbTop;
        if (p > pave) { pave = p; paveBay = hs[i].bay; }
      } else if (lx < (high ? BAY.slabX[0] : 3.5)) meadow = true;
    }
    // in front of the coping, or down at the foot of the masonry (the collider keeps it out): the
    // meadow, read clear of the heightfield's step up to the terrace
    if (!paveBay && meadow) {
      const wx = this.wallX(z);
      if (x > wx - 1.001) sx = wx - 1.001;
    }
    const walkway = paveBay !== null;
    this.hf.sample(sx, z, out);
    // On the wall-walk the wheels run on the kit's paving slab; the terrace under it is recessed
    // (types WALK_RECESS). The slab's own normal goes with it: the heightfield's 12 m step at the
    // wall face must never lend the paving its slope.
    if (paveBay && pave >= out.h) {
      const b = paveBay;
      const g = b.shear, l = Math.sqrt(1 + g * g);
      out.h = pave;
      out.nx = (b.sin * g) / l; out.ny = 1 / l; out.nz = (b.cos * g) / l;
    }
    out.stone = walkway || this.hf.mapAt(x, z, 3) > 0.5;
    out.deck = null;
    out.walkway = walkway;
    // A turret's roof carries whoever comes down onto it (the drum is never hollow): the deck
    // recessed inside its crenellated ring, and the ring's own top for whoever is up on it.
    const cs = Course.get(this.colB, z);
    if (cs) {
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        if (!c.prof) continue;
        const dx = x - c.x, dz = z - c.z, d2 = dx * dx + dz * dz;
        const R = c.prof[c.prof.length - 1][1];
        if (d2 > R * R) continue;
        const inRing = c.roof !== undefined && d2 < c.roofR! * c.roofR!;
        const top = inRing ? c.roof! : c.y1;
        if (top <= out.h || yRef < top - 0.25) continue;
        out.h = top; out.nx = 0; out.ny = 1; out.nz = 0;
        out.stone = true; out.walkway = false;
      }
    }
    const ds = Course.get(this.deckB, z);
    if (ds) {
      const t = this.tmp;
      for (let i = 0; i < ds.length; i++) {
        const d = ds[i];
        const h = this.deckHeight(d, x, z, t);
        // a ramp's flank is a stone face: along its edge the deck takes only what is (nearly) at its height
        const reach = d.kind === 'ramp' && Math.abs(this.deckLx) > d.halfW - 0.5 ? 0.1 : 0.8;
        if (h === h && h <= yRef + reach && h > out.h) {
          out.h = h; out.nx = t.nx; out.ny = t.ny; out.nz = t.nz;
          out.deck = d;
          out.stone = true;
        }
      }
    }
    return out;
  }

  /** Simple ground height for predictors / cameras (no deck logic beyond yRef). */
  heightAt(x: number, z: number, yRef = 1e9): number {
    const g = this.groundAt(x, z, yRef, scratchHit);
    return g.h;
  }

  /**
   * Push a rider-sized cylinder (feet at y, RIDER_H tall) out of colliders, the ramps' stone flanks
   * and the wall bays' masonry.
   */
  collide(x: number, y: number, z: number, radius: number, out: CollideHit): CollideHit {
    out.hit = false; out.depth = 0; out.collider = null; out.wall = false; out.nx = 0; out.nz = 0;
    const cs = Course.get(this.colB, z);
    if (cs) {
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        if (c.kind === 'cyl') {
          if (y > c.y1 - 0.15 || y + RIDER_H < c.y0) continue;
          const dx = x - c.x, dz = z - c.z;
          const d = Math.sqrt(dx * dx + dz * dz);
          // the drum's own stone over the rider's height: splayed foot, shaft, overhanging crown
          const R = drumRadius(c, y);
          // up on the roof deck, inside the crenellated ring: its inner face stands round the rider
          // (whoever is in the ring's own stone goes out by the nearer face)
          const ring = c.roof !== undefined && y > c.roof - 0.15 && d < (c.roofR! + R) / 2;
          const pen = ring ? d + radius - c.roofR! : R + radius - d;
          if (pen > out.depth) {
            const sg = ring ? -1 : 1;
            out.hit = true; out.depth = pen; out.nx = (sg * dx) / (d || 1); out.nz = (sg * dz) / (d || 1); out.collider = c; out.wall = false;
          }
        } else if (c.kind === 'rock') {
          if (y > c.y1 || y + RIDER_H < c.y0) continue;
          const dx = x - c.x, dz = z - c.z;
          const lx = dx * c.cos - dz * c.sin;
          const lz = dx * c.sin + dz * c.cos;
          if (lx > c.halfX || Math.abs(lz) > c.halfZ + radius) continue;
          // The rider's body in the piece's own height bands (its shear lifts the frame along its
          // width): the rock they can meet is what stands over their wheels up to their head, never
          // the toe buried under the grass nor an overhang above them.
          const rk = c.rock!, f = rk.face, n = rk.slices;
          const vy = (y - rk.y + rk.shear * lz) / rk.sy;
          // (the bands mostly within it: on a battered face a band reaching under the wheels reads the
          // rock's toe, a metre out into the grass)
          const ja = Math.min(CLIFF_FACE_BANDS - 1, Math.max(0, Math.round((vy + ROCK_FOOT / rk.sy - CLIFF_FACE_Y0) / CLIFF_FACE_BAND)));
          const jb = Math.min(CLIFF_FACE_BANDS - 1, Math.max(ja, Math.round((vy + RIDER_H / rk.sy - CLIFF_FACE_Y0) / CLIFF_FACE_BAND) - 1));
          // The face runs straight between slice centres (held level past the end ones). The rider
          // is pushed off its nearest point, so a step between slices is a corner, never a long
          // slanted line reaching out into the grass.
          const step = CLIFF_FACE_STEP * rk.sz;
          const u = (lz + c.halfZ) / step - 0.5;
          const i0 = Math.max(0, Math.floor(u - radius / step) - 1), i1 = Math.min(n - 1, Math.ceil(u + radius / step) + 1);
          let best = Infinity, cx = 0, cz = 0, ax = 0, az = 0, inside = false;
          for (let i = i0; i <= i1; i++) {
            let fi = Infinity;
            for (let j = ja; j <= jb; j++) { const v = f[i * CLIFF_FACE_BANDS + j]; if (v < fi) fi = v; }
            fi *= rk.sx;
            const bz = (i + 0.5) * step - c.halfZ;
            // the segment in from the previous centre (or, at the piece's end, level from its edge)
            const sx0 = i === i0 ? fi : ax, sz0 = i === i0 ? (i === 0 ? -c.halfZ - radius : bz) : az;
            for (let e = 0; e < (i === n - 1 ? 2 : 1); e++) {
              const ex = fi, ez = e ? c.halfZ + radius : bz;
              const qx0 = e ? fi : sx0, qz0 = e ? bz : sz0;
              const sx = ex - qx0, sz = ez - qz0, sl = sx * sx + sz * sz;
              const w = sl > 0 ? Math.min(1, Math.max(0, ((lx - qx0) * sx + (lz - qz0) * sz) / sl)) : 0;
              const px = qx0 + sx * w, pz = qz0 + sz * w;
              const d2 = (lx - px) * (lx - px) + (lz - pz) * (lz - pz);
              if (d2 < best) { best = d2; cx = px; cz = pz; }
              // which side of the face: the stretch that spans the rider's own z says
              if (sz > 0 && lz >= qz0 && lz <= ez) inside = lx > qx0 + (sx * (lz - qz0)) / sz;
            }
            ax = fi; az = bz;
          }
          const dist = Math.sqrt(best);
          const pen = inside ? radius + dist : radius - dist;
          if (pen > out.depth) {
            // out along the line from the rider to the face's nearest point (away from the rock)
            let nlx = -1, nlz = 0;
            if (dist > 1e-6) { const sg = inside ? 1 : -1; nlx = (sg * (cx - lx)) / dist; nlz = (sg * (cz - lz)) / dist; }
            out.hit = true; out.depth = pen;
            out.nx = nlx * c.cos + nlz * c.sin;
            out.nz = -nlx * c.sin + nlz * c.cos;
            out.collider = c; out.wall = false;
          }
        } else {
          const dx = x - c.x, dz = z - c.z;
          const lx = dx * c.cos - dz * c.sin;
          const lz = dx * c.sin + dz * c.cos;
          const dy = c.shear ? -c.shear * lz : 0;
          if (y > c.y1 + dy - 0.15 || y + RIDER_H < c.y0 + dy) continue;
          const px = c.halfX + radius - Math.abs(lx), pz = c.halfZ + radius - Math.abs(lz);
          if (px > 0 && pz > 0) {
            let nlx = 0, nlz = 0, pen: number;
            if (px < pz) { nlx = Math.sign(lx) || 1; pen = px; } else { nlz = Math.sign(lz) || 1; pen = pz; }
            if (pen > out.depth) {
              out.hit = true; out.depth = pen;
              out.nx = nlx * c.cos + nlz * c.sin;
              out.nz = -nlx * c.sin + nlz * c.cos;
              out.collider = c; out.wall = false;
            }
          }
        }
      }
    }
    // a bastion ramp is a solid stone wedge: below its deck its flanks and back are walls (its toe
    // runs out flush with the ground, and the deck itself is ground)
    const ds = Course.get(this.deckB, z);
    if (ds) {
      for (let i = 0; i < ds.length; i++) {
        const d = ds[i];
        if (d.kind !== 'ramp') continue;
        const dx = x - d.x, dz = z - d.z;
        const lx = dx * d.cos - dz * d.sin;
        const lf = -(dx * d.sin + dz * d.cos);
        if (lf < 0 || lf > d.len + radius || Math.abs(lx) > d.halfW + radius) continue;
        const top = Course.rampTop(d, lf);
        if (y >= top - 0.25 || y < d.y0 + d.slope * Math.min(lf, d.len) - 2) continue;
        const ps = d.halfW + radius - Math.abs(lx), pb = d.len + radius - lf;
        const side = ps <= pb;
        const pen = side ? ps : pb;
        if (pen > out.depth) {
          out.hit = true; out.depth = pen; out.collider = null; out.wall = false;
          if (side) { const sg = Math.sign(lx) || 1; out.nx = sg * d.cos; out.nz = -sg * d.sin; } else { out.nx = -d.sin; out.nz = -d.cos; }
        }
      }
    }
    // the wall bays' masonry, each in its own frame (near a joint in a bend, both bays' stone)
    const hs = this.bhs, nb = this.baysAt(x, z, hs);
    for (let i = 0; i < nb; i++) {
      const b = hs[i].bay!, lx = hs[i].lx, h = y - hs[i].foot;
      // Solid spans of the section across the bay [x0, x1]: out by whichever face is nearer
      // (dir: +1 pushes toward +lx, the terrace side; -1 toward the meadow). Up to two of them.
      let pen = 0, dir = 0, x0 = 0, x1 = 0, x2 = 0, x3 = 0, spans = 0;
      if (h < WALKWAY_H - 0.15) {
        // the body: from the proudest stone of the face over the rider's height back to the curb's
        // back, solid all through (never into a hollow)
        x0 = bayFace(h, h + RIDER_H); x1 = BAY.curbX[1]; spans = 1;
      } else if (h < MERLON_H - 0.25) {
        // up on the walk: the breastwork and merlons in front, the curb behind. Hop them or slide along them.
        x0 = BAY.merlonX[0]; x1 = BAY.merlonX[1]; spans = 1;
        if (h < BAY.curbTop - 0.05) { x2 = BAY.curbX[0]; x3 = BAY.curbX[1]; spans = 2; }
      }
      for (let k = 0; k < spans; k++) {
        const a = k ? x2 : x0, e = k ? x3 : x1;
        if (lx <= a - radius || lx >= e + radius) continue;
        const pOut = lx - (a - radius), pIn = e + radius - lx;
        const p = pOut < pIn ? pOut : pIn;
        if (p > pen) { pen = p; dir = pOut <= pIn ? -1 : 1; }
      }
      if (pen > out.depth) {
        out.hit = true; out.depth = pen; out.nx = dir * b.cos; out.nz = -dir * b.sin; out.collider = null; out.wall = true;
      }
    }
    return out;
  }

  /**
   * Nearest rail point to p within maxDist (3D). `skip` is a rail the magnet is not to find (the one
   * a transfer just left); `only`, when given, is the one rail it may find (the one it is aimed at).
   */
  nearestRail(x: number, y: number, z: number, maxDist: number, out: RailHit, skip: Rail | null = null, only: Rail | null = null): boolean {
    const rs = Course.get(this.railB, z);
    if (!rs) return false;
    let best = maxDist;
    let found = false;
    for (let i = 0; i < rs.length; i++) {
      const r = rs[i];
      if (r === skip || (only && r !== only)) continue;
      if (this.nearestOnRail(r, x, y, z, best, out)) { best = out.dist; found = true; }
    }
    return found;
  }

  /** Nearest point of one rail to p, if it is closer than maxDist (3D): written to `out`. */
  nearestOnRail(r: Rail, x: number, y: number, z: number, maxDist: number, out: RailHit): boolean {
    if (x < r.minX - maxDist || x > r.maxX + maxDist || z < r.minZ - maxDist || z > r.maxZ + maxDist) return false;
    if (y > r.maxY + maxDist + 2) return false;
    let best = maxDist, found = false;
    const p = r.pts;
    for (let k = 0; k < p.length / 3 - 1; k++) {
      const ax = p[k * 3], ay = p[k * 3 + 1], az = p[k * 3 + 2];
      const bx = p[k * 3 + 3], by = p[k * 3 + 4], bz = p[k * 3 + 5];
      const ex = bx - ax, ey = by - ay, ez = bz - az;
      const el2 = ex * ex + ey * ey + ez * ez;
      let t = ((x - ax) * ex + (y - ay) * ey + (z - az) * ez) / el2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = ax + ex * t, qy = ay + ey * t, qz = az + ez * t;
      const d = Math.sqrt((x - qx) ** 2 + (y - qy) ** 2 + (z - qz) ** 2);
      if (d < best) {
        best = d;
        found = true;
        const el = Math.sqrt(el2);
        out.rail = r; out.seg = k; out.s = r.cum[k] + t * el; out.dist = d;
        out.px = qx; out.py = qy; out.pz = qz;
        out.tx = ex / el; out.ty = ey / el; out.tz = ez / el;
      }
    }
    return found;
  }

  /** Rails whose bucket covers z (the transfer's search: a parallel rail is never far). */
  railsNear(z: number): readonly Rail[] {
    return Course.get(this.railB, z) ?? NO_RAILS;
  }

  /**
   * A stone top the tyres are just over (a cairn, a parapet's coping): the footprint grown by
   * `margin`, the tyres between `below` under its top and `reach` over it. Stones in `skip` (already
   * tapped this flight) are passed over. Returns the stone and its top under the tyres, or null.
   */
  stoneTop(x: number, y: number, z: number, margin: number, below: number, reach: number, skip: ReadonlySet<Collider>, out: { c: Collider | null; top: number }) {
    out.c = null; out.top = -Infinity;
    const cs = Course.get(this.colB, z);
    if (!cs) return out;
    let best = Infinity;
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      if (c.kind !== 'box' || (c.name !== 'cairn' && c.name !== 'parapet') || skip.has(c)) continue;
      const dx = x - c.x, dz = z - c.z;
      const lx = dx * c.cos - dz * c.sin;
      const lz = dx * c.sin + dz * c.cos;
      if (Math.abs(lx) > c.halfX + margin || Math.abs(lz) > c.halfZ + margin) continue;
      // (a sloped parapet's coping rises along it: the top under the tyres, held at its ends)
      const top = c.y1 - (c.shear ? c.shear * Math.max(-c.halfZ, Math.min(c.halfZ, lz)) : 0);
      const dy = y - top;
      if (dy < -below || dy > reach) continue;
      if (Math.abs(dy) < best) { best = Math.abs(dy); out.c = c; out.top = top; }
    }
    return out;
  }

  /** Point + tangent at arc length s along a rail. */
  railPoint(r: Rail, s: number, out: RailHit): RailHit {
    const p = r.pts, c = r.cum;
    const n = p.length / 3;
    s = Math.min(Math.max(s, 0), r.length);
    let k = 0;
    while (k < n - 2 && c[k + 1] < s) k++;
    const el = c[k + 1] - c[k];
    const t = el > 0 ? (s - c[k]) / el : 0;
    const ax = p[k * 3], ay = p[k * 3 + 1], az = p[k * 3 + 2];
    const ex = p[k * 3 + 3] - ax, ey = p[k * 3 + 4] - ay, ez = p[k * 3 + 5] - az;
    out.rail = r; out.seg = k; out.s = s; out.dist = 0;
    out.px = ax + ex * t; out.py = ay + ey * t; out.pz = az + ez * t;
    const l = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
    out.tx = ex / l; out.ty = ey / l; out.tz = ez / l;
    return out;
  }

  updraftAt(x: number, y: number, z: number): Updraft | null {
    for (const u of this.updrafts) {
      if (y < u.y0 || y > u.y1) continue;
      const dx = x - u.x, dz = z - u.z;
      if (dx * dx + dz * dz < u.r * u.r) return u;
    }
    return null;
  }

  zoneAt(z: number): number {
    for (let i = 0; i < this.zones.length; i++) if (z <= this.zones[i].z0 && z > this.zones[i].z1) return i;
    return this.zones.length - 1;
  }

  hintAt(z: number): CameraHint | null {
    for (const h of this.hints) if (z <= h.z0 && z >= h.z1) return h;
    return null;
  }
}

const scratchHit: GroundHit = { h: 0, nx: 0, ny: 1, nz: 0, stone: false, deck: null, walkway: false };
const NO_RAILS: readonly Rail[] = [];

export function makeRail(id: number, name: string, pts: number[], merlon = false): Rail {
  const n = pts.length / 3;
  const cum = new Float32Array(n);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pts[i * 3], y = pts[i * 3 + 1], z = pts[i * 3 + 2];
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); maxY = Math.max(maxY, y);
    if (i > 0) {
      const dx = x - pts[i * 3 - 3], dy = y - pts[i * 3 - 2], dz = z - pts[i * 3 - 1];
      cum[i] = cum[i - 1] + Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
  }
  return { id, name, pts: new Float32Array(pts), cum, length: cum[n - 1], merlon, minX, maxX, minZ, maxZ, maxY };
}
