// The Gauntlet: a 1.6 km race down the last stretch of the mountain to the Gatehouse. It takes the
// practice park's obstacles and lays them across one broad trough, wide enough for eight riders
// abreast. Every row leaves more than one way through, so the race is about picking a line at speed.
// Everything is placed in (u, d): metres right of the trough's centre, metres down from the start.
import { mulberry32 } from '../../core/rng';
import { Course } from '../Course';
import { Heightfield } from '../Heightfield';
import {
  escarpment, fortressWall, parapetGrindLine, pumpTrack, ridgeCorridor, seatGate, tabletopJump, type LevelCtx,
} from '../modules';
import { paintMap } from '../paint';
import { lineViewers, revealCliff, TerrainComposer, TerrainProfile, TrackSpine, type TrackRecipe } from '../spline';
import { sstep } from '../stamps';
import { bakeSunCeiling } from '../sunCeiling';
import { cliffSweep, DESCENT_RECIPE, megaArch } from './descent';
import { downhillBarLead, parkItems, placeItem, type ItemKind } from './parkItems';
import { watch } from './parkStone';
import { preparePracticeRails } from './practiceRails';
import { seatSurfaces, surface, surfaces } from './surfaces';

export const RACE = {
  /** Centre of the trough, the start line and the Gatehouse. */
  x: -34, z0: -1560, z1: -3205,
  /** Flat riding width either side of the centre, before the banks rise. */
  half: 19,
  grade: 0.085,
  riders: 8,
  /** Clean tricks pay this many times the practice boost. */
  trickGain: 2.2,
};
export const raceLength = RACE.z0 - RACE.z1;
/** Named stretches, by distance from the start. The HUD calls them out as the leader reaches them. */
export const raceSections = [
  { name: 'Scramble', d: 0 },
  { name: 'High and Low', d: 150 },
  { name: 'Crown Jump', d: 395 },
  { name: 'Over and Under', d: 540 },
  { name: 'Watchmen', d: 760 },
  { name: 'Falling Road', d: 985 },
  { name: 'Royal Guard', d: 1185 },
  { name: 'Springboards', d: 1335 },
  { name: 'Gatehouse', d: 1530 },
] as const;

/** Each rider's place on the start line. Slot 0 is by the centre and later slots fan outwards. */
export function gridSlot(slot: number) {
  const k = slot % RACE.riders;
  const u = (k % 2 ? 1 : -1) * (1.9 + 3.8 * Math.floor(k / 2));
  return { x: RACE.x + u, z: RACE.z0, heading: 0 };
}

/** The three lanes a row of 12 m bars fills. */
const lanes = [-12.4, 0, 12.4];

