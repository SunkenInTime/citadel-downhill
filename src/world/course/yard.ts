// The yard is level. The rider can steer through the space between any two tests.
// All distances and dimensions are in metres. Forward is -Z, right is +X.
import { Course } from '../Course';
import { Heightfield } from '../Heightfield';
import { WALL_X, type Deck } from '../types';
import { buildAqueduct, buildCairn, buildGate, buildParapet, buildRamp, buildStoneLine, buildWall, collider } from '../placement';
import { band, sstep } from '../stamps';
import { placeItem, type ItemKind, type ParkItem } from './parkItems';
import { seatSurfaces, surface } from './surfaces';
import { preparePracticeRails } from './practiceRails';

export const pieces = {
  hurdle: 'Hurdle', rollers: 'Rollers', ramp: 'Jump ramp', rail: 'Grind rail', boost: 'Speed pad',
  duck: 'Low bar', spring: 'Spring pad', twin: 'Twin rails', bank: 'Banked turn', wall: 'Wall ride',
  sweep: 'Moving shield', ice: 'Skid pad', bridge: 'Broken bridge', manual: 'Wheelie bumps', cones: 'Slalom',
  gates: 'Gates', pipe: 'Halfpipe', seesaw: 'Seesaw', steps: 'Steps', shutter: 'Moving bar',
  belt: 'Cross belt', collapse: 'Falling bridge', gap: 'Gap jump', towers: 'Towers', flat: 'Flat ground',
  ledge: 'Balance beam', curve: 'Curved rail', landing: 'Trick landing', drop: 'Drop-off', brake: 'Brake box',
  chute: 'Tower jump',
} as const;

export type Piece = keyof typeof pieces;
// Share links store palette indices. Append new parts without renumbering
// old ones, even when the stock grid changes.
export const palette = Object.keys(pieces) as Piece[];
export const defaults = palette.filter(k => k !== 'brake');
export const columns = 5;
export const spacing = 20;
export const depth = 120;
export const home = 2;
export const yardEnd = -depth * (defaults.length / columns);
export const approachItems = ['boost', 'spring', 'hurdle', 'duck', 'belt', 'ice', 'manual'] as const;
export interface Plot {
  piece: Piece;
  // Three settings for each tunable part.
  size: number;
  approach: number;
  extra?: typeof approachItems[number];
}
export const defaultPlot = (i: number): Plot => ({ piece: defaults[i], approach: 24, size: 1 });
export const yardStart = (index: number) => ({
  x: -64 + spacing * (index % columns), z: -Math.floor(index / columns) * depth, heading: 0,
});
export const canPlace = (piece: Piece, index: number) => piece !== 'wall' || index % columns === columns - 1;

export const dimensions: Partial<Record<Piece, [string, number, number, number]>> = {
  seesaw: ['Pivot height', 1.4, 2.5, 3.6], ice: ['Tyre grip', 20, 40, 65],
  belt: ['Belt speed', -8, 8, 12], collapse: ['Collapse speed', 16, 21, 36],
  manual: ['Bump spacing', 2, 3, 5],
  ramp: ['Lip height', 1.6, 3, 4.4], rail: ['Length', 18, 32, 52], twin: ['Separation', 2, 3, 4],
  rollers: ['Crest height', 0.6, 1, 1.4], bank: ['Bank height', 2, 3, 4], pipe: ['Depth', 2, 3, 4],
  gap: ['Gap', 8, 14, 22], bridge: ['Gap', 3, 6, 9], steps: ['Step height', 0.2, 0.32, 0.44],
  ledge: ['Width', 1, 2, 4], curve: ['Bend', 2, 4, 6], drop: ['Drop', 1.5, 3, 5],
  landing: ['Landing distance', 15, 20, 28], brake: ['Box length', 4, 8, 12],
  cones: ['Side offset', 0, 1, 2], gates: ['Last opening', 2.5, 4, 6], towers: ['Opening', 3, 5, 7],
  chute: ['Last opening', 2.5, 3.5, 5],
};
export function dimension(plot: Plot) {
  const spec = dimensions[plot.piece];
  return spec ? spec[1 + plot.size] as number : 0;
}

export interface TestSpot extends Plot {
  index: number;
  x: number;
  /** Uphill edge of the piece. */
  z: number;
  /** Last point where this piece offers an action. */
  end: number;
  /** Pin height above the test floor. */
  top: number;
  targets: ParkItem[];
  ramp?: Deck;
  zone?: { z: number; length: number };
}

