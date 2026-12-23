// Crown Island: the Roblox bike park. Its ground, ramps, roofs, rails and balloons are laid out by
// art/world, which writes them down as plain numbers. This turns those numbers into a course the
// bike can ride, the same way in Node and in Roblox. Metres, forward is -Z.
import { Course, makeRail } from '../Course';
import { Heightfield } from '../Heightfield';
import { collider } from '../placement';
import { placeItem, type ItemKind } from './parkItems';

export interface IslandData {
  nx: number; nz: number; x0: number; z0: number;
  start: { x: number; y: number; z: number; heading: number };
  /** Height of the hill itself every 10 m from z0 down, without trails or bumps. */
  base: number[];
  /** [x, y, z, rotY, halfW, half length or length, slope, lip height, name]. A lip height makes it a ramp. */
  decks: [number, number, number, number, number, number, number, number, string][];
  /** Flat x, y, z runs. */
  rails: number[][];
  /** [kind, x, y, z, radius, sag, and for a tilted canvas: speed it throws at, x and z it leans toward] */
  items: [string, number, number, number, number, number, number?, number?, number?][];
  /** Round: [x, z, radius, low, high]. Everything soft: it turns the bike and never throws anyone off. */
  posts: [number, number, number, number, number][];
  /** Boxes: [x, z, half x, half z, turn, low, high]. */
  blocks: [number, number, number, number, number, number, number][];
}

/** `heights`: metres, one a metre, west to east and then down the island. */
export function loadIsland(data: IslandData, heights: Float32Array): Course {
  const hf = new Heightfield(data.nx, data.nz, 1, data.x0, data.z0);
  hf.h.set(heights);
  const c = new Course('descent', hf);
  c.boundsX = [-900, 900];
  c.wallBase = z => {
    const at = Math.min(data.base.length - 1.001, Math.max(0, (data.z0 - z) / 10)), i = Math.floor(at);
    return data.base[i] + (data.base[i + 1] - data.base[i]) * (at - i);
  };
  c.start = { x: data.start.x, z: data.start.z, heading: data.start.heading };
  c.zones = [{ name: 'Crown Island', z0: 9999, z1: -9999 }];
  for (const [x, y, z, rotY, halfW, len, slope, lip, name] of data.decks) {
    c.decks.push({ kind: lip > 0 ? 'ramp' : 'box', name, x, z, y0: y, rotY, cos: Math.cos(rotY), sin: Math.sin(rotY), halfW, len, slope, rampH: lip, rampExp: 1.84 });
  }
  for (const pts of data.rails) {
    const r = makeRail(c.rails.length, 'rail', pts);
    r.halfWidth = 0.6;
    c.rails.push(r);
  }
  for (let i = 0; i < data.items.length; i++) {
    const [kind, x, y, z, r, sag, kick, toX, toZ] = data.items[i];
    Object.assign(placeItem(c, kind as ItemKind, x, z, i), { y, r, sag, kick, toX, toZ });
  }
  for (const [x, z, r, y0, y1] of data.posts) collider(c, { kind: 'cyl', x, z, r, y0, y1, name: 'guard' });
  for (const [x, z, halfX, halfZ, rot, y0, y1] of data.blocks) collider(c, { kind: 'box', x, z, halfX, halfZ, rot, y0, y1, name: 'guard' });
  c.reindex();
  return c;
}
