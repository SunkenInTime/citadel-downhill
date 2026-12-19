// Volumetric wall moss: the living cover of the rampart as real 3D instanced geometry (VISUAL_BIBLE §7).
//
// Three instanced draws for the whole fortress, in both the Descent and the Endless:
//   1. bryophyte cushions: multi-lobed pillowed domes, 5-16 cm of relief, grown into the stone;
//   2. hanging moss curtains: layered, scalloped, V-section strands spilling off the cornice lip and
//      the turrets' machicolation rims, and short runoff plumes down the face, swaying in the wind;
//   3. sedge tufts: arching blades along the wall-foot seam, the cornice lip and the turret ledges.
//
// Placement is biological, not stamped. Every rampart piece is sampled once on its real masonry
// (the merged Fortress_Stone + trim geometry, so cushions sit on the very stones the player sees,
// never in a lancet or the culvert bore), and each sample is then grown or left bare per placement
// in world space: capillary wick out of the meadow, runoff under the cornice and its merlon gaps,
// the damp seam where a drum meets the curtain, the shaded flanks, all gated by sun desiccation and
// the world-space moisture provinces (MOSS_PROVINCE) that the stone shader's damp bed shares.
import {
  Group, InstancedMesh, BufferGeometry, BufferAttribute, InstancedBufferAttribute, Matrix3, Matrix4, Sphere, Vector3,
  type Material,
} from 'three/webgpu';
import type { Course } from '../../world/Course';
import { type AssetId, type Placement, WALL_X } from '../../world/types';
import { mulberry32, vnoise, hash2 } from '../../core/rng';
import { SUN_DIR } from '../../config/look';
import { QUALITY } from '../../config/quality';
import { WALL_MOSS as W, MOSS_PROVINCE } from '../../config/fortressLook';
import { makeWallMoss, type StoneCtx } from '../materials/StoneMaterial';
import { tweak } from '../../debug/tweak';
import { type BankSpec, type BankProfile, BANK_SPECS, DRAIN, TURRET, bankArgs, bankSettled } from '../../world/wallBank';

// ---------------------------------------------------------------------------------------------
// Shared field: the same moisture provinces the stone shader lays its damp bed from.

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** World-space moisture province, 0 (bare, dry stretch) .. 1 (heavily draped). Mirrors `mossProvince` in StoneMaterial. */
export function mossProvince(x: number, y: number, z: number) {
  const along = z + 0.37 * x;
  let v = 0.5;
  for (const [a, ka, ky, ph] of MOSS_PROVINCE.terms) v += a * Math.sin(along * ka + y * ky + ph);
  return smooth(MOSS_PROVINCE.contrast[0], MOSS_PROVINCE.contrast[1], v);
}

// ---------------------------------------------------------------------------------------------
// Kit facts (Blender metres -> three: x = x, y = z_up, z = -y_along). See blender/fortress/fortress_v7_geometry.py.

type Spec = BankSpec;
const SPECS = BANK_SPECS;
/** Lancet sockets per curtain variant (along, m) and their opening heights. */
const SOCKETS = [[5.37, 18.15], [3.78, 16.31], [19.28]];
const LANCET_H = [4.75, 7.7] as const;
/** Curtain: battered meadow face, cornice lip, merlon rhythm. */
const footing = (h: number) => 1.045 - 0.53 * Math.max(0, 1 - Math.max(0, h) / 4.5) ** 1.36;
const LIP = { x: 0.455, y: 12.41, trimY: [12.42, 12.69] as const, trimX: 0.47 };
const MERLON_PITCH = 24 / 28;

// ---------------------------------------------------------------------------------------------
// The sediment bank. The kit authors it as a steep mound whose crest swells by over a metre every
// few metres (build_fortress.py `talus`), which reads as a row of molehills. Real sediment piled
// against a wall settles into one continuous ramp: a crest that barely wanders, a concave slope
// steepest at the stone, easing tangentially into the meadow. `reshapeBank` re-lays the authored
// mantle onto that ramp at load (same topology, so its baked AO and UVs still apply) and carries the
// fallen stones resting on it along.


/** The authored mantle at `s`: crest height and flare (m). */
function bankAuthored(spec: Spec, s: number): BankProfile {
  const { radius, a, blend, ph } = bankArgs(spec, s);
  const swell = 0.5 * Math.sin(2 * a + ph) + 0.3 * Math.cos(3 * a - 1.1 * ph) + 0.2 * Math.sin(5 * a + 0.6);
  let h = 1.83 + blend * ((spec.variant === 1 ? 0.53 : 0.2) + 1.15 * swell);
  if (spec.variant === 2 && !radius) h = Math.max(1.32, h - 0.88 * Math.exp(-(((s - DRAIN.along) / 2.05) ** 2)));
  const flare = 2.57 + blend * (0.68 * Math.cos(2 * a + ph) + 0.27 * Math.sin(5 * a - ph));
  return { h: Math.max(1.21, Math.min(3.2, h)), w: Math.max(radius ? 1.86 : 1.81, Math.min(3.5, flare)) };
}


/** Authored mantle height `d` metres out from the stone (its piecewise section, flutter aside). */
function authoredAt(p: BankProfile, d: number) {
  const u = d / p.w;
  const D = [-0.08 / p.w, 0.12, 0.41, 0.68, 0.86, 1], Hh = [1, 0.95, 0.61, 0.25, 0.095, 0];
  if (u <= D[0]) return p.h;
  for (let i = 1; i < D.length; i++) if (u <= D[i]) return p.h * (Hh[i - 1] + ((Hh[i] - Hh[i - 1]) * (u - D[i - 1])) / (D[i] - D[i - 1]));
  return 0;
}

/** Settled ramp height `d` metres out from the stone: concave, tangent to the meadow at its toe. */
function settledAt(p: BankProfile, d: number) {
  const u = Math.max(0, d / p.w);
  return u >= 1 ? 0 : p.h * (1 - u) ** W.bank.curve;
}

/** Crest height (piece frame) of the settled bank where it meets the masonry. Moss grows from here up. */
function talusCrest(spec: Spec, s: number) { return bankSettled(spec, s).h; }

/** Where a piece-frame point sits relative to the bank: its `s` and its distance out from the stone. */
function bankCoords(spec: Spec, x: number, z: number) {
  if (spec.kind === 'bay') return { s: -z, d: 0.87 - x, ox: -1, oz: 0, r: 0 };
  const r = Math.hypot(x, z) || 1e-6;
  const T = spec.large ? TURRET.large : TURRET.small;
  return { s: Math.atan2(-z, x), d: r - T.base, ox: x / r, oz: z / r, r };
}

/**
 * Re-lay a rampart piece's soil mantle (`bank`, its Fortress_Moss primitive) onto the settled ramp,
 * and move the loose stones lying on it (masonry outside the wall face, low down) with it.
 */
export function reshapeBank(asset: AssetId, bank: BufferGeometry, masonry: BufferGeometry | null) {
  const spec = SPECS[asset];
  if (!spec) return;
  const pos = bank.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const c = bankCoords(spec, x, z);
    const A = bankAuthored(spec, c.s), N = bankSettled(spec, c.s);
    let d = c.d, ny = y;
    if (y < -0.6) {
      // the buried toe: run on out under the meadow at a gentle grade (never a step where the
      // meadow falls away from the wall), then down to the skirt
      if (d > A.w) {
        const far = y < -2;
        d = N.w + (far ? 5.5 : 2.6);
        ny = far ? -2.8 : -0.85;
      }
    } else if (d <= 0.02) {
      ny = y - A.h + N.h;
    } else {
      const u = d / A.w;
      d = u * N.w;
      ny = u >= 1 ? y : settledAt(N, d);
    }
    const dd = d - c.d;
    if (spec.kind === 'bay') pos.setXYZ(i, x - dd, ny, z);
    else pos.setXYZ(i, x + c.ox * dd, ny, z + c.oz * dd);
  }
  pos.needsUpdate = true;
  bank.computeVertexNormals();
  bank.computeBoundingSphere();
  if (!masonry) return;
  // fallen flakes resting on the bank: lifted or lowered with the ground under them
  const mp = masonry.getAttribute('position');
  for (let i = 0; i < mp.count; i++) {
    const x = mp.getX(i), y = mp.getY(i), z = mp.getZ(i);
    if (y > 3.6 || y < -0.5) continue;
    const c = bankCoords(spec, x, z);
    const T = spec.large ? TURRET.large : TURRET.small;
    const face = spec.kind === 'bay' ? 0.87 - footing(y) : T.neck + (T.base - T.neck) * (1 - Math.min(1, Math.max(0, y) / T.spring)) ** 1.4 - T.base;
    if (c.d < face + 0.12) continue; // the wall itself
    const A = bankAuthored(spec, c.s), N = bankSettled(spec, c.s);
    if (c.d > Math.max(A.w, N.w) + 0.4) continue;
    mp.setY(i, y + settledAt(N, c.d) - authoredAt(A, c.d));
  }
  mp.needsUpdate = true;
  masonry.computeBoundingSphere();
}

/**
 * A curtain bay's lancet embrasures and wallC's culvert, with a working margin (piece frame: `s`
 * metres along the bay, `h` height). Nothing grows there: not a sampled root, and not a clump lobe
 * scattered off one.
 */
function inOpening(spec: Spec, s: number, h: number) {
  if (spec.kind !== 'bay') return false;
  if ((SOCKETS[spec.variant] ?? []).some((y) => Math.abs(s - y) < 0.62 && h > LANCET_H[0] && h < LANCET_H[1])) return true;
  return spec.variant === 2 && ((Math.abs(s - DRAIN.along) < DRAIN.r + 0.5 && h < DRAIN.spring + DRAIN.r + 0.55) || (Math.abs(s - DRAIN.along) < 2.7 && h < 1.8));
}

// ---------------------------------------------------------------------------------------------
// Geometry archetypes.

interface Built { geo: BufferGeometry; tris: number }

function finish(pos: number[], nrm: number[] | null, col: number[], wind: number[], idx: number[]): Built {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(col), 4));
  g.setAttribute('_wind', new BufferAttribute(new Float32Array(wind), 1));
  g.setIndex(idx);
  if (nrm) g.setAttribute('normal', new BufferAttribute(new Float32Array(nrm), 3));
  else g.computeVertexNormals();
  g.computeBoundingSphere();
  return { geo: g, tris: idx.length / 3 };
}

/**
 * A hanging moss curtain in a unit frame: anchored along y = 0, hanging down -y to at most 1, about
 * 1 wide in x, standing out of the stone along +z (metres; the instance scales x and y only).
 * Seven strands in three depth layers, each a V-section ribbon (a raised spine between two
 * scalloped frond edges) that tapers into a ragged tip. COLOR_0 = (AO, reach, layer, 1); `_wind`
 * is the reach, 0 at the anchor and 1 at the longest tip.
 */
function drapeGeometry(): Built {
  const rnd = mulberry32(4242);
  const K = QUALITY.mobile ? 5 : 7, M = QUALITY.mobile ? 6 : 12;
  const pos: number[] = [], col: number[] = [], wind: number[] = [], idx: number[] = [];
  for (let k = 0; k < K; k++) {
    const x0 = -0.44 + (0.88 * k) / (K - 1) + (rnd() - 0.5) * 0.08;
    const centre = 1 - Math.abs(x0) * 0.9;
    const len = Math.min(1, (0.42 + 0.58 * centre) * (0.75 + rnd() * 0.35));
    const w = 0.15 + rnd() * 0.12;
    const layer = k % 3 === 1 ? 0 : k % 3 === 0 ? 1 : 2;
    const z0 = 0.012 + layer * 0.028 + rnd() * 0.012;
    const ph = rnd() * 6.28, wander = (rnd() - 0.5) * 0.12;
    const base = pos.length / 3;
    for (let m = 0; m <= M; m++) {
      const t = m / M;
      const y = -len * t;
      // scalloped frond edge, narrowing to a ragged tip
      const width = w * (1 - 0.86 * t ** 1.5) * (0.8 + 0.2 * Math.sin(t * 17 + ph)) + (m === M ? 0.004 : 0);
      const xc = x0 + wander * t * t + 0.025 * Math.sin(t * 6 + ph) * t;
      const z = z0 + 0.06 * Math.sin(Math.PI * Math.min(1, t * 1.25)) * (0.6 + 0.4 * centre);
      const spine = z + width * 0.5;
      pos.push(xc - width / 2, y, z, xc, y, spine, xc + width / 2, y, z);
      const ao = (0.22 + 0.5 * Math.min(1, t * 2.2)) * (0.55 + 0.22 * layer);
      col.push(ao * 0.8, t * len, layer / 2, 1, Math.min(1, ao * 1.25), t * len, layer / 2, 1, ao * 0.8, t * len, layer / 2, 1);
      wind.push(t * len, t * len, t * len);
    }
    for (let m = 0; m < M; m++) {
      const a = base + m * 3, b = a + 3;
      idx.push(a, b, a + 1, a + 1, b, b + 1, a + 1, b + 1, a + 2, a + 2, b + 1, b + 2);
    }
  }
  return finish(pos, null, col, wind, idx);
}

