// Feature stamps rasterised into the height array (GAME_DESIGN §2.7 "Terrain authoring").
// A stamp is a bounded height operator. The legacy axis-aligned set lives in `S`; the spine-aware
// set in `L` measures its cross-section from a centre line `cx(z)` (any TrackSpine.x), so the same
// berm, tabletop or roller follows whatever line a course recipe lays down. Modules (modules.ts)
// compose these; nothing here knows about any one course.
import { Heightfield } from './Heightfield';
import { WALL_X } from './types';

export interface Stamp {
  x0: number; x1: number;
  /** z0 > z1 (z0 uphill). */
  z0: number; z1: number;
  fn: (x: number, z: number, h: number) => number;
  /**
   * Wall protection (default on): the stamp's change fades out over the last metres before the
   * retaining wall's face, so no ravine, roller or berm can ever undercut a wall bay or a turret's
   * footing. Seat pads that are meant to grade right up to masonry set this false; the wall's own
   * sediment bank (world/wallBank) sets 'foot': it is built against the face, so it is never faded.
   */
  protect?: boolean | 'foot';
  /** Debug label. */
  tag?: string;
}

export const sstep = (a: number, b: number, v: number) => {
  let t = (v - a) / (b - a);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};
/** Quintic smoothstep: zero slope and curvature at both ends. */
export const sstep5 = (a: number, b: number, v: number) => {
  let t = (v - a) / (b - a);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * t * (t * (t * 6 - 15) + 10);
};
/** 1 inside |d|<half, smooth falloff over `soft` metres. */
export const band = (d: number, half: number, soft: number) => 1 - sstep(half, half + soft, Math.abs(d));

/** Wall-protection weight at x: 1 on the meadow, 0 at the wall face. */
export const WALL_GUARD = { far: WALL_X - 15, near: WALL_X - 6 };
export const wallKeep = (x: number, wx = WALL_X) => 1 - sstep(wx - 15, wx - 6, x);
/**
 * Unprotected stamps (seat pads) grade right up to the masonry but stop at its face: the wall
 * body and the walk behind it belong to the terrace, never to a meadow feature.
 */
export const faceKeep = (x: number, wx = WALL_X) => (x < wx - 0.5 ? 1 : 0);

/** Memoise a line lookup per row (rasterise walks a row at constant z). */
function rowCache(cx: (z: number) => number) {
  let lz = NaN, lx = 0;
  return (z: number) => (z === lz ? lx : ((lz = z), (lx = cx(z))));
}

