// Wildflower meadow: 2-level GPU-driven foliage with world-snapped coarse tile culling,
// dispatchWorkgroupsIndirect, workgroup compaction, site-first flower compute, and 1-tri flower cards (GAME_DESIGN §1.6).
//
// Pass 0 (reset): zeroes drawArgs[1], farDrawArgs[1], and dispatchArgs[0] for all layers.
// Pass 1 (tile culler): tests world-snapped coarse tiles (1 tile = 64 tufts or 64 flower sites)
//   against patch bounds, radial range, and 6-plane viewProj frustum using 5-point terrain heights
//   and generous vertical/horizontal padding. Writes visible (gx, gz, isOuter) tiles to a per-layer
//   RGBA32F StorageTexture and atomically increments dispatchArgs[0].
// Pass 2 (indirect scatter): computeKernel([64]) with dispatchSize = dispatchArgs. Each workgroup
//   evaluates 1 visible tile (64 tufts via 8x8 stratified deterministic world-stable hashing, or
//   64 flower sites with a tiny per-site head loop), uses 4-texel heightAndNormalAt, single-midpoint
//   dynamic shadows, and workgroup-compacted atomic appends into indirect draw buffers.
import {
  InstancedBufferGeometry, BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicNodeMaterial, Group, Vector3, Matrix4, DoubleSide,
  IndirectStorageBufferAttribute, StorageTexture, RGBAFormat, FloatType, NearestFilter,
  type WebGPURenderer, type PerspectiveCamera,
} from 'three/webgpu';
import {
  Fn, attribute, instanceIndex, workgroupId, localId, workgroupArray, workgroupBarrier, hash, float, int, uint, vec2, vec3, vec4, ivec2, uvec4,
  floor, mix, smoothstep, max, abs, normalize, cos, sin, clamp, varying, cameraPosition, mrt, length, dot, select, step, min, pow, sqrt,
  saturate, instancedArray, If, Loop, cross, sign, storage, textureLoad, textureStore, atomicAdd, atomicLoad, atomicStore, Discard,
  packHalf2x16, unpackHalf2x16, packUnorm4x8, unpackUnorm4x8,
} from 'three/tsl';
import { MEADOW, SUN_DIR, EMBANK } from '../../config/look';
import { QUALITY } from '../../config/quality';
import { col } from '../tsl/palette';
import {
  fieldShadow, windBand, WIND_DIR, meadowUniforms, meadowFrame, meadowTone, fieldLight, riderCapsule, clumpAt, clumpFromWarp, domeLight, canopyAt,
  translucency, flowerDrift, farGold, palePatch, driftPatchWithHeart, driftPatchFromCache, tuftField, skim, driftHeart, driftHeartFromCache,
  hollowAt, hollowFade, nearMottle, nearMottleFromRaw, farMassFactor, farMassFactorFromRaw, farBloom, farBloomFromBase, bloomIn, bloomInFromRaw,
  depthJitRaw, ridgeStandRaw, groupLeanRaw,
} from '../tsl/wind';
import { TRAIL_SIZE } from './TrailMap';
import { vnoise2 } from '../tsl/noise';
import { sunDirNode } from '../tsl/sunVisibility';
import { ceilingLight, groundVis, groundContact, wallXNode, spurShade, wallStands, type GroundShading } from './Terrain';
import { hazeTransmitFrom, endlessVeil, hazeColor, aerialUniforms } from '../tsl/aerial';
import { farMeadowColor } from '../tsl/skyColor';
import { tweak } from '../../debug/tweak';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

// Typed TSL pack/unpack wrappers (@types/three returns raw PackFloatNode instead of ShaderNodeObject)
const pHalf2 = (v: N): N => packHalf2x16(v);
const uHalf2 = (v: N): N => unpackHalf2x16(v);
const pUnorm4 = (v: N): N => packUnorm4x8(v);
const uUnorm4 = (v: N): N => unpackUnorm4x8(v);

export { meadowFrame };

const sunXzLen = Math.hypot(SUN_DIR[0], SUN_DIR[2]) || 1;
const SUN_XZ_N = vec2(SUN_DIR[0] / sunXzLen, SUN_DIR[2] / sunXzLen);

const TILE_TEX_W = 128;
const TILE_TEX_SHIFT = 7; // 1 << 7 === 128

function makeTileTexture(maxTiles: number): StorageTexture {
  const h = Math.max(1, Math.ceil(maxTiles / TILE_TEX_W));
  const t = new StorageTexture(TILE_TEX_W, h);
  t.format = RGBAFormat;
  t.type = FloatType;
  t.magFilter = NearestFilter;
  t.minFilter = NearestFilter;
  t.generateMipmaps = false;
  (t as unknown as { mipmapsAutoUpdate?: boolean }).mipmapsAutoUpdate = false;
  return t;
}

/**
 * `leaves` leaves sharing a root, each `segs` rows of two verts and a needle tip.
 * bladeUV = (side -1..1, t 0..1, which leaf of the fan): one attribute, so the six per-tuft
 * streams still fit WebGPU's eight vertex buffers.
 */
function leafGeometry(leaves: number, segs: number) {
  const pos: number[] = [], uvs: number[] = [], idx: number[] = [];
  for (let b = 0; b < leaves; b++) {
    const o = pos.length / 3;
    for (let i = 0; i < segs; i++) {
      const t = i / segs;
      pos.push(-1, t, 0, 1, t, 0);
      uvs.push(-1, t, b, 1, t, b);
    }
    pos.push(0, 1, 0);
    uvs.push(0, 1, b);
    for (let i = 0; i < segs - 1; i++) {
      const a = o + i * 2;
      idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
    const top = o + (segs - 1) * 2;
    idx.push(top, top + 1, top + 2);
  }
  const g = new InstancedBufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('bladeUV', new Float32BufferAttribute(uvs, 3));
  g.setIndex(idx);
  return g;
}

/**
 * 1-triangle circumscribing equilateral flower card: inradius 1 encloses the entire unit circle
 * (5x fewer triangles and 3-4x fewer 2x2 fragment quads than the old 5-tri fan).
 */
function flowerGeometry() {
  const s3 = Math.sqrt(3);
  const verts = [0, 2, 1, -s3, -1, 1, s3, -1, 1];
  const uvs = [0, 2, -s3, -1, s3, -1];
  const g = new InstancedBufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(verts, 3));
  g.setAttribute('bladeUV', new Float32BufferAttribute(uvs, 2));
  g.setIndex([0, 1, 2]);
  return g;
}

type Kind = 'hero' | 'blade' | 'far' | 'ridge' | 'flower';
interface LayerSpec {
  kind: Kind;
  count: number;
  patch: number;
  ahead: number;
  leaves: number;
  segs: number;
  salt: number;
  /** Optional distance (m) beyond which tufts route to a second indirect draw with `farSegs` segments. */
  lodDist?: number;
  farSegs?: number;
}

interface TileGridSpec {
  tileSize: number;
  gridN: number;
  tilesInner: number;
  tileSizeOuter: number;
  gridNOuter: number;
  maxTiles: number;
}

interface Layer {
  spec: LayerSpec;
  mesh: Mesh;
  tileTex: StorageTexture;
  cull: N;
  compute: N;
}

interface ResetTarget {
  node: N;
  elem: number;
}

/** Deterministic world-stable masked uint seed from integer tile coords (gx, gz) and local lane tid. */
function tileSeedUint(gx: N, gz: N, tid: N, salt: number, maskBits: number): N {
  const ux = int(gx).toUint();
  const uz = int(gz).toUint();
  const h0 = ux.mul(uint(374761393))
    .bitXor(uz.mul(uint(668265263)))
    .bitXor(tid.mul(uint(1442695041)))
    .bitXor(uint(((salt * 2654435761) ^ 1013904223) >>> 0));
  const h1 = h0.bitXor(h0.shiftRight(uint(16))).mul(uint(2246822519));
  const h2 = h1.bitXor(h1.shiftRight(uint(13))).mul(uint(3266489917));
  return h2.bitXor(h2.shiftRight(uint(16))).bitAnd(uint(maskBits));
}

function buildTileGrid(L: LayerSpec): TileGridSpec {
  if (L.kind === 'ridge') {
    const effInner = Math.max(1, L.count * (1 - MEADOW.skylineShare) * MEADOW.ridgeDensity);
    const effOuter = Math.max(1, L.count * MEADOW.skylineShare * MEADOW.ridgeDensity);
    const tileSize = (8 * L.patch) / Math.sqrt(effInner);
    const gridN = Math.ceil(L.patch / tileSize) + 2;
    const tilesInner = gridN * gridN;
    const tileSizeOuter = (8 * MEADOW.skylinePatch) / Math.sqrt(effOuter);
    const gridNOuter = Math.ceil(MEADOW.skylinePatch / tileSizeOuter) + 2;
    return {
      tileSize, gridN, tilesInner,
      tileSizeOuter, gridNOuter,
      maxTiles: tilesInner + gridNOuter * gridNOuter,
    };
  }
  const units = L.kind === 'flower' ? Math.max(1, L.count / MEADOW.flowerCluster) : Math.max(1, L.count);
  const tileSize = (8 * L.patch) / Math.sqrt(units);
  const gridN = Math.ceil(L.patch / tileSize) + 2;
  const maxTiles = gridN * gridN;
  return { tileSize, gridN, tilesInner: maxTiles, tileSizeOuter: tileSize, gridNOuter: 0, maxTiles };
}

export class Meadow {
  readonly group = new Group();
  readonly meshes: Mesh[] = [];
  private layers: Layer[] = [];
  private resets: N[] = [];

  constructor(sh: GroundShading, hasFirstInstance = true) {
    const specs: LayerSpec[] = [
      // Two overlapping distributions of simple blades share this draw.
      { kind: 'ridge', count: Math.round(MEADOW.ridgeCount * QUALITY.meadow.ridgeScale), patch: MEADOW.ridgePatch, ahead: MEADOW.ridgeAhead, leaves: MEADOW.ridgeBlades, segs: 1, salt: 503 },
      { kind: 'far', count: Math.round(MEADOW.tuftCount * QUALITY.meadow.farScale), patch: MEADOW.tuftPatch, ahead: MEADOW.tuftAhead, leaves: MEADOW.farBlades, segs: QUALITY.meadow.farSegs, salt: 101 },
      { kind: 'blade', count: Math.round(MEADOW.bladeCount * QUALITY.meadow.bladeScale), patch: MEADOW.bladePatch, ahead: MEADOW.bladeAhead, leaves: MEADOW.tuftBlades, segs: QUALITY.meadow.bladeSegs, lodDist: 10, farSegs: QUALITY.meadow.bladeFarSegs, salt: 0 },
      { kind: 'hero', count: Math.round(MEADOW.heroCount * QUALITY.meadow.heroScale), patch: MEADOW.heroPatch, ahead: MEADOW.heroAhead, leaves: MEADOW.heroBlades, segs: QUALITY.meadow.heroSegs, lodDist: 5.5, farSegs: QUALITY.meadow.heroFarSegs, salt: 307 },
      { kind: 'flower', count: Math.round(MEADOW.flowerCount * QUALITY.meadow.flowerScale), patch: MEADOW.flowerPatch, ahead: MEADOW.flowerAhead, leaves: 1, segs: 1, salt: 211 },
    ];
    this.group.matrixAutoUpdate = false;
    const resetTargets: ResetTarget[] = [];

    for (const L of specs) {
      // look-dev: ?debug=1&t.grass_<kind>=0..1 scales a layer's count (0 drops it) for frame-cost study
      L.count = Math.round(L.count * tweak(`grass_${L.kind}`, 1));
      if (L.count === 0) continue;

      const grid = buildTileGrid(L);
      const tileTex = makeTileTexture(grid.maxTiles);
      const dispatchArgs = new IndirectStorageBufferAttribute(new Uint32Array([0, 1, 1]), 3);
      const dispatchArgsNode: N = storage(dispatchArgs, 'uint', 3).toAtomic();
      resetTargets.push({ node: dispatchArgsNode, elem: 0 });

      // Non-zero firstInstance in drawIndexedIndirect requires WebGPU's optional 'indirect-first-instance' feature.
      // Also collapse to a single draw bucket when segs === farSegs (e.g. blade 1-seg 4-tri bucket).
      const hasLod = hasFirstInstance && L.kind !== 'flower' && L.lodDist !== undefined && L.farSegs !== undefined && L.segs !== L.farSegs;
      const nearCap = hasLod ? Math.ceil(L.count * 0.75) : Math.ceil(L.count * 1.15);
      const farCap = hasLod ? Math.ceil(L.count * 1.15) : 0;
      const totalCap = nearCap + farCap;

      // Packed instance streams:
      // - hero / blade (48 B): vec4(rootP, h) + uvec4(U0) + uvec4(U1)
      // - far / ridge (32 B): vec4(rootP, h) + uvec4(bendV, rootCol, tipCol, halfW_jit)
      // - flower (32 B): vec4(head, width) + uvec4(rgb_rg, rgb_b, packed4x8, headId)
      const isFarPacked = L.kind === 'far' || L.kind === 'ridge';
      const bufs: N[] = L.kind === 'flower' || isFarPacked
        ? [instancedArray(totalCap, 'vec4'), instancedArray(totalCap, 'uvec4')]
        : [instancedArray(totalCap, 'vec4'), instancedArray(totalCap, 'uvec4'), instancedArray(totalCap, 'uvec4')];
      const geo = L.kind === 'flower' ? flowerGeometry() : leafGeometry(L.leaves, L.segs);
      geo.instanceCount = nearCap;
      const args = new IndirectStorageBufferAttribute(new Uint32Array([geo.index!.count, 0, 0, 0, 0]), 5);
      geo.setIndirect(args);
      const argsNode: N = storage(args, 'uint', 5).toAtomic();
      resetTargets.push({ node: argsNode, elem: 1 });
      const mat = L.kind === 'flower'
        ? this.flowerMaterial(L, bufs)
        : isFarPacked
          ? this.farLeafMaterial(L, bufs)
          : this.leafMaterial(L, bufs);

      let farArgsNode: N = null;
      let farMesh: Mesh | null = null;
      if (hasLod) {
        const farGeo = leafGeometry(L.leaves, L.farSegs!);
        farGeo.instanceCount = farCap;
        const farArgs = new IndirectStorageBufferAttribute(new Uint32Array([farGeo.index!.count, 0, 0, 0, nearCap]), 5);
        farGeo.setIndirect(farArgs);
        farArgsNode = storage(farArgs, 'uint', 5).toAtomic();
        resetTargets.push({ node: farArgsNode, elem: 1 });
        farMesh = new Mesh(farGeo as unknown as BufferGeometry, mat);
        farMesh.frustumCulled = false;
        farMesh.matrixAutoUpdate = false;
        farMesh.name = `meadow-${L.kind}`;
        farMesh.renderOrder = L.kind === 'hero' ? -5 : L.kind === 'blade' ? -3 : L.kind === 'far' ? -2 : -1;
      }

      const cull = this.tileCullKernel(sh, L, grid, tileTex, dispatchArgsNode).compute(grid.maxTiles);
      const scatterFn = L.kind === 'flower'
        ? this.flowerKernel(sh, L, grid, tileTex, bufs, argsNode, totalCap)
        : this.bladeKernel(sh, L, grid, tileTex, bufs, argsNode, nearCap, totalCap, farArgsNode);
      const compute = scatterFn.computeKernel([64]);
      (compute as N).dispatchSize = dispatchArgs;

      const mesh = new Mesh(geo as unknown as BufferGeometry, mat);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.name = `meadow-${L.kind}`;
      // Strict front-to-back opaque leaf order: hero near (-6) -> hero far (-5) -> blade near (-4) -> blade far (-3) -> far (-2) -> ridge (-1)
      mesh.renderOrder = L.kind === 'hero' ? -6 : L.kind === 'blade' ? -4 : L.kind === 'far' ? -2 : L.kind === 'ridge' ? -1 : 3;
      this.group.add(mesh);
      this.meshes.push(mesh);
      if (farMesh) {
        this.group.add(farMesh);
        this.meshes.push(farMesh);
      }
      this.layers.push({ spec: L, mesh, tileTex, cull, compute });
    }

    // Unified Pass 0 reset kernels chunked to <= 8 storage buffers per shader stage (WebGPU limit).
    for (let i = 0; i < resetTargets.length; i += 8) {
      const chunk = resetTargets.slice(i, i + 8);
      const resetKernel = Fn(() => {
        for (const t of chunk) {
          atomicStore(t.node.element(t.elem), uint(0));
        }
      })().compute(1);
      this.resets.push(resetKernel);
    }
  }

