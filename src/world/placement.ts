// Course data to kit-piece instances, colliders, rails, decks and shadow casters.
// Shared by the Descent and the Endless generator.
import { Course, makeRail } from './Course';
import {
  type Placement, type AssetId, type Collider, type ShadowCaster,
  WALL_X, WALL_THICK, MERLON_H, CLIFF_X, BAY,
} from './types';
import { mulberry32, hash2 } from '../core/rng';
import { CLIFF } from '../config/look';
import { CLIFF_STEP, formation } from './geology';

const H = (c: Course, x: number, z: number) => (c.placeHeight ? c.placeHeight(x, z) : c.heightAt(x, z));
/** How far a watch turret stands proud of the wall face (m). */
export const WATCH_OUT = 1.15;
/** Length of the bay that turns the corner at a wall's uphill end (m). */
export const RETURN_LEN = 14;
/** How far a large turret's splayed foot reaches below its origin, less a working margin (m). */
const TURRET_REACH = 1.9;
/**
 * The turrets' stone radius by height, [m above the piece origin, radius] in the piece's own units,
 * measured off fortress_turret_large(_b).glb and fortress_turret_small.glb (masonry only). The
 * splayed aprons below them lie under the wall-foot bank (world/wallBank), which meets the drum at
 * the first radius. Large: shaft tapering 4.4 -> 4.1 past the wall-walk, then the corbel courses
 * step out (4.39 m at 14, 5.27 at 14.5, the 5.55 m crown at 15.5). Watch: plinth ring to 3 m, a
 * 1.9-2.0 m shaft, corbelled out to the 2.4 m crown by 12.5 m.
 */
const TURRET_L_PROF: readonly (readonly [number, number])[] = [
  [0, 4.47], [3, 4.39], [7, 4.24], [10, 4.15], [13, 4.09], [13.49, 4.09], [13.5, 4.2], [13.99, 4.2], [14, 4.39], [14.49, 4.39],
  [14.5, 5.27], [15.49, 5.27], [15.5, 5.55], [18, 5.55],
];
export const TURRET_S_PROF: readonly (readonly [number, number])[] = [
  [1, 2.0], [1.5, 2.86], [2.99, 2.86], [3, 2.0], [11, 1.92], [11.5, 1.97], [12, 2.3], [12.5, 2.4], [14, 2.4],
];
/**
 * The roof deck inside each turret's crenellated parapet: [its height, the ring's inner radius], in
 * piece units off the same GLBs (large: the deck at 16.96 under merlons to 18; watch: 13.14 under 14).
 */
const TURRET_L_ROOF = [16.96, 4.86] as const;
export const TURRET_S_ROOF = [13.14, 1.71] as const;
const scaleProf = (p: readonly (readonly [number, number])[], sy: number, sr: number) =>
  p.map(([h, r]) => [h * sy, r * sr] as const);
/** Lowest meadow-side ground in rings round a footing (the terrace behind the face is ignored). */
function meadowFloor(c: Course, x: number, z: number, r: number) {
  let m = Infinity;
  for (const q of [0.6, 1, 1.25]) for (let a = 0; a < 24; a++) {
    const px = x + Math.cos((a / 24) * Math.PI * 2) * r * q, pz = z + Math.sin((a / 24) * Math.PI * 2) * r * q;
    if (px > c.wallX(pz) + 0.5 && c.wallAt(pz)) continue;
    m = Math.min(m, H(c, px, pz));
  }
  return m;
}
const CLIFF_TALL = CLIFF.heightScale, CLIFF_DEEP = CLIFF.depthScale;

export function place(c: Course, asset: AssetId, x: number, y: number, z: number, o: Partial<Placement> = {}): Placement {
  const p: Placement = {
    asset, x, y, z, rotY: 0, sx: 1, sy: 1, sz: 1, shear: 0, castShadow: true, alabaster: false, ...o,
  };
  c.placements.push(p);
  return p;
}

