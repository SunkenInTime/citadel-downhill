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
      if (wall && x > wx + 0.5 && x < wx + WALL_THICK + 0.5) grass = 0;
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
    // Project each lattice point once into the deck frame. Rounding many
    // half-metre samples onto a cell left stair steps on diagonal aprons.
    const apron = d.apron ?? 0, side = d.halfW + 1.5;
    const extent = Math.max(apron, d.len);
    const dx = Math.abs(d.sin) * extent + Math.abs(d.cos) * side;
    const dz = Math.abs(d.cos) * extent + Math.abs(d.sin) * side;
    const left = Math.max(0, Math.ceil(hf.xToCol(d.x - dx)));
    const right = Math.min(hf.nx - 1, Math.floor(hf.xToCol(d.x + dx)));
    const first = Math.max(r0, Math.ceil(hf.zToRow(d.z + dz)));
    const last = Math.min(r1 - 1, Math.floor(hf.zToRow(d.z - dz)));
    for (let r = first; r <= last; r++) {
      const z = hf.rowZ(r) - d.z;
      for (let c = left; c <= right; c++) {
        const x = hf.colX(c) - d.x;
        const s = x * d.cos - z * d.sin;
        const f = -x * d.sin - z * d.cos;
        if (f < -apron || f > d.len || Math.abs(s) > side) continue;
        const k = hf.idx(c, r) * 4;
        const run = apron ? ss(-apron, -apron * 0.2, f) : ss(-0.01, 0.8, f);
        const edge = vnoise(s * 0.69, f * 0.46, 23) - 0.5;
        const width = d.halfW * (0.38 + 0.62 * run);
        const track = ss(0.9, 0.12, Math.abs(Math.abs(s) - 0.85 + edge * 0.32));
        const wear = run * (1 - ss(width * 0.46, width + 0.75, Math.abs(s) + edge * 1.3));
        const crop = f >= 0 && Math.abs(s) <= d.halfW ? 0
          : 1 - wear * (0.74 + 0.21 * track + edge * 0.1);
        m[k] = Math.min(m[k], Math.round(255 * crop));
        m[k + 1] = Math.round(m[k + 1] * crop * crop);
        m[k + 2] = Math.round(m[k + 2] * crop);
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