  /**
   * Pass 1: Coarse world-snapped tile culler.
   * Each thread tests 1 tile (64 tufts or 64 flower sites) against patch box, radial [rMin, rMax],
   * and 6-plane viewProj frustum using 5-point terrain heights + generous vertical/horizontal pad
   * so ZERO tiles near screen edges or hill crests ever clip.
   */
  private tileCullKernel(sh: GroundShading, L: LayerSpec, grid: TileGridSpec, tileTex: StorageTexture, dispatchArgsNode: N) {
    const T = sh.terrain;
    const ridge = L.kind === 'ridge';
    const far = L.kind === 'far';
    const flower = L.kind === 'flower';
    const nocull = tweak('grass_nocull', 0);
    const flowerRMax = tweak('grass_thin1', MEADOW.flowerFarThin[1]) + 2.5;
    const extraR = flower ? 1.2 : ridge ? 2.0 : 1.0;

    return Fn(() => {
      const idx = instanceIndex;
      If(idx.lessThan(uint(grid.maxTiles)), () => {
        const isOuter: N = ridge ? idx.greaterThanEqual(uint(grid.tilesInner)) : float(0).greaterThan(1);
        const localIdx: N = ridge ? select(isOuter, idx.sub(uint(grid.tilesInner)), idx) : idx;
        const gn: N = ridge ? select(isOuter, uint(grid.gridNOuter), uint(grid.gridN)) : uint(grid.gridN);
        const halfGn: N = ridge ? select(isOuter, float(Math.floor(grid.gridNOuter / 2)), float(Math.floor(grid.gridN / 2))) : float(Math.floor(grid.gridN / 2));
        const TS: N = ridge ? select(isOuter, float(grid.tileSizeOuter), float(grid.tileSize)) : float(grid.tileSize);
        const Lp: N = ridge ? select(isOuter, float(MEADOW.skylinePatch), float(L.patch)) : float(L.patch);
        const ahead: N = ridge ? select(isOuter, float(MEADOW.skylineAhead), float(L.ahead)) : float(L.ahead);

        const lz: N = localIdx.div(gn);
        const lx: N = localIdx.sub(lz.mul(gn));
        const c: N = meadowFrame.camXZ.add(meadowFrame.fwdXZ.mul(ahead));
        const gx0: N = floor(c.x.div(TS)).sub(halfGn);
        const gz0: N = floor(c.y.div(TS)).sub(halfGn);
        const gx: N = gx0.add(float(lx));
        const gz: N = gz0.add(float(lz));

        const halfTS: N = TS.mul(0.5);
        const tcx: N = gx.add(0.5).mul(TS);
        const tcz: N = gz.add(0.5).mul(TS);
        const halfDiag: N = TS.mul(Math.SQRT1_2);

        // 1. Patch square overlap (ensures baseFade > 0.002 somewhere inside tile)
        const dxC: N = max(abs(tcx.sub(c.x)).sub(halfTS), 0);
        const dzC: N = max(abs(tcz.sub(c.y)).sub(halfTS), 0);
        const inPatch: N = max(dxC, dzC).lessThan(Lp.mul(0.5));

        // 2. Radial [rMin, rMax] overlap
        const distC: N = length(vec2(tcx, tcz).sub(meadowFrame.camXZ));
        const dMin: N = max(distC.sub(halfDiag.add(extraR)), 0);
        const dMax: N = distC.add(halfDiag.add(extraR));

        let inRadial: N;
        if (ridge) {
          const rMin = select(isOuter, float(MEADOW.skylineFade[0] - 1), float(MEADOW.ridgeFade[0] - 1));
          const rMax = select(isOuter, float(MEADOW.skylineFade[3] + MEADOW.ridgeFadeJit * 0.5 + 1.5), float(MEADOW.ridgeFade[3] + MEADOW.ridgeFadeJit * 0.5 + 1.5));
          inRadial = dMax.greaterThan(rMin).and(dMin.lessThan(rMax));
        } else if (far) {
          const rMin = float(MEADOW.bladeFade[0] - 7 - MEADOW.bladeFadeJit * 0.5 - 1.5);
          const rMax = float(MEADOW.farFade[1] + MEADOW.farFadeJit * 0.5 + 1.5);
          inRadial = dMax.greaterThan(rMin).and(dMin.lessThan(rMax));
        } else if (L.kind === 'blade') {
          const rMax = float(MEADOW.bladeFade[1] + MEADOW.bladeFadeJit * 0.5 + 1.5);
          inRadial = dMax.greaterThan(2.5).and(dMin.lessThan(rMax));
        } else if (flower) {
          inRadial = dMax.greaterThan(MEADOW.flowerLensClear[0] - 1).and(dMin.lessThan(flowerRMax));
        } else {
          // hero
          inRadial = dMax.greaterThan(0.5).and(dMin.lessThan(L.patch + L.ahead + 4));
        }

        If(inPatch.and(inRadial), () => {
          const keepTile = float(1).toVar();
          if (!nocull) {
            // 5-point height sample (center + 4 corners) captures steep cliffs/embankments/hill crests
            // so bounding sphere NEVER clips tiles near screen edges or crests in any camera shot!
            const hc = T.heightAt(vec2(tcx, tcz));
            const h00 = T.heightAt(vec2(tcx.sub(halfTS), tcz.sub(halfTS)));
            const h10 = T.heightAt(vec2(tcx.add(halfTS), tcz.sub(halfTS)));
            const h01 = T.heightAt(vec2(tcx.sub(halfTS), tcz.add(halfTS)));
            const h11 = T.heightAt(vec2(tcx.add(halfTS), tcz.add(halfTS)));
            const yMin = min(hc, min(min(h00, h10), min(h01, h11)));
            const yMax = max(hc, max(max(h00, h10), max(h01, h11)));
            const yMid = yMin.add(yMax).mul(0.5).add(0.5);
            const yHalf = yMax.sub(yMin).mul(0.5).add(4.0);
            // Generous sphere radius >= tileDiag * 0.75 + 4m (and larger when vertical slope span is tall)
            const tileR = max(length(vec2(halfDiag.add(extraR + 2.0), yHalf)), TS.mul(1.06).add(4.0));
            const clip = meadowFrame.viewProj.mul(vec4(tcx, yMid, tcz, 1));
            const inFrustum = distC.lessThan(halfDiag.add(6.0)).or(
              clip.w.greaterThan(tileR.negate())
                .and(abs(clip.x).lessThan(clip.w.add(meadowFrame.projPad.x.mul(tileR))))
                .and(abs(clip.y).lessThan(clip.w.add(meadowFrame.projPad.y.mul(tileR))))
            );
            If(inFrustum.not(), () => { keepTile.assign(0); });
          }

          If(keepTile.greaterThan(0.5), () => {
            const outIdx = (atomicAdd(dispatchArgsNode.element(0), uint(1)) as N).toVar('tIdx');
            const tx = int(outIdx.bitAnd(uint(TILE_TEX_W - 1)));
            const ty = int(outIdx.shiftRight(uint(TILE_TEX_SHIFT)));
            const outerF: N = ridge ? select(isOuter, float(1), float(0)) : float(0);
            textureStore(tileTex, ivec2(tx, ty), vec4(gx, gz, outerF, 0)).toWriteOnly();
          });
        });
      });
    })();
  }

