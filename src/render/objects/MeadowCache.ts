// Toroidal multi-level world-space clipmap cache for static meadow noise fields +
// per-frame 2-cascade dynamic field (meadowTone + windBand).
// Replaces ~60+ vnoise2 calls (240+ sin ops) per fragment/tuft across GrassShells, Terrain,
// and Meadow compute with hardware-bilinear RGBA8 texture fetches.
// Static clipmaps update incrementally (newly entered rows/columns only); dynamicField runs
// 2 tiny 256x256 cascades (131K threads total, <0.05 ms) every frame inside collectDispatches().
import {
  StorageTexture, RGBAFormat, UnsignedByteType, LinearFilter, RepeatWrapping, ClampToEdgeWrapping, Vector2, Vector3, Vector4,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn, uniform, frameGroup, vec2, vec4, float, int, ivec2, abs, max, smoothstep, If, globalId, texture, textureStore, normalize, clamp,
} from 'three/tsl';
import { MEADOW } from '../../config/look';
import { QUALITY } from '../../config/quality';
import {
  patchNoise, heartGate, bloomRaw, farMassRaw, farStroke, farBloomBase, palePatch, nearMottleRaw,
  swardGrainParts, clumpWarpRaw, flowerDrift, tuftFieldRaw, hollowRaw,
  depthJitRaw, ridgeStandRaw, groupLeanRaw, meadowTone, windBand,
} from '../tsl/wind';
import { vnoise2 } from '../tsl/noise';
import { sunDirNode } from '../tsl/sunVisibility';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

const SIZE = QUALITY.meadow.cacheSize;
const HALF = SIZE / 2;
const L0_EXTENT = 160;   // 0.15625 m/texel -> covers [-80m, +80m] around camera
// Keep every skyline sample and its bilinear footprint inside the outer clipmap.
const L1_EXTENT = 2 * (MEADOW.skylineFade[3] + MEADOW.ridgeFadeJit * 0.5 + 16);
const LT_EXTENT = 56;    // 0.05469 m/texel -> covers [-28m, +28m] (2x Nyquist for 0.11m tuftField < 26m!)
const LH_EXTENT = 96;    // 0.09375 m/texel -> covers [-48m, +48m] (100% of hollowAt < 44m + groupLean!)
const L0_VALID = 72;     // 8m safety margin inside L0 half-extent so bilinear taps never cross seam

const DYN_SIZE = 256;
const DYN_HALF = DYN_SIZE / 2;
const DYN_L0_EXTENT = 160; // +-80 m (0.625 m/texel)
const DYN_L1_EXTENT = 960; // +-480 m (3.75 m/texel)
const DYN_L0_TEXEL = DYN_L0_EXTENT / DYN_SIZE;
const DYN_L1_TEXEL = DYN_L1_EXTENT / DYN_SIZE;
const DYN_L0_VALID = 76;   // 4m safety margin inside dynL0 +-80m half-extent

function makeStorageTex(): StorageTexture {
  const t = new StorageTexture(SIZE, SIZE);
  t.format = RGBAFormat;
  t.type = UnsignedByteType;
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.wrapS = RepeatWrapping;
  t.wrapT = RepeatWrapping;
  t.generateMipmaps = false;
  (t as unknown as { mipmapsAutoUpdate?: boolean }).mipmapsAutoUpdate = false;
  return t;
}

function makeDynTex(): StorageTexture {
  const t = new StorageTexture(DYN_SIZE, DYN_SIZE);
  t.format = RGBAFormat;
  t.type = UnsignedByteType;
  t.magFilter = LinearFilter;
  t.minFilter = LinearFilter;
  t.wrapS = ClampToEdgeWrapping;
  t.wrapT = ClampToEdgeWrapping;
  t.generateMipmaps = false;
  (t as unknown as { mipmapsAutoUpdate?: boolean }).mipmapsAutoUpdate = false;
  return t;
}

interface ClipLevel {
  extent: number;
  texel: number;
  textures: StorageTexture[];
  uRectX: N;
  uRectZ: N;
  kernelX: N;
  kernelZ: N;
  dispatchX: [number, number, number];
  dispatchZ: [number, number, number];
  ox: number;
  oz: number;
  initialized: boolean;
}

