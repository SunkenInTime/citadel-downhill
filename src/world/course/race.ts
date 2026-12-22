// The Gauntlet: a race track down the last 2 km of the mountain to the Gatehouse. raceTrack.ts says
// where it runs. This shapes the ground along it and stands the practice park's obstacles on the
// straights, one skill to a stretch: carve, read bars, commit to a gap or go round, slalom, drift,
// beat the falling road, hold a rail.
import { mulberry32 } from '../../core/rng';
import { clamp } from '../../core/math';
import { Course } from '../Course';
import { Heightfield } from '../Heightfield';
import { escarpment, fortressWall, parapetGrindLine, pumpTrack, ridgeCorridor, seatGate, tabletopJump, type LevelCtx } from '../modules';
import { paintMap } from '../paint';
import { lineViewers, revealCliff, TerrainComposer, TerrainProfile, TrackSpine, type TrackRecipe } from '../spline';
import { band, L, sstep } from '../stamps';
import { bakeSunCeiling } from '../sunCeiling';
import { cliffSweep, DESCENT_RECIPE, megaArch } from './descent';
import { downhillBarLead, parkItems, placeItem, type ItemKind } from './parkItems';
import { watch } from './parkStone';
import { preparePracticeRails } from './practiceRails';
import { nearest, RACE, raceLength, raceSections, tracks, trackBend } from './raceTrack';
import { seatSurfaces, surface, surfaces } from './surfaces';

export { gridSlot, RACE, raceLength, raceSections } from './raceTrack';

/** The gaps on the drop side of the fork: the lip, and how far across. Hop at the lip to clear one. */
export const raceGaps = [{ d: 452, len: 11 }, { d: 540, len: 14 }, { d: 628, len: 12 }] as const;
/** The slalom's towers: metres across the track from its centre. Pass each on its open side. */
export const slalom = [{ d: 935, w: 5 }, { d: 972, w: -5 }, { d: 1009, w: 5 }, { d: 1046, w: -5 }] as const;