/**
 * Far hanging moss curtain (~49 tris desktop / 35 tris mobile, vs 336 / 120 near): the exact same
 * 7 (or 5) strands with identical RNG positions, lengths, widths, layers and droop curves, rendered
 * as flat 4-segment tapered ribbons instead of 12-segment V-sections (indistinguishable > 65 m).
 */
function drapeFarGeometry(): Built {
  const rnd = mulberry32(4242);
  const K = QUALITY.mobile ? 5 : 7, M = 4;
  const pos: number[] = [], col: number[] = [], wind: number[] = [], idx: number[] = [];
  for (let k = 0; k < K; k++) {
    const x0 = -0.44 + (0.88 * k) / (K - 1) + (rnd() - 0.5) * 0.08;
    const centre = 1 - Math.abs(x0) * 0.9;
    const len = Math.min(1, (0.42 + 0.58 * centre) * (0.75 + rnd() * 0.35));
    const w = 0.15 + rnd() * 0.12;
    const layer = k % 3 === 1 ? 0 : k % 3 === 0 ? 1 : 2;
    const z0 = 0.012 + layer * 0.028 + rnd() * 0.012;
    const ph = rnd() * 6.28, wander = (rnd() - 0.5) * 0.12;
    const base = pos.length / 3;
    for (let m = 0; m < M; m++) {
      const t = m / M;
      const y = -len * t;
      const width = w * 1.05 * (1 - 0.86 * t ** 1.5) * (0.8 + 0.2 * Math.sin(t * 17 + ph));
      const xc = x0 + wander * t * t + 0.025 * Math.sin(t * 6 + ph) * t;
      const z = z0 + 0.06 * Math.sin(Math.PI * Math.min(1, t * 1.25)) * (0.6 + 0.4 * centre) + width * 0.22;
      pos.push(xc - width / 2, y, z, xc + width / 2, y, z);
      const ao = Math.min(1, (0.22 + 0.5 * Math.min(1, t * 2.2)) * (0.55 + 0.22 * layer) * 0.95);
      col.push(ao, t * len, layer / 2, 1, ao, t * len, layer / 2, 1);
      wind.push(t * len, t * len);
    }
    // tapered tip vertex at t = 1
    const xcTip = x0 + wander + 0.025 * Math.sin(6 + ph);
    const zTip = z0 + 0.06 * Math.sin(Math.PI) * (0.6 + 0.4 * centre);
    pos.push(xcTip, -len, zTip);
    const aoTip = Math.min(1, 0.72 * (0.55 + 0.22 * layer) * 0.95);
    col.push(aoTip, len, layer / 2, 1);
    wind.push(len);
    for (let m = 0; m < M - 1; m++) {
      const a = base + m * 2, b = a + 2;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
    const last = base + (M - 1) * 2, tip = base + M * 2;
    idx.push(last, tip, last + 1);
  }
  return finish(pos, null, col, wind, idx);
}

/**
 * A sedge / moss-sprig tuft in a unit frame: rooted at the origin, growing up +y about 1 high.
 * Thirteen arching blades that lean out and droop under their own weight. COLOR_0 = (AO, reach,
 * 0, 1); `_wind` = reach.
 */
function tuftGeometry(): Built {
  const rnd = mulberry32(777);
  const B = QUALITY.mobile ? 8 : 13, S = QUALITY.mobile ? 2 : 4;
  const pos: number[] = [], col: number[] = [], wind: number[] = [], idx: number[] = [];
  for (let b = 0; b < B; b++) {
    const phi = (b / B) * Math.PI * 2 + (rnd() - 0.5) * 0.5;
    const tilt = 0.12 + rnd() * 0.85, droop = 0.35 + rnd() * 0.9;
    const len = 0.5 + rnd() * 0.5, w = 0.03 + rnd() * 0.035;
    const cx = Math.cos(phi), cz = Math.sin(phi);
    const side = [-cz, 0, cx];
    let px = (rnd() - 0.5) * 0.06, py = 0, pz = (rnd() - 0.5) * 0.06;
    const base = pos.length / 3;
    for (let s = 0; s <= S; s++) {
      const t = s / S;
      const half = (w * (1 - t) ** 0.8 + 0.002) / 2;
      pos.push(px - side[0] * half, py, pz - side[2] * half, px + side[0] * half, py, pz + side[2] * half);
      const ao = 0.18 + 0.82 * t;
      col.push(ao, t, 0, 1, ao, t, 0, 1);
      wind.push(t * len, t * len);
      const a = tilt + droop * t * t;
      const step = len / S;
      px += Math.sin(a) * cx * step; py += Math.cos(a) * step; pz += Math.sin(a) * cz * step;
    }
    for (let s = 0; s < S; s++) {
      const a = base + s * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  return finish(pos, null, col, wind, idx);
}

/**
 * Far sedge tuft (15 tris desktop / 12 tris mobile, vs 104 / 32 near): 5 (or 4) arched 2-segment
 * blades fanned 360° with width compensation to hold the exact tuft silhouette beyond 45 m.
 */
function tuftFarGeometry(): Built {
  const rnd = mulberry32(777);
  const B = QUALITY.mobile ? 4 : 5;
  const pos: number[] = [], col: number[] = [], wind: number[] = [], idx: number[] = [];
  for (let b = 0; b < B; b++) {
    const phi = (b / B) * Math.PI * 2 + (rnd() - 0.5) * 0.45;
    const tilt = 0.12 + rnd() * 0.85, droop = 0.35 + rnd() * 0.9;
    const len = 0.55 + rnd() * 0.45, w = (0.03 + rnd() * 0.035) * 1.65;
    const cx = Math.cos(phi), cz = Math.sin(phi);
    const side = [-cz, 0, cx];
    let px = (rnd() - 0.5) * 0.06, py = 0, pz = (rnd() - 0.5) * 0.06;
    const base = pos.length / 3;
    const step = len * 0.5;
    // root (t = 0)
    const half0 = (w + 0.002) * 0.5;
    pos.push(px - side[0] * half0, py, pz - side[2] * half0, px + side[0] * half0, py, pz + side[2] * half0);
    col.push(0.18, 0, 0, 1, 0.18, 0, 0, 1);
    wind.push(0, 0);
    // mid (t = 0.5)
    const a0 = tilt + droop * 0.03;
    px += Math.sin(a0) * cx * step; py += Math.cos(a0) * step; pz += Math.sin(a0) * cz * step;
    const half1 = (w * 0.57 + 0.002) * 0.5;
    pos.push(px - side[0] * half1, py, pz - side[2] * half1, px + side[0] * half1, py, pz + side[2] * half1);
    col.push(0.59, 0.5, 0, 1, 0.59, 0.5, 0, 1);
    wind.push(0.5 * len, 0.5 * len);
    // pointed tip (t = 1)
    const a1 = tilt + droop * 0.41;
    px += Math.sin(a1) * cx * step; py += Math.cos(a1) * step; pz += Math.sin(a1) * cz * step;
    pos.push(px, py, pz);
    col.push(1, 1, 0, 1);
    wind.push(len);
    idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3, base + 2, base + 4, base + 3);
  }
  return finish(pos, null, col, wind, idx);
}

/** Curtain and tuft in one geometry (attribute `sprigKind` 0 / 1): one draw for both, picked per instance. */
function sprigGeometry(): Built {
  const a = drapeGeometry(), b = tuftGeometry();
  const ga = a.geo, gb = b.geo;
  const na = ga.getAttribute('position').count, nb = gb.getAttribute('position').count;
  const g = new BufferGeometry();
  for (const name of ['position', 'normal', 'color', '_wind']) {
    const A = ga.getAttribute(name), B = gb.getAttribute(name);
    const arr = new Float32Array((na + nb) * A.itemSize);
    arr.set(A.array as Float32Array, 0); arr.set(B.array as Float32Array, na * A.itemSize);
    g.setAttribute(name, new BufferAttribute(arr, A.itemSize));
  }
  const kind = new Float32Array(na + nb); kind.fill(1, na);
  g.setAttribute('sprigKind', new BufferAttribute(kind, 1));
  const ia = ga.getIndex()!, ib = gb.getIndex()!;
  const idx: number[] = [];
  for (let i = 0; i < ia.count; i++) idx.push(ia.getX(i));
  for (let i = 0; i < ib.count; i++) idx.push(ib.getX(i) + na);
  g.setIndex(idx);
  g.computeBoundingSphere();
  return { geo: g, tris: a.tris };
}

// ---------------------------------------------------------------------------------------------
// Surface samples on the real masonry.

interface Samples {
  n: number;
  /** Piece-frame position and normal, xyz each. */
  p: Float32Array;
  nrm: Float32Array;
  ao: Float32Array;
  /** 1 block face, 0 mortar / bed. */
  face: Float32Array;
  /** 1: an up-facing ledge (tufts), 0: a face (cushions). */
  ledge: Uint8Array;
}

function sampleMasonry(geo: BufferGeometry, spec: Spec): Samples {
  const pos = geo.getAttribute('position'), nor = geo.getAttribute('normal'), colr = geo.getAttribute('color');
  const index = geo.getIndex();
  const triCount = index ? index.count / 3 : pos.count / 3;
  const vi = (t: number, k: number) => (index ? index.getX(t * 3 + k) : t * 3 + k);
  const T = spec.large ? TURRET.large : TURRET.small;
  const keep: number[] = [], kind: number[] = [], area: number[] = [];
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), e1 = new Vector3(), e2 = new Vector3(), cn = new Vector3();
  for (let t = 0; t < triCount; t++) {
    a.fromBufferAttribute(pos, vi(t, 0)); b.fromBufferAttribute(pos, vi(t, 1)); c.fromBufferAttribute(pos, vi(t, 2));
    e1.subVectors(b, a); e2.subVectors(c, a); cn.crossVectors(e1, e2);
    const ar = cn.length() / 2;
    if (ar < 1e-6) continue;
    cn.normalize();
    // the stored normals say which way the face looks (winding is not trusted on merged kit pieces)
    const sn = new Vector3().fromBufferAttribute(nor, vi(t, 0)).add(new Vector3().fromBufferAttribute(nor, vi(t, 1))).add(new Vector3().fromBufferAttribute(nor, vi(t, 2))).normalize();
    const cx = (a.x + b.x + c.x) / 3, cy = (a.y + b.y + c.y) / 3, cz = (a.z + b.z + c.z) / 3;
    let k = -1;
    if (spec.kind === 'bay') {
      const s = -cz;
      if (s < 0.05 || s > 23.95 || cy < -1 || cy > 14.1 || cx > 1.3) continue;
      if (inOpening(spec, s, cy)) continue;
      if (sn.x < -0.3) k = 0;
      else if (sn.y > 0.7 && cy > 11 && cx < 1.2) k = 1;
    } else {
      const r = Math.hypot(cx, cz);
      if (cy < -1 || cy > T.spring + 0.25 || r > T.base + 0.3) continue;
      const out = (sn.x * cx + sn.z * cz) / Math.max(r, 1e-3);
      if (out > 0.55 && Math.abs(sn.y) < 0.62) k = 0;
      else if (sn.y > 0.7 && cy > T.spring - 0.3 && r > T.neck - 0.25) k = 1;
    }
    if (k < 0) continue;
    keep.push(t); kind.push(k); area.push(ar);
  }
  let total = 0;
  for (const x of area) total += x;
  const n = Math.max(0, Math.round(total * W.sampleDensity * QUALITY.wallMoss.densityScale));
  const cum = new Float64Array(area.length);
  let acc = 0;
  for (let i = 0; i < area.length; i++) { acc += area[i]; cum[i] = acc; }
  const rnd = mulberry32(3301 + spec.variant * 17 + (spec.kind === 'turret' ? (spec.large ? 500 : 900) : 0));
  const out: Samples = {
    n, p: new Float32Array(n * 3), nrm: new Float32Array(n * 3), ao: new Float32Array(n), face: new Float32Array(n), ledge: new Uint8Array(n),
  };
  const na = new Vector3(), nb = new Vector3(), nc = new Vector3();
  for (let i = 0; i < n; i++) {
    const r = rnd() * total;
    let lo = 0, hi = cum.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
    const t = keep[lo];
    let u = rnd(), v = rnd();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const w0 = 1 - u - v;
    const i0 = vi(t, 0), i1 = vi(t, 1), i2 = vi(t, 2);
    a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
    na.fromBufferAttribute(nor, i0); nb.fromBufferAttribute(nor, i1); nc.fromBufferAttribute(nor, i2);
    const P = a.multiplyScalar(w0).add(b.multiplyScalar(u)).add(c.multiplyScalar(v));
    const Nn = na.multiplyScalar(w0).add(nb.multiplyScalar(u)).add(nc.multiplyScalar(v)).normalize();
    out.p.set([P.x, P.y, P.z], i * 3);
    out.nrm.set([Nn.x, Nn.y, Nn.z], i * 3);
    out.ao[i] = colr.getX(i0) * w0 + colr.getX(i1) * u + colr.getX(i2) * v;
    out.face[i] = colr.getY(i0) * w0 + colr.getY(i1) * u + colr.getY(i2) * v;
    out.ledge[i] = kind[lo];
  }
  return out;
}

/**
 * Samples over the kit's soil bank (the sediment banked against the foot): up-facing turf only.
 * `face` carries the horizontal distance from the masonry (m), so growth can hug the contact line.
 */
function sampleTurf(geo: BufferGeometry, spec: Spec): Samples {
  const pos = geo.getAttribute('position'), nor = geo.getAttribute('normal'), colr = geo.getAttribute('color');
  const index = geo.getIndex();
  const triCount = index ? index.count / 3 : pos.count / 3;
  const vi = (t: number, k: number) => (index ? index.getX(t * 3 + k) : t * 3 + k);
  const T = spec.large ? TURRET.large : TURRET.small;
  const keep: number[] = [], area: number[] = [];
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), e1 = new Vector3(), e2 = new Vector3();
  for (let t = 0; t < triCount; t++) {
    a.fromBufferAttribute(pos, vi(t, 0)); b.fromBufferAttribute(pos, vi(t, 1)); c.fromBufferAttribute(pos, vi(t, 2));
    const ny = nor.getY(vi(t, 0)) + nor.getY(vi(t, 1)) + nor.getY(vi(t, 2));
    if (ny < 0.25 * 3) continue;
    const cy = (a.y + b.y + c.y) / 3, cx = (a.x + b.x + c.x) / 3, cz = (a.z + b.z + c.z) / 3;
    if (cy < 0.05) continue;
    if (spec.kind === 'bay' && cx > 1.2) continue; // the back (cliffward) bank lies under the terrace
    if (spec.kind === 'bay' && spec.variant === 2 && Math.abs(-cz - DRAIN.along) < DRAIN.r + 0.3) continue;
    e1.subVectors(b, a); e2.subVectors(c, a);
    const ar = e1.cross(e2).length() / 2;
    if (ar < 1e-6) continue;
    keep.push(t); area.push(ar);
  }
  let total = 0;
  for (const x of area) total += x;
  const n = Math.round(total * W.turfDensity * QUALITY.wallMoss.densityScale);
  const cum = new Float64Array(area.length);
  let acc = 0;
  for (let i = 0; i < area.length; i++) { acc += area[i]; cum[i] = acc; }
  const rnd = mulberry32(8101 + spec.variant * 31 + (spec.kind === 'turret' ? (spec.large ? 300 : 700) : 0));
  const out: Samples = { n, p: new Float32Array(n * 3), nrm: new Float32Array(n * 3), ao: new Float32Array(n), face: new Float32Array(n), ledge: new Uint8Array(n) };
  for (let i = 0; i < n; i++) {
    const r = rnd() * total;
    let lo = 0, hi = cum.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < r) lo = mid + 1; else hi = mid; }
    const t = keep[lo];
    let u = rnd(), v = rnd();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const w0 = 1 - u - v;
    const i0 = vi(t, 0), i1 = vi(t, 1), i2 = vi(t, 2);
    for (let k = 0; k < 3; k++) {
      out.p[i * 3 + k] = pos.getComponent(i0, k) * w0 + pos.getComponent(i1, k) * u + pos.getComponent(i2, k) * v;
      out.nrm[i * 3 + k] = nor.getComponent(i0, k) * w0 + nor.getComponent(i1, k) * u + nor.getComponent(i2, k) * v;
    }
    out.ao[i] = colr ? colr.getX(i0) * w0 + colr.getX(i1) * u + colr.getX(i2) * v : 1;
    const px = out.p[i * 3], py = out.p[i * 3 + 1], pz = out.p[i * 3 + 2];
    out.face[i] = spec.kind === 'bay' ? Math.max(0, footing(py) - px) : Math.max(0, Math.hypot(px, pz) - (T.neck + (T.base - T.neck) * (1 - Math.min(1, py / T.spring)) ** 1.4));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------

