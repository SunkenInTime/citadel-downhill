// A free-ride bike park for Roblox: three lines off one tall tower, down to a plaza with a lift back
// up. Built only from flat slabs, curved kickers, rails and trampolines, because each of those is a
// plain part there. What you see is what the tyres meet. Metres, forward is -Z.
import { Course, makeRail } from '../Course';
import { Heightfield } from '../Heightfield';
import type { Deck } from '../types';
import { collider } from '../placement';
import { placeItem } from './parkItems';

export type Line = 'hub' | 'easy' | 'jumps' | 'sky' | 'plaza';
export interface Slab { deck: Deck; line: Line; pillar: boolean }
export interface Tramp { x: number; y: number; z: number; r: number; line: Line }
export interface ParkRail { pts: [number, number, number][]; line: Line }
export interface Sign { text: string; line: Line; x: number; y: number; z: number; rotY: number }
/** A stretch of low wall. `rise` is its climb over its own length. */
export interface Guard { x: number; y: number; z: number; rotY: number; half: number; rise: number }
export interface Pad { x: number; y: number; z: number; r: number }
export interface BikePark { course: Course; slabs: Slab[]; tramps: Tramp[]; rails: ParkRail[]; signs: Sign[]; guards: Guard[]; lifts: Pad[]; top: { x: number; y: number; z: number; heading: number } }
type P = [number, number, number];

export const TOWER = 40;