  /**
   * Pass 2 (blade layers: hero, blade, far, ridge):
   * 1 workgroup [64, 1, 1] per visible tile via dispatchWorkgroupsIndirect.
   * Uses 8x8 stratified world-stable placement, 4-texel heightAndNormalAt, cheap hash trailRag,
   * single-midpoint dynamic shadows (exact root+tip ceiling shadow from 1 ceilingAt fetch),
   * and workgroup-compacted global atomic appends (64x fewer global atomics!).
   */
  private bladeKernel(
    sh: GroundShading, L: LayerSpec, grid: TileGridSpec, tileTex: StorageTexture,
    bufs: N[], argsNode: N, nearCap: number, totalCap: number, farArgsNode: N,
  ) {
    const T = sh.terrain;
    const cache = sh.cache;
    const ridge = L.kind === 'ridge';
    const far = L.kind === 'far' || ridge;
    const [bP, bU0, bU1] = bufs;
    const useL0Only = L.kind === 'hero' || L.kind === 'blade';
    const salt = L.salt;
    const nocull = tweak('grass_nocull', 0);
    const padR = ridge ? 1.8 : 1.05;
    const nearBodyVal = tweak('grass_nearbody', MEADOW.nearBody);
    const nearTipVal = tweak('grass_neartip', MEADOW.nearTip);
    const nb0 = tweak('grass_nb0', MEADOW.nearBodyAt[0]);
    const nb1 = tweak('grass_nb1', MEADOW.nearBodyAt[1]);
    const farLiftVal = tweak('grass_farlift', MEADOW.shellFarLift);
    const lift0 = tweak('grass_lift0', MEADOW.shellFarLiftAt[0]);
    const lift1 = tweak('grass_lift1', MEADOW.shellFarLiftAt[1]);
    const noVis = tweak('grass_novis', 0);
    const ridgeFarFloor = tweak('ridge_farfloor', MEADOW.ridgeFarFloor);
    const farLeafFloor = tweak('grass_farfloor', MEADOW.farLeafFloor);
    const ridgeFarV = tweak('ridge_farv', MEADOW.ridgeFarV);

    return Fn(() => {
      // Workgroup-shared compaction counters & global base offsets (uniform across all 64 lanes)
      const wgCounts: N = workgroupArray('uint', 2).toAtomic();
      const wgBases: N = workgroupArray('uint', 2);
      const tid = localId.x;
      const wgId = workgroupId.x;

      If(tid.equal(uint(0)), () => {
        atomicStore(wgCounts.element(uint(0)), uint(0));
        if (farArgsNode) atomicStore(wgCounts.element(uint(1)), uint(0));
      });
      workgroupBarrier();

      const tile = textureLoad(tileTex, ivec2(int(wgId.bitAnd(uint(TILE_TEX_W - 1))), int(wgId.shiftRight(uint(TILE_TEX_SHIFT)))));
      const gx = tile.x;
      const gz = tile.y;
      const isOuter = tile.z.greaterThan(0.5);
      const ring = (near: number, distant: number): N => ridge ? select(isOuter, float(distant), float(near)) : float(near);
      const TS: N = ridge ? select(isOuter, float(grid.tileSizeOuter), float(grid.tileSize)) : float(grid.tileSize);
      const Lp: N = ring(L.patch, MEADOW.skylinePatch);
      const fiUint = tileSeedUint(gx, gz, tid, salt, 0xfffff);
      const fi = float(fiUint);

      // Direct L0 on hero/blade (<=46 m), direct L1 on far/ridge (>=23 m macro fields):
      // keeps every compute kernel strictly <= 14 sampled textures (WebGPU universal limit = 16)
      // and eliminates L0/L1 branch divergence completely!
      const sampleA = (xz: N) => (useL0Only ? cache!.sampleA0(xz) : cache!.sampleA1(xz));
      const sampleB = (xz: N) => (useL0Only ? cache!.sampleB0(xz) : cache!.sampleB1(xz));
      const sampleC = (xz: N) => (useL0Only ? cache!.sampleC0(xz) : cache!.sampleC1(xz));
      const sampleD = (xz: N) => (useL0Only ? cache!.sampleD0(xz) : cache!.sampleDL1(xz));
      const sampleDyn = (xz: N) => (useL0Only ? cache!.sampleDynamic0(xz) : cache!.sampleDynamicL1(xz));

      // 8x8 stratified world-stable position inside tile (gx, gz): zero swimming + high L1 texture locality
      const s1 = hash(fi.add(salt));
      const s2 = hash(fi.add(salt + 7919));
      const sx = float(tid.bitAnd(uint(7)));
      const sz = float(tid.shiftRight(uint(3)));
      const pxz: N = vec2(gx.add(sx.add(s1).div(8)), gz.add(sz.add(s2).div(8))).mul(TS);

      const cam: N = meadowFrame.camPos;
      const c = meadowFrame.camXZ.add(meadowFrame.fwdXZ.mul(ring(L.ahead, MEADOW.skylineAhead)));
      const edge = max(abs(pxz.x.sub(c.x)), abs(pxz.y.sub(c.y)));
      const baseFade: N = float(1).sub(smoothstep(Lp.mul(L.kind === 'hero' ? 0.22 : 0.42), Lp.mul(0.5), edge));
      const toCam = pxz.sub(cam.xz);
      const camDist = length(toCam);

      const range = (idx: number) => ring(MEADOW.ridgeFade[idx], MEADOW.skylineFade[idx]);
      let passCheap: N = baseFade.greaterThan(0.002);
      if (ridge) {
        passCheap = passCheap
          .and(camDist.greaterThan(range(0)))
          .and(camDist.lessThan(range(3).add(MEADOW.ridgeFadeJit * 0.5 + 0.5)));
      } else if (far) {
        passCheap = passCheap
          .and(camDist.greaterThan(MEADOW.bladeFade[0] - 7 - MEADOW.bladeFadeJit * 0.5 - 0.5))
          .and(camDist.lessThan(MEADOW.farFade[1] + MEADOW.farFadeJit * 0.5 + 0.5));
      } else if (L.kind === 'blade') {
        passCheap = passCheap
          .and(camDist.greaterThan(2.5))
          .and(camDist.lessThan(MEADOW.bladeFade[1] + MEADOW.bladeFadeJit * 0.5 + 0.5));
      } else {
        passCheap = passCheap.and(camDist.greaterThan(0.5));
      }

      // Per-lane staged outputs for post-barrier compacted scatter (48 B hero/blade, 32 B far/ridge)
      const emitted = uint(0).toVar('emit');
      const localSlot = uint(0).toVar('lSlot');
      const outP = vec4(0, 0, 0, 0).toVar();
      const outU0 = uvec4(0, 0, 0, 0).toVar();
      const outU1 = far ? null : uvec4(0, 0, 0, 0).toVar();

      If(passCheap, () => {
        // Evaluate hero dropout and cached radial/stand fade BEFORE T.heightAndNormalAt(pxz)
        // so culled tufts skip 4 r32float heightfield loads!
        const cD: N = cache ? sampleD(pxz) : null;
        const fade = baseFade.toVar();
        const ridgeStand0 = float(0.5).toVar();
        if (ridge || far || L.kind === 'blade') {
          const depthJit: N = cache ? cD.y.sub(0.5) : depthJitRaw(pxz).sub(0.5);
          if (ridge) {
            const d = camDist.add(depthJit.mul(MEADOW.ridgeFadeJit));
            const crown = smoothstep(range(0), range(1), camDist).mul(float(1).sub(smoothstep(range(2), range(3), d)));
            const rs0: N = cache ? cD.z : ridgeStandRaw(pxz);
            ridgeStand0.assign(rs0);
            fade.assign(fade.mul(crown).mul(ring(1, 1.26))
              .mul(smoothstep(MEADOW.ridgeStand[0], MEADOW.ridgeStand[1], rs0)));
          } else if (far) {
            fade.assign(fade.mul(smoothstep(MEADOW.bladeFade[0] - 7, MEADOW.bladeFade[1] - 6, camDist.add(depthJit.mul(MEADOW.bladeFadeJit))))
              .mul(float(1).sub(smoothstep(MEADOW.farFade[0], MEADOW.farFade[1], camDist.add(depthJit.mul(MEADOW.farFadeJit))))));
          } else {
            // blade: gentle inner fade [2.5, 6.0] avoids double-drawing under hero's 203 tufts/m^2 halo
            fade.assign(fade
              .mul(smoothstep(2.5, 6.0, camDist))
              .mul(float(1).sub(smoothstep(MEADOW.bladeFade[0], MEADOW.bladeFade[1], camDist.add(depthJit.mul(MEADOW.bladeFadeJit))))));
          }
        }
        if (L.kind === 'hero') {
          const patch = vnoise2(pxz.mul(0.38)).sub(0.5).mul(2.4);
          const order = hash(fi.add(6931)).mul(3.8);
          const dropout = smoothstep(4.2, 10.2, camDist.add(patch).sub(order));
          fade.assign(sqrt(baseFade).mul(float(1).sub(dropout)).mul(smoothstep(0.5, 1.9, camDist)));
        }

        If(fade.greaterThan(0.002), () => {
          // Single 4-texel height + normal lookup (only for fade-surviving tufts!)
          const hn = T.heightAndNormalAt(pxz);
          const baseY = hn.height;
          const Nt = hn.normal;
          const clip = meadowFrame.viewProj.mul(vec4(pxz.x, baseY.add(0.35), pxz.y, 1));
          const inFrustum = camDist.lessThan(3).or(
            clip.w.greaterThan(-padR)
              .and(abs(clip.x).lessThan(clip.w.add(meadowFrame.projPad.x.mul(padR))))
              .and(abs(clip.y).lessThan(clip.w.add(meadowFrame.projPad.y.mul(padR))))
          );
          const inView = nocull ? float(1).greaterThan(0) : inFrustum;

          If(inView, () => {
            const map = T.mapAt(pxz);
            const grass = smoothstep(0.04, 0.98, map.x).mul(float(1).sub(map.w));
            If(grass.greaterThan(0.001), () => {
              const h1 = hash(fi.add(salt + 3));
              const h2 = hash(fi.add(salt + 7922));
              const h3 = hash(fi.add(salt + 15737));
              const h4 = hash(fi.add(salt + 26711));
              const h5 = hash(fi.add(salt + 40507));
              const dc: N = normalize(toCam.negate().add(vec2(0.0001, 0)));
              const rootP: N = vec3(pxz.x, baseY, pxz.y);
              const td = pxz.sub(sh.trail.u.center);
              const inTrail = max(abs(td.x), abs(td.y)).lessThan(TRAIL_SIZE * 0.5 - 1.0);

              const clump: N = cache ? clumpFromWarp(pxz, sampleC(pxz).zw) : clumpAt(pxz);
              const dyn: N = cache ? sampleDyn(pxz) : null;
              const gust: N = cache ? dyn.w : windBand(pxz);
              const flutter = sin(meadowUniforms.time.mul(7).add(h1.mul(6.28))).mul(0.03);
              const furrow = float(0).toVar(), part = float(0).toVar(), landed = float(0).toVar(), crease = float(0).toVar(), pocket = float(0.5).toVar();
              const trPush = vec2(0, 0).toVar();
              if (!far) {
                If(inTrail, () => {
                  // Cheap per-tuft hash rag (0 sin()s instead of 2 vnoise2 = 8 sin()s!)
                  const rag = vec2(h1, h2).sub(0.5).mul(MEADOW.trailRag * 2);
                  const tr = sh.trail.sample(pxz.add(rag), h5.mul(6.28));
                  furrow.assign(tr.trench); part.assign(tr.part); landed.assign(tr.landed); crease.assign(tr.crease); pocket.assign(tr.pocket); trPush.assign(tr.push);
                });
              }
              let wake: N = float(0);
              let wakePush: N = vec2(0, 0);
              if (!far) {
                const cap = riderCapsule(pxz);
                const push = meadowFrame.riderPush.mul(float(1).sub(meadowUniforms.riderAir));
                wake = float(1).sub(smoothstep(0.1, mix(float(0.75), float(1.35), saturate(push)), cap.dist)).mul(push);
                const wakeRaw = cap.dir.sub(meadowUniforms.riderFwd.mul(0.45));
                const wakeDir = wakeRaw.div(max(length(wakeRaw), 1e-4));
                wakePush = wakeDir.mul(wake.mul(1.1));
              }
              const laid = furrow.mul(mix(float(0.35), float(1), pocket));
              const pushVec = trPush.mul(laid.mul(2.2).add(part.mul(0.85).mul(select(h5.greaterThan(MEADOW.shoulderInward), float(-0.9), float(1)))).add(landed.mul(1.3))).add(wakePush).toVar();
              const flat = saturate(furrow.add(landed.mul(0.7)).add(wake.mul(0.3)));
              If(camDist.lessThan(32), () => {
                const sp = length(meadowFrame.camVel);
                const streakDir = meadowFrame.camVel.div(max(sp, 0.01)).negate();
                const fwd = meadowFrame.fwdXZ;
                const lateral = abs(toCam.x.mul(fwd.y).sub(toCam.y.mul(fwd.x)));
                const edgeW = smoothstep(2.5, 8, lateral).mul(0.6).add(0.4).mul(float(1).sub(smoothstep(12, 32, camDist)));
                const streakLen = clamp(sp.sub(10).mul(0.014).mul(meadowUniforms.flowGain), 0, 0.3).mul(edgeW);
                pushVec.addAssign(streakDir.mul(streakLen.mul(2.2)));
              });
              const lip = saturate(furrow.sub(crease).mul(1.6).add(part));
              const sunSide = dot(trPush, SUN_XZ_N);
              const light: N = fieldLight(Nt, pxz).mul(groundContact(sh, pxz)).mul(lip.mul(sunSide).mul(MEADOW.lipLight).add(1));

              // Guard tuftField and hollowAt by distance; use cache.sampleTuft on hero too!
              const tk = float(0.72).toVar();
              const tuftSun = float(0.5).toVar();
              const holX = float(0).toVar();
              const lipFar = float(0).toVar();
              if (!far) {
                if (cache) {
                  If(camDist.lessThan(MEADOW.hollowFar[1]), () => {
                    const hk = hollowFade(camDist);
                    const hx = cache.sampleHol(pxz.add(vec2(h1, h2).sub(0.5).mul(MEADOW.hollowRag))).x.mul(hk);
                    holX.assign(hx);
                    lipFar.assign(cache.sampleHol(pxz.add(dc.mul(MEADOW.hollowLipReach))).x.mul(hk).mul(float(1).sub(hx)));
                    If(camDist.lessThan(MEADOW.tuftFieldFar[1]), () => {
                      const cT = cache.sampleTuft(pxz);
                      const fadeT = smoothstep(MEADOW.tuftFieldFar[0], MEADOW.tuftFieldFar[1], camDist);
                      tk.assign(mix(cT.x, float(0.72), fadeT));
                      tuftSun.assign(smoothstep(-MEADOW.tuftLitSlope, MEADOW.tuftLitSlope, cT.y.sub(0.5).mul(2).mul(float(1).sub(fadeT))));
                    });
                  });
                } else {
                  If(camDist.lessThan(MEADOW.tuftFieldFar[1]), () => {
                    const t0 = tuftField(pxz, camDist);
                    tk.assign(t0);
                    const t1 = tuftField(pxz.add(SUN_XZ_N.mul(MEADOW.tuftLitStep)), camDist);
                    tuftSun.assign(smoothstep(-MEADOW.tuftLitSlope, MEADOW.tuftLitSlope, t0.sub(t1)));
                  });
                  If(camDist.lessThan(MEADOW.hollowFar[1]), () => {
                    const hx = hollowAt(pxz.add(vec2(h1, h2).sub(0.5).mul(MEADOW.hollowRag)), camDist).x;
                    holX.assign(hx);
                    lipFar.assign(hollowAt(pxz.add(dc.mul(MEADOW.hollowLipReach)), camDist).x.mul(float(1).sub(hx)));
                  });
                }
              }
              const seeK: N = smoothstep(MEADOW.shellTuftSee[0], MEADOW.shellTuftSee[1], abs(dot(normalize(cam.sub(rootP)), Nt)));
              const holT: N = holX.mul(step(float(MEADOW.hollowStray), hash(fi.add(salt + 60013))));
              const stand = clump.y.mul(1 - MEADOW.standLow).add(MEADOW.standLow).mul(mix(float(MEADOW.creaseHeight), float(1), clump.z))
                .mul(mix(mix(float(MEADOW.tuftSkimH[0]), float(MEADOW.tuftSkimH[1]), tk), mix(float(MEADOW.tuftPocket[0]), float(MEADOW.tuftPocket[1]), pow(max(tk, 1e-5), MEADOW.tuftCurve)), seeK))
                .mul(mix(float(1), float(MEADOW.hollowHeight), holT.mul(seeK))).mul(lipFar.mul(MEADOW.hollowLip - 1).add(1));
              const crushed = smoothstep(0.25, 0.7, crease).mul(step(MEADOW.trailStragglers, h5));
              const partB = float(0).toVar();
              If(part.greaterThan(0.001), () => {
                const biteK: N = smoothstep(0.34, 0.6, vnoise2(pxz.div(MEADOW.shoulderBite).add(vec2(51.3, 17.4))).mul(0.7).add(h3.mul(0.3))).mul(1.9).add(0.1);
                partB.assign(saturate(part.mul(biteK)));
              });
              const trenchH = float(1).sub(furrow.mul(0.22)).mul(float(1).sub(partB.mul(MEADOW.shoulderDip))).mul(float(1).sub(crushed));
              const stalk: N = far ? float(0) : step(float(1 - MEADOW.stalkShare), hash(fi.add(salt + 55103))).mul(smoothstep(0.3, 0.55, tk)).mul(float(1).sub(holX)).mul(float(1).sub(saturate(furrow.add(part))));
              const hRange = ridge ? vec2(MEADOW.ridgeH[0], MEADOW.ridgeH[1]) : far ? vec2(MEADOW.farH[0], MEADOW.farH[1]) : vec2(MEADOW.bladeH[0], MEADOW.bladeH[1]);
              const heightFade = L.kind === 'far' || L.kind === 'blade' ? sqrt(fade) : fade;
              const height: N = mix(hRange.x, hRange.y, h3).mul(stand).mul(heightFade).mul(grass).mul(float(1).sub(flat.mul(0.3))).mul(trenchH).mul(stalk.mul(MEADOW.stalkTall - 1).add(1));

              If(height.greaterThan(0.003), () => {
                // Widen 1-triangle clump wedges on far (1.85x) and ridge (1.75x) for identical lush silhouette at 3x fewer tris!
                const halfWBase: N = ridge
                  ? mix(float(MEADOW.ridgeW[0]), float(MEADOW.ridgeW[1]), h5).mul(1.75)
                  : far
                    ? mix(float(0.05), float(0.085), h5).mul(1.85)
                    : mix(float(MEADOW.bladeW[0]), float(MEADOW.bladeW[1]), h4).mul(mix(float(1), float(MEADOW.stalkW), stalk));
                const halfW: N = halfWBase.mul(QUALITY.meadow.widthScale);
                const la: N = clump.w.sub(0.5).mul(2.4).add(h2.sub(0.5).mul(0.8));
                const groupLean: N = far ? float(0.5) : (cache ? cache.sampleHol(pxz).z : groupLeanRaw(pxz));
                const lean: N = mix(float(MEADOW.leanRange[0]), float(MEADOW.leanRange[1]), groupLean).mul(mix(float(0.82), float(1.18), h1)).add(gust.mul(0.42)).add(flutter).mul(mix(float(1), float(MEADOW.stalkLean), stalk));
                const tipOff: N = WIND_DIR.mul(lean.mul(0.5)).add(pushVec.mul(0.6)).mul(height);

                // Single ceilingAt + single midpoint dynamic shadow fetch (cuts shadow fetches 2x-4x while keeping root+tip ceiling exact!)
                const ceil = T.ceilingAt(pxz);
                const ceilVisRoot = ceilingLight(ceil, float(ridge ? 0.2 : 0.05), camDist);
                const ceilVisTip = ridge ? ceilVisRoot : ceilingLight(ceil, height.mul(0.85).add(0.02), camDist);
                const visRoot = ceilVisRoot.toVar();
                const visTip = ceilVisTip.toVar();
                const dDyn = pxz.sub(sh.dyn.center.xz);
                const farDyn = smoothstep(sh.dyn.halfWidth * 0.62, sh.dyn.halfWidth * 0.74, max(abs(dDyn.x), abs(dDyn.y)));
                If(farDyn.lessThan(0.999).and(ceilVisRoot.greaterThan(0.001).or(ceilVisTip.greaterThan(0.001))), () => {
                  const midP = ridge
                    ? rootP.add(vec3(0, 0.18, 0))
                    : rootP.add(vec3(tipOff.x.mul(0.5), height.mul(0.45).add(0.03), tipOff.y.mul(0.5)));
                  const dynVis = sh.dyn.visibilitySmooth(midP, QUALITY.shadow.bladeTaps);
                  visRoot.assign(mix(dynVis.mul(ceilVisRoot), ceilVisRoot, farDyn));
                  if (!ridge) {
                    visTip.assign(mix(dynVis.mul(ceilVisTip), ceilVisTip, farDyn));
                  } else {
                    visTip.assign(visRoot);
                  }
                });
                const wx = wallXNode(pxz.y);
                If(pxz.x.greaterThan(wx.add(8)), () => {
                  const shade = spurShade(pxz, wx).mul(mix(float(EMBANK.openHill), float(1), wallStands(sh, pxz.y, wx)));
                  const keep = float(1).sub(shade);
                  visRoot.assign(visRoot.mul(keep));
                  if (!ridge) visTip.assign(visTip.mul(keep));
                  else visTip.assign(visRoot);
                });

                const standSun: N = ridge
                  ? (cache ? cD.w : smoothstep(-0.05, 0.05, ridgeStand0.sub(ridgeStandRaw(pxz.add(SUN_XZ_N.mul(MEADOW.ridgeStandSize * 0.22))))))
                  : float(0.5);
                const anyLit = visRoot.greaterThan(0.001).or(visTip.greaterThan(0.001));
                const dr: N = cache ? cD.x : flowerDrift(pxz);
                const cA: N = cache ? sampleA(pxz) : null;
                const rawHeart = float(0).toVar();
                const glow = float(0).toVar();
                const fMassK = float(0).toVar();
                const fBloomV = float(0).toVar();
                const toneXY = vec2(0.5, 0.5).toVar();
                const mottleV = float(1).toVar();

                If(anyLit, () => {
                  const cB: N = cache ? sampleB(pxz) : null;
                  const tone: N = cache ? dyn.xyz : meadowTone(pxz);
                  toneXY.assign(vec2(tone.x, saturate(tone.y.add(tuftSun.sub(0.5).mul(MEADOW.tuftLitCrest)).add(lipFar.mul(0.6)))));
                  const skK = skim(abs(dot(normalize(cam.sub(rootP)), Nt)));
                  const { patch: dpv, rawHeart: rh } = cache
                    ? driftPatchFromCache(cA.x, cA.y, dr, camDist, skK)
                    : driftPatchWithHeart(pxz, dr, camDist, skK);
                  rawHeart.assign(rh);
                  const bloomP = mix(float(MEADOW.flowerScatter), float(MEADOW.flowerDrift), dr).mul(clamp(map.y.mul(1.5), 0, 1).mul(0.35).add(0.65));
                  const bloomV = ridge ? float(0) : (cache ? bloomInFromRaw(cA.z, bloomP) : bloomIn(pxz, bloomP));
                  const patchLit = max(max(rh, smoothstep(MEADOW.patchLitDrift[0], MEADOW.patchLitDrift[1], dr).mul(MEADOW.patchLitRound)), bloomV.mul(MEADOW.bloomLit)).mul(mix(float(0.65), float(1), h2));
                  const paleV = float(0).toVar();
                  If(camDist.greaterThan(2), () => {
                    const pv = cache ? cB.z : palePatch(pxz, dr);
                    paleV.assign(pv.mul(MEADOW.patchAmt).mul(smoothstep(2, 10, camDist)));
                  });
                  glow.assign(max(max(max(dpv.x, patchLit.mul(MEADOW.heartGlow)), paleV), max(lipFar.mul(0.7), stalk.mul(MEADOW.stalkPale))));
                  if (far) {
                    const camD3 = length(cam.sub(rootP));
                    If(camD3.greaterThan(MEADOW.farMassAt[0]), () => { fMassK.assign(cache ? farMassFactorFromRaw(cA.w, camD3) : farMassFactor(pxz, camD3)); });
                    If(camD3.greaterThan(MEADOW.farBloomAt[0]), () => { fBloomV.assign((cache ? farBloomFromBase(cB.y, camD3) : farBloom(pxz, dr, camD3)).mul(MEADOW.farBloomAmt)); });
                  }
                  if (!ridge) {
                    If(camDist.lessThan(MEADOW.mottleFar[1]), () => { mottleV.assign(cache ? nearMottleFromRaw(cB.w, camDist) : nearMottle(pxz, camDist)); });
                  }
                }).Else(() => {
                  rawHeart.assign(cache ? driftHeartFromCache(cA.x, cA.y, dr) : driftHeart(pxz, dr));
                  if (!ridge) {
                    If(camDist.lessThan(MEADOW.mottleFar[1]), () => { mottleV.assign(cache ? nearMottleFromRaw(sampleB(pxz).w, camDist) : nearMottle(pxz, camDist)); });
                  }
                });

                const tuftV: N = (ridge
                  ? mix(mix(float(MEADOW.ridgeVary[0]), float(MEADOW.ridgeVary[1]), pow(max(h4, 1e-5), 0.8)).mul(mix(float(MEADOW.ridgeStandLit[0]), float(MEADOW.ridgeStandLit[1]), standSun)), float(ridgeFarV).mul(mix(float(MEADOW.ridgeStandLit[0]), float(MEADOW.ridgeStandLit[1]), standSun)), smoothstep(MEADOW.ridgeFarAt[0], MEADOW.ridgeFarAt[1], camDist))
                  : mix(float(MEADOW.tuftVary[0]), float(MEADOW.tuftVary[1]), pow(max(h4, 1e-5), 0.8))).mul(mix(float(MEADOW.tuftPocketShade), float(1.04), tk))
                  .mul(mix(float(MEADOW.tuftLit[0]), float(MEADOW.tuftLit[1]), tuftSun))
                  .mul(mix(float(1), float(MEADOW.heartPocket), rawHeart))
                  .mul(mix(float(1), float(MEADOW.hollowShade), holT)).mul(lipFar.mul(0.22).add(1))
                  .mul(mottleV)
                  .mul(mix(float(MEADOW.leanLit[0]), float(MEADOW.leanLit[1]), groupLean));

                const pushVecFinal: N = (pushVec as N).add(dc.mul(lipFar.mul(MEADOW.hollowLean)));
                outP.assign(vec4(rootP, height));

                if (far) {
                  // Compute-hoisted 32 B packing for 1-tri far & ridge clump wedges:
                  // evaluate rootCol (t=0) and tipCol (t=1) once per surviving tuft, pack gamma-2 [0, 4.0] HDR!
                  const b1 = hash(fi.mul(7).add(salt + 51001));
                  const b3 = hash(fi.mul(7).add(salt + 73009));
                  const cl = cos(la), sl = sin(la);
                  const leanDir = vec2(WIND_DIR.x.mul(cl).sub(WIND_DIR.y.mul(sl)), WIND_DIR.x.mul(sl).add(WIND_DIR.y.mul(cl)));
                  const bendV: N = leanDir.mul(lean.mul(mix(float(MEADOW.fanBend[0]), float(MEADOW.fanBend[1]), pow(max(b1, 1e-5), 1.6)))).add(pushVecFinal);
                  const bendLen = length(bendV);
                  const bm = min(bendLen, 1.5).mul(ridge ? MEADOW.ridgeBend : 1);
                  const bd = bendV.div(max(bendLen, 1e-4));
                  const bd3 = vec3(bd.x, 0, bd.y);
                  const p3 = vec2(sin(bm), cos(bm)).mul(float(1).sub(bm.mul(0.1)));

                  const camToRoot = cam.sub(rootP);
                  const camD = length(camToRoot);
                  const toEye = camToRoot.div(max(camD, 0.001));
                  const Vin = toEye.negate();
                  const perp = vec2(bd.y.negate(), bd.x);
                  const camSide = vec2(dc.y.negate(), dc.x);
                  const jit = b1.sub(0.5).mul(0.9);
                  const cj = cos(jit), sj = sin(jit);
                  const ax0Raw = mix(perp, camSide.mul(sign(dot(perp, camSide)).add(0.001)), 0.55);
                  const ax0 = ax0Raw.div(max(length(ax0Raw), 1e-4));
                  const ax = vec2(ax0.x.mul(cj).sub(ax0.y.mul(sj)), ax0.x.mul(sj).add(ax0.y.mul(cj)));
                  const ax3 = vec3(ax.x, 0, ax.y);

                  const floorS: N = ridge
                    ? mix(float(MEADOW.ridgeFloor), float(ridgeFarFloor), smoothstep(MEADOW.ridgeFarAt[0], MEADOW.ridgeFarAt[1], camD))
                    : float(farLeafFloor);
                  const s0: N = max(crease.mul(0.4), floorS);
                  const s1: N = max(mix(saturate(p3.y.mul(height).div(max(height, 0.04))), float(0.85), crease), floorS);
                  const vis0: N = noVis ? float(1) : ridge ? visRoot : mix(visRoot, visTip, smoothstep(0.1, 0.9, s0));
                  const vis1: N = noVis ? float(1) : ridge ? visRoot : mix(visRoot, visTip, smoothstep(0.1, 0.9, s1));

                  const nf0Raw = vec3(ax.y.negate(), 0, ax.x);
                  const nf0 = nf0Raw.mul(sign(dot(nf0Raw, toEye)).add(0.001));
                  const dz1 = vec2(sin(bm.mul(1.2)), cos(bm.mul(1.2))).mul(1.02);
                  const tan1Raw = bd3.mul(dz1.x).add(vec3(0, dz1.y, 0)).add(vec3(0, 1e-4, 0));
                  const tan1 = tan1Raw.div(max(length(tan1Raw), 1e-4));
                  const nf1Raw = cross(ax3, tan1);
                  const nf1Len = length(nf1Raw);
                  const nf1Unit = select(nf1Len.greaterThan(1e-4), nf1Raw.div(max(nf1Len, 1e-4)), vec3(0, 1, 0));
                  const nf1 = nf1Unit.mul(sign(dot(nf1Unit, toEye)).add(0.001));

                  const hScale = height.div(max(height, 0.05));
                  const offT1 = vec3(bd.x.mul(p3.x), p3.y, bd.y.mul(p3.x)).mul(hScale);
                  const tuftLit0 = float(MEADOW.tuftShade[0] + (MEADOW.tuftShade[1] - MEADOW.tuftShade[0]) * Math.min(1, Math.max(0, (SUN_DIR[1] + 0.25) / 1.0)));
                  const tuftN1 = normalize(vec3(offT1.x.mul(1.5), offT1.y.mul(0.9).add(0.35), offT1.z.mul(1.5)));
                  const tuftLit1 = mix(float(MEADOW.tuftShade[0]), float(MEADOW.tuftShade[1]), smoothstep(-0.25, 0.75, dot(tuftN1, sunDirNode)));

                  const satGlow = saturate(glow);
                  const tone3 = vec3(toneXY.x, toneXY.y, float(0.5));
                  const clumpXZ = vec4(clump.x, 0, clump.z, 0);
                  const leafVaryMul = mix(float(MEADOW.leafVary[0]), float(MEADOW.leafVary[1]), pow(max(b3, 1e-5), 1.3));
                  const skVal = skim(abs(toEye.y));
                  const farLift = mix(float(1), float(farLiftVal), smoothstep(lift0, lift1, camD));
                  const fMass = mix(vec3(1, 1, 1), vec3(...MEADOW.farMassTint), fMassK);
                  const skyK = mix(float(MEADOW.shadeVary[0]), float(MEADOW.shadeVary[1]), saturate(b3.mul(0.5).add(saturate(tuftV.sub(MEADOW.tuftVary[0]).div(MEADOW.tuftVary[1] - MEADOW.tuftVary[0])).mul(0.5))));
                  const nbBase: N = ridge ? null : vec3(...MEADOW.nearBodyTint).mul(mix(float(MEADOW.nearBodyClose), float(nearBodyVal), smoothstep(MEADOW.nearBodyCloseAt[0], MEADOW.nearBodyCloseAt[1], camD)));
                  const nbTipCol: N = ridge ? null : mix(vec3(1, 1, 1), vec3(...MEADOW.nearBodyTint), 0.6).mul(nearTipVal);
                  const nbFade: N = ridge ? null : smoothstep(nb0, nb1, camD);
                  const pfDistK = float(MEADOW.patchFloorAmt).mul(smoothstep(MEADOW.patchFloorAt[0], MEADOW.patchFloorAt[1], camD));
                  const hazeT: N = ridge ? hazeTransmitFrom(cam, rootP) : null;
                  const farSky: N = ridge ? farMeadowColor(Vin) : null;
                  const mistCol: N = ridge ? hazeColor(Vin) : null;
                  const mistVeilT: N = ridge ? smoothstep(float(250), float(565), camD) : null;
                  const mistVeil: N = ridge ? aerialUniforms.endlessMist.mul(mistVeilT.mul(mistVeilT)) : null;

                  const evalFarCol = (isTip: boolean, sVal: N, nfVal: N, tuftLitVal: N, visVal: N): N => {
                    const tVal = float(isTip ? 1 : 0);
                    const lit = vec3(0, 0, 0).toVar();
                    If(visVal.greaterThan(0.001), () => {
                      const wrap = saturate(dot(nfVal, sunDirNode).mul(0.6).add(0.45));
                      const face = mix(float(1), mix(float(0.7), float(1.22), wrap), MEADOW.bladeFace);
                      let cCol: N = canopyAt(sVal.mul(MEADOW.leafTop), tone3).mul(tuftV).mul(leafVaryMul);
                      if (ridge && isTip) cCol = mix(cCol.mul(MEADOW.ridgeBody), col(MEADOW.ridgeTip), MEADOW.ridgeTipAmt);
                      else if (ridge) cCol = cCol.mul(MEADOW.ridgeBody);
                      cCol = cCol.mul(domeLight(clumpXZ, pow(max(sVal, 1e-5), 1.3))).mul(face).mul(tuftLitVal);
                      if (!ridge) cCol = cCol.mul(mix(mix(nbBase, nbTipCol, smoothstep(MEADOW.nearBodyTip[0], MEADOW.nearBodyTip[1], sVal)), vec3(1, 1, 1), nbFade));
                      const up = smoothstep(0.5, 1.0, sVal);
                      cCol = mix(cCol, col(MEADOW.driftGlow), satGlow.mul(up).mul(MEADOW.leafGlow * 0.6));
                      cCol = cCol.mul(mix(vec3(1, 1, 1), vec3(...MEADOW.patchLift), satGlow.mul(smoothstep(0.03, 0.4, sVal))));
                      cCol = mix(cCol, max(cCol, col(MEADOW.patchFloor)), satGlow.mul(smoothstep(0.0, 0.25, sVal)).mul(pfDistK));
                      cCol = cCol.add(col(MEADOW.gust).mul(MEADOW.gustGain).mul(gust).mul(up));
                      if (isTip) cCol = cCol.add(translucency(Vin, gust).mul(up));
                      cCol = mix(cCol, col(MEADOW.trail), crease.mul(MEADOW.trailDark).mul(float(1).sub(tVal.mul(MEADOW.trailTipLit))));
                      cCol = cCol.mul(float(1).sub(partB.mul(MEADOW.shoulderShade))).mul(float(1).sub(crease.mul(MEADOW.trenchShade).mul(0.6)));
                      const bloomK: N = isTip ? fBloomV : float(0);
                      lit.assign(mix(farGold(cCol.mul(light), camD, skVal).mul(fMass), col(MEADOW.farBloom).mul(light), bloomK).mul(farLift));
                    });
                    const shade = vec3(0, 0, 0).toVar();
                    If(visVal.lessThan(0.999), () => {
                      const skyUp = saturate(nfVal.y.mul(0.5).add(0.5));
                      shade.assign(fieldShadow(sVal).mul(light.mul(0.4).add(0.6)).mul(ridge ? skyK.mul(tVal.mul(0.42).add(0.96)) : skyK).mul(skyUp.mul(0.4).add(0.8)).mul(float(1).sub(crease.mul(MEADOW.trailShadeDark))));
                    });
                    const blade = mix(shade, lit, visVal);
                    if (!ridge) return blade;
                    const hill = mix(farSky, blade, hazeT).toVar();
                    If(aerialUniforms.endlessMist.greaterThan(0.5), () => {
                      hill.assign(mix(hill, mistCol, mistVeil));
                    });
                    return hill;
                  };

                  const rootCol = evalFarCol(false, s0, nf0, tuftLit0, vis0);
                  const tipCol = evalFarCol(true, s1, nf1, tuftLit1, vis1);
                  const rootG2: N = sqrt(saturate(rootCol.mul(0.25)));
                  const tipG2: N = sqrt(saturate(tipCol.mul(0.25)));
                  const encRoot = pUnorm4(vec4(rootG2, 0));
                  const encTip = pUnorm4(vec4(tipG2, 0));
                  outU0.assign(uvec4(
                    pHalf2(bendV),
                    encRoot,
                    encTip,
                    pHalf2(vec2(halfW, jit)),
                  ));
                } else {
                  // 48 B packed layout for hero & blade
                  const t1 = hash(fi.mul(3).add(salt + 81013));
                  const t2 = hash(fi.mul(3).add(salt + 92041));
                  outU0.assign(uvec4(
                    pHalf2(pushVecFinal),
                    pHalf2(vec2(la, lean)),
                    pHalf2(vec2(halfW, tuftV)),
                    pHalf2(vec2(light, 0)),
                  ));
                  outU1!.assign(uvec4(
                    pUnorm4(vec4(toneXY.x, toneXY.y, saturate(glow), gust)),
                    pUnorm4(vec4(visRoot, visTip, crease, partB)),
                    pUnorm4(vec4(clump.x, clump.z, t1, t2)),
                    fiUint,
                  ));
                }

                if (farArgsNode && L.lodDist !== undefined) {
                  const lodJit = L.kind === 'hero' ? 1.5 : 3.0;
                  If(camDist.lessThan(hash(fi.add(salt + 6127)).mul(lodJit * 2).add(L.lodDist - lodJit)), () => {
                    localSlot.assign(atomicAdd(wgCounts.element(uint(0)), uint(1)));
                    emitted.assign(uint(1));
                  }).Else(() => {
                    localSlot.assign(atomicAdd(wgCounts.element(uint(1)), uint(1)));
                    emitted.assign(uint(2));
                  });
                } else {
                  localSlot.assign(atomicAdd(wgCounts.element(uint(0)), uint(1)));
                  emitted.assign(uint(1));
                }
              });
            });
          });
        });
      });

      // Workgroup compaction: 1 global atomicAdd per bucket per 64-thread workgroup!
      workgroupBarrier();
      If(tid.equal(uint(0)), () => {
        const c0 = (atomicLoad(wgCounts.element(uint(0))) as N).toVar('wgC0');
        If(c0.greaterThan(uint(0)), () => {
          wgBases.element(uint(0)).assign(atomicAdd(argsNode.element(1), c0));
        });
        if (farArgsNode) {
          const c1 = (atomicLoad(wgCounts.element(uint(1))) as N).toVar('wgC1');
          If(c1.greaterThan(uint(0)), () => {
            wgBases.element(uint(1)).assign(atomicAdd(farArgsNode.element(1), c1));
          });
        }
      });
      workgroupBarrier();

      If(emitted.equal(uint(1)), () => {
        const slot = wgBases.element(uint(0)).add(localSlot);
        If(slot.lessThan(uint(nearCap)), () => {
          bP.element(slot).assign(outP);
          bU0.element(slot).assign(outU0);
          if (!far) bU1.element(slot).assign(outU1);
        });
      });
      if (farArgsNode) {
        If(emitted.equal(uint(2)), () => {
          const slot = uint(nearCap).add(wgBases.element(uint(1))).add(localSlot);
          If(slot.lessThan(uint(totalCap)), () => {
            bP.element(slot).assign(outP);
            bU0.element(slot).assign(outU0);
            if (!far) bU1.element(slot).assign(outU1);
          });
        });
      }
    })();
  }

