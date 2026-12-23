import type { Course } from '../Course';
import type { Station } from './park';
import { surface, type SurfaceKind } from './surfaces';

export type ItemKind = 'boost' | 'spring' | 'hurdle' | 'duck' | 'sweep' | 'shutter' | 'manual' | 'canvas' | 'needle';

export interface ParkItem {
  kind: ItemKind;
  x: number;
  z: number;
  index: number;
  hit: number;
  success: boolean;
  /** Once a rider is a second away, a moving bar commits to one side. */
  /** A canvas's top (world y), radius and how far its edge sags. A needle's half width is `r`. */
  y?: number;
  r?: number;
  sag?: number;
  /** A canvas hung at a tilt: it throws the bike on at least this fast (m/s), leaning it toward (toX, toZ). */
  kick?: number;
  toX?: number;
  toZ?: number;
  bar?: { high: boolean; at: number; from: number };
}

const courses = new WeakMap<Course, ParkItem[]>();
export function parkItems(c: Course) {
  let items = courses.get(c);
  if (!items) courses.set(c, items = []);
  return items;
}

export function placeItem(c: Course, kind: ItemKind, x: number, z: number, index: number) {
  const item: ParkItem = { kind, x, z, index, hit: -1, success: false };
  parkItems(c).push(item);
  return item;
}

// Shared by the fixed step and the meshes. Phases start over on every retry.
export function offset(i: ParkItem, t: number) {
  return i.kind === 'sweep' ? 5.4 * Math.sin(1.65 * t + i.index * 2.1) : 0;
}
export const barThickness = 0.32;
// The downhill courses approach a bar at about 25 m/s. A 7 m grid
// stripe leaves too little time there to press, release and lift the wheels.
export const downhillBarLead = 15;

/** Bottom of the bar. It travels freely until the decision point, then
 * bobs inside the selected band so there is always a full-speed route. */
export function lift(i: ParkItem, t: number) {
  if (i.kind !== 'shutter') return 0;
  const wave = Math.sin(t * 2.4 + i.index * 3.6);
  if (!i.bar) return 0.94 + 0.77 * wave;
  const h = (i.bar.high ? 1.55 : 0.31) + wave * 0.12;
  const k = Math.min(1, Math.max(0, (t - i.bar.at) / 0.2));
  return i.bar.from + (h - i.bar.from) * k * k * (3 - 2 * k);
}

type Place = (kind: ItemKind, distance: number, lateral?: number) => void;
type Track = (kind: SurfaceKind, distance: number, setting: number, crossSlope?: number) => void;

function station(name: string, hint: string, layout: (put: Place, track: Track) => void): Station {
  return { name, hint, build({ c }, x, z) {
    let index = 0;
    layout((kind, d, dx = 0) => placeItem(c, kind, x + dx, z - d, index++),
      (kind, d, value, slope) => surface(c, kind, x, z - d, value, slope));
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
  station('Over and Under', 'Hop the red bars. Duck under blue. Keep pedaling between bars.', put => {
    for (let j = 0; j < 6; j++) put('shutter', 48 + 59 * j);
  }),
  station('Washboard', 'Hold a wheelie through each cluster or hop the whole set.', put => {
    for (const d of [42, 122, 202, 282, 362]) {
      for (let i = 0; i < 3; i++) put('manual', d + i * 4);
    }
  }),
  station('Black Ice', 'Stay high on the tilted ice. The slope switches sides at each patch.', (put, track) => {
    [50, 40, 30, 20].forEach((grip, j) => {
      track('ice', 45 + j * 88, grip, j % 2 ? -0.28 : 0.28);
      put('hurdle', 101 + j * 88);
    });
  }),
  station('Tipping Point', 'Hop at the yellow pivot for air or follow the board down.', (_, track) => {
    [1.4, 2.5, 3.6, 2.5].forEach((height, j) => track('seesaw', 50 + j * 91, height));
  }),
  station('Falling Road', 'Stay ahead of the falling panels. Jump before they drop.', (_, track) => {
    [19, 30, 43, 60].forEach((rate, j) => track('collapse', 44 + j * 92, rate));
  }),
  station('Cross Traffic', 'Countersteer across the moving belts or hop over them.', (_, track) => {
    [7, -7, 9, -9, 12, -12].forEach((speed, j) => track('belt', 46 + j * 60, speed));
  }),
];