export const S = {
  roller(cx: number, cz: number, halfW: number, wl: number, amp: number): Stamp {
    return {
      x0: cx - halfW - 8, x1: cx + halfW + 8, z0: cz, z1: cz - wl,
      fn: (x, z, h) => {
        const t = (cz - z) / wl;
        if (t < 0 || t > 1) return h;
        return h + amp * (0.5 - 0.5 * Math.cos(t * Math.PI * 2)) * band(x - cx, halfW, 8);
      },
    };
  },
  rollerSet(cx: number, zStart: number, count: number, wl: number, amp: number, halfW: number): Stamp[] {
    const out: Stamp[] = [];
    for (let i = 0; i < count; i++) out.push(S.roller(cx, zStart - i * wl, halfW, wl, amp));
    return out;
  },
  /** Dirt kicker rising along -Z: up-ramp `len`, lip `height`, then a long backside. */
  kicker(cx: number, cz: number, halfW: number, len: number, height: number, back = 3, soft = 3): Stamp {
    const backLen = len * back;
    return {
      x0: cx - halfW - soft - 1, x1: cx + halfW + soft + 1, z0: cz, z1: cz - len - backLen,
      fn: (x, z, h) => {
        const d = cz - z;
        let k = 0;
        if (d >= 0 && d <= len) k = Math.pow(d / len, 1.7);
        else if (d > len && d <= len + backLen) {
          const t = (d - len) / backLen;
          k = 1 - t * t * (3 - 2 * t);
          k *= 0.55; // backside drops below the lip so the take-off is a real lip
          if (d - len < 1.2) k = Math.max(k, 1 - (d - len) / 1.2 * 0.45);
        }
        return h + height * k * band(x - cx, halfW, soft);
      },
    };
  },
  hollow(cx: number, cz: number, r: number, depth: number, stretchZ = 1): Stamp {
    return {
      x0: cx - r, x1: cx + r, z0: cz + r * stretchZ, z1: cz - r * stretchZ,
      fn: (x, z, h) => {
        const dx = (x - cx) / r, dz = (z - cz) / (r * stretchZ);
        const d = Math.sqrt(dx * dx + dz * dz);
        if (d >= 1) return h;
        const k = 0.5 + 0.5 * Math.cos(d * Math.PI);
        return h - depth * k;
      },
    };
  },
  /** Full-width crest across the course. */
  crest(cz: number, height: number, len: number, x0 = -500, x1 = 300): Stamp {
    return {
      x0, x1, z0: cz + len, z1: cz - len,
      fn: (x, z, h) => {
        const t = (z - cz) / len;
        if (t <= -1 || t >= 1) return h;
        return h + height * (0.5 + 0.5 * Math.cos(t * Math.PI));
      },
    };
  },
  /** Banked turn: raise the outside edge. side=+1 raises +X. */
  berm(cx: number, cz: number, halfW: number, len: number, height: number, side: number): Stamp {
    return {
      x0: cx - halfW - 4, x1: cx + halfW + 4, z0: cz + len / 2, z1: cz - len / 2,
      fn: (x, z, h) => {
        const t = (z - cz) / (len / 2);
        if (t <= -1 || t >= 1) return h;
        const along = 0.5 + 0.5 * Math.cos(t * Math.PI);
        const u = ((x - cx) / halfW) * side;
        const across = u > 0 ? Math.min(u, 1) ** 2 : 0;
        return h + height * along * across * band(x - cx, halfW, 4);
      },
    };
  },
  /** Ravine: floor `depth` below the surface with smooth walls. */
  gorge(xa: number, xb: number, zTop: number, zBot: number, depth: number, wallSoft = 22, endSoft = 70): Stamp {
    return {
      x0: xa - wallSoft, x1: xb + wallSoft, z0: zTop + endSoft, z1: zBot - endSoft,
      fn: (x, z, h) => {
        const kx = x < xa ? 1 - sstep(xa - wallSoft, xa, x) : x > xb ? sstep(xb, xb + wallSoft, x) : 0;
        const kz = z > zTop ? 1 - sstep(zTop + endSoft, zTop, z) : z < zBot ? sstep(zBot, zBot - endSoft, z) : 0;
        const k = 1 - Math.max(kx, kz);
        // stream bed meanders along the floor
        const bed = 1.2 * Math.exp(-(((x - (xa + xb) / 2 - 8 * Math.sin(z * 0.03)) / 4) ** 2));
        return h - (depth + bed) * k;
      },
    };
  },
  /** Blend toward a target height (planar along z with `slope`) inside a rectangle. */
  flatten(cx: number, cz: number, halfX: number, halfZ: number, y: number, slope = 0, soft = 4): Stamp {
    return {
      x0: cx - halfX - soft, x1: cx + halfX + soft, z0: cz + halfZ + soft, z1: cz - halfZ - soft,
      fn: (x, z, h) => {
        const k = band(x - cx, halfX, soft) * band(z - cz, halfZ, soft);
        const target = y + (cz - z) * slope;
        return h + (target - h) * k;
      },
    };
  },
  /** Stair flight: terrace the slope into steps along -Z. */
  stairs(cx: number, halfW: number, zTop: number, zBot: number, step: number): Stamp {
    return {
      x0: cx - halfW - 2, x1: cx + halfW + 2, z0: zTop, z1: zBot,
      fn: (x, z, h) => {
        const k = band(x - cx, halfW, 2);
        if (k <= 0) return h;
        const d = zTop - z;
        const q = Math.floor(d / step) * step;
        const frac = (d - q) / step;
        // flat treads cancel the mean grade; a short riser drops into the next tread
        const riser = sstep(0.8, 1.0, frac);
        const off = 0.1 * (d - q) * (1 - riser);
        return h + off * k;
      },
    };
  },
  bowl(cx: number, cz: number, r: number, depth: number): Stamp {
    return S.hollow(cx, cz, r, depth, 1);
  },
};

/**
 * Spine-aware and seating stamps. `cx` is the centre line the cross-section is measured from;
 * profiles are functions of distance `d` down-course from the feature's start `z0`.
 */