  /**
   * Pass 2 (site-first flower layer):
  /**
   * Pass 2 (site-first flower layer):
   * 1 thread per visible flower site (64 sites/tile, ~10-18K threads instead of 400K!).
   * Uses cache.sampleA/D/Dynamic(siteXZ), evaluates site shading ONCE per surviving site,
   * compacts surviving 1..8 heads via workgroup atomic compaction (1 global atomicAdd/workgroup!),
   * and packs each head into 32 B (vec4 + uvec4).
   */
  private flowerKernel(
    sh: GroundShading, L: LayerSpec, grid: TileGridSpec, tileTex: StorageTexture,
    bufs: N[], argsNode: N, totalCap: number,
  ) {
    const T = sh.terrain;
    const cache = sh.cache;
    const [bP, bU] = bufs;
    const salt = L.salt;
    const nocull = tweak('grass_nocull', 0);
    const thin0 = tweak('grass_thin0', MEADOW.flowerFarThin[0]);
    const thin1 = tweak('grass_thin1', MEADOW.flowerFarThin[1]);
    const padR = 1.15;

    return Fn(() => {
      const wgCount: N = workgroupArray('uint', 1).toAtomic();
      const wgBase: N = workgroupArray('uint', 1);
      const tid = localId.x;
      const wgId = workgroupId.x;

      If(tid.equal(uint(0)), () => {
        atomicStore(wgCount.element(uint(0)), uint(0));
      });
      workgroupBarrier();

      const tile = textureLoad(tileTex, ivec2(int(wgId.bitAnd(uint(TILE_TEX_W - 1))), int(wgId.shiftRight(uint(TILE_TEX_SHIFT)))));
      const gx = tile.x;
      const gz = tile.y;
      const TS = float(grid.tileSize);
      // 17-bit site seed (0..131,071) so siteId * 8 + k <= 1,048,575 stays exact in f32!
      const siteIdUint = tileSeedUint(gx, gz, tid, salt, 0x1ffff);
      const siteId = float(siteIdUint);

      const s1 = hash(siteId.add(salt));
      const s2 = hash(siteId.add(salt + 7919));
      const sx = float(tid.bitAnd(uint(7)));
      const sz = float(tid.shiftRight(uint(3)));
      const siteXZ: N = vec2(gx.add(sx.add(s1).div(8)), gz.add(sz.add(s2).div(8))).mul(TS);

      const cam: N = meadowFrame.camPos;
      const c = meadowFrame.camXZ.add(meadowFrame.fwdXZ.mul(L.ahead));
      const edge = max(abs(siteXZ.x.sub(c.x)), abs(siteXZ.y.sub(c.y)));
      const baseFade: N = float(1).sub(smoothstep(L.patch * 0.42, L.patch * 0.5, edge));
      const toCam = siteXZ.sub(cam.xz);
      const camDist = length(toCam);
      const siteFade = baseFade.mul(smoothstep(MEADOW.flowerLensClear[0], MEADOW.flowerLensClear[1], camDist));

      // Per-thread compaction mask + site data preserved across the workgroup barrier
      const headMask = uint(0).toVar('hMask');
      const localBase = uint(0).toVar('lBase');
      const sBaseY = float(0).toVar();
      const sSlopeX = float(0).toVar();
      const sSlopeZ = float(0).toVar();
      const sBaseH = float(0).toVar();
      const sStandSkew = float(0).toVar();
      const sPxR = float(0).toVar();
      const sNearSize = float(0).toVar();
      const sIslGrow = float(0).toVar();
      const sHeartGrow = float(0).toVar();
      const sHeartFarK = float(0).toVar();
      const sKnotN = float(0).toVar();
      const sFarThinThresh = float(0).toVar();
      const sClusterRad = float(0).toVar();
      const sKeepHeadProb = float(0).toVar();
      const sShadeKeep = float(0).toVar();
      const sNotFurrow = float(0).toVar();
      const sNearTail = float(0).toVar();
      const sLitMul = float(0).toVar();
      const sIsland = float(0).toVar();
      const sHeartK = float(0).toVar();
      const sGust = float(0).toVar();
      const sPushVec = vec2(0, 0).toVar();
      const sS3 = float(0).toVar();
      const sMapZ = float(0).toVar();
      const sBlue = float(0).toVar();
      const sVis = float(0).toVar();
      const sGrass = float(0).toVar();

      If(siteFade.greaterThan(0.002).and(camDist.lessThan(thin1 + 2.0)), () => {
        const hn = T.heightAndNormalAt(siteXZ);
        const baseY = hn.height;
        const Nt = hn.normal;
        const clip = meadowFrame.viewProj.mul(vec4(siteXZ.x, baseY.add(0.35), siteXZ.y, 1));
        const inFrustum = camDist.lessThan(3.5).or(
          clip.w.greaterThan(-padR)
            .and(abs(clip.x).lessThan(clip.w.add(meadowFrame.projPad.x.mul(padR))))
            .and(abs(clip.y).lessThan(clip.w.add(meadowFrame.projPad.y.mul(padR))))
        );
        const inView = nocull ? float(1).greaterThan(0) : inFrustum;

        If(inView, () => {
          const map = T.mapAt(siteXZ);
          const grass = smoothstep(0.46, 0.85, map.x).mul(float(1).sub(map.w));
          If(grass.greaterThan(0.001), () => {
            const s3 = hash(siteId.add(salt + 15731));
            const s4 = hash(siteId.add(salt + 26699));
            const drift: N = cache ? cache.sampleD(siteXZ).x : flowerDrift(siteXZ);
            const cA: N = cache ? cache.sampleA(siteXZ) : null;
            const heartK: N = cache ? driftHeartFromCache(cA.x, cA.y, drift) : driftHeart(siteXZ, drift);
            const island = smoothstep(MEADOW.flowerIsland[0], MEADOW.flowerIsland[1], camDist);
            const dens = clamp(map.y.mul(1.5), 0, 1);
            const bloomP = mix(float(MEADOW.flowerScatter).mul(float(1).sub(island.mul(0.45))), float(MEADOW.flowerDrift), drift).mul(dens.mul(0.35).add(0.65));
            const bloomV: N = cache ? bloomInFromRaw(cA.z, bloomP) : bloomIn(siteXZ, bloomP);
            const keepSite = step(s4, bloomV.mul(MEADOW.bloomFill).mul(mix(float(MEADOW.heartDensity[0]), float(MEADOW.heartDensity[1]), heartK)));

            // Only ~15-25% of visible sites flower: evaluate heavy site shading ONCE per surviving site!
            If(keepSite.greaterThan(0.5), () => {
              const rootP: N = vec3(siteXZ.x, baseY, siteXZ.y);
              const clump: N = cache ? clumpFromWarp(siteXZ, cache.sampleC(siteXZ).zw) : clumpAt(siteXZ);
              const gust: N = cache ? cache.sampleDynamic(siteXZ).w : windBand(siteXZ);
              const td = siteXZ.sub(sh.trail.u.center);
              const inTrail = max(abs(td.x), abs(td.y)).lessThan(TRAIL_SIZE * 0.5 - 1.0);
              const furrow = float(0).toVar(), part = float(0).toVar(), landed = float(0).toVar(), crease = float(0).toVar(), pocket = float(0.5).toVar();
              const trPush = vec2(0, 0).toVar();
              If(inTrail, () => {
                const rag = vec2(s1, s2).sub(0.5).mul(MEADOW.trailRag * 2);
                const tr = sh.trail.sample(siteXZ.add(rag), s3.mul(6.28));
                furrow.assign(tr.trench); part.assign(tr.part); landed.assign(tr.landed); crease.assign(tr.crease); pocket.assign(tr.pocket); trPush.assign(tr.push);
              });

              const cap = riderCapsule(siteXZ);
              const push = meadowFrame.riderPush.mul(float(1).sub(meadowUniforms.riderAir));
              const wake = float(1).sub(smoothstep(0.1, mix(float(0.75), float(1.35), saturate(push)), cap.dist)).mul(push);
              const wakeRaw = cap.dir.sub(meadowUniforms.riderFwd.mul(0.45));
              const wakeDir = wakeRaw.div(max(length(wakeRaw), 1e-4));
              const laid = furrow.mul(mix(float(0.35), float(1), pocket));
              const pushVec = trPush.mul(laid.mul(2.2).add(part.mul(0.85).mul(select(s3.greaterThan(MEADOW.shoulderInward), float(-0.9), float(1)))).add(landed.mul(1.3))).add(wakeDir.mul(wake.mul(1.1))).toVar();
              const flat = saturate(furrow.add(landed.mul(0.7)).add(wake.mul(0.3)));
              If(camDist.lessThan(32), () => {
                const sp = length(meadowFrame.camVel);
                const streakDir = meadowFrame.camVel.div(max(sp, 0.01)).negate();
                const fwd = meadowFrame.fwdXZ;
                const lateral = abs(toCam.x.mul(fwd.y).sub(toCam.y.mul(fwd.x)));
                const edgeW = smoothstep(2.5, 8, lateral).mul(0.6).add(0.4).mul(float(1).sub(smoothstep(12, 32, camDist)));
                const streakLen = clamp(sp.sub(10).mul(0.014).mul(meadowUniforms.flowGain), 0, 0.3).mul(edgeW);
                pushVec.addAssign(streakDir.mul(streakLen.mul(2.2)));
              });

              const lip = saturate(furrow.sub(crease).mul(1.6).add(part));
              const sunSide = dot(trPush, SUN_XZ_N);
              const light: N = fieldLight(Nt, siteXZ).mul(groundContact(sh, siteXZ)).mul(lip.mul(sunSide).mul(MEADOW.lipLight).add(1));
              const vis: N = groundVis(sh, rootP.add(vec3(0, 0.03, 0)), float(0.2), 2);
              const blue = smoothstep(0.54, 0.66, vnoise2(siteXZ.div(vec2(8, 13))));

              const stand = clump.y.mul(0.45).add(0.55);
              const baseH = float(MEADOW.bladeH[1]).mul(stand).mul(float(1).sub(flat.mul(0.75)));
              const standSkew = mix(float(MEADOW.flowerStandSkew), float(MEADOW.flowerStandHeart), heartK);
              const distV = length(cam.sub(rootP));
              const pxR = distV.mul(meadowFrame.pxAngle).mul(MEADOW.flowerMinPx);
              const nearSize = mix(float(MEADOW.flowerNearSize), float(1), smoothstep(2.5, 8, camDist));
              const islGrow = mix(float(1), float(MEADOW.flowerIslandGrow), island);
              const heartGrow = mix(float(1), float(MEADOW.heartHead), heartK);
              const heartFarK = heartK.mul(float(1).sub(smoothstep(MEADOW.heartFarEase[0], MEADOW.heartFarEase[1], camDist).mul(0.75)));
              const knotN = mix(float(MEADOW.cushionKnotEdge), float(MEADOW.cushionKnotCount), heartK)
                .mul(mix(float(1), float(MEADOW.cushionFarKeep), smoothstep(MEADOW.cushionFarAt[0], MEADOW.cushionFarAt[1], camDist)))
                .mul(mix(float(0.5), float(1.5), s1));
              const farThinThresh = float(1).sub(smoothstep(thin0, thin1, camDist));
              const clusterRad = mix(float(MEADOW.clusterR[0]), float(MEADOW.clusterR[1]), s3);
              const keepHeadProb = mix(float(0.5), float(0.95), s3).mul(MEADOW.flowerKeep);
              const slopeX = Nt.x.negate().div(max(Nt.y, 0.25));
              const slopeZ = Nt.z.negate().div(max(Nt.y, 0.25));
              const shadeKeep = mix(mix(float(MEADOW.flowerShadeKeep[0]), float(MEADOW.flowerShadeKeep[1]), heartK), float(1), vis);
              const notFurrow = float(1).sub(furrow);
              const nearTail = float(1).sub(island);
              const litMul = light.mul(0.85).add(0.15).mul(mix(float(1), float(MEADOW.farHeadBright), island));

              sBaseY.assign(baseY);
              sSlopeX.assign(slopeX);
              sSlopeZ.assign(slopeZ);
              sBaseH.assign(baseH);
              sStandSkew.assign(standSkew);
              sPxR.assign(pxR);
              sNearSize.assign(nearSize);
              sIslGrow.assign(islGrow);
              sHeartGrow.assign(heartGrow);
              sHeartFarK.assign(heartFarK);
              sKnotN.assign(knotN);
              sFarThinThresh.assign(farThinThresh);
              sClusterRad.assign(clusterRad);
              sKeepHeadProb.assign(keepHeadProb);
              sShadeKeep.assign(shadeKeep);
              sNotFurrow.assign(notFurrow);
              sNearTail.assign(nearTail);
              sLitMul.assign(litMul);
              sIsland.assign(island);
              sHeartK.assign(heartK);
              sGust.assign(gust);
              sPushVec.assign(pushVec);
              sS3.assign(s3);
              sMapZ.assign(map.z);
              sBlue.assign(blue);
              sVis.assign(vis);
              sGrass.assign(grass);

              // Phase 1: count surviving heads for this site into a bitmask & reserve workgroup slots
              const localCount = uint(0).toVar('lCnt');
              Loop(MEADOW.flowerCluster, ({ i: kIdx }: { i: N }) => {
                const k = float(kIdx);
                const headId = siteId.mul(MEADOW.flowerCluster).add(k);
                const isLead = k.lessThan(knotN.sub(0.5));
                const h5 = hash(headId.add(salt + 40507));
                const keepHead = step(h5, keepHeadProb);
                const farThin = step(hash(headId.add(salt + 55511)), farThinThresh);
                const preKeep = select(isLead, siteFade.mul(grass).mul(farThin), siteFade.mul(keepHead).mul(grass).mul(nearTail));
                const f2c = preKeep.mul(notFurrow);

                If(f2c.greaterThan(1e-4), () => {
                  const h2 = hash(headId.add(salt + 7922));
                  const h3 = hash(headId.add(salt + 15737));
                  const h4 = hash(headId.add(salt + 26711));
                  const radN = sqrt(h2).mul(0.75).add(pow(max(h3, 1e-5), 5).mul(1.6));
                  const rim = smoothstep(0.5, 0.9, radN);
                  const r = mix(float(MEADOW.flowerR[0]), float(MEADOW.flowerR[1]), pow(max(h4, 1e-5), 1.4))
                    .mul(nearSize).mul(islGrow).mul(mix(float(1.2), float(0.68), rim)).mul(heartGrow);
                  const leadK = select(isLead, island, float(0));
                  const farPx = pxR.mul(mix(float(MEADOW.farHeadPx[0]), float(MEADOW.farHeadPx[1]), pow(max(h4, 1e-5), 3.2)))
                    .mul(mix(float(1), float(MEADOW.heartFarHead), heartFarK));
                  const width: N = mix(max(r, pxR), max(r, farPx), leadK).mul(f2c);
                  If(width.greaterThan(1e-4), () => {
                    headMask.assign(headMask.bitOr(uint(1).shiftLeft(uint(kIdx))));
                    localCount.addAssign(uint(1));
                  });
                });
              });
              If(localCount.greaterThan(uint(0)), () => {
                localBase.assign(atomicAdd(wgCount.element(uint(0)), localCount));
              });
            });
          });
        });
      });

      // Workgroup compaction: 1 global atomicAdd per 64-site workgroup (barriers strictly in uniform top-level flow!)
      workgroupBarrier();
      If(tid.equal(uint(0)), () => {
        const total = (atomicLoad(wgCount.element(uint(0))) as N).toVar('wgFC');
        If(total.greaterThan(uint(0)), () => {
          wgBase.element(uint(0)).assign(atomicAdd(argsNode.element(1), total));
        });
      });
      workgroupBarrier();

      // Phase 2: write packed 32 B records for surviving heads in headMask
      If(headMask.greaterThan(uint(0)), () => {
        const writeSlot = wgBase.element(uint(0)).add(localBase).toVar('fSlot');
        Loop(MEADOW.flowerCluster, ({ i: kIdx }: { i: N }) => {
          If(headMask.bitAnd(uint(1).shiftLeft(uint(kIdx))).notEqual(uint(0)), () => {
            const k = float(kIdx);
            const headIdUint = siteIdUint.mul(uint(MEADOW.flowerCluster)).add(uint(kIdx));
            const headId = float(headIdUint);
            const isLead = k.lessThan(sKnotN.sub(0.5));
            const h5 = hash(headId.add(salt + 40507));
            const keepHead = step(h5, sKeepHeadProb);
            const farThin = step(hash(headId.add(salt + 55511)), sFarThinThresh);
            const preKeep = select(isLead, siteFade.mul(sGrass).mul(farThin), siteFade.mul(keepHead).mul(sGrass).mul(sNearTail));
            const f2c = preKeep.mul(sNotFurrow);

            const h1 = hash(headId.add(salt + 3));
            const h2 = hash(headId.add(salt + 7922));
            const h3 = hash(headId.add(salt + 15737));
            const h4 = hash(headId.add(salt + 26711));
            const ang = h1.mul(Math.PI * 2);
            const radN = sqrt(h2).mul(0.75).add(pow(max(h3, 1e-5), 5).mul(1.6));
            const headXZ: N = siteXZ.add(vec2(cos(ang), sin(ang)).mul(sClusterRad.mul(radN)));
            const rim = smoothstep(0.5, 0.9, radN);
            const r = mix(float(MEADOW.flowerR[0]), float(MEADOW.flowerR[1]), pow(max(h4, 1e-5), 1.4))
              .mul(sNearSize).mul(sIslGrow).mul(mix(float(1.2), float(0.68), rim)).mul(sHeartGrow);
            const leadK = select(isLead, sIsland, float(0));
            const farPx = sPxR.mul(mix(float(MEADOW.farHeadPx[0]), float(MEADOW.farHeadPx[1]), pow(max(h4, 1e-5), 3.2)))
              .mul(mix(float(1), float(MEADOW.heartFarHead), sHeartFarK));
            const width: N = mix(max(r, sPxR), max(r, farPx), leadK).mul(f2c);

            const fadeOut: N = max(smoothstep(0.8, 2.8, r.div(max(sPxR, 1e-4))), sIsland.mul(MEADOW.flowerIslandCover));
            const flutter = sin(meadowUniforms.time.mul(7).add(h1.mul(6.28))).mul(0.03);
            const bend = float(0.1).add(sGust.mul(0.3)).add(flutter);
            const off: N = WIND_DIR.mul(bend.mul(0.5)).add(sPushVec.mul(0.3));
            const gxz: N = mix(headXZ, siteXZ, mix(sHeartK.mul(MEADOW.heartPull),
              select(isLead, mix(float(MEADOW.farHeadPull), float(MEADOW.heartFarSpread), sHeartFarK), float(MEADOW.flowerIslandPull)), sIsland));
            const dSite = gxz.sub(siteXZ);
            const height = sBaseH.mul(mix(float(MEADOW.flowerStand[0]), float(MEADOW.flowerStand[1]), pow(max(h3, 1e-5), sStandSkew)));
            const headY = sBaseY.add(dSite.x.mul(sSlopeX)).add(dSite.y.mul(sSlopeZ)).add(height).add(leadK.mul(farPx).mul(0.6));
            const head: N = vec3(gxz.x.add(off.x), headY, gxz.y.add(off.y));

            const isCup = select(sS3.lessThan(MEADOW.buttercupShare).or(h4.lessThan(0.04)), float(1), float(0));
            const isFleck = select(sMapZ.greaterThan(h2.mul(0.8).add(0.35)), float(1), float(0));
            let fc: N = mix(col(MEADOW.daisy), col(MEADOW.buttercup), isCup);
            fc = mix(fc, col(MEADOW.flowerIslandCol), sIsland.mul(0.75));
            const violet = mix(col(MEADOW.gentian), col(MEADOW.lupine), h1);
            fc = mix(fc, violet, sBlue);
            fc = mix(fc, col(MEADOW.fleck), isFleck);
            fc = mix(fc, col(MEADOW.flowerIslandCol), rim.mul(0.15))
              .mul(mix(float(MEADOW.flowerVary[0]), float(MEADOW.flowerVary[1]), h1))
              .mul(mix(float(1.06), float(MEADOW.flowerRimDim), rim))
              .mul(sLitMul);
            const shade = mix(fieldShadow(float(0.9)), mix(col(MEADOW.flowerShade).mul(mix(float(MEADOW.flowerShadeVary[0]), float(MEADOW.flowerShadeVary[1]), pow(max(h1, 1e-5), 4))), fieldShadow(float(1)).mul(1.5), isCup),
              mix(float(MEADOW.flowerShadeEdge), float(0.82), sHeartK));
            const outC: N = mix(shade, fc, sVis);
            const centre: N = float(1).sub(smoothstep(3.2, 7.5, camDist)).mul(float(1).sub(isCup.mul(0.6)));

            If(writeSlot.lessThan(uint(totalCap)), () => {
              bP.element(writeSlot).assign(vec4(head, width));
              bU.element(writeSlot).assign(uvec4(
                pHalf2(outC.rg),
                pHalf2(vec2(outC.b, 0)),
                pUnorm4(vec4(centre, fadeOut.mul(sShadeKeep), leadK, sVis)),
                headIdUint,
              ));
            });
            writeSlot.addAssign(uint(1));
          });
        });
      });
    })();
  }