/** Look-dev: ?debug=1&t.wallMoss=0 grows no wall moss (frame-cost A/B). */
const MOSS_ON = tweak('wallMoss', 1) > 0;

export interface MossItem { asset: AssetId; p: Placement; m: Matrix4 }

const FORMS = ['cushion', 'drape', 'tuft'] as const;
type Form = typeof FORMS[number];
/** One placement's grown cover: 16 matrix floats + 4 `mossInst` floats per instance, per form. */
/** `main`: how many leading instances to draw from afar (the rest are the clump lobes that fill colony hearts up close). */
type Grown = Record<Form, { mats: Float32Array; inst: Float32Array; main: number }>;

const SUN = new Vector3(SUN_DIR[0], SUN_DIR[1], SUN_DIR[2]);
const UP = new Vector3(0, 1, 0);
const along = (x: number, z: number) => z + 0.37 * x;

/**
 * Clean skirtless outline-fitted bryophyte cushion dome: places its rings along the exact 6-lobe
 * silhouette boundary `rb(a)` with no buried `-0.4` skirt ring (cushions are already embedded into
 * the masonry via `W.embed`), keeping 100% of the outer radius, crown height, normals and AO at
 * 6..48 tris. COLOR_0 = (crevice AO, tip height, 0, 1).
 */
function cushionOutlineLod(RINGS: number, SEGS: number, knobble = false): Built {
  const rnd = mulberry32(9127);
  const lobes = [
    [0.02, 0.04, 0.6, 1.0], [0.47, 0.2, 0.44, 0.78], [-0.43, 0.27, 0.43, 0.72],
    [0.14, -0.47, 0.42, 0.66], [-0.34, -0.38, 0.37, 0.58], [0.5, -0.3, 0.3, 0.5],
  ].map(([x, y, r, h]) => ({ x, y, r, h, ph: rnd() * 6.28 }));
  const height = (x: number, y: number) => {
    let best = 0;
    for (const l of lobes) {
      const dx = x - l.x, dy = y - l.y;
      const a = Math.atan2(dy, dx);
      const rr = l.r * (1 + 0.1 * Math.sin(7 * a + l.ph) + 0.05 * Math.sin(13 * a + 2 * l.ph));
      const q = 1 - (dx * dx + dy * dy) / (rr * rr);
      if (q > 0) best = Math.max(best, l.h * q ** 1.05);
    }
    return best;
  };
  const outlineR = (ca: number, sa: number) => {
    let rb = 1.08;
    while (rb > 0.15 && height(ca * rb, sa * rb) <= 0.015) rb -= 0.015;
    return rb;
  };
  const pos: number[] = [], col: number[] = [], wind: number[] = [], idx: number[] = [];
  const hs: number[] = [];
  const h0 = Math.max(0.02, height(0, 0));
  pos.push(0, 0, h0);
  hs.push(h0);
  wind.push(0);
  for (let i = 1; i <= RINGS; i++) {
    // Rim reaches the exact 6-lobe outline (1.0); interior ring sits across the 5 outer pillow crowns (~0.54)
    const frac = i === RINGS ? 1.0 : (i / RINGS) * 1.08;
    for (let j = 0; j < SEGS; j++) {
      const a = ((j + (i % 2) * 0.5) / SEGS) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const r = outlineR(ca, sa) * frac;
      const x = r * ca, y = r * sa;
      let h = i === RINGS
        ? (RINGS === 1 ? Math.max(0.03, height(x * 0.85, y * 0.85) * 0.35) : Math.max(0.01, height(x * 0.88, y * 0.88) * 0.14))
        : Math.max(0.05, height(x, y));
      if (knobble && i < RINGS) {
        const k = 0.06 * Math.sin(x * 23 + y * 7) * Math.sin(y * 19 - x * 5) + (rnd() - 0.5) * 0.1;
        h = Math.max(0.04, h * (1 + k));
      }
      pos.push(x, y, h);
      hs.push(h);
      wind.push(0);
    }
  }
  for (let j = 0; j < SEGS; j++) idx.push(0, 1 + j, 1 + ((j + 1) % SEGS));
  for (let i = 1; i < RINGS; i++) {
    const a0 = 1 + (i - 1) * SEGS, b0 = 1 + i * SEGS;
    for (let j = 0; j < SEGS; j++) {
      const j1 = (j + 1) % SEGS;
      if (i % 2) idx.push(a0 + j, b0 + j, b0 + j1, a0 + j, b0 + j1, a0 + j1);
      else idx.push(a0 + j, b0 + j, a0 + j1, a0 + j1, b0 + j, b0 + j1);
    }
  }
  for (let i = 0; i < hs.length; i++) {
    const h = hs[i];
    // Matched to the full cushion's mean crevice-darkened AO so all 4 LODs share identical tonal density
    const ao = Math.min(0.88, Math.max(0.08, 0.14 + 0.68 * Math.sqrt(h)));
    col.push(ao, Math.min(1, h), 0, 1);
  }
  return finish(pos, null, col, wind, idx);
}

/** Four skirtless cushion tessellation tiers: 48 tris (<24m), 21 tris (24..58m), 12 tris (58..115m), 6 tris (>115m). */
const CUSHION_LOD_DIST = QUALITY.wallMoss.lodDist;
/** Distance thresholds (m) for 2-tier drape (336 -> 49 tris) and tuft (104 -> 15 tris) LOD pools. */
const DRAPE_FAR_DIST = 65;
const TUFT_FAR_DIST = 45;
/** Per-frame chunk Z span (m) for pooled InstancedMeshes so behind-camera moss frustum-culls tightly. */
const POOL_CHUNK_Z = 80;
/** Hard cap (ms) on runtime grow() work per frame while riding. */
const GROW_BUDGET_MS = Math.min(W.growBudgetMs, QUALITY.wallMoss.growBudgetMs);
/** Samples per budget check while riding so frames never overshoot GROW_BUDGET_MS. */
const GROW_SLICE = Math.min(W.growSlice, 200);
// Measured from nearest point of the piece's bounding sphere -> every vertex is strictly beyond bumpFade[1]=48m / speck=70m!
const CUSHION_NOBUMP_MAT_DIST = 50;
const CUSHION_FAR_MAT_DIST = 72;

