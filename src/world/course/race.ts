// The Gauntlet: a race track down the last 2 km of the mountain to the Gatehouse. raceTrack.ts says
// where it runs. This shapes the ground along it and stands the practice park's obstacles on the
// straights, one skill to a stretch: carve, read bars, commit to a gap or go round, slalom, drift,
// thread a needle, beat the falling road, hold a rail. Most stretches also have a way over the top.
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
import { buildRamp } from '../placement';
import { buildTown, TOWN, townRamps } from './town';
import { preparePracticeRails } from './practiceRails';
import { nearest, RACE, raceLength, raceSections, tracks, trackBend } from './raceTrack';
import { seatSurfaces, surface, surfaces } from './surfaces';

export { gridSlot, RACE, raceLength, raceSections } from './raceTrack';

/** The gaps on the drop side of the fork: the lip, and how far across. Hop at the lip to clear one. */
export const raceGaps = [{ d: 452, len: 11 }, { d: 540, len: 14 }, { d: 628, len: 12 }] as const;
/** Straight on from the needle: a ramp, then a line of balloons that ends beside the rail. */
export const balloonRamp = { x: -34, d: 1258 };
export const balloons = [{ x: -36, d: 1322 }, { x: -40, d: 1378 }, { x: -43, d: 1439 }, { x: -44, d: 1508 }] as const;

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
  // Open meadow. Bends tilt into the turn and have a berm on the outside to lean on, and that is all:
  // the way down is wherever you like. At Old Town the hill steps down to the height of a house.
  ground.add({
    x0: -165, x1: 20, z0: Z(-60), z1: Z(raceLength + 40), tag: 'bends',
    fn: (x, z, h) => {
      const d = RACE.z0 - z, { track, w } = nearest(x, d), half = track.half(d), bend = trackBend(track, d);
      if (d > TOWN.from - 30 && d < TOWN.to + 20) return h;
      const over = Math.max(0, Math.abs(w) - half), outside = Math.sign(w) === -Math.sign(bend);
      const berm = outside ? 3.4 * clamp(Math.abs(bend) * 60, 0, 1) * sstep(0, 8, over) * (1 - sstep(13, 26, over)) : 0;
      return h + berm - clamp(bend * 13, -0.34, 0.34) * clamp(w, -half - 3, half + 3) * band(over, 0, 10);
    },
  });
  ground.add({
    x0: -140, x1: 0, z0: Z(TOWN.from - 4), z1: Z(TOWN.to + 130), tag: 'town',
    fn: (x, z, h) => {
      const d = RACE.z0 - z;
      return h - TOWN.cut * sstep(TOWN.from - 1.5, TOWN.from + 1.5, d) * (1 - sstep(TOWN.to, TOWN.to + 125, d)) * sstep(-140, -118, x) * sstep(0, -12, x);
    },
  });
  // The hill in the fork. Over the top is the third way: slow up, then the biggest view and the longest drop.
  ground.add(L.knoll(-61, Z(532), 27, 105, 12));

  pumpTrack(ctx, Z(22), { count: 3, wavelength: 22, amp: 0.42, halfW: 17, x: X(0), name: 'Scramble Rollers' });
  for (const [i, g] of raceGaps.entries()) {
    const lip = 1.7, run = 13;
    ground.add(L.profile(() => X(g.d), Z(g.d - run), run + g.len + 26, 11, 4, k => {
      if (k <= run) return lip * (k / run) ** 1.7;
      return lip * (1 - sstep(run, run + 2.5, k)) - 3.2 * sstep(run + 0.5, run + 4, k) * sstep(run + g.len + 9, run + g.len - 1, k);
    }, X(g.d), X(g.d), 'fault'));
    c.gaps.push({ x: X(g.d), zTop: Z(g.d), zBot: Z(g.d + g.len), halfW: 11, name: ['Fissure', 'Cleft', 'Chasm'][i], points: 200 });
  }
  ground.add({
    x0: X(1650) - 9, x1: X(1650) + 9, z0: Z(1618), z1: Z(1742), tag: 'rail-pit',
    fn: (x, z, h) => h - 2.6 * band(x - X(1650), 3.4, 4) * sstep(1626, 1640, RACE.z0 - z) * sstep(1738, 1722, RACE.z0 - z),
  });
  tabletopJump(ctx, Z(1822), { x: X(1850), lip: 2.4, ramp: 13, speed: 27, band: [20, 32], halfW: 14, maxDrop: 2, landAngle: 21, rings: false, name: 'Last Jump' });
  townRamps(c, ground.height);
  {
    const { x, d } = balloonRamp, y = ground.height(x, Z(d));
    buildRamp(c, x, Z(d), 0, { y: y - 0.04, slope: (ground.height(x, Z(d + 16)) - y) / 16, name: 'Balloon Ramp' });
  }

  let index = 0;
  const needles: { x: number; d: number }[] = [];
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
  // The Needle: twin towers with a gap you can fit through, and open road either side for anyone who doubts it.
  for (const u of [-17, 0, 17]) {
    for (const side of [-1, 1]) watch(ctx, X(1212, u + side * 3.5), Z(1212));
    needles.push({ x: X(1212, u), d: 1212 });
  }
  // Falling Road: two bridges side by side, twice. The first tyre on one drops it for everybody.
  for (const [k, d] of [1348, 1428].entries()) {
    for (const w of [-6.4, 6.4]) surface(c, 'collapse', X(d, w), Z(d), k ? 27 : 23).shared = true;
  }
  // The Rail: ride the coping over the pit for its speed, or dodge the shields on either side.
  parapetGrindLine(ctx, Z(1614), { x: X(1650), len: 108, name: 'High Line' });
  for (const [k, d] of [1658, 1704].entries()) for (const w of [-10, 10]) put('sweep', X(d, w + (k ? 1 : -1)), d);
  for (const w of [-7, 7]) put('boost', X(1766, w), 1766);

  seatGate(ctx, X(92), Z(98), 0, ctx.chain(), { scale: 1.6, name: 'Gauntlet Gate' });
  seatGate(ctx, X(682), Z(682), 0, ctx.chain(), { scale: 1.2, name: 'Town Gate' });
  seatGate(ctx, X(raceLength), RACE.z1, 0, ctx.chain(), { scale: 1.8, finish: true, name: 'Gatehouse', alabaster: true });

  fortressWall(ctx, { rhythm: () => 4, watch: () => 1 });
  escarpment(ctx, 120, -3700);
  revealCliff(c, ground.height, lineViewers(spine, ground.height, RACE.z0, RACE.z1 + 15, 60, [-14, 0, 14]), megaArch().points, { minScale: 0.62, step: 12 });

  ground.rasterise(0, hf.nz);
  c.placeHeight = null;
  seatSurfaces(c);
  buildTown(c);
  const canvas = (x: number, d: number, up: number, r: number, sag: number) => {
    Object.assign(placeItem(c, 'canvas', x, Z(d), index++), { y: hf.heightAt(x, Z(d)) + up, r, sag });
  };
  // Market canopies: off a spring in a square, onto the canvas, up onto the roofs.
  for (const [x, d] of [[-87, 868], [-65, 976], [-43, 1084], [-54, 790], [-32, 800]]) {
    put('spring', x, d);
    canvas(x, d + 25, 3, 3.6, 0.5);
  }
  // Festival balloons over the falling road. Miss one and you are back on the ground with everybody else.
  for (const b of balloons) canvas(b.x, b.d, 9, 9.5, 2.6);
  for (const n of needles) Object.assign(placeItem(c, 'needle', n.x, Z(n.d), index++), { r: 1.4 });
  preparePracticeRails(c);
  c.reindex();
  const bare = parkItems(c).flatMap(i => {
    if (i.kind === 'canvas' || i.kind === 'needle') return [];
    if (i.kind === 'boost' || i.kind === 'spring') return [{ x: i.x, z: i.z, half: 3, len: 3.4 }];
    return i.kind === 'sweep' ? [] : [{ x: i.x, z: i.z + downhillBarLead - 0.5, half: 6, len: 1.2 }];
  });
  for (const m of surfaces(c)) bare.push({ x: X(1400), z: m.z - m.length / 2, half: 14, len: m.length / 2 + 1 });
  for (const g of raceGaps) bare.push({ x: X(g.d), z: Z(g.d + g.len / 2), half: 11.5, len: g.len / 2 + 1 });
  paintMap(c, 0, hf.nz, {
    lineX: c.lineX, meanGrade: RACE.grade,
    stone: (x, z) => {
      const d = RACE.z0 - z;
      if (d < -20 || d > raceLength + 8 || x < -165 || x > 20) return 0;
      // Old Town is paved. Everywhere else is grass, bar the lines and whatever would be lost in it.
      if (d > TOWN.from - 24 && d < TOWN.to + 6) return x > -116 && x < -13 ? 1 : 0;
      if (Math.abs(x - main.x(d)) < 20 && (Math.abs(d - 1.6) < 0.8 || Math.abs(d - raceLength) < 1.6)) return 1;
      return bare.some(b => Math.abs(z - b.z) <= b.len && Math.abs(x - b.x) <= b.half) ? 1 : 0;
    },
  });
  bakeSunCeiling(c, c.casters, 0, hf.nz);
  return c;
}