  /** Ultra-light ~18-ALU vertex shader for 32 B compute-hoisted 1-tri far & ridge clump wedges. */
  private farLeafMaterial(L: LayerSpec, bufs: N[]) {
    const m = new MeshBasicNodeMaterial();
    m.side = DoubleSide;
    const [A, U] = bufs.map((b) => b.toAttribute()) as N[];
    const ridge = L.kind === 'ridge';
    const uvA = attribute('bladeUV', 'vec3');
    const side = uvA.x, t = uvA.y;

    const root: N = A.xyz;
    const tuftH: N = A.w;
    const bendV: N = uHalf2(U.x);
    const rc: N = uUnorm4(U.y).xyz;
    const tc: N = uUnorm4(U.z).xyz;
    const rootCol: N = rc.mul(rc).mul(4.0);
    const tipCol: N = tc.mul(tc).mul(4.0);
    const hwJit: N = uHalf2(U.w);
    const halfWIn: N = hwJit.x;
    const jit: N = hwJit.y;

    const bendLen = length(bendV);
    const bm = min(bendLen, 1.5).mul(ridge ? MEADOW.ridgeBend : 1);
    const bd = bendV.div(max(bendLen, 1e-4));
    const p3 = vec2(sin(bm), cos(bm)).mul(float(1).sub(bm.mul(0.1)));

    const camToRoot = cameraPosition.sub(root);
    const camD = length(camToRoot);
    const dc: N = normalize(camToRoot.xz.add(vec2(0.0001, 0)));
    const perp = vec2(bd.y.negate(), bd.x);
    const camSide = vec2(dc.y.negate(), dc.x);
    const cj = cos(jit), sj = sin(jit);
    const ax0Raw = mix(perp, camSide.mul(sign(dot(perp, camSide)).add(0.001)), 0.55);
    const ax0 = ax0Raw.div(max(length(ax0Raw), 1e-4));
    const ax = vec2(ax0.x.mul(cj).sub(ax0.y.mul(sj)), ax0.x.mul(sj).add(ax0.y.mul(cj)));

    const halfW: N = max(halfWIn, camD.mul(meadowFrame.pxAngle).mul(ridge ? MEADOW.ridgeMinPx : 0.7)).mul(smoothstep(0, 0.02, tuftH));
    const tipOff = vec3(bd.x.mul(p3.x), p3.y, bd.y.mul(p3.x)).mul(tuftH);
    const baseOff = vec3(ax.x, 0, ax.y).mul(side.mul(halfW).mul(0.85));
    m.positionNode = root.add(select(t.greaterThan(0.5), tipOff, baseOff));

    const vCol: N = varying(select(t.greaterThan(0.5), tipCol, rootCol), 'vLeafCol');
    m.colorNode = vCol;
    if (QUALITY.useMrt) {
      m.mrtNode = mrt({ mask: vec4(1, 0, 0, 1) });
    }
    return m;
  }

