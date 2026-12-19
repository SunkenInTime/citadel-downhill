// Post chain (GAME_DESIGN §1.9): single-sample scene pass with a lightweight 8-bit turf mask MRT
// and hardware D32F reversed-Z depth (16 B/px total vs 96 B/px 4x MSAA + 3 MRTs — stays on-chip on
// Apple Silicon TBDR and saves ~6x framebuffer bandwidth on iGPUs), two-pass adaptive velocity speed
// blur (config/giLook.ts MOTION_BLUR), XeGTAO half-res prepass + view-space horizon AO & one-bounce
// GI with separable 5H+5V bilateral denoise (config/giLook.ts GI), Jimenez (2014) progressive
// Karis+Tent bloom, sRGB display transform + soft knee with alpha-packed luma, Lottes FXAA 3.11
// (when msaa <= 1), and 1.2% grain + +/-1 LSB triangular dither.
import {
  RenderPipeline, Matrix4, Vector2, Vector3, Color,
  UnsignedByteType, HalfFloatType, FloatType, NearestFilter,
  type WebGPURenderer, type Scene, type Camera, type PerspectiveCamera,
} from 'three/webgpu';
import {
  Fn, pass, mrt, output, vec4, vec3, vec2, float, uniform, screenUV, screenCoordinate, max, min, exp,
  select, smoothstep, length, clamp, mix, sRGBTransferOETF, Loop, luminance, ivec2, floor, cross, dot, acos,
  cos, sin, abs, If, rtt, mod, step, sqrt, saturate, floatBitsToUint, uint,
} from 'three/tsl';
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

