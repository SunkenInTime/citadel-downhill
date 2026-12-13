import type { Course } from '../Course';

/** Wider coping on both freestanding ledges and bridge edges. The blue
 * cap is drawn from this same collider. Run after terrain, before reindex. */
export function preparePracticeRails(c: Course) {
  const halfWidth = 0.6;
  for (const r of c.rails) if (!r.merlon) r.halfWidth = halfWidth;
  for (const o of c.colliders) if (o.kind === 'box' && o.name === 'parapet') o.halfX = halfWidth;

  // A bridge can be approached from either end. Give the rider a sloped
  // roll-on to each edge where it meets the ground, leaving the middle flat.
  for (const r of c.rails) {
    if (!r.deck) continue;
    for (const dir of [1, -1]) {
      const i = dir === 1 ? 0 : r.pts.length - 3;
      const x = r.pts[i], top = r.pts[i + 1], z = r.pts[i + 2];
      if (c.gaps.some(g => g.crossing === 'bridge' && Math.abs(g.x - x) < g.halfW + 1 &&
        Math.abs(z - (dir === 1 ? g.zBot : g.zTop)) < 1)) continue;
      const len = 10;
      const base = c.hf.heightAt(x, z + dir * len);
      if (Math.abs(top - base) > 2.4) continue; // overhead span
      const rise = top + 0.035 - base;
      c.decks.push({ kind: 'box', name: 'Rail approach', x, z: z + dir * len / 2,
        rotY: dir === 1 ? 0 : Math.PI, cos: dir, sin: 0, halfW: 1.05, len: len / 2,
        y0: base + rise / 2, slope: rise / len, rampH: 0, rampExp: 1 });
    }
  }
}
