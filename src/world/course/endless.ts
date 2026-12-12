// Endless Alpine Flow: a seeded, infinite traverse along the same mountainside (GAME_DESIGN §2.8),
// assembled on the same engine as the Descent: a TrackRecipe, a TrackSpine whose line the phrases
// weave, and the module catalog. Heights stream into a ring-buffer heightfield ahead of the rider,
// time-sliced in 64-row chunks; phrases, wall bays and cliff slots are planned ahead of the rows.
import { Course } from '../Course';
import { Heightfield } from '../Heightfield';
import { paintMap } from '../paint';
import { bakeSunCeiling } from '../sunCeiling';
import { CLIFF_X, WALL_X } from '../types';
import { ENDLESS } from '../../config/tuning';
import { mulberry32 } from '../../core/rng';
import { type TrackRecipe, TrackSpine, TerrainProfile, TerrainComposer } from '../spline';
import { type LevelCtx, fortressWall, escarpment, ridgeCorridor } from '../modules';
import { PHRASES, PhraseComposer, verge } from './phrases';
import { CROSS, VALLEY_GRADE, DESCENT_RECIPE } from './descent';

const GRADE = 0.092;
/** Where the retaining wall (and the terrace it holds) begins, down-course of the start. */
const WALL_START = -140;
/**
 * Provisional rows rasterised past the generated window so it ends on a closed wall head: the
 * horizon approach (40) + inset (20) fit cleanly inside, and rolling alpine brows ahead of the
 * rider obscure the transition naturally so only 64 lightweight rows are needed.
 */
const HORIZON_ROWS = 24;
/**
 * How far above the bench the Citadel and the range are hung in Endless (m). app/Game stands them
 * at their Descent base + (endlessBaseY(z) - 300), ~3.7 km ahead of the rider. Hung from the smooth
 * mean grade (never bobbing with local brows), their feet meet the distant horizon plane cleanly so
 * the Citadel and snowy alpine peaks rise majestically above the rolling green brows with zero sky
 * peeking underneath.
 */
const HORIZON_HANG = 280 - GRADE * (ENDLESS.aheadRows + HORIZON_ROWS) - 18;
export const endlessBaseY = (z: number) => 300 + GRADE * Math.min(0, z) + (z > 0 ? -z * 0.06 : 0) + HORIZON_HANG;

export function endlessRecipe(seed: number): TrackRecipe {
  return {
    name: 'Endless Alpine Flow',
    seed,
    // Smooth mean grade + rolling alpine swells: every ~420 m a broad meadow brow rises to obscure
    // the distant corridor & streaming horizon while dropping into exhilarating 10-12 deg chutes
    elevation: {
      y0: 300,
      grade: GRADE,
      upGrade: 0.06,
      swells: [
        { amp: 4.6, wavelength: 420, phase: Math.PI * 0.5 },
        { amp: 1.4, wavelength: 255, phase: (seed % 19) * 0.33 },
      ],
    },
    // Sweeping organic S-curves inside the curving 2D canyon
    line: {
      x: -44,
      clamp: [-104, 4],
      meander: [
        { amp: 24, wavelength: 620 },
        { amp: 8, wavelength: 370, phase: (seed % 13) * 0.25 },
      ],
    },
    width: 30,
    crossSlope: CROSS,
    valleyGrade: VALLEY_GRADE,
    // True 2D horizontal S-curving canyon: starts tangent to -Z at z=0 (phase=pi/2 -> zero slope
    // at start, facing cleanly down the valley) then sweeps ±75 m in big 2D horizontal S-bends
    wall: {
      spans: [[WALL_START, -1e9]],
      approach: 120,
      inset: 30,
      shoulder: 28,
      curve: [
        { amp: 52, wavelength: 900, phase: Math.PI * 0.5 },
        { amp: -22, wavelength: 520, phase: Math.PI * 0.5 },
      ],
    },
    // bold eastern cliff bays that swing in and out to frame each bend
    cliff: { offset: CLIFF_X - WALL_X, wander: { amp: 95, wavelength: 520, seed: seed % 997 } },
    // taller, closer framing western ridges so curves disappear naturally behind pine-crested hills
    ridge: {
      x: -178,
      half: 82,
      height: [16, 30],
      wavelength: 210,
      far: { x: -320, half: 90, height: [24, 44], wavelength: 390 },
      seed: 13 + (seed % 11),
    },
  };
}