function cushionMatTierFor(d: number, prev: number): number {
  const h = 4;
  if (prev >= 0) {
    if (prev === 0 && d < CUSHION_NOBUMP_MAT_DIST + h) return 0;
    if (prev === 1 && d >= CUSHION_NOBUMP_MAT_DIST - h && d < CUSHION_FAR_MAT_DIST + h) return 1;
    if (prev === 2 && d >= CUSHION_FAR_MAT_DIST - h) return 2;
  }
  if (d < CUSHION_NOBUMP_MAT_DIST) return 0;
  if (d < CUSHION_FAR_MAT_DIST) return 1;
  return 2;
}

function cushionLodFor(d: number, prev: number): number {
  const h = 4; // hysteresis (m) so a bay never flaps between tiers
  if (prev >= 0) {
    if (prev === 0 && d < CUSHION_LOD_DIST[0] + h) return 0;
    if (prev === 1 && d >= CUSHION_LOD_DIST[0] - h && d < CUSHION_LOD_DIST[1] + h) return 1;
    if (prev === 2 && d >= CUSHION_LOD_DIST[1] - h && d < CUSHION_LOD_DIST[2] + h) return 2;
    if (prev === 3 && d >= CUSHION_LOD_DIST[2] - h) return 3;
  }
  if (d < CUSHION_LOD_DIST[0]) return 0;
  if (d < CUSHION_LOD_DIST[1]) return 1;
  if (d < CUSHION_LOD_DIST[2]) return 2;
  return 3;
}

/** Shallow BufferGeometry sharing vertex/index buffers of `base`, adding per-piece instanced attributes. */
function instancedView(base: BufferGeometry, inst: InstancedBufferAttribute, at?: InstancedBufferAttribute): BufferGeometry {
  const g = new BufferGeometry();
  for (const [k, a] of Object.entries(base.attributes)) g.setAttribute(k, a);
  if (base.index) g.setIndex(base.index);
  g.setAttribute('mossInst', inst);
  if (at) g.setAttribute('mossAt', at);
  g.boundingSphere = base.boundingSphere;
  return g;
}

/** Detach shared archetype buffers before disposing a view so live peers keep their GPU buffers intact. */
function disposeInstancedView(g: BufferGeometry, disposeOwned = true) {
  g.setIndex(null);
  for (const k of Object.keys(g.attributes)) {
    if (!disposeOwned || (k !== 'mossInst' && k !== 'mossAt')) g.deleteAttribute(k);
  }
  g.dispose();
}

function sphereFromMatrices(mats: Float32Array, count: number, margin: number): Sphere {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < count; i++) {
    const o = i * 16;
    const x = mats[o + 12], y = mats[o + 13], z = mats[o + 14];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const cx = (x0 + x1) * 0.5, cy = (y0 + y1) * 0.5, cz = (z0 + z1) * 0.5;
  const r = Math.hypot(x1 - cx, y1 - cy, z1 - cz) + margin;
  return new Sphere(new Vector3(cx, cy, cz), r);
}

interface PoolSlot {
  mesh: InstancedMesh;
  instAttr: InstancedBufferAttribute;
  atAttr: InstancedBufferAttribute | null;
  cap: number;
  chunkId: number;
  dirty: boolean;
  entries: Set<Entry>;
}

/**
 * Fixed-capacity Z-chunked pool of pre-allocated InstancedMeshes.
 * Eliminates per-piece draw calls for drapes, tufts and far lod3 cushions without creating
 * new GPU buffers or triggering shader/RenderObject stalls while streaming in Endless.
 */
class MossPool {
  private slots: PoolSlot[] = [];
  private byChunk = new Map<number, PoolSlot>();
  private entrySlot = new Map<Entry, PoolSlot>();

  constructor(
    private group: Group,
    private baseGeo: BufferGeometry,
    private material: Material,
    private name: string,
    private chunkZ: number,
    private initCap: number,
    slotCount: number,
    private margin: number,
    private withAt: boolean,
    private form: Form,
  ) {
    for (let i = 0; i < slotCount; i++) this.slots.push(this.makeSlot(initCap));
  }

  private makeSlot(cap: number): PoolSlot {
    const instAttr = new InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    const atAttr = this.withAt ? new InstancedBufferAttribute(new Float32Array(cap * 3), 3) : null;
    const geo = instancedView(this.baseGeo, instAttr, atAttr ?? undefined);
    const mesh = new InstancedMesh(geo, this.material, cap);
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = true;
    mesh.renderOrder = 0;
    mesh.matrixAutoUpdate = false;
    mesh.boundingSphere = new Sphere();
    mesh.name = this.name;
    this.group.add(mesh);
    return { mesh, instAttr, atAttr, cap, chunkId: NaN, dirty: false, entries: new Set() };
  }

  private growSlot(slot: PoolSlot, minCap: number) {
    const nextCap = Math.max(slot.cap * 2, minCap);
    this.group.remove(slot.mesh);
    disposeInstancedView(slot.mesh.geometry, true);
    slot.mesh.dispose();
    const fresh = this.makeSlot(nextCap);
    slot.mesh = fresh.mesh;
    slot.instAttr = fresh.instAttr;
    slot.atAttr = fresh.atAttr;
    slot.cap = nextCap;
  }

  add(e: Entry) {
    if (this.entrySlot.has(e)) return;
    const cid = Math.floor(e.p.z / this.chunkZ);
    let slot = this.byChunk.get(cid);
    if (!slot) {
      slot = this.slots.find((s) => Number.isNaN(s.chunkId));
      if (!slot) {
        slot = this.makeSlot(this.initCap);
        this.slots.push(slot);
      }
      slot.chunkId = cid;
      this.byChunk.set(cid, slot);
    }
    slot.entries.add(e);
    slot.dirty = true;
    this.entrySlot.set(e, slot);
  }

  remove(e: Entry) {
    const slot = this.entrySlot.get(e);
    if (!slot) return;
    this.entrySlot.delete(e);
    slot.entries.delete(e);
    slot.dirty = true;
  }

  flush() {
    for (const slot of this.slots) {
      if (!slot.dirty) continue;
      slot.dirty = false;
      let total = 0;
      for (const e of slot.entries) {
        if (!e.grown) continue;
        const src = e.grown[this.form];
        total += this.form === 'cushion' ? src.main : src.inst.length / 4;
      }
      if (total === 0) {
        slot.mesh.count = 0;
        slot.mesh.visible = false;
        if (!Number.isNaN(slot.chunkId)) {
          this.byChunk.delete(slot.chunkId);
          slot.chunkId = NaN;
        }
        continue;
      }
      if (total > slot.cap) this.growSlot(slot, total);
      const dstMats = slot.mesh.instanceMatrix.array as Float32Array;
      const dstInst = slot.instAttr.array as Float32Array;
      const dstAt = slot.atAttr ? (slot.atAttr.array as Float32Array) : null;
      let off = 0;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (const e of slot.entries) {
        if (!e.grown) continue;
        const src = e.grown[this.form];
        const n = this.form === 'cushion' ? src.main : src.inst.length / 4;
        if (n <= 0) continue;
        const mLen = n * 16;
        const iLen = n * 4;
        const sm = src.mats;
        dstMats.set(sm.length === mLen ? sm : sm.subarray(0, mLen), off * 16);
        dstInst.set(src.inst.length === iLen ? src.inst : src.inst.subarray(0, iLen), off * 4);
        if (dstAt) {
          let atIdx = off * 3;
          for (let i = 0; i < mLen; i += 16) {
            const x = sm[i + 12], y = sm[i + 13], z = sm[i + 14];
            dstAt[atIdx++] = x; dstAt[atIdx++] = y; dstAt[atIdx++] = z;
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (y < y0) y0 = y; if (y > y1) y1 = y;
            if (z < z0) z0 = z; if (z > z1) z1 = z;
          }
        } else {
          for (let i = 0; i < mLen; i += 16) {
            const x = sm[i + 12], y = sm[i + 13], z = sm[i + 14];
            if (x < x0) x0 = x; if (x > x1) x1 = x;
            if (y < y0) y0 = y; if (y > y1) y1 = y;
            if (z < z0) z0 = z; if (z > z1) z1 = z;
          }
        }
        off += n;
      }
      const cx = (x0 + x1) * 0.5, cy = (y0 + y1) * 0.5, cz = (z0 + z1) * 0.5;
      const r = Math.hypot(x1 - cx, y1 - cy, z1 - cz) + this.margin;
      const bs = slot.mesh.boundingSphere ?? (slot.mesh.boundingSphere = new Sphere());
      bs.center.set(cx, cy, cz);
      bs.radius = r;
      slot.mesh.count = total;
      slot.mesh.visible = true;
      slot.mesh.instanceMatrix.clearUpdateRanges();
      slot.mesh.instanceMatrix.addUpdateRange(0, total * 16);
      slot.mesh.instanceMatrix.needsUpdate = true;
      slot.instAttr.clearUpdateRanges();
      slot.instAttr.addUpdateRange(0, total * 4);
      slot.instAttr.needsUpdate = true;
      if (slot.atAttr) {
        slot.atAttr.clearUpdateRanges();
        slot.atAttr.addUpdateRange(0, total * 3);
        slot.atAttr.needsUpdate = true;
      }
    }
  }
}

export class WallMoss {
  readonly group = new Group();
  private samples = new Map<AssetId, Samples>();
  private turf = new Map<AssetId, Samples>();
  private cushionGeos: Built[];
  /** Skirtless domes for overlapping colony-heart kid sub-lobes (< 24m: 15 tris, 24..45m: 12 tris). */
  private kidGeos: Built[];
  private drapeGeo: Built;
  private drapeFarGeo: Built;
  private tuftGeo: Built;
  private tuftFarGeo: Built;
  private mats: { cushion: [Material, Material, Material]; drape: Material; drapeFar: Material; tuft: Material; tuftFar: Material };
  private drapePool: MossPool;
  private drapeFarPool: MossPool;
  private tuftPool: MossPool;
  private tuftFarPool: MossPool;
  private lod3Pool: MossPool;
  /** The rampart pieces of the current course, each grown and frustum-culled independently while in window. */
  private entries: Entry[] = [];
  private byKey = new Map<string, Entry>();
  private env: Env | null = null;
  private course: Course | null = null;
  private eye = new Vector3(NaN, NaN, NaN);
  /** The eye at the last update: a jump of more than 50 m (a new course, a posed shot) fills the window at once. */
  private lastEye = new Vector3(NaN, NaN, NaN);
  /** True when the previous frame stopped early on grow/attach budget and needs another pass. */
  private pendingWork = false;
  /** Instance counts currently grown and on the GPU (telemetry). */
  stats = { cushions: 0, drapes: 0, tufts: 0, tris: 0, ms: 0, grown: 0, live: 0, pieces: 0 };

