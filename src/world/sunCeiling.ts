// Static sun-ceiling bake (GAME_DESIGN §1.6 "Shadows on grass").
// For every terrain texel: the height above ground below which a point is shaded by a
// static caster (wall bays, turrets, aqueducts, gates, ramps). Cliff_Basalt is never a caster.
import { SUN_DIR } from '../config/look';
import type { Course } from './Course';
import type { ShadowCaster } from './types';

const Sx = SUN_DIR[0], Sy = SUN_DIR[1], Sz = SUN_DIR[2];
const Sh = Math.hypot(Sx, Sz);

/** Cyrus–Beck: parametric interval of ray G + t*D inside a convex CCW polygon. */
function clipRay(poly: number[], gx: number, gz: number, out: [number, number]): boolean {
  let t0 = -Infinity, t1 = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i += 2) {
    const ax = poly[i], az = poly[i + 1];
    const j = i + 2 < n ? i + 2 : 0;
    const ex = poly[j] - ax, ez = poly[j + 1] - az;
    const num = ex * (gz - az) - ez * (gx - ax);
    const den = ex * Sz - ez * Sx;
    if (den > -1e-9 && den < 1e-9) {
      if (num < 0) return false;
      continue;
    }
    const t = -num / den;
    if (den > 0) { if (t > t0) t0 = t; } else if (t < t1) t1 = t;
    if (t0 > t1) return false;
  }
  out[0] = t0; out[1] = t1;
  return true;
}

export function bakeSunCeiling(course: Course, casters: ShadowCaster[], rowLo: number, rowHi: number) {
  const hf = course.hf;
  const nx = hf.nx, ceil = hf.ceil, hArr = hf.h;
  const iv: [number, number] = [0, 0];
  for (let r = rowLo; r < rowHi; r++) {
    const base = hf.idx(0, r);
    ceil.fill(0, base, base + nx);
  }
  const zHi = hf.rowZ(rowLo), zLo = hf.rowZ(rowHi - 1);
  for (let ci = 0; ci < casters.length; ci++) {
    const cs = casters[ci];
    const poly = cs.poly;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < poly.length; i += 2) {
      const px = poly[i], pz = poly[i + 1];
      if (px < minX) minX = px; if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz; if (pz > maxZ) maxZ = pz;
    }
    const L = ((cs.y1 - (cs.y0 - 30)) / Sy) * Sh;
    const ox = (-Sx / Sh) * L, oz = (-Sz / Sh) * L;
    const bx0 = ox < 0 ? minX + ox : minX, bx1 = ox > 0 ? maxX + ox : maxX;
    const bz0 = oz < 0 ? minZ + oz : minZ, bz1 = oz > 0 ? maxZ + oz : maxZ;
    if (bz0 > zHi || bz1 < zLo) continue;
    const c0 = Math.max(0, Math.floor(hf.xToCol(bx0))), c1 = Math.min(nx - 1, Math.ceil(hf.xToCol(bx1)));
    const r0 = Math.max(rowLo, Math.floor(hf.zToRow(bz1))), r1 = Math.min(rowHi - 1, Math.ceil(hf.zToRow(bz0)));
    for (let r = r0; r <= r1; r++) {
      const gz = hf.rowZ(r);
      const rowBase = hf.idx(0, r);
      for (let c = c0; c <= c1; c++) {
        const gx = hf.colX(c);
        if (!clipRay(poly, gx, gz, iv)) continue;
        const iv1 = iv[1];
        if (iv1 < 0) continue;
        const t0 = iv[0] > 0 ? iv[0] : 0;
        const k = rowBase + c;
        const gy = hArr[k];
        const upper = cs.y1 - gy - t0 * Sy;
        if (upper <= 0) continue;
        const lower = cs.y0 - gy - iv1 * Sy;
        if (lower > 2.5) continue;
        if (upper > ceil[k]) ceil[k] = upper < 60 ? upper : 60;
      }
    }
  }
}
