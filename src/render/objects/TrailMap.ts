// 1024x1024 trail map, 64 m square (6 cm a texel), rider-centred (GAME_DESIGN §1.6 "Tyre trail and wake").
// RG = the direction the grass is pushed (along the track in the flattened corridor, outward from
// it on the shoulders), B = the tyre's mark (1 in a fresh corridor, SHOULDER on the grass shouldered
// aside beside it, falling linearly to 0 over MEADOW.trailRecover), A = landing disc (1.5 s).
// Readers turn B into a trench: the corridor stays flat and dark for most of the recovery, then
// closes; the shoulders are back upright a few tenths of a second after the bike has gone, so what
// stands either side of the corridor is a wall of upright sunlit grass.
//
// The texture is addressed toroidally so the window can follow the rider without copying, which
// means a reader outside the window would see the far side of it wrapped round: `window()` is the
// mask every reader multiplies in, fading the map out before its edge.
import {
  RenderTarget, UnsignedByteType, LinearFilter, RepeatWrapping, QuadMesh, MeshBasicNodeMaterial, Vector2, type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn, uniform, renderGroup, texture, uv, vec2, vec4, float, fract, max, abs, length, clamp, dot, smoothstep, select, mix, sin, pow, If,
} from 'three/tsl';
import { MEADOW } from '../../config/look';
import { vnoise2 } from '../tsl/noise';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

export const TRAIL_SIZE = 64;
/** The mark the shouldered-aside grass takes, against 1 in the corridor. */
const SHOULDER = 0.1;
/** The corridor is fully open above CLOSE[1] of the mark and has closed by CLOSE[0]. */
const CLOSE = [0.13, 0.3] as const;

export class TrailMap {
  private rts: RenderTarget[];
  private quad: QuadMesh;
  private mat: MeshBasicNodeMaterial;
  private cur = 0;
  private activeSec = 0;
  private readonly prevTex: N;
  private readonly readTex: N;
  readonly u = {
    center: uniform(new Vector2()).setGroup(renderGroup),
    prevCenter: uniform(new Vector2()).setGroup(renderGroup),
    a: uniform(new Vector2()).setGroup(renderGroup),
    b: uniform(new Vector2()).setGroup(renderGroup),
    /** 0 off the ground; otherwise how hard the tyre is working the grass (speed, carve lean). */
    on: uniform(0).setGroup(renderGroup),
    dt: uniform(0).setGroup(renderGroup),
    land: uniform(new Vector2(1e6, 1e6)).setGroup(renderGroup),
    landK: uniform(0).setGroup(renderGroup),
    landR: uniform(1.2).setGroup(renderGroup),
  };
  /** Sampler node source, swapped each ping-pong update. */
  readonly readNode: N;

  constructor(res = 512) {
    this.rts = [0, 1].map(() => {
      const rt = new RenderTarget(res, res, { type: UnsignedByteType, depthBuffer: false });
      rt.texture.magFilter = rt.texture.minFilter = LinearFilter;
      rt.texture.wrapS = rt.texture.wrapT = RepeatWrapping;
      rt.texture.generateMipmaps = false;
      return rt;
    });
    // Ping-pong directly between rts[0] and rts[1]: no redundant full-screen copy pass.
    this.prevTex = texture(this.rts[0].texture);
    this.readTex = texture(this.rts[0].texture);
    this.mat = this.makeMat();
    this.quad = new QuadMesh(this.mat);
    this.readNode = this.readTex;
  }

  private makeMat() {
    const u = this.u;
    const prevTex = this.prevTex;
    const m = new MeshBasicNodeMaterial();
    m.outputNode = Fn(() => {
      const st = uv();
      const S = float(TRAIL_SIZE);
      const w = u.center.add(fract(st.mul(S).sub(u.center).div(S).add(0.5)).sub(0.5).mul(S));
      const fresh = max(abs(w.x.sub(u.prevCenter.x)), abs(w.y.sub(u.prevCenter.y))).greaterThan(TRAIL_SIZE / 2 - 0.5);
      const old = select(fresh, vec4(0.5, 0.5, 0, 0), prevTex.sample(st));
      const decB = max(old.z.sub(u.dt.div(MEADOW.trailRecover)), 0);
      const decA = max(old.w.sub(u.dt.div(1.5)), 0);
      // distance to the wheel segment, and the way out from it
      const ab = u.b.sub(u.a);
      const t = clamp(dot(w.sub(u.a), ab).div(max(dot(ab, ab), 1e-6)), 0, 1);
      const off: N = w.sub(u.a.add(ab.mul(t)));
      const d = length(off);
      const power = clamp(u.on, 0, 1.3);
      // a hard-worked tyre parts a wider lane; the core is always a tyre and a half wide
      const reach = mix(float(MEADOW.trailShoulder * 0.55), float(MEADOW.trailShoulder), clamp(power, 0, 1));
      // the tyre presses hardest on its centre line and the mark falls away to its edges, so the
      // grass springs back from the edges inward and the crease narrows as it ages
      const core = pow(max(float(1).sub(smoothstep(0, MEADOW.trailCore, d)), 1e-5), 0.7);
      const shoulder = float(1).sub(smoothstep(MEADOW.trailCore, reach, d));
      const stamp = max(core, shoulder.mul(SHOULDER)).mul(clamp(power.mul(1.6), 0, 1));
      const abLen = length(ab);
      const along = select(abLen.greaterThan(1e-4), ab.div(max(abLen, 1e-4)), vec2(0, -1));
      const outward = off.div(max(d, 1e-4));
      const pushRaw = mix(along, outward, smoothstep(MEADOW.trailCore * 0.35, MEADOW.trailCore * 1.3, d));
      const pushLen = length(pushRaw);
      const push = select(pushLen.greaterThan(1e-4), pushRaw.div(max(pushLen, 1e-4)), along);
      // landing: a disc of grass thrown flat, radially out from the impact
      const lo: N = w.sub(u.land);
      const ld = length(lo);
      const disc = float(1).sub(smoothstep(u.landR.mul(0.45), u.landR, ld)).mul(u.landK);
      const pushLand = lo.div(max(ld, 1e-4));
      let rg: N = mix(old.xy, push.mul(0.5).add(0.5), select(stamp.greaterThan(old.z.mul(0.6)), float(1), float(0)));
      rg = mix(rg, pushLand.mul(0.5).add(0.5), select(disc.greaterThan(max(old.w, stamp).mul(0.8)).and(disc.greaterThan(0.02)), float(1), float(0)));
      return vec4(rg, max(decB, stamp), max(decA, disc));
    })();
    return m;
  }

