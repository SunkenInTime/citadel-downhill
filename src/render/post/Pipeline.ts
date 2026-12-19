// Post chain (GAME_DESIGN §1.9): single-sample scene pass with a lightweight 8-bit turf mask MRT
// and hardware D32F reversed-Z depth (16 B/px total vs 96 B/px 4x MSAA + 3 MRTs — stays on-chip on
// Apple Silicon TBDR and saves ~6x framebuffer bandwidth on iGPUs), two-pass velocity speed blur
// (config/giLook.ts MOTION_BLUR), screen-space GTAO + one-bounce indirect light with depth-derived
// facet normals (config/giLook.ts GI), selective bloom, sRGB display transform + soft knee, FXAA
// (when msaa <= 1), and 1.2% grain + +/-1 LSB triangular dither.
import { RenderPipeline, Matrix4, Vector2, Vector3, Color, UnsignedByteType, type WebGPURenderer, type Scene, type Camera, type PerspectiveCamera } from 'three/webgpu';
import {
  Fn, pass, mrt, output, vec4, vec3, vec2, float, uniform, screenUV, screenCoordinate, max, min, exp,
  select, smoothstep, length, clamp, mix, sRGBTransferOETF, Loop, luminance, ivec2, floor, cross, dot, acos,
  cos, sin, abs, If, rtt, mod, step, sqrt, saturate, floatBitsToUint, uint,
} from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { POST, AERIAL } from '../../config/look';
import { GI, MOTION_BLUR } from '../../config/giLook';
import { QUALITY } from '../../config/quality';
import { tweak } from '../../debug/tweak';
import { aerialUniforms } from '../tsl/aerial';
import { ign } from '../tsl/noise';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

/** Reversed-Z D32F sky threshold: background writes no depth, leaving cleared 0.0. */
const SKY_DEPTH = 1e-6;
/** Bit-level IEEE-754 check for NaN or +/-Inf (all 8 exponent bits set); compilers cannot fold it away on Metal/D3D. */
const isNonFinite = (x: N): N => (floatBitsToUint(x) as N).bitAnd(uint(0x7f800000)).equal(uint(0x7f800000));
const safeFloat = (x: N, lo: number, hi: number, fallback = lo): N => select(isNonFinite(x), float(fallback), clamp(x, lo, hi));
const safeVec3 = (v: N, hi = 16): N => {
  const bad = isNonFinite(v.x).or(isNonFinite(v.y)).or(isNonFinite(v.z));
  return select(bad, vec3(0, 0, 0), clamp(v, vec3(0, 0, 0), vec3(hi, hi, hi)));
};

export class Pipeline {
  readonly rp: RenderPipeline;
  readonly u = {
    prevVP: uniform(new Matrix4()),
    /** Written by GameView from POST.blurSpeedLo/Hi; unused since the blur reads the speed off `prevVP` (updateBlur). */
    strength: uniform(0),
    riderUV: uniform(new Vector2(0.5, 0.7)),
    aspect: uniform(16 / 9),
    frame: uniform(0),
    bloomOn: uniform(1),
  };
  /** Speed blur, set each frame in render() from the reprojection matrix and the camera. */
  private mb = {
    /** Streak length as a multiple of the reprojected displacement: turf, and stone at the frame's corners. */
    gain: uniform(0),
    peri: uniform(0),
    /** Frame heights per metre at the rider's distance, and that distance (m). */
    riderScale: uniform(0.1),
    riderDist: uniform(5),
    /** Shortest streak worth drawing, in frame heights. */
    minFrac: uniform(0.001),
  };
  /** Per-frame camera basis, projection params, and pixel footprint for depth reconstruction + AO/GI. */
  private gu = {
    res: uniform(new Vector2(1, 1)),
    halfRes: uniform(new Vector2(1, 1)),
    camRight: uniform(new Vector3(1, 0, 0)),
    camUp: uniform(new Vector3(0, 1, 0)),
    camFwd: uniform(new Vector3(0, 0, -1)),
    camNear: uniform(0.1),
    fMinusN: uniform(10000),
    nf: uniform(1000),
    tanX: uniform(0.8),
    tanY: uniform(0.46),
    /** Scene camera height (world y), for the haze transmittance; a post quad's cameraPosition is its own. */
    camY: uniform(0),
    /** Precomputed exp(-(camY - h0) / hazeHs) so giComposite skips 2M exp() calls per frame. */
    hazeEc: uniform(1),
    /** Full-resolution pixel's angular size (radians) at the centre of the view. */
    pxAngle: uniform(0.001),
  };
  readonly scenePass: N;
  private readonly giOn: boolean;
  private readonly mbOn: boolean;
  private readonly renderer: WebGPURenderer;
  private readonly camera: Camera;
  private readonly size = new Vector2();
  /**
   * Look-dev only (`?debug=1&t.giTiming=1`): GPU timestamp queries round every render pass, the
   * per-frame total and per-pass times (ms) collected on window.__giTiming, so the effect's cost
   * can be read as a GPU-time delta against `t.gi=0` even while another process shares the GPU.
   */
  private readonly timing = tweak('giTiming', 0) > 0.5;
  private readonly onGpuTime?: (renderMs: number, computeMs: number) => void;
  private trackTimestamps = false;
  private resolving = false;

