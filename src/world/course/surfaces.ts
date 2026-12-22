import type { Course } from '../Course';
import type { Deck } from '../types';
import { band, sstep } from '../stamps';

// Surfaces can move under a stopped bike. The whitebox, the live rider and the
// editor all use the same deck heights and slopes. +distance is along -Z.
export type SurfaceKind = 'seesaw' | 'collapse' | 'belt' | 'ice';
export interface Surface {
  kind: SurfaceKind;
  x: number;
  z: number;
  length: number;
  halfW: number;
  setting: number;
  crossSlope: number;
  approach?: boolean;
  /** Every rider in a race shares this one. Once it falls it stays down until the next race. */
  shared?: boolean;
  base: number;
  grade: number;
  boards: { deck: Deck; y: number }[];
  started: number;
  velocity: number;
  touching: boolean;
  fell: boolean;
  exited: boolean;
}
const byCourse = new WeakMap<Course, Surface[]>();
export function surfaces(c: Course) {
  let list = byCourse.get(c);
  if (!list) { list = []; byCourse.set(c, list); }
  return list;
}

export function surface(c: Course, kind: SurfaceKind, x: number, z: number, setting: number, crossSlope = 0) {
  const length = { seesaw: 24, collapse: 36, belt: 20, ice: 34 }[kind];
  const halfW = { seesaw: 3, collapse: 4, belt: 6, ice: 7 }[kind];
  const m: Surface = { kind, x, z, setting, crossSlope, length, halfW, base: 0, grade: 0, boards: [],
    started: -1, velocity: 0, touching: false, fell: false, exited: false };
  surfaces(c).push(m);
  return m;
}

export function treadAt(c: Course, x: number, z: number) {
  for (const p of surfaces(c)) {
    if ((p.kind === 'ice' || p.kind === 'belt') && z <= p.z && z > p.z - p.length && Math.abs(x - p.x) <= p.halfW) return p;
  }
}

// Run after the terrain has been stamped and before the course indexes its decks.
// Practice courses have a one-metre heightfield. The same parts also sit on downhill grades.
export function seatSurfaces(c: Course) {
  const hf = c.hf;
  for (const m of surfaces(c)) {
    const { x, z, length, halfW } = m;
    m.base = hf.heightAt(x, z);
    m.grade = (hf.heightAt(x, z - length) - m.base) / length;
    if (m.kind === 'ice' && m.crossSlope) {
      // Bank the actual riding surface. Feather the entry, exit and outer
      // shoulders so a bike can cross the ice from any direction.
      for (let d = 1; d < length; d++) for (let u = -10; u <= 10; u++) {
        const rise = m.crossSlope * Math.min(5, Math.max(-5, u)) * band(u, halfW, 4);
        hf.h[hf.idx(hf.xToCol(x + u), hf.zToRow(z - d))] += rise * sstep(0, 9, d) * sstep(length, length - 13, d);
      }
    }
    if (m.kind === 'belt' || m.kind === 'ice') continue;
    const pivot = m.kind === 'seesaw';
    if (!pivot) {
      // An actual trench, with a rideable way out if the boards drop under you.
      for (let d = 1; d < length; d++) for (let u = -8; u <= 8; u++) {
        const cut = 4 * band(u, halfW, 4) * sstep(0, 4, d) * sstep(length, length - 12, d);
        hf.h[hf.idx(hf.xToCol(x + u), hf.zToRow(z - d))] -= cut;
      }
    }
    const count = pivot ? 1 : 6;
    const len = length / (2 * count);
    for (let i = 0; i < count; i++) {
      const d = len * (2 * i + 1);
      const y = m.base + m.grade * d + 0.03 + (pivot ? m.setting : 0);
      const deck: Deck = { kind: 'box', moving: true, x, z: z - d, cos: 1, sin: 0, rotY: 0, halfW, len, y0: y,
        slope: m.grade + (pivot ? m.setting / len : 0), rampH: 0, rampExp: 1,
        name: pivot ? 'Seesaw' : 'Falling panel' };
      m.boards.push({ deck, y });
      c.decks.push(deck);
    }
  }
}
