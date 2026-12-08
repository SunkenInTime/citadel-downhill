// Course map painting: R grass mask, G flower density, B line hint (buttercups), A stone.
import type { Course } from './Course';
import { WALL_X, WALL_THICK } from './types';
import { fbm, vnoise } from '../core/rng';

export interface PaintOpts {
  stone: (x: number, z: number) => number;
  /** Fast meadow line centre x at z (daisy drifts). */
  lineX: (z: number) => number;
  meanGrade: number;
}

const ss = (a: number, b: number, v: number) => {
  let t = (v - a) / (b - a);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

export function paintMap(course: Course, r0: number, r1: number, o: PaintOpts) {
  const hf = course.hf;
  const m = hf.map;
  for (let r = r0; r < r1; r++) {
    const z = hf.rowZ(r);
    const wall = course.wallAt(z);
    const wx = course.wallX(z);
    const lx = o.lineX(z);
    for (let c = 0; c < hf.nx; c++) {
      const x = hf.colX(c);
      const k = hf.idx(c, r) * 4;
      const stone = o.stone(x, z);
      let grass = 1 - stone;
      if (wall && x > wx - 0.5 && x < wx + WALL_THICK + 0.5) grass = 0;
      // Fast path for far western ridges & cliff embankment where flower drifts & buttercup hints never read
      if (stone === 0 && (x < wx - 190 || x > wx + 6)) {
        m[k] = Math.round(grass * 255);
        m[k + 1] = 0;
        m[k + 2] = 0;
        m[k + 3] = 0;
        continue;
      }
      // flowers: clumped drifts, densest along the fast line
      const clump = ss(0.52, 0.72, fbm(x / 14, z / 14, 3, 5));
      const line = 0.45 * Math.exp(-(((x - lx) / 10) ** 2)) * ss(0.35, 0.6, vnoise(x / 5, z / 5, 9));
      const flowers = Math.min(1, clump * 0.85 + line) * grass;
      // buttercups on faces steeper than the mean grade (pump faces before crests)
      const ha = hf.heightAt(x, z + 3), hb = hf.heightAt(x, z - 3);
      const face = (ha - hb) / 6 - o.meanGrade;
      const hint = ss(0.03, 0.1, face) * grass;
      m[k] = Math.round(grass * 255);
      m[k + 1] = Math.round(flowers * 255);
      m[k + 2] = Math.round(hint * 255);
      m[k + 3] = Math.round(stone * 255);
    }
  }
  // clear grass under ramp decks, and crop it short along a ramp's run-in apron: a worn lane that
  // reads as the way onto the kicker (feathered at its sides and its uphill end)
  for (const d of course.decks) {
    if (d.kind !== 'ramp') continue;
    const apron = d.apron ?? 0, side = d.halfW + 1.5;
    for (let f = -apron; f <= d.len; f += 0.5) {
      const w = f >= 0 ? d.halfW : side;
      for (let s = -w; s <= w; s += 0.5) {
        const x = d.x + s * d.cos + -d.sin * f;
        const z = d.z - s * d.sin + -d.cos * f;
        const cc = Math.round(hf.xToCol(x)), rr = Math.round(hf.zToRow(z));
        if (rr < r0 || rr >= r1) continue;
        const k = hf.idx(cc, rr) * 4;
        if (f >= 0) { m[k] = 0; m[k + 1] = 0; m[k + 2] = 0; continue; }
        // apron: short turf (grass 0.15 at the toe, back to the meadow at the far end and the sides)
        const keep = 1 - ss(apron * 0.55, apron, -f);
        const crop = 1 - 0.85 * keep * (1 - ss(side - 2, side, Math.abs(s)));
        m[k] = Math.min(m[k], Math.round(255 * crop));
        m[k + 1] = Math.round(m[k + 1] * crop * crop);
        m[k + 2] = 0;
      }
    }
  }
  // the turf under a drystone course or a cairn standing on the meadow: none inside the stone (no
  // blade through the coping), cropped short and flowerless for half a metre round its foot
  for (const c of course.colliders) {
    if (c.kind !== 'box' || (c.name !== 'parapet' && c.name !== 'cairn')) continue;
    const zr = Math.max(c.halfX, c.halfZ) + 1;
    if (hf.zToRow(c.z + zr) >= r1 || hf.zToRow(c.z - zr) < r0) continue;
    // (an aqueduct's parapets stand on its deck, high over the ravine: not on the meadow)
    if (Math.abs(hf.heightAt(c.x, c.z) - (c.y0 + 0.6)) > 0.6) continue;
    for (let lz = -c.halfZ - 0.6; lz <= c.halfZ + 0.6; lz += 0.5) {
      for (let lx = -c.halfX - 0.6; lx <= c.halfX + 0.6; lx += 0.5) {
        const x = c.x + lx * c.cos + lz * c.sin, z = c.z - lx * c.sin + lz * c.cos;
        const cc = Math.round(hf.xToCol(x)), rr = Math.round(hf.zToRow(z));
        if (rr < r0 || rr >= r1 || cc < 0 || cc >= hf.nx) continue;
        const k = hf.idx(cc, rr) * 4;
        const inside = Math.abs(lx) <= c.halfX && Math.abs(lz) <= c.halfZ;
        m[k] = Math.min(m[k], inside ? 0 : 90);
        m[k + 1] = 0;
        m[k + 2] = 0;
      }
    }
  }
  hf.version++;
}