  constructor(masonry: Partial<Record<AssetId, BufferGeometry>>, banks: Partial<Record<AssetId, BufferGeometry>>, ctx: StoneCtx) {
    this.group.name = 'WallMoss';
    this.group.matrixAutoUpdate = false;
    for (const [id, geo] of Object.entries(masonry) as [AssetId, BufferGeometry][]) {
      const spec = SPECS[id];
      if (spec && geo) this.samples.set(id, sampleMasonry(geo, spec));
    }
    for (const [id, geo] of Object.entries(banks) as [AssetId, BufferGeometry][]) {
      const spec = SPECS[id];
      if (spec && geo) this.turf.set(id, sampleTurf(geo, spec));
    }
    this.cushionGeos = [
      cushionOutlineLod(2, 16, true),                                      // 48 tris (< 24 m, skirtless 6-lobe dome)
      cushionOutlineLod(2, 7),                                             // 21 tris (24..58 m, skirtless 2-ring dome)
      cushionOutlineLod(1, 12),                                            // 12 tris (58..115 m, exact 6-lobe outline)
      cushionOutlineLod(1, 6),                                             // 6 tris (115..280 m, 6-lobe cap)
    ];
    this.kidGeos = [
      cushionOutlineLod(2, 5),                                             // 15 tris (< 24 m, skirtless 5-lobe dome)
      this.cushionGeos[2],                                                 // 12 tris (24..45 m)
    ];
    this.drapeGeo = drapeGeometry();
    this.drapeFarGeo = drapeFarGeometry();
    this.tuftGeo = tuftGeometry();
    this.tuftFarGeo = tuftFarGeometry();
    this.mats = {
      cushion: [
        makeWallMoss(ctx, 'cushion', 'near'),
        makeWallMoss(ctx, 'cushion', 'noBump'),
        makeWallMoss(ctx, 'cushion', 'far'),
      ],
      drape: makeWallMoss(ctx, 'drape', 'near'),
      drapeFar: makeWallMoss(ctx, 'drape', 'far'),
      tuft: makeWallMoss(ctx, 'tuft', 'near'),
      tuftFar: makeWallMoss(ctx, 'tuft', 'noBump'),
    };
    this.drapePool = new MossPool(this.group, this.drapeGeo.geo, this.mats.drape, 'WallMoss:drape:near', POOL_CHUNK_Z, QUALITY.wallMoss.drapeCap, 4, 1.8, false, 'drape');
    this.drapeFarPool = new MossPool(this.group, this.drapeFarGeo.geo, this.mats.drapeFar, 'WallMoss:drape:far', POOL_CHUNK_Z, QUALITY.wallMoss.drapeCap, 10, 1.8, false, 'drape');
    this.tuftPool = new MossPool(this.group, this.tuftGeo.geo, this.mats.tuft, 'WallMoss:tuft:near', POOL_CHUNK_Z, QUALITY.wallMoss.tuftCap, 4, 0.8, false, 'tuft');
    this.tuftFarPool = new MossPool(this.group, this.tuftFarGeo.geo, this.mats.tuftFar, 'WallMoss:tuft:far', POOL_CHUNK_Z, QUALITY.wallMoss.tuftCap, 8, 0.8, false, 'tuft');
    this.lod3Pool = new MossPool(this.group, this.cushionGeos[3].geo, this.mats.cushion[2], 'WallMoss:cushion:lod3', POOL_CHUNK_Z, QUALITY.wallMoss.lod3Cap, QUALITY.wallMoss.lod3Slots, 0.8, true, 'cushion');
    void sprigGeometry;
  }

  get drawables() { return this.group.children.length; }

  setEye(pos: Vector3) { this.eye.copy(pos); }

  private attachCushionMesh(e: Entry, lod: number) {
    if (e.cushionMesh || !e.grown) return;
    const cSrc = e.grown.cushion;
    const cMain = cSrc.main;
    if (cMain <= 0) return;
    const mainInst = cSrc.inst.subarray(0, cMain * 4);
    const mainMats = cSrc.mats.subarray(0, cMain * 16);
    const instAttr = new InstancedBufferAttribute(mainInst, 4);
    const atArr = new Float32Array(cMain * 3);
    for (let i = 0; i < cMain; i++) {
      atArr[i * 3] = mainMats[i * 16 + 12];
      atArr[i * 3 + 1] = mainMats[i * 16 + 13];
      atArr[i * 3 + 2] = mainMats[i * 16 + 14];
    }
    const atAttr = new InstancedBufferAttribute(atArr, 3);
    const bs = sphereFromMatrices(mainMats, cMain, 0.8);
    const dSurf = Number.isFinite(this.eye.x) ? Math.max(0, this.eye.distanceTo(bs.center) - bs.radius) : 0;
    const matTier = cushionMatTierFor(dSurf, -1);
    e.cushionGeos = this.cushionGeos.map((b) => instancedView(b.geo, instAttr, atAttr));
    const mesh = new InstancedMesh(e.cushionGeos[lod], this.mats.cushion[matTier], cMain);
    (mesh.instanceMatrix.array as Float32Array).set(mainMats);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.count = cMain;
    mesh.boundingSphere = bs;
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = 0; // FrontSide moss cushions draw BEFORE Fortress (renderOrder=1) for Early-Z wall rejection!
    mesh.name = `WallMoss:cushion:lod${lod}`;
    e.cushionMesh = mesh;
    e.matTier = matTier;
    this.group.add(mesh);
  }

  private attach(e: Entry) {
    const g = e.grown!;
    const cSrc = g.cushion;
    const cFull = cSrc.inst.length / 4;
    const cMain = cSrc.main;
    const cKids = cFull - cMain;
    const lod = cushionLodFor(e.dist, -1);
    if (cMain > 0) {
      e.lod = lod;
      e.uploadedNear = e.near;
      e.count.cushion = cMain;
      if (lod === 3) {
        e.matTier = 2;
        this.lod3Pool.add(e);
      } else {
        this.attachCushionMesh(e, lod);
      }
    }
    if (cKids > 0 && e.near) {
      this.attachKids(e, lod, e.matTier >= 0 ? e.matTier : 0);
    }
    const dN = g.drape.inst.length / 4;
    if (dN > 0) {
      e.count.drape = dN;
      e.drapeTier = e.dist < DRAPE_FAR_DIST ? 0 : 1;
      (e.drapeTier === 0 ? this.drapePool : this.drapeFarPool).add(e);
    }
    const tN = g.tuft.inst.length / 4;
    if (tN > 0 && e.dist < QUALITY.wallMoss.windowTuft) {
      e.count.tuft = tN;
      e.tuftTier = e.dist < TUFT_FAR_DIST ? 0 : 1;
      (e.tuftTier === 0 ? this.tuftPool : this.tuftFarPool).add(e);
    }
    e.live = true;
  }

  private attachKids(e: Entry, lod: number, matTier: number) {
    if (e.kidMesh || !e.grown) return;
    const cSrc = e.grown.cushion;
    const cMain = cSrc.main;
    const cKids = cSrc.inst.length / 4 - cMain;
    if (cKids <= 0) return;
    const kidInst = cSrc.inst.subarray(cMain * 4);
    const kidMats = cSrc.mats.subarray(cMain * 16);
    const instAttr = new InstancedBufferAttribute(kidInst, 4);
    const atArr = new Float32Array(cKids * 3);
    for (let i = 0; i < cKids; i++) {
      atArr[i * 3] = kidMats[i * 16 + 12];
      atArr[i * 3 + 1] = kidMats[i * 16 + 13];
      atArr[i * 3 + 2] = kidMats[i * 16 + 14];
    }
    const atAttr = new InstancedBufferAttribute(atArr, 3);
    e.kidGeos = this.kidGeos.map((b) => instancedView(b.geo, instAttr, atAttr));
    const kLod = lod === 0 ? 0 : 1;
    const mesh = new InstancedMesh(e.kidGeos[kLod], this.mats.cushion[matTier], cKids);
    (mesh.instanceMatrix.array as Float32Array).set(kidMats);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.count = cKids;
    mesh.boundingSphere = sphereFromMatrices(kidMats, cKids, 0.8);
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = 0;
    mesh.name = `WallMoss:cushion:lod${lod}`;
    e.kidMesh = mesh;
    e.kidLod = kLod;
    e.count.cushion = cMain + cKids;
    this.group.add(mesh);
  }

  private evictKids(e: Entry) {
    if (e.kidMesh) {
      this.group.remove(e.kidMesh);
      e.kidMesh.dispose();
      e.kidMesh = null;
    }
    if (e.kidGeos) {
      // Every LOD view keeps owned mossInst/mossAt so whichever LOD actually rendered releases them (Attributes.delete is idempotent)
      for (const g of e.kidGeos) disposeInstancedView(g, true);
      e.kidGeos = null;
    }
    e.kidLod = -1;
    if (e.grown) e.count.cushion = e.grown.cushion.main;
  }

  private evict(e: Entry) {
    if (!e.live) return;
    this.lod3Pool.remove(e);
    this.drapePool.remove(e);
    this.drapeFarPool.remove(e);
    this.tuftPool.remove(e);
    this.tuftFarPool.remove(e);
    e.drapeTier = -1;
    e.tuftTier = -1;
    if (e.cushionMesh) {
      this.group.remove(e.cushionMesh);
      e.cushionMesh.dispose();
      e.cushionMesh = null;
    }
    if (e.cushionGeos) {
      for (const g of e.cushionGeos) disposeInstancedView(g, true);
      e.cushionGeos = null;
    }
    if (e.kidMesh) {
      this.group.remove(e.kidMesh);
      e.kidMesh.dispose();
      e.kidMesh = null;
    }
    if (e.kidGeos) {
      for (const g of e.kidGeos) disposeInstancedView(g, true);
      e.kidGeos = null;
    }
    e.kidLod = -1;
    e.count.cushion = 0; e.count.drape = 0; e.count.tuft = 0;
    e.lod = -1;
    e.matTier = -1;
    e.live = false;
  }

  private flushPools() {
    this.drapePool.flush();
    this.drapeFarPool.flush();
    this.tuftPool.flush();
    this.tuftFarPool.flush();
    this.lod3Pool.flush();
  }