export function buildRace(): Course {
  const hf = new Heightfield(641, 3801, 1, -420, 200);
  const c = new Course('descent', hf);
  const y1 = 30, y0 = y1 + raceLength * RACE.grade;
  const recipe: TrackRecipe = {
    ...DESCENT_RECIPE,
    name: 'The Gauntlet',
    elevation: { knots: [[-400, y0 + 140], [0, y0 + 122], [1300, y0 + 20], [-RACE.z0, y0], [-RACE.z1, y1], [3500, 18], [4200, 5]] },
    line: { x: RACE.x, clamp: [-70, 0] },
    crossSlope: 0,
    cliff: { ...DESCENT_RECIPE.cliff, sweep: cliffSweep() },
  };
  const spine = new TrackSpine(recipe);
  const ground = new TerrainComposer(new TerrainProfile(spine), hf);
  c.spine = spine;
  c.wallBase = spine.y;
  c.placeHeight = ground.height;
  c.lineX = spine.x;
  c.boundsX = [-96, 24];
  c.start = { x: RACE.x, z: RACE.z0, heading: 0 };
  c.finishZ = RACE.z1;
  c.zones = raceSections.map((s, i) => ({
    name: s.name,
    z0: i ? RACE.z0 - s.d : 400,
    z1: i + 1 < raceSections.length ? RACE.z0 - raceSections[i + 1].d : -9999,
  }));
  let chain = 0;
  const ctx: LevelCtx = { c, ground, spine, rnd: mulberry32(11), difficulty: 0, chain: () => chain++ };
  const X = (u: number) => RACE.x + u;
  const Z = (d: number) => RACE.z0 - d;

  ridgeCorridor(ctx, 320, -3500, { seed: 61 });
  // The banks. Ride up one to pass, or let it turn a wide line back into the race.
  ground.add({
    x0: X(-44), x1: X(44), z0: Z(-60), z1: Z(raceLength + 40), tag: 'trough',
    fn: (x, z, h) => {
      const u = Math.abs(x - RACE.x), d = RACE.z0 - z;
      return h + 4.6 * sstep(RACE.half, RACE.half + 11, u) * (1 - sstep(32, 44, u)) * sstep(-55, -10, d) * sstep(raceLength + 38, raceLength - 60, d);
    },
  });

  // Shape all the ground first, then stand the kit on it.
  pumpTrack(ctx, Z(24), { count: 3, wavelength: 22, amp: 0.42, halfW: 17, x: RACE.x, name: 'Scramble Rollers' });
  tabletopJump(ctx, Z(410), { x: RACE.x, lip: 2.7, ramp: 13, speed: 27, band: [21, 33], halfW: 16, maxDrop: 2, landAngle: 21, rings: false, name: 'Crown Jump' });
  tabletopJump(ctx, Z(1440), { x: RACE.x, lip: 2.4, ramp: 13, speed: 27, band: [21, 33], halfW: 16, maxDrop: 2, landAngle: 21, rings: false, name: 'Last Jump' });

  let index = 0;
  const put = (kind: ItemKind, u: number, d: number) => placeItem(c, kind, X(u), Z(d), index++);
  const row = (d: number, kinds: (ItemKind | undefined)[]) => kinds.forEach((k, i) => { if (k) put(k, lanes[i], d); });

  // Scramble: three boost pads for eight riders.
  for (const u of [-11, 0, 11]) put('boost', u, 108);

  // High and Low: hop, duck, or steer for the open lane. The open lane moves every row.
  row(180, ['hurdle', 'duck', undefined]);
  row(232, [undefined, 'hurdle', 'duck']);
  row(284, ['duck', undefined, 'hurdle']);
  row(336, ['hurdle', 'duck', 'hurdle']);

  // Over and Under: every lane has a moving bar. A coping up each bank skips all three rows.
  for (const u of [-20.5, 20.5]) parapetGrindLine(ctx, Z(556), { x: X(u), len: 150, name: 'Bank Rail' });
  for (const d of [600, 660, 720]) row(d, ['shutter', 'shutter', 'shutter']);

  // Watchmen: the gap between the towers closes from 15 m to 7 m. A pad waits behind the last pair.
  [7.5, 6.3, 5.2, 4.3].forEach((spread, i) => {
    const d = 790 + 46 * i;
    for (const side of [-1, 1]) {
      watch(ctx, X(side * (spread + 2.4)), Z(d));
      watch(ctx, X(side * (spread + 10.5)), Z(d + 23));
    }
  });
  put('boost', 0, 952);

  // Falling Road: three bridges side by side. The first tyre on a bridge starts dropping it for everyone.
  for (const [k, d] of [1000, 1090].entries()) {
    for (const u of lanes) surface(c, 'collapse', X(u), Z(d), k ? 26 : 22).shared = true;
  }

  // Royal Guard: moving shields, with a pad between the last two rows for whoever holds the middle.
  for (const [k, d] of [1210, 1258, 1306].entries()) {
    for (const u of k % 2 ? [-6.5, 6.5] : [-13, 0, 13]) put('sweep', u, d);
  }
  put('boost', 0, 1282);

  // Springboards: a pad throws you over the fence behind it. Miss the pad and you have to hop.
  for (const [k, d] of [1346, 1396].entries()) {
    for (const u of k ? [-8, 8] : [-13, 0, 13]) {
      put('spring', u, d);
      put('hurdle', u, d + 26);
    }
  }

  seatGate(ctx, X(0), Z(134), 0, ctx.chain(), { scale: 1.9, name: 'Gauntlet Gate' });
  seatGate(ctx, X(0), Z(752), 0, ctx.chain(), { scale: 1.9, name: 'Watch Gate' });
  seatGate(ctx, X(0), RACE.z1, 0, ctx.chain(), { scale: 1.9, finish: true, name: 'Gatehouse', alabaster: true });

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
  for (const m of surfaces(c)) bare.push({ x: RACE.x, z: m.z - m.length / 2, half: RACE.half, len: m.length / 2 + 1 });
  paintMap(c, 0, hf.nz, {
    lineX: c.lineX, meanGrade: RACE.grade,
    stone: (x, z) => {
      const u = Math.abs(x - RACE.x);
      if (u > RACE.half) return 0;
      // The start and the finish, the pit under the bridges, and a bare patch wherever paint or a pad
      // would otherwise be lost in the grass.
      if (Math.abs(z - RACE.z0 + 1.6) < 0.8 || Math.abs(z - RACE.z1) < 1.6) return 1;
      return bare.some(b => Math.abs(z - b.z) <= b.len && Math.abs(x - b.x) <= b.half) ? 1 : 0;
    },
  });
  bakeSunCeiling(c, c.casters, 0, hf.nz);
  return c;
}