function boxCaster(cx: number, cz: number, hx: number, hz: number, rot: number, y0: number, y1: number): ShadowCaster {
  const co = Math.cos(rot), si = Math.sin(rot);
  const pts = [[-hx, hz], [hx, hz], [hx, -hz], [-hx, -hz]];
  const poly: number[] = [];
  for (const [lx, lz] of pts) poly.push(cx + lx * co + lz * si, cz - lx * si + lz * co);
  return { poly: ensureCCW(poly), y0, y1 };
}
export function cylCaster(cx: number, cz: number, r: number, y0: number, y1: number, n = 16): ShadowCaster {
  const poly: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    poly.push(cx + Math.cos(a) * r, cz + Math.sin(a) * r);
  }
  return { poly: ensureCCW(poly), y0, y1 };
}
/** Orient so that the cross product (x,z) is positive (CCW in x-right / z-down plan). */
function ensureCCW(p: number[]) {
  let a = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    a += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  if (a < 0) {
    const q: number[] = [];
    for (let i = p.length - 2; i >= 0; i -= 2) q.push(p[i], p[i + 1]);
    return q;
  }
  return p;
}

export function collider(c: Course, o: Partial<Collider> & { kind: Collider['kind']; x: number; z: number; y0: number; y1: number; rot?: number }): Collider {
  const { rot = 0, ...rest } = o;
  const col: Collider = {
    r: 0, halfX: 0, halfZ: 0, cos: Math.cos(rot), sin: Math.sin(rot), thread: false, name: '', ...rest,
  };
  c.colliders.push(col);
  return col;
}

/**
 * Fortress retaining wall between zTop and zBot (zTop > zBot), with turrets, merlon rails,
 * bench walkway and shadow casters. Bays follow the wall base by vertical shear. Returns the bays
 * and turrets it stood, whose sediment banks the caller rasterises into the meadow (world/wallBank).
 */