export class EndlessGenerator {
  readonly course: Course;
  readonly spine: TrackSpine;
  private ground: TerrainComposer;
  private ctx: LevelCtx;
  private composer: PhraseComposer;
  private rowGen = 0;
  private zPlanned = 0; // phrases planned down to this z
  private wallPlanned = WALL_START;
  private cliffPlanned = 120;
  private rimPlanned = 320;
  private chain = 100;
  private phraseCount = 0;
  private lastPruneZ = 0;

  constructor(seed: number) {
    // Wider 768 m X span [-480, +288] accommodates the ±90 m 2D horizontal canyon S-curves cleanly
    const hf = new Heightfield(768, ENDLESS.windowRows, 1, -480, 200);
    hf.rowLo = 0;
    hf.rowHi = 0;
    const c = (this.course = new Course('endless', hf));
    c.seed = seed;
    const spine = (this.spine = new TrackSpine(endlessRecipe(seed)));
    this.ground = new TerrainComposer(new TerrainProfile(spine), hf);
    c.spine = spine;
    c.wallBase = spine.y;
    c.wallX = spine.wallX;
    c.wallSlope = spine.wallSlope;
    c.wallCurve = spine.wallCurveTerms;
    c.boundsX = [-280, 200];
    c.start = { x: spine.x(-14), z: -14, heading: spine.heading(-14) };
    c.zones = [{ name: 'Endless', z0: 1e9, z1: -1e9 }];
    c.lineX = spine.x;
    c.placeHeight = this.ground.height;
    c.stream = (riderZ) => this.stream(riderZ);
    const rnd = mulberry32(seed);
    this.composer = new PhraseComposer(rnd);
    this.ctx = { c, spine, ground: this.ground, rnd, chain: () => this.chain++, difficulty: 0 };
    this.zPlanned = -40;
    // initial window: enough rows ahead for the first 680 m + provisional horizon taper
    const initRows = Math.min(hf.nz - HORIZON_ROWS - 2, 200 + ENDLESS.aheadRows + 40);
    this.plan(hf.rowZ(initRows + 320));
    this.generateRows(initRows);
  }

  /** Plan phrases + structures down to zTarget. */
  private plan(zTarget: number) {
    const c = this.course;
    while (this.zPlanned > zTarget) {
      this.phraseCount++;
      this.ctx.difficulty = Math.min(2, this.phraseCount / 12);
      const name = this.composer.next();
      const len = PHRASES[name](this.ctx, this.zPlanned);
      // a flow or air phrase often gets a drystone wall, a side hit or a cairn strip on one flank
      verge(this.ctx, name, this.zPlanned, len);
      this.zPlanned -= len;
    }
    while (this.rimPlanned > this.zPlanned - 200) {
      ridgeCorridor(this.ctx, this.rimPlanned, this.rimPlanned - 260, { seed: 61 + (c.seed % 7) });
      this.rimPlanned -= 260;
    }
    while (this.cliffPlanned > this.zPlanned) {
      escarpment(this.ctx, this.cliffPlanned, this.cliffPlanned - 80);
      this.cliffPlanned -= 80;
    }
    c.reindex();
  }

