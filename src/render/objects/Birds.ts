// Alpine swallows, one instanced mesh, three kinds of flight:
//  - fly-bys: a flock of 6-12 bursts off the battlements, a turret, a gate arch or the meadow as the
//    rider comes up on it, swoops across the line a couple of seconds ahead of the bike and sweeps
//    away up into the sky on the far side (reference 0:03, white birds crossing the dark wall);
//  - thermals: loose flocks wheeling 35-90 m overhead above the embankment and the meadow;
//  - the flocks the renderer hands in (setFlocks): round the Mega-Arch's towers and over updrafts.
// Every bird follows a smooth path in time (Hermite arcs, slow circles), fades in and out by
// opacity rather than popping, and is never drawn smaller than a few pixels: a sub-pixel triangle
// flickers on and off as it flaps, which read in play as bright specks jumping about the sky.
import {
  BufferGeometry, Float32BufferAttribute, InstancedBufferAttribute, InstancedMesh, MeshBasicNodeMaterial, DoubleSide, Vector3,
} from 'three/webgpu';
import { Fn, positionLocal, float, vec3, mix, attribute, normalWorld, faceDirection, dot, normalize, smoothstep, min, positionWorld, select, normalLocal } from 'three/tsl';
import { col } from '../tsl/palette';
import { QUALITY } from '../../config/quality';
import { sunDirNode } from '../tsl/sunVisibility';
import { applyWorldAerial } from '../tsl/aerial';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

export interface BirdFlock { x: number; y: number; z: number; r: number; count: number; scale: number; dy: number }

/** A roost: where the birds sit, which way is clear air (unit xz), how many, and how big. */
export interface Roost { x: number; y: number; z: number; outX: number; outZ: number; count: number; scale: number }

/** Roosts are asked for by index along the valley (one every ROOST_STEP metres of -Z); null where nothing roosts. */
export type RoostSource = (k: number) => Roost | null;
export const ROOST_STEP = 46;

/** A perch on a kit piece (a gate arch, a big turret): its top, in world space. */
export interface Perch { x: number; y: number; z: number; kind: 'gate' | 'turret' }

/** Ground height under a point, for flight heights above the meadow. */
export type GroundFn = (x: number, z: number) => number;

const LOOK = {
  /** Sunlit upper wing, its shaded side, the cool cobalt-lilac underwing and its sky-lit paler tips (pale enough to stay white against the sky). */
  upperLit: 0xfff6e6,
  upperShade: 0xd3d7f6,
  under: 0xbcc5f4,
  underTip: 0xe2e6fc,
  /** Aerial weight: how far a distant bird goes to the sky colour behind it. */
  aerial: 0.22,
  /** Never drawn smaller than this half-span (px at 1080p, 60 deg): smaller flickers as it flaps. */
  minPx: 2.6,
  pxAngle: 0.00107,
};

const FLY = {
  /** Fly-by flight: seconds until the flock crosses the line, and from there out of sight. */
  cross: [1.6, 2.2] as const,
  away: 3.6,
  /**
   * How far ahead of the bike (m) the flock crosses the line, and how high above the grass: close
   * and high enough to sweep across the sky in the top of the frame, not over the meadow at eye
   * height where a white bird against the grass reads as a fleck.
   */
  ahead: [10, 18] as const,
  height: [7, 12] as const,
  /** No two fly-bys launch closer together than this (s). */
  cooldown: 3.4,
  /** Share of wall roosts / turret perches / open-meadow slots that hold a flock. */
  roostShare: 0.42,
  turretShare: 0.6,
  meadowShare: 0.5,
  meadowStep: 210,
  /** Distance from the rider at which a fly-by bird has faded out (m). */
  far: [170, 240] as const,
};

const THERMAL = {
  step: 160,
  share: 0.85,
  /**
   * Above the ground under the thermal. The valley falls away ahead, so this reads as 35-90 m over
   * the rider by the time they pass beneath (the flock wheels up and out of the top of the frame).
   */
  height: [25, 55] as const,
  radius: [14, 30] as const,
  count: [6, 10] as const,
  /** Big soaring birds (kites, choughs, gulls): at 150-400 m a swallow would be a dot. */
  scale: [1.15, 1.55] as const,
  /** In view from this far ahead (m), faded in over the last stretch; gone this far behind. */
  far: [380, 500] as const,
  behind: 200,
};