function makeMainKernel(
  texA: StorageTexture, texB: StorageTexture, texC: StorageTexture, texD: StorageTexture,
  texel: number, uRect: N,
) {
  return Fn(() => {
    const ix = int(globalId.x);
    const iz = int(globalId.y);
    const w = int(uRect.z);
    const h = int(uRect.w);
    If(ix.lessThan(w).and(iz.lessThan(h)), () => {
      const gx = int(uRect.x).add(ix);
      const gz = int(uRect.y).add(iz);
      const tx = gx.bitAnd(int(SIZE - 1));
      const tz = gz.bitAnd(int(SIZE - 1));
      const wxz = vec2(float(gx).add(0.5), float(gz).add(0.5)).mul(texel);

      const pNoise = patchNoise(wxz);
      const hGate = heartGate(wxz);
      const bRaw = bloomRaw(wxz);
      const fMass = farMassRaw(wxz);

      const drift = flowerDrift(wxz);
      const fStroke = farStroke(wxz);
      const fBloom = farBloomBase(wxz, drift);
      const pPatch = palePatch(wxz, drift);
      const nMot = nearMottleRaw(wxz);

      const grain = swardGrainParts(wxz);
      const cWarp = clumpWarpRaw(wxz);

      const dJit01 = depthJitRaw(wxz);
      const rs0 = ridgeStandRaw(wxz);
      const rs1 = ridgeStandRaw(wxz.add(normalize(sunDirNode.xz).mul(MEADOW.ridgeStandSize * 0.22)));
      const standSun = smoothstep(-0.05, 0.05, rs0.sub(rs1));

      const coord = ivec2(tx, tz);
      textureStore(texA, coord, vec4(pNoise, hGate, bRaw, fMass)).toWriteOnly();
      textureStore(texB, coord, vec4(fStroke, fBloom, pPatch, nMot)).toWriteOnly();
      textureStore(texC, coord, vec4(grain.mid, grain.broad, cWarp.x, cWarp.y)).toWriteOnly();
      textureStore(texD, coord, clamp(vec4(drift, dJit01, rs0, standSun), 0, 1)).toWriteOnly();
    });
  })().computeKernel([8, 8, 1]);
}

function makeDynKernel(tex: StorageTexture, extent: number, uCenter: N) {
  const texel = extent / DYN_SIZE;
  const k = Fn(() => {
    const ix = int(globalId.x);
    const iz = int(globalId.y);
    const wxz = uCenter.add(vec2(float(ix).add(0.5 - DYN_HALF), float(iz).add(0.5 - DYN_HALF)).mul(texel));
    const tone = meadowTone(wxz);
    const gust = windBand(wxz);
    textureStore(tex, ivec2(ix, iz), clamp(vec4(tone.x, tone.y, tone.z, gust), 0, 1)).toWriteOnly();
  })().computeKernel([8, 8, 1]);
  (k as N).dispatchSize = [DYN_SIZE / 8, DYN_SIZE / 8, 1];
  return k;
}

function makeTuftKernel(texTuft: StorageTexture, texel: number, uRect: N) {
  return Fn(() => {
    const ix = int(globalId.x);
    const iz = int(globalId.y);
    const w = int(uRect.z);
    const h = int(uRect.w);
    If(ix.lessThan(w).and(iz.lessThan(h)), () => {
      const gx = int(uRect.x).add(ix);
      const gz = int(uRect.y).add(iz);
      const tx = gx.bitAnd(int(SIZE - 1));
      const tz = gz.bitAnd(int(SIZE - 1));
      const wxz = vec2(float(gx).add(0.5), float(gz).add(0.5)).mul(texel);

      const tf0 = tuftFieldRaw(wxz);
      const tf1 = tuftFieldRaw(wxz.add(normalize(sunDirNode.xz).mul(MEADOW.tuftLitStep)));
      // Pre-difference raw0 - raw1 at full float precision before 8-bit quantization (encoded in [0,1] around 0.5)
      const diffEnc = clamp(tf0.sub(tf1).mul(0.5).add(0.5), 0, 1);
      textureStore(texTuft, ivec2(tx, tz), vec4(tf0, diffEnc, 0, 1)).toWriteOnly();
    });
  })().computeKernel([8, 8, 1]);
}

function makeHollowKernel(texHol: StorageTexture, texel: number, uRect: N) {
  return Fn(() => {
    const ix = int(globalId.x);
    const iz = int(globalId.y);
    const w = int(uRect.z);
    const h = int(uRect.w);
    If(ix.lessThan(w).and(iz.lessThan(h)), () => {
      const gx = int(uRect.x).add(ix);
      const gz = int(uRect.y).add(iz);
      const tx = gx.bitAnd(int(SIZE - 1));
      const tz = gz.bitAnd(int(SIZE - 1));
      const wxz = vec2(float(gx).add(0.5), float(gz).add(0.5)).mul(texel);

      const hol0 = hollowRaw(wxz);
      const rag = vec2(vnoise2(wxz.div(0.11)), vnoise2(wxz.div(0.11).add(vec2(9.3, 4.7)))).sub(0.5).mul(MEADOW.hollowRag);
      const holRag = hollowRaw(wxz.add(rag));
      const gLean = groupLeanRaw(wxz);
      textureStore(texHol, ivec2(tx, tz), vec4(hol0, holRag, gLean, 1)).toWriteOnly();
    });
  })().computeKernel([8, 8, 1]);
}