  /**
   * Per frame, from Fortress.sync (before the render). Pieces within `window` of the eye are grown
   * (nearest first, inside a per-frame time budget once the first window is filled) and attached as
   * individually frustum-culled InstancedMeshes with distance-matched cushion LOD geometry.
   */
  update(force = false) {
    if (!MOSS_ON) return;
    const env = this.env;
    if (!env || !this.entries.length) { this.flushPools(); return; }
    let e = this.eye;
    if (!Number.isFinite(e.x)) e = new Vector3(this.entries[0].p.x, 0, this.course!.start.z);
    const R = QUALITY.wallMoss.windowCushion, keep = R + W.windowKeep;
    const nearLod = QUALITY.wallMoss.nearLod;
    const tuftWin = QUALITY.wallMoss.windowTuft;
    const first = this.stats.grown === 0 || !Number.isFinite(this.lastEye.x) || this.lastEye.distanceTo(e) > 50;
    if (!first && !force && !this.pendingWork && this.lastEye.distanceToSquared(e) < 1.0) return;
    const t0 = performance.now();
    let attachedThisFrame = 0;
    const want: Entry[] = [];
    let changed = false;
    let deferred = false;
    for (const en of this.entries) {
      const d = Math.hypot(en.p.x - e.x, en.p.z - e.z);
      en.dist = d;
      const near = d < nearLod;
      if (en.live) {
        if (d > R + 30) {
          this.evict(en);
          changed = true;
        } else if (en.grown) {
          const cMain = en.grown.cushion.main;
          if (cMain > 0) {
            const lod = cushionLodFor(d, en.lod);
            if (lod !== en.lod) {
              const prevLod = en.lod;
              en.lod = lod;
              if (prevLod === 3 && lod < 3) {
                this.lod3Pool.remove(en);
                if (!en.cushionMesh) {
                  this.attachCushionMesh(en, lod);
                } else {
                  en.cushionMesh.geometry = en.cushionGeos![lod];
                  en.cushionMesh.name = `WallMoss:cushion:lod${lod}`;
                  en.cushionMesh.visible = true;
                }
              } else if (prevLod < 3 && lod === 3) {
                if (en.cushionMesh) en.cushionMesh.visible = false;
                this.lod3Pool.add(en);
                en.matTier = 2;
              } else if (en.cushionMesh && en.cushionGeos) {
                en.cushionMesh.geometry = en.cushionGeos[lod];
                en.cushionMesh.name = `WallMoss:cushion:lod${lod}`;
              }
              if (en.kidMesh && en.kidGeos) {
                const kLod = lod === 0 ? 0 : 1;
                if (kLod !== en.kidLod) {
                  en.kidLod = kLod;
                  en.kidMesh.geometry = en.kidGeos[kLod];
                }
                en.kidMesh.name = `WallMoss:cushion:lod${lod}`;
              }
              changed = true;
            }
            if (near !== en.uploadedNear && Math.abs(d - nearLod) > 8) {
              if (near) {
                if (!en.kidMesh) {
                  if (first || attachedThisFrame === 0) {
                    this.attachKids(en, en.lod, en.matTier >= 0 ? en.matTier : 0);
                    attachedThisFrame++;
                    en.uploadedNear = near;
                    const cSrc = en.grown.cushion;
                    en.count.cushion = cSrc.inst.length / 4;
                    changed = true;
                  } else {
                    deferred = true;
                  }
                } else {
                  en.kidMesh.visible = true;
                  en.uploadedNear = near;
                  const cSrc = en.grown.cushion;
                  en.count.cushion = cSrc.inst.length / 4;
                  changed = true;
                }
              } else {
                en.uploadedNear = near;
                if (en.kidMesh) en.kidMesh.visible = false;
                en.count.cushion = cMain;
                changed = true;
              }
            } else if (!near && en.kidMesh && d > nearLod + 35) {
              this.evictKids(en);
              changed = true;
            }
            if (en.lod < 3 && en.cushionMesh) {
              const bs = en.cushionMesh.boundingSphere;
              const dSurf = bs ? Math.max(0, e.distanceTo(bs.center) - bs.radius) : Math.max(0, d - 24);
              const matTier = cushionMatTierFor(dSurf, en.matTier);
              if (matTier !== en.matTier) {
                en.matTier = matTier;
                en.cushionMesh.material = this.mats.cushion[matTier];
                if (en.kidMesh) en.kidMesh.material = this.mats.cushion[matTier];
              }
            }
          }
          if (en.drapeTier >= 0) {
            const nextDrapeTier = en.drapeTier === 0 ? (d > DRAPE_FAR_DIST + 4 ? 1 : 0) : (d < DRAPE_FAR_DIST - 4 ? 0 : 1);
            if (nextDrapeTier !== en.drapeTier) {
              (en.drapeTier === 0 ? this.drapePool : this.drapeFarPool).remove(en);
              en.drapeTier = nextDrapeTier;
              (en.drapeTier === 0 ? this.drapePool : this.drapeFarPool).add(en);
              changed = true;
            }
          }
          if (en.tuftTier < 0 && d < tuftWin && en.grown.tuft.inst.length > 0) {
            en.tuftTier = d < TUFT_FAR_DIST ? 0 : 1;
            en.count.tuft = en.grown.tuft.inst.length / 4;
            (en.tuftTier === 0 ? this.tuftPool : this.tuftFarPool).add(en);
            changed = true;
          } else if (en.tuftTier >= 0 && d > tuftWin + 25) {
            (en.tuftTier === 0 ? this.tuftPool : this.tuftFarPool).remove(en);
            en.tuftTier = -1;
            en.count.tuft = 0;
            changed = true;
          } else if (en.tuftTier >= 0) {
            const nextTuftTier = en.tuftTier === 0 ? (d > TUFT_FAR_DIST + 4 ? 1 : 0) : (d < TUFT_FAR_DIST - 4 ? 0 : 1);
            if (nextTuftTier !== en.tuftTier) {
              (en.tuftTier === 0 ? this.tuftPool : this.tuftFarPool).remove(en);
              en.tuftTier = nextTuftTier;
              (en.tuftTier === 0 ? this.tuftPool : this.tuftFarPool).add(en);
              changed = true;
            }
          }
        }
      } else if (d < R) {
        en.near = near;
        want.push(en);
      }
      if (en.grown && !en.live && d > keep * 2) en.grown = null;
    }
    const jumped = this.lastEye;
    if (!want.length) {
      this.pendingWork = deferred;
      this.flushPools();
      if (changed) this.tally(0);
      jumped.copy(e);
      return;
    }
    want.sort((a, b) => a.dist - b.dist);
    let doneCount = 0;
    for (const en of want) {
      if (!first && (performance.now() - t0 >= GROW_BUDGET_MS || attachedThisFrame >= 1)) break;
      if (!en.grown) {
        en.job ??= grow(en.spec, en.S, en.B, en.item, env);
        let r = en.job.next();
        while (!r.done && (first || performance.now() - t0 < GROW_BUDGET_MS)) r = en.job.next();
        if (!r.done) break;
        en.grown = r.value;
        en.job = null;
        this.stats.grown++;
      }
      this.attach(en);
      attachedThisFrame++;
      doneCount++;
    }
    this.pendingWork = deferred || doneCount < want.length;
    this.flushPools();
    jumped.copy(e);
    this.tally(performance.now() - t0);
  }

  private tally(ms: number) {
    const s = this.stats;
    s.cushions = 0; s.drapes = 0; s.tufts = 0; s.live = 0; s.tris = 0;
    for (const en of this.entries) {
      if (!en.live || !en.grown) continue;
      s.live++;
      s.cushions += en.count.cushion;
      s.drapes += en.count.drape;
      s.tufts += en.count.tuft;
      const cTris = en.lod >= 0 ? this.cushionGeos[en.lod].tris : 0;
      const kTris = en.kidLod >= 0 ? this.kidGeos[en.kidLod].tris : 0;
      const mainN = en.grown.cushion.main;
      const kidN = en.kidMesh && en.kidMesh.visible ? en.kidMesh.count : 0;
      const dTris = en.drapeTier === 0 ? this.drapeGeo.tris : en.drapeTier === 1 ? this.drapeFarGeo.tris : 0;
      const tTris = en.tuftTier === 0 ? this.tuftGeo.tris : en.tuftTier === 1 ? this.tuftFarGeo.tris : 0;
      s.tris += mainN * cTris + kidN * kTris + en.count.drape * dTris + en.count.tuft * tTris;
    }
    s.ms = Math.max(s.ms, Math.round(ms));
    s.pieces = this.entries.length;
    (globalThis as unknown as { __wallMoss?: unknown }).__wallMoss = { ...s };
  }

  sync(course: Course, items: MossItem[]) {
    if (!MOSS_ON) return;
    if (course !== this.course) {
      for (const en of this.entries) this.evict(en);
      this.byKey.clear();
      this.course = course;
      this.lastEye.set(NaN, NaN, NaN);
    }
    // turrets by 32 m slab of z, for the wall-to-drum seam
    const slabs = new Map<number, { x: number; z: number; r: number }[]>();
    for (const it of items) {
      const s = SPECS[it.asset];
      if (s?.kind !== 'turret') continue;
      const t = { x: it.p.x, z: it.p.z, r: (s.large ? TURRET.large.base : TURRET.small.base) * Math.max(it.p.sx, it.p.sz) };
      const k0 = Math.floor(t.z / 32);
      for (const k of [k0 - 1, k0, k0 + 1]) {
        let a = slabs.get(k);
        if (!a) slabs.set(k, (a = []));
        a.push(t);
      }
    }
    this.env = {
      course,
      nearTurret: (x, z) => {
        let d = Infinity;
        for (const t of slabs.get(Math.floor(z / 32)) ?? []) d = Math.min(d, Math.hypot(x - t.x, z - t.z) - t.r);
        return d;
      },
      ground: groundSampler(course),
    };
    const next: Entry[] = [];
    const seen = new Set<string>();
    for (const it of items) {
      const spec = SPECS[it.asset];
      const S = this.samples.get(it.asset);
      if (!spec || !S || it.p.alabaster) continue;
      const p = it.p;
      const key = [it.asset, p.x.toFixed(2), p.y.toFixed(2), p.z.toFixed(2), p.rotY.toFixed(4), p.sx.toFixed(3), p.sy.toFixed(3), p.sz.toFixed(3), p.shear.toFixed(5)].join('|');
      seen.add(key);
      let en = this.byKey.get(key);
      if (!en) {
        en = {
          key, p, item: it, spec, S, B: this.turf.get(it.asset) ?? null, grown: null, job: null,
          live: false, near: false, uploadedNear: false, drapeTier: -1, tuftTier: -1, lod: -1, kidLod: -1, matTier: -1,
          cushionMesh: null, cushionGeos: null, kidMesh: null, kidGeos: null,
          count: { cushion: 0, drape: 0, tuft: 0 }, dist: 0,
        };
        this.byKey.set(key, en);
      } else en.item = it;
      next.push(en);
    }
    // pieces the course has dropped (Endless chunks behind the rider)
    for (const [k, en] of [...this.byKey]) if (!seen.has(k)) { this.evict(en); this.byKey.delete(k); }
    this.entries = next;
    this.update(true);
  }
}

interface Entry {
  key: string;
  p: Placement;
  item: MossItem;
  spec: Spec;
  S: Samples;
  B: Samples | null;
  grown: Grown | null;
  /** Growth in progress, resumed each frame inside the budget. */
  job: Generator<void, Grown, void> | null;
  live: boolean;
  /** Attached with its clump lobes (inside `nearLod`). */
  near: boolean;
  uploadedNear: boolean;
  drapeTier: number;
  tuftTier: number;
  lod: number;
  kidLod: number;
  matTier: number;
  cushionMesh: InstancedMesh | null;
  cushionGeos: BufferGeometry[] | null;
  kidMesh: InstancedMesh | null;
  kidGeos: BufferGeometry[] | null;
  count: Record<Form, number>;
  dist: number;
}

/** Growable float buffer (grow writes straight into typed arrays). */
class FBuf {
  a = new Float32Array(1024);
  n = 0;
  push4(x: number, y: number, z: number, w: number) {
    if (this.n + 4 > this.a.length) this.more();
    const a = this.a, n = this.n;
    a[n] = x; a[n + 1] = y; a[n + 2] = z; a[n + 3] = w;
    this.n += 4;
  }
  push16(m: ArrayLike<number>) {
    if (this.n + 16 > this.a.length) this.more();
    this.a.set(m as Float32Array, this.n);
    this.n += 16;
  }
  private more() { const b = new Float32Array(this.a.length * 2); b.set(this.a); this.a = b; }
  done() { return this.a.slice(0, this.n); }
}

interface Env {
  course: Course;
  nearTurret: (x: number, z: number) => number;
  ground: (x: number, z: number, yRef: number) => number;
}

function groundSampler(course: Course) {
  const cache = new Map<number, number>();
  return (x: number, z: number, yRef: number) => {
    const key = Math.round(x * 2) * 100003 + Math.round(z * 2);
    let g = cache.get(key);
    if (g === undefined) { g = course.heightAt(x, z, yRef); cache.set(key, g); }
    return g;
  };
}

/** Deterministic per-placement seed (world position, not build order: Endless chunks regrow identically). */
const seedOf = (p: Placement) => (Math.imul(Math.round(p.z * 8) | 0, 0x9e3779b1) ^ Math.imul(Math.round(p.x * 8) | 0, 0x85ebca6b) ^ 0x5bd1e995) >>> 0;

/** Ragged-edged threshold of a growth value: colony-scale and cushion-scale breakup. */
function colonyEdge(G: number, a: number, y: number) {
  const coarse = vnoise(a / W.colonyScale[0], y / W.colonyScale[1], 71);
  const fine = vnoise(a / 0.55, y / 0.45, 13);
  const e = G + (coarse - 0.5) * 0.42 + (fine - 0.5) * 0.24;
  return { e, mask: smooth(W.colonyEdge[0], W.colonyEdge[1], e) };
}

/**
 * How much higher (m) the capillary front climbs on a drum here: one or two asymmetric runs from
 * the foot up the shaded flank, several metres tall, broken by the stone between them.
 */
function climbOf(S: Samples, i: number, pl: Placement, tR: number, wet: number, Nw: Vector3) {
  // the flank the climb favours: the meadow side, swung up- or down-course per turret
  const sw = (hash2(Math.round(pl.z), 3, 271) - 0.5) * 1.3;
  const flank = smooth(0.35, 0.9, -Nw.x * Math.cos(sw) + Nw.z * Math.sin(sw));
  const arc = Math.atan2(-S.p[i * 3 + 2], S.p[i * 3]) * tR + (seedOf(pl) % 113);
  const lh = S.p[i * 3 + 1];
  const run = Math.max(smooth(0.4, 0.7, vnoise(arc / 2.6, 1.7, 53)) * 0.6, flank * (0.55 + 0.45 * smooth(0.3, 0.6, vnoise(arc / 1.3, lh / 2.5, 71))));
  // the branch: a narrow wandering stem (0.6-1 m wide) that leans as it climbs
  const stem = 1 - smooth(0.12, 0.3, Math.abs(vnoise((arc + lh * 0.35) / 1.4, 0.5, 61) - 0.5));
  // short lateral runs along the beds, breaking off the stem every course or two
  const bed = smooth(0.6, 0.85, vnoise(arc / 0.7, lh / 0.45, 67));
  return run * (2.2 + 3.5 * Math.max(wet, 0.4)) + stem * run * (5 + 3 * wet) + bed * run * 1.2;
}