export const L = {
  /**
   * A profile laid across a line: h += prof(d) * band(u, halfW, soft), with u = x - cx(z) and
   * d = z0 - z. The workhorse behind rollers, tabletops and step-downs.
   */
  profile(cx: (z: number) => number, z0: number, len: number, halfW: number, soft: number, prof: (d: number) => number, xMin: number, xMax: number, tag?: string): Stamp {
    const line = rowCache(cx);
    return {
      x0: xMin - halfW - soft, x1: xMax + halfW + soft, z0, z1: z0 - len, tag,
      fn: (x, z, h) => {
        const d = z0 - z;
        if (d < 0 || d > len) return h;
        const k = band(x - line(z), halfW, soft);
        return k > 0 ? h + prof(d) * k : h;
      },
    };
  },
  /**
   * Banked turn on a weaving line: the outside of the bend (`side`) rises into a berm wall of
   * `height` at `halfW` from the line, the inside dips a little, so the whole surface tilts into
   * the turn and a rider carves (or power-slides) round it without scrubbing speed.
   */
  berm(cx: (z: number) => number, zc: number, len: number, halfW: number, height: number, side: number, xMin: number, xMax: number, face?: number): Stamp {
    const line = rowCache(cx);
    const back = 9;
    const reach = Math.max(halfW, (face ?? 0) + 2);
    return {
      x0: xMin - reach - back - 2, x1: xMax + reach + back + 2, z0: zc + len / 2, z1: zc - len / 2, tag: 'berm',
      fn: (x, z, h) => {
        const t = (z - zc) / (len / 2);
        if (t <= -1 || t >= 1) return h;
        const along = 0.5 + 0.5 * Math.cos(t * Math.PI);
        const u = (x - line(z)) * side; // + toward the outside wall
        let k: number;
        if (face !== undefined) {
          // A true banked turn: the riding line runs mid-face, so the bike rides on the tilt (not on
          // the flat at the foot of a wall beside it). The face rises from a toe `face` m inside the
          // line to the lip `face` m outside it, concave all the way, then a rounded crest and the
          // back slope.
          const w = (u + face) / (2 * face);
          if (w >= 0) k = w <= 1 ? w * w * (1.6 - 0.6 * w) : 1 - sstep(1, 1 + back / (2 * face), w);
          else k = -0.06 * sstep(0, -0.4, w) * (1 - sstep(-0.4, -0.9, w));
        } else {
          const v = u / halfW; // +1 at the outside wall
          // concave face up to the lip, a rounded crest, then a long back slope into the meadow
          if (v >= 0) k = v <= 1 ? v * v * (1.6 - 0.6 * v) : 1 - sstep(1, 1 + back / halfW, v);
          else k = -0.18 * sstep(0, -0.8, v) * (1 - sstep(-0.8, -1.4, v));
        }
        return h + height * along * k;
      },
    };
  },
  /**
   * Ravine with an absolute floor line `floorY(z)`: the ground is graded down to the floor between
   * xa..xb and back up its banks over `wallSoft`, with `endSoft` approaches. Unlike S.gorge, its
   * depth never depends on the surface, so viaduct piers of a fixed height can be guaranteed buried.
   */
  ravine(xa: number, xb: number, zTop: number, zBot: number, floorY: (z: number) => number, wallSoft: number, endSoft: number, fill = false): Stamp {
    return {
      x0: xa - wallSoft, x1: xb + wallSoft, z0: zTop + endSoft, z1: zBot - endSoft, tag: 'ravine',
      fn: (x, z, h) => {
        const kx = x < xa ? 1 - sstep(xa - wallSoft, xa, x) : x > xb ? sstep(xb, xb + wallSoft, x) : 0;
        const kz = z > zTop ? 1 - sstep(zTop + endSoft, zTop, z) : z < zBot ? sstep(zBot, zBot - endSoft, z) : 0;
        const k = 1 - Math.max(kx, kz);
        if (k <= 0) return h;
        const bed = 0.9 * Math.exp(-(((x - (xa + xb) / 2 - 6 * Math.sin(z * 0.03)) / 4) ** 2));
        const f = floorY(z) - bed;
        // `fill` also raises ground that lies below the floor, so the floor line is exact
        return f < h || fill ? h + (f - h) * k : h;
      },
    };
  },
  /**
   * Seat pad: grade the ground to a plane under a footprint so a kit piece's foundation meets the
   * earth all round. Inside `r` the plane rules; across `skirt` it blends back (cut on the high
   * side, fill on the low side), so the hillside visibly wraps up to the stone. The plane passes
   * through (cx, y, cz) with `slope` dy per metre of local -Z after turning by `rotY`; a rectangle
   * when `halfL` is given (local Z half length), otherwise a disc.
   */
  pad(cx: number, cz: number, y: number, r: number, skirt: number, o: { rotY?: number; halfL?: number; slope?: number; protect?: boolean; tag?: string; cutOnly?: boolean } = {}): Stamp {
    const rot = o.rotY ?? 0, co = Math.cos(rot), si = Math.sin(rot);
    const halfL = o.halfL ?? -1, slope = o.slope ?? 0, cut = !!o.cutOnly;
    const ext = Math.max(r, halfL) + skirt + 1;
    return {
      x0: cx - ext, x1: cx + ext, z0: cz + ext, z1: cz - ext, protect: o.protect ?? false, tag: o.tag ?? 'pad',
      fn: (x, z, h) => {
        const dx = x - cx, dz = z - cz;
        const lx = dx * co - dz * si, lz = dx * si + dz * co;
        let k: number;
        if (halfL < 0) k = 1 - sstep(r, r + skirt, Math.sqrt(lx * lx + lz * lz));
        else k = band(lx, r, skirt) * band(lz, halfL, skirt);
        if (k <= 0) return h;
        let target = y + -lz * slope;
        // a relief cut only lowers: ground already below the plane is left as it lies
        if (cut && target > h) target = h;
        return h + (target - h) * k;
      },
    };
  },
  /**
   * A bed graded along a line: within `halfW` of `cx(z)` (z0 > z1) the ground is blended to the
   * absolute height `y(z)`, level across, easing back to the meadow over `soft` metres at the sides
   * and the ends. What a drystone wall's courses are laid on, so its coping runs smooth whatever
   * the ground did under it.
   */
  bed(cx: (z: number) => number, z0: number, z1: number, halfW: number, soft: number, y: (z: number) => number, xMin: number, xMax: number, tag = 'bed'): Stamp {
    const line = rowCache(cx);
    const zc = (z0 + z1) / 2, hl = (z0 - z1) / 2;
    return {
      x0: xMin - halfW - soft, x1: xMax + halfW + soft, z0: z0 + soft, z1: z1 - soft, tag,
      fn: (x, z, h) => {
        const k = band(x - line(z), halfW, soft) * band(z - zc, hl, soft);
        return k > 0 ? h + (y(z < z1 ? z1 : z > z0 ? z0 : z) - h) * k : h;
      },
    };
  },
  /** A soft dome: rolling framing hill (rim knolls, vista mounds). */
  knoll(cx: number, cz: number, rx: number, rz: number, height: number): Stamp {
    return {
      x0: cx - rx, x1: cx + rx, z0: cz + rz, z1: cz - rz, tag: 'knoll', protect: true,
      fn: (x, z, h) => {
        const dx = (x - cx) / rx, dz = (z - cz) / rz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= 1) return h;
        const k = (1 - d2) * (1 - d2);
        return h + height * k;
      },
    };
  },
};