  constructor(renderer: WebGPURenderer, scene: Scene, camera: Camera, opts?: { trackGpu?: boolean; onGpuTime?: (renderMs: number, computeMs: number) => void }) {
    const u = this.u;
    this.renderer = renderer;
    this.camera = camera;
    this.onGpuTime = opts?.onGpuTime;
    this.giOn = QUALITY.gi > 0.5;
    this.mbOn = QUALITY.motionBlur > 0.5;
    const scenePass = pass(scene, camera, { samples: QUALITY.msaa });
    let depthTex: N = null;
    let maskTex: N = null;
    if (QUALITY.useMrt) {
      // Lightweight 8-bit turf mask (r = 1 on turf, 0 on solid non-turf). Sky is identified directly
      // from reversed-Z D32F depth <= SKY_DEPTH, and camera-relative world position + facet normals
      // are reconstructed at full 32-bit float precision from hardware depth (no RGBA16F gbuf or nrm MRT).
      const sceneMrt = mrt({ output, mask: vec4(0, 0, 0, 1) });
      sceneMrt.setBlendMode('mask', sceneMrt.getBlendMode('output'));
      scenePass.setMRT(sceneMrt);
    }
    this.scenePass = scenePass;
    const colorTex = scenePass.getTextureNode('output');
    if (QUALITY.useMrt) {
      depthTex = scenePass.getTextureNode('depth');
      maskTex = scenePass.getTextureNode('mask');
      scenePass.getTexture('mask').type = UnsignedByteType;
    }

    const blurred = this.mbOn ? this.speedBlur(colorTex, depthTex, maskTex) : colorTex;

    let lit: N = blurred;
    if (this.giOn) {
      // one full-resolution texture feeds both the bloom and the display pass, so the blur and the
      // AO/GI composite run once per pixel instead of once for each reader
      lit = rtt(this.giComposite(blurred, colorTex, depthTex, maskTex));
    }

    const bloomPass = bloom(lit, POST.bloomStrength, POST.bloomRadius, POST.bloomThreshold);
    // Bit-level finite firewall before Bloom's 5-mip Gaussian pyramid: on Metal/Safari a single NaN/+Inf
    // pixel in RGBA16F would otherwise bloom across ~700 px into a blinding screen-filling white glow.
    bloomPass.highPassFn = Fn(({ input, threshold, smoothWidth }: { input: N; threshold: N; smoothWidth: N }) => {
      const safeIn: N = safeVec3(input.rgb, 8);
      const v: N = luminance(safeIn);
      const alpha: N = smoothstep(threshold, threshold.add(smoothWidth), v);
      return vec4(safeIn.mul(alpha), 1);
    });
    const litRGB: N = (this.giOn || !this.mbOn) ? lit.sample(screenUV).rgb : (lit as N).rgb;
    const hdr = safeVec3(litRGB, 16).add(safeVec3((bloomPass as N).rgb, 8).mul(u.bloomOn));

    const srgbKnee = Fn(() => {
      const c: N = max(hdr, vec3(0, 0, 0));
      const s: N = (sRGBTransferOETF(vec4(c, 1)) as N).rgb.toVar();
      // soft knee: identity below 0.90, 0.90 + 0.10*tanh((s-0.90)/0.10) above
      const x = s.sub(POST.kneeStart).div(1 - POST.kneeStart).max(0);
      const e = exp(x.mul(-2));
      const th = float(1).sub(e).div(float(1).add(e));
      const knee = th.mul(1 - POST.kneeStart).add(POST.kneeStart);
      const outc = select(s.greaterThan(vec3(POST.kneeStart, POST.kneeStart, POST.kneeStart)), knee, s);
      return vec4(clamp(outc as N, 0, 1) as N, 1);
    })();

    // When running single-sample (msaa <= 1), run FXAA on clean noise-free sRGB before grain + dither.
    const useFxaa = QUALITY.msaa <= 1 && tweak('fxaa', 1) > 0.5;
    const baseOut: N = useFxaa
      ? (fxaa((rtt as N)(srgbKnee, null, null, { type: UnsignedByteType })) as N).rgb
      : srgbKnee.rgb;

    const display = Fn(() => {
      const fc = screenCoordinate.xy;
      const g = ign(fc.add(vec2(u.frame.mul(5.588238), u.frame.mul(3.7)))).sub(0.5).mul(POST.grain * 2);
      const d1 = ign(fc.add(vec2(17.3, 41.1)).add(u.frame.mul(1.618)));
      const d2 = ign(fc.add(vec2(91.7, 7.9)).sub(u.frame.mul(2.414)));
      const dither = d1.add(d2).sub(1).div(255);
      return vec4((clamp((baseOut as N).add(g).add(dither), 0, 1) as N), 1);
    })();

    this.rp = new RenderPipeline(renderer);
    this.rp.outputColorTransform = false;
    this.rp.outputNode = display;
    this.startTiming(Boolean(opts?.trackGpu));
  }

  /** Reconstruct exact 32-bit camera-relative world position from integer pixel `ip` and reversed-Z D32F depth `d`. */
  private relPosAt(ip: N, d: N): N {
    const gu = this.gu;
    const uv: N = vec2(ip).add(0.5).div(gu.res);
    const ndcX: N = uv.x.mul(2).sub(1);
    const ndcY: N = float(1).sub(uv.y.mul(2));
    const distZ: N = gu.nf.div(max(gu.camNear.add(gu.fMinusN.mul(d)), 1e-4));
    return gu.camFwd.add(gu.camRight.mul(ndcX.mul(gu.tanX))).add(gu.camUp.mul(ndcY.mul(gu.tanY))).mul(distZ);
  }

  /** Clamp normalized UV to valid integer full-res pixel coordinate for non-filterable textureLoad on depth/mask. */
  private uvToIP(uv: N): N {
    const gu = this.gu;
    return ivec2(clamp(floor(uv.mul(gu.res)), vec2(0, 0), gu.res.sub(1)));
  }