const frac = (v: number) => v - Math.floor(v);
const rnd = (seed: number) => frac(Math.sin(seed * 12.9898 + 78.233) * 43758.5453);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, v: number) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

/** One flock's flight, frozen at take-off: a Hermite arc launch -> crossing -> away, in world space. */
interface Flight {
  e: number;
  L: Vector3; vL: Vector3; C: Vector3; vC: Vector3; E: Vector3; vE: Vector3;
  tc: number; T2: number;
  count: number; scale: number; seed: number;
}

type V3 = { x: number; y: number; z: number };

function hermite(p0: V3, v0: V3, p1: V3, v1: V3, T: number, u: number, out: Vector3) {
  const u2 = u * u, u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
  out.set(
    h00 * p0.x + h10 * T * v0.x + h01 * p1.x + h11 * T * v1.x,
    h00 * p0.y + h10 * T * v0.y + h01 * p1.y + h11 * T * v1.y,
    h00 * p0.z + h10 * T * v0.z + h01 * p1.z + h11 * T * v1.z,
  );
  return out;
}

/**
 * A swept-wing alpine bird, half-span 1, nose to -Z: broad arm, tapering swept hand, short notched
 * tail and a slim keel (never vanishes edge-on). Broad enough to stay a bird when foreshortened: a
 * thin scythe wing seen along its length read as a needle.
 */
function swallowGeometry() {
  const pos: number[] = [], part: number[] = [];
  // part: x = span (0 body .. 1 tip), y = 1 on wing surfaces, z = 1 on the keel
  const tri = (a: number[], b: number[], c: number[], wing = 1, keel = 0) => {
    // wind every surface so its front face looks up (+Y): the upper side is the front face
    const ux = b[0] - a[0], uz = b[2] - a[2], vx = c[0] - a[0], vz = c[2] - a[2];
    const ny = uz * vx - ux * vz;
    const pts = keel || ny >= 0 ? [a, b, c] : [a, c, b];
    for (const p of pts) { pos.push(p[0], p[1], p[2]); part.push(Math.min(1, Math.abs(p[0])), wing, keel); }
  };
  for (const sx of [1, -1]) {
    const P = (x: number, y: number, z: number) => [x * sx, y, z];
    // body half: a short spindle
    tri(P(0, 0, -0.34), P(0.08, 0, -0.1), P(0, 0, 0.3), 0);
    tri(P(0.08, 0, -0.1), P(0.06, 0, 0.24), P(0, 0, 0.3), 0);
    // short notched tail fan
    tri(P(0, 0, 0.26), P(0.06, 0, 0.24), P(0.15, 0, 0.5), 0);
    tri(P(0, 0, 0.26), P(0.15, 0, 0.5), P(0.04, 0, 0.42), 0);
    // inner wing, root to wrist: broad, a gull's arm
    tri(P(0.07, 0, -0.17), P(0.46, 0, -0.2), P(0.48, 0, 0.17));
    tri(P(0.07, 0, -0.17), P(0.48, 0, 0.17), P(0.07, 0, 0.24));
    // the hand: tapering back to a swept point
    tri(P(0.46, 0, -0.2), P(0.76, 0, -0.1), P(0.74, 0, 0.16));
    tri(P(0.46, 0, -0.2), P(0.74, 0, 0.16), P(0.48, 0, 0.17));
    tri(P(0.76, 0, -0.1), P(1, 0, 0.14), P(0.74, 0, 0.16));
  }
  // keel and crest: a little height to the body so a bird seen edge-on is still a stroke, not nothing
  tri([0, 0, -0.34], [0, -0.09, -0.02], [0, 0, 0.3], 0, 1);
  tri([0, 0, -0.3], [0, 0.06, -0.08], [0, 0, 0.16], 0, 1);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('part', new Float32BufferAttribute(part, 3));
  return g;
}

interface BirdSite {
  key: number;
  kind: 0 | 1 | 2 | 3;
  x: number;
  y: number;
  z: number;
  count: number;
  scale: number;
  share: number;
}