  /** Packed 48 B vertex shader for hero & blade multi-leaf tufts. */
  private leafMaterial(L: LayerSpec, bufs: N[]) {
    const m = new MeshBasicNodeMaterial();
    m.side = DoubleSide;
    const [A, U0, U1] = bufs.map((b) => b.toAttribute()) as N[];
    const n = L.leaves;
    const uvA = attribute('bladeUV', 'vec3');
    const side = uvA.x, t = uvA.y;
    const bid = uvA.z;

    // Unpack 48 B (vec4 + 2x uvec4)
    const root: N = A.xyz;
    const tuftH: N = A.w;
    const pushVec: N = uHalf2(U0.x);
    const laLean: N = uHalf2(U0.y);
    const hwTuftV: N = uHalf2(U0.z);
    const light: N = uHalf2(U0.w).x;
    const tgg: N = uUnorm4(U1.x);
    const vcp: N = uUnorm4(U1.y);
    const ct: N = uUnorm4(U1.z);
    const fi: N = float(U1.w);

    const b1 = hash(fi.mul(7).add(bid).add(L.salt + 51001)), b2 = hash(fi.mul(7).add(bid).add(L.salt + 62017)), b3 = hash(fi.mul(7).add(bid).add(L.salt + 73009));
    const lead = bid.lessThan(0.5);
    const t1: N = ct.z;
    const t2: N = ct.w;
    const leafH = tuftH.mul(select(lead, float(1), mix(float(MEADOW.fanH[0]), float(MEADOW.fanH[1]), b2)));
    const splay = n > 1 ? bid.sub((n - 1) / 2).add(t2.sub(0.5).mul(MEADOW.fanSkew * n)).mul(3.4 / n).mul(mix(float(MEADOW.fanOpen[0]), float(MEADOW.fanOpen[1]), t1)).add(b3.sub(0.5).mul(1.3)) : float(0);
    const la: N = laLean.x.add(splay);
    const cl = cos(la), sl = sin(la);
    const leanDir = vec2(WIND_DIR.x.mul(cl).sub(WIND_DIR.y.mul(sl)), WIND_DIR.x.mul(sl).add(WIND_DIR.y.mul(cl)));
    const bendV: N = leanDir.mul(laLean.y.mul(mix(float(MEADOW.fanBend[0]), float(MEADOW.fanBend[1]), pow(max(b1, 1e-5), 1.6)))).add(pushVec);
    const bendLen = length(bendV);
    const bm = min(bendLen, 1.5);
    const bd = bendV.div(max(bendLen, 1e-4));
    const bd3 = vec3(bd.x, 0, bd.y);
    const p3 = vec2(sin(bm), cos(bm)).mul(float(1).sub(bm.mul(0.1)));
    const u = float(1).sub(t);
    let bz: N, dz: N;
    if (L.segs === 1) {
      bz = p3.mul(t);
      dz = select(t.greaterThan(0.5), vec2(sin(bm.mul(1.2)), cos(bm.mul(1.2))).mul(1.02), vec2(0, 1.08));
    } else {
      const p1 = vec2(0, 0.36);
      const p2 = p3.sub(vec2(sin(bm.mul(1.2)), cos(bm.mul(1.2))).mul(0.34));
      bz = p1.mul(u.mul(u).mul(t).mul(3)).add(p2.mul(u.mul(t).mul(t).mul(3))).add(p3.mul(t.mul(t).mul(t)));
      dz = p1.mul(u.mul(u).mul(3)).add(p2.sub(p1).mul(u.mul(t).mul(6))).add(p3.sub(p2).mul(t.mul(t).mul(3)));
    }
    const rootSpread = n > 1 ? vec3(cos(b1.mul(6.283)), 0, sin(b1.mul(6.283))).mul(b2.mul(float(MEADOW.tuftRoot))) : vec3(0, 0, 0);
    const spine = root.add(rootSpread).add(bd3.mul(bz.x.mul(leafH))).add(vec3(0, bz.y.mul(leafH), 0));
    const camToRoot = cameraPosition.sub(root);
    const dc: N = normalize(camToRoot.xz.add(vec2(0.0001, 0)));
    const perp = vec2(bd.y.negate(), bd.x);
    const camSide = vec2(dc.y.negate(), dc.x);
    const jit = b1.sub(0.5).mul(0.9);
    const cj = cos(jit), sj = sin(jit);
    const ax0Raw = mix(perp, camSide.mul(sign(dot(perp, camSide)).add(0.001)), 0.55);
    const ax0 = ax0Raw.div(max(length(ax0Raw), 1e-4));
    const ax = vec2(ax0.x.mul(cj).sub(ax0.y.mul(sj)), ax0.x.mul(sj).add(ax0.y.mul(cj)));
    const ax3 = vec3(ax.x, 0, ax.y);
    const camD = length(camToRoot);
    const wLeaf = select(lead, float(1), mix(float(0.72), float(1), b3));
    const halfW: N = max(hwTuftV.x.mul(wLeaf), camD.mul(meadowFrame.pxAngle).mul(0.45)).mul(smoothstep(0, 0.02, tuftH));
    const prof = L.segs === 1 ? float(0.85) : pow(max(u, 1e-5), mix(float(MEADOW.fanTip[0]), float(MEADOW.fanTip[1]), b3)).mul(t.mul(0.5).add(0.85));
    const wpos = spine.add(ax3.mul(side.mul(halfW).mul(prof)));
    m.positionNode = wpos;

    const tanRaw = bd3.mul(dz.x).add(vec3(0, dz.y, 0)).add(vec3(0, 1e-4, 0));
    const tan3 = tanRaw.div(max(length(tanRaw), 1e-4));
    const nfRaw = cross(ax3, tan3);
    const nfLen = length(nfRaw);
    let nf: N = select(nfLen.greaterThan(1e-4), nfRaw.div(max(nfLen, 1e-4)), vec3(0, 1, 0));
    const camToW = cameraPosition.sub(wpos);
    const toEye = camToW.div(max(length(camToW), 1e-4));
    nf = nf.mul(sign(dot(nf, toEye)).add(0.001));
    const rr = (MEADOW.bladeRound * Math.PI) / 180;
    const cosRR = Math.cos(rr), sinRR = Math.sin(rr);

    const furrow: N = vcp.z, part: N = vcp.w;
    const s = max(mix(saturate(bz.y.mul(leafH).div(max(tuftH, 0.04))), t.mul(0.45).add(0.4), furrow), float(MEADOW.leafFloor));
    const vis: N = tweak('grass_novis', 0) ? float(1) : mix(vcp.x, vcp.y, smoothstep(0.1, 0.9, s));
    const lv = MEADOW.leafVaryNear;
    const nearBodyVal = tweak('grass_nearbody', MEADOW.nearBody);
    const nearTipVal = tweak('grass_neartip', MEADOW.nearTip);
    const nb0 = tweak('grass_nb0', MEADOW.nearBodyAt[0]);
    const nb1 = tweak('grass_nb1', MEADOW.nearBodyAt[1]);
    const farLiftVal = tweak('grass_farlift', MEADOW.shellFarLift);
    const lift0 = tweak('grass_lift0', MEADOW.shellFarLiftAt[0]);
    const lift1 = tweak('grass_lift1', MEADOW.shellFarLiftAt[1]);
    const tuftV: N = hwTuftV.y;

    const leafCol = Fn(() => {
      const lit = vec3(0, 0, 0).toVar();
      If(vis.greaterThan(0.001), () => {
        const nfSun = dot(nf, sunDirNode);
        const nrSun = select(abs(side).greaterThan(0.5), nfSun.mul(cosRR).add(dot(ax3, sunDirNode).mul(side.mul(sinRR))), nfSun);
        const wrap = saturate(nrSun.mul(0.6).add(0.45));
        const face = mix(float(1), mix(float(0.7), float(1.22), wrap), MEADOW.bladeFace);
        const offT = spine.sub(root).div(max(tuftH, 0.05));
        const tuftN = normalize(vec3(offT.x.mul(1.5), offT.y.mul(0.9).add(0.35), offT.z.mul(1.5)));
        const tuftLit = mix(float(MEADOW.tuftShade[0]), float(MEADOW.tuftShade[1]), smoothstep(-0.25, 0.75, dot(tuftN, sunDirNode)));
        const tone: N = vec3(tgg.x, tgg.y, float(0.5));
        const clump = vec4(ct.x, 0, ct.y, 0);
        let c: N = canopyAt(s.mul(MEADOW.leafTop), tone).mul(tuftV).mul(mix(float(lv[0]), float(lv[1]), pow(max(b3, 1e-5), 1.3)));
        c = c.mul(mix(float(MEADOW.tuftFlank[0]), float(MEADOW.tuftFlank[1]), smoothstep(-0.7, 0.7, dot(bd, SUN_XZ_N))));
        c = mix(c, col(MEADOW.glint), step(float(1 - MEADOW.glintShare), hash(fi.mul(7).add(bid).add(L.salt + 99013))).mul(smoothstep(0.3, 0.9, t)).mul(MEADOW.glintAmt));
        c = c.mul(domeLight(clump, pow(max(s, 1e-5), 1.3))).mul(face).mul(tuftLit);
        c = c.mul(mix(mix(vec3(...MEADOW.nearBodyTint).mul(mix(float(MEADOW.nearBodyClose), float(nearBodyVal), smoothstep(MEADOW.nearBodyCloseAt[0], MEADOW.nearBodyCloseAt[1], camD))), mix(vec3(1, 1, 1), vec3(...MEADOW.nearBodyTint), 0.6).mul(nearTipVal), smoothstep(MEADOW.nearBodyTip[0], MEADOW.nearBodyTip[1], s)), vec3(1, 1, 1), smoothstep(nb0, nb1, camD)));
        const up = smoothstep(0.5, 1.0, s);
        const glowV: N = tgg.z;
        c = mix(c, col(MEADOW.driftGlow), glowV.mul(up).mul(MEADOW.leafGlow));
        c = c.mul(mix(vec3(1, 1, 1), vec3(...MEADOW.patchLift), glowV.mul(smoothstep(0.03, 0.4, s))));
        c = mix(c, max(c, col(MEADOW.patchFloor)), glowV.mul(smoothstep(0.0, 0.25, s)).mul(MEADOW.patchFloorAmt).mul(smoothstep(MEADOW.patchFloorAt[0], MEADOW.patchFloorAt[1], camD)));
        const gust: N = tgg.w;
        const Vin = toEye.negate();
        c = c.add(col(MEADOW.gust).mul(MEADOW.gustGain).mul(gust).mul(up));
        c = c.add(translucency(Vin, gust).mul(up).mul(smoothstep(0.55, 1, t)));
        c = mix(c, col(MEADOW.trail), furrow.mul(MEADOW.trailDark).mul(float(1).sub(t.mul(MEADOW.trailTipLit))));
        c = c.mul(float(1).sub(part.mul(MEADOW.shoulderShade))).mul(float(1).sub(furrow.mul(MEADOW.trenchShade).mul(0.6)));
        lit.assign(farGold(c.mul(light), camD, skim(abs(toEye.y))).mul(mix(float(1), float(farLiftVal), smoothstep(lift0, lift1, camD))));
      });
      const shade = vec3(0, 0, 0).toVar();
      If(vis.lessThan(0.999), () => {
        const skyK = mix(float(MEADOW.shadeVary[0]), float(MEADOW.shadeVary[1]), saturate(b3.mul(0.5).add(saturate(tuftV.sub(MEADOW.tuftVary[0]).div(MEADOW.tuftVary[1] - MEADOW.tuftVary[0])).mul(0.5))));
        const nrY = nf.y.mul(select(abs(side).greaterThan(0.5), float(cosRR), float(1)));
        const skyUp = saturate(nrY.mul(0.5).add(0.5));
        shade.assign(fieldShadow(s).mul(light.mul(0.4).add(0.6)).mul(skyK).mul(skyUp.mul(0.4).add(0.8)).mul(float(1).sub(furrow.mul(MEADOW.trailShadeDark))));
      });
      return mix(shade, lit, vis);
    })();
    const vCol: N = varying(leafCol, 'vLeafCol');
    m.colorNode = vCol;
    if (QUALITY.useMrt) {
      m.mrtNode = mrt({ mask: vec4(1, 0, 0, 1) });
    }
    return m;
  }