function createMainLevel(extent: number): ClipLevel & {
  texA: StorageTexture; texB: StorageTexture; texC: StorageTexture; texD: StorageTexture;
} {
  const texel = extent / SIZE;
  const texA = makeStorageTex();
  const texB = makeStorageTex();
  const texC = makeStorageTex();
  const texD = makeStorageTex();
  const uRectX = uniform(new Vector4(0, 0, 0, 0));
  const uRectZ = uniform(new Vector4(0, 0, 0, 0));
  return {
    extent, texel, textures: [texA, texB, texC, texD], texA, texB, texC, texD, uRectX, uRectZ,
    kernelX: makeMainKernel(texA, texB, texC, texD, texel, uRectX),
    kernelZ: makeMainKernel(texA, texB, texC, texD, texel, uRectZ),
    dispatchX: [1, 1, 1], dispatchZ: [1, 1, 1],
    ox: 0, oz: 0, initialized: false,
  };
}

function createSingleLevel(extent: number, makeKernel: (t: StorageTexture, texel: number, u: N) => N): ClipLevel & { tex: StorageTexture } {
  const texel = extent / SIZE;
  const tex = makeStorageTex();
  const uRectX = uniform(new Vector4(0, 0, 0, 0));
  const uRectZ = uniform(new Vector4(0, 0, 0, 0));
  return {
    extent, texel, textures: [tex], tex, uRectX, uRectZ,
    kernelX: makeKernel(tex, texel, uRectX),
    kernelZ: makeKernel(tex, texel, uRectZ),
    dispatchX: [1, 1, 1], dispatchZ: [1, 1, 1],
    ox: 0, oz: 0, initialized: false,
  };
}

export class MeadowCache {
  private readonly l0: ClipLevel & { texA: StorageTexture; texB: StorageTexture; texC: StorageTexture; texD: StorageTexture };
  private readonly l1: ClipLevel & { texA: StorageTexture; texB: StorageTexture; texC: StorageTexture; texD: StorageTexture };
  private readonly lt: ClipLevel & { tex: StorageTexture };
  private readonly lh: ClipLevel & { tex: StorageTexture };
  private readonly dynL0: StorageTexture;
  private readonly dynL1: StorageTexture;
  private readonly dynKernel0: N;
  private readonly dynKernel1: N;
  private readonly uCenter0 = uniform(new Vector2(0, 0)).setGroup(frameGroup);
  private readonly uDynCenter0 = uniform(new Vector2(0, 0)).setGroup(frameGroup);
  private readonly uDynCenter1 = uniform(new Vector2(0, 0)).setGroup(frameGroup);
  private readonly pendingJobs: N[] = [];
  private warmedX = false;

  constructor() {
    this.l0 = createMainLevel(L0_EXTENT);
    this.l1 = createMainLevel(L1_EXTENT);
    this.lt = createSingleLevel(LT_EXTENT, makeTuftKernel);
    this.lh = createSingleLevel(LH_EXTENT, makeHollowKernel);
    this.dynL0 = makeDynTex();
    this.dynL1 = makeDynTex();
    this.dynKernel0 = makeDynKernel(this.dynL0, DYN_L0_EXTENT, this.uDynCenter0);
    this.dynKernel1 = makeDynKernel(this.dynL1, DYN_L1_EXTENT, this.uDynCenter1);
  }