export function buildWall(c: Course, zTop: number, zBot: number, opts: {
  turretEvery?: number; seed?: number; alabaster?: boolean;
  /** Turret period (bays) as a function of z: lets one stretch carry a denser large/small rhythm. */
  rhythm?: (z: number) => number;
  /**
   * Close the wall's uphill end: a short bay turned ninety degrees, running from the corner turret
   * back into the embankment. Without it the terrace the wall retains ends in a bare 12 m face of
   * stretched terrain standing across the hillside.
   */
  returnWall?: boolean;
  /** Slim watch turrets at every `watch(z)`-th bay joint that carries no large turret (default every joint). */
  watch?: (z: number) => number;
  /** A large turret closes the wall's downhill end (default). Off for spans that continue in the next call. */
  endCap?: boolean;
  /**
   * Meadow-side ground lift at the wall face (m), where a wall head's grass shoulder buries the
   * masonry (world/spline TrackSpine.wallLift). No turret is stood where it would be buried more
   * than a couple of metres: the large-turret rhythm starts at the first bay that stands clear.
   */
  bury?: (z: number) => number;
} = {}): Placement[] {
  const base = c.wallBase;
  const rnd = mulberry32(opts.seed ?? 7);
  const pieces: Placement[] = [];
  const bays = Math.max(1, Math.round((zTop - zBot) / 24));
  // the rhythm keeps its phase from the span's top; a turret the head's shoulder would bury is
  // simply left out (the bays downstream keep the spacing everything else is tuned to)
  const buried = (z: number) => (opts.bury ? opts.bury(z) > 2.2 : false);
  const BAYS: AssetId[] = ['wall', 'wallB', 'wallC'];
  // Endless lays four bays per call. Continue the shuffle across the join,
  // including any substitution made to keep a bastion clear of a culvert.
  let lastBay = -1;
  for (let i = c.placements.length - 1; i >= 0; i--) {
    const p = c.placements[i];
    if (!p.corner && Math.abs(p.z - (zTop + 24)) < 0.01 && BAYS.includes(p.asset)) {
      lastBay = BAYS.indexOf(p.asset);
      break;
    }
  }
  const seed = c.spine?.recipe.seed ?? c.seed;
  c.walls.push({ zTop, zBot: zTop - bays * 24 });
  const turretZ: { z: number; r: number }[] = [];
  /** Each bay's chord (its ends' x and foot height), for the merlon rails to sit on the stone as built. */
  const chords: { z0: number; x0: number; x1: number; y0: number; y1: number }[] = [];
  const wx = c.wallX;
  if (opts.returnWall) {
    // The hill uphill of the wall climbs to the terrace's height over RETURN_LEN metres from the
    // wall line (see wallApproach), so the bay only has to turn the corner: it runs back from the
    // corner turret and dies into the embankment. It stops a metre short of the main wall's face
    // and stands a hand in front of its end, so no two faces are coplanar.
    const y = base(zTop) - 0.2;
    const wxTop = wx(zTop);
    place(c, 'wallB', wxTop + 1 + RETURN_LEN, y, zTop + 0.15, { rotY: Math.PI / 2, sz: RETURN_LEN / 24, alabaster: !!opts.alabaster, corner: true });
    const cx = wxTop + 1 + RETURN_LEN / 2;
    collider(c, { kind: 'box', x: cx, z: zTop - 2.85, halfX: RETURN_LEN / 2, halfZ: 3.1, y0: y - 2, y1: y + MERLON_H, thread: false, name: 'wall' });
    c.casters.push(boxCaster(cx, zTop - 2.85, RETURN_LEN / 2, 3, 0, y - 2, y + MERLON_H - 1));
  }
  for (let i = 0; i < bays; i++) {
    const z0 = zTop - i * 24, z1 = z0 - 24;
    const x0 = wx(z0), x1 = wx(z1);
    const y0 = base(z0), y1 = base(z1);
    const dx = x1 - x0, dz = z1 - z0;
    const segLen = Math.hypot(dx, dz);
    const rotY = Math.abs(dx) < 1e-6 ? 0 : Math.atan2(-dx, -dz);
    const co = Math.cos(rotY), si = Math.sin(rotY);
    const shear = (y1 - y0) / segLen; // dy per metre of local -Z
    chords.push({ z0, x0, x1, y0, y1 });
    // three authored bays, shuffled by world position and never the same one twice running
    let pick = Math.floor(hash2(Math.round(z0 / 24), 11, seed) * 3);
    if (pick === lastBay) pick = (pick + 1 + Math.floor(hash2(Math.round(z0 / 24), 29, seed) * 2)) % 3;
    // no culvert behind a bastion: the drain bay gives way to whichever plain bay did not run last
    if (pick === 2 && c.culvertFree.some(([a, b]) => z1 < a && z0 > b)) pick = lastBay === 0 ? 1 : 0;
    lastBay = pick;
    pieces.push(place(c, BAYS[pick], x0, y0, z0, { rotY, sz: segLen / 24, shear, alabaster: !!opts.alabaster }));
    const every = Math.max(2, Math.round(opts.rhythm ? opts.rhythm(z0) : opts.turretEvery ?? 7));
    const smallAt = every % 2 ? Math.floor(every / 2) + 1 : every / 2;
    const stride = Math.max(1, Math.round(opts.watch ? opts.watch(z0) : 1));
    const joint = Math.round(-z0 / 24);
    for (let q = 0; q < 4; q++) {
      const t0 = q / 4, t1 = (q + 1) / 4, tm = (t0 + t1) * 0.5;
      const za = z0 + dz * t0, zb = z0 + dz * t1, zm = z0 + dz * tm;
      const xm = x0 + dx * tm + co * (WALL_THICK / 2);
      const zmc = zm - si * (WALL_THICK / 2);
      const top = Math.max(base(za), base(zb)) + MERLON_H;
      c.casters.push(boxCaster(xm, zmc, WALL_THICK / 2, segLen / 8 + 0.05, rotY, Math.min(base(za), base(zb)) - 2, top));
    }
    const last = i === bays - 1 && opts.endCap !== false && !buried(z1);
    if (buried(z0) && !last) continue;
    if (i % every === 0 || last) {
      // a large machicolated turret: no two the same girth or height
      const zt = last && i % every !== 0 ? z1 : z0;
      const xtBase = wx(zt);
      const ws = c.wallSlope(zt);
      const tRot = ws === 0 ? 0 : Math.atan2(ws, 1);
      const tCo = Math.cos(tRot), tSi = Math.sin(tRot);
      const tx = xtBase - tCo * 1.0, tz = zt + tSi * 1.0;
      // Keep the rail exits and the clear lane beside the drums. Vary the
      // silhouette above them, and give the collision roof the same height.
      const girth = 1.12 + hash2(Math.round(-zt), 3, 41) * 0.12;
      const tall = 1.055 + hash2(joint, 7, seed) ** 1.7 * 0.37;
      // seated on the meadow it stands in: on a steep chute the downhill side of its footing falls
      // away faster than the wall's base line, so the drum settles until its splayed foot (reaching
      // TURRET_REACH below its origin) meets the lowest ground round it
      const yb = Math.min(base(zt) - 0.2, meadowFloor(c, tx, tz, 6.2 * girth) + TURRET_REACH);
      pieces.push(place(c, hash2(joint, 17, seed) > 0.46 ? 'turretLB' : 'turretL', tx, yb, tz, { rotY: rnd() * Math.PI * 2, sx: girth, sz: girth, sy: tall, alabaster: !!opts.alabaster }));
      collider(c, { kind: 'cyl', x: tx, z: tz, r: 4.5 * girth, y0: yb - 2, y1: yb + 18 * tall, thread: true, name: 'turret', prof: scaleProf(TURRET_L_PROF, tall, girth), foot: yb,
        roof: yb + TURRET_L_ROOF[0] * tall, roofR: TURRET_L_ROOF[1] * girth });
      c.casters.push(cylCaster(tx, tz, 4.5 * girth, yb - 2, yb + 18 * tall));
      turretZ.push({ z: zt, r: 5.2 * girth });
    } else if (joint % stride === 0) {
      // A slim watch turret engaged in the wall, its crown level with the merlons.
      const yb = base(z0) - 0.2;
      const s = (i % every === smallAt ? 0.79 : 0.56) + hash2(joint, 5, seed) * 0.16;
      const r = 2.4 * s, off = r - WATCH_OUT;
      const cx = x0 + co * off, cz = z0 - si * off;
      pieces.push(place(c, 'turretS', cx, yb, cz, { rotY: rnd() * Math.PI * 2, sx: s, sz: s, alabaster: !!opts.alabaster }));
      collider(c, { kind: 'cyl', x: cx, z: cz, r, y0: yb - 2, y1: yb + 14, thread: false, name: 'watch', prof: scaleProf(TURRET_S_PROF, 1, s), foot: yb,
        roof: yb + TURRET_S_ROOF[0], roofR: TURRET_S_ROOF[1] * s });
      c.casters.push(cylCaster(cx, cz, r, yb - 2, yb + 14));
    }
  }
  // Merlon-line rails broken at turrets.
  const zEnd = zTop - bays * 24;
  const cuts = turretZ.sort((a, b) => b.z - a.z);
  let segStart = zTop;
  const segs: [number, number][] = [];
  for (const t of cuts) {
    if (t.z + t.r < segStart - 4) segs.push([segStart, t.z + t.r]);
    segStart = Math.min(segStart, t.z - t.r);
  }
  if (segStart - 4 > zEnd) segs.push([segStart, zEnd]);
  const mid = (BAY.merlonX[0] + BAY.merlonX[1]) / 2;
  // Centre the support strip on each bay's own chord and shear, so
  // on a curving wall it never floats off the stone between bay joints.
  const onChord = (z: number, pts: number[]) => {
    const i = Math.min(chords.length - 1, Math.max(0, Math.floor((zTop - z) / 24 + 1e-9)));
    const k = chords[i];
    const t = (k.z0 - z) / 24;
    const dx = k.x1 - k.x0, len = Math.hypot(dx, 24);
    // the bay's local +x (across, into the wall) is (24, dx) / len in world x, z
    pts.push(k.x0 + dx * t + (mid * 24) / len, k.y0 + (k.y1 - k.y0) * t + MERLON_H, z + (mid * dx) / len);
  };
  for (const [a, b] of segs) {
    const pts: number[] = [];
    // samples at every bay joint between the ends, and no more than 6 m apart between them
    const zs = [a];
    for (let j = Math.ceil((zTop - a) / 24 + 1e-6); zTop - j * 24 > b; j++) zs.push(zTop - j * 24);
    zs.push(b);
    for (let q = 0; q < zs.length - 1; q++) {
      const n = Math.max(1, Math.ceil((zs[q] - zs[q + 1]) / 6));
      for (let k = 0; k < n; k++) onChord(zs[q] + ((zs[q + 1] - zs[q]) * k) / n, pts);
    }
    // the far end belongs to the bay it lies in (a joint goes to the bay that starts there)
    onChord(b, pts);
    c.rails.push(makeRail(c.rails.length, 'Rampart', pts, true, (BAY.merlonX[1] - BAY.merlonX[0]) / 2));
  }
  return pieces;
}