  private flowerMaterial(_L: LayerSpec, bufs: N[]) {
    const m = new MeshBasicNodeMaterial();
    m.side = DoubleSide;
    m.alphaToCoverage = QUALITY.msaa > 1;
    if (QUALITY.msaa <= 1) {
      m.transparent = true;
      m.depthWrite = false;
    }
    const [A, U] = bufs.map((b) => b.toAttribute()) as N[];
    const uvA = attribute('bladeUV', 'vec2');
    const head: N = A.xyz;
    const width: N = A.w;
    const rg: N = uHalf2(U.x);
    const b0: N = uHalf2(U.y);
    const outC: N = vec3(rg.x, rg.y, b0.x);
    const p4: N = uUnorm4(U.z);
    const centre: N = p4.x;
    const fadeShade: N = p4.y;
    const cushion: N = p4.z;
    const vis: N = p4.w;
    const fiF: N = float(U.w);

    const dc: N = normalize(cameraPosition.xz.sub(head.xz).add(vec2(0.0001, 0)));
    const up = vec3(0, 1, 0);
    const toCRaw = vec3(dc.x, 0.0, dc.y);
    const toC = toCRaw.div(max(length(toCRaw), 1e-4));
    const ta = hash(fiF.add(523)).mul(6.283);
    const tiltRaw = toC.add(vec3(cos(ta), 0, sin(ta)).mul(MEADOW.flowerTiltSpread));
    const tiltDir = tiltRaw.div(max(length(tiltRaw), 1e-4));
    const nrmRaw = mix(up, tiltDir, mix(mix(float(MEADOW.flowerTiltMin), float(MEADOW.flowerTilt), pow(max(hash(fiF.add(911)), 1e-5), MEADOW.flowerTiltSkew)), mix(float(0.3), float(1.9), hash(fiF.add(733))).mul(MEADOW.cushionTilt), cushion));
    const nrm = nrmRaw.div(max(length(nrmRaw), 1e-4));
    const ax1Raw = vec3(dc.y.negate(), 0, dc.x);
    const ax1 = ax1Raw.div(max(length(ax1Raw), 1e-4));
    const ax2Raw = nrm.cross(ax1);
    const ax2 = ax2Raw.div(max(length(ax2Raw), 1e-4));
    const wpos = head.add(ax1.mul(uvA.x).add(ax2.mul(uvA.y)).mul(width));
    m.positionNode = wpos;

    const vPetal: N = varying(outC, 'vFlowerCol');
    const vEye: N = varying(col(MEADOW.daisyCenter).mul(vis.mul(0.8).add(0.2)), 'vFlowerEye');
    const vCentre: N = varying(centre, 'vFlowerCentre');
    const vCover: N = varying(fadeShade.mul(mix(mix(float(MEADOW.headShadeCover), float(MEADOW.cushionShadeCover), cushion), float(1), vis)), 'vFlowerCover');
    const vCushion: N = varying(cushion, 'vFlowerCushion');
    const vLightF: N = varying(vis.mul(0.75).add(0.25), 'vFlowerLight');
    const vUV: N = varying(uvA, 'vFlowerUV');
    const vSeed: N = varying(hash(fiF.add(17)).mul(40), 'vFlowerSeed');

    m.colorNode = Fn(() => {
      // With the 1-triangle circumscribing card, radial distance MUST be computed per fragment from interpolated vUV.
      const rr: N = length(vUV);
      If(rr.greaterThan(1.0), () => { Discard(); });

      const sunK: N = saturate(vLightF.sub(0.25).div(0.75));
      const faceK: N = smoothstep(MEADOW.flowerFaceAt[0], MEADOW.flowerFaceAt[1], rr).mul(sunK);
      const face: N = mix(vPetal, vPetal.mul(col(MEADOW.flowerFace).div(col(MEADOW.daisy))), faceK);
      const c: N = mix(face.mul(rr.mul(0.1).add(0.93)), vEye, float(1).sub(smoothstep(0.14, 0.26, rr)).mul(vCentre));
      const aHead: N = (float(1).sub(smoothstep(0.5, 1.0, rr)).mul(vCover).mul(float(1).sub(faceK.mul(MEADOW.flowerFaceThin)))) as N;
      const outCol = c.toVar();
      const outA = aHead.toVar();
      If(vCushion.greaterThan(0.001), () => {
        const uvc: N = vUV;
        const lob: N = rr.mul(mix(float(0.85), float(1.35), vnoise2(uvc.mul(1.4).add(vSeed)))).add(vnoise2(uvc.mul(3.1).add(vSeed.mul(1.9))).sub(0.5).mul(0.5));
        const edgeMask: N = float(1).sub(smoothstep(0.85, 1.0, rr));
        const aFar: N = float(1).sub(smoothstep(0.55, 0.85, lob)).mul(edgeMask).mul(vCover).mul(float(1).sub(faceK.mul(MEADOW.flowerFaceThin)));
        const aBase = mix(aHead, aFar, vCushion).toVar();
        if (MEADOW.cushionStipple > 0) {
          const stipple: N = vCushion.mul(MEADOW.cushionStipple);
          If(stipple.greaterThan(0.001), () => {
            const g: N = uvc.mul(MEADOW.cushionFlorets).add(vSeed);
            const id: N = floor(g);
            const fr: N = g.sub(id);
            const jx: N = hash(id.x.mul(57.1).add(id.y.mul(113.3)).add(vSeed)), jy = hash(id.x.mul(91.7).add(id.y.mul(31.9)).add(vSeed));
            const dd: N = length(fr.sub(vec2(jx, jy).mul(0.4).add(0.3)));
            const floret: N = smoothstep(0.4, 0.2, dd).mul(step(hash(id.x.mul(13.7).add(id.y.mul(71.1)).add(vSeed.mul(3))), 0.72));
            const knots: N = smoothstep(MEADOW.cushionKnots[0], MEADOW.cushionKnots[1], vnoise2(uvc.mul(2.1).add(vSeed)).mul(0.65).add(vnoise2(uvc.mul(4.3).add(vSeed.mul(1.7))).mul(0.35)));
            const ragged = rr.add(vnoise2(uvc.mul(2.9).add(vSeed.add(5))).sub(0.5).mul(0.7));
            const outline = float(1).sub(smoothstep(0.35, 0.9, ragged));
            const cC: N = mix(col(MEADOW.flowerIslandCol).mul(vLightF), vPetal.mul(1.08), floret);
            const aC: N = outline.mul(knots).mul(mix(float(MEADOW.cushionGlow).mul(max(vLightF.mul(1.33).sub(0.33), 0)), float(1), floret)).mul(vCover);
            outCol.assign(mix(c, cC, stipple));
            aBase.assign(mix(aBase, aC, stipple));
          });
        }
        outA.assign(aBase);
      });
      if (QUALITY.msaa <= 1) {
        If(outA.lessThan(0.02), () => { Discard(); });
      }
      return vec4(outCol, outA);
    })();
    if (QUALITY.useMrt) {
      // Alpha-blended flowers (msaa<=1) sit over opaque turf; leave mask untouched (alpha 0 under blend).
      m.mrtNode = QUALITY.msaa <= 1 ? mrt({ mask: vec4(0, 0, 0, 0) }) : mrt({ mask: vec4(1, 0, 0, 1) });
    }
    return m;
  }