/**
 * Evaluate a stamp stack at one point (the same arithmetic the rasteriser runs per cell), honouring
 * wall protection. `stamps` must be the ordered list.
 */
export function applyStamps(stamps: readonly Stamp[], x: number, z: number, h: number, wallX?: (z: number) => number): number {
  const wx = wallX ? wallX(z) : WALL_X;
  const keep = wallKeep(x, wx), face = faceKeep(x, wx);
  for (let i = 0; i < stamps.length; i++) {
    const s = stamps[i];
    if (z > s.z0 || z < s.z1 || x < s.x0 || x > s.x1) continue;
    const v = s.fn(x, z, h);
    h = h + (v - h) * (s.protect === 'foot' ? 1 : s.protect === false ? face : keep);
  }
  return h;
}

/**
 * Rasterise rows [r0, r1) of a heightfield: base(x,z) then every overlapping stamp in order.
 */
export function rasterise(hf: Heightfield, r0: number, r1: number, base: (x: number, z: number) => number, stamps: Stamp[], wallX?: (z: number) => number) {
  const nx = hf.nx;
  const straight = !wallX;
  const keep = straight ? new Float32Array(nx) : null;
  const face = straight ? new Float32Array(nx) : null;
  if (keep && face) {
    for (let c = 0; c < nx; c++) { keep[c] = wallKeep(hf.colX(c)); face[c] = faceKeep(hf.colX(c)); }
  }
  const active: Stamp[] = [];
  for (let r = r0; r < r1; r++) {
    const z = hf.rowZ(r);
    const wx = wallX ? wallX(z) : WALL_X;
    active.length = 0;
    for (let i = 0; i < stamps.length; i++) {
      const s = stamps[i];
      if (z <= s.z0 && z >= s.z1) active.push(s);
    }
    for (let c = 0; c < nx; c++) {
      const x = hf.colX(c);
      let h = base(x, z);
      for (let i = 0; i < active.length; i++) {
        const s = active[i];
        if (x >= s.x0 && x <= s.x1) {
          const v = s.fn(x, z, h);
          const w = s.protect === 'foot' ? 1 : s.protect === false ? (face ? face[c] : faceKeep(x, wx)) : (keep ? keep[c] : wallKeep(x, wx));
          h = h + (v - h) * w;
        }
      }
      hf.h[hf.idx(c, r)] = h;
    }
  }
}