  /** Collect all dirty clipmap + per-frame dynamicField compute kernels for one batched `renderer.compute(jobs)` call. */
  collectDispatches(cam: Vector3): N[] {
    this.pendingJobs.length = 0;
    this.collectLevel(this.l0, cam);
    this.collectLevel(this.l1, cam);
    this.collectLevel(this.lt, cam);
    this.collectLevel(this.lh, cam);
    // Pre-warm all 4 X-strip compute pipelines on frame 0 behind the loading screen (w=0, h=0 no-op)
    // so steering 8 texels sideways mid-ride never triggers lazy WebGPU compute pipeline compilation stalls!
    if (!this.warmedX) {
      this.warmedX = true;
      for (const lv of [this.l0, this.l1, this.lt, this.lh]) {
        (lv.uRectX.value as Vector4).set(0, 0, 0, 0);
        lv.dispatchX[0] = 1; lv.dispatchX[1] = 1; lv.dispatchX[2] = 1;
        lv.kernelX.dispatchSize = lv.dispatchX;
        this.pendingJobs.push(lv.kernelX);
      }
    }
    (this.uCenter0.value as Vector2).set(this.l0.ox * this.l0.texel, this.l0.oz * this.l0.texel);

    // Per-frame 2-cascade dynamicField (meadowTone + windBand), snapped to texel multiples for zero swimming
    (this.uDynCenter0.value as Vector2).set(
      Math.round(cam.x / DYN_L0_TEXEL) * DYN_L0_TEXEL,
      Math.round(cam.z / DYN_L0_TEXEL) * DYN_L0_TEXEL,
    );
    (this.uDynCenter1.value as Vector2).set(
      Math.round(cam.x / DYN_L1_TEXEL) * DYN_L1_TEXEL,
      Math.round(cam.z / DYN_L1_TEXEL) * DYN_L1_TEXEL,
    );
    this.pendingJobs.push(this.dynKernel0, this.dynKernel1);
    return this.pendingJobs;
  }

  /** Incrementally bake newly entered clipmap strips + per-frame dynamicField in one batched submission. */
  update(renderer: WebGPURenderer, cam: Vector3) {
    const jobs = this.collectDispatches(cam);
    if (jobs.length) renderer.compute(jobs);
  }

  private collectLevel(lv: ClipLevel, cam: Vector3) {
    const nx = Math.round(cam.x / lv.texel);
    const nz = Math.round(cam.z / lv.texel);
    if (!lv.initialized || Math.abs(nx - lv.ox) >= SIZE || Math.abs(nz - lv.oz) >= SIZE) {
      lv.ox = nx;
      lv.oz = nz;
      lv.initialized = true;
      (lv.uRectZ.value as Vector4).set(nx - HALF, nz - HALF, SIZE, SIZE);
      lv.dispatchZ[0] = SIZE / 8; lv.dispatchZ[1] = SIZE / 8; lv.dispatchZ[2] = 1;
      lv.kernelZ.dispatchSize = lv.dispatchZ;
      this.pendingJobs.push(lv.kernelZ);
      return;
    }
    const dx = nx - lv.ox;
    const dz = nz - lv.oz;
    // Step in 8-texel workgroup multiples (l0: 1.25 m << 8 m margin; lt: 0.44 m << 2 m; lh: 0.75 m << 4 m; l1: 6.8 m << 16 m).
    // Cuts per-frame compute passes by 4-25x and fills 100% of every 8x8 workgroup with zero stale-edge risk.
    const adx = Math.abs(dx), adz = Math.abs(dz);
    if (adx < 8 && adz < 8) return;
    const stepX = adx >= 8 ? (dx > 0 ? (adx & ~7) : -(adx & ~7)) : 0;
    const stepZ = adz >= 8 ? (dz > 0 ? (adz & ~7) : -(adz & ~7)) : 0;
    const tx = lv.ox + stepX;
    const tz = lv.oz + stepZ;

    const w = Math.abs(stepX);
    if (stepX !== 0) {
      const sx = stepX > 0 ? lv.ox + HALF : tx - HALF;
      (lv.uRectX.value as Vector4).set(sx, tz - HALF, w, SIZE);
      lv.dispatchX[0] = w >> 3; lv.dispatchX[1] = SIZE >> 3; lv.dispatchX[2] = 1;
      lv.kernelX.dispatchSize = lv.dispatchX;
      this.pendingJobs.push(lv.kernelX);
    }
    if (stepZ !== 0) {
      const h = Math.abs(stepZ);
      const sz = stepZ > 0 ? lv.oz + HALF : tz - HALF;
      // Exclude the X strip's width so the diagonal corner overlap is never baked twice
      const zx = stepX < 0 ? tx - HALF + w : tx - HALF;
      const zw = SIZE - w;
      if (zw > 0) {
        (lv.uRectZ.value as Vector4).set(zx, sz, zw, h);
        lv.dispatchZ[0] = Math.ceil(zw / 8); lv.dispatchZ[1] = h >> 3; lv.dispatchZ[2] = 1;
        lv.kernelZ.dispatchSize = lv.dispatchZ;
        this.pendingJobs.push(lv.kernelZ);
      }
    }
    lv.ox = tx;
    lv.oz = tz;
  }