  /**
   * @param push 0..1.3, how hard the bike is working the grass (speed, carve lean).
   */
  private computeList: N[] | null = null;
  private tmpCorner = new Vector3();

  update(cam: Vector3, fwdX: number, fwdZ: number, rider: Vector3, riderSpeed: number, push: number, camVelX: number, camVelZ: number, fovDeg = 50, viewportH = 1080,
    camFwd?: Vector3, aspect = 16 / 9, camera?: PerspectiveCamera) {
    meadowFrame.tanHalfFov.value = Math.tan((fovDeg * Math.PI) / 360);
    meadowFrame.pxAngle.value = (2 * meadowFrame.tanHalfFov.value) / Math.max(1, viewportH);
    meadowFrame.camXZ.value.set(cam.x, cam.z);
    meadowFrame.camPos.value.copy(cam);
    const l = Math.hypot(fwdX, fwdZ) || 1;
    meadowFrame.fwdXZ.value.set(fwdX / l, fwdZ / l);
    if (camFwd) meadowFrame.camFwd.value.copy(camFwd).normalize();
    const th = meadowFrame.tanHalfFov.value;
    const diag = Math.atan(th * Math.hypot(1, aspect));
    meadowFrame.cullCos.value = Math.cos(Math.min(Math.PI * 0.49, diag + 0.12));
    if (camera) {
      camera.updateMatrixWorld();
      (meadowFrame.viewProj.value as Matrix4).multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      const pe = camera.projectionMatrix.elements;
      meadowFrame.projPad.value.set(Math.abs(pe[0]) + 1, Math.abs(pe[5]) + 1);
      // Conservative 2D XZ bounding cone over all 4 frustum corner rays (disabled when pitched > ~58 deg)
      if (!camFwd || Math.abs(camFwd.y) < 0.82) {
        const dx = fwdX / l, dz = fwdZ / l;
        meadowFrame.coneDirXZ.value.set(dx, dz);
        let minDot = 1;
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            this.tmpCorner.set(sx, sy, 0.5).unproject(camera).sub(cam);
            const cl = Math.hypot(this.tmpCorner.x, this.tmpCorner.z);
            if (cl > 1e-4) {
              const d = (this.tmpCorner.x * dx + this.tmpCorner.z * dz) / cl;
              if (d < minDot) minDot = d;
            }
          }
        }
        const maxAng = Math.acos(Math.max(-1, Math.min(1, minDot))) + 0.12;
        meadowFrame.coneCos.value = maxAng < Math.PI * 0.48 ? Math.cos(maxAng) : -2;
      } else {
        meadowFrame.coneCos.value = -2;
      }
    } else {
      meadowFrame.coneCos.value = -2;
    }
    meadowFrame.rider.value.copy(rider);
    meadowFrame.riderSpeed.value = riderSpeed;
    meadowFrame.riderPush.value = push;
    meadowFrame.camVel.value.set(camVelX, camVelZ);
  }

  /** Run optional pre-jobs (MeadowCache/dynamicField) + shell vertex compute + Pass 0/1/2 meadow compute in ONE submission. */
  compute(renderer: WebGPURenderer, extra?: N, preJobs?: N[]) {
    const hasPre = !!(preJobs && preJobs.length);
    if (!this.layers.length && !extra && !hasPre) return;
    if (!this.computeList) {
      this.computeList = [
        ...(extra ? [extra] : []),
        ...this.resets,
        ...this.layers.map((l) => l.cull),
        ...this.layers.map((l) => l.compute),
      ];
    }
    if (hasPre) {
      renderer.compute([...preJobs!, ...this.computeList]);
    } else {
      renderer.compute(this.computeList);
    }
  }

  /** Indirect draws are invisible to `renderer.info`; the caller adds them back for honest telemetry. */
  get indirectDraws() { return this.meshes.length; }

  dispose() {
    const mats = new Set<MeshBasicNodeMaterial>();
    for (const l of this.layers) l.tileTex.dispose();
    for (const m of this.meshes) {
      m.geometry.dispose();
      if (m.material) mats.add(m.material as MeshBasicNodeMaterial);
    }
    for (const mat of mats) mat.dispose();
  }
}