/** Is the merlon gap `gid` (world-stable id) shedding water, and how far does its plume run? */
function gapRun(gid: number, wetTop: number) {
  const on = hash2(gid, 3, 911) < 0.3 + 0.55 * wetTop;
  const L = (0.8 + 4.2 * wetTop) * (0.3 + 0.7 * hash2(gid, 5, 911));
  const w = 0.2 + 0.32 * hash2(gid, 7, 911);
  return { on, L, w };
}

/**
 * Grow one rampart piece's cover. A generator so the work can be spread over frames: it yields every
 * `W.growSlice` samples and returns the finished instance arrays.
 */
function* grow(spec: Spec, S: Samples, B: Samples | null, it: MossItem, env: Env): Generator<void, Grown, void> {
  const acc: Record<Form, { mats: FBuf; inst: FBuf }> = { cushion: { mats: new FBuf(), inst: new FBuf() }, drape: { mats: new FBuf(), inst: new FBuf() }, tuft: { mats: new FBuf(), inst: new FBuf() } };
  const { course, ground } = env;
  const M = it.m, pl = it.p;
  const nm = new Matrix3().getNormalMatrix(M);
  const Minv = M.clone().invert();
  const lq = new Vector3();
  const rnd = mulberry32(seedOf(pl) ^ (spec.kind === 'turret' ? 0x2545f491 : 0));
  const T = spec.large ? TURRET.large : TURRET.small;
  const onWall = (x: number, z: number) => course.wallAt(z) && x > course.wallX(z) + 0.35;
  const mat = new Matrix4();
  const eX = new Vector3(), eY = new Vector3(), eZ = new Vector3(), eT = new Vector3();
  const kidAcc = { mats: new FBuf(), inst: new FBuf() };
  let kidMode = false;
  const put = (form: Form, at: Vector3, sx: number, sy: number, sz: number, Z: Vector3, wet: number, zone: number) => {
    mat.set(
      eX.x * sx, eY.x * sy, Z.x * sz, at.x,
      eX.y * sx, eY.y * sy, Z.y * sz, at.y,
      eX.z * sx, eY.z * sy, Z.z * sz, at.z,
      0, 0, 0, 1,
    );
    const b = form === 'cushion' && kidMode ? kidAcc : acc[form];
    b.mats.push16(mat.elements);
    b.inst.push4(rnd(), wet, Math.max(Math.abs(sx), Math.abs(sy)), zone);
  };
  /** A surface instance (cushion, curtain): geometry z along the normal `n`, y up the wall rolled by `roll`. */
  const emit = (form: Form, at: Vector3, n: Vector3, roll: number, sx: number, sy: number, sz: number, wet: number, zone: number) => {
    eY.copy(UP).addScaledVector(n, -UP.dot(n));
    if (eY.lengthSq() < 1e-4) eY.set(1, 0, 0).addScaledVector(n, -n.x);
    eY.normalize();
    eX.crossVectors(eY, n).normalize();
    if (roll) {
      const c = Math.cos(roll), s = Math.sin(roll);
      eT.copy(eX).multiplyScalar(c).addScaledVector(eY, s);
      eY.multiplyScalar(c).addScaledVector(eX, -s);
      eX.copy(eT);
    }
    put(form, at, sx, sy, sz, n, wet, zone);
  };
  /** A tuft: geometry y along the growth axis, spun about it. */
  const emitTuft = (at: Vector3, growAxis: Vector3, h: number, wet: number, zone: number) => {
    eY.copy(growAxis).normalize();
    eX.set(0, 0, 1).addScaledVector(eY, -eY.z);
    if (eX.lengthSq() < 1e-4) eX.set(1, 0, 0).addScaledVector(eY, -eY.x);
    eX.normalize();
    eZ.crossVectors(eX, eY).normalize();
    const spin = rnd() * 6.283, c = Math.cos(spin), s = Math.sin(spin);
    eT.copy(eX).multiplyScalar(c).addScaledVector(eZ, -s);
    eZ.multiplyScalar(c).addScaledVector(eX, s);
    eX.copy(eT);
    put('tuft', at, h, h * (0.8 + rnd() * 0.45), h, eZ, wet, zone);
  };

  const P = new Vector3(), Nw = new Vector3();
  const lipWorld = new Vector3();
  const tmpAt = new Vector3(), tmpTU = new Vector3(), tmpTV = new Vector3(), tmpQ = new Vector3(), tmpV = new Vector3(), tmpN = new Vector3();
  const tR = spec.kind === 'turret' ? T.base : 0;

  // ---- cushions on the sampled masonry, wherever the growth field and its ragged colony edge say so
  for (let i = 0; i < S.n; i++) {
    if (i % GROW_SLICE === GROW_SLICE - 1) yield;
    const r0 = rnd();
    const lh = S.p[i * 3 + 1];
    P.set(S.p[i * 3], lh, S.p[i * 3 + 2]).applyMatrix4(M);
    Nw.set(S.nrm[i * 3], S.nrm[i * 3 + 1], S.nrm[i * 3 + 2]).applyMatrix3(nm).normalize();
    if (spec.kind === 'turret' && onWall(P.x, P.z)) continue;
    const g = ground(P.x + Nw.x * 1.1, P.z + Nw.z * 1.1, P.y + 3);
    const crest = talusCrest(spec, spec.kind === 'bay' ? -S.p[i * 3 + 2] : Math.atan2(-S.p[i * 3 + 2], S.p[i * 3]));
    // height above whichever is higher here: the meadow, or the soil bank banked against the foot
    const hg = Math.min(P.y - g, lh - crest);
    if (hg < -0.12) continue;
    const a = along(P.x, P.z);
    // drums stand proud in the meadow's damp air: never as dry as the stretch of curtain beside them
    const wet = spec.kind === 'turret' ? Math.max(0.5, mossProvince(P.x, P.y, P.z)) : mossProvince(P.x, P.y, P.z);
    const sun = Nw.dot(SUN);
    const shade = 1 - smooth(0.06, 0.34, sun);
    const mortar = 1 - S.face[i];
    const crev = 1 - smooth(0.1, 0.6, S.ao[i]);

    if (S.ledge[i]) {
      // up-facing ledges: the cornice lip, parapet notch floors, the turret's corbel-table lip
      const { mask } = colonyEdge(0.25 + 0.55 * wet, a, P.y);
      if (r0 < W.gain.ledge * mask * (0.4 + 0.6 * shade) * 0.6) {
        const h = W.tuftH[0] + (W.tuftH[1] - W.tuftH[0]) * rnd() * 0.6;
        emitTuft(P, UP, h, wet, 1);
        if (rnd() < 0.7) {
          const r = 0.1 + rnd() * 0.18;
          tmpAt.copy(P).addScaledVector(UP, -0.012);
          emit('cushion', tmpAt, UP, rnd() * 6.28, r * (1 + rnd() * 0.7), r, 0.05 + rnd() * 0.06, wet, 1);
        }
      }
      continue;
    }

    // (2) capillary surge: a ragged front, carried higher up the vertical mortar channels
    const chan = smooth(0.58, 0.86, vnoise(a / 1.6, 3.7, 5));
    const front = 0.6 + 2 * wet + 1.1 * (vnoise(a / 2.4, 1.3, 17) - 0.5) + chan * (0.8 + 2.2 * wet) + (spec.kind === 'turret' ? climbOf(S, i, pl, tR, wet, Nw) : 0);
    const base = 1 - smooth(front - 1.2, front + 0.15, hg);
    let drip = 0, band = 0, seam = 0, flank = 0;
    let vertical = chan * smooth(0.6, 1.6, hg);
    if (spec.kind === 'bay') {
      // (3) drip plumes under the merlon gaps that shed water: broad under the lip, thinning downward
      const s = -S.p[i * 3 + 2];
      const d = LIP.y - lh;
      const k0 = Math.round(s / MERLON_PITCH);
      for (let k = k0 - 1; k <= k0 + 1; k++) {
        const gs = k * MERLON_PITCH;
        lipWorld.set(LIP.x, LIP.y, -gs).applyMatrix4(M);
        const gid = Math.round(along(lipWorld.x, lipWorld.z) / MERLON_PITCH);
        const run = gapRun(gid, mossProvince(lipWorld.x, lipWorld.y, lipWorld.z));
        if (!run.on || d < -0.25) continue;
        const half = run.w * (1 - 0.6 * smooth(0, run.L, d)) + 0.12 * (vnoise(a * 2.3, P.y * 0.8, 23) - 0.5);
        const v = (1 - smooth(half * 0.55, half, Math.abs(s - gs))) * (1 - smooth(run.L * 0.5, run.L, d));
        if (v > drip) drip = v;
      }
      vertical = Math.max(vertical, drip);
      band = smooth(10.75, 11.5, lh) * (1 - smooth(12.38, 12.6, lh)) * (0.2 + 0.8 * wet);
      seam = (1 - smooth(0.2, 1.6 + 1.8 * wet, env.nearTurret(P.x, P.z))) * (1 - smooth(4 + 5 * wet, 11, hg));
    } else {
      // the drum: streaks run down from the corbel table, mottled cover creeps over the shaded courses
      const lx = S.p[i * 3], lz = S.p[i * 3 + 2];
      const arc = Math.atan2(-lz, lx) * tR + (seedOf(pl) % 97);
      const streak = smooth(0.5, 0.76, vnoise(arc / 1.15, 0.5, 29));
      const Ls = 2.5 + 7.5 * wet;
      drip = streak * (1 - smooth(Ls * 0.45, Ls, T.spring - lh)) * (0.5 + 0.5 * shade);
      vertical = Math.max(vertical, drip);
      band = smooth(T.spring - 1.3, T.spring - 0.5, lh) * (1 - smooth(T.spring - 0.05, T.spring + 0.2, lh)) * (0.25 + 0.75 * wet);
      const dWall = course.wallAt(P.z) ? course.wallX(P.z) + 0.85 - P.x : Infinity;
      seam = (1 - smooth(0.2, 1.6 + 1.8 * wet, dWall)) * (1 - smooth(4 + 5 * wet, 12, hg));
      flank = shade * (0.3 + 0.5 * wet) * smooth(0.35, 0.8, vnoise(arc / 1.1, lh / 0.9, 31)) * (0.5 + 0.5 * mortar) * (1 - smooth(5, 10, hg));
    }
    let G = Math.max(base * (0.5 + 0.5 * wet), drip * (0.45 + 0.55 * wet), band * 0.8, seam * (0.45 + 0.55 * wet), flank);
    G *= 0.3 + 0.7 * shade;
    G += (crev * 0.06 + mortar * 0.05) * G;
    const { e, mask } = colonyEdge(G, a, P.y);
    const core0 = smooth(W.colonyEdge[0] + 0.05, W.colonyEdge[1] + 0.3, e);
    if (r0 >= mask * (0.85 + 0.15 * core0)) continue;

    // core of a colony: big pillows; its margin: small scattered ones
    const core = smooth(W.colonyEdge[0] + 0.05, W.colonyEdge[1] + 0.3, e);
    const high = smooth(3, 11, hg);
    const r = (W.cushionR[0] * (0.55 + 0.45 * core) + (W.cushionR[1] - W.cushionR[0]) * core ** 1.3 * (0.55 + 0.6 * rnd())) * (1 - 0.3 * high) * QUALITY.wallMoss.radiusScale;
    let sx = r * (0.8 + rnd() * 0.45), sy = r, roll = rnd() * 6.28;
    let ratio = 0.3 + rnd() * 0.2;
    if (core > 0.7 && rnd() < 0.35 * core) {
      // the heart of a colony: a low carpet the lobes sit on, so it reads as one mass from afar
      const c = (0.09 + 0.09 * rnd()) * (1 - 0.3 * high);
      sx = c * (1 + rnd() * 0.5); sy = c * (vertical > 0.35 ? 1.3 + rnd() * 0.5 : 0.8 + rnd() * 0.4); roll = (rnd() - 0.5) * 0.5;
      ratio = 0.08 + rnd() * 0.04;
    } else if (mortar > 0.5 && rnd() < 0.8) { sx = r * (1.8 + rnd() * 1.4); sy = r * (0.38 + rnd() * 0.18); roll = (rnd() - 0.5) * 0.1; ratio *= 0.8; }
    else if (vertical > 0.35 && hg > 0.6) { sy = r * (1.25 + rnd() * 1.1); sx = r * (0.6 + rnd() * 0.3); roll = (rnd() - 0.5) * 0.5; }
    else if (band > 0.4 && band > base) { sx = r * (1.3 + rnd() * 0.8); sy = r * (0.6 + rnd() * 0.25); roll = (rnd() - 0.5) * 0.4; }
    const relief = Math.min(W.cushionRelief[1], Math.max(W.cushionRelief[0], Math.min(sx, sy) * ratio * (0.75 + 0.5 * core) + mortar * 0.01));
    tmpAt.copy(P).addScaledVector(Nw, -W.embed * (1 - mortar * 0.8));
    const zone = drip > Math.max(base, seam) ? 1 : seam > base ? 2 : 0;
    emit('cushion', tmpAt, Nw, roll, sx, sy, relief, wet, zone);
    // the wettest hearts lie on a low, continuous mat under their lobes: no stone opens inside them
    if (core > 0.72) {
      const m = (0.16 + 0.14 * rnd()) * (1 - 0.25 * high) * (0.6 + 0.4 * core);
      const mx = m * (1 + rnd() * 0.5), my = m * (vertical > 0.35 ? 1.3 + rnd() * 0.4 : 0.8 + rnd() * 0.4);
      tmpV.copy(tmpAt).addScaledVector(Nw, -0.004);
      emit('cushion', tmpV, Nw, rnd() * 6.28, mx, my, Math.max(W.cushionRelief[0], Math.min(mx, my) * 0.09), wet, zone);
    }
    // toward a colony's heart each rooting point is a clump of overlapping lobes, so the heart reads
    // as one continuous mat (thickest in the middle) that opens into single lobes and flecks at its edge
    const kids = Math.round(core ** 1.5 * (2.8 + 3.5 * rnd()) * QUALITY.wallMoss.densityScale);
    if (kids) {
      tmpTU.copy(UP).addScaledVector(Nw, -UP.dot(Nw));
      if (tmpTU.lengthSq() < 1e-4) tmpTU.set(1, 0, 0);
      tmpTU.normalize();
      tmpTV.crossVectors(Nw, tmpTU);
      const spread = Math.max(sx, sy) * (1.3 + 0.5 * core);
      for (let k = 0; k < kids; k++) {
        const ang = rnd() * 6.283, rr = spread * Math.sqrt(rnd());
        // the clump follows its run: along the bed for joint growth, down the wall for plumes
        const ox = Math.cos(ang) * rr * (sx >= sy ? 1.4 : 0.6), oy = Math.sin(ang) * rr * (sy > sx ? 1.4 : 0.6);
        tmpQ.copy(tmpAt).addScaledVector(tmpTV, ox).addScaledVector(tmpTU, oy);
        lq.copy(tmpQ).applyMatrix4(Minv);
        if (inOpening(spec, -lq.z, lq.y)) continue;
        const kr = r * (0.63 + 0.58 * rnd());
        const kx = kr * (0.8 + rnd() * 0.5), ky = kr * (0.8 + rnd() * 0.5);
        kidMode = true;
        emit('cushion', tmpQ, Nw, rnd() * 6.28, kx, ky, Math.min(W.cushionRelief[1], Math.max(W.cushionRelief[0], Math.min(kx, ky) * (0.3 + rnd() * 0.2) * (0.7 + 0.6 * core))), wet, zone);
        kidMode = false;
      }
    }
    // sedge and fern sprigs rooted in the lushest colonies, leaning out of the stone and up
    if (rnd() < 0.12 * core && hg < 4) {
      const h = W.tuftH[0] + (W.tuftH[1] - W.tuftH[0]) * rnd();
      tmpV.copy(P).addScaledVector(Nw, relief * 0.4);
      tmpN.copy(Nw).multiplyScalar(0.75).addScaledVector(UP, 0.65);
      emitTuft(tmpV, tmpN, h, wet, 0);
    }
  }

  if (spec.kind === 'bay') {
    // ---- curtains off the cornice lip: under every gap that sheds water, and a few between
    for (let k = 1; k < 28; k++) {
      for (const off of [0, 0.5]) {
        const s = (k - off) * MERLON_PITCH + (rnd() - 0.5) * 0.16;
        if (s < 0.3 || s > 23.7) continue;
        P.set(LIP.x, LIP.y, -s).applyMatrix4(M);
        const wet = mossProvince(P.x, P.y, P.z);
        const gid = Math.round(along(P.x, P.z) / MERLON_PITCH);
        const run = off ? { on: false, L: 0, w: 0 } : gapRun(gid, wet);
        const pocket = colonyEdge(0.3 + 0.6 * wet, along(P.x, P.z), 40).mask;
        const chance = run.on ? pocket * (0.5 + 0.5 * wet) : 0.1 * pocket * wet;
        if (rnd() > chance) continue;
        Nw.set(-1, 0, 0).applyMatrix3(nm).normalize();
        const [L0, L1] = W.drapeLen.cornice;
        const len = rnd() < 0.12 + 0.2 * wet ? 0.5 + (L1 - 0.5) * rnd() : 0.2 + 0.25 * rnd();
        const wid = W.drapeWidth[0] + (W.drapeWidth[1] - W.drapeWidth[0]) * rnd() ** 1.5;
        emit('drape', P, Nw, (rnd() - 0.5) * 0.08, wid, len, 1, wet, 1);
        if (rnd() < 0.75) {
          tmpAt.set(footing(11.62) - 0.012, 11.66, -s - (rnd() - 0.5) * 0.2).applyMatrix4(M);
          const fl = rnd() < 0.15 + 0.2 * wet ? 0.45 + 0.6 * rnd() : 0.12 + 0.22 * rnd();
          emit('drape', tmpAt, Nw, (rnd() - 0.5) * 0.1, wid * (0.6 + 0.4 * rnd()), fl, 1, wet, 1);
          const fr = 0.035 + rnd() * 0.03;
          tmpV.copy(tmpAt).addScaledVector(UP, 0.03);
          emit('cushion', tmpV, Nw, rnd() * 6.28, fr * (1.4 + rnd()), fr, 0.015 + rnd() * 0.012, wet, 1);
        }
        {
          tmpAt.set(LIP.trimX - 0.01, LIP.trimY[0] + 0.05 + rnd() * 0.15, -s - (rnd() - 0.5) * wid * 0.5).applyMatrix4(M);
          const r = 0.035 + rnd() * 0.035;
          emit('cushion', tmpAt, Nw, rnd() * 6.28, r * (1.3 + rnd()), r, 0.015 + rnd() * 0.015, wet, 1);
        }
        if (rnd() < 0.3) {
          tmpAt.set(0.6, 12.24, -s - (rnd() - 0.5) * 0.25).applyMatrix4(M);
          tmpN.set(-0.84, -0.54, 0).applyMatrix3(nm).normalize();
          const r = 0.035 + rnd() * 0.035;
          emit('cushion', tmpAt, tmpN, rnd() * 6.28, r * (1.3 + rnd()), r, 0.015 + rnd() * 0.015, wet, 1);
        }
      }
    }
  } else {
    // ---- curtains pouring from the machicolation rim's lower edge, in front of the corbel arches
    const R = T.R - 0.02;
    const step = W.drapeStep / R;
    for (let th = rnd() * step; th < Math.PI * 2; th += step * (0.6 + rnd() * 0.7)) {
      const cx = Math.cos(th), cz = -Math.sin(th);
      P.set(R * cx, T.soffit - 0.01, R * cz).applyMatrix4(M);
      if (onWall(P.x, P.z)) continue;
      Nw.set(cx, 0, cz).applyMatrix3(nm).normalize();
      if (Nw.x > 0.6) continue;
      const wet = mossProvince(P.x, P.y, P.z);
      const shade = 1 - smooth(0.05, 0.4, Nw.dot(SUN));
      const { mask } = colonyEdge(0.2 + 0.7 * wet, th * T.R + (seedOf(pl) % 97), 3);
      if (rnd() > mask * mask * (0.2 + 0.5 * shade)) continue;
      const [L0, L1] = W.drapeLen.turret;
      const len = Math.min(T.soffit - T.spring + 0.3, rnd() < 0.2 * wet ? 0.5 + (L1 - 0.5) * rnd() : 0.16 + 0.24 * rnd());
      const wid = W.drapeWidth[0] + (W.drapeWidth[1] - W.drapeWidth[0]) * rnd() ** 1.5;
      emit('drape', P, Nw, (rnd() - 0.5) * 0.08, wid, len, 1, wet, 1);
      {
        tmpAt.set((T.R + 0.006) * cx, T.soffit + 0.05 + rnd() * 0.1, (T.R + 0.006) * cz).applyMatrix4(M);
        const r = 0.035 + rnd() * 0.035;
        emit('cushion', tmpAt, Nw, rnd() * 6.28, r * (1.3 + rnd()), r, 0.015 + rnd() * 0.015, wet, 1);
      }
    }
  }

  // ---- the sediment bank: grass rooted over its slope, a fringe along the stone, and the moss
  //      creeping down off the masonry onto its upper lip
  if (B) {
    for (let i = 0; i < B.n; i++) {
      if (i % GROW_SLICE === GROW_SLICE - 1) yield;
      const r0 = rnd();
      P.set(B.p[i * 3], B.p[i * 3 + 1], B.p[i * 3 + 2]).applyMatrix4(M);
      if (spec.kind === 'turret' && onWall(P.x, P.z)) continue;
      // the bank is the meadow's own ground now (world/wallBank): the crease moss sits on it
      P.y = ground(P.x, P.z, P.y + 3);
      Nw.set(B.nrm[i * 3], B.nrm[i * 3 + 1], B.nrm[i * 3 + 2]).applyMatrix3(nm).normalize();
      const wet = mossProvince(P.x, P.y, P.z);
      // the bank is grass; the wall's moss reaches only a hand's breadth onto it, in the contact crease
      const contact = 1 - smooth(0.05, 0.35, B.face[i]);
      const { mask } = colonyEdge(0.2 + 0.45 * wet + 0.2 * contact, along(P.x, P.z), P.y);
      if (contact > 0.05 && r0 < contact * mask * 0.3) {
        const r = 0.1 + rnd() * 0.18 * (0.5 + 0.5 * mask);
        tmpAt.copy(P).addScaledVector(Nw, -0.015);
        emit('cushion', tmpAt, Nw, rnd() * 6.28, r * (1 + rnd() * 0.6), r, Math.min(W.cushionRelief[1], r * 0.42), wet, 0);
        continue;
      }
    }
  }

  const res = {} as Grown;
  for (const f of FORMS) res[f] = { mats: acc[f].mats.done(), inst: acc[f].inst.done(), main: acc[f].inst.n / 4 };
  // the clump lobes go after the main ones, so a far piece uploads only its leading run
  const c = res.cushion, km = kidAcc.mats.done(), ki = kidAcc.inst.done();
  const mats = new Float32Array(c.mats.length + km.length), inst = new Float32Array(c.inst.length + ki.length);
  mats.set(c.mats); mats.set(km, c.mats.length); inst.set(c.inst); inst.set(ki, c.inst.length);
  res.cushion = { mats, inst, main: c.main };
  return res;
}