export function buildBikePark(): BikePark {
  const hf = new Heightfield(251, 326, 2, -250, 120);
  const c = new Course('descent', hf);
  c.boundsX = [-400, 400];
  c.start = { x: 0, z: 14, heading: 0 };
  c.zones = [{ name: 'Bike Park', z0: 9999, z1: -9999 }];
  const slabs: Slab[] = [], tramps: Tramp[] = [], rails: ParkRail[] = [], signs: Sign[] = [], guards: Guard[] = [], lifts: Pad[] = [];
  let index = 0;

  /** A slab from the middle of one end to the middle of the other. */
  const slab = (line: Line, a: P, b: P, halfW: number, pillar = true) => {
    const dx = b[0] - a[0], dz = b[2] - a[2], run = Math.hypot(dx, dz), rotY = Math.atan2(-dx, -dz);
    const deck: Deck = { kind: 'box', name: line, x: (a[0] + b[0]) / 2, z: (a[2] + b[2]) / 2, y0: (a[1] + b[1]) / 2,
      rotY, cos: Math.cos(rotY), sin: Math.sin(rotY), halfW, len: run / 2, slope: (b[1] - a[1]) / run, rampH: 0, rampExp: 1 };
    c.decks.push(deck);
    slabs.push({ deck, line, pillar });
  };
  /** A curved kicker with its toe at `p`, `len` long and `lip` high, facing `rotY`. */
  const kicker = (line: Line, p: P, rotY: number, halfW: number, len: number, lip: number, slope = 0) => {
    const deck: Deck = { kind: 'ramp', name: line, x: p[0], z: p[2], y0: p[1], rotY, cos: Math.cos(rotY), sin: Math.sin(rotY),
      halfW, len, slope, rampH: lip, rampExp: 1.84 };
    c.decks.push(deck);
    slabs.push({ deck, line, pillar: false });
  };
  const tramp = (line: Line, x: number, y: number, z: number, r: number) => {
    Object.assign(placeItem(c, 'canvas', x, z, index++), { y, r, sag: 0 });
    tramps.push({ x, y, z, r, line });
  };
  const rail = (line: Line, pts: P[]) => {
    const flat: number[] = [];
    for (const p of pts) flat.push(p[0], p[1], p[2]);
    const r = makeRail(c.rails.length, line + ' rail', flat);
    r.halfWidth = 0.6;
    c.rails.push(r);
    rails.push({ pts, line });
  };
  const sign = (text: string, line: Line, x: number, y: number, z: number, rotY = 0) => { signs.push({ text, line, x, y, z, rotY }); };

  // The tower top. Everybody starts here and can see all three ways down.
  const T = TOWER;
  slab('hub', [0, T, 26], [0, T, -6], 26);
  sign('EASY', 'easy', -20, T, -5);
  sign('JUMPS', 'jumps', 0, T, -5);
  sign('SKY', 'sky', 20, T, -5);

  // Easy: a wide road that folds back on itself. Big square corners, nothing to hit.
  const corners: P[] = [[-20, T, -6], [-20, T - 5, -62], [-120, T - 13, -84], [-34, T - 21, -140], [-124, T - 29, -196], [-40, 3, -262], [-40, 0, -300]];
  for (let i = 1; i < corners.length; i++) {
    const a = corners[i - 1], b = corners[i], run = Math.hypot(b[0] - a[0], b[2] - a[2]), k = 7 / run;
    // Stop short of a corner's landing at each end, so the slope starts and finishes level with it.
    const from: P = i === 1 ? a : [a[0] + (b[0] - a[0]) * k, a[1], a[2] + (b[2] - a[2]) * k];
    const to: P = i === corners.length - 1 ? b : [b[0] - (b[0] - a[0]) * k, b[1], b[2] - (b[2] - a[2]) * k];
    slab('easy', from, to, 7);
    if (i < corners.length - 1) slab('easy', [b[0], b[1], b[2] + 13], [b[0], b[1], b[2] - 13], 13);
  }

  // Jumps: straight down the middle. Every gap has a landing that falls away and a trampoline for anyone short.
  slab('jumps', [0, T, -6], [0, T - 5, -50], 8);
  kicker('jumps', [0, T - 5, -50], 0, 5, 12, 2.6);
  tramp('jumps', 0, T - 13, -80, 9);
  slab('jumps', [0, T - 8, -86], [0, T - 17, -128], 8);
  slab('jumps', [0, T - 17, -128], [0, T - 18, -146], 8);
  kicker('jumps', [0, T - 18, -146], 0, 5, 13, 3.2);
  tramp('jumps', 0, T - 27, -181, 9);
  slab('jumps', [0, T - 21, -188], [0, T - 31, -234], 9);
  slab('jumps', [0, T - 31, -234], [0, T - 32, -252], 9);
  kicker('jumps', [0, T - 32, -252], 0, 5, 13, 3.4);
  slab('jumps', [0, 6, -290], [0, 0, -322], 10);

  // Sky: rails off the edge, then trampolines all the way down. The last one throws you at the plaza.
  slab('sky', [20, T, -6], [20, T - 1.5, -26], 6);
  rail('sky', [[17, T - 0.9, -24], [17, T - 5, -66]]);
  rail('sky', [[23, T - 0.9, -24], [23, T - 5, -66]]);
  tramp('sky', 20, T - 10, -48, 9);
  slab('sky', [20, T - 7, -70], [24, T - 9, -92], 7);
  for (const [i, p] of ([[25, T - 12.5, -109], [32, T - 15.5, -146], [41, T - 18.5, -185], [44, T - 21.5, -225], [38, T - 25, -266]] as P[]).entries()) {
    tramp('sky', p[0], p[1], p[2], 8.5);
  }
  rail('sky', [[58, T - 13, -176], [59, T - 18, -222]]);
  slab('sky', [33, 9, -296], [26, 0, -326], 9);

  // The plaza: flat ground, something to hit in every direction, and two lifts home.
  kicker('plaza', [-60, 0, -372], Math.PI / 2, 6, 11, 3);
  kicker('plaza', [60, 0, -372], -Math.PI / 2, 6, 11, 3);
  kicker('plaza', [0, 0, -352], 0, 6, 11, 3);
  kicker('plaza', [0, 0, -430], Math.PI, 6, 11, 3);
  tramp('plaza', 0, 2, -391, 9);
  tramp('plaza', -44, 1.4, -414, 6);
  tramp('plaza', 44, 1.4, -414, 6);
  slab('plaza', [-88, 3, -352], [-88, 3, -430], 9, true);
  slab('plaza', [-88, 0, -334], [-88, 3, -352], 9, false);
  slab('plaza', [-88, 3, -430], [-88, 0, -448], 9, false);
  rail('plaza', [[-88, 3.8, -362], [-88, 3.8, -420]]);
  rail('plaza', [[30, 0.75, -340], [70, 0.75, -340]]);
  rail('plaza', [[84, 0.75, -360], [84, 0.75, -424]]);
  lifts.push({ x: -28, y: 0, z: -352, r: 5 }, { x: 28, y: 0, z: -352, r: 5 });
  sign('LIFT', 'hub', -28, 0, -358);
  sign('LIFT', 'hub', 28, 0, -358);

  // Low walls round the easy road, wherever its edge does not run onto another piece of it.
  const easy = slabs.filter(s => s.line === 'easy');
  for (const { deck: d } of easy) {
    const at = (u: number, f: number) => ({ x: d.x + u * d.cos - f * d.sin, z: d.z - u * d.sin - f * d.cos });
    const joined = (u: number, f: number) => {
      const p = at(u, f), y = d.y0 + d.slope * f;
      return slabs.some(({ deck: o }) => {
        if (o === d || o.kind !== 'box') return false;
        const dx = p.x - o.x, dz = p.z - o.z, lx = dx * o.cos - dz * o.sin, lf = -(dx * o.sin + dz * o.cos);
        return Math.abs(lx) < o.halfW && Math.abs(lf) < o.len && Math.abs(o.y0 + o.slope * lf - y) < 1.4;
      });
    };
    const wall = (u: number, f: number, along: boolean, half: number) => {
      const p = at(u, f), y = d.y0 + d.slope * f, rotY = d.rotY + (along ? 0 : Math.PI / 2), rise = along ? d.slope : 0;
      guards.push({ x: p.x, y, z: p.z, rotY, half, rise });
      collider(c, { kind: 'box', x: p.x, z: p.z, halfX: 0.25, halfZ: half, rot: rotY, y0: y - 0.8, y1: y + 0.95, shear: rise, name: 'guard' });
    };
    const flat = Math.abs(d.slope) < 1e-6, n = Math.max(1, Math.round(d.len * 2 / 3)), half = d.len / n;
    for (const side of [-1, 1]) for (let k = 0; k < n; k++) {
      const f = -d.len + half * (2 * k + 1);
      if (!joined(side * (d.halfW + 0.9), f)) wall(side * d.halfW, f, true, half);
    }
    if (flat) {
      const m = Math.round(d.halfW * 2 / 3), h = d.halfW / m;
      for (const end of [-1, 1]) for (let k = 0; k < m; k++) {
        const u = -d.halfW + h * (2 * k + 1);
        if (!joined(u, end * (d.len + 0.9))) wall(u, end * d.len, false, h);
      }
    }
  }
  c.reindex();
  return { course: c, slabs, tramps, rails, signs, guards, lifts, top: { x: 0, y: T, z: 14, heading: 0 } };
}