const SITE_KIND = (key: number) => ((key % 4) + 4) % 4;
const PERCH_X_BIAS = 131072;
const PERCH_Z_STRIDE = 134217728;
const PERCH_Z_BIAS = 67108864;

export class Birds {
  readonly mesh: InstancedMesh;
  private inst: InstancedBufferAttribute;
  private flocks: BirdFlock[] = [];
  private roosts: RoostSource | null = null;
  private ground: GroundFn | null = null;
  private perches: (() => readonly Perch[]) | null = null;
  /** Site key (packed integer) -> its flight (or null: the rider came past and nothing was there / it was skipped). */
  private flights = new Map<number, Flight | null>();
  private thermals = new Map<number, { x: number; y: number; z: number; r: number; count: number; scale: number } | null>();
  private clock = 0;
  private lastLaunch = -1e9;
  private bellT = 1e9;
  private bellPending = false;
  private bells = 0;
  private near = new Vector3();
  /** The eye the birds were last drawn for (the size floor is in pixels, so it is measured from there). */
  private eye = new Vector3(0, 0, 0);
  private hasEye = false;
  private tmp = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];

  constructor(max = 120) {
    const g = swallowGeometry();
    // per instance: wing elevation (+ up), opacity, scale (the flap is applied in metres)
    this.inst = new InstancedBufferAttribute(new Float32Array(max * 3), 3);
    g.setAttribute('bird', this.inst);
    const m = new MeshBasicNodeMaterial();
    m.side = DoubleSide;
    // Opaque, faded by MSAA coverage. A blended bird left a half-mixed position in the gbuffer and the
    // speed blur read it as something a few metres off the lens: a long streak across the sky.
    m.alphaToCoverage = QUALITY.msaa > 1;
    if (QUALITY.msaa <= 1) m.alphaTest = 0.25;
    const bird: N = attribute('bird', 'vec3');
    const part: N = attribute('part', 'vec3');
    // three applies the instance matrix to positionLocal and normalLocal before positionNode runs,
    // so the flap is done in the bird's own frame: a lift along its (instanced, unit) up axis, times
    // its scale. (Displacing positionLocal's own x/y here would bend the bird in world space.)
    m.positionNode = Fn(() => {
      const s: N = part.x, w: N = bird.x;
      // the wing hinges at the shoulder and again at the wrist. Gliding it holds the gull's M (arm
      // raised, hand dropped), the silhouette that reads as a bird from any side; beating, the hand
      // sweeps through a wider arc than the arm
      const arm = s.min(0.46).mul(w.mul(0.9).add(0.32));
      const hand = s.sub(0.46).max(0).mul(w.mul(1.5).sub(0.42));
      const lift = arm.add(hand).mul(part.y).mul(bird.z);
      return (positionLocal as N).add(normalize(normalLocal).mul(lift));
    })();
    m.colorNode = Fn(() => {
      const up = normalize(normalWorld);
      const sun = smoothstep(-0.15, 0.55, dot(up, sunDirNode));
      // the front face is the upper side (see swallowGeometry); the keel counts as upper
      const top = faceDirection.greaterThan(0).or(part.z.greaterThan(0.5));
      const upper: N = mix(col(LOOK.upperShade), col(LOOK.upperLit), sun.mul(0.75).add(0.25));
      const under: N = mix(col(LOOK.under), col(LOOK.underTip), min(part.x.mul(1.2), 1));
      const c: N = select(top, upper, under);
      return applyWorldAerial(c, positionWorld, float(LOOK.aerial));
    })();
    m.opacityNode = bird.y;
    this.mesh = new InstancedMesh(g, m, max);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.count = 0;
    this.mesh.name = 'birds';
  }

  setFlocks(f: BirdFlock[]) { this.flocks = f; }

  setRoosts(src: RoostSource | null) { this.roosts = src; this.flights.clear(); this.thermals.clear(); }

  /** Ground height lookup for fly-by and thermal heights (falls back to the rider's height and the mean grade). */
  setGround(fn: GroundFn | null) { this.ground = fn; this.thermals.clear(); }

  /** Kit perches (gate arches, big turrets), read lazily: the list may grow and shrink as Endless streams. */
  setPerches(fn: (() => readonly Perch[]) | null) { this.perches = fn; }

  /** A new run: every roost is sitting again. */
  private uploadAccum = 1;
  reset() { this.flights.clear(); this.thermals.clear(); this.lastLaunch = -1e9; this.bellT = 1e9; this.bellPending = false; this.uploadAccum = 1; }

  /** The bike bell: the flocks overhead lift and widen, and the next roost ahead takes off at once. */
  bell() { this.bellT = 0; this.bellPending = true; }

  /** @param speed the rider's speed (m/s): a still frame poses each flock as far into its flight as the rider's approach implies. */
  update(t: number, dt: number, near: Vector3, speed = 0, eye?: Vector3) {
    this.clock += dt;
    this.bellT += dt;
    this.near.copy(near);
    if (eye) { this.eye.copy(eye); this.hasEye = true; }
    // Throttle distant soaring bird matrix uploads to 60 Hz during live riding (cuts writeBuffer IPC 3-4x at 180-240 FPS)
    if (dt > 0 && !this.bellPending) {
      this.uploadAccum += dt;
      if (this.uploadAccum < 1 / 60) return;
      const stepDt = this.uploadAccum;
      this.uploadAccum = 0;
      dt = stepDt;
    } else {
      this.uploadAccum = 0;
    }
    const cap = this.inst.count;
    let i = 0;
    i = this.circlers(i, cap, t);
    i = this.thermalFlocks(i, cap, t, near);
    i = this.flyBys(i, cap, dt, near, speed);
    this.mesh.count = i;
    this.mesh.visible = i > 0;
    if (i > 0) {
      this.mesh.instanceMatrix.clearUpdateRanges();
      this.mesh.instanceMatrix.addUpdateRange(0, i * 16);
      this.mesh.instanceMatrix.needsUpdate = true;
      this.inst.clearUpdateRanges();
      this.inst.addUpdateRange(0, i * 3);
      this.inst.needsUpdate = true;
    }
  }

  // ---------------------------------------------------------------------------------------------

  private groundAt(x: number, z: number) {
    if (this.ground) return this.ground(x, z);
    return this.near.y + 0.085 * (z - this.near.z);
  }

  /** Write one bird: `p` its position, `v` its velocity, `turn` its yaw rate (rad/s). */
  private put(i: number, p: V3, v: V3, turn: number, scale: number, wing: number, fade: number) {
    const e = this.hasEye ? this.eye : this.near;
    const dx = p.x - e.x, dy = p.y - e.y, dz = p.z - e.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const minS = dist * (LOOK.pxAngle * LOOK.minPx);
    const s = scale > minS ? scale : minS;
    const hs = Math.sqrt(v.x * v.x + v.z * v.z);
    // Exact YXZ Euler rotation * uniform scale s + translation (matches Object3D.rotation.set(rx, ry, rz, 'YXZ'))
    const rx = Math.atan2(v.y, hs > 1e-3 ? hs : 1e-3) * 0.8;
    const ry = Math.atan2(-v.x, -v.z);
    const rzRaw = turn * 0.3;
    const rz = rzRaw < -0.6 ? -0.6 : rzRaw > 0.6 ? 0.6 : rzRaw;
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const cz = Math.cos(rz), sz = Math.sin(rz);
    const out = this.mesh.instanceMatrix.array as Float32Array;
    const o = i * 16;
    out[o] = (cy * cz + sy * sx * sz) * s;
    out[o + 1] = (cx * sz) * s;
    out[o + 2] = (-sy * cz + cy * sx * sz) * s;
    out[o + 3] = 0;
    out[o + 4] = (-cy * sz + sy * sx * cz) * s;
    out[o + 5] = (cx * cz) * s;
    out[o + 6] = (sy * sz + cy * sx * cz) * s;
    out[o + 7] = 0;
    out[o + 8] = (sy * cx) * s;
    out[o + 9] = (-sx) * s;
    out[o + 10] = (cy * cx) * s;
    out[o + 11] = 0;
    out[o + 12] = p.x;
    out[o + 13] = p.y;
    out[o + 14] = p.z;
    out[o + 15] = 1;
    const ia = this.inst.array as Float32Array;
    const io = i * 3;
    ia[io] = wing; ia[io + 1] = fade; ia[io + 2] = s;
  }

  /**
   * Wing elevation for a bird: beats of `amp` at `hz`, gliding between bursts with the wings held
   * in a shallow V. `flapShare` is how much of the time it beats (0 a pure soarer).
   */
  private wing(t: number, seed: number, hz: number, amp: number, flapShare: number) {
    const burst = smooth(1 - flapShare - 0.15, 1 - flapShare + 0.15, 0.5 + 0.5 * Math.sin(t * (0.55 + 0.3 * rnd(seed + 9)) + seed * 5));
    const beat = Math.sin(t * hz * Math.PI * 2 + seed * 11);
    return 0.12 + burst * (beat * amp - 0.06);
  }

  /** The renderer's flocks: wheeling round the Citadel's towers and up every updraft. */
  private circlers(i: number, cap: number, t: number) {
    const bell = this.bellT < 30 ? smooth(0, 1.4, this.bellT) * Math.exp(-Math.max(0, this.bellT - 1.4) * 0.35) : 0;
    const [p, v] = this.tmp;
    for (let fi = 0; fi < this.flocks.length; fi++) {
      const f = this.flocks[fi];
      const near = Math.max(0, 1 - Math.hypot(f.x - this.near.x, f.z - this.near.z) / 140);
      const lift = bell * near;
      for (let k = 0; k < f.count && i < cap; k++) {
        const seed = fi * 31.7 + k * 7.13;
        const dir = rnd(seed + 2) < 0.5 ? 1 : -1;
        const rr = f.r * (0.5 + 0.5 * rnd(seed + 3)) * (1 + 0.6 * lift);
        const w = dir * (0.11 + 0.08 * rnd(seed + 4)) * (14 / Math.max(rr, 10)) ** 0.5;
        const a = t * w + seed * 3.7;
        // the circle breathes and drifts so the flock never turns as one rigid wheel
        const r = rr * (1 + 0.14 * Math.sin(t * 0.13 + seed));
        const h = f.y + (rnd(seed + 5) - 0.5) * f.dy * 1.6 + Math.sin(t * 0.31 + seed) * f.dy * 0.35 + lift * f.dy * 1.5;
        p.set(f.x + Math.cos(a) * r, h, f.z + Math.sin(a) * r);
        // tangent: d/dt of the circle (radius and height change slowly, ignored)
        v.set(-Math.sin(a) * r * w, Math.cos(t * 0.31 + seed) * f.dy * 0.35 * 0.31, Math.cos(a) * r * w);
        const big = f.scale > 2;
        const wing = this.wing(t, seed, big ? 1.6 : 3.2, big ? 0.3 : 0.4, big ? 0.25 : 0.35 + 0.3 * lift);
        this.put(i++, p, v, -w, f.scale * (0.85 + 0.3 * rnd(seed + 6)), wing, 1);
      }
    }
    return i;
  }

  /** Loose flocks wheeling high over the embankment and the open meadow, a few hundred metres apart. */
  private thermalFlocks(i: number, cap: number, t: number, near: Vector3) {
    const [p, v] = this.tmp;
    const k0 = Math.floor((-near.z - THERMAL.behind) / THERMAL.step), k1 = Math.ceil((-near.z + THERMAL.far[1]) / THERMAL.step);
    for (const k of this.thermals.keys()) if (k < k0 - 2 || k > k1 + 2) this.thermals.delete(k);
    for (let k = k0; k <= k1 && i < cap; k++) {
      let th = this.thermals.get(k);
      if (th === undefined) {
        const h = rnd(k * 3.17 + 0.5);
        if (h > THERMAL.share) th = null;
        else {
          const h2 = rnd(k * 5.31 + 1.1), h3 = rnd(k * 7.77 + 2.2), h4 = rnd(k * 1.93 + 3.3);
          const z = -k * THERMAL.step - 40 - h2 * 90;
          // most over the sunlit embankment against the dark cliff, the rest out over the meadow
          const x = h3 < 0.55 ? 34 + h4 * 24 : near.x - 25 - h4 * 55;
          const y = this.groundAt(x, z) + THERMAL.height[0] + (THERMAL.height[1] - THERMAL.height[0]) * h2;
          th = {
            x, y, z, r: THERMAL.radius[0] + (THERMAL.radius[1] - THERMAL.radius[0]) * h4,
            count: Math.round(THERMAL.count[0] + (THERMAL.count[1] - THERMAL.count[0]) * h3),
            scale: THERMAL.scale[0] + (THERMAL.scale[1] - THERMAL.scale[0]) * h,
          };
        }
        this.thermals.set(k, th);
      }
      if (!th) continue;
      const dist = Math.hypot(th.x - near.x, th.z - near.z);
      const fade = 1 - smooth(THERMAL.far[0], THERMAL.far[1], dist);
      if (fade <= 0.001) continue;
      for (let b = 0; b < th.count && i < cap; b++) {
        const seed = k * 13.1 + b * 4.7;
        const dir = k % 2 ? 1 : -1; // a thermal's birds all circle the same way
        const rr = th.r * (0.45 + 0.55 * rnd(seed));
        const w = dir * (0.32 + 0.1 * rnd(seed + 1)) * Math.sqrt(20 / rr);
        const a = t * w + rnd(seed + 2) * 6.283;
        const climb = Math.sin(t * 0.09 + seed) * 6 + (rnd(seed + 3) - 0.5) * 14;
        // the thermal leans downwind and the flock strings out along it
        p.set(th.x + Math.cos(a) * rr + climb * 0.4, th.y + climb, th.z + Math.sin(a) * rr);
        v.set(-Math.sin(a) * rr * w, Math.cos(t * 0.09 + seed) * 0.54, Math.cos(a) * rr * w);
        this.put(i++, p, v, -w, th.scale * (0.85 + 0.3 * rnd(seed + 4)), this.wing(t, seed, 3.4, 0.36, 0.22), fade);
      }
    }
    return i;
  }

  /** Candidate take-off sites ahead of the rider: packed key, launch point, how big a flock, how likely. */
  private sites(near: Vector3, reach: number): number {
    let n = 0;
    const buf = this.siteBuf;
    const pushSite = (key: number, kind: 0 | 1 | 2 | 3, x: number, y: number, z: number, count: number, scale: number, share: number) => {
      let s = buf[n];
      if (!s) {
        s = { key, kind, x, y, z, count, scale, share };
        buf[n] = s;
      } else {
        s.key = key; s.kind = kind; s.x = x; s.y = y; s.z = z; s.count = count; s.scale = scale; s.share = share;
      }
      n++;
    };
    const src = this.roosts;
    const zFar = near.z - reach, zNear = near.z - 8;
    if (src) {
      const k0 = Math.floor((-zNear) / ROOST_STEP) - 1, k1 = Math.ceil((-zFar) / ROOST_STEP) + 1;
      for (let k = k0; k <= k1; k++) {
        const r = src(k);
        if (!r || r.z > zNear || r.z < zFar) continue;
        pushSite(k * 4, 0, r.x + r.outX * 1.2, r.y + 0.6, r.z + r.outZ * 1.2, Math.max(6, Math.min(12, r.count)), 0.72, FLY.roostShare);
      }
    }
    const per = this.perches?.();
    if (per) {
      for (let pi = 0; pi < per.length; pi++) {
        const p = per[pi];
        if (p.z > zNear || p.z < zFar) continue;
        const key = ((Math.round(p.x) + PERCH_X_BIAS) * PERCH_Z_STRIDE + (Math.round(p.z) + PERCH_Z_BIAS)) * 4 + 3;
        pushSite(key, 3, p.x, p.y + 0.5, p.z, p.kind === 'gate' ? 11 : 8, 0.72, p.kind === 'gate' ? 1 : FLY.turretShare);
      }
    }
    // open meadow: where nothing stands, a flock gets up out of the long grass beside the line
    const m0 = Math.floor((-zNear) / FLY.meadowStep), m1 = Math.ceil((-zFar) / FLY.meadowStep);
    for (let k = m0; k <= m1; k++) {
      const z = -k * FLY.meadowStep - 37;
      if (z > zNear || z < zFar) continue;
      if (src && src(Math.round((-z - 11) / ROOST_STEP))) continue;
      const side = rnd(k * 2.9) < 0.5 ? -1 : 1;
      const x = near.x + side * (16 + 10 * rnd(k * 4.1));
      pushSite(k * 4 + 1, 1, x, this.groundAt(x, z) + 0.3, z, 7 + Math.round(4 * rnd(k * 6.3)), 0.68, FLY.meadowShare);
    }
    return n;
  }
  private siteBuf: BirdSite[] = [];

  /** Freeze a flock's flight from launch `L` across the line ahead of a rider at `near` doing `speed`. */
  private launch(key: number, L: V3, count: number, scale: number, near: Vector3, speed: number, e = 0) {
    const kind = SITE_KIND(key);
    const seed = rnd((kind + 2) * 7.1 + L.z * 0.137 + L.x * 0.71) * 1000;
    const h1 = rnd(seed + 1), h2 = rnd(seed + 2), h3 = rnd(seed + 3);
    const v = Math.max(speed, 8);
    const tc = FLY.cross[0] + (FLY.cross[1] - FLY.cross[0]) * h1;
    let side = Math.sign(near.x - L.x);
    if (Math.abs(near.x - L.x) < 7) side = h3 < 0.5 ? -1 : 1;
    const cz = near.z - v * tc - (FLY.ahead[0] + (FLY.ahead[1] - FLY.ahead[0]) * h2);
    const cx = near.x + side * (1.5 + 3 * h3);
    const C = new Vector3(cx, this.groundAt(cx, cz) + FLY.height[0] + (FLY.height[1] - FLY.height[0]) * h1, cz);
    const ex = cx + side * (42 + 22 * h2), ez = cz - 46 - v * 1.1;
    const E = new Vector3(ex, Math.max(C.y, this.groundAt(ex, ez)) + 26 + 14 * h3, ez);
    const Lv = new Vector3(L.x, L.y, L.z);
    const T2 = FLY.away;
    // out off the stone and up, then the long swoop across; through the crossing at a steady clip
    const toC = C.clone().sub(Lv).divideScalar(tc);
    const vL = new Vector3(side * 7, 7.5, -2).add(toC.clone().multiplyScalar(0.35));
    const vC = E.clone().sub(Lv).divideScalar(tc + T2).multiplyScalar(1.15);
    vC.y = Math.max(vC.y, 1.5);
    const vE = E.clone().sub(C).divideScalar(T2).multiplyScalar(1.1);
    const f: Flight = { e, L: Lv, vL, C, vC, E, vE, tc, T2, count, scale, seed };
    this.flights.set(key, f);
    this.lastLaunch = this.clock;
    return f;
  }

  private flyBys(i: number, cap: number, dt: number, near: Vector3, speed: number) {
    const v = Math.max(speed, 8);
    const posed = dt <= 0;
    // a flock takes off when the rider is this far short of it: it crosses the line `ahead` m
    // in front of the bike `cross` seconds later
    const trig = v * (FLY.cross[0] + FLY.cross[1]) * 0.5 + (FLY.ahead[0] + FLY.ahead[1]) * 0.5 + 6;
    const nSites = this.sites(near, trig + 60);
    const sites = this.siteBuf;
    let bestBell: BirdSite | null = null;
    for (let si = 0; si < nSites; si++) {
      const s = sites[si];
      if (this.flights.has(s.key)) continue;
      const ahead = near.z - s.z;
      if (this.bellPending && ahead > 14 && ahead < trig + 15 && (!bestBell || ahead < near.z - bestBell.z)) bestBell = s;
      if (ahead > trig) continue;
      // first seen already inside the trigger range (a teleport, a respawn): let it be
      const tag = s.kind === 0 ? 114 : s.kind === 1 ? 109 : 112;
      const lucky = rnd(s.z * 1.913 + tag * 0.37) < s.share;
      const ready = posed || this.clock - this.lastLaunch > FLY.cooldown;
      if (!lucky || !ready || ahead < trig - 30) { this.flights.set(s.key, null); continue; }
      this.launch(s.key, s, s.count, s.scale, near, speed, posed ? FLY.cross[0] * 0.8 : 0);
    }
    if (this.bellPending) {
      this.bellPending = false;
      if (bestBell) this.launch(bestBell.key, bestBell, Math.max(10, bestBell.count), bestBell.scale, near, speed);
      else {
        const side = rnd(this.bells * 3.3) < 0.5 ? -1 : 1;
        const z = near.z - v * 1.4 - 24, x = near.x + side * 18;
        this.launch(this.bells * 4 + 2, { x, y: this.groundAt(x, z) + 0.3, z }, 10, 0.7, near, speed);
      }
      this.bells++;
    }
    // fly every flock in the air; forget sites well behind
    const [p, vel, q, r] = this.tmp;
    for (const [key, f] of this.flights) {
      if (!f) { if (near.z - this.siteZ(key, near) < -260) this.flights.delete(key); continue; }
      f.e += dt;
      const end = f.tc + f.T2 + 0.6;
      // a flown site stays marked (null) until it is well behind, so a rider who stops short of it
      // never sees the same roost take off twice
      if (f.e > end + 1) { if (SITE_KIND(key) === 2) this.flights.delete(key); else this.flights.set(key, null); continue; }
      for (let b = 0; b < f.count && i < cap; b++) {
        const sd = f.seed + b * 7.37;
        const delay = b * 0.045 + rnd(sd) * 0.2;
        const tb = f.e - delay;
        if (tb <= 0) continue;
        // velocity over the next two short steps: heading, and how fast the heading turns (bank)
        this.flightAt(f, tb, sd, p);
        this.flightAt(f, tb + 0.05, sd, q);
        this.flightAt(f, tb + 0.1, sd, r);
        vel.copy(q).sub(p).divideScalar(0.05);
        let dy = Math.atan2(-(r.x - q.x), -(r.z - q.z)) - Math.atan2(-vel.x, -vel.z);
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        const turn = dy / 0.05;
        const fadeIn = smooth(0, 0.4, tb);
        const fadeOut = 1 - smooth(end - 1.6, end, tb);
        const fadeFar = 1 - smooth(FLY.far[0], FLY.far[1], Math.hypot(p.x - near.x, p.z - near.z));
        // hard beats off the stone, then the swoop on half-closed wings, beating again to climb away
        const launchBeat = 1 - smooth(0.6, 1.4, tb);
        const climb = smooth(f.tc - 0.2, f.tc + 0.6, tb);
        const amp = 0.4 + 0.18 * launchBeat;
        const hz = 4.2 + 1.6 * launchBeat + 0.6 * rnd(sd + 1);
        const glide = launchBeat * 0.9 + climb * 0.55 + 0.25;
        this.put(i++, p, vel, turn, f.scale * (0.85 + 0.3 * rnd(sd + 2)), this.wing(tb + f.seed, sd, hz, amp, Math.min(1, glide)), fadeIn * fadeOut * fadeFar);
      }
    }
    return i;
  }

  private siteZ(key: number, near: Vector3) {
    const kind = SITE_KIND(key);
    if (kind === 0) return -(key / 4) * ROOST_STEP - 11;
    if (kind === 1) return -((key - 1) / 4) * FLY.meadowStep - 37;
    if (kind === 3) return (((key - 3) / 4) % PERCH_Z_STRIDE) - PERCH_Z_BIAS;
    return near.z;
  }

  /** Bird `sd` of flight `f`, `tb` seconds after its own take-off: the flock's arc plus its place in the flock. */
  private flightAt(f: Flight, tb: number, sd: number, out: Vector3) {
    if (tb < f.tc) hermite(f.L, f.vL, f.C, f.vC, f.tc, tb / f.tc, out);
    else if (tb < f.tc + f.T2) hermite(f.C, f.vC, f.E, f.vE, f.T2, (tb - f.tc) / f.T2, out);
    else out.copy(f.E).addScaledVector(f.vE, tb - f.tc - f.T2);
    // the flock opens out from a knot on the stone into a loose stream; each bird weaves a little
    const spread = 0.8 + Math.min(tb, f.tc) * 2.2 + Math.max(0, tb - f.tc) * 2.4;
    const ox = rnd(sd + 3) - 0.5, oy = rnd(sd + 4) - 0.5, oz = rnd(sd + 5) - 0.5;
    out.x += ox * spread * 1.4 + Math.sin(tb * 1.1 + sd) * 0.35;
    out.y += oy * spread * 0.7 + Math.sin(tb * 2.3 + sd * 1.3) * 0.35;
    out.z += oz * spread * 1.8;
    return out;
  }
}