  private sampleTex(xz: N, t0: StorageTexture, t1: StorageTexture): N {
    const d0 = xz.sub(this.uCenter0);
    const inL0 = max(abs(d0.x), abs(d0.y)).lessThan(L0_VALID);
    const out = vec4(0).toVar();
    If(inL0, () => {
      out.assign(texture(t0, xz.div(L0_EXTENT)).level(float(0)));
    }).Else(() => {
      out.assign(texture(t1, xz.div(L1_EXTENT)).level(float(0)));
    });
    return out;
  }

  /** vec4(patchNoise, heartGate, bloomRaw, farMassRaw) */
  sampleA = (xz: N): N => this.sampleTex(xz, this.l0.texA, this.l1.texA);
  /** vec4(farStroke, farBloomBase, palePatchBase, nearMottleRaw) */
  sampleB = (xz: N): N => this.sampleTex(xz, this.l0.texB, this.l1.texB);
  /** vec4(swardMid, swardBroad, clumpWarpX, clumpWarpY) */
  sampleC = (xz: N): N => this.sampleTex(xz, this.l0.texC, this.l1.texC);
  /** vec4(flowerDrift, depthJit+0.5, ridgeStand0, standSun) */
  sampleD = (xz: N): N => this.sampleTex(xz, this.l0.texD, this.l1.texD);
  /** vec4(tuftFieldRaw, (tf0-tf1)*0.5+0.5, 0, 1) at 5.5cm/texel for dist < 26m */
  sampleTuft = (xz: N): N => texture(this.lt.tex, xz.div(LT_EXTENT)).level(float(0));
  /** vec4(hollowRaw, hollowRagRaw, groupLean, 1) at 9.4cm/texel for dist < 44m */
  sampleHollow = (xz: N): N => texture(this.lh.tex, xz.div(LH_EXTENT)).level(float(0));
  /** Alias for sampleHollow: vec4(hollowRaw, hollowRagRaw, groupLean, 1) */
  sampleHol = (xz: N): N => texture(this.lh.tex, xz.div(LH_EXTENT)).level(float(0));

  /** Direct L0 fetch for layers guaranteed inside 72m of camera (e.g. hero/blade/shells). */
  sampleA0 = (xz: N): N => texture(this.l0.texA, xz.div(L0_EXTENT)).level(float(0));
  sampleB0 = (xz: N): N => texture(this.l0.texB, xz.div(L0_EXTENT)).level(float(0));
  sampleC0 = (xz: N): N => texture(this.l0.texC, xz.div(L0_EXTENT)).level(float(0));
  sampleD0 = (xz: N): N => texture(this.l0.texD, xz.div(L0_EXTENT)).level(float(0));

  /** Direct L1 fetch for layers guaranteed strictly outside 72m of camera (e.g. ridge isOuter >= 96m, Terrain LOD1+). */
  sampleA1 = (xz: N): N => texture(this.l1.texA, xz.div(L1_EXTENT)).level(float(0));
  sampleB1 = (xz: N): N => texture(this.l1.texB, xz.div(L1_EXTENT)).level(float(0));
  sampleC1 = (xz: N): N => texture(this.l1.texC, xz.div(L1_EXTENT)).level(float(0));
  sampleD1 = (xz: N): N => texture(this.l1.texD, xz.div(L1_EXTENT)).level(float(0));
  sampleDL1 = (xz: N): N => texture(this.l1.texD, xz.div(L1_EXTENT)).level(float(0));

  /** Per-frame dynamicField: vec4(tone.x, tone.y, tone.z, gust) */
  sampleDynamic0 = (xz: N): N =>
    texture(this.dynL0, xz.sub(this.uDynCenter0).div(DYN_L0_EXTENT).add(0.5)).level(float(0));
  sampleDynamicL1 = (xz: N): N =>
    texture(this.dynL1, xz.sub(this.uDynCenter1).div(DYN_L1_EXTENT).add(0.5)).level(float(0));
  sampleDynamic = (xz: N): N => {
    const d0 = xz.sub(this.uDynCenter0);
    const inL0 = max(abs(d0.x), abs(d0.y)).lessThan(DYN_L0_VALID);
    const out = vec4(0).toVar();
    If(inL0, () => {
      out.assign(this.sampleDynamic0(xz));
    }).Else(() => {
      out.assign(this.sampleDynamicL1(xz));
    });
    return out;
  };

  dispose() {
    for (const lv of [this.l0, this.l1, this.lt, this.lh]) {
      for (const t of lv.textures) t.dispose();
    }
    this.dynL0.dispose();
    this.dynL1.dispose();
  }
}