  /**
   * Speed blur. A pixel's streak is its own screen velocity (its camera-relative world position
   * reconstructed from D32F depth and reprojected into `prevVP`) scaled by what it is:
   *  - turf streaks in full, except round the rider, whose keep is measured in metres at the rider's
   *    distance so it shrinks and grows with them;
   *  - anything else solid (wall, gates, cliff) takes a share toward the corners of the frame only;
   *  - the sky (depth <= SKY_DEPTH), and whatever is too far to move (the Citadel), stay sharp.
   */
  private speedBlur(colorTex: N, depthTex: N, maskTex: N): N {
    const u = this.u, mb = this.mb;
    const P = (k: string, v: number) => tweak('mb_' + k, v);
    if (tweak('mb', MOTION_BLUR.enabled) < 0.5) return colorTex.sample(screenUV);
    const TAPS = Math.max(2, Math.round(P('taps', MOTION_BLUR.taps)));
    const maxFrac = P('maxFrac', MOTION_BLUR.maxFrac);
    const riderIn = P('riderInner', MOTION_BLUR.riderInner), riderOut = P('riderOuter', MOTION_BLUR.riderOuter);
    const periIn = P('periInner', MOTION_BLUR.periInner), periOut = P('periOuter', MOTION_BLUR.periOuter);
    const periRiderIn = P('periRiderInner', MOTION_BLUR.periRiderInner), periRiderOut = P('periRiderOuter', MOTION_BLUR.periRiderOuter);
    const periDepth = P('periDepth', MOTION_BLUR.periDepth);
    const keepNear = P('riderDepthInner', MOTION_BLUR.riderDepthInner), keepFar = P('riderDepthOuter', MOTION_BLUR.riderDepthOuter);
    const debug = Math.round(tweak('mbDebug', 0));

    /** The streak (UV) of pixel at `st` with relative world pos `rel` and turf flag `tf`. */
    const streak = (st: N, rel: N, tf: N) => {
      const prevClip: N = u.prevVP.mul(vec4(rel, 1));
      const prevUV: N = prevClip.xy.div(max(prevClip.w, 0.001)).mul(vec2(0.5, -0.5)).add(0.5);
      const vel: N = st.sub(prevUV);
      const dr: N = length(vec2(st.x.sub(u.riderUV.x).mul(u.aspect), st.y.sub(u.riderUV.y)));
      const apart: N = smoothstep(keepNear, keepFar, abs(length(rel).sub(mb.riderDist)));
      const keepTurf: N = max(smoothstep(mb.riderScale.mul(riderIn), mb.riderScale.mul(riderOut), dr), apart);
      const keepStone: N = max(smoothstep(mb.riderScale.mul(periRiderIn), mb.riderScale.mul(periRiderOut), dr), apart);
      const rc: N = length(vec2(st.x.sub(0.5).mul(u.aspect), st.y.sub(0.5))).div(length(vec2(u.aspect.mul(0.5), 0.5)));
      const k: N = mix(mb.peri.mul(smoothstep(periIn, periOut, rc)).mul(keepStone), mb.gain.mul(keepTurf), tf);
      const raw: N = vel.mul(k);
      const len: N = length(vec2(raw.x.mul(u.aspect), raw.y));
      const sat: N = float(maxFrac).div(len.add(maxFrac));
      return { v: raw.mul(sat) as N, len: len.mul(sat) as N };
    };

    // --- pass 1: `TAPS` samples across the whole streak, own kind only. Alpha carries the turf flag on.
    const pass1 = Fn(() => {
      const st: N = screenUV;
      const base: N = colorTex.sample(st);
      const out: N = vec4(safeVec3(base.rgb, 16), 0).toVar();
      If(mb.gain.add(mb.peri).greaterThan(0.0001), () => {
        const ip0: N = ivec2(floor(screenCoordinate.xy));
        const d0: N = depthTex.load(ip0).r;
        If(d0.greaterThan(SKY_DEPTH), () => {
          const tf: N = step(0.5, maskTex.load(ip0).r);
          out.w.assign(tf);
          const rel0: N = this.relPosAt(ip0, d0);
          const { v, len } = streak(st, rel0, tf);
          If(isNonFinite(len).not().and(len.greaterThan(mb.minFrac)), () => {
            const dC: N = length(rel0);
            const acc: N = vec4(0).toVar();
            Loop(TAPS, ({ i }: { i: N }) => {
              const t: N = float(i).add(0.5).div(TAPS).sub(0.5);
              const uvi: N = clamp(st.sub(v.mul(t)), vec2(0, 0), vec2(1, 1));
              const ipi: N = this.uvToIP(uvi);
              const di: N = depthTex.load(ipi).r;
              const solidI: N = step(SKY_DEPTH, di);
              const tfI: N = step(0.5, maskTex.load(ipi).r);
              const ci: N = colorTex.sample(uvi).level(0);
              const ciBad: N = isNonFinite(ci.r).or(isNonFinite(ci.g)).or(isNonFinite(ci.b));
              const same: N = float(1).sub(abs(tf.sub(tfI)));
              const relI: N = this.relPosAt(ipi, di);
              const dd: N = abs(length(relI).sub(dC)).div(max(dC, 1e-3));
              const near: N = float(1).sub(smoothstep(periDepth * 0.5, periDepth, dd));
              const w: N = select(ciBad, float(0), solidI.mul(same).mul(mix(near, float(1), tf)));
              acc.addAssign(vec4(safeVec3(ci.rgb, 16).mul(w), w));
            });
            If(acc.w.greaterThan(0.5), () => { out.assign(vec4(safeVec3(acc.rgb.div(acc.w), 16), tf)); });
          });
        });
      });
      return out;
    })();
    const p1: N = rtt(pass1);

    // --- pass 2: `TAPS` samples across one gap of pass 1
    return Fn(() => {
      const st: N = screenUV;
      const a: N = p1.sample(st);
      const out: N = vec4(safeVec3(a.rgb, 16), 1).toVar();
      const dbgLen: N = float(0).toVar();
      If(mb.gain.add(mb.peri).greaterThan(0.0001), () => {
        const ip0: N = ivec2(floor(screenCoordinate.xy));
        const d0: N = depthTex.load(ip0).r;
        If(d0.greaterThan(SKY_DEPTH), () => {
          const tf: N = step(0.5, maskTex.load(ip0).r);
          const rel0: N = this.relPosAt(ip0, d0);
          const { v, len } = streak(st, rel0, tf);
          dbgLen.assign(len);
          If(isNonFinite(len).not().and(len.greaterThan(mb.minFrac)), () => {
            const acc: N = vec4(0).toVar();
            Loop(TAPS, ({ i }: { i: N }) => {
              const t: N = float(i).add(0.5).div(TAPS).sub(0.5).div(TAPS);
              const ai: N = p1.sample(clamp(st.sub(v.mul(t)), vec2(0, 0), vec2(1, 1))).level(0);
              const aiBad: N = isNonFinite(ai.r).or(isNonFinite(ai.g)).or(isNonFinite(ai.b));
              const w: N = select(aiBad, float(0), clamp(float(1).sub(abs(tf.sub(ai.a)).mul(2)), 0, 1));
              acc.addAssign(vec4(safeVec3(ai.rgb, 16).mul(w), w));
            });
            If(acc.w.greaterThan(0.25), () => { out.assign(vec4(safeVec3(acc.rgb.div(acc.w), 16), 1)); });
          });
        });
      });
      // look-dev: streak length as a heat map (red = maxFrac), `?debug=1&t.mbDebug=1`
      if (debug === 1) out.assign(vec4(mix(a.rgb.mul(0.25), vec3(1, 0.1, 0.02), clamp(dbgLen.div(maxFrac), 0, 1)), 1));
      return out;
    })();
  }

