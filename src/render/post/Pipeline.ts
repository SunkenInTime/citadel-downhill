// Post chain (GAME_DESIGN §1.9): explicit single-sample scene RT pass with a lightweight 8-bit turf
// mask MRT and hardware D32F reversed-Z depth (16 B/px total), followed by a SINGLE batched
// `renderer.compute([...])` post pass containing:
//  1. SpeedBlur_P1 (0.5x, gated on active speed blur, early-outs non-turf interior before depth/color loads)
//  2. Fused GI_Prepass (0.5x -> preGeo RGBA16F + preCol RGBA16F in one dispatch)
//  3. Visibility Bitmask GTAO + one-bounce GI (0.5x, Therrien & Levesque 2023, 2 slices x 4 steps = 16 taps)
//  4. Single-pass workgroup-shared H+V bilateral denoise (0.5x, [16,16,1], 20x20 shared tile, zero GI_DenH RT)
//  5. Jimenez (2014) progressive Karis + 13-tap Down + 9-tap Tent Up bloom pyramid (9 StorageTextures from sceneRT, gated on bloomOn)
//  6. Fused Lit_Composite + SRGB_Knee (1.0x, inline adaptive SpeedBlur_P2 + sunlit-white early-out + 4-tap bilateral GI upsample
//     + haze + bloom + sRGB OETF + tanh soft-knee + alpha-packed FXAA luma -> srgbTex RGBA8Unorm directly; no litTex or separate SRGB_Knee pass)
// and finally 1 canvas QuadMesh display pass (Lottes FXAA 3.11 + IGN grain + +/-1 LSB triangular dither).
// Collapses 19 separate render passes/submits -> 3 (sceneRT -> 1 compute batch -> displayQuad).
import {
  RenderTarget, DepthTexture, StorageTexture, QuadMesh, NodeMaterial, ColorManagement,
  Matrix4, Vector2, Vector3, Color,
  UnsignedByteType, HalfFloatType, FloatType, NearestFilter, LinearFilter, ClampToEdgeWrapping,
  NoBlending, NoToneMapping,
  type WebGPURenderer, type Scene, type Camera, type PerspectiveCamera, type Texture,
} from 'three/webgpu';
import {
  Fn, mrt, output, vec4, vec3, vec2, float, int, uint, ivec2, uvec2,
  uniform, texture, textureLoad, textureStore, computeKernel,
  globalId, localId, workgroupId, invocationLocalIndex, workgroupArray, workgroupBarrier,
  countOneBits, floatBitsToUint,
  screenUV, screenCoordinate,
  max, min, exp, select, smoothstep, length, clamp, mix, sRGBTransferOETF,
  Loop, luminance, floor, cross, dot, acos, cos, sin, abs, If, mod, step,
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

/** Time-based throttle cadence (ms) for auto-DRS GPU timestamp sampling when look-dev giTiming is off. */
const TS_THROTTLE_MS = 500;

function makeStorageTex(type: any, filter: any, name: string): StorageTexture {
  const tex = new StorageTexture(1, 1);
  tex.type = type;
  tex.minFilter = filter;
  tex.magFilter = filter;
  tex.wrapS = ClampToEdgeWrapping;
  tex.wrapT = ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  (tex as N).mipmapsAutoUpdate = false;
  tex.name = name;
  return tex;
}

function setTexSize(tex: StorageTexture, w: number, h: number) {
  (tex as N).setSize(w, h);
}

/** Hardware bilinear sample at mip level 0 (safe in both compute and fragment shaders). */
const sample0 = (tex: Texture, uv: N): N => (texture(tex) as N).sample(uv).level(0);

export class Pipeline {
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
  /** Set transiently by Game.warmUp() so SpeedBlur_P1 compiles at boot even while the rider is stationary. */
  warmUpBlur = false;
  /** Per-frame camera basis, projection params, and pixel footprint for depth reconstruction + AO/GI. */
  private gu = {
    res: uniform(new Vector2(1, 1)),
    invRes: uniform(new Vector2(1, 1)),
    halfRes: uniform(new Vector2(1, 1)),
    invHalfRes: uniform(new Vector2(1, 1)),
    camRight: uniform(new Vector3(1, 0, 0)),
    camUp: uniform(new Vector3(0, 1, 0)),
    camFwd: uniform(new Vector3(0, 0, -1)),
    camNear: uniform(0.1),
    fMinusN: uniform(10000),
    nf: uniform(1000),
    tanX: uniform(0.8),
    tanY: uniform(0.46),
    /** Scene camera height (world y), for the haze transmittance. */
    camY: uniform(0),
    /** Precomputed exp(-(camY - h0) / hazeHs) so Lit_Composite skips 2M exp() calls per frame. */
    hazeEc: uniform(1),
    /** Full-resolution pixel's angular size (radians) at the centre of the view. */
    pxAngle: uniform(0.001),
  };
  /** Dimensions and inverse texel sizes for Jimenez progressive bloom mips 0..4 (0.5x .. 0.03125x). */
  private bloomRes = [
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
  ];
  private bloomInvRes = [
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
    uniform(new Vector2(1, 1)),
  ];

  private readonly renderer: WebGPURenderer;
  private readonly scene: Scene;
  private readonly camera: Camera;
  private readonly giOn: boolean;
  private readonly mbOn: boolean;
  private readonly useFxaa: boolean;

  /** Explicit scene render target + optional turf mask MRT. */
  private readonly sceneRT: RenderTarget;
  private readonly sceneMrt: N = null;

  /** Compute StorageTextures resized lazily when drawing buffer size changes. */
  private mbP1Tex: StorageTexture | null = null;
  private preGeoTex: StorageTexture | null = null;
  private preColTex: StorageTexture | null = null;
  private giRawTex: StorageTexture | null = null;
  private giDenTex: StorageTexture | null = null;
  private bloomMipTex: StorageTexture[] = [];
  private bloomUpTex: StorageTexture[] = [];
  private srgbTex: StorageTexture | null = null;

  /** Compute kernels dispatched in a single batched `renderer.compute(jobs)` call. */
  private kSpeedBlurP1: N = null;
  private kGiPrepass: N = null;
  private kGiRaw: N = null;
  private kGiDenoise: N = null;
  private kLitComposite: N = null;
  private bloomDownKernels: N[] = [];
  private bloomUpKernels: N[] = [];
  private kSrgbKnee: N = null;
  private readonly computeJobs: N[] = [];
  private readonly computeNames = new Map<number, string>();

  /** Final fullscreen display quad (FXAA + grain + dither directly to canvas). */
  private readonly displayQuad: QuadMesh;

  private readonly size = new Vector2();
  private lastW = 0;
  private lastH = 0;

  /**
   * Look-dev only (`?debug=1&t.giTiming=1`): GPU timestamp queries round every render & compute
   * pass, the per-frame total and per-pass times (ms) collected on window.__giTiming.
   */
  private readonly timing = tweak('giTiming', 0) > 0.5;
  private readonly onGpuTime?: (renderMs: number, computeMs: number) => void;
  private trackTimestamps = false;
  private resolving = false;
  private tsSampling = false;
  private lastTsMs = 0;

  constructor(
    renderer: WebGPURenderer,
    scene: Scene,
    camera: Camera,
    opts?: { trackGpu?: boolean; onGpuTime?: (renderMs: number, computeMs: number) => void },
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.onGpuTime = opts?.onGpuTime;
    this.giOn = QUALITY.gi > 0.5;
    this.mbOn = QUALITY.motionBlur > 0.5;
    this.useFxaa = QUALITY.msaa <= 1 && tweak('fxaa', 1) > 0.5;

    // --- 1. Explicit sceneRT (Submit #1) ---------------------------------------------------------
    const sceneRT = new RenderTarget(1, 1, {
      type: HalfFloatType,
      count: QUALITY.useMrt ? 2 : 1,
      samples: QUALITY.msaa,
      depthBuffer: true,
    });
    const colorTex = sceneRT.textures[0];
    colorTex.name = 'output';
    colorTex.type = HalfFloatType;
    colorTex.minFilter = LinearFilter;
    colorTex.magFilter = LinearFilter;
    colorTex.wrapS = ClampToEdgeWrapping;
    colorTex.wrapT = ClampToEdgeWrapping;
    colorTex.generateMipmaps = false;

    let maskTex: Texture | null = null;
    if (QUALITY.useMrt) {
      maskTex = sceneRT.textures[1];
      maskTex.name = 'mask';
      maskTex.type = UnsignedByteType;
      maskTex.minFilter = NearestFilter;
      maskTex.magFilter = NearestFilter;
      maskTex.wrapS = ClampToEdgeWrapping;
      maskTex.wrapT = ClampToEdgeWrapping;
      maskTex.generateMipmaps = false;

      const sceneMrt = mrt({ output, mask: vec4(0, 0, 0, 1) });
      sceneMrt.setBlendMode('mask', sceneMrt.getBlendMode('output'));
      this.sceneMrt = sceneMrt;
    }

    const depthTex = new DepthTexture(1, 1);
    depthTex.type = FloatType;
    depthTex.minFilter = NearestFilter;
    depthTex.magFilter = NearestFilter;
    depthTex.isRenderTargetTexture = true;
    depthTex.name = 'depth';
    sceneRT.depthTexture = depthTex;
    this.sceneRT = sceneRT;

    // --- 2. Batched Compute Post Kernels (Submit #2) --------------------------------------------
    if (this.mbOn && maskTex) {
      this.mbP1Tex = makeStorageTex(HalfFloatType, LinearFilter, 'SpeedBlur_P1');
      this.kSpeedBlurP1 = this.registerKernel(
        this.buildSpeedBlurP1(colorTex, depthTex, maskTex, this.mbP1Tex),
        [8, 8, 1],
        'SpeedBlur_P1',
      );
    }

    if (this.giOn && maskTex) {
      this.preGeoTex = makeStorageTex(HalfFloatType, NearestFilter, 'GI_PreGeo');
      this.preColTex = makeStorageTex(HalfFloatType, NearestFilter, 'GI_PreCol');
      this.giRawTex = makeStorageTex(HalfFloatType, NearestFilter, 'GI_Raw');
      this.giDenTex = makeStorageTex(HalfFloatType, NearestFilter, 'GI_Den');

      this.kGiPrepass = this.registerKernel(
        this.buildGiPrepass(colorTex, depthTex, maskTex, this.preGeoTex, this.preColTex),
        [8, 8, 1],
        'GI_Prepass',
      );
      this.kGiRaw = this.registerKernel(
        this.buildGiRaw(this.preGeoTex, this.preColTex, this.giRawTex),
        [8, 8, 1],
        'GI_Raw',
      );
      this.kGiDenoise = this.registerKernel(
        this.buildGiDenoise(this.preGeoTex, this.giRawTex, this.giDenTex),
        [16, 16, 1],
        'GI_Denoise',
      );
    }

    // Bright pixels above bloomThreshold (1.02) already take zero AO/GI via whiteLum/highlight fade,
    // so Bloom reads directly from sceneRT.textures[0] and runs BEFORE Lit_Composite, letting
    // Lit_Composite fuse bloom + sRGB OETF + tanh knee + FXAA luma directly into srgbTex (RGBA8Unorm).
    const bloomOutTex = this.buildBloom(colorTex);

    if ((this.giOn || this.mbOn) && maskTex) {
      this.srgbTex = makeStorageTex(UnsignedByteType, LinearFilter, 'Lit_SRGB');
      this.kLitComposite = this.registerKernel(
        this.buildLitComposite(colorTex, depthTex, maskTex, bloomOutTex, this.srgbTex),
        [8, 8, 1],
        'Lit_Composite',
      );
    } else if (this.useFxaa) {
      this.srgbTex = makeStorageTex(UnsignedByteType, LinearFilter, 'SRGB_Knee');
      this.kSrgbKnee = this.registerKernel(
        this.buildSrgbKnee(colorTex, bloomOutTex, this.srgbTex),
        [8, 8, 1],
        'SRGB_Knee',
      );
    }

    // --- 3. Final Display Render Pass (Submit #3) -----------------------------------------------
    const displayFrag = this.buildDisplay(colorTex, bloomOutTex);
    const displayMat = new NodeMaterial();
    displayMat.name = 'DisplayQuad';
    displayMat.depthTest = false;
    displayMat.depthWrite = false;
    displayMat.blending = NoBlending;
    displayMat.fragmentNode = displayFrag;
    this.displayQuad = new QuadMesh(displayMat);
    this.displayQuad.name = 'DisplayQuad';

    this.startTiming(Boolean(opts?.trackGpu));
  }

  private registerKernel(fnNode: N, workgroupSize: [number, number, number], name: string): N {
    const k: N = computeKernel(fnNode, workgroupSize);
    k.dispatchSize = [1, 1, 1];
    k.name = name;
    this.computeNames.set(k.id, name);
    return k;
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

  /** World (0, 1, 0) transformed into camera view space {camRight, camUp, -camFwd}. */
  private viewWorldUp(): N {
    const gu = this.gu;
    return vec3(gu.camRight.y, gu.camUp.y, gu.camFwd.y.negate());
  }

  /** Shared speed-blur parameter helpers used by both SpeedBlur_P1 and inline SpeedBlur_P2. */
  private getSpeedBlurParams() {
    const P = (k: string, v: number) => tweak('mb_' + k, v);
    const TAPS = Math.max(2, Math.round(P('taps', MOTION_BLUR.taps)));
    return {
      TAPS,
      HALF_TAPS: Math.max(2, Math.ceil(TAPS / 2)),
      maxFrac: P('maxFrac', MOTION_BLUR.maxFrac),
      riderIn: P('riderInner', MOTION_BLUR.riderInner),
      riderOut: P('riderOuter', MOTION_BLUR.riderOuter),
      periIn: P('periInner', MOTION_BLUR.periInner),
      periOut: P('periOuter', MOTION_BLUR.periOuter),
      periRiderIn: P('periRiderInner', MOTION_BLUR.periRiderInner),
      periRiderOut: P('periRiderOuter', MOTION_BLUR.periRiderOuter),
      periDepth: P('periDepth', MOTION_BLUR.periDepth),
      keepNear: P('riderDepthInner', MOTION_BLUR.riderDepthInner),
      keepFar: P('riderDepthOuter', MOTION_BLUR.riderDepthOuter),
      debug: Math.round(tweak('mbDebug', 0)),
    };
  }

  /** Radial corner fraction 0 (center) .. 1 (corner). */
  private cornerFrac(st: N): N {
    const u = this.u;
    return length(vec2(st.x.sub(0.5).mul(u.aspect), st.y.sub(0.5))).div(length(vec2(u.aspect.mul(0.5), 0.5)));
  }

  /** Streak (UV) of pixel at `st` with relative world pos `rel`, turf flag `tf`, and corner frac `rc`. */
  private streakOf(
    st: N, rel: N, tf: N, rc: N,
    p: ReturnType<Pipeline['getSpeedBlurParams']>,
  ) {
    const u = this.u, mb = this.mb;
    const prevClip: N = u.prevVP.mul(vec4(rel, 1));
    const prevUV: N = prevClip.xy.div(max(prevClip.w, 0.001)).mul(vec2(0.5, -0.5)).add(0.5);
    const vel: N = st.sub(prevUV);
    const dr: N = length(vec2(st.x.sub(u.riderUV.x).mul(u.aspect), st.y.sub(u.riderUV.y)));
    const apart: N = smoothstep(p.keepNear, p.keepFar, abs(length(rel).sub(mb.riderDist)));
    const keepTurf: N = max(smoothstep(mb.riderScale.mul(p.riderIn), mb.riderScale.mul(p.riderOut), dr), apart);
    const keepStone: N = max(smoothstep(mb.riderScale.mul(p.periRiderIn), mb.riderScale.mul(p.periRiderOut), dr), apart);
    const k: N = mix(mb.peri.mul(smoothstep(p.periIn, p.periOut, rc)).mul(keepStone), mb.gain.mul(keepTurf), tf);
    const raw: N = vel.mul(k);
    const len: N = length(vec2(raw.x.mul(u.aspect), raw.y));
    const sat: N = float(p.maxFrac).div(len.add(p.maxFrac));
    return { v: raw.mul(sat) as N, len: len.mul(sat) as N };
  }

  /**
   * Compute Kernel 1 (0.5x, [8,8,1]): Half-res SpeedBlur Pass 1 -> mbP1Tex (RGBA16F, LinearFilter).
   * Encodes surface class in alpha (+1 turf, -1 peripheral stone, 0 unblurred/invalid) and skips
   * depth/color loads for non-turf interior pixels and sky.
   */
  private buildSpeedBlurP1(colorTex: Texture, depthTex: DepthTexture, maskTex: Texture, dstTex: StorageTexture): N {
    const gu = this.gu, mb = this.mb;
    const p = this.getSpeedBlurParams();
    return Fn(() => {
      const gx: N = globalId.x;
      const gy: N = globalId.y;
      If(gx.lessThan(uint(gu.halfRes.x)).and(gy.lessThan(uint(gu.halfRes.y))), () => {
        const out: N = vec4(0, 0, 0, 0).toVar();
        const st: N = vec2(float(gx), float(gy)).add(0.5).mul(gu.invHalfRes);
        const rc: N = this.cornerFrac(st);
        const isPeri: N = mb.peri.greaterThan(1e-4).and(rc.greaterThan(p.periIn));
        If(mb.gain.greaterThan(1e-4).or(isPeri), () => {
          const ip0: N = this.uvToIP(st);
          const tf: N = step(0.5, textureLoad(maskTex, ip0).r);
          const needBlur: N = tf.greaterThan(0.5).or(isPeri);
          If(needBlur, () => {
            const d0: N = textureLoad(depthTex, ip0).r;
            If(d0.greaterThan(SKY_DEPTH), () => {
              const rel0: N = this.relPosAt(ip0, d0);
              const { v, len } = this.streakOf(st, rel0, tf, rc, p);
              const pxLen: N = len.mul(gu.res.y);
              If(isNonFinite(len).not().and(len.greaterThan(mb.minFrac)).and(pxLen.greaterThan(1.0)), () => {
                const acc: N = vec4(0).toVar();
                If(tf.greaterThan(0.5), () => {
                  Loop(p.TAPS, ({ i }: { i: N }) => {
                    const t: N = float(i).add(0.5).div(p.TAPS).sub(0.5);
                    const uvi: N = clamp(st.sub(v.mul(t)), vec2(0, 0), vec2(1, 1));
                    const tfI: N = step(0.5, textureLoad(maskTex, this.uvToIP(uvi)).r);
                    const ci: N = sample0(colorTex, uvi);
                    const ciBad: N = isNonFinite(ci.r).or(isNonFinite(ci.g)).or(isNonFinite(ci.b));
                    const w: N = select(ciBad, float(0), tfI);
                    const cSafe: N = select(ciBad, vec3(0, 0, 0), clamp(ci.rgb, vec3(0, 0, 0), vec3(16, 16, 16)));
                    acc.addAssign(vec4(cSafe.mul(w), w));
                  });
                }).Else(() => {
                  const dZc: N = this.linearZ(d0);
                  Loop(p.TAPS, ({ i }: { i: N }) => {
                    const t: N = float(i).add(0.5).div(p.TAPS).sub(0.5);
                    const uvi: N = clamp(st.sub(v.mul(t)), vec2(0, 0), vec2(1, 1));
                    const ipi: N = this.uvToIP(uvi);
                    const di: N = textureLoad(depthTex, ipi).r;
                    const solidI: N = step(SKY_DEPTH, di);
                    const tfI: N = step(0.5, textureLoad(maskTex, ipi).r);
                    const ci: N = sample0(colorTex, uvi);
                    const ciBad: N = isNonFinite(ci.r).or(isNonFinite(ci.g)).or(isNonFinite(ci.b));
                    const dZi: N = this.linearZ(di);
                    const dd: N = abs(dZi.sub(dZc)).div(max(dZc, 1e-3));
                    const near: N = float(1).sub(smoothstep(p.periDepth * 0.5, p.periDepth, dd));
                    const w: N = select(ciBad, float(0), solidI.mul(float(1).sub(tfI)).mul(near));
                    const cSafe: N = select(ciBad, vec3(0, 0, 0), clamp(ci.rgb, vec3(0, 0, 0), vec3(16, 16, 16)));
                    acc.addAssign(vec4(cSafe.mul(w), w));
                  });
                });
                const cls: N = select(tf.greaterThan(0.5), float(1), float(-1));
                If(acc.w.greaterThan(0.5), () => { out.assign(vec4(safeVec3(acc.rgb.div(acc.w), 16), cls)); });
              });
            });
          });
        });
        textureStore(dstTex, uvec2(gx, gy), out).toWriteOnly();
      });
    })();
  }

  /** Compute Kernel 2 (0.5x, [8,8,1]): Fused GI prepass -> preGeoTex (RGBA16F) + preColTex (RGBA16F). */
  private buildGiPrepass(
    colorTex: Texture,
    depthTex: DepthTexture,
    maskTex: Texture,
    preGeoTex: StorageTexture,
    preColTex: StorageTexture,
  ): N {
    const gu = this.gu;
    const canopy = tweak('gi_groundCanopyUp', GI.groundCanopyUp);
    const sampleMax = tweak('gi_giSampleMax', GI.giSampleMax);
    return Fn(() => {
      const gx: N = globalId.x;
      const gy: N = globalId.y;
      If(gx.lessThan(uint(gu.halfRes.x)).and(gy.lessThan(uint(gu.halfRes.y))), () => {
        const hp: N = vec2(float(gx), float(gy));
        const maxFP: N = gu.res.sub(1);
        const ffp: N = clamp(hp.mul(2), vec2(0, 0), maxFP);
        const fp: N = ivec2(ffp);
        const d0: N = textureLoad(depthTex, fp).r;
        const gc: N = step(0.5, textureLoad(maskTex, fp).r);
        const col: N = safeVec3(textureLoad(colorTex, fp).rgb, sampleMax);
        const outGeo: N = vec4(0, 0, 1, 0).toVar();
        If(d0.greaterThan(SKY_DEPTH), () => {
          // Clamp signedDistZ well inside IEEE-754 f16 finite range ([-65504, 65504]).
          const z0: N = safeFloat(this.linearZ(d0), 0.01, 60000, 0);
          const Pc: N = this.viewPosFull(ffp, z0);
          const fL: N = clamp(ffp.add(vec2(-1, 0)), vec2(0, 0), maxFP);
          const fR: N = clamp(ffp.add(vec2(1, 0)), vec2(0, 0), maxFP);
          const fU: N = clamp(ffp.add(vec2(0, -1)), vec2(0, 0), maxFP);
          const fD: N = clamp(ffp.add(vec2(0, 1)), vec2(0, 0), maxFP);
          const dL: N = textureLoad(depthTex, ivec2(fL)).r;
          const dR: N = textureLoad(depthTex, ivec2(fR)).r;
          const dU: N = textureLoad(depthTex, ivec2(fU)).r;
          const dD: N = textureLoad(depthTex, ivec2(fD)).r;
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
          const upV: N = this.viewWorldUp();
          const n0: N = select(nLen.greaterThan(1e-6), nRaw.div(max(nLen, 1e-6)), upV);
          const n1: N = select(dot(n0, Pc).greaterThan(0), n0.negate(), n0);
          const nMix: N = mix(n1, upV, gc.mul(canopy));
          const mLen: N = length(nMix);
          const Nv: N = select(mLen.greaterThan(1e-4), nMix.div(max(mLen, 1e-4)), upV);
          const signedZ: N = select(gc.greaterThan(0.5), z0.negate(), z0);
          outGeo.assign(vec4(Nv, signedZ));
        });
        const dstCoord: N = uvec2(gx, gy);
        textureStore(preGeoTex, dstCoord, outGeo).toWriteOnly();
        textureStore(preColTex, dstCoord, vec4(col, gc)).toWriteOnly();
      });
    })();
  }

  /**
   * Compute Kernel 3 (0.5x, [8,8,1]): Visibility Bitmask GTAO (Therrien & Levesque 2023) + one-bounce GI.
   * Stone uses S=2 slices x STEPS=4 steps x 2 sides = 16 taps (3x fewer than 48-tap horizon GTAO)
   * with a cosine-weighted 32-bit sector bitmask and finite view-space thickness so thin merlons
   * and the rider cast zero dark halos; turf keeps the lightweight 16-tap bounce-only march.
   */
  private buildGiRaw(preGeoTex: StorageTexture, preColTex: StorageTexture, giRawTex: StorageTexture): N {
    const gu = this.gu;
    const P = (k: string, v: number) => tweak('gi_' + k, v);
    const S_VB = Math.max(1, Math.round(P('vbSlices', 2)));
    const STEPS_VB = Math.max(1, Math.round(P('vbSteps', 4)));
    const S_TURF = 2;
    const STEPS_TURF = 4;
    const radiusFrac = P('radiusFrac', GI.radiusFrac);
    const radiusMin = P('radiusMin', GI.radiusMin);
    const radiusMax = P('radiusMax', GI.radiusMax);
    const pxMin = P('pxMin', GI.pxMin);
    const pxMax = P('pxMax', GI.pxMax);
    const pxStep = P('pxStepMin', GI.pxStepMin);
    const bias = P('horizonBias', GI.horizonBias);
    const sampleMax = P('giSampleMax', GI.giSampleMax);
    const crossGround = P('giCrossGround', GI.giCrossGround);
    const fromGround = P('giFromGround', GI.giFromGround);
    const fadeEnd = P('fadeEnd', GI.fadeEnd);
    const groundAO = P('groundAOStrength', GI.groundAOStrength);
    const debug = Math.round(tweak('giDebug', 0));
    const skipTurfAO = groundAO <= 0 && debug === 0;
    const HALF_PI = Math.PI * 0.5;

    /** 4x4 ordered (Bayer) index 0..15 of a half-res texel. */
    const bayer4 = (p: N) => {
      const b2 = (q: N) => mod(q.x.mul(2).add(q.y.mul(3)), 4);
      const lo: N = mod(p, 2);
      const hi: N = mod(floor(p.mul(0.5)), 2);
      return b2(lo).mul(4).add(b2(hi));
    };

    return Fn(() => {
      const gx: N = globalId.x;
      const gy: N = globalId.y;
      If(gx.lessThan(uint(gu.halfRes.x)).and(gy.lessThan(uint(gu.halfRes.y))), () => {
        const hp: N = vec2(float(gx), float(gy));
        const ihp: N = ivec2(int(gx), int(gy));
        const g0: N = textureLoad(preGeoTex, ihp);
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

            /** Visibility Bitmask GTAO (stone, or all surfaces when groundAO > 0). */
            const runVisibilityBitmask = () => {
              const aoSum: N = float(0).toVar();
              const openSum: N = float(0).toVar();
              const gi: N = vec3(0).toVar();
              const thick: N = clamp(d.mul(0.04), 0.2, 1.5).toVar();

              for (let s = 0; s < S_VB; s++) {
                const a: N = float(s).add(n1).mul(Math.PI / S_VB);
                const ca: N = cos(a), sa: N = sin(a);
                const Tv: N = vec3(ca, sa, 0);
                const pxDir: N = vec2(ca, sa.negate()).toVar();
                // Orthonormal slice basis (T along +Tv perp to V, B = V x T normal to slice plane).
                const tRaw: N = Tv.sub(V.mul(dot(Tv, V)));
                const T: N = tRaw.div(max(length(tRaw), 1e-4)).toVar();
                const B: N = cross(V, T);
                const projNRaw: N = Nc.sub(B.mul(dot(Nc, B)));
                const projNLen: N = length(projNRaw).toVar();
                const projN: N = projNRaw.div(max(projNLen, 1e-4));
                const cosN: N = clamp(dot(projN, V), -1, 1);
                const sinN: N = dot(projN, T);
                const nAngle: N = select(sinN.greaterThanEqual(0), acos(cosN), acos(cosN).negate()).toVar();
                const bitmask: N = uint(0).toVar();

                Loop(STEPS_VB, ({ i }: { i: N }) => {
                  const t: N = float(i).add(n2).div(STEPS_VB);
                  const dpx: N = max(t.mul(t).mul(rpx), float(i).add(n2).add(0.5).mul(pxStep));
                  for (const sgn of [1, -1]) {
                    const spHalf: N = hp.add(0.5).add(pxDir.mul(dpx.mul(0.5 * sgn)));
                    const inb: N = spHalf.x.greaterThanEqual(0).and(spHalf.y.greaterThanEqual(0))
                      .and(spHalf.x.lessThan(gu.halfRes.x)).and(spHalf.y.lessThan(gu.halfRes.y));
                    If(inb, () => {
                      const iq: N = ivec2(floor(spHalf) as N);
                      const gS: N = textureLoad(preGeoTex, iq);
                      const distZs: N = abs(gS.w);
                      If(distZs.greaterThan(1e-4), () => {
                        const Ps: N = this.viewPosHalf(vec2(iq), distZs);
                        const deltaF: N = Ps.sub(Pc);
                        const lenF: N = length(deltaF);
                        const f: N = min(lenF.mul(invR), 1);
                        const fall: N = f.mul(f);
                        If(fall.lessThan(0.999), () => {
                          const Lf: N = deltaF.div(max(lenF, 1e-4));
                          const deltaB: N = deltaF.sub(V.mul(thick));
                          const Lb: N = deltaB.div(max(length(deltaB), 1e-4));
                          const angF: N = acos(clamp(dot(Lf, V).sub(bias), -1, 1));
                          const angB: N = acos(clamp(dot(Lb, V).sub(bias), -1, 1));
                          // Map occluder arc into cosine-weighted hemisphere CDF u(phi) = 0.5*(sin(phi)+1) in [0,1].
                          const thetaLo: N = sgn > 0 ? angF : angB.negate();
                          const thetaHi: N = sgn > 0 ? angB : angF.negate();
                          const phiLo: N = clamp(thetaLo.sub(nAngle), -HALF_PI, HALF_PI);
                          const phiHi: N = clamp(thetaHi.sub(nAngle), -HALF_PI, HALF_PI);
                          const uLo0: N = sin(phiLo).mul(0.5).add(0.5);
                          const uHi0: N = sin(phiHi).mul(0.5).add(0.5);
                          // Smoothly shrink arc toward horizon as sample approaches radius edge.
                          const uLo: N = sgn > 0 ? mix(uLo0, uHi0, fall) : uLo0;
                          const uHi: N = sgn > 0 ? uHi0 : mix(uHi0, uLo0, fall);

                          const startBit: N = uint(clamp(floor(uLo.mul(32.0).add(0.5)), 0.0, 32.0));
                          const endBit: N = uint(clamp(floor(uHi.mul(32.0).add(0.5)), 0.0, 32.0));
                          const bitCount: N = select(endBit.greaterThan(startBit), endBit.sub(startBit), uint(0));
                          // WGSL shift amounts strictly in [0, 31] (never shift by 32).
                          const shiftA: N = startBit.min(uint(31));
                          const shiftR: N = uint(32).sub(bitCount.max(uint(1)));
                          const sampleMask: N = select(
                            bitCount.greaterThan(uint(0)),
                            uint(0xffffffff).shiftRight(shiftR).shiftLeft(shiftA),
                            uint(0),
                          );
                          const newBits: N = sampleMask.bitAnd(bitmask.bitNot());
                          const newCount: N = countOneBits(newBits);
                          If(newCount.greaterThan(uint(0)), () => {
                            const vis: N = float(newCount).div(32.0);
                            const gsT: N = select(gS.w.lessThan(0), float(1), float(0));
                            const fromW: N = mix(float(1), float(fromGround), gsT.mul(float(1).sub(gc)));
                            const crossW: N = mix(float(1), float(crossGround), gc.mul(float(1).sub(gsT)));
                            const wPre: N = vis.mul(crossW).mul(fromW);
                            If(wPre.greaterThan(0.0005), () => {
                              const emit: N = clamp(dot(gS.xyz, Lf.negate()), 0, 1);
                              If(emit.greaterThan(0.001), () => {
                                const col: N = textureLoad(preColTex, iq).rgb;
                                gi.addAssign(col.mul(wPre.mul(emit)));
                              });
                            });
                            bitmask.assign(bitmask.bitOr(sampleMask));
                          });
                        });
                      });
                    });
                  }
                });

                const setBits: N = countOneBits(bitmask);
                const sliceAO: N = float(1).sub(float(setBits).div(32.0));
                aoSum.addAssign(projNLen.mul(sliceAO));
                openSum.addAssign(projNLen);
              }

              const aoFinal: N = clamp(aoSum.div(max(openSum, 1e-3)), 0, 1);
              out.assign(vec4(safeVec3(gi.div(S_VB), sampleMax * 2), safeFloat(aoFinal, 0, 1, 1)));
            };

            /** Lightweight turf bounce-only march (2 slices x 4 steps x 2 sides = 16 taps, AO = 1). */
            const runTurfBounce = () => {
              const gi: N = vec3(0).toVar();
              for (let s = 0; s < S_TURF; s++) {
                const a: N = float(s).add(n1).mul(Math.PI / S_TURF);
                const ca: N = cos(a), sa: N = sin(a);
                const Tv: N = vec3(ca, sa, 0);
                const pxDir: N = vec2(ca, sa.negate()).toVar();
                const bitRaw: N = cross(Tv, V);
                const bitLen: N = length(bitRaw);
                const bit: N = select(bitLen.greaterThan(1e-4), bitRaw.div(max(bitLen, 1e-4)), vec3(1, 0, 0));
                const tan: N = cross(bit, V);
                const projNRaw: N = Nc.sub(bit.mul(dot(Nc, bit)));
                const projN: N = projNRaw.div(max(length(projNRaw), 1e-4));
                const cosH: N = dot(projN, tan);
                const hx: N = cosH.toVar();
                const hy: N = cosH.negate().toVar();
                Loop(STEPS_TURF, ({ i }: { i: N }) => {
                  const t: N = float(i).add(n2).div(STEPS_TURF);
                  const dpx: N = max(t.mul(t).mul(rpx), float(i).add(n2).add(0.5).mul(pxStep));
                  for (const sgn of [1, -1]) {
                    const h: N = sgn > 0 ? hx : hy;
                    const spHalf: N = hp.add(0.5).add(pxDir.mul(dpx.mul(0.5 * sgn)));
                    const inb: N = spHalf.x.greaterThanEqual(0).and(spHalf.y.greaterThanEqual(0))
                      .and(spHalf.x.lessThan(gu.halfRes.x)).and(spHalf.y.lessThan(gu.halfRes.y));
                    If(inb, () => {
                      const iq: N = ivec2(floor(spHalf) as N);
                      const gS: N = textureLoad(preGeoTex, iq);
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
                                const col: N = textureLoad(preColTex, iq).rgb;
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
              }
              out.assign(vec4(safeVec3(gi.div(S_TURF), sampleMax * 2), float(1)));
            };

            if (skipTurfAO) {
              If(gc.greaterThan(0.5), runTurfBounce).Else(runVisibilityBitmask);
            } else {
              runVisibilityBitmask();
            }
          });
        });

        textureStore(giRawTex, uvec2(gx, gy), out).toWriteOnly();
      });
    })();
  }

  /**
   * Compute Kernel 4 (0.5x, [16,16,1]): Single-pass workgroup-shared H+V 5-tap bilateral denoise.
   * Collaboratively loads a 20x20 tile (16x16 core + 2-px apron) into 12,800 B of workgroup shared
   * memory (`shGeo` + `shVal`), runs 5-tap H into registers, writes back to `shVal`, then runs 5-tap
   * V and stores directly to `giDenTex` — eliminating `GI_DenH` and cutting global reads ~5x.
   */
  private buildGiDenoise(preGeoTex: StorageTexture, giRawTex: StorageTexture, giDenTex: StorageTexture): N {
    const gu = this.gu;
    const P = (k: string, v: number) => tweak('gi_' + k, v);
    const fadeEnd = P('fadeEnd', GI.fadeEnd);
    const classLeak = P('classLeak', GI.classLeak);
    const sampleMax = P('giSampleMax', GI.giSampleMax);
    const debug = Math.round(tweak('giDebug', 0));
    const TAPS_1D: [number, number][] = [[-2, 0.5], [-1, 1], [1, 1], [2, 0.5]];
    const wsAll1D = 4;

    const shGeo: N = workgroupArray('vec4', 400);
    const shVal: N = workgroupArray('vec4', 400);

    return Fn(() => {
      const gx: N = globalId.x;
      const gy: N = globalId.y;
      const lx: N = localId.x;
      const ly: N = localId.y;
      const tid: N = invocationLocalIndex;
      const wgOrigin: N = ivec2(int(workgroupId.x.mul(uint(16))), int(workgroupId.y.mul(uint(16))));
      const maxHR: N = ivec2(int(max(gu.halfRes.x.sub(1), 0)), int(max(gu.halfRes.y.sub(1), 0)));

      // --- Phase 1: Collaborative load of 20x20 = 400 texels (256 threads: 0..255 + 256..399) ---
      const ty0: N = tid.div(uint(20));
      const tx0: N = tid.sub(ty0.mul(uint(20)));
      const sp0: N = wgOrigin.add(ivec2(int(tx0).sub(int(2)), int(ty0).sub(int(2)))).clamp(ivec2(0, 0), maxHR);
      shGeo.element(tid).assign(textureLoad(preGeoTex, sp0));
      shVal.element(tid).assign(textureLoad(giRawTex, sp0));

      const idx2: N = tid.add(uint(256));
      If(idx2.lessThan(uint(400)), () => {
        const ty1: N = idx2.div(uint(20));
        const tx1: N = idx2.sub(ty1.mul(uint(20)));
        const sp1: N = wgOrigin.add(ivec2(int(tx1).sub(int(2)), int(ty1).sub(int(2)))).clamp(ivec2(0, 0), maxHR);
        shGeo.element(idx2).assign(textureLoad(preGeoTex, sp1));
        shVal.element(idx2).assign(textureLoad(giRawTex, sp1));
      });

      // Barrier #1 (top-level): all 400 tile texels loaded into shared memory.
      workgroupBarrier();

      /** Run 5-tap 1D bilateral filter from shared memory at shared coordinate `(sx, sy)` along `(dirX, dirY)`. */
      const filter1D = (sx: N, sy: N, dirX: number, dirY: number): N => {
        const cIdx: N = sy.mul(uint(20)).add(sx);
        const g0: N = shGeo.element(cIdx);
        const distZ0: N = abs(g0.w);
        const out: N = vec4(0, 0, 0, 1).toVar();
        If(distZ0.greaterThan(1e-4), () => {
          const hpC: N = vec2(wgOrigin.add(ivec2(int(sx).sub(int(2)), int(sy).sub(int(2)))).clamp(ivec2(0, 0), maxHR));
          const Pc: N = this.viewPosHalf(hpC, distZ0).toVar();
          const d: N = length(Pc).toVar();
          const activeDen: N = debug > 0 ? d.greaterThan(1e-4) : d.greaterThan(1e-4).and(d.lessThan(fadeEnd + 50));
          If(activeDen, () => {
            const gcD: N = select(g0.w.lessThan(0), float(1), float(0)).toVar();
            const Nc: N = g0.xyz.toVar();
            const tol: N = d.mul(0.015).add(0.05).toVar();
            const v0: N = shVal.element(cIdx);
            const acc: N = v0.toVar();
            const wsum: N = float(1).toVar();
            const accP: N = v0.toVar();
            const wsumP: N = float(1).toVar();
            for (const [off, ws] of TAPS_1D) {
              const qx: N = dirX !== 0 ? uint(int(sx).add(int(dirX * off))) : sx;
              const qy: N = dirY !== 0 ? uint(int(sy).add(int(dirY * off))) : sy;
              const qIdx: N = qy.mul(uint(20)).add(qx);
              const gq: N = shGeo.element(qIdx);
              const distZq: N = abs(gq.w);
              const solidQ: N = select(distZq.greaterThan(1e-4), float(1), float(0));
              const gqT: N = select(gq.w.lessThan(0), float(1), float(0));
              const sw: N = solidQ.mul(ws).mul(mix(float(1), float(classLeak), abs(gcD.sub(gqT))));
              const qHp: N = vec2(wgOrigin.add(ivec2(int(qx).sub(int(2)), int(qy).sub(int(2)))).clamp(ivec2(0, 0), maxHR));
              const Pq: N = this.viewPosHalf(qHp, distZq);
              const pd: N = dot(Nc, Pq.sub(Pc)).div(tol);
              const wRaw: N = sw.mul(exp(pd.mul(pd).negate()));
              const w: N = select(isNonFinite(wRaw), float(0), wRaw);
              const v: N = shVal.element(qIdx);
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
      };

      // --- Phase 2: 5-tap horizontal bilateral pass into registers (covers all 20 rows for cols 2..17) ---
      const sx: N = lx.add(uint(2));
      const hRes1: N = filter1D(sx, ly, 1, 0).toVar();
      const hRes2: N = vec4(0, 0, 0, 1).toVar();
      If(ly.lessThan(uint(4)), () => {
        hRes2.assign(filter1D(sx, ly.add(uint(16)), 1, 0));
      });

      // Barrier #2 (top-level): finish all reads of raw `shVal` before writing H-filtered values back.
      workgroupBarrier();

      shVal.element(ly.mul(uint(20)).add(sx)).assign(hRes1);
      If(ly.lessThan(uint(4)), () => {
        shVal.element(ly.add(uint(16)).mul(uint(20)).add(sx)).assign(hRes2);
      });

      // Barrier #3 (top-level): all 20 H-filtered rows visible in `shVal` for V pass.
      workgroupBarrier();

      // --- Phase 3: 5-tap vertical bilateral pass + store for in-bounds threads ---
      If(gx.lessThan(uint(gu.halfRes.x)).and(gy.lessThan(uint(gu.halfRes.y))), () => {
        const sy: N = ly.add(uint(2));
        const vOut: N = filter1D(sx, sy, 0, 1);
        textureStore(giDenTex, uvec2(gx, gy), vOut).toWriteOnly();
      });
    })();
  }

  /**
   * Compute Kernel 6 (1.0x, [8,8,1]): Inline adaptive SpeedBlur_P2 + sunlit-white early-out +
   * 4-tap bilateral GI upsample + aerial haze + multi-bounce/cobalt AO & GI + fused bloom +
   * sRGB OETF + tanh soft-knee + alpha-packed FXAA luma -> srgbTex (RGBA8Unorm).
   */
  private buildLitComposite(
    colorTex: Texture,
    depthTex: DepthTexture,
    maskTex: Texture,
    bloomOutTex: StorageTexture,
    srgbTex: StorageTexture,
  ): N {
    const gu = this.gu, mb = this.mb;
    const mbP = this.mbOn ? this.getSpeedBlurParams() : null;

    const P = (k: string, v: number) => tweak('gi_' + k, v);
    const fadeStart = P('fadeStart', GI.fadeStart);
    const fadeEnd = P('fadeEnd', GI.fadeEnd);
    const groundAO = P('groundAOStrength', GI.groundAOStrength);
    const aoStrength = P('aoStrength', GI.aoStrength);
    const aoPower = P('aoPower', GI.aoPower);
    const aoMin = P('aoMin', GI.aoMin);
    const albedoLevel = P('albedoLevel', GI.albedoLevel);
    const hlLo = P('highlightLo', GI.highlightLo);
    const hlHi = P('highlightHi', GI.highlightHi);
    const hlAO = P('highlightAOKeep', GI.highlightAOKeep);
    const hlGI = P('highlightGIKeep', GI.highlightGIKeep);
    const giGain = P('giGain', GI.giGain);
    const giAlbedoMix = P('giAlbedoMix', GI.giAlbedoMix);
    const whiteLumLo = P('whiteLumLo', GI.whiteLumLo);
    const whiteLumHi = P('whiteLumHi', GI.whiteLumHi);
    const whiteSatLo = P('whiteSatLo', GI.whiteSatLo);
    const whiteSatHi = P('whiteSatHi', GI.whiteSatHi);
    const sampleMax = P('giSampleMax', GI.giSampleMax);
    const classLeak = P('classLeak', GI.classLeak);
    const giDebug = Math.round(tweak('giDebug', 0));
    const tint = new Color(GI.cobaltTint);
    const tMax = Math.max(tint.r, tint.g, tint.b);
    const push = P('cobaltPush', GI.cobaltPush);
    const cobaltExp: N = vec3(
      1 + push * (1 - tint.r / tMax),
      1 + push * (1 - tint.g / tMax),
      1 + push * (1 - tint.b / tMax),
    );

    const mbP1Tex = this.mbP1Tex;
    const preGeoTex = this.preGeoTex;
    const giDenTex = this.giDenTex;

    return Fn(() => {
      const gx: N = globalId.x;
      const gy: N = globalId.y;
      If(gx.lessThan(uint(gu.res.x)).and(gy.lessThan(uint(gu.res.y))), () => {
        const ip0: N = ivec2(int(gx), int(gy));
        const fc: N = vec2(float(gx), float(gy));
        const st: N = fc.add(0.5).mul(gu.invRes);

        // --- Inline SpeedBlur Pass 2 (reads half-res mbP1Tex only where streak > 1.2 px) ---
        const c: N = safeVec3(textureLoad(colorTex, ip0).rgb, 16).toVar();
        if (this.mbOn && mbP1Tex && mbP) {
          const dbgLen: N = float(0).toVar();
          If(mb.gain.add(mb.peri).greaterThan(0.0001), () => {
            const rc: N = this.cornerFrac(st);
            const isPeri: N = mb.peri.greaterThan(1e-4).and(rc.greaterThan(mbP.periIn));
            const tf: N = step(0.5, textureLoad(maskTex, ip0).r);
            const needBlur: N = tf.greaterThan(0.5).or(isPeri);
            If(needBlur, () => {
              const d0: N = textureLoad(depthTex, ip0).r;
              If(d0.greaterThan(SKY_DEPTH), () => {
                const rel0: N = this.relPosAt(ip0, d0);
                const { v, len } = this.streakOf(st, rel0, tf, rc, mbP);
                dbgLen.assign(len);
                const pxLen: N = len.mul(gu.res.y);
                If(isNonFinite(len).not().and(len.greaterThan(mb.minFrac)).and(pxLen.greaterThan(1.2)), () => {
                  const clsSign: N = select(tf.greaterThan(0.5), float(1), float(-1));
                  const blurCol: N = c.toVar();
                  const valid: N = float(0).toVar();
                  const nearestFallback = () => {
                    const an: N = textureLoad(mbP1Tex, ivec2(clamp(floor(st.mul(gu.halfRes)), vec2(0, 0), gu.halfRes.sub(1))));
                    const mn: N = an.a.mul(clsSign);
                    const anBad: N = isNonFinite(an.r).or(isNonFinite(an.g)).or(isNonFinite(an.b));
                    If(anBad.not().and(mn.greaterThan(0.5)), () => {
                      blurCol.assign(safeVec3(an.rgb, 16));
                      valid.assign(1);
                    });
                  };

                  If(pxLen.lessThanEqual(6.0), () => {
                    // Half-res P1 (8 taps) already covers <= 6 px streaks smoothly with 0 extra taps.
                    const a: N = sample0(mbP1Tex, st);
                    const m: N = a.a.mul(clsSign);
                    const aBad: N = isNonFinite(a.r).or(isNonFinite(a.g)).or(isNonFinite(a.b));
                    If(aBad.not().and(m.greaterThan(0.92)), () => {
                      blurCol.assign(safeVec3(a.rgb, 16));
                      valid.assign(1);
                    }).Else(nearestFallback);
                  }).Else(() => {
                    // Adaptive gap-fill along the 1/TAPS sub-interval for longer streaks.
                    const acc: N = vec4(0).toVar();
                    const runGap = (count: number) => {
                      Loop(count, ({ i }: { i: N }) => {
                        const t: N = float(i).add(0.5).div(count).sub(0.5).div(mbP.TAPS);
                        const ai: N = sample0(mbP1Tex, clamp(st.sub(v.mul(t)), vec2(0, 0), vec2(1, 1)));
                        const aiBad: N = isNonFinite(ai.r).or(isNonFinite(ai.g)).or(isNonFinite(ai.b));
                        const mi: N = ai.a.mul(clsSign);
                        const w: N = select(aiBad, float(0), smoothstep(0.92, 0.99, mi));
                        const aSafe: N = select(aiBad, vec3(0, 0, 0), clamp(ai.rgb, vec3(0, 0, 0), vec3(16, 16, 16)));
                        acc.addAssign(vec4(aSafe.mul(w), w));
                      });
                    };
                    If(pxLen.lessThanEqual(14.0), () => {
                      runGap(mbP.HALF_TAPS);
                    }).Else(() => {
                      runGap(mbP.TAPS);
                    });
                    If(acc.w.greaterThan(0.25), () => {
                      blurCol.assign(safeVec3(acc.rgb.div(acc.w), 16));
                      valid.assign(1);
                    }).Else(nearestFallback);
                  });

                  const blend: N = smoothstep(1.2, 3.0, pxLen).mul(valid);
                  c.assign(mix(c, blurCol, blend));
                });
              });
            });
          });
          if (mbP.debug === 1) {
            c.assign(mix(c.mul(0.25), vec3(1, 0.1, 0.02), clamp(dbgLen.div(mbP.maxFrac), 0, 1)));
          }
        }

        const res: N = vec4(c, 1).toVar();

        // --- GI Bilateral Upsample + Aerial Haze + Multi-Bounce / Cobalt Composite ---
        if (this.giOn && preGeoTex && giDenTex) {
          if (giDebug > 0) res.assign(vec4(0.02, 0.03, 0.08, 1));

          const lum: N = luminance(c);
          const cMax: N = max(max(max(c.r, c.g), c.b), 1e-3);
          const sat: N = cMax.sub(min(min(c.r, c.g), c.b)).div(cMax);
          const white: N = smoothstep(whiteLumLo, whiteLumHi, lum).mul(float(1).sub(smoothstep(whiteSatLo, whiteSatHi, sat)));

          const runComposite = () => {
            const d0: N = textureLoad(depthTex, ip0).r;
            If(d0.greaterThan(SKY_DEPTH), () => {
              const distZ: N = this.linearZ(d0);
              const Pc: N = this.viewPosFull(fc, distZ).toVar();
              const d: N = length(Pc).toVar();
              const compCond: N = giDebug > 0 ? d.greaterThan(1e-4) : d.greaterThan(1e-4).and(d.lessThan(fadeEnd));
              If(compCond, () => {
                const gt: N = step(0.5, textureLoad(maskTex, ip0).r).toVar();
                const hpf: N = fc.mul(0.5);
                const h0: N = floor(hpf);
                const fr: N = hpf.sub(h0);
                const maxHR: N = gu.halfRes.sub(1);
                const q00: N = clamp(h0, vec2(0, 0), maxHR);
                const g00: N = textureLoad(preGeoTex, ivec2(q00));
                const Nc: N = g00.xyz.toVar();
                const tol: N = d.mul(0.012).add(0.04).toVar();
                const acc: N = vec4(0).toVar();
                const wsum: N = float(0).toVar();
                for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
                  const q: N = (ox === 0 && oy === 0) ? q00 : clamp(h0.add(vec2(ox, oy)), vec2(0, 0), maxHR);
                  const iq: N = ivec2(q);
                  const gq: N = (ox === 0 && oy === 0) ? g00 : textureLoad(preGeoTex, iq);
                  const distZq: N = abs(gq.w);
                  const solidQ: N = select(distZq.greaterThan(1e-4), float(1), float(0));
                  const gqT: N = select(gq.w.lessThan(0), float(1), float(0));
                  const Pq: N = this.viewPosHalf(q, distZq);
                  const wb: N = (ox ? fr.x : float(1).sub(fr.x)).mul(oy ? fr.y : float(1).sub(fr.y)).add(0.002);
                  const pd: N = dot(Nc, Pq.sub(Pc)).div(tol);
                  const wd: N = exp(pd.mul(pd).negate()).add(0.01);
                  const wRaw: N = wb.mul(wd).mul(solidQ.add(1e-3)).mul(mix(float(1), float(classLeak), abs(gt.sub(gqT))));
                  const w: N = select(isNonFinite(wRaw), float(0), wRaw);
                  acc.addAssign(textureLoad(giDenTex, iq).mul(w));
                  wsum.addAssign(w);
                }
                const rRaw: N = select(wsum.greaterThan(1e-5), acc.div(max(wsum, 1e-5)), vec4(0, 0, 0, 1));
                const r: N = vec4(safeVec3(rRaw.rgb, sampleMax * 2), safeFloat(rRaw.a, 0, 1, 1));
                const T: N = float(1).toVar();
                If(d.greaterThan(AERIAL.hazeNear), () => {
                  const camY: N = gu.camY;
                  const dy: N = dot(Pc, this.viewWorldUp());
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
                If(strength.greaterThan(0.001).or(float(giDebug).greaterThan(0)), () => {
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
                if (giDebug === 1) res.assign(vec4(vec3(r.w.pow(2.2)), 1));
                else if (giDebug === 2) res.assign(vec4(r.rgb.mul(3), 1));
                else if (giDebug === 3) res.assign(vec4(select(fc.x.lessThan(gu.res.x.mul(0.5)), vec3(r.w.pow(2.2)), r.rgb.mul(3)), 1));
                else if (giDebug === 4) res.assign(vec4(aoC.pow(2.2), 1));
                else if (giDebug === 5) res.assign(vec4(white, blue.mul(0.5), strength, 1));
                else res.assign(vec4(safeVec3(c.mul(aoC).add(bounce), 16), 1));
              });
            });
          };

          if (giDebug === 0) {
            If(white.lessThan(0.999), runComposite);
          } else {
            runComposite();
          }
        }

        // --- Fused Bloom + sRGB OETF + tanh Soft-Knee + Alpha-Packed FXAA Luma ---
        textureStore(srgbTex, uvec2(gx, gy), this.applySrgbKnee(res.rgb, bloomOutTex, st, giDebug > 0)).toWriteOnly();
      });
    })();
  }

  /**
   * Compute Kernels 6 (9 kernels, [8,8,1]): Jimenez (2014) progressive Karis + 13-tap Down +
   * 9-tap Tent Up bloom pyramid on 9 StorageTextures (RGBA16F, LinearFilter).
   */
  private buildBloom(litSrcTex: Texture): StorageTexture {
    const invFull = this.gu.invRes;
    const resMips = this.bloomRes;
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

    for (let k = 0; k < 5; k++) {
      this.bloomMipTex.push(makeStorageTex(HalfFloatType, LinearFilter, `Bloom_Down${k}`));
    }
    for (let k = 0; k < 4; k++) {
      this.bloomUpTex.push(makeStorageTex(HalfFloatType, LinearFilter, `Bloom_Up${k}`));
    }

    // Down0 (0.5x): 4-tap bilinear Karis-weighted downsample + safe luminance high-pass
    const down0Fn = Fn(() => {
      const gx: N = globalId.x;
      const gy: N = globalId.y;
      If(gx.lessThan(uint(resMips[0].x)).and(gy.lessThan(uint(resMips[0].y))), () => {
        const uv: N = vec2(float(gx), float(gy)).add(0.5).mul(invMips[0]);
        const h: N = invFull.mul(0.5);
        const c0: N = highPass(sample0(litSrcTex, uv.add(vec2(h.x.negate(), h.y.negate()))).rgb);
        const c1: N = highPass(sample0(litSrcTex, uv.add(vec2(h.x, h.y.negate()))).rgb);
        const c2: N = highPass(sample0(litSrcTex, uv.add(vec2(h.x.negate(), h.y))).rgb);
        const c3: N = highPass(sample0(litSrcTex, uv.add(vec2(h.x, h.y))).rgb);
        const w0: N = float(1).div(float(1).add(luminance(c0)));
        const w1: N = float(1).div(float(1).add(luminance(c1)));
        const w2: N = float(1).div(float(1).add(luminance(c2)));
        const w3: N = float(1).div(float(1).add(luminance(c3)));
        const sumW: N = w0.add(w1).add(w2).add(w3);
        const avg: N = c0.mul(w0).add(c1.mul(w1)).add(c2.mul(w2)).add(c3.mul(w3)).div(max(sumW, 1e-4));
        textureStore(this.bloomMipTex[0], uvec2(gx, gy), vec4(avg, 1)).toWriteOnly();
      });
    })();
    this.bloomDownKernels.push(this.registerKernel(down0Fn, [8, 8, 1], 'Bloom_Down0'));

    // Down1..4: 13-tap Jimenez (2014) progressive downsamples
    const makeDown13 = (src: StorageTexture, dst: StorageTexture, srcTx: N, dstRes: N, dstInv: N, name: string): N => {
      const fn = Fn(() => {
        const gx: N = globalId.x;
        const gy: N = globalId.y;
        If(gx.lessThan(uint(dstRes.x)).and(gy.lessThan(uint(dstRes.y))), () => {
          const uv: N = vec2(float(gx), float(gy)).add(0.5).mul(dstInv);
          const x: N = srcTx.x, y: N = srcTx.y;
          const x2: N = x.mul(2), y2: N = y.mul(2);
          const a: N = sample0(src, uv.add(vec2(x2.negate(), y2.negate()))).rgb;
          const b: N = sample0(src, uv.add(vec2(0, y2.negate()))).rgb;
          const c: N = sample0(src, uv.add(vec2(x2, y2.negate()))).rgb;
          const d: N = sample0(src, uv.add(vec2(x2.negate(), 0))).rgb;
          const e: N = sample0(src, uv).rgb;
          const f: N = sample0(src, uv.add(vec2(x2, 0))).rgb;
          const g: N = sample0(src, uv.add(vec2(x2.negate(), y2))).rgb;
          const h: N = sample0(src, uv.add(vec2(0, y2))).rgb;
          const i: N = sample0(src, uv.add(vec2(x2, y2))).rgb;
          const j: N = sample0(src, uv.add(vec2(x.negate(), y.negate()))).rgb;
          const k: N = sample0(src, uv.add(vec2(x, y.negate()))).rgb;
          const l: N = sample0(src, uv.add(vec2(x.negate(), y))).rgb;
          const m: N = sample0(src, uv.add(vec2(x, y))).rgb;
          const out: N = e.mul(0.125)
            .add(a.add(c).add(g).add(i).mul(0.03125))
            .add(b.add(d).add(f).add(h).mul(0.0625))
            .add(j.add(k).add(l).add(m).mul(0.125));
          textureStore(dst, uvec2(gx, gy), vec4(out, 1)).toWriteOnly();
        });
      })();
      return this.registerKernel(fn, [8, 8, 1], name);
    };

    for (let k = 1; k <= 4; k++) {
      this.bloomDownKernels.push(
        makeDown13(this.bloomMipTex[k - 1], this.bloomMipTex[k], invMips[k - 1], resMips[k], invMips[k], `Bloom_Down${k}`),
      );
    }

    // Up3..0: 9-tap Jimenez (2014) tent upsample + weighted mip accumulation
    const makeUpTent = (
      coarse: StorageTexture,
      coarseTx: N,
      coarseW: number,
      fine: StorageTexture,
      fineW: number,
      dst: StorageTexture,
      dstRes: N,
      dstInv: N,
      name: string,
    ): N => {
      const fn = Fn(() => {
        const gx: N = globalId.x;
        const gy: N = globalId.y;
        If(gx.lessThan(uint(dstRes.x)).and(gy.lessThan(uint(dstRes.y))), () => {
          const uv: N = vec2(float(gx), float(gy)).add(0.5).mul(dstInv);
          const x: N = coarseTx.x, y: N = coarseTx.y;
          const tl: N = sample0(coarse, uv.add(vec2(x.negate(), y.negate()))).rgb;
          const t: N = sample0(coarse, uv.add(vec2(0, y.negate()))).rgb;
          const tr: N = sample0(coarse, uv.add(vec2(x, y.negate()))).rgb;
          const l: N = sample0(coarse, uv.add(vec2(x.negate(), 0))).rgb;
          const c: N = sample0(coarse, uv).rgb;
          const r: N = sample0(coarse, uv.add(vec2(x, 0))).rgb;
          const bl: N = sample0(coarse, uv.add(vec2(x.negate(), y))).rgb;
          const b: N = sample0(coarse, uv.add(vec2(0, y))).rgb;
          const br: N = sample0(coarse, uv.add(vec2(x, y))).rgb;
          const tent: N = c.mul(4).add(t.add(b).add(l).add(r).mul(2)).add(tl.add(tr).add(bl).add(br)).mul(1 / 16);
          const fineCol: N = textureLoad(fine, ivec2(int(gx), int(gy))).rgb;
          const acc: N = fineCol.mul(fineW).add(coarseW === 1 ? tent : tent.mul(coarseW));
          textureStore(dst, uvec2(gx, gy), vec4(acc, 1)).toWriteOnly();
        });
      })();
      return this.registerKernel(fn, [8, 8, 1], name);
    };

    // Stored in execution order: Up3 -> Up2 -> Up1 -> Up0
    this.bloomUpKernels.push(
      makeUpTent(this.bloomMipTex[4], invMips[4], bloomFactors[4], this.bloomMipTex[3], bloomFactors[3], this.bloomUpTex[3], resMips[3], invMips[3], 'Bloom_Up3'),
      makeUpTent(this.bloomUpTex[3], invMips[3], 1, this.bloomMipTex[2], bloomFactors[2], this.bloomUpTex[2], resMips[2], invMips[2], 'Bloom_Up2'),
      makeUpTent(this.bloomUpTex[2], invMips[2], 1, this.bloomMipTex[1], bloomFactors[1], this.bloomUpTex[1], resMips[1], invMips[1], 'Bloom_Up1'),
      makeUpTent(this.bloomUpTex[1], invMips[1], 1, this.bloomMipTex[0], bloomFactors[0], this.bloomUpTex[0], resMips[0], invMips[0], 'Bloom_Up0'),
    );

    return this.bloomUpTex[0];
  }

  /** Shared HDR + bloom -> sRGB OETF -> tanh soft knee + alpha-packed luma expression. */
  private applySrgbKnee(litRGB: N, bloomOutTex: StorageTexture, uv: N, skipBloom = false): N {
    const hdr: N = safeVec3(litRGB, 16).toVar();
    if (!skipBloom && POST.bloomStrength > 0) {
      If(this.u.bloomOn.greaterThan(0.001), () => {
        hdr.addAssign(safeVec3(sample0(bloomOutTex, uv).rgb.mul(POST.bloomStrength), 8).mul(this.u.bloomOn));
      });
    }
    const c: N = max(hdr, vec3(0, 0, 0));
    const s: N = (sRGBTransferOETF(vec4(c, 1)) as N).rgb.toVar();
    // soft knee: identity below 0.90, 0.90 + 0.10*tanh((s-0.90)/0.10) above
    const x: N = s.sub(POST.kneeStart).div(1 - POST.kneeStart).max(0);
    const e: N = exp(x.mul(-2));
    const th: N = float(1).sub(e).div(float(1).add(e));
    const knee: N = th.mul(1 - POST.kneeStart).add(POST.kneeStart);
    const outc: N = clamp(select(s.greaterThan(vec3(POST.kneeStart, POST.kneeStart, POST.kneeStart)), knee, s) as N, 0, 1);
    const luma: N = dot(outc, vec3(0.299, 0.587, 0.114));
    return vec4(outc, luma);
  }

  /** Lightweight fallback kernel (only when !giOn && !mbOn && useFxaa): scene + bloom -> srgbTex. */
  private buildSrgbKnee(srcTex: Texture, bloomOutTex: StorageTexture, srgbTex: StorageTexture): N {
    const gu = this.gu;
    return Fn(() => {
      const gx: N = globalId.x;
      const gy: N = globalId.y;
      If(gx.lessThan(uint(gu.res.x)).and(gy.lessThan(uint(gu.res.y))), () => {
        const uv: N = vec2(float(gx), float(gy)).add(0.5).mul(gu.invRes);
        const litRGB: N = textureLoad(srcTex, ivec2(int(gx), int(gy))).rgb;
        textureStore(srgbTex, uvec2(gx, gy), this.applySrgbKnee(litRGB, bloomOutTex, uv)).toWriteOnly();
      });
    })();
  }

  /**
   * Lottes FXAA 3.11 reading alpha-packed sRGB luma directly from `srgbTex.a`:
   * 5 fetches + contrast early-out skips ~75% of screen pixels immediately; diagonal fetches
   * and 6-step edge search run only on edge pixels with zero dot() luminance recomputation.
   */
  private fxaaSample(srgbTex: StorageTexture): N {
    const uv0: N = screenUV;
    const inv: N = this.gu.invRes;
    const mTex: N = sample0(srgbTex, uv0);
    const lM: N = mTex.a;
    const lN: N = sample0(srgbTex, uv0.add(vec2(0, inv.y.negate()))).a;
    const lS: N = sample0(srgbTex, uv0.add(vec2(0, inv.y))).a;
    const lW: N = sample0(srgbTex, uv0.add(vec2(inv.x.negate(), 0))).a;
    const lE: N = sample0(srgbTex, uv0.add(vec2(inv.x, 0))).a;

    const lMax: N = max(lM, max(max(lN, lS), max(lW, lE)));
    const lMin: N = min(lM, min(min(lN, lS), min(lW, lE)));
    const contrast: N = lMax.sub(lMin);
    const col: N = mTex.rgb.toVar();

    If(contrast.greaterThanEqual(max(float(0.0312), lMax.mul(0.063))), () => {
      const lNW: N = sample0(srgbTex, uv0.add(vec2(inv.x.negate(), inv.y.negate()))).a;
      const lNE: N = sample0(srgbTex, uv0.add(vec2(inv.x, inv.y.negate()))).a;
      const lSW: N = sample0(srgbTex, uv0.add(vec2(inv.x.negate(), inv.y))).a;
      const lSE: N = sample0(srgbTex, uv0.add(vec2(inv.x, inv.y))).a;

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
      const pDelta: N = sample0(srgbTex, puv).a.sub(edgeLuma).toVar();
      const pDone: N = abs(pDelta).greaterThanEqual(gradThresh).toVar();
      for (let k = 1; k < steps.length; k++) {
        If(pDone.not(), () => {
          puv.addAssign(edgeStep.mul(steps[k]));
          pDelta.assign(sample0(srgbTex, puv).a.sub(edgeLuma));
          pDone.assign(abs(pDelta).greaterThanEqual(gradThresh));
        });
      }
      If(pDone.not(), () => { puv.addAssign(edgeStep.mul(8.0)); });

      const nuv: N = uvEdge.sub(edgeStep.mul(steps[0])).toVar();
      const nDelta: N = sample0(srgbTex, nuv).a.sub(edgeLuma).toVar();
      const nDone: N = abs(nDelta).greaterThanEqual(gradThresh).toVar();
      for (let k = 1; k < steps.length; k++) {
        If(nDone.not(), () => {
          nuv.subAssign(edgeStep.mul(steps[k]));
          nDelta.assign(sample0(srgbTex, nuv).a.sub(edgeLuma));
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
      col.assign(sample0(srgbTex, finalUV).rgb);
    });

    return col;
  }

  /** Final Display Pass (QuadMesh fragment): Lottes FXAA 3.11 (or direct sRGB sample / knee) + IGN grain + triangular dither. */
  private buildDisplay(colorTex: Texture, bloomOutTex: StorageTexture): N {
    const u = this.u;
    const srgbTex = this.srgbTex;
    return Fn(() => {
      const baseRGB: N = srgbTex
        ? (this.useFxaa ? this.fxaaSample(srgbTex) : sample0(srgbTex, screenUV).rgb)
        : this.applySrgbKnee(sample0(colorTex, screenUV).rgb, bloomOutTex, screenUV).rgb;
      const fc: N = screenCoordinate.xy;
      const g: N = ign(fc.add(vec2(u.frame.mul(5.588238), u.frame.mul(3.7)))).sub(0.5).mul(POST.grain * 2);
      const d1: N = ign(fc.add(vec2(17.3, 41.1)).add(u.frame.mul(1.618)));
      const d2: N = ign(fc.add(vec2(91.7, 7.9)).sub(u.frame.mul(2.414)));
      const dither: N = d1.add(d2).sub(1).div(255);
      return vec4(clamp((baseRGB as N).add(g).add(dither), 0, 1) as N, 1);
    })();
  }

  /** Resize sceneRT, all StorageTextures, uniforms, and compute dispatch sizes only when resolution changes. */
  private resizeTargets(w: number, h: number) {
    this.lastW = w;
    this.lastH = h;
    const hw = Math.max(1, Math.floor(w * 0.5));
    const hh = Math.max(1, Math.floor(h * 0.5));

    this.sceneRT.setSize(w, h);
    this.gu.res.value.set(w, h);
    this.gu.invRes.value.set(1 / w, 1 / h);
    this.gu.halfRes.value.set(hw, hh);
    this.gu.invHalfRes.value.set(1 / hw, 1 / hh);

    const fullDisp: [number, number, number] = [Math.ceil(w / 8), Math.ceil(h / 8), 1];
    const halfDisp8: [number, number, number] = [Math.ceil(hw / 8), Math.ceil(hh / 8), 1];
    const halfDisp16: [number, number, number] = [Math.ceil(hw / 16), Math.ceil(hh / 16), 1];

    if (this.mbP1Tex) setTexSize(this.mbP1Tex, hw, hh);
    if (this.kSpeedBlurP1) this.kSpeedBlurP1.dispatchSize = halfDisp8;

    if (this.preGeoTex) setTexSize(this.preGeoTex, hw, hh);
    if (this.preColTex) setTexSize(this.preColTex, hw, hh);
    if (this.giRawTex) setTexSize(this.giRawTex, hw, hh);
    if (this.giDenTex) setTexSize(this.giDenTex, hw, hh);
    if (this.kGiPrepass) this.kGiPrepass.dispatchSize = halfDisp8;
    if (this.kGiRaw) this.kGiRaw.dispatchSize = halfDisp8;
    if (this.kGiDenoise) this.kGiDenoise.dispatchSize = halfDisp16;

    if (this.kLitComposite) this.kLitComposite.dispatchSize = fullDisp;

    for (let k = 0; k < 5; k++) {
      const scale = 0.5 ** (k + 1);
      const mw = Math.max(1, Math.floor(w * scale));
      const mh = Math.max(1, Math.floor(h * scale));
      this.bloomRes[k].value.set(mw, mh);
      this.bloomInvRes[k].value.set(1 / mw, 1 / mh);
      setTexSize(this.bloomMipTex[k], mw, mh);
      this.bloomDownKernels[k].dispatchSize = [Math.ceil(mw / 8), Math.ceil(mh / 8), 1];
      if (k < 4) {
        setTexSize(this.bloomUpTex[k], mw, mh);
        // bloomUpKernels is ordered [Up3, Up2, Up1, Up0] -> index 3 - k
        this.bloomUpKernels[3 - k].dispatchSize = [Math.ceil(mw / 8), Math.ceil(mh / 8), 1];
      }
    }

    if (this.srgbTex) setTexSize(this.srgbTex, w, h);
    if (this.kSrgbKnee) this.kSrgbKnee.dispatchSize = fullDisp;
  }

  render() {
    this.u.frame.value = (this.u.frame.value + 1) % 4096;
    const size = this.renderer.getDrawingBufferSize(this.size);
    const w = Math.max(1, size.x);
    const h = Math.max(1, size.y);
    if (w !== this.lastW || h !== this.lastH) this.resizeTargets(w, h);

    if (this.mbOn) {
      this.updateBlur();
      if (this.warmUpBlur) {
        this.mb.gain.value = Math.max(this.mb.gain.value, 0.5);
        this.mb.peri.value = Math.max(this.mb.peri.value, 0.25);
      }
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

    // --- Submit #1: Explicit scene render pass into sceneRT (+ optional turf mask MRT) ----------
    this.renderer.setRenderTarget(this.sceneRT);
    if (this.sceneMrt) this.renderer.setMRT(this.sceneMrt);
    this.renderer.render(this.scene, this.camera);
    if (this.sceneMrt) this.renderer.setMRT(null);
    this.renderer.setRenderTarget(null);

    // --- Submit #2: Single batched compute post pass --------------------------------------------
    const jobs = this.computeJobs;
    jobs.length = 0;
    const mbActive = this.mbOn && (this.mb.gain.value + this.mb.peri.value) > 0.0001;
    const bloomActive = this.u.bloomOn.value > 0 && POST.bloomStrength > 0;

    if (this.kSpeedBlurP1 && mbActive) jobs.push(this.kSpeedBlurP1);
    if (this.giOn) jobs.push(this.kGiPrepass, this.kGiRaw, this.kGiDenoise);
    if (bloomActive) {
      for (let i = 0; i < this.bloomDownKernels.length; i++) jobs.push(this.bloomDownKernels[i]);
      for (let i = 0; i < this.bloomUpKernels.length; i++) jobs.push(this.bloomUpKernels[i]);
    }
    if (this.kLitComposite) jobs.push(this.kLitComposite);
    if (this.kSrgbKnee) jobs.push(this.kSrgbKnee);

    if (jobs.length > 0) {
      if (this.timing) {
        for (let i = 0; i < jobs.length; i++) this.renderer.compute(jobs[i]);
      } else {
        this.renderer.compute(jobs);
      }
    }

    // --- Submit #3: Final canvas QuadMesh display pass (FXAA + grain + dither) ------------------
    const prevToneMapping = this.renderer.toneMapping;
    const prevOutputColorSpace = this.renderer.outputColorSpace;
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.outputColorSpace = ColorManagement.workingColorSpace;
    this.displayQuad.render(this.renderer);
    this.renderer.toneMapping = prevToneMapping;
    this.renderer.outputColorSpace = prevOutputColorSpace;

    // --- GPU timestamp resolution + time-based auto-DRS sampling throttle -----------------------
    if (this.trackTimestamps) {
      const backend = this.renderer.backend as unknown as {
        trackTimestamp: boolean;
        timestampQueryPool?: {
          render?: { frames: number[]; timestamps: Map<string, number> };
          compute?: { frames: number[]; timestamps: Map<string, number> };
        };
      };
      const shouldResolve = this.timing || this.tsSampling;
      if (shouldResolve && !this.resolving) {
        this.resolving = true;
        // Resolve while backend.trackTimestamp is still true: Three.js r187's WebGPUBackend checks
        // `!this.trackTimestamp` synchronously before queuing resolveQuerySet + copyBufferToBuffer + mapAsync.
        const pending = Promise.all([
          this.renderer.resolveTimestampsAsync('render'),
          this.renderer.resolveTimestampsAsync('compute'),
        ]);
        if (!this.timing) {
          this.tsSampling = false;
          backend.trackTimestamp = false;
          this.lastTsMs = performance.now();
        }
        pending.then(([renderMs, computeMs]) => {
          this.resolving = false;
          const rMs = typeof renderMs === 'number' && renderMs > 0 ? renderMs : 0;
          const cMs = typeof computeMs === 'number' && computeMs > 0 ? computeMs : 0;
          if ((rMs > 0 || cMs > 0) && this.onGpuTime) this.onGpuTime(rMs, cMs);
          if (!this.timing || !(rMs > 0 || cMs > 0)) return;
          const t = (window as unknown as { __giTiming: { samples: number[]; passes: Record<string, number[]> } }).__giTiming;
          t.samples.push(rMs + cMs);
          if (t.samples.length > 600) t.samples.shift();
          const pools = backend.timestampQueryPool;
          for (const pool of [pools?.render, pools?.compute]) {
            if (!pool || !pool.frames.length) continue;
            const last = pool.frames[pool.frames.length - 1];
            for (const [uid, dur] of pool.timestamps) {
              const m = /^(.*):f(\d+)$/.exec(uid);
              if (!m || Number(m[2]) !== last) continue;
              const key = this.resolvePassLabel(m[1]);
              (t.passes[key] ??= []).push(dur);
            }
          }
        }, () => { this.resolving = false; });
      } else if (!this.timing && !this.resolving && !this.tsSampling && performance.now() - this.lastTsMs >= TS_THROTTLE_MS) {
        this.tsSampling = true;
        backend.trackTimestamp = true;
      }
    }
  }

  /** Permanently shut off auto-DRS timestamp queries (e.g. if driver timestamps prove overlapped/unreliable). */
  disableTimestamps() {
    if (this.timing) return;
    this.trackTimestamps = false;
    this.tsSampling = false;
    const backend = this.renderer.backend as unknown as { trackTimestamp?: boolean };
    if (backend) backend.trackTimestamp = false;
  }

  /** Map Three.js compute timestamp UID `c:<call>:<nodeId>` to readable kernel name when available. */
  private resolvePassLabel(raw: string): string {
    const cm = /^c:\d+:(\d+)$/.exec(raw);
    if (cm) {
      const name = this.computeNames.get(Number(cm[1]));
      if (name) return name;
    }
    return raw;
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
    const h = Math.max(1, this.lastH || this.renderer.getDrawingBufferSize(this.size).y);
    this.mb.minFrac.value = tweak('mb_minPx', MOTION_BLUR.minPx) / h;
  }

  private startTiming(trackGpu: boolean) {
    const supported = this.renderer.hasFeature('timestamp-query');
    const want = this.timing || trackGpu;
    this.trackTimestamps = want && supported;
    if (this.trackTimestamps) {
      this.tsSampling = true;
      this.lastTsMs = performance.now();
      (this.renderer.backend as unknown as { trackTimestamp: boolean }).trackTimestamp = true;
    }
    if (this.timing) {
      (window as unknown as { __giTiming: object }).__giTiming = { samples: [], passes: {}, enabled: supported };
    }
  }
}