  get texture() { return this.rts[this.cur].texture; }

  /** 1 inside the rider-centred window, fading to 0 before the toroidal wrap. */
  window = (xz: N): N => {
    const d = xz.sub(this.u.center);
    return float(1).sub(smoothstep(TRAIL_SIZE / 2 - 6.5, TRAIL_SIZE / 2 - 1.5, max(abs(d.x), abs(d.y))));
  };

  /**
   * Read the map at a world position. `push`: unit direction the grass is laid. `trench`: 1 in the
   * flattened corridor behind the tyres, holding for most of the recovery and then closing with a
   * little elastic overshoot (`phase` staggers neighbours). `part`: grass shouldered aside beside
   * the corridor as the bike passes. `landed`: the disc a landing throws flat. All zero outside the window.
   */
  sample = (xz: N, phase: N = float(0)) => {
    const s: N = this.readTex.sample(fract(xz.div(TRAIL_SIZE))).level(float(0));
    const win = this.window(xz);
    const v: N = s.z;
    const trench = float(0).toVar();
    const part = float(0).toVar();
    const pocket = float(0.5).toVar();
    const crease = float(0).toVar();
    // Skip vnoise2 (4 sin ops) and wobble sin() on the ~96% of trail-window pixels with no tyre mark!
    If(v.greaterThan(0.02), () => {
      const closing: N = smoothstep(CLOSE[0], CLOSE[1], v);
      const wobble = sin(v.mul(46).add(phase)).mul(closing).mul(float(1).sub(closing)).mul(0.5);
      const tr: N = clamp(closing.add(wobble), 0, 1).mul(win);
      trench.assign(tr);
      part.assign(smoothstep(0.02, SHOULDER * 0.8, v).mul(float(1).sub(closing)).mul(win));
      // the crease: how deep into the fresh centre line this point lies (darkest on the line itself)
      // ...broken along the path into dark pockets between runs where laid grass covers it, so the
      // line stays legible through a bend without becoming a ruled stripe
      // (soft-edged along the path: a hard cut left square-ended dark blocks in the track)
      const pk = smoothstep(0.26, 0.74, vnoise2(xz.mul(1.6).add(vec2(3.1, 7.7))));
      pocket.assign(pk);
      crease.assign(tr.mul(smoothstep(0.2, 0.6, v)).mul(mix(float(0.78), float(1), pk)));
    });
    return { push: s.xy.mul(2).sub(1) as N, trench, part, crease, pocket, landed: s.w.mul(win) as N };
  };

  update(renderer: WebGPURenderer, cx: number, cz: number, ax: number, az: number, bx: number, bz: number, power: number, dt: number) {
    const u = this.u;
    if (power > 0 || u.landK.value > 0) {
      this.activeSec = Math.max(MEADOW.trailRecover, 1.5) + 0.2;
    } else if (dt <= 0 || this.activeSec <= 0) {
      u.prevCenter.value.copy(u.center.value);
      u.center.value.set(cx, cz);
      return;
    } else {
      this.activeSec = Math.max(0, this.activeSec - dt);
    }
    u.prevCenter.value.copy(u.center.value);
    u.center.value.set(cx, cz);
    u.a.value.set(ax, az);
    u.b.value.set(bx, bz);
    u.on.value = power;
    u.dt.value = dt;
    const next = this.cur ^ 1;
    this.prevTex.value = this.rts[this.cur].texture;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rts[next]);
    this.quad.render(renderer);
    renderer.setRenderTarget(prev);
    this.cur = next;
    this.readTex.value = this.rts[this.cur].texture;
    u.landK.value = Math.max(0, u.landK.value - dt * 8);
  }

  /** Compile the trail decay/stamp WebGPU render pipeline behind the loading screen so the first roll doesn't hitch. */
  warmUp(renderer: WebGPURenderer) {
    const next = this.cur ^ 1;
    this.prevTex.value = this.rts[this.cur].texture;
    this.u.on.value = 0;
    this.u.dt.value = 0;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rts[next]);
    this.quad.render(renderer);
    renderer.setRenderTarget(prev);
    this.cur = next;
    this.readTex.value = this.rts[this.cur].texture;
  }

  /** k 0..1 from the landing's impact: harder landings throw a wider, deeper disc. */
  stampLanding(x: number, z: number, k: number) {
    this.u.land.value.set(x, z);
    this.u.landK.value = k;
    this.u.landR.value = 0.8 + 0.9 * k;
    if (k > 0) this.activeSec = Math.max(this.activeSec, 1.7);
  }
}