/** Where the cliff foot runs at z, and the yaw that turns a piece's face square to that line. */
export type CliffLine = (z: number) => { x: number; yaw: number };
const STRAIGHT: CliffLine = () => ({ x: CLIFF_X, yaw: 0 });
export function buildCliff(c: Course, zTop: number, zBot: number, seed = 3, line: CliffLine = STRAIGHT) {
  const slope = (z: number) => (c.wallBase(z - 12) - c.wallBase(z + 12)) / 24; // dy per metre of -Z
  for (let k = Math.ceil(-zTop / CLIFF_STEP); -k * CLIFF_STEP > zBot; k++) {
    const f = formation(seed, k);
    const r = (n: number) => hash2(k, n, seed);
    const main = r(1) < 0.52 ? 'cliffB' : 'cliffA';
    const z = f.z;
    const L = line(z);
    const x = L.x + (r(2) - 0.38) * 9;
    // A common margin closes the joints between differently sized pieces.
    // Use the actual placement scale for the measured collision face too.
    const turn = 1 / Math.max(0.6, Math.cos(L.yaw));
    const width = (f.width + 33 + r(7) * 17) * turn;
    place(c, main, x, H(c, x + 3, z) - 4.5, z, {
      castShadow: false, rotY: L.yaw + (r(4) - 0.5) * 0.32, shear: slope(z),
      sx: (0.92 + r(5) * 0.42) * CLIFF_DEEP, sy: f.height * CLIFF_TALL,
      sz: width / (main === 'cliffB' ? 100 : 90),
    });
    if (f.hasSpur) {
      const bz = z + (r(9) - 0.5) * f.width;
      const B = line(bz);
      const bx = B.x - 1.5 - r(8) * 4;
      place(c, 'cliffButtress', bx, H(c, bx + 3, bz) - 4.5, bz, {
        castShadow: false, rotY: B.yaw + (r(10) - 0.5) * 0.58, shear: slope(bz),
        sx: 0.91 + r(11) * 0.37, sy: (0.5 + r(12) * 0.49 + f.relief * 0.25) * CLIFF_TALL,
        sz: 0.63 + r(13) * 0.68,
      });
    }
  }
}