export interface Yard {
  course: Course;
  spots: TestSpot[];
}

// The angled ramp in the last column carries the bike beyond the regular grid
// spacing. Include the wall face in both live guidance and the last ride trace.
export function inLane(spot: TestSpot, x: number) {
  if (spot.piece === 'flat' && spot.index % columns === columns - 1 && x > spot.x) return x < spot.x + 32;
  const right = spot.piece === 'wall' ? WALL_X + 1 : spot.x + spacing / 2;
  return x >= spot.x - spacing / 2 && x <= right;
}

export function buildYard(layout: Plot[], solo?: number): Yard {
  const hf = new Heightfield(211, 161 - yardEnd, 1, -130, 80);
  const c = new Course('descent', hf);
  c.boundsX = [-117, 67];
  c.zones = [{ name: 'Sandbox', z0: 100, z1: yardEnd - 100 }];
  c.start = yardStart(solo ?? home);
  const spots: TestSpot[] = [];
  layout.forEach((plot, i) => {
    if (solo !== undefined && i !== solo) return;
    const { x, z: start } = yardStart(i);
    const z = start - plot.approach;
    const spot: TestSpot = { ...plot, index: i, x, z, end: z - 5, top: 1, targets: [] };
    spots.push(spot);
    const size = dimension(plot);
    const item = (kind: ItemKind, ahead = 0) => {
      const p = placeItem(c, kind, x, z - ahead, spot.targets.length);
      spot.targets.push(p);
      if (kind === 'shutter') spot.top = 3;
      else if (kind !== 'hurdle' && kind !== 'manual') spot.top = Math.max(spot.top, 2.8);
      spot.end = Math.min(spot.end, p.z - 3);
    };
    // Write directly to the same triangles read by the wheels and the whitebox mesh.
    const shape = (length: number, height: (u: number, d: number) => number) => {
      for (let u = -9; u <= 9; u++) for (let d = 0; d <= length; d++) {
        hf.h[hf.idx(hf.xToCol(x + u), hf.zToRow(z - d))] = height(u, d);
      }
      spot.end = z - length;
    };
    const ramp = (h: number, len: number) => {
      buildRamp(c, x, z, 0, { y: -0.025, name: 'Practice ramp' });
      const deck = c.decks[c.decks.length - 1];
      spot.ramp = deck;
      deck.rampH = h;
      deck.len = len;
      spot.top = h;
      spot.end = z - len;
    };
    const towers = (ahead: number, opening: number) => {
      for (const side of [-1, 1]) collider(c, { kind: 'cyl', x: x + side * (opening / 2 + 2), z: z - ahead, r: 2,
        y0: -1, y1: 9, thread: true, name: 'Pylon' });
    };
    switch (plot.piece) {
      case 'ramp':
        ramp(size, 12);
        spot.end = z - 36;
        break;
      case 'landing':
        ramp(3, 12);
        spot.zone = { z: z - 12 - size, length: 6 };
        spot.end = spot.zone.z - 13;
        break;
      case 'brake':
        spot.zone = { z: z - 15, length: size };
        spot.end = spot.zone.z - 14;
        break;
      case 'drop':
        shape(64, (u, d) => -size * sstep(0, 1, d) * sstep(64, 40, d) * band(u, 5, 4));
        break;
      case 'ledge': {
        // A straight raised deck. Roll onto it from the low bank and off either side.
        shape(12, (u, d) => 1.45 * sstep(0, 10, d) * sstep(12, 10, d) * band(u, 2, 3));
        c.decks.push({ kind: 'box', x, z: z - 32, rotY: 0, cos: 1, sin: 0, halfW: size / 2, len: 22,
          y0: 1.45, slope: 0, rampH: 0, rampExp: 1, name: 'Balance beam' });
        spot.top = 1.45;
        spot.end = z - 54;
        break;
      }
      case 'gap':
        ramp(2.6, 12);
        shape(22 + size, (u, d) => -3 * band(u, 4, 3) * sstep(12, 16, d) * sstep(12 + size, 8 + size, d));
        c.gaps.push({ name: 'Practice gap', zTop: z - 12, zBot: z - 12 - size, x, halfW: 4, points: 200 });
        break;
      case 'rollers':
        shape(66, (u, d) => size * Math.sin(d * Math.PI / 22) ** 2 * band(u, 4, 3));
        spot.top = size;
        break;
      case 'rail': case 'twin': case 'curve': {
        // Ease the first coping into the floor so a straight approach latches.
        const twin = plot.piece === 'twin';
        const curve = plot.piece === 'curve';
        if (curve) {
          const knots: [number, number, number][] = [];
          // Give a fast roll-in a straight landing before the bend starts.
          for (let j = 0; j <= 16; j++) knots.push([x + size * Math.sin(Math.max(0, j - 3) * Math.PI / 13) ** 2, 0, z - 11 - 4 * j]);
          buildStoneLine(c, knots, 'Curved rail');
        } else buildParapet(c, x, z - 11, z - 11 - (twin ? 28 : size), 'Practice rail');
        if (twin) buildParapet(c, x + size, z - 13, z - 63, 'Transfer rail');
        shape(12, (u, d) => 0.8 * sstep(0, 10, d) * sstep(12, 10, d) * band(u, 1.2, 2));
        spot.end = z - (twin ? 63 : curve ? 75 : 11 + size);
        break;
      }
      case 'bank': case 'pipe': {
        const pipe = plot.piece === 'pipe';
        shape(66, (u, d) => {
          const bank = pipe ? Math.abs(u) : u;
          return size * sstep(1, 7, bank) * band(u, 7, 2) * sstep(0, 12, d) * sstep(66, 54, d);
        });
        spot.top = size;
        break;
      }
      case 'wall':
        // This is the game's real wall face and wall ride, accessible on the right edge of the yard.
        c.culvertFree.push([z + 10, z - 79]);
        buildWall(c, z + 9, z - 78, { bury: () => Infinity, endCap: false });
        buildRamp(c, x, z, -0.33, { y: -0.025, wallRide: true, name: 'Wall ramp' });
        spot.end = z - 78;
        spot.top = 4;
        break;
      case 'bridge':
        shape(72, (u, d) => -5 * sstep(1, 9, d) * sstep(71, 63, d) * band(u, 5, 4));
        buildAqueduct(c, x, [[z, z - 45], [z - 45 - size, z - 72]], () => 0.035, 'Practice bridge');
        c.gaps.push({ name: 'Bridge gap', zTop: z - 45, zBot: z - 45 - size, x, halfW: 4, points: 200, crossing: 'bridge' });
        break;
      case 'cones':
        spot.top = 2.7;
        for (let j = 0; j < 4; j++) {
          // Offset each solid block to make an actual slalom.
          const dx = (j % 2 ? -1 : 1) * size;
          buildCairn(c, x + dx, z - 18 * j, 0, { y: 0 });
        }
        spot.end = z - 54;
        break;
      case 'gates':
        for (let j = 0; j < 3; j++) buildGate(c, x, z - j * 23, j, i, { scale: (size + (2 - j) * 2) / 18, y: 0 });
        spot.end = z - 46;
        spot.top = size * 1.5;
        break;
      case 'steps':
        shape(42, (u, d) => size * Math.min(4, Math.floor(d / 5)) * sstep(42, 26, d) * band(u, 4, 3));
        break;
      case 'towers':
        towers(0, size);
        spot.top = 3.5;
        break;
      case 'chute':
        ramp(2.6, 12);
        towers(6, 8);
        towers(19, size + 2);
        towers(31, size);
        spot.end = z - 52;
        break;
      case 'seesaw': case 'collapse': case 'belt': case 'ice': {
        const m = surface(c, plot.piece, x, z, size, plot.piece === 'ice' ? 0.25 : 0);
        spot.end = z - m.length;
        spot.top = plot.piece === 'seesaw' ? 2 * size : 1;
        break;
      }
      case 'manual':
        for (let j = 0; j < 3; j++) item('manual', j * size);
        break;
      case 'flat': spot.end = z - 50; break;
      default:
        item(plot.piece);
    }
    if (plot.extra === 'belt' || plot.extra === 'ice') {
      // Leave a clear patch at each end for the standing start and the first obstacle.
      const m = surface(c, plot.extra, x, start - 3, plot.extra === 'belt' ? 4 : 30);
      m.length = Math.min(m.length, plot.approach - 6);
      m.approach = true;
    } else if (plot.extra === 'manual') {
      item('manual', -plot.approach / 2);
      item('manual', -plot.approach / 2 + 4);
    } else if (plot.extra) item(plot.extra, -plot.approach / 2);
  });
  // Only the solid pillars matter here. Invisible gate boosts would distort measurements.
  c.gates.length = 0;
  seatSurfaces(c);
  preparePracticeRails(c);
  c.reindex();
  return { course: c, spots };
}
