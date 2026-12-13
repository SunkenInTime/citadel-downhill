import type { Course } from '../Course';
import type { Station } from './park';
import { surface, type SurfaceKind } from './surfaces';

export type ItemKind = 'boost' | 'spring' | 'hurdle' | 'duck' | 'sweep' | 'shutter' | 'manual';

export interface ParkItem {
  kind: ItemKind;
  x: number;
  z: number;
  index: number;
  hit: number;
  success: boolean;
}

const courses = new WeakMap<Course, ParkItem[]>();
export function parkItems(c: Course) {
  let items = courses.get(c);
  if (!items) courses.set(c, items = []);
  return items;
}

export function placeItem(c: Course, kind: ItemKind, x: number, z: number, index: number) {
  const item = { kind, x, z, index, hit: -1, success: false };
  parkItems(c).push(item);
  return item;
}

// Shared by the fixed step and the meshes. Phases start over on every retry.
export function offset(i: ParkItem, t: number) {
  return i.kind === 'sweep' ? 5.4 * Math.sin(1.65 * t + i.index * 2.1) : 0;
}
export function lift(i: ParkItem, t: number) {
  return i.kind === 'shutter' ? 3.2 * Math.max(0, Math.min(1, 0.5 + Math.sin(t * 2.2 + i.index * 1.8))) : 0;
}

type Place = (kind: ItemKind, distance: number, lateral?: number) => void;
type Track = (kind: SurfaceKind, distance: number, setting: number) => void;

function station(name: string, hint: string, layout: (put: Place, track: Track) => void): Station {
  return { name, hint, build({ c }, x, z) {
    let index = 0;
    layout((kind, d, dx = 0) => placeItem(c, kind, x + dx, z - d, index++),
      (kind, d, value) => surface(c, kind, x, z - d, value));
  } };
}

export const itemStations: Station[] = [
  station('Express Post', 'Link blue chevrons for speed. Weave past the red bars.', put => {
    [0, -4, 4, -4, 4, 0].forEach((dx, j) => {
      put('boost', 42 + j * 59, dx);
      if (dx) put('hurdle', 42 + j * 59, -Math.sign(dx) * 4);
    });
  }),
  station('Springboard', 'Crouch on a spring for more lift. Clear the fences.', put => {
    for (const d of [42, 127, 212, 297]) {
      put('spring', d);
      put('hurdle', d + 28);
    }
  }),
  station('High and Low', 'Hop red hurdles. Tuck beneath the blue bars.', put => {
    (['hurdle', 'duck', 'hurdle', 'duck', 'duck', 'hurdle', 'hurdle', 'duck'] as const)
      .forEach((kind, j) => put(kind, 46 + 43 * j));
  }),
  station('Royal Guard', 'Dodge the moving shields.', put => {
    for (let j = 0; j < 8; j++) put('sweep', 44 + 44 * j);
  }),
  station('Portcullis', 'Brake to time the rising gates. Tuck for a tighter gap.', put => {
    for (let j = 0; j < 6; j++) put('shutter', 48 + 59 * j);
  }),
  station('Washboard', 'Lift the front wheel above each set of bumps. Pedal between sets.', put => {
    for (const d of [42, 122, 202, 282, 362]) {
      for (let i = 0; i < 5; i++) put('manual', d + i * 5);
    }
  }),
  station('Black Ice', 'Brake before each ice patch or slide across it. The grip gets lower.', (put, track) => {
    [65, 45, 30, 20].forEach((grip, j) => {
      track('ice', 45 + j * 88, grip);
      put('hurdle', 94 + j * 88);
    });
  }),
  station('Tipping Point', 'Rush a seesaw to launch or brake just past the yellow pivot to lower the exit.', (_, track) => {
    [1.4, 2.5, 3.6, 2.5].forEach((height, j) => track('seesaw', 50 + j * 91, height));
  }),
  station('Falling Road', 'Stay ahead of the falling panels. Jump before they drop.', (_, track) => {
    [14, 18, 24, 29].forEach((rate, j) => track('collapse', 44 + j * 92, rate));
  }),
  station('Cross Traffic', 'Countersteer across the moving belts or hop over them.', (_, track) => {
    [5, -5, 7, -7, 9, -9].forEach((speed, j) => track('belt', 46 + j * 60, speed));
  }),
];