  /**
   * Ambient occlusion + one bounce of indirect light, in three passes. Reconstructs 32-bit float
   * camera-relative positions and XeGTAO best-neighbor facet normals directly from hardware D32F
   * reversed-Z depth, eliminating both RGBA16F gbuf and RGBA8 nrm MRT targets.
   */
  private giComposite(colorIn: N, colorTex: N, depthTex: N, maskTex: N): N {
    const gu = this.gu;
    const P = (k: string, v: number) => tweak('gi_' + k, v);
    const S = Math.max(1, Math.round(P('slices', GI.slices)));
    const STEPS = Math.max(1, Math.round(P('steps', GI.steps)));
    const radiusFrac = P('radiusFrac', GI.radiusFrac), radiusMin = P('radiusMin', GI.radiusMin), radiusMax = P('radiusMax', GI.radiusMax);
    const pxMin = P('pxMin', GI.pxMin), pxMax = P('pxMax', GI.pxMax), pxStep = P('pxStepMin', GI.pxStepMin);
    const bias = P('horizonBias', GI.horizonBias);
    const canopy = P('groundCanopyUp', GI.groundCanopyUp);
    const sampleMax = P('giSampleMax', GI.giSampleMax);
    const crossGround = P('giCrossGround', GI.giCrossGround);
    const fromGround = P('giFromGround', GI.giFromGround);
    const classLeak = P('classLeak', GI.classLeak);
    const debug = Math.round(tweak('giDebug', 0));

    /** Best-neighbor depth-reconstructed facet normal at full-res texel `ip`, facing camera, bent up on turf. */
    const normalAt = (ip: N, Pc: N, ground: N) => {
      const fip: N = vec2(ip);
      const maxFP: N = gu.res.sub(1);
      const ipL: N = ivec2(clamp(fip.add(vec2(-1, 0)), vec2(0, 0), maxFP));
      const ipR: N = ivec2(clamp(fip.add(vec2(1, 0)), vec2(0, 0), maxFP));
      const ipU: N = ivec2(clamp(fip.add(vec2(0, -1)), vec2(0, 0), maxFP));
      const ipD: N = ivec2(clamp(fip.add(vec2(0, 1)), vec2(0, 0), maxFP));
      const dL: N = depthTex.load(ipL).r;
      const dR: N = depthTex.load(ipR).r;
      const dU: N = depthTex.load(ipU).r;
      const dD: N = depthTex.load(ipD).r;
      const PL: N = this.relPosAt(ipL, dL);
      const PR: N = this.relPosAt(ipR, dR);
      const PU: N = this.relPosAt(ipU, dU);
      const PD: N = this.relPosAt(ipD, dD);
      const dPc: N = length(Pc);
      const useR: N = dR.greaterThan(SKY_DEPTH).and(dL.lessThanEqual(SKY_DEPTH).or(abs(length(PR).sub(dPc)).lessThan(abs(length(PL).sub(dPc)))));
      const useD: N = dD.greaterThan(SKY_DEPTH).and(dU.lessThanEqual(SKY_DEPTH).or(abs(length(PD).sub(dPc)).lessThan(abs(length(PU).sub(dPc)))));
      const dx: N = select(useR, PR.sub(Pc), Pc.sub(PL));
      const dy: N = select(useD, PD.sub(Pc), Pc.sub(PU));
      const nRaw: N = cross(dy, dx);
      const nLen: N = length(nRaw);
      const n0: N = select(nLen.greaterThan(1e-6), nRaw.div(max(nLen, 1e-6)), vec3(0, 1, 0));
      const n1: N = select(dot(n0, Pc).greaterThan(0), n0.negate(), n0);
      const nMix: N = mix(n1, vec3(0, 1, 0), ground.mul(canopy));
      const mLen: N = length(nMix);
      return select(mLen.greaterThan(1e-4), nMix.div(max(mLen, 1e-4)), vec3(0, 1, 0));
    };
    /** 4x4 ordered (Bayer) index 0..15 of a half-res texel. */
    const bayer4 = (p: N) => {
      const b2 = (q: N) => mod(q.x.mul(2).add(q.y.mul(3)), 4);
      const lo: N = mod(p, 2);
      const hi: N = mod(floor(p.mul(0.5)), 2);
      return b2(lo).mul(4).add(b2(hi));
    };

    // --- 1. horizon AO + bounce gather (half res) ----------------------------------------------
    const fadeStart = P('fadeStart', GI.fadeStart), fadeEnd = P('fadeEnd', GI.fadeEnd);
    const groundAO = P('groundAOStrength', GI.groundAOStrength);
    const skipTurfAO = groundAO <= 0 && debug === 0;
    const raw = Fn(() => {
      const hp: N = floor(screenCoordinate.xy);
      const fp: N = ivec2(hp.mul(2));
      const d0: N = depthTex.load(fp).r;
      const out: N = vec4(0, 0, 0, 1).toVar();
      If(d0.greaterThan(SKY_DEPTH), () => {
        const Pc: N = this.relPosAt(fp, d0).toVar();
        const d: N = length(Pc).toVar();
        const activeCond: N = debug > 0 ? d.greaterThan(1e-4) : d.greaterThan(1e-4).and(d.lessThan(fadeEnd + 50));
        If(activeCond, () => {
          const V: N = Pc.negate().div(max(d, 1e-4)).toVar();
          const gc: N = step(0.5, maskTex.load(fp).r).toVar();
          const Nc: N = normalAt(fp, Pc, gc).toVar();
          const rpx: N = clamp(clamp(d.mul(radiusFrac), radiusMin, radiusMax).div(d.mul(gu.pxAngle)), pxMin, pxMax).toVar();
          const invR: N = float(1).div(rpx.mul(d).mul(gu.pxAngle)).toVar();
          const k: N = bayer4(hp).toVar();
          const n1: N = k.add(0.5).div(16);
          const n2: N = mod(k.mul(7).add(3), 16).add(0.5).div(16);
          const ao: N = float(0).toVar();
          const open: N = float(0).toVar();
          const gi: N = vec3(0).toVar();
          for (let s = 0; s < S; s++) {
            const a: N = float(s).add(n1).mul(Math.PI / S);
            const ca: N = cos(a), sa: N = sin(a);
            const Tw: N = gu.camRight.mul(ca).add(gu.camUp.mul(sa));
            const pxDir: N = vec2(ca, sa.negate()).toVar();
            const bitRaw: N = cross(Tw, V);
            const bitLen: N = length(bitRaw);
            const bit: N = select(bitLen.greaterThan(1e-4), bitRaw.div(max(bitLen, 1e-4)), gu.camRight).toVar();
            const tan: N = cross(bit, V);
            const projNRaw: N = Nc.sub(bit.mul(dot(Nc, bit)));
            const projNLen: N = length(projNRaw).toVar();
            const projN: N = projNRaw.div(max(projNLen, 1e-4)).toVar();
            const cosH: N = dot(projN, tan).toVar();
            const hx: N = cosH.toVar();
            const hy: N = cosH.negate().toVar();
            Loop(STEPS, ({ i }: { i: N }) => {
              const t: N = float(i).add(n2).div(STEPS);
              const dpx: N = max(t.mul(t).mul(rpx), float(i).add(n2).add(0.5).mul(pxStep));
              for (const sgn of [1, -1]) {
                const h: N = sgn > 0 ? hx : hy;
                const sp: N = vec2(fp).add(0.5).add(pxDir.mul(dpx.mul(sgn)));
                const inb: N = sp.x.greaterThanEqual(0).and(sp.y.greaterThanEqual(0)).and(sp.x.lessThan(gu.res.x)).and(sp.y.lessThan(gu.res.y));
                If(inb, () => {
                  const ip: N = ivec2(floor(sp) as N);
                  const ds: N = depthTex.load(ip).r;
                  If(ds.greaterThan(SKY_DEPTH), () => {
                    const Ps: N = this.relPosAt(ip, ds);
                    const delta: N = Ps.sub(Pc);
                    const len: N = length(delta);
                    const L: N = delta.div(max(len, 1e-4));
                    const sH: N = dot(V, L).sub(bias);
                    const f: N = min(len.mul(invR), 1);
                    const fall: N = f.mul(f);
                    If(fall.lessThan(0.999), () => {
                      const rise: N = max(sH.sub(h), 0).mul(float(1).sub(fall));
                      If(rise.greaterThan(0.002), () => {
                        const gsT: N = step(0.5, maskTex.load(ip).r);
                        const recv: N = clamp(dot(Nc, L), 0, 1);
                        const fromW: N = mix(float(1), float(fromGround), gsT.mul(float(1).sub(gc)));
                        const crossW: N = mix(float(1), float(crossGround), gc.mul(float(1).sub(gsT)));
                        const wPre: N = rise.mul(recv).mul(crossW).mul(fromW);
                        If(wPre.greaterThan(0.0005), () => {
                          const ns: N = normalAt(ip, Ps, gsT);
                          const emit: N = clamp(dot(ns, L.negate()), 0, 1);
                          If(emit.greaterThan(0.001), () => {
                            const col: N = safeVec3(colorTex.load(ip).rgb, sampleMax);
                            gi.addAssign(col.mul(wPre.mul(emit)));
                          });
                        });
                      });
                      h.assign(mix(max(h, sH), h, fall));
                    });
                  });
                });
              }
            });
            const doSlice = () => {
              const nSin: N = cosH;
              const nCos: N = clamp(dot(projN, V), 0, 1);
              const sinN: N = select(nSin.greaterThanEqual(0), float(1), float(-1)).mul(sqrt(saturate(float(1).sub(nCos.mul(nCos)))));
              const cxc: N = clamp(hx, -1, 1);
              const cyc: N = clamp(hy, -1, 1);
              const hPos: N = acos(cyc);
              const hNeg: N = acos(cxc).negate();
              const sinP: N = sqrt(saturate(float(1).sub(cyc.mul(cyc))));
              const sinN2: N = sqrt(saturate(float(1).sub(cxc.mul(cxc))));
              const cos2Pos: N = cyc.mul(cyc).mul(2).sub(1).mul(nCos).add(cyc.mul(sinP).mul(2).mul(sinN));
              const cos2Neg: N = cxc.mul(cxc).mul(2).sub(1).mul(nCos).sub(cxc.mul(sinN2).mul(2).mul(sinN));
              const termPos: N = cos2Pos.negate().add(nCos).add(hPos.mul(2).mul(nSin));
              const termNeg: N = cos2Neg.negate().add(nCos).add(hNeg.mul(2).mul(nSin));
              ao.addAssign(projNLen.mul(termPos.add(termNeg).mul(0.25)));
              const oc: N = clamp(cosH, -1, 1);
              const oa: N = acos(oc);
              const oPos: N = float(Math.PI).sub(oa);
              const oNeg: N = oa.negate();
              const oSin: N = sqrt(saturate(float(1).sub(oc.mul(oc))));
              const o2c: N = oc.mul(oc).mul(2).sub(1).mul(nCos);
              const o2s: N = oc.mul(oSin).mul(2).mul(sinN);
              const oTermPos: N = o2c.sub(o2s).negate().add(nCos).add(oPos.mul(2).mul(nSin));
              const oTermNeg: N = o2c.sub(o2s).negate().add(nCos).add(oNeg.mul(2).mul(nSin));
              open.addAssign(projNLen.mul(oTermPos.add(oTermNeg).mul(0.25)));
            };
            if (skipTurfAO) {
              If(gc.lessThan(0.999), doSlice);
            } else {
              doSlice();
            }
          }
          const aoFinal: N = skipTurfAO ? select(gc.greaterThanEqual(0.999), float(1), clamp(ao.div(max(open, 1e-3)), 0, 1)) : clamp(ao.div(max(open, 1e-3)), 0, 1);
          out.assign(vec4(safeVec3(gi.div(S), sampleMax * 2), safeFloat(aoFinal, 0, 1, 1)));
        });
      });
      return out;
    })();
    const rawTex: N = (rtt as N)(raw, null, null, { resolutionScale: 0.5 });

    // --- 2. denoise (half res) -----------------------------------------------------------------
    const TAPS: [number, number, number][] = [];
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) TAPS.push([dx, dy, (Math.abs(dx) === 2 ? 0.5 : 1) * (Math.abs(dy) === 2 ? 0.5 : 1)]);
    const wsAll = TAPS.reduce((a, t) => a + t[2], 0);
    const den = Fn(() => {
      const hp: N = floor(screenCoordinate.xy);
      const fp: N = ivec2(hp.mul(2));
      const d0: N = depthTex.load(fp).r;
      const out: N = vec4(0, 0, 0, 1).toVar();
      If(d0.greaterThan(SKY_DEPTH), () => {
        const Pc: N = this.relPosAt(fp, d0).toVar();
        const d: N = length(Pc).toVar();
        const activeDen: N = debug > 0 ? d.greaterThan(1e-4) : d.greaterThan(1e-4).and(d.lessThan(fadeEnd + 50));
        If(activeDen, () => {
          const gcD: N = step(0.5, maskTex.load(fp).r).toVar();
          const Nc: N = normalAt(fp, Pc, gcD).toVar();
          const tol: N = d.mul(0.015).add(0.05).toVar();
          const acc: N = vec4(0).toVar();
          const wsum: N = float(0).toVar();
          const accP: N = vec4(0).toVar();
          const wsumP: N = float(0).toVar();
          for (const [dx, dy, ws] of TAPS) {
            const q: N = clamp(hp.add(vec2(dx, dy)), vec2(0, 0), gu.halfRes.sub(1));
            const fpq: N = ivec2(q.mul(2));
            const dq: N = depthTex.load(fpq).r;
            const solidQ: N = step(SKY_DEPTH, dq);
            const gqT: N = step(0.5, maskTex.load(fpq).r);
            const sw: N = solidQ.mul(ws).mul(mix(float(1), float(classLeak), abs(gcD.sub(gqT))));
            const Pq: N = this.relPosAt(fpq, dq);
            const pd: N = dot(Nc, Pq.sub(Pc)).div(tol);
            const wRaw: N = sw.mul(exp(pd.mul(pd).negate()));
            const w: N = select(isNonFinite(wRaw), float(0), wRaw);
            const v: N = rawTex.load(ivec2(q));
            accP.addAssign(v.mul(sw));
            wsumP.addAssign(sw);
            acc.addAssign(v.mul(w));
            wsum.addAssign(w);
          }
          const agree: N = smoothstep(0.15, 0.4, wsum.div(wsAll));
          const vB: N = acc.div(max(wsum, 1e-4));
          const vP: N = select(wsumP.greaterThan(1e-3), accP.div(max(wsumP, 1e-4)), vB);
          const mixed: N = mix(vP, vB, agree);
          out.assign(vec4(safeVec3(mixed.rgb, sampleMax * 2), safeFloat(mixed.a, 0, 1, 1)));
        });
      });
      return out;
    })();
    const denTex: N = (rtt as N)(den, null, null, { resolutionScale: 0.5 });