/** Throttle cadence (frames) for auto-DRS GPU timestamp sampling when look-dev giTiming is off. */
const TS_THROTTLE_FRAMES = 12;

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
    invRes: uniform(new Vector2(1, 1)),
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
  /** Inverse texel sizes for Jimenez progressive bloom mips 0..4 (0.5x .. 0.03125x). */
  private bloomInvRes = [
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
  ];
  /** RTT nodes that can be autoUpdate-gated when speed blur or bloom is inactive. */
  private p1Node: N = null;
  private bloomNodes: N[] = [];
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
  private tsFrame = 0;
  private tsSampling = false;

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

    // One full-resolution texture feeds both the bloom pyramid and srgbKnee so blur + GI composite
    // run once per pixel instead of once per reader (depthBuffer: false frees ~8-32 MB VRAM).
    let litTex: N = colorTex;
    if (this.giOn) {
      litTex = (rtt as N)(this.giComposite(blurred, colorTex, depthTex, maskTex), null, null, { depthBuffer: false });
      litTex.name = 'GI_Composite';
    } else if (this.mbOn) {
      litTex = (rtt as N)(blurred, null, null, { depthBuffer: false });
      litTex.name = 'SpeedBlur_P2';
    }

    const bloomTex = this.buildBloom(litTex);

    const srgbKnee = Fn(() => {
      const litRGB: N = litTex.sample(screenUV).level(0).rgb;
      const bloomRGB: N = safeVec3(bloomTex.sample(screenUV).level(0).rgb.mul(POST.bloomStrength), 8).mul(u.bloomOn);
      const hdr: N = safeVec3(litRGB, 16).add(bloomRGB);
      const c: N = max(hdr, vec3(0, 0, 0));
      const s: N = (sRGBTransferOETF(vec4(c, 1)) as N).rgb.toVar();
      // soft knee: identity below 0.90, 0.90 + 0.10*tanh((s-0.90)/0.10) above
      const x = s.sub(POST.kneeStart).div(1 - POST.kneeStart).max(0);
      const e = exp(x.mul(-2));
      const th = float(1).sub(e).div(float(1).add(e));
      const knee = th.mul(1 - POST.kneeStart).add(POST.kneeStart);
      const outc: N = clamp(select(s.greaterThan(vec3(POST.kneeStart, POST.kneeStart, POST.kneeStart)), knee, s) as N, 0, 1);
      // Pack sRGB luma into alpha for zero-dot Lottes FXAA 3.11 in the display pass.
      const luma: N = dot(outc, vec3(0.299, 0.587, 0.114));
      return vec4(outc, luma);
    })();

    // When running single-sample (msaa <= 1), run Lottes FXAA 3.11 on clean noise-free sRGB before grain + dither.
    const useFxaa = QUALITY.msaa <= 1 && tweak('fxaa', 1) > 0.5;
    let srgbTex: N = null;
    if (useFxaa) {
      srgbTex = (rtt as N)(srgbKnee, null, null, { type: UnsignedByteType, depthBuffer: false });
      srgbTex.name = 'SRGB_Knee';
    }

    const display = Fn(() => {
      const baseRGB: N = useFxaa ? this.fxaaSample(srgbTex) : srgbKnee.rgb;
      const fc = screenCoordinate.xy;
      const g = ign(fc.add(vec2(u.frame.mul(5.588238), u.frame.mul(3.7)))).sub(0.5).mul(POST.grain * 2);
      const d1 = ign(fc.add(vec2(17.3, 41.1)).add(u.frame.mul(1.618)));
      const d2 = ign(fc.add(vec2(91.7, 7.9)).sub(u.frame.mul(2.414)));
      const dither = d1.add(d2).sub(1).div(255);
      return vec4((clamp((baseRGB as N).add(g).add(dither), 0, 1) as N), 1);
    })();

    this.rp = new RenderPipeline(renderer);
    this.rp.outputColorTransform = false;
    this.rp.outputNode = display;
    this.startTiming(Boolean(opts?.trackGpu));
  }

  /** Reversed-Z D32F depth -> exact linear view-space depth `distZ` (metres in front of camera). */
  private linearZ(d: N): N {
    const gu = this.gu;
    return gu.nf.div(max(gu.camNear.add(gu.fMinusN.mul(d)), 1e-4));
  }

  /** Reconstruct exact 32-bit view-space position from full-res pixel coordinate `fc` (float vec2) and linear `distZ`. */
  private viewPosFull(fc: N, distZ: N): N {
    const gu = this.gu;
    const uv: N = fc.add(0.5).mul(gu.invRes);
    const ndcX: N = uv.x.mul(2).sub(1);
    const ndcY: N = float(1).sub(uv.y.mul(2));
    return vec3(ndcX.mul(gu.tanX), ndcY.mul(gu.tanY), float(-1)).mul(distZ);
  }

  /** Reconstruct 32-bit view-space position for half-res texel `hp` (corresponding to full-res texel `hp * 2`). */
  private viewPosHalf(hp: N, distZ: N): N {
    return this.viewPosFull(hp.mul(2), distZ);
  }

  /** Reconstruct exact 32-bit camera-relative world position from integer pixel `ip` and reversed-Z D32F depth `d`. */
  private relPosAt(ip: N, d: N): N {
    const gu = this.gu;
    const uv: N = vec2(ip).add(0.5).mul(gu.invRes);
    const ndcX: N = uv.x.mul(2).sub(1);
    const ndcY: N = float(1).sub(uv.y.mul(2));
    const distZ: N = this.linearZ(d);
    return gu.camFwd.add(gu.camRight.mul(ndcX.mul(gu.tanX))).add(gu.camUp.mul(ndcY.mul(gu.tanY))).mul(distZ);
  }

  /** Clamp normalized UV to valid integer full-res pixel coordinate for non-filterable textureLoad on depth/mask. */
  private uvToIP(uv: N): N {
    const gu = this.gu;
    return ivec2(clamp(floor(uv.mul(gu.res)), vec2(0, 0), gu.res.sub(1)));
  }

  /**
   * Jimenez (2014) progressive Karis + 13-tap downsample + 9-tap tent upsample bloom pyramid
   * (all targets HalfFloatType with depthBuffer: false). Matches Three.js BloomNode's 5-octave
   * radius and per-mip lerpBloomFactor energy weights while cutting heavy separable Gaussian work
   * and preventing single-pixel fireflies via Karis weighting on mip0.
   */
  private buildBloom(litTex: N): N {
    const invFull = this.gu.invRes;
    const invMips = this.bloomInvRes;
    const bloomFactors = [1.0, 0.8, 0.6, 0.4, 0.2].map(
      (f) => f * (1 - POST.bloomRadius) + (1.2 - f) * POST.bloomRadius,
    );
    const threshold = POST.bloomThreshold;
    const smoothWidth = 0.01;

    const highPass = (col: N): N => {
      const safeIn: N = safeVec3(col, 8);
      const v: N = luminance(safeIn);
      const alpha: N = smoothstep(threshold, threshold + smoothWidth, v);
      return safeIn.mul(alpha);
    };

    // Pass 1 (0.5x): 4-tap bilinear Karis-weighted downsample + safe luminance high-pass
    const mip0Node = Fn(() => {
      const uv: N = screenUV;
      const h: N = invFull.mul(0.5);
      const c0: N = highPass(litTex.sample(uv.add(vec2(h.x.negate(), h.y.negate()))).level(0).rgb);
      const c1: N = highPass(litTex.sample(uv.add(vec2(h.x, h.y.negate()))).level(0).rgb);
      const c2: N = highPass(litTex.sample(uv.add(vec2(h.x.negate(), h.y))).level(0).rgb);
      const c3: N = highPass(litTex.sample(uv.add(vec2(h.x, h.y))).level(0).rgb);
      const w0: N = float(1).div(float(1).add(luminance(c0)));
      const w1: N = float(1).div(float(1).add(luminance(c1)));
      const w2: N = float(1).div(float(1).add(luminance(c2)));
      const w3: N = float(1).div(float(1).add(luminance(c3)));
      const sumW: N = w0.add(w1).add(w2).add(w3);
      const avg: N = c0.mul(w0).add(c1.mul(w1)).add(c2.mul(w2)).add(c3.mul(w3)).div(max(sumW, 1e-4));
      return vec4(avg, 1);
    })();
    const mip0: N = (rtt as N)(mip0Node, null, null, { depthBuffer: false, type: HalfFloatType, resolutionScale: 0.5 });
    mip0.name = 'Bloom_Down0';

    // 13-tap Jimenez (2014) downsample helper
    const downsample13 = (src: N, tx: N, scale: number, name: string): N => {
      const node = Fn(() => {
        const uv: N = screenUV;
        const x: N = tx.x, y: N = tx.y;
        const x2: N = x.mul(2), y2: N = y.mul(2);
        const a: N = src.sample(uv.add(vec2(x2.negate(), y2.negate()))).level(0).rgb;
        const b: N = src.sample(uv.add(vec2(0, y2.negate()))).level(0).rgb;
        const c: N = src.sample(uv.add(vec2(x2, y2.negate()))).level(0).rgb;
        const d: N = src.sample(uv.add(vec2(x2.negate(), 0))).level(0).rgb;
        const e: N = src.sample(uv).level(0).rgb;
        const f: N = src.sample(uv.add(vec2(x2, 0))).level(0).rgb;
        const g: N = src.sample(uv.add(vec2(x2.negate(), y2))).level(0).rgb;
        const h: N = src.sample(uv.add(vec2(0, y2))).level(0).rgb;
        const i: N = src.sample(uv.add(vec2(x2, y2))).level(0).rgb;
        const j: N = src.sample(uv.add(vec2(x.negate(), y.negate()))).level(0).rgb;
        const k: N = src.sample(uv.add(vec2(x, y.negate()))).level(0).rgb;
        const l: N = src.sample(uv.add(vec2(x.negate(), y))).level(0).rgb;
        const m: N = src.sample(uv.add(vec2(x, y))).level(0).rgb;
        const out: N = e.mul(0.125)
          .add(a.add(c).add(g).add(i).mul(0.03125))
          .add(b.add(d).add(f).add(h).mul(0.0625))
          .add(j.add(k).add(l).add(m).mul(0.125));
        return vec4(out, 1);
      })();
      const tex: N = (rtt as N)(node, null, null, { depthBuffer: false, type: HalfFloatType, resolutionScale: scale });
      tex.name = name;
      return tex;
    };

    // Passes 2-5: progressive 13-tap downsamples (0.25x, 0.125x, 0.0625x, 0.03125x)
    const mip1 = downsample13(mip0, invMips[0], 0.25, 'Bloom_Down1');
    const mip2 = downsample13(mip1, invMips[1], 0.125, 'Bloom_Down2');
    const mip3 = downsample13(mip2, invMips[2], 0.0625, 'Bloom_Down3');
    const mip4 = downsample13(mip3, invMips[3], 0.03125, 'Bloom_Down4');

    // 9-tap Jimenez (2014) tent upsample + weighted mip accumulation
    const upsampleTent = (coarse: N, coarseTx: N, coarseW: number, fine: N, fineW: number, scale: number, name: string): N => {
      const node = Fn(() => {
        const uv: N = screenUV;
        const x: N = coarseTx.x, y: N = coarseTx.y;
        const tl: N = coarse.sample(uv.add(vec2(x.negate(), y.negate()))).level(0).rgb;
        const t: N = coarse.sample(uv.add(vec2(0, y.negate()))).level(0).rgb;
        const tr: N = coarse.sample(uv.add(vec2(x, y.negate()))).level(0).rgb;
        const l: N = coarse.sample(uv.add(vec2(x.negate(), 0))).level(0).rgb;
        const c: N = coarse.sample(uv).level(0).rgb;
        const r: N = coarse.sample(uv.add(vec2(x, 0))).level(0).rgb;
        const bl: N = coarse.sample(uv.add(vec2(x.negate(), y))).level(0).rgb;
        const b: N = coarse.sample(uv.add(vec2(0, y))).level(0).rgb;
        const br: N = coarse.sample(uv.add(vec2(x, y))).level(0).rgb;
        const tent: N = c.mul(4).add(t.add(b).add(l).add(r).mul(2)).add(tl.add(tr).add(bl).add(br)).mul(1 / 16);
        const fineCol: N = fine.sample(uv).level(0).rgb;
        const acc: N = fineCol.mul(fineW).add(coarseW === 1 ? tent : tent.mul(coarseW));
        return vec4(acc, 1);
      })();
      const tex: N = (rtt as N)(node, null, null, { depthBuffer: false, type: HalfFloatType, resolutionScale: scale });
      tex.name = name;
      return tex;
    };

    // Progressive tent upsamples (0.0625x -> 0.125x -> 0.25x -> 0.5x)
    const up3 = upsampleTent(mip4, invMips[4], bloomFactors[4], mip3, bloomFactors[3], 0.0625, 'Bloom_Up3');
    const up2 = upsampleTent(up3, invMips[3], 1, mip2, bloomFactors[2], 0.125, 'Bloom_Up2');
    const up1 = upsampleTent(up2, invMips[2], 1, mip1, bloomFactors[1], 0.25, 'Bloom_Up1');
    const up0 = upsampleTent(up1, invMips[1], 1, mip0, bloomFactors[0], 0.5, 'Bloom_Up0');

    this.bloomNodes = [mip0, mip1, mip2, mip3, mip4, up3, up2, up1, up0];
    return up0;
  }

  /**
   * Lottes FXAA 3.11 reading alpha-packed sRGB luma directly from `srgbTex.a`:
   * 5 fetches + contrast early-out skips ~75% of screen pixels immediately; diagonal fetches
   * and 6-step edge search run only on edge pixels with zero dot() luminance recomputation.
   */
  private fxaaSample(srgbTex: N): N {
    const uv0: N = screenUV;
    const inv: N = this.gu.invRes;
    const mTex: N = srgbTex.sample(uv0).level(0);
    const lM: N = mTex.a;
    const lN: N = srgbTex.sample(uv0.add(vec2(0, inv.y.negate()))).level(0).a;
    const lS: N = srgbTex.sample(uv0.add(vec2(0, inv.y))).level(0).a;
    const lW: N = srgbTex.sample(uv0.add(vec2(inv.x.negate(), 0))).level(0).a;
    const lE: N = srgbTex.sample(uv0.add(vec2(inv.x, 0))).level(0).a;

    const lMax: N = max(lM, max(max(lN, lS), max(lW, lE)));
    const lMin: N = min(lM, min(min(lN, lS), min(lW, lE)));
    const contrast: N = lMax.sub(lMin);
    const col: N = mTex.rgb.toVar();

    If(contrast.greaterThanEqual(max(float(0.0312), lMax.mul(0.063))), () => {
      const lNW: N = srgbTex.sample(uv0.add(vec2(inv.x.negate(), inv.y.negate()))).level(0).a;
      const lNE: N = srgbTex.sample(uv0.add(vec2(inv.x, inv.y.negate()))).level(0).a;
      const lSW: N = srgbTex.sample(uv0.add(vec2(inv.x.negate(), inv.y))).level(0).a;
      const lSE: N = srgbTex.sample(uv0.add(vec2(inv.x, inv.y))).level(0).a;

      const lNS: N = lN.add(lS);
      const lWE: N = lW.add(lE);
      const lNWSW: N = lNW.add(lSW);
      const lNESE: N = lNE.add(lSE);
      const lNWNE: N = lNW.add(lNE);
      const lSWSE: N = lSW.add(lSE);

      const subpixAvg: N = lNS.add(lWE).mul(2).add(lNWNE).add(lSWSE).mul(1 / 12);
      const subpixR: N = clamp(abs(subpixAvg.sub(lM)).div(max(contrast, 1e-5)), 0, 1);
      const subpixS: N = smoothstep(0, 1, subpixR);
      const pixelBlend: N = subpixS.mul(subpixS).mul(0.75);

      const edgeH: N = abs(lNS.sub(lM.mul(2))).mul(2).add(abs(lNESE.sub(lE.mul(2)))).add(abs(lNWSW.sub(lW.mul(2))));
      const edgeV: N = abs(lWE.sub(lM.mul(2))).mul(2).add(abs(lSWSE.sub(lS.mul(2)))).add(abs(lNWNE.sub(lN.mul(2))));
      const isHoriz: N = edgeH.greaterThanEqual(edgeV);

      const lPos: N = select(isHoriz, lS, lE);
      const lNeg: N = select(isHoriz, lN, lW);
      const gPos: N = abs(lPos.sub(lM));
      const gNeg: N = abs(lNeg.sub(lM));
      const useNeg: N = gPos.lessThan(gNeg);
      const stepSign: N = select(useNeg, float(-1), float(1));
      const pixelStep: N = select(isHoriz, inv.y, inv.x).mul(stepSign);
      const lOpp: N = select(useNeg, lNeg, lPos);
      const grad: N = select(useNeg, gNeg, gPos);

      const uvEdge: N = vec2(
        select(isHoriz, uv0.x, uv0.x.add(pixelStep.mul(0.5))),
        select(isHoriz, uv0.y.add(pixelStep.mul(0.5)), uv0.y),
      );
      const edgeStep: N = vec2(
        select(isHoriz, inv.x, float(0)),
        select(isHoriz, float(0), inv.y),
      );

      const edgeLuma: N = lM.add(lOpp).mul(0.5);
      const gradThresh: N = grad.mul(0.25);

      const steps = [1.0, 1.5, 2.0, 2.0, 2.0, 4.0];
      const puv: N = uvEdge.add(edgeStep.mul(steps[0])).toVar();
      const pDelta: N = srgbTex.sample(puv).level(0).a.sub(edgeLuma).toVar();
      const pDone: N = abs(pDelta).greaterThanEqual(gradThresh).toVar();
      for (let k = 1; k < steps.length; k++) {
        If(pDone.not(), () => {
          puv.addAssign(edgeStep.mul(steps[k]));
          pDelta.assign(srgbTex.sample(puv).level(0).a.sub(edgeLuma));
          pDone.assign(abs(pDelta).greaterThanEqual(gradThresh));
        });
      }
      If(pDone.not(), () => { puv.addAssign(edgeStep.mul(8.0)); });

      const nuv: N = uvEdge.sub(edgeStep.mul(steps[0])).toVar();
      const nDelta: N = srgbTex.sample(nuv).level(0).a.sub(edgeLuma).toVar();
      const nDone: N = abs(nDelta).greaterThanEqual(gradThresh).toVar();
      for (let k = 1; k < steps.length; k++) {
        If(nDone.not(), () => {
          nuv.subAssign(edgeStep.mul(steps[k]));
          nDelta.assign(srgbTex.sample(nuv).level(0).a.sub(edgeLuma));
          nDone.assign(abs(nDelta).greaterThanEqual(gradThresh));
        });
      }
      If(nDone.not(), () => { nuv.subAssign(edgeStep.mul(8.0)); });

      const pDist: N = select(isHoriz, puv.x.sub(uv0.x), puv.y.sub(uv0.y));
      const nDist: N = select(isHoriz, uv0.x.sub(nuv.x), uv0.y.sub(nuv.y));
      const pCloser: N = pDist.lessThanEqual(nDist);
      const shortestDist: N = select(pCloser, pDist, nDist);
      const deltaEnd: N = select(pCloser, pDelta, nDelta);
      const sameSign: N = deltaEnd.greaterThanEqual(0).equal(lM.sub(edgeLuma).greaterThanEqual(0));
      const edgeBlend: N = select(sameSign, float(0), float(0.5).sub(shortestDist.div(max(pDist.add(nDist), 1e-5))));

      const finalBlend: N = max(pixelBlend, edgeBlend);
      const finalUV: N = vec2(
        select(isHoriz, uv0.x, uv0.x.add(pixelStep.mul(finalBlend))),
        select(isHoriz, uv0.y.add(pixelStep.mul(finalBlend)), uv0.y),
      );
      col.assign(srgbTex.sample(finalUV).level(0).rgb);
    });

    return col;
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
    const u = this.u, mb = this.mb, gu = this.gu;
    const P = (k: string, v: number) => tweak('mb_' + k, v);
    if (tweak('mb', MOTION_BLUR.enabled) < 0.5) return colorTex.sample(screenUV);
    const TAPS = Math.max(2, Math.round(P('taps', MOTION_BLUR.taps)));
    const HALF_TAPS = Math.max(2, Math.ceil(TAPS / 2));
    const maxFrac = P('maxFrac', MOTION_BLUR.maxFrac);
    const riderIn = P('riderInner', MOTION_BLUR.riderInner), riderOut = P('riderOuter', MOTION_BLUR.riderOuter);
    const periIn = P('periInner', MOTION_BLUR.periInner), periOut = P('periOuter', MOTION_BLUR.periOuter);
    const periRiderIn = P('periRiderInner', MOTION_BLUR.periRiderInner), periRiderOut = P('periRiderOuter', MOTION_BLUR.periRiderOuter);
    const periDepth = P('periDepth', MOTION_BLUR.periDepth);
    const keepNear = P('riderDepthInner', MOTION_BLUR.riderDepthInner), keepFar = P('riderDepthOuter', MOTION_BLUR.riderDepthOuter);
    const debug = Math.round(tweak('mbDebug', 0));

    /** Radial corner fraction 0 (center) .. 1 (corner). */
    const cornerFrac = (st: N): N =>
      length(vec2(st.x.sub(0.5).mul(u.aspect), st.y.sub(0.5))).div(length(vec2(u.aspect.mul(0.5), 0.5)));

    /** The streak (UV) of pixel at `st` with relative world pos `rel`, turf flag `tf`, and corner frac `rc`. */
    const streak = (st: N, rel: N, tf: N, rc: N) => {
      const prevClip: N = u.prevVP.mul(vec4(rel, 1));
      const prevUV: N = prevClip.xy.div(max(prevClip.w, 0.001)).mul(vec2(0.5, -0.5)).add(0.5);
      const vel: N = st.sub(prevUV);
      const dr: N = length(vec2(st.x.sub(u.riderUV.x).mul(u.aspect), st.y.sub(u.riderUV.y)));
      const apart: N = smoothstep(keepNear, keepFar, abs(length(rel).sub(mb.riderDist)));
      const keepTurf: N = max(smoothstep(mb.riderScale.mul(riderIn), mb.riderScale.mul(riderOut), dr), apart);
      const keepStone: N = max(smoothstep(mb.riderScale.mul(periRiderIn), mb.riderScale.mul(periRiderOut), dr), apart);
      const k: N = mix(mb.peri.mul(smoothstep(periIn, periOut, rc)).mul(keepStone), mb.gain.mul(keepTurf), tf);
      const raw: N = vel.mul(k);
      const len: N = length(vec2(raw.x.mul(u.aspect), raw.y));
      const sat: N = float(maxFrac).div(len.add(maxFrac));
      return { v: raw.mul(sat) as N, len: len.mul(sat) as N };
    };

    // --- pass 1: `TAPS` samples across the whole streak, own kind only. Alpha carries the turf flag on.
    const pass1 = Fn(() => {
      const st: N = screenUV;
      const base: N = colorTex.sample(st).level(0);
      const out: N = vec4(safeVec3(base.rgb, 16), 0).toVar();
      If(mb.gain.add(mb.peri).greaterThan(0.0001), () => {
        const ip0: N = ivec2(floor(screenCoordinate.xy));
        const d0: N = depthTex.load(ip0).r;
        If(d0.greaterThan(SKY_DEPTH), () => {
          const tf: N = step(0.5, maskTex.load(ip0).r);
          out.w.assign(tf);
          const rc: N = cornerFrac(st);
          // Early-out center stone pixels before relPosAt + prevVP reprojection
          const needBlur: N = tf.greaterThan(0.5).or(mb.peri.greaterThan(1e-4).and(rc.greaterThan(periIn)));
          If(needBlur, () => {
            const rel0: N = this.relPosAt(ip0, d0);
            const { v, len } = streak(st, rel0, tf, rc);
            If(isNonFinite(len).not().and(len.greaterThan(mb.minFrac)), () => {
              const acc: N = vec4(0).toVar();
              If(tf.greaterThan(0.5), () => {
                // Turf path: skip depthTex.load(ipi) and relPosAt(ipi, di) completely — only opaque turf writes mask = 1
                Loop(TAPS, ({ i }: { i: N }) => {
                  const t: N = float(i).add(0.5).div(TAPS).sub(0.5);
                  const uvi: N = clamp(st.sub(v.mul(t)), vec2(0, 0), vec2(1, 1));
                  const tfI: N = step(0.5, maskTex.load(this.uvToIP(uvi)).r);
                  const ci: N = colorTex.sample(uvi).level(0);
                  const ciBad: N = isNonFinite(ci.r).or(isNonFinite(ci.g)).or(isNonFinite(ci.b));
                  const w: N = select(ciBad, float(0), tfI);
                  const cSafe: N = select(ciBad, vec3(0, 0, 0), clamp(ci.rgb, vec3(0, 0, 0), vec3(16, 16, 16)));
                  acc.addAssign(vec4(cSafe.mul(w), w));
                });
              }).Else(() => {
                // Stone path: compare linear distZ instead of 3D length(relPosAt)
                const dZc: N = this.linearZ(d0);
                Loop(TAPS, ({ i }: { i: N }) => {
                  const t: N = float(i).add(0.5).div(TAPS).sub(0.5);
                  const uvi: N = clamp(st.sub(v.mul(t)), vec2(0, 0), vec2(1, 1));
                  const ipi: N = this.uvToIP(uvi);
                  const di: N = depthTex.load(ipi).r;
                  const solidI: N = step(SKY_DEPTH, di);
                  const tfI: N = step(0.5, maskTex.load(ipi).r);
                  const ci: N = colorTex.sample(uvi).level(0);
                  const ciBad: N = isNonFinite(ci.r).or(isNonFinite(ci.g)).or(isNonFinite(ci.b));
                  const dZi: N = this.linearZ(di);
                  const dd: N = abs(dZi.sub(dZc)).div(max(dZc, 1e-3));
                  const near: N = float(1).sub(smoothstep(periDepth * 0.5, periDepth, dd));
                  const w: N = select(ciBad, float(0), solidI.mul(float(1).sub(tfI)).mul(near));
                  const cSafe: N = select(ciBad, vec3(0, 0, 0), clamp(ci.rgb, vec3(0, 0, 0), vec3(16, 16, 16)));
                  acc.addAssign(vec4(cSafe.mul(w), w));
                });
              });
              If(acc.w.greaterThan(0.5), () => { out.assign(vec4(safeVec3(acc.rgb.div(acc.w), 16), tf)); });
            });
          });
        });
      });
      return out;
    })();
    const p1: N = (rtt as N)(pass1, null, null, { depthBuffer: false });
    p1.name = 'SpeedBlur_P1';
    this.p1Node = p1;

    // --- pass 2: adaptive gap-fill across one gap of pass 1 (skipped when pass 1 already covers <= 1 px spacing)
    return Fn(() => {
      const st: N = screenUV;
      const out: N = vec4(0, 0, 0, 1).toVar();
      const dbgLen: N = float(0).toVar();
      const active: N = mb.gain.add(mb.peri).greaterThan(0.0001);
      If(active, () => {
        const a: N = p1.sample(st).level(0);
        out.assign(vec4(safeVec3(a.rgb, 16), 1));
        const ip0: N = ivec2(floor(screenCoordinate.xy));
        const d0: N = depthTex.load(ip0).r;
        If(d0.greaterThan(SKY_DEPTH), () => {
          const tf: N = step(0.5, maskTex.load(ip0).r);
          const rc: N = cornerFrac(st);
          const needBlur: N = tf.greaterThan(0.5).or(mb.peri.greaterThan(1e-4).and(rc.greaterThan(periIn)));
          If(needBlur, () => {
            const rel0: N = this.relPosAt(ip0, d0);
            const { v, len } = streak(st, rel0, tf, rc);
            dbgLen.assign(len);
            const pxLen: N = len.mul(gu.res.y);
            // Skip pass 2 completely when pass 1's TAPS samples already have <= 1 px spacing
            If(isNonFinite(len).not().and(len.greaterThan(mb.minFrac)).and(pxLen.greaterThan(TAPS)), () => {
              const acc: N = vec4(0).toVar();
              const runGap = (count: number) => {
                Loop(count, ({ i }: { i: N }) => {
                  const t: N = float(i).add(0.5).div(count).sub(0.5).div(TAPS);
                  const ai: N = p1.sample(clamp(st.sub(v.mul(t)), vec2(0, 0), vec2(1, 1))).level(0);
                  const aiBad: N = isNonFinite(ai.r).or(isNonFinite(ai.g)).or(isNonFinite(ai.b));
                  const w: N = select(aiBad, float(0), clamp(float(1).sub(abs(tf.sub(ai.a)).mul(2)), 0, 1));
                  const aSafe: N = select(aiBad, vec3(0, 0, 0), clamp(ai.rgb, vec3(0, 0, 0), vec3(16, 16, 16)));
                  acc.addAssign(vec4(aSafe.mul(w), w));
                });
              };
              If(pxLen.lessThanEqual(TAPS * 2), () => {
                runGap(HALF_TAPS);
              }).Else(() => {
                runGap(TAPS);
              });
              If(acc.w.greaterThan(0.25), () => { out.assign(vec4(safeVec3(acc.rgb.div(acc.w), 16), 1)); });
            });
          });
        });
      }).Else(() => {
        out.assign(vec4(safeVec3(colorTex.sample(st).level(0).rgb, 16), 1));
      });
      // look-dev: streak length as a heat map (red = maxFrac), `?debug=1&t.mbDebug=1`
      if (debug === 1) out.assign(vec4(mix(out.rgb.mul(0.25), vec3(1, 0.1, 0.02), clamp(dbgLen.div(maxFrac), 0, 1)), 1));
      return out;
    })();
  }

  /**
   * Ambient occlusion + one bounce of indirect light via XeGTAO half-res view-space prepass,
   * horizon gather (with turf-adaptive bounce march), separable 5H+5V bilateral denoise, and
   * fast full-res bilateral upsample + sunlit-white early-out.
   */
  private giComposite(colorIn: N, colorTex: N, depthTex: N, maskTex: N): N {
    const gu = this.gu;
    const P = (k: string, v: number) => tweak('gi_' + k, v);
    const S = Math.max(1, Math.round(P('slices', GI.slices)));
    const STEPS = Math.max(1, Math.round(P('steps', GI.steps)));
    const S_TURF = Math.max(1, Math.min(S, 2));
    const STEPS_TURF = Math.max(1, Math.min(STEPS, 4));
    const radiusFrac = P('radiusFrac', GI.radiusFrac), radiusMin = P('radiusMin', GI.radiusMin), radiusMax = P('radiusMax', GI.radiusMax);
    const pxMin = P('pxMin', GI.pxMin), pxMax = P('pxMax', GI.pxMax), pxStep = P('pxStepMin', GI.pxStepMin);
    const bias = P('horizonBias', GI.horizonBias);
    const canopy = P('groundCanopyUp', GI.groundCanopyUp);
    const sampleMax = P('giSampleMax', GI.giSampleMax);
    const crossGround = P('giCrossGround', GI.giCrossGround);
    const fromGround = P('giFromGround', GI.giFromGround);
    const classLeak = P('classLeak', GI.classLeak);
    const debug = Math.round(tweak('giDebug', 0));

    /** World (0, 1, 0) transformed into camera view space {camRight, camUp, -camFwd}. */
    const viewWorldUp = (): N => vec3(gu.camRight.y, gu.camUp.y, gu.camFwd.y.negate());

    /** 4x4 ordered (Bayer) index 0..15 of a half-res texel. */
    const bayer4 = (p: N) => {
      const b2 = (q: N) => mod(q.x.mul(2).add(q.y.mul(3)), 4);
      const lo: N = mod(p, 2);
      const hi: N = mod(floor(p.mul(0.5)), 2);
      return b2(lo).mul(4).add(b2(hi));
    };

    // --- 0. XeGTAO half-res geometry & color prepasses -----------------------------------------
    // preGeo (RGBA32F, 4 B/full-px): xyz = view-space facet normal Nv (bent toward viewWorldUp on turf),
    // w = signed linear distZ (0 on sky, +distZ on stone, -distZ on turf -> packs normal, depth, solid & mask in 1 load!).
    const preGeoNode = Fn(() => {
      const hp: N = floor(screenCoordinate.xy);
      const maxFP: N = gu.res.sub(1);
      const ffp: N = clamp(hp.mul(2), vec2(0, 0), maxFP);
      const fp: N = ivec2(ffp);
      const d0: N = depthTex.load(fp).r;
      const out: N = vec4(0, 0, 1, 0).toVar();
      If(d0.greaterThan(SKY_DEPTH), () => {
        const z0: N = safeFloat(this.linearZ(d0), 0.01, 1e5, 0);
        const Pc: N = this.viewPosFull(ffp, z0);
        const fL: N = clamp(ffp.add(vec2(-1, 0)), vec2(0, 0), maxFP);
        const fR: N = clamp(ffp.add(vec2(1, 0)), vec2(0, 0), maxFP);
        const fU: N = clamp(ffp.add(vec2(0, -1)), vec2(0, 0), maxFP);
        const fD: N = clamp(ffp.add(vec2(0, 1)), vec2(0, 0), maxFP);
        const dL: N = depthTex.load(ivec2(fL)).r;
        const dR: N = depthTex.load(ivec2(fR)).r;
        const dU: N = depthTex.load(ivec2(fU)).r;
        const dD: N = depthTex.load(ivec2(fD)).r;
        const zL: N = this.linearZ(dL);
        const zR: N = this.linearZ(dR);
        const zU: N = this.linearZ(dU);
        const zD: N = this.linearZ(dD);
        const PL: N = this.viewPosFull(fL, zL);
        const PR: N = this.viewPosFull(fR, zR);
        const PU: N = this.viewPosFull(fU, zU);
        const PD: N = this.viewPosFull(fD, zD);
        const useR: N = dR.greaterThan(SKY_DEPTH).and(dL.lessThanEqual(SKY_DEPTH).or(abs(zR.sub(z0)).lessThan(abs(zL.sub(z0)))));
        const useD: N = dD.greaterThan(SKY_DEPTH).and(dU.lessThanEqual(SKY_DEPTH).or(abs(zD.sub(z0)).lessThan(abs(zU.sub(z0)))));
        const dx: N = select(useR, PR.sub(Pc), Pc.sub(PL));
        const dy: N = select(useD, PD.sub(Pc), Pc.sub(PU));
        const nRaw: N = cross(dy, dx);
        const nLen: N = length(nRaw);
        const upV: N = viewWorldUp();
        const n0: N = select(nLen.greaterThan(1e-6), nRaw.div(max(nLen, 1e-6)), upV);
        const n1: N = select(dot(n0, Pc).greaterThan(0), n0.negate(), n0);
        const gc: N = step(0.5, maskTex.load(fp).r);
        const nMix: N = mix(n1, upV, gc.mul(canopy));
        const mLen: N = length(nMix);
        const Nv: N = select(mLen.greaterThan(1e-4), nMix.div(max(mLen, 1e-4)), upV);
        const signedZ: N = select(gc.greaterThan(0.5), z0.negate(), z0);
        out.assign(vec4(Nv, signedZ));
      });
      return out;
    })();
    const preGeo: N = (rtt as N)(preGeoNode, null, null, {
      depthBuffer: false,
      resolutionScale: 0.5,
      type: FloatType,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
    });
    preGeo.name = 'GI_PreGeo';

    // preCol (RGBA16F, 2 B/full-px): sanitized bounce radiance + turf mask at half-res (fetched only on emitting bounce taps).
    const preColNode = Fn(() => {
      const hp: N = floor(screenCoordinate.xy);
      const fp: N = ivec2(clamp(hp.mul(2), vec2(0, 0), gu.res.sub(1)));
      const col: N = safeVec3(colorTex.load(fp).rgb, sampleMax);
      const mask: N = step(0.5, maskTex.load(fp).r);
      return vec4(col, mask);
    })();
    const preCol: N = (rtt as N)(preColNode, null, null, {
      depthBuffer: false,
      resolutionScale: 0.5,
      type: HalfFloatType,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
    });
    preCol.name = 'GI_PreCol';

    // --- 1. horizon AO + bounce gather in view space (half res) --------------------------------
    const fadeStart = P('fadeStart', GI.fadeStart), fadeEnd = P('fadeEnd', GI.fadeEnd);
    const groundAO = P('groundAOStrength', GI.groundAOStrength);
    const skipTurfAO = groundAO <= 0 && debug === 0;
    const raw = Fn(() => {
      const hp: N = floor(screenCoordinate.xy);
      const ihp: N = ivec2(hp);
      const g0: N = preGeo.load(ihp);
      const distZ0: N = abs(g0.w);
      const out: N = vec4(0, 0, 0, 1).toVar();
      If(distZ0.greaterThan(1e-4), () => {
        const Pc: N = this.viewPosHalf(hp, distZ0).toVar();
        const d: N = length(Pc).toVar();
        const activeCond: N = debug > 0 ? d.greaterThan(1e-4) : d.greaterThan(1e-4).and(d.lessThan(fadeEnd + 50));
        If(activeCond, () => {
          const V: N = Pc.negate().div(max(d, 1e-4)).toVar();
          const gc: N = select(g0.w.lessThan(0), float(1), float(0)).toVar();
          const Nc: N = g0.xyz.toVar();
          const rpx: N = clamp(clamp(d.mul(radiusFrac), radiusMin, radiusMax).div(d.mul(gu.pxAngle)), pxMin, pxMax).toVar();
          const invR: N = float(1).div(rpx.mul(d).mul(gu.pxAngle)).toVar();
          const k: N = bayer4(hp).toVar();
          const n1: N = k.add(0.5).div(16);
          const n2: N = mod(k.mul(7).add(3), 16).add(0.5).div(16);
          const ao: N = float(0).toVar();
          const open: N = float(0).toVar();
          const gi: N = vec3(0).toVar();

          const runSlices = (sliceCount: number, stepCount: number, computeAO: boolean) => {
            for (let s = 0; s < sliceCount; s++) {
              const a: N = float(s).add(n1).mul(Math.PI / sliceCount);
              const ca: N = cos(a), sa: N = sin(a);
              const Tv: N = vec3(ca, sa, 0);
              const pxDir: N = vec2(ca, sa.negate()).toVar();
              const bitRaw: N = cross(Tv, V);
              const bitLen: N = length(bitRaw);
              const bit: N = select(bitLen.greaterThan(1e-4), bitRaw.div(max(bitLen, 1e-4)), vec3(1, 0, 0)).toVar();
              const tan: N = cross(bit, V);
              const projNRaw: N = Nc.sub(bit.mul(dot(Nc, bit)));
              const projNLen: N = length(projNRaw).toVar();
              const projN: N = projNRaw.div(max(projNLen, 1e-4)).toVar();
              const cosH: N = dot(projN, tan).toVar();
              const hx: N = cosH.toVar();
              const hy: N = cosH.negate().toVar();
              Loop(stepCount, ({ i }: { i: N }) => {
                const t: N = float(i).add(n2).div(stepCount);
                const dpx: N = max(t.mul(t).mul(rpx), float(i).add(n2).add(0.5).mul(pxStep));
                for (const sgn of [1, -1]) {
                  const h: N = sgn > 0 ? hx : hy;
                  const spHalf: N = hp.add(0.5).add(pxDir.mul(dpx.mul(0.5 * sgn)));
                  const inb: N = spHalf.x.greaterThanEqual(0).and(spHalf.y.greaterThanEqual(0))
                    .and(spHalf.x.lessThan(gu.halfRes.x)).and(spHalf.y.lessThan(gu.halfRes.y));
                  If(inb, () => {
                    const iq: N = ivec2(floor(spHalf) as N);
                    const gS: N = preGeo.load(iq);
                    const distZs: N = abs(gS.w);
                    If(distZs.greaterThan(1e-4), () => {
                      const Ps: N = this.viewPosHalf(vec2(iq), distZs);
                      const delta: N = Ps.sub(Pc);
                      const len: N = length(delta);
                      const L: N = delta.div(max(len, 1e-4));
                      const sH: N = dot(V, L).sub(bias);
                      const f: N = min(len.mul(invR), 1);
                      const fall: N = f.mul(f);
                      If(fall.lessThan(0.999), () => {
                        const rise: N = max(sH.sub(h), 0).mul(float(1).sub(fall));
                        If(rise.greaterThan(0.002), () => {
                          const gsT: N = select(gS.w.lessThan(0), float(1), float(0));
                          const recv: N = clamp(dot(Nc, L), 0, 1);
                          const fromW: N = mix(float(1), float(fromGround), gsT.mul(float(1).sub(gc)));
                          const crossW: N = mix(float(1), float(crossGround), gc.mul(float(1).sub(gsT)));
                          const wPre: N = rise.mul(recv).mul(crossW).mul(fromW);
                          If(wPre.greaterThan(0.0005), () => {
                            const emit: N = clamp(dot(gS.xyz, L.negate()), 0, 1);
                            If(emit.greaterThan(0.001), () => {
                              const col: N = preCol.load(iq).rgb;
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
              if (computeAO) {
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
                // Exact open integral identity: 0.25 * (oTermPos + oTermNeg) === nCos + (PI/2 - acos(cosH)) * nSin
                const oa: N = acos(clamp(cosH, -1, 1));
                open.addAssign(projNLen.mul(nCos.add(float(Math.PI * 0.5).sub(oa).mul(nSin))));
              }
            }
          };

          if (skipTurfAO) {
            // Turf-adaptive bounce march: 2 slices x 4 steps (16 taps) on turf when groundAOStrength == 0,
            // full S x STEPS (48 taps) + AO on all stone/architecture/rider.
            If(gc.greaterThan(0.5), () => {
              runSlices(S_TURF, STEPS_TURF, false);
              out.assign(vec4(safeVec3(gi.div(S_TURF), sampleMax * 2), float(1)));
            }).Else(() => {
              runSlices(S, STEPS, true);
              const aoFinal: N = clamp(ao.div(max(open, 1e-3)), 0, 1);
              out.assign(vec4(safeVec3(gi.div(S), sampleMax * 2), safeFloat(aoFinal, 0, 1, 1)));
            });
          } else {
            runSlices(S, STEPS, true);
            const aoFinal: N = clamp(ao.div(max(open, 1e-3)), 0, 1);
            out.assign(vec4(safeVec3(gi.div(S), sampleMax * 2), safeFloat(aoFinal, 0, 1, 1)));
          }
        });
      });
      return out;
    })();
    const rawTex: N = (rtt as N)(raw, null, null, {
      depthBuffer: false,
      resolutionScale: 0.5,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
    });
    rawTex.name = 'GI_Raw';

    // --- 2. separable 5H + 5V bilateral denoise (half res) -------------------------------------
    // Weights [0.5, 1, 1, 1, 0.5] (sum 4) in H then V integrate all 16 phases of the 4x4 Bayer tile with exact 1/16 weight.
    const TAPS_1D: [number, number][] = [[-2, 0.5], [-1, 1], [0, 1], [1, 1], [2, 0.5]];
    const wsAll1D = 4;
    const makeDenoise1D = (srcTex: N, dirX: number, dirY: number, name: string): N => {
      const passNode = Fn(() => {
        const hp: N = floor(screenCoordinate.xy);
        const ihp: N = ivec2(hp);
        const g0: N = preGeo.load(ihp);
        const distZ0: N = abs(g0.w);
        const out: N = vec4(0, 0, 0, 1).toVar();
        If(distZ0.greaterThan(1e-4), () => {
          const Pc: N = this.viewPosHalf(hp, distZ0).toVar();
          const d: N = length(Pc).toVar();
          const activeDen: N = debug > 0 ? d.greaterThan(1e-4) : d.greaterThan(1e-4).and(d.lessThan(fadeEnd + 50));
          If(activeDen, () => {
            const gcD: N = select(g0.w.lessThan(0), float(1), float(0)).toVar();
            const Nc: N = g0.xyz.toVar();
            const tol: N = d.mul(0.015).add(0.05).toVar();
            const v0: N = srcTex.load(ihp);
            const acc: N = v0.toVar();
            const wsum: N = float(1).toVar();
            const accP: N = v0.toVar();
            const wsumP: N = float(1).toVar();
            for (const [off, ws] of TAPS_1D) {
              if (off === 0) continue;
              const q: N = clamp(hp.add(vec2(dirX * off, dirY * off)), vec2(0, 0), gu.halfRes.sub(1));
              const iq: N = ivec2(q);
              const gq: N = preGeo.load(iq);
              const distZq: N = abs(gq.w);
              const solidQ: N = select(distZq.greaterThan(1e-4), float(1), float(0));
              const gqT: N = select(gq.w.lessThan(0), float(1), float(0));
              const sw: N = solidQ.mul(ws).mul(mix(float(1), float(classLeak), abs(gcD.sub(gqT))));
              const Pq: N = this.viewPosHalf(q, distZq);
              const pd: N = dot(Nc, Pq.sub(Pc)).div(tol);
              const wRaw: N = sw.mul(exp(pd.mul(pd).negate()));
              const w: N = select(isNonFinite(wRaw), float(0), wRaw);
              const v: N = srcTex.load(iq);
              accP.addAssign(v.mul(sw));
              wsumP.addAssign(sw);
              acc.addAssign(v.mul(w));
              wsum.addAssign(w);
            }
            const agree: N = smoothstep(0.15, 0.4, wsum.div(wsAll1D));
            const vB: N = acc.div(max(wsum, 1e-4));
            const vP: N = select(wsumP.greaterThan(1e-3), accP.div(max(wsumP, 1e-4)), vB);
            const mixed: N = mix(vP, vB, agree);
            out.assign(vec4(safeVec3(mixed.rgb, sampleMax * 2), safeFloat(mixed.a, 0, 1, 1)));
          });
        });
        return out;
      })();
      const tex: N = (rtt as N)(passNode, null, null, {
        depthBuffer: false,
        resolutionScale: 0.5,
        minFilter: NearestFilter,
        magFilter: NearestFilter,
      });
      tex.name = name;
      return tex;
    };
    const denH: N = makeDenoise1D(rawTex, 1, 0, 'GI_DenH');
    const denTex: N = makeDenoise1D(denH, 0, 1, 'GI_DenV');

    // --- 3. fast bilateral upsample + sunlit-white early-out + composite (full res) ------------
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
      const res: N = vec4(c, 1).toVar();
      if (debug > 0) res.assign(vec4(0.02, 0.03, 0.08, 1));

      // Hoist lum, sat, white BEFORE depth/upsample/haze: sunlit-white early-out skips the whole block bit-exactly.
      const lum: N = luminance(c);
      const cMax: N = max(max(max(c.r, c.g), c.b), 1e-3);
      const sat: N = cMax.sub(min(min(c.r, c.g), c.b)).div(cMax);
      const white: N = smoothstep(whiteLumLo, whiteLumHi, lum).mul(float(1).sub(smoothstep(whiteSatLo, whiteSatHi, sat)));

      const runComposite = () => {
        const fc: N = floor(screenCoordinate.xy);
        const ifc: N = ivec2(fc);
        const d0: N = depthTex.load(ifc).r;
        If(d0.greaterThan(SKY_DEPTH), () => {
          const distZ: N = this.linearZ(d0);
          const Pc: N = this.viewPosFull(fc, distZ).toVar();
          const d: N = length(Pc).toVar();
          const compCond: N = debug > 0 ? d.greaterThan(1e-4) : d.greaterThan(1e-4).and(d.lessThan(fadeEnd));
          If(compCond, () => {
            const gt: N = step(0.5, maskTex.load(ifc).r).toVar();
            const hpf: N = fc.mul(0.5);
            const h0: N = floor(hpf);
            const fr: N = hpf.sub(h0);
            const maxHR: N = gu.halfRes.sub(1);
            // Read Nc directly from half-res preGeo (reused as the [0,0] upsample tap — drops full-res normalAt!)
            const q00: N = clamp(h0, vec2(0, 0), maxHR);
            const g00: N = preGeo.load(ivec2(q00));
            const Nc: N = g00.xyz.toVar();
            const tol: N = d.mul(0.012).add(0.04).toVar();
            const acc: N = vec4(0).toVar();
            const wsum: N = float(0).toVar();
            for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
              const q: N = (ox === 0 && oy === 0) ? q00 : clamp(h0.add(vec2(ox, oy)), vec2(0, 0), maxHR);
              const iq: N = ivec2(q);
              const gq: N = (ox === 0 && oy === 0) ? g00 : preGeo.load(iq);
              const distZq: N = abs(gq.w);
              const solidQ: N = select(distZq.greaterThan(1e-4), float(1), float(0));
              const gqT: N = select(gq.w.lessThan(0), float(1), float(0));
              const Pq: N = this.viewPosHalf(q, distZq);
              const wb: N = (ox ? fr.x : float(1).sub(fr.x)).mul(oy ? fr.y : float(1).sub(fr.y)).add(0.002);
              const pd: N = dot(Nc, Pq.sub(Pc)).div(tol);
              const wd: N = exp(pd.mul(pd).negate()).add(0.01);
              const wRaw: N = wb.mul(wd).mul(solidQ.add(1e-3)).mul(mix(float(1), float(classLeak), abs(gt.sub(gqT))));
              const w: N = select(isNonFinite(wRaw), float(0), wRaw);
              acc.addAssign(denTex.load(iq).mul(w));
              wsum.addAssign(w);
            }
            const rRaw: N = select(wsum.greaterThan(1e-5), acc.div(max(wsum, 1e-5)), vec4(0, 0, 0, 1));
            const r: N = vec4(safeVec3(rRaw.rgb, sampleMax * 2), safeFloat(rRaw.a, 0, 1, 1));
            const T: N = float(1).toVar();
            If(d.greaterThan(AERIAL.hazeNear), () => {
              const camY: N = gu.camY;
              const dy: N = dot(Pc, viewWorldUp());
              const Hs = AERIAL.hazeHs;
              const ec: N = gu.hazeEc;
              const ef: N = exp(camY.add(dy).sub(aerialUniforms.h0).negate().div(Hs));
              const steep: N = abs(dy).greaterThan(0.5);
              const integ: N = select(steep, ec.sub(ef).mul(Hs).div(select(steep, dy, float(0.5))), ec);
              const tau: N = max(integ, 0).mul(d).mul(AERIAL.hazeBeta).mul(smoothstep(AERIAL.hazeNear, AERIAL.hazeFar, d));
              T.assign(max(exp(tau.negate()), AERIAL.hazeMinTransmit));
            });
            const fade: N = float(1).sub(smoothstep(fadeStart, fadeEnd, d)).mul(T);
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
      };

      if (debug === 0) {
        If(white.lessThan(0.999), runComposite);
      } else {
        runComposite();
      }
      return res;
    })();
  }

  render() {
    this.u.frame.value = (this.u.frame.value + 1) % 4096;
    const size = this.renderer.getDrawingBufferSize(this.size);
    const w = Math.max(1, size.x), h = Math.max(1, size.y);
    this.gu.res.value.set(w, h);
    this.gu.invRes.value.set(1 / w, 1 / h);
    this.gu.halfRes.value.set(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
    for (let k = 0; k < this.bloomInvRes.length; k++) {
      const scale = 0.5 ** (k + 1);
      this.bloomInvRes[k].value.set(1 / Math.max(1, Math.floor(w * scale)), 1 / Math.max(1, Math.floor(h * scale)));
    }
    const bloomActive = this.u.bloomOn.value > 0;
    for (let k = 0; k < this.bloomNodes.length; k++) this.bloomNodes[k].autoUpdate = bloomActive;

    if (this.mbOn) {
      this.updateBlur();
      if (this.p1Node) this.p1Node.autoUpdate = (this.mb.gain.value + this.mb.peri.value) > 0.0001;
    }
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
      this.gu.pxAngle.value = (2 * tanY) / h;
    }
    this.rp.render();
    if (this.trackTimestamps) {
      const shouldResolve = this.timing || this.tsSampling;
      if (shouldResolve && !this.resolving) {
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
      if (!this.timing) {
        this.tsFrame = (this.tsFrame + 1) % TS_THROTTLE_FRAMES;
        this.tsSampling = this.tsFrame === 0 && !this.resolving;
        (this.renderer.backend as unknown as { trackTimestamp: boolean }).trackTimestamp = this.tsSampling;
      }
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
    const h = Math.max(1, this.renderer.getDrawingBufferSize(this.size).y);
    this.mb.minFrac.value = tweak('mb_minPx', MOTION_BLUR.minPx) / h;
  }

  private startTiming(trackGpu: boolean) {
    const supported = this.renderer.hasFeature('timestamp-query');
    const want = this.timing || trackGpu;
    this.trackTimestamps = want && supported;
    if (this.trackTimestamps) {
      this.tsSampling = true;
      const backend = this.renderer.backend as unknown as { trackTimestamp: boolean };
      backend.trackTimestamp = true;
    }
    if (this.timing) {
      (window as unknown as { __giTiming: object }).__giTiming = { samples: [], passes: {}, enabled: supported };
    }
  }
}