/** Pillar centres of a gate (local x = +-11.37 * scale), turned by rotY. */
export function gatePillars(x: number, z: number, scale: number, rotY: number): [number, number][] {
  const co = Math.cos(rotY), si = Math.sin(rotY);
  return [-1, 1].map((side) => [x + side * 11.37 * scale * co, z - side * 11.37 * scale * si] as [number, number]);
}

/**
 * Triumphal gate. `rotY` turns it square to the line through it (modules: the spine's heading);
 * `y` is its seated base (modules.seatGate grades both footings to it first).
 */
export function buildGate(c: Course, x: number, z: number, index: number, chain: number, o: { scale?: number; finish?: boolean; name?: string; alabaster?: boolean; rotY?: number; y?: number } = {}) {
  const s = o.scale ?? 1;
  const rot = o.rotY ?? 0;
  const y = o.y ?? H(c, x, z) - 0.25;
  place(c, 'gate', x, y, z, { sx: s, sy: s, sz: s, rotY: rot, alabaster: !!o.alabaster });
  c.gates.push({ x, y, z, halfW: 9 * s, index, chain, finish: !!o.finish, name: o.name ?? 'Gate' });
  for (const [px, pz] of gatePillars(x, z, s, rot)) {
    collider(c, { kind: 'box', x: px, z: pz, halfX: 2.37 * s, halfZ: 2.5 * s, y0: y - 1, y1: y + 26 * s, thread: true, name: 'gate', rot } as Parameters<typeof collider>[1]);
    c.casters.push(boxCaster(px, pz, 2.37 * s, 2.5 * s, rot, y - 1, y + 26 * s));
  }
  c.casters.push(boxCaster(x, z, 13.7 * s, 2.5 * s, rot, y + 19 * s, y + 26 * s));
}

/**
 * Bastion ramp: pivot at entry edge, rising along local -Z (rotY turns toward -X). `slope` is the
 * grade it is seated on (dy per metre of local -Z): the wedge is sheared to lie on the hillside
 * and its deck follows, so its whole sole meets the ground.
 */