    // --- 3. upsample + composite (full res) ----------------------------------------------------
    const aoStrength = P('aoStrength', GI.aoStrength), aoPower = P('aoPower', GI.aoPower), aoMin = P('aoMin', GI.aoMin);
    const albedoLevel = P('albedoLevel', GI.albedoLevel);
    const hlLo = P('highlightLo', GI.highlightLo), hlHi = P('highlightHi', GI.highlightHi);
    const hlAO = P('highlightAOKeep', GI.highlightAOKeep), hlGI = P('highlightGIKeep', GI.highlightGIKeep);
    const giGain = P('giGain', GI.giGain), giAlbedoMix = P('giAlbedoMix', GI.giAlbedoMix);
    const whiteLumLo = P('whiteLumLo', GI.whiteLumLo), whiteLumHi = P('whiteLumHi', GI.whiteLumHi);
    const whiteSatLo = P('whiteSatLo', GI.whiteSatLo), whiteSatHi = P('whiteSatHi', GI.whiteSatHi);
    const tint = new Color(GI.cobaltTint);
    const tMax = Math.max(tint.r, tint.g, tint.b);
    const push = P('cobaltPush', GI.cobaltPush);
    const cobaltExp: N = vec3(1 + push * (1 - tint.r / tMax), 1 + push * (1 - tint.g / tMax), 1 + push * (1 - tint.b / tMax));

