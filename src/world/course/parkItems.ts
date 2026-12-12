import type { Course } from '../Course';
import type { Station } from './park';

export type ItemKind = 'boost' | 'spring' | 'crown' | 'hurdle' | 'duck' | 'sweep' | 'shutter'
  | 'manual' | 'drift' | 'key' | 'lock' | 'relay' | 'kite';

export interface ParkItem {
  kind: ItemKind;
  x: number;
  z: number;
  index: number;
  hit: number;
  success: boolean;
  // A lock belongs to one key. A relay or a kite can extend the previous pickup's chain.
  previous?: ParkItem;
  streak: number;
}

const courses = new WeakMap<Course, ParkItem[]>();
export function parkItems(c: Course) {
  let items = courses.get(c);
  if (!items) courses.set(c, items = []);
  return items;
}

// Shared by the fixed step and the meshes. Phases start over on every retry.
export function offset(i: ParkItem, t: number) {
  if (i.kind === 'sweep') return 5.4 * Math.sin(1.65 * t + i.index * 2.1);
  if (i.kind === 'kite') return 4 * Math.sin(0.91 * t - i.index * 0.48);
  return 0;
}

export function lift(i: ParkItem, t: number) {
  switch (i.kind) {
    case 'shutter': return 3.2 * Math.max(0, Math.min(1, 0.5 + Math.sin(t * 2.2 + i.index * 1.8)));
    case 'lock': return i.previous?.success ? 3.2 * Math.min(1, (t - i.previous.hit) * 2.5) : 0;
    case 'crown': return 5.5;
    case 'key': case 'kite': case 'manual': case 'drift': case 'relay':
      return 1.5 + 0.16 * Math.sin(t * 3 + i.index);
    default: return 0;
  }
}

type Place = (kind: ItemKind, distance: number, lateral?: number, previous?: ParkItem) => ParkItem;

function station(name: string, hint: string, layout: (put: Place) => void): Station {
  return { name, hint, build({ c }, x, z) {
    let index = 0;
    layout((kind, d, dx = 0, previous) => {
      const item = { kind, x: x + dx, z: z - d, index: index++, previous, hit: -1, success: false, streak: 0 };
      parkItems(c).push(item);
      return item;
    });
  } };
}

export const itemStations: Station[] = [
  station('Express Post', 'Link blue chevrons for speed. Weave past the red bars.', put => {
    [0, -4, 4, -4, 4, 0].forEach((dx, j) => {
      put('boost', 42 + j * 59, dx);
      if (dx) put('hurdle', 42 + j * 59, -Math.sign(dx) * 4);
    });
  }),
  station('Crown Spring', 'Roll over violet pads. Catch the gold crowns at the apex.', put => {
    for (const d of [42, 127, 212, 297]) {
      put('spring', d);
      put('crown', d + 21);
      put('hurdle', d + 28);
    }
  }),
  station('High and Low', 'Hop red hurdles. Tuck beneath the blue banners.', put => {
    (['hurdle', 'duck', 'hurdle', 'duck', 'duck', 'hurdle', 'hurdle', 'duck'] as const)
      .forEach((kind, j) => put(kind, 46 + 43 * j));
  }),
  station('Royal Guard', 'Dodge the moving shields. Skim their edges for points.', put => {
    for (let j = 0; j < 8; j++) put('sweep', 44 + 44 * j);
  }),
  station('Portcullis', 'Brake to time the rising gates. Tuck for a tighter gap.', put => {
    for (let j = 0; j < 6; j++) put('shutter', 48 + 59 * j);
  }),
  station('Wheelwright', 'Hold Trick on the ground to collect the wheel seals.', put => {
    for (let j = 0; j < 10; j++) put('manual', 42 + 34 * j, Math.sin(j * 0.9) * 3.5);
  }),
  station('Skid Marks', 'Brake and steer through the orange seals in a slide.', put => {
    [3, -4, 4, -4, 4, -3].forEach((dx, j) => put('drift', 53 + 58 * j, dx));
  }),
  station('The Keymaster', 'Grab each brass key to raise the next barred gate.', put => {
    [-4, 5, -5, 4].forEach((dx, j) => put('lock', 82 + 85 * j, 0, put('key', 41 + 85 * j, dx)));
  }),
  station('Torch Relay', 'Reach the next flame within 2 seconds to grow the bonus.', put => {
    let prev: ParkItem | undefined;
    [0, -3, -4, 0, 4, 3, 0, -3, 0].forEach((dx, j) => {
      prev = put('relay', 42 + 39 * j, dx, prev);
    });
  }),
  station('Wind Chase', 'Follow the moving kites. Every third catch gives speed.', put => {
    let prev: ParkItem | undefined;
    for (let j = 0; j < 13; j++) prev = put('kite', 41 + 25 * j, 0, prev);
  }),
];
