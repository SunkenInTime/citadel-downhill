// Small TSL noise kit: hashes and value noise (no texture fetches).
import { Fn, float, vec2, vec3, fract, sin, dot, floor, mix, abs, min, sqrt, hash, int, uint } from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

export const hash11 = Fn(([x]: [N]) => fract(sin(x.mul(127.1)).mul(43758.5453)));
export const hash21 = Fn(([p]: [N]) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123)));

export const vnoise1 = Fn(([x]: [N]) => {
  const i: N = floor(x);
  const f: N = fract(x);
  const u = f.mul(f).mul(float(3).sub(f.mul(2)));
  return mix(hash11(i), hash11(i.add(1)), u);
});

export const vnoise2 = Fn(([p]: [N]) => {
  const i: N = floor(p);
  const f: N = fract(p);
  const u = f.mul(f).mul(float(3).sub(f.mul(2)));
  const a = hash21(i);
  const b = hash21(i.add(vec2(1, 0)));
  const c = hash21(i.add(vec2(0, 1)));
  const d = hash21(i.add(vec2(1, 1)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

/** Integer cell hashes keep fine detail decorrelated kilometres from the
 * origin, where floating-point sine hashes start resolving as a lattice. */
export const detailNoise = Fn(([p]: [N]) => {
  const i: N = floor(p), f: N = fract(p);
  const u = f.mul(f).mul(float(3).sub(f.mul(2)));
  const row = uint(65537);
  const base = uint(int(i.x)).add(uint(int(i.y)).mul(row));
  const top = base.add(row);
  return mix(mix(hash(base), hash(base.add(1)), u.x), mix(hash(top), hash(top.add(1)), u.x), u.y);
});

export const fbm2 = Fn(([p]: [N]) => {
  const a = vnoise2(p).mul(0.5);
  const b = vnoise2(p.mul(2.03).add(17.1)).mul(0.25);
  const c = vnoise2(p.mul(4.01).add(41.7)).mul(0.125);
  return a.add(b).add(c).div(0.875);
});

/** Ridged 1D noise for mountain profiles. */
export const ridge1 = Fn(([x]: [N]) => {
  const a = float(1).sub(abs(vnoise1(x).mul(2).sub(1)));
  const b = float(1).sub(abs(vnoise1(x.mul(2.1).add(5.3)).mul(2).sub(1)));
  const c = vnoise1(x.mul(4.3).add(11.7));
  return a.mul(0.55).add(b.mul(0.3)).add(c.mul(0.15));
});

/** Smooth 1D fbm (four octaves, 0..1): broad swells for painted ridge lines. */
export const fbm1 = Fn(([x]: [N]) => vnoise1(x).mul(0.5)
  .add(vnoise1(x.mul(2.07).add(3.1)).mul(0.26))
  .add(vnoise1(x.mul(4.31).add(9.7)).mul(0.14))
  .add(vnoise1(x.mul(8.9).add(1.3)).mul(0.1)));

/** Two cheap octaves of 2D value noise (0..1). */
export const fbm2lo = Fn(([p]: [N]) => vnoise2(p).mul(0.65).add(vnoise2(p.mul(2.13).add(23.7)).mul(0.35)));

export const hash22 = Fn(([p]: [N]) => {
  const q = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(q).mul(43758.5453));
});

/**
 * Cellular (Worley) noise: returns vec3(F1, F2 - F1, cellHash).
 * F2 - F1 is ~0 on cell borders: the "creeping edge" that moss and lichen follow.
 */
export const cell2 = Fn(([p]: [N]) => {
  const i: N = floor(p);
  const f: N = fract(p);
  const d1: N = float(8).toVar();
  const d2: N = float(8).toVar();
  const id: N = float(0).toVar();
  for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
    const g = vec2(x, y);
    const o = hash22(i.add(g));
    const r: N = g.add(o).sub(f);
    const d: N = dot(r, r);
    const nearer = d.lessThan(d1);
    d2.assign(nearer.select(d1, min(d2, d)));
    // o.x IS hash21(i + g) (identical dot + sin + fract) — avoids 9 extra sin() ops per cell2 call
    id.assign(nearer.select(o.x, id));
    d1.assign(min(d1, d));
  }
  return vec3(sqrt(d1), sqrt(d2).sub(sqrt(d1)), id);
});

/** Interleaved gradient noise: cheap blue-ish noise for grain and dither. */
export const ign = Fn(([p]: [N]) => fract(float(52.9829189).mul(fract(dot(p, vec2(0.06711056, 0.00583715))))));