    return Fn(() => {
      const c: N = safeVec3(colorIn.rgb, 16).toVar();
      const fc: N = floor(screenCoordinate.xy);
      const ifc: N = ivec2(fc);
      const d0: N = depthTex.load(ifc).r;
      const res: N = vec4(c, 1).toVar();
      if (debug > 0) res.assign(vec4(0.02, 0.03, 0.08, 1));
      If(d0.greaterThan(SKY_DEPTH), () => {
        const Pc: N = this.relPosAt(ifc, d0).toVar();
        const d: N = length(Pc).toVar();
        const compCond: N = debug > 0 ? d.greaterThan(1e-4) : d.greaterThan(1e-4).and(d.lessThan(fadeEnd));
        If(compCond, () => {
          const gt: N = step(0.5, maskTex.load(ifc).r).toVar();
          const Nc: N = normalAt(ifc, Pc, gt).toVar();
          const hpf: N = fc.mul(0.5);
          const h0: N = floor(hpf);
          const fr: N = hpf.sub(h0);
          const tol: N = d.mul(0.012).add(0.04).toVar();
          const acc: N = vec4(0).toVar();
          const wsum: N = float(0).toVar();
          for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
            const q: N = clamp(h0.add(vec2(ox, oy)), vec2(0, 0), gu.halfRes.sub(1));
            const fpq: N = ivec2(q.mul(2));
            const dq: N = depthTex.load(fpq).r;
            const solidQ: N = step(SKY_DEPTH, dq);
            const gqT: N = step(0.5, maskTex.load(fpq).r);
            const Pq: N = this.relPosAt(fpq, dq);
            const wb: N = (ox ? fr.x : float(1).sub(fr.x)).mul(oy ? fr.y : float(1).sub(fr.y)).add(0.002);
            const pd: N = dot(Nc, Pq.sub(Pc)).div(tol);
            const wd: N = exp(pd.mul(pd).negate()).add(0.01);
            const wRaw: N = wb.mul(wd).mul(solidQ.add(1e-3)).mul(mix(float(1), float(classLeak), abs(gt.sub(gqT))));
            const w: N = select(isNonFinite(wRaw), float(0), wRaw);
            acc.addAssign(denTex.load(ivec2(q)).mul(w));
            wsum.addAssign(w);
          }
          const rRaw: N = select(wsum.greaterThan(1e-5), acc.div(max(wsum, 1e-5)), vec4(0, 0, 0, 1));
          const r: N = vec4(safeVec3(rRaw.rgb, sampleMax * 2), safeFloat(rRaw.a, 0, 1, 1));
          const T: N = float(1).toVar();
          If(d.greaterThan(AERIAL.hazeNear), () => {
            const camY: N = gu.camY;
            const dy: N = Pc.y;
            const Hs = AERIAL.hazeHs;
            const ec: N = gu.hazeEc;
            const ef: N = exp(camY.add(dy).sub(aerialUniforms.h0).negate().div(Hs));
            const steep: N = abs(dy).greaterThan(0.5);
            const integ: N = select(steep, ec.sub(ef).mul(Hs).div(select(steep, dy, float(0.5))), ec);
            const tau: N = max(integ, 0).mul(d).mul(AERIAL.hazeBeta).mul(smoothstep(AERIAL.hazeNear, AERIAL.hazeFar, d));
            T.assign(max(exp(tau.negate()), AERIAL.hazeMinTransmit));
          });
          const fade: N = float(1).sub(smoothstep(fadeStart, fadeEnd, d)).mul(T);
          const lum: N = luminance(c);
          const cMax: N = max(max(max(c.r, c.g), c.b), 1e-3);
          const sat: N = cMax.sub(min(min(c.r, c.g), c.b)).div(cMax);
          const white: N = smoothstep(whiteLumLo, whiteLumHi, lum).mul(float(1).sub(smoothstep(whiteSatLo, whiteSatHi, sat)));
          const hl: N = smoothstep(hlLo, hlHi, lum);
          const strength: N = mix(float(aoStrength), float(groundAO), gt).mul(mix(float(1), float(hlAO), hl)).mul(fade).mul(float(1).sub(white));
          const hue: N = c.div(cMax);
          const aoC: N = vec3(1).toVar();
          const blue: N = float(0).toVar();
          If(strength.greaterThan(0.001).or(float(debug).greaterThan(0)), () => {
            const ao: N = mix(float(1), mix(float(aoMin), float(1), max(r.w, 1e-5).pow(aoPower)), strength);
            const alb: N = hue.mul(albedoLevel);
            blue.assign(smoothstep(0.15, 0.45, c.b.sub(max(c.r, c.g)).div(cMax)));
            const aoV: N = vec3(ao).pow(mix(vec3(1), cobaltExp, blue));
            const ka: N = alb.mul(2.0404).sub(0.3324);
            const kb: N = alb.mul(-4.7951).add(0.6417);
            const kc: N = alb.mul(2.7552).add(0.6903);
            aoC.assign(max(aoV, aoV.mul(ka).add(kb).mul(aoV).add(kc).mul(aoV)));
          });
          const bounce: N = r.rgb.mul(giGain).mul(mix(vec3(1), hue, giAlbedoMix)).mul(mix(float(1), float(hlGI), hl)).mul(fade).mul(float(1).sub(white));
          if (debug === 1) res.assign(vec4(vec3(r.w.pow(2.2)), 1));
          else if (debug === 2) res.assign(vec4(r.rgb.mul(3), 1));
          else if (debug === 3) res.assign(vec4(select(fc.x.lessThan(gu.res.x.mul(0.5)), vec3(r.w.pow(2.2)), r.rgb.mul(3)), 1));
          else if (debug === 4) res.assign(vec4(aoC.pow(2.2), 1));
          else if (debug === 5) res.assign(vec4(white, blue.mul(0.5), strength, 1));
          else res.assign(vec4(safeVec3(c.mul(aoC).add(bounce), 16), 1));
        });
      });
      return res;
    })();
  }

  render() {
    this.u.frame.value = (this.u.frame.value + 1) % 4096;
    if (this.mbOn) this.updateBlur();
    if (this.giOn || this.mbOn) {
      const cam = this.camera as PerspectiveCamera;
      cam.updateMatrixWorld();
      const e = cam.matrixWorld.elements;
      this.gu.camRight.value.set(e[0], e[1], e[2]).normalize();
      this.gu.camUp.value.set(e[4], e[5], e[6]).normalize();
      this.gu.camFwd.value.set(-e[8], -e[9], -e[10]).normalize();
      const near = cam.near, far = cam.far;
      this.gu.camNear.value = near;
      this.gu.fMinusN.value = far - near;
      this.gu.nf.value = near * far;
      const tanY = Math.tan(((cam.fov ?? 50) * Math.PI) / 360);
      this.gu.tanY.value = tanY;
      this.gu.tanX.value = tanY * (cam.aspect || 16 / 9);
      this.gu.camY.value = e[13];
      this.gu.hazeEc.value = Math.exp(-(e[13] - (aerialUniforms.h0.value as number)) / AERIAL.hazeHs);
      const size = this.renderer.getDrawingBufferSize(this.size);
      this.gu.res.value.set(size.x, size.y);
      this.gu.halfRes.value.set(Math.floor(size.x * 0.5), Math.floor(size.y * 0.5));
      this.gu.pxAngle.value = (2 * tanY) / Math.max(1, size.y);
    }
    this.rp.render();
    if (this.trackTimestamps && !this.resolving) {
      this.resolving = true;
      Promise.all([
        this.renderer.resolveTimestampsAsync('render'),
        this.renderer.resolveTimestampsAsync('compute'),
      ]).then(([renderMs, computeMs]) => {
        this.resolving = false;
        const rMs = typeof renderMs === 'number' && renderMs > 0 ? renderMs : 0;
        const cMs = typeof computeMs === 'number' && computeMs > 0 ? computeMs : 0;
        if (rMs > 0 && this.onGpuTime) this.onGpuTime(rMs, cMs);
        if (!this.timing || !(rMs > 0)) return;
        const t = (window as unknown as { __giTiming: { samples: number[]; passes: Record<string, number[]> } }).__giTiming;
        t.samples.push(rMs);
        if (t.samples.length > 600) t.samples.shift();
        const pool = (this.renderer.backend as unknown as { timestampQueryPool: { render?: { frames: number[]; timestamps: Map<string, number> } } }).timestampQueryPool.render;
        if (!pool || !pool.frames.length) return;
        const last = pool.frames[pool.frames.length - 1];
        for (const [uid, dur] of pool.timestamps) {
          const m = /^(.*):f(\d+)$/.exec(uid);
          if (!m || Number(m[2]) !== last) continue;
          (t.passes[m[1]] ??= []).push(dur);
        }
      }, () => { this.resolving = false; });
    }
  }

  /**
   * The blur's strength follows the speed the reprojection matrix itself stands for: its last column
   * is the camera's own position seen from the displaced camera, i.e. velocity x shutter in view space.
   */
  private updateBlur() {
    const cam = this.camera as PerspectiveCamera;
    const e = this.u.prevVP.value.elements, pe = cam.projectionMatrix.elements;
    const dx = e[12] / (pe[0] || 1), dy = e[13] / (pe[5] || 1), dz = e[15];
    const speed = Math.hypot(dx, dy, dz) / MOTION_BLUR.sourceShutter;
    const ramp = (lo: number, hi: number) => { const t = Math.min(1, Math.max(0, (speed - lo) / (hi - lo))); return t * t * (3 - 2 * t); };
    const exposure = tweak('mb_shutter', MOTION_BLUR.shutter) / MOTION_BLUR.sourceShutter;
    this.mb.gain.value = exposure * ramp(tweak('mb_speedLo', MOTION_BLUR.speedLo), tweak('mb_speedHi', MOTION_BLUR.speedHi));
    this.mb.peri.value = exposure * tweak('mb_periGain', MOTION_BLUR.periGain) * ramp(tweak('mb_periLo', MOTION_BLUR.periLo), tweak('mb_periHi', MOTION_BLUR.periHi));
    const tanHalf = Math.tan(((cam.fov ?? 50) * Math.PI) / 360);
    const riderDist = typeof cam.userData.riderDist === 'number' ? cam.userData.riderDist : 5;
    this.mb.riderScale.value = 1 / (riderDist * 2 * tanHalf);
    this.mb.riderDist.value = riderDist;
    const h = this.renderer.getDrawingBufferSize(this.size).y;
    this.mb.minFrac.value = tweak('mb_minPx', MOTION_BLUR.minPx) / Math.max(1, h);
  }

  private startTiming(trackGpu: boolean) {
    const supported = this.renderer.hasFeature('timestamp-query');
    const want = this.timing || trackGpu;
    this.trackTimestamps = want && supported;
    if (this.trackTimestamps) {
      const backend = this.renderer.backend as unknown as { trackTimestamp: boolean };
      backend.trackTimestamp = true;
    }
    if (this.timing) {
      (window as unknown as { __giTiming: object }).__giTiming = { samples: [], passes: {}, enabled: supported };
    }
  }
}