export function buildRamp(c: Course, x: number, z: number, rotY: number, o: { sx?: number; y?: number; name?: string; slope?: number; apron?: number; wallRide?: boolean } = {}) {
  const sx = o.sx ?? 1;
  const y = o.y ?? H(c, x, z) - 0.05;
  const slope = o.slope ?? 0;
  place(c, 'ramp', x, y, z, { rotY, sx, shear: slope });
  const co = Math.cos(rotY), si = Math.sin(rotY);
  c.decks.push({ kind: 'ramp', x, z, rotY, cos: co, sin: si, halfW: 4 * sx, len: 18, y0: y, slope, rampH: 4.2, rampExp: 1.84, apron: o.apron, wallRide: o.wallRide, name: o.name ?? 'Bastion' });
  const fx = -si, fz = -co;
  c.casters.push(boxCaster(x + fx * 12, z + fz * 12, 4 * sx, 6, rotY, y + slope * 12 - 0.5, y + slope * 12 + 3.2));
  // grass mask is cleared by paintMap via the deck footprint
}

/**
 * Aqueduct spans. `spans` are [zStart, zEnd] pairs (zStart > zEnd) along x; deck height from deckY(z).
 * Consecutive spans merge into one parapet rail pair; gaps break the rails.
 */
export function buildAqueduct(c: Course, x: number, spans: [number, number][], deckY: (z: number) => number, name: string, o: { alabaster?: boolean; threadPiers?: boolean } = {}) {
  const halfWidth = 0.32;
  let railL: number[] = [], railR: number[] = [];
  let lastEnd = Infinity;
  const flush = () => {
    if (railL.length >= 6) {
      c.rails.push(makeRail(c.rails.length, name, railL, false, halfWidth, true));
      c.rails.push(makeRail(c.rails.length, name, railR, false, halfWidth, true));
    }
    railL = []; railR = [];
  };
  for (const [za, zb] of spans) {
    if (Math.abs(za - lastEnd) > 0.5) flush();
    const len = za - zb;
    const zc = (za + zb) / 2;
    const ya = deckY(za), yb = deckY(zb), yc = (ya + yb) / 2;
    const slope = (yb - ya) / len; // dy per metre of -Z
    place(c, 'aqueduct', x, yc, zc, { sz: len / 36, shear: slope, alabaster: !!o.alabaster });
    c.decks.push({ kind: 'box', x, z: zc, rotY: 0, cos: 1, sin: 0, halfW: 4.5, len: len / 2, y0: yc, slope, rampH: 0, rampExp: 1, name });
    c.casters.push(boxCaster(x, zc, 4.5, len / 2, 0, yc - 2.2, yc + 0.75));
    // the parapets along both deck edges (aqueduct_arch: 0.75 m of stone, ~0.6 m thick): a wall to
    // ride against, topped a hair under the rail on their coping so a grind latches clean
    for (const side of [-1, 1]) {
      collider(c, { kind: 'box', x: x + side * 4.1, z: zc, halfX: halfWidth, halfZ: len / 2, y0: yc - 0.2, y1: yc + 0.71, shear: slope, name: 'parapet' });
    }
    for (const pz of [za - 1.6, zb + 1.6]) {
      const py = deckY(pz);
      collider(c, { kind: 'box', x, z: pz, halfX: 4.5, halfZ: 1.6, y0: py - 40, y1: py - 2.0, thread: o.threadPiers ?? true, name: 'pier' });
      c.casters.push(boxCaster(x, pz, 4.2, 1.6, 0, py - 40, py - 2));
    }
    for (const [arr, side] of [[railL, -1], [railR, 1]] as const) {
      if (arr.length === 0) arr.push(x + side * 4.1, ya + 0.75, za - 0.3);
      arr.push(x + side * 4.1, yb + 0.75, zb + 0.3);
    }
    lastEnd = zb;
  }
  flush();
}

/** Low ruined parapet (procedural stone) that doubles as a rail. */
export function buildParapet(c: Course, x: number, zTop: number, zBot: number, name: string) {
  // straight along -Z on its graded pad, laid in courses of at most 5 m (each stone about a metre),
  // topped a hair under the rail so a grind latches clean and a rider who meets it side-on hops it
  // or slides along it
  const n = Math.max(1, Math.ceil((zTop - zBot) / 5));
  const knots: [number, number, number][] = [];
  for (let k = 0; k <= n; k++) {
    const z = zTop + ((zBot - zTop) * k) / n;
    knots.push([x, H(c, x, z), z]);
  }
  return buildStoneLine(c, knots, name);
}