export function buildRace(): Course {
  const hf = new Heightfield(641, 3801, 1, -420, 200);
  const c = new Course('descent', hf);
  const y1 = 30, y0 = y1 + raceLength * RACE.grade;
  const main = tracks[0];
  const recipe: TrackRecipe = {
    ...DESCENT_RECIPE,
    name: 'The Gauntlet',
    elevation: { knots: [[-400, y0 + 118], [0, y0 + 100], [1000, y0 + 19], [-RACE.z0, y0], [-RACE.z1, y1], [3500, 18], [4200, 5]] },
    line: { x: -34, clamp: [-140, 0] },
    crossSlope: 0,
    cliff: { ...DESCENT_RECIPE.cliff, sweep: cliffSweep() },
  };
  const spine = new TrackSpine(recipe);
  // Modules and flower drifts follow the track.
  spine.x = z => main.x(RACE.z0 - z);
  const ground = new TerrainComposer(new TerrainProfile(spine), hf);
  c.spine = spine;
  c.wallBase = spine.y;
  c.placeHeight = ground.height;
  c.lineX = spine.x;
  c.boundsX = [-168, 24];
  c.start = { x: main.x(0), z: RACE.z0, heading: 0 };
  c.finishZ = RACE.z1;
  c.zones = raceSections.map((s, i) => ({
    name: s.name,
    z0: i ? RACE.z0 - s.d : 400,
    z1: i + 1 < raceSections.length ? RACE.z0 - raceSections[i + 1].d : -9999,
  }));
  let chain = 0;
  const ctx: LevelCtx = { c, ground, spine, rnd: mulberry32(11), difficulty: 0, chain: () => chain++ };
  const X = (d: number, w = 0) => main.x(d) + w;
  const Z = (d: number) => RACE.z0 - d;

  ridgeCorridor(ctx, 320, -3500, { seed: 61 });
  // The track is a trough with banks. Bends tilt into the turn, up to about 19 degrees. Off it the
  // hill is a good climb, so cutting a corner is slower than riding it.
  ground.add({
    x0: -165, x1: 20, z0: Z(-60), z1: Z(raceLength + 40), tag: 'trough',
    fn: (x, z, h) => {
      const d = RACE.z0 - z, { track, w } = nearest(x, d), half = track.half(d);
      const over = Math.max(0, Math.abs(w) - half);
      const ends = sstep(-55, -10, d) * sstep(raceLength + 38, raceLength - 60, d);
      // Where the hillside meets the wall or the outer bounds, come back down to it.
      const room = sstep(20, 6, x) * sstep(-165, -146, x);
      const tilt = clamp(trackBend(track, d) * 13, -0.34, 0.34);
      return h + ends * (7.5 * sstep(0, 13, over) * room - tilt * clamp(w, -half - 3, half + 3) * band(over, 0, 10));
    },
  });

  // Ground first: rollers off the line, gaps on the ledge, a table to throw tricks off, a pit under the rail.
  pumpTrack(ctx, Z(22), { count: 3, wavelength: 22, amp: 0.42, halfW: 17, x: X(0), name: 'Scramble Rollers' });
  for (const [i, g] of raceGaps.entries()) {
    const lip = 1.7, run = 13;
    ground.add(L.profile(() => X(g.d), Z(g.d - run), run + g.len + 26, 7, 4, k => {
      if (k <= run) return lip * (k / run) ** 1.7;
      return lip * (1 - sstep(run, run + 2.5, k)) - 3.2 * sstep(run + 0.5, run + 4, k) * sstep(run + g.len + 9, run + g.len - 1, k);
    }, X(g.d), X(g.d), 'fault'));
    c.gaps.push({ x: X(g.d), zTop: Z(g.d), zBot: Z(g.d + g.len), halfW: 7, name: ['Fissure', 'Cleft', 'Chasm'][i], points: 200 });
  }
  tabletopJump(ctx, Z(712), { x: X(712), lip: 2.7, ramp: 13, speed: 27, band: [20, 32], halfW: 12, maxDrop: 2, landAngle: 21, rings: false, name: 'Crown Jump' });
  ground.add({
    x0: X(1650) - 9, x1: X(1650) + 9, z0: Z(1618), z1: Z(1742), tag: 'rail-pit',
    fn: (x, z, h) => h - 2.6 * band(x - X(1650), 3.4, 4) * sstep(1626, 1640, RACE.z0 - z) * sstep(1738, 1722, RACE.z0 - z),
  });
  tabletopJump(ctx, Z(1822), { x: X(1850), lip: 2.4, ramp: 13, speed: 27, band: [20, 32], halfW: 14, maxDrop: 2, landAngle: 21, rings: false, name: 'Last Jump' });

  let index = 0;
  const put = (kind: ItemKind, x: number, d: number) => placeItem(c, kind, x, Z(d), index++);
  // Scramble: two pads for eight riders. The outside of the bend is the long way with the grip.
  for (const w of [-7, 7]) put('boost', X(85, w), 85);
  // High and Low: two bars across the whole road, so there is no empty lane. Read it and pick one.
  for (const [k, d] of [272, 308, 344].entries()) {
    const kinds: ItemKind[] = k === 0 ? ['hurdle', 'duck'] : k === 1 ? ['duck', 'hurdle'] : ['shutter', 'shutter'];
    kinds.forEach((kind, i) => put(kind, X(d, i ? 6.3 : -6.3), d));
  }
  // The Fork: three gaps straight ahead, or a longer sweep round the hill with a pad at its far end.
  put('boost', tracks[1].x(533), 533);
  // Watchmen: pass each tower on its open side.
  for (const g of slalom) for (const w of [g.w, g.w + Math.sign(g.w) * 5.4]) watch(ctx, X(g.d, w), Z(g.d));
  put('boost', X(1070), 1070);
  // Falling Road: two bridges side by side, twice. The first tyre on one drops it for everybody.
  for (const [k, d] of [1348, 1428].entries()) {
    for (const w of [-6.4, 6.4]) surface(c, 'collapse', X(d, w), Z(d), k ? 27 : 23).shared = true;
  }
  // The Rail: ride the coping over the pit for its speed, or dodge the shields on either side.
  parapetGrindLine(ctx, Z(1614), { x: X(1650), len: 108, name: 'High Line' });
  for (const [k, d] of [1658, 1704].entries()) for (const w of [-10, 10]) put('sweep', X(d, w + (k ? 1 : -1)), d);
  for (const w of [-7, 7]) put('boost', X(1766, w), 1766);

  seatGate(ctx, X(92), Z(98), 0, ctx.chain(), { scale: 1.6, name: 'Gauntlet Gate' });
  seatGate(ctx, X(700), Z(700), 0, ctx.chain(), { scale: 1.5, name: 'Fork Gate' });
  seatGate(ctx, X(1340), Z(1338), 0, ctx.chain(), { scale: 1.5, name: 'Bridge Gate' });
  seatGate(ctx, X(raceLength), RACE.z1, 0, ctx.chain(), { scale: 1.8, finish: true, name: 'Gatehouse', alabaster: true });

  fortressWall(ctx, { rhythm: () => 4, watch: () => 1 });
  escarpment(ctx, 120, -3700);
  revealCliff(c, ground.height, lineViewers(spine, ground.height, RACE.z0, RACE.z1 + 15, 60, [-14, 0, 14]), megaArch().points, { minScale: 0.62, step: 12 });

  ground.rasterise(0, hf.nz);
  c.placeHeight = null;
  seatSurfaces(c);
  preparePracticeRails(c);
  c.reindex();
  const bare = parkItems(c).flatMap(i => {
    if (i.kind === 'boost' || i.kind === 'spring') return [{ x: i.x, z: i.z, half: 3, len: 3.4 }];
    return i.kind === 'sweep' ? [] : [{ x: i.x, z: i.z + downhillBarLead - 0.5, half: 6, len: 1.2 }];
  });
  for (const m of surfaces(c)) bare.push({ x: X(1400), z: m.z - m.length / 2, half: 14, len: m.length / 2 + 1 });
  for (const g of raceGaps) bare.push({ x: X(g.d), z: Z(g.d + g.len / 2), half: 7.5, len: g.len / 2 + 1 });
  paintMap(c, 0, hf.nz, {
    lineX: c.lineX, meanGrade: RACE.grade,
    stone: (x, z) => {
      const d = RACE.z0 - z;
      if (d < -20 || d > raceLength + 8 || x < -165 || x > 20) return 0;
      const { track, w } = nearest(x, d), edge = Math.abs(w) - track.half(d);
      if (edge > 1.2) return 0;
      // A pale kerb down both sides, so the next bend reads from a long way off.
      if (d > 20 && edge > -0.3) return 1;
      if (Math.abs(d - 1.6) < 0.8 || Math.abs(d - raceLength) < 1.6) return 1;
      return bare.some(b => Math.abs(z - b.z) <= b.len && Math.abs(x - b.x) <= b.half) ? 1 : 0;
    },
  });
  bakeSunCeiling(c, c.casters, 0, hf.nz);
  return c;
}
