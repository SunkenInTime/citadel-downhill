// Old Town: a stepped quarter the race runs through. Five columns of houses with four streets
// between them, cut into the hill so the square above it is level with the eaves. Ride off the edge
// into the streets, or off a ramp and stay up on the roofs. Plain data; RaceProps draws it.
import { hash2 } from '../../core/rng';
import type { Course } from '../Course';
import { buildRamp, collider } from '../placement';
import { RACE } from './raceTrack';

export interface House {
  x: number; z: number;
  /** Half width and half length, eaves above the ground at its centre, and the ridge above that. */
  w: number; l: number; h: number; ridge: number;
  /** Ground under the centre and its fall per metre down the hill. */
  y: number; grade: number;
  /** A tall house blocks the way over the roofs. */
  tall: boolean;
  tint: number;
}
export const TOWN = { from: 742, to: 1172, x: [-109, -87, -65, -43, -21], streets: [-98, -76, -54, -32], row: 36, first: 762, rows: 12, cut: 5 } as const;
/** Squares: [column, row] with no house, where the streets join. */
const squares = new Set(['1,3', '1,4', '2,6', '2,7', '3,9', '3,10', '3,2', '0,7', '4,5', '1,8']);
const towns = new WeakMap<Course, House[]>();
export const houses = (c: Course) => towns.get(c) ?? [];

/** After the ground is final and before the course is indexed. */
export function buildTown(c: Course) {
  const list: House[] = [];
  towns.set(c, list);
  TOWN.x.forEach((x, i) => {
    for (let r = 0; r < TOWN.rows; r++) {
      if (squares.has(`${i},${r}`)) continue;
      const z = RACE.z0 - TOWN.first - r * TOWN.row, l = 12.5, w = 5.9, k = hash2(i, r, 5);
      const y = c.hf.heightAt(x, z), grade = (c.hf.heightAt(x, z - l) - c.hf.heightAt(x, z + l)) / (2 * l);
      // The first rows sit just below the square, so riding straight off it lands on them.
      const tall = r > 1 && k > 0.84, h = tall ? 11 : r < 2 ? 3.9 : 4.4 + k * 0.9, ridge = tall ? 3 : 1.1 + hash2(i, r, 9) * 0.7;
      list.push({ x, z, w, l, h, ridge, y, grade, tall, tint: hash2(i, r, 3) });
      collider(c, { kind: 'box', x, z, halfX: w, halfZ: l, y0: y - 6, y1: y + h - 0.1, shear: grade, name: 'house' });
      // Two faces meeting at a ridge across the street: a roller to pop off.
      for (const s of [-1, 1]) {
        c.decks.push({ kind: 'box', name: 'Roof', x, z: z - s * l / 2, rotY: 0, cos: 1, sin: 0, halfW: w + 0.5, len: l / 2 + 0.05,
          y0: y + h + ridge / 2 + grade * s * l / 2, slope: grade - s * ridge / l, rampH: 0, rampExp: 1 });
      }
    }
  });
}

/** Ramps off the square onto the roofs. The streets either side run straight down. */
export function townRamps(c: Course, height: (x: number, z: number) => number) {
  for (const x of [TOWN.x[1], TOWN.x[2], TOWN.x[3]]) {
    const z = RACE.z0 - 721;
    buildRamp(c, x, z, 0, { y: height(x, z) - 0.04, slope: (height(x, z - 16) - height(x, z)) / 16, name: 'Roof Ramp' });
  }
}