/** A drystone wall's coping above the ground it is bedded on (m): the parapet's 0.75 m of stone. */
export const DRYSTONE_H = 0.75;
/** How far a drystone course is bedded below the graded ground (m), so no daylight shows under it. */
const DRYSTONE_BED = 0.06;

/**
 * Drystone field wall along a polyline of knots [x, groundY, z] (uphill first): one straight
 * parapet stone course per chord, turned and sheared to it, so the wall kinks with the contour, and
 * one continuous rail along its coping. Each course has its own box collider (named 'parapet', so
 * the tyres can tap its top) and is bedded a few centimetres into the graded ground.
 */
export function buildStoneLine(c: Course, knots: readonly (readonly [number, number, number])[], name: string) {
  const pts: number[] = [];
  for (const [x, y, z] of knots) pts.push(x, y + DRYSTONE_H, z);
  const rail = makeRail(c.rails.length, name, pts);
  c.rails.push(rail);
  const sy = (DRYSTONE_H + DRYSTONE_BED) / 0.75;
  for (let i = 0; i < knots.length - 1; i++) {
    const [xa, ya, za] = knots[i], [xb, yb, zb] = knots[i + 1];
    const dx = xb - xa, dz = zb - za, len = Math.hypot(dx, dz);
    if (len < 0.2) continue;
    const rotY = Math.atan2(-dx, -dz);
    const shear = (yb - ya) / len; // dy per metre of local -Z
    const xc = (xa + xb) / 2, zc = (za + zb) / 2, yc = (ya + yb) / 2;
    // (courses butt end to end: overlapped, their coplanar copings would fight; a kink leaves a
    // joint a few centimetres wide on its outside, like any other)
    place(c, 'parapet', xc, yc - DRYSTONE_BED, zc, { rotY, sz: len, sy, shear });
    collider(c, { kind: 'box', x: xc, z: zc, halfX: 0.3, halfZ: len / 2, y0: yc - 0.6, y1: yc + DRYSTONE_H - 0.04, shear, rot: rotY, name: 'parapet' });
  }
  return rail;
}

/** A cairn's dressed stone: 1.4 m across, 0.85 m tall (render/objects/Fortress cairnPrims). */
export const CAIRN = { halfW: 0.7, h: 0.85 };

/**
 * A low trail cairn / boundary stone on the meadow, turned to `rotY` and bedded `bury` into the
 * ground. Its box collider (named 'cairn') is a stone to steer round, or to tap the tyres on.
 */
export function buildCairn(c: Course, x: number, z: number, rotY = 0, o: { y?: number; scale?: number; bury?: number } = {}) {
  const s = o.scale ?? 1;
  const bury = o.bury ?? 0.08;
  // the lowest ground under its footprint, so no corner ever shows daylight
  let y = o.y ?? Infinity;
  if (o.y === undefined) for (const [qx, qz] of [[0, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]]) y = Math.min(y, H(c, x + qx * CAIRN.halfW * s * 0.9, z + qz * CAIRN.halfW * s * 0.9));
  place(c, 'cairn', x, y - bury, z, { rotY, sx: s, sy: s, sz: s });
  const top = y - bury + CAIRN.h * s;
  collider(c, { kind: 'box', x, z, halfX: CAIRN.halfW * s * 0.92, halfZ: CAIRN.halfW * s * 0.92, y0: y - 0.5, y1: top, rot: rotY, name: 'cairn' });
  c.casters.push(cylCaster(x, z, CAIRN.halfW * s, y - bury, top, 8));
  return top;
}

/** Wind rings along a ballistic arc from a lip. */
export function arcRings(c: Course, x: number, z: number, y: number, speed: number, angle: number, times: number[], chain: number, startIndex = 0) {
  const vy = speed * Math.sin(angle), vz = speed * Math.cos(angle);
  times.forEach((t, i) => {
    const g = 14;
    const yy = y + vy * t - 0.5 * g * t * t + 0.95;
    c.rings.push({ x, y: yy, z: z - vz * t, r: 2.5, index: startIndex + i, chain });
  });
}
