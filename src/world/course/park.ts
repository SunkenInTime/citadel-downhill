import { mulberry32 } from '../../core/rng';
import { Course } from '../Course';
import { Heightfield } from '../Heightfield';
import { fortressWall, type LevelCtx } from '../modules';
import { paintMap } from '../paint';
import { TerrainComposer, TerrainProfile, TrackSpine, type TrackRecipe } from '../spline';
import { band } from '../stamps';
import { DESCENT_RECIPE } from './descent';
import { terrainStations } from './parkTerrain';
import { stoneStations } from './parkStone';
import { itemStations } from './parkItems';
import { seatSurfaces } from './surfaces';
import { preparePracticeRails } from './practiceRails';

export interface Station {
  name: string;
  hint: string;
  build(ctx: LevelCtx, x: number, z: number): void;
}

export const stations = [...terrainStations, ...stoneStations, ...itemStations];
export const runLength = 410;
const width = 40;
const center = (i: number) => -144 + (i % 5) * width;
export const startAt = (i: number) => ({ x: center(i), z: -20 - Math.floor(i / 5) * 500, heading: 0 });

/** The lanes have no fences. Use the lane the rider is actually in for cues. */
export function laneAt(line: number, x: number) {
  const row = line - line % 5;
  const col = Math.round((x - center(row)) / width);
  return col >= 0 && col < 5 ? row + col : undefined;
}

export function buildPark() {
  const hf = new Heightfield(641, 3801, 1, -420, 200);
  const c = new Course('descent', hf);
  const recipe: TrackRecipe = {
    ...DESCENT_RECIPE, name: 'Playground', elevation: { y0: 300, grade: 0.085 },
    line: { x: -64, clamp: [-165, 28] }, crossSlope: 0, valleyGrade: 0,
    ridge: { ...DESCENT_RECIPE.ridge, x: -260 },
    wall: { ...DESCENT_RECIPE.wall, spans: [[144, -3240]] },
  };
  const spine = new TrackSpine(recipe);
  const ground = new TerrainComposer(new TerrainProfile(spine), hf);
  c.boundsX = [-195, 90];
  c.spine = spine;
  c.wallBase = spine.y;
  c.placeHeight = ground.height;
  c.lineX = spine.x;
  c.zones = ['Earthworks', 'High country', 'Stoneworks', 'Ramparts', 'Relics', 'Trials'].map((name, i) =>
    ({ name, z0: i ? -500 * i : 400, z1: i === 5 ? -9999 : -500 * (i + 1) }));
  let chain = 0;
  const ctx: LevelCtx = { c, ground, spine, rnd: mulberry32(7), difficulty: 0, chain: () => chain++ };
  stations.forEach((station, i) => {
    const { x, z } = startAt(i);
    // A berm can weave its spine. Give each lane its own so the next builder always starts straight.
    const lane = new TrackSpine({ ...recipe, line: { ...recipe.line, x } });
    const first = ground.stamps.length;
    station.build({ ...ctx, spine: lane, rnd: mulberry32(71 + i) }, x, z);
    // A jump's landing cut can be wider than its lip. Feather it before the neighbouring run.
    for (const stamp of ground.stamps.slice(first)) {
      const fn = stamp.fn;
      stamp.x0 = Math.max(stamp.x0, x - 20);
      stamp.x1 = Math.min(stamp.x1, x + 20);
      stamp.fn = (u, v, h) => h + band(u - x, 15, 5) * (fn(u, v, h) - h);
    }
  });
  ctx.wallClear = [[-1490, -1940]];
  fortressWall(ctx, { turretEvery: 6 });
  ground.rasterise(0, hf.nz);
  c.placeHeight = null;
  // The longer practice runs use the same contact rules as the grid.
  c.gates.length = c.rings.length = 0;
  seatSurfaces(c);
  preparePracticeRails(c);
  c.reindex();
  paintMap(c, 0, hf.nz, {
    lineX: c.lineX, meanGrade: 0.085,
    // A paired stone stripe across each run-out marks the timing line.
    stone: (x, z) => x >= -163 && x < 30 && z >= -2950 && z < 0 && Math.abs(((-z) % 500) - (20 + runLength)) === 2 ? 1 : 0,
  });
  return c;
}