  /**
   * Lay wall bays just in time, as rows are generated: down to the provisional horizon head and no
   * further, so no bay ever stands on the extruded ground beyond the window. Four bays a call keep
   * the rhythm (a large turret every fourth bay, watch turrets between); the head bays buried in
   * the hillside carry none.
   */
  private planWall(zTarget: number): boolean {
    if (this.wallPlanned <= zTarget) return false;
    const c = this.course;
    while (this.wallPlanned > zTarget) {
      const zTop = this.wallPlanned;
      fortressWall(this.ctx, { turretEvery: 4, spans: [[zTop, zTop - 24 * 4]] });
      this.wallPlanned -= 24 * 4;
    }
    // merge contiguous wall spans
    c.walls.sort((a, b) => b.zTop - a.zTop);
    const merged: typeof c.walls = [];
    for (const w of c.walls) {
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.zBot - w.zTop) < 0.5) last.zBot = w.zBot; else merged.push({ ...w });
    }
    c.walls = merged;
    c.reindex();
    return true;
  }

  private generateRows(upTo: number) {
    const hf = this.course.hf;
    const r0 = this.rowGen, r1 = Math.min(upTo, r0 + 4096);
    if (r1 <= r0) return;
    this.ground.rasterise(r0, r1);
    // Close the window on a compact provisional horizon taper (no stamps, no flower noise, no sun
    // ceiling bake — it sits > 640 m ahead behind rolling brows and is overwritten as the rider nears).
    const r2 = r1 + HORIZON_ROWS;
    const prevRowHi = hf.rowHi;
    const recipe = this.spine.recipe;
    const horizonInset = 8;
    const wallAdded = this.planWall(hf.rowZ(r1) - horizonInset);
    const horizon = new TrackSpine({
      ...recipe,
      wall: { ...recipe.wall, spans: [[WALL_START, hf.rowZ(r1) - horizonInset]], approach: 16, inset: horizonInset, growIn: 0 },
    });
    const hProf = new TerrainProfile(horizon);
    // Overlapping horizon rows only change on the wall-shoulder side (x >= wallX(z) - 36); brand-new
    // rows rasterise full width. Saves ~65% of horizon rasterisation work on every streaming tick.
    for (let r = r1; r < r2; r++) {
      const z = hf.rowZ(r);
      const wallCol = Math.max(0, Math.floor(hf.xToCol(this.spine.wallX(z) - 36)));
      const c0 = r < prevRowHi ? wallCol : 0;
      const base = hf.idx(0, r);
      for (let c = c0; c < hf.nx; c++) hf.h[base + c] = hProf.height(hf.colX(c), z);
    }
    hf.rowHi = r2;
    hf.rowLo = Math.max(0, r2 - hf.nz + 2);
    paintMap(this.course, r0, r1, { stone: () => 0, lineX: this.spine.x, meanGrade: GRADE });
    // Only back up 32 rows when planWall actually added new casters (once per 96 m); otherwise rows < r0 are already exact!
    const ceilStart = wallAdded || r0 === 0 ? Math.max(hf.rowLo, r0 - 32) : r0;
    bakeSunCeiling(this.course, this.course.casters, ceilStart, r1);
    // Lightweight plain-grass fill for the provisional horizon rows
    const map = hf.map, ceil = hf.ceil, nx = hf.nx;
    for (let r = r1; r < r2; r++) {
      const base = hf.idx(0, r);
      ceil.fill(0, base, base + nx);
      for (let c = 0; c < nx; c++) {
        const k = (base + c) * 4;
        map[k] = 255; map[k + 1] = 0; map[k + 2] = 0; map[k + 3] = 0;
      }
    }
    this.rowGen = r1;
    hf.markDirty(ceilStart, r2);
    hf.version++;
  }

  /** Called every frame with the rider's z: keep ~640 m generated ahead, prune behind. */
  stream(riderZ: number) {
    const hf = this.course.hf;
    const riderRow = Math.floor(hf.zToRow(riderZ));
    const want = riderRow + ENDLESS.aheadRows;
    if (this.zPlanned > hf.rowZ(want + 180)) this.plan(hf.rowZ(want + 320));
    if (this.rowGen < want) this.generateRows(this.rowGen + ENDLESS.chunk);
    // prune features well behind the rider once per 80 m
    if (this.lastPruneZ - riderZ >= 80) {
      this.lastPruneZ = riderZ;
      const cut = riderZ + 260;
      const c = this.course;
      const before = c.placements.length + c.rails.length + c.decks.length;
      c.placements = c.placements.filter((p) => p.z < cut + 60);
      c.rails = c.rails.filter((r) => r.minZ < cut);
      c.decks = c.decks.filter((d) => d.z < cut);
      c.colliders = c.colliders.filter((k) => k.z < cut);
      c.gates = c.gates.filter((g) => g.z < cut);
      c.rings = c.rings.filter((r) => r.z < cut);
      c.casters = c.casters.filter((k) => k.poly[1] < cut + 80);
      c.gaps = c.gaps.filter((g) => g.zBot < cut);
      c.updrafts = c.updrafts.filter((u) => u.z < cut);
      c.layout = c.layout.filter((s) => s.z1 < cut);
      c.jumps = c.jumps.filter((j) => j.lipZ < cut);
      this.ground.prune(cut);
      this.spine.pruneWeaves(cut);
      if (c.placements.length + c.rails.length + c.decks.length !== before) c.reindex();
    }
  }
}
