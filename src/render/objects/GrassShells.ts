// The shell canopy: the sward as a volume (GAME_DESIGN §1.6).
//
// `MEADOW.shellLayers` copies of a single 1 m near lattice (`C0 = 112`, ±56 m, 12,769 verts)
// stacked from the undergrowth floor to the top of the stand, fading seamlessly into Terrain's
// painted canopy between 38 m and 52 m (matching `fibreFar[1] = 40 m`). Every unique lattice
// vertex is evaluated ONCE per frame in a frustum-culled compute pass using 4-texel
// `heightAndNormalAt`, and when alpha-blended (`QUALITY.msaa <= 1`) the floor layer `k = 0` is
// skipped because opaque Terrain underneath already renders the undergrowth floor.
import {
  BufferGeometry, Float32BufferAttribute, Uint32BufferAttribute, InstancedBufferGeometry, StorageBufferAttribute,
  Mesh, MeshBasicNodeMaterial, Group, Sphere, Vector3, DataTexture, RGBAFormat, UnsignedByteType,
  LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn, uniform, instanceIndex, cameraPosition, vec2, vec3, vec4, float, varying, mix, max, abs, smoothstep, select, length,
  floor, fract, saturate, pow, sqrt, mrt, normalize, Discard, If, dot, clamp, storage, texture, log2,
} from 'three/tsl';
import { MEADOW } from '../../config/look';
import { QUALITY } from '../../config/quality';
import { col } from '../tsl/palette';
import {
  WIND_DIR, windBand, meadowTone, meadowFrame, canopyAt, clumpAt, clumpFromWarp, domeLight, fieldLight, fieldShadow, translucency, flowerDrift,
  tipGlow, grazeOf, farGold, palePatch, driftPatchWithHeart, driftPatchFromCache, tuftField, driftColor, skim, farStroke, swardGrain, swardGrainFromParts,
  hollowAt, hollowFade, nearMottle, nearMottleFromRaw, farBloom, farBloomFromBase, bloomIn, bloomInFromRaw,
} from '../tsl/wind';
import { TRAIL_SIZE } from './TrailMap';
import { hash21, vnoise2 } from '../tsl/noise';
import { sunDirNode } from '../tsl/sunVisibility';
import { WALL_X } from '../../world/types';
import { ceilingLight, groundVis, groundContact, type GroundShading } from './Terrain';
import { tweak } from '../../debug/tweak';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

/** Single 1 m near lattice (±56 m, 12,769 verts); shells hand off seamlessly to Terrain over [38, 52] m. */
const C0 = 112;
const S0 = 1;
const TILES_INNER = 2;
export const SHELL_FADE_0 = 38;
export const SHELL_FADE_1 = 52;

const VOR_SIZE = 256;
const VOR_CELLS = 16;
let voronoiTex: DataTexture | null = null;

function vhash(x: number, z: number, s: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(s, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Prebaked 16x16 tiling jittered Voronoi grass-fibre LUT (256x256 mipmapped RGBA8, world period 0.544 m).
 * R: sNormMax = topHFactor * max(0, 1 - dd / rMax)^(1/1.6)
 * G: topHFactor = mix(0.4, 1.0, r3)
 * B: r2 (per-strand color variation)
 * A: clamp(dd / rMax, 0, 1)
 */
function voronoiFibreTexture(): DataTexture {
  if (voronoiTex) return voronoiTex;
  const data = new Uint8Array(VOR_SIZE * VOR_SIZE * 4);
  const invExp = 1 / 1.6;
  for (let j = 0; j < VOR_SIZE; j++) {
    const v = ((j + 0.5) / VOR_SIZE) * VOR_CELLS;
    const cz0 = Math.floor(v);
    for (let i = 0; i < VOR_SIZE; i++) {
      const u = ((i + 0.5) / VOR_SIZE) * VOR_CELLS;
      const cx0 = Math.floor(u);
      let bestSNormMax = -1;
      let bestDdNorm = 1e9;
      let bestTopH = 0.7;
      let bestR2 = 0.5;
      for (let dz = -1; dz <= 1; dz++) {
        const wz = ((cz0 + dz) % VOR_CELLS + VOR_CELLS) % VOR_CELLS;
        for (let dx = -1; dx <= 1; dx++) {
          const wx = ((cx0 + dx) % VOR_CELLS + VOR_CELLS) % VOR_CELLS;
          const r1 = vhash(wx, wz, 11);
          const r2 = vhash(wx, wz, 37);
          const r3 = vhash(wx, wz, 71);
          const ctrX = cx0 + dx + 0.32 + 0.36 * r1;
          const ctrZ = cz0 + dz + 0.32 + 0.36 * r2;
          const dd = Math.hypot(u - ctrX, v - ctrZ);
          const rMax = 0.3 * (0.8 + 0.4 * r1);
          const topH = 0.4 + 0.6 * r3;
          const ddNorm = dd / rMax;
          const sNormMax = ddNorm < 1 ? topH * Math.pow(1 - ddNorm, invExp) : 0;
          if (sNormMax > bestSNormMax || (sNormMax === bestSNormMax && ddNorm < bestDdNorm)) {
            bestSNormMax = sNormMax;
            bestDdNorm = ddNorm;
            bestTopH = topH;
            bestR2 = r2;
          }
        }
      }
      const k = (j * VOR_SIZE + i) * 4;
      data[k] = Math.round(Math.max(0, Math.min(1, bestSNormMax)) * 255);
      data[k + 1] = Math.round(Math.max(0, Math.min(1, bestTopH)) * 255);
      data[k + 2] = Math.round(Math.max(0, Math.min(1, bestR2)) * 255);
      data[k + 3] = Math.round(Math.max(0, Math.min(1, bestDdNorm)) * 255);
    }
  }
  const t = new DataTexture(data, VOR_SIZE, VOR_SIZE, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  voronoiTex = t;
  return t;
}

interface TileSpec {
  indices: Uint32Array;
  lcx: number;
  lcz: number;
  halfW: number;
}

interface BuiltLattice {
  vertCount: number;
  /** Compact per-vertex input (localX, localZ, 0, 0) for the vertex-precompute kernel. */
  vertIn: Float32Array;
  /** Dummy position attribute matching vertCount for Three.js draw validation. */
  pos: Float32Array;
  tiles: TileSpec[];
}

function buildLattice(): BuiltLattice {
  const n = C0 + 1;
  const vertCount = n * n;
  const vertIn = new Float32Array(vertCount * 4);
  const pos = new Float32Array(vertCount * 3);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const id = j * n + i;
      const x = (i - C0 / 2) * S0;
      const z = (C0 / 2 - j) * S0;
      pos[id * 3] = x;
      pos[id * 3 + 1] = 0;
      pos[id * 3 + 2] = z;
      vertIn[id * 4] = x;
      vertIn[id * 4 + 1] = z;
      vertIn[id * 4 + 2] = 0;
      vertIn[id * 4 + 3] = 0;
    }
  }

  const tiles: TileSpec[] = [];
  const perTile = C0 / TILES_INNER;
  for (let tj = 0; tj < TILES_INNER; tj++) {
    for (let ti = 0; ti < TILES_INNER; ti++) {
      const i0 = ti * perTile, i1 = i0 + perTile;
      const j0 = tj * perTile, j1 = j0 + perTile;
      const idx = new Uint32Array(perTile * perTile * 6);
      let o = 0;
      for (let j = j0; j < j1; j++) {
        for (let i = i0; i < i1; i++) {
          const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
          // the terrain's own split (c,r)->(c+1,r+1), so every shell is the ground lifted exactly
          idx[o++] = a; idx[o++] = b; idx[o++] = d;
          idx[o++] = a; idx[o++] = d; idx[o++] = c;
        }
      }
      const xL = (i0 - C0 / 2) * S0, xR = (i1 - C0 / 2) * S0;
      const zT = (C0 / 2 - j0) * S0, zB = (C0 / 2 - j1) * S0;
      const lcx = (xL + xR) * 0.5;
      const lcz = (zB + zT) * 0.5;
      const halfW = Math.max(xR - lcx, zT - lcz);
      tiles.push({ indices: idx, lcx, lcz, halfW });
    }
  }

  return { vertCount, vertIn, pos, tiles };
}

interface ShellTile {
  mesh: Mesh;
  geo: InstancedBufferGeometry;
  lcx: number;
  lcz: number;
  halfW: number;
  bsWx: number;
  bsWz: number;
}

export class GrassShells {
  readonly group = new Group();
  readonly computeNode: N;
  private tiles: ShellTile[] = [];
  private mat: MeshBasicNodeMaterial;
  private off0 = uniform(new Vector3());
  private lastO0x = NaN;
  private lastO0z = NaN;

  constructor(sh: GroundShading) {
    this.group.name = 'meadow-shells';
    this.group.matrixAutoUpdate = false;
    const built = buildLattice();
    const Nv = built.vertCount;
    const inAttr = new StorageBufferAttribute(built.vertIn, 4);
    const s0Attr = new StorageBufferAttribute(Nv, 4);
    const s1Attr = new StorageBufferAttribute(Nv, 4);
    const s2Attr = new StorageBufferAttribute(Nv, 4);
    const s3Attr = new StorageBufferAttribute(Nv, 4);

    const bIn = storage(inAttr, 'vec4', Nv).toReadOnly();
    const b0 = storage(s0Attr, 'vec4', Nv);
    const b1 = storage(s1Attr, 'vec4', Nv);
    const b2 = storage(s2Attr, 'vec4', Nv);
    const b3 = storage(s3Attr, 'vec4', Nv);

    this.computeNode = this.vertexKernel(sh, bIn, b0, b1, b2, b3).compute(Nv);
    const L = QUALITY.meadow.shellLayers;
    const useBlend = QUALITY.msaa <= 1;
    // When alpha-blended: skip both k=0 (Terrain draws floor) and k=L-1 (s=1.0 is 99.99%-discarded):
    // desktop L=4 -> 2 active layers (s=0.333, 0.667), mobile L=3 -> 2 active layers (s=0.30, 0.65).
    const drawLayers = useBlend ? (L <= 3 ? 2 : Math.max(1, L - 2)) : L;
    this.mat = this.material(sh, b0, b1, b2, b3, L, useBlend);
    const sharedPos = new Float32BufferAttribute(built.pos, 3);
    const shellScale = tweak('grass_shells', 1);

    for (let i = 0; i < built.tiles.length; i++) {
      const t = built.tiles[i];
      const geo = new InstancedBufferGeometry();
      geo.setAttribute('position', sharedPos);
      geo.setIndex(new Uint32BufferAttribute(t.indices, 1));
      geo.instanceCount = drawLayers * shellScale;
      geo.boundingSphere = new Sphere(new Vector3(t.lcx, 0, t.lcz), t.halfW * 1.5 + 100);
      const mesh = new Mesh(geo as unknown as BufferGeometry, this.mat);
      mesh.frustumCulled = true;
      mesh.matrixAutoUpdate = false;
      mesh.name = `meadow-shells-t${i}`;
      // after opaque blades, fortress, terrain and moss so hardware Early-Z rejects occluded shells
      mesh.renderOrder = 2;
      this.group.add(mesh);
      this.tiles.push({ mesh, geo, lcx: t.lcx, lcz: t.lcz, halfW: t.halfW, bsWx: NaN, bsWz: NaN });
    }
  }

  /**
   * Compute pass: evaluates terrain height+normal (4-texel), map, contact, meadowTone, windBand
   * and flowerDrift ONCE per unique lattice vertex (12,769 verts) and skips out-of-frustum vertices.
   */
  private vertexKernel(sh: GroundShading, bIn: N, b0: N, b1: N, b2: N, b3: N) {
    const T = sh.terrain;
    const cache = sh.cache;
    const off0 = this.off0;
    return Fn(() => {
      const i = instanceIndex;
      const v = bIn.element(i);
      const wx = v.x.add(off0.x);
      const wz = v.y.add(off0.z);
      const wxz = vec2(wx, wz);
      const camD = length(wxz.sub(meadowFrame.camPos.xz));
      const { height: h, normal: Nt } = T.heightAndNormalAt(wxz);
      const padR = float(4.0);
      const clip = meadowFrame.viewProj.mul(vec4(wx, h.add(0.25), wz, 1));
      const inView = camD.lessThan(SHELL_FADE_1 + 3.0).and(
        camD.lessThan(8).or(
          clip.w.greaterThan(padR.negate())
            .and(abs(clip.x).lessThan(clip.w.add(meadowFrame.projPad.x.mul(padR))))
            .and(abs(clip.y).lessThan(clip.w.add(meadowFrame.projPad.y.mul(padR))))
        )
      );
      If(inView, () => {
        const map = T.mapAt(wxz);
        const grassV = smoothstep(0.04, 0.98, map.x).mul(float(1).sub(map.w));
        const dyn: N = cache ? cache.sampleDynamic0(wxz) : null;
        const tone: N = cache ? dyn.xyz : meadowTone(wxz);
        const gust: N = cache ? dyn.w : windBand(wxz);
        const light = fieldLight(Nt, wxz).mul(groundContact(sh, wxz));
        const drift: N = cache ? cache.sampleD0(wxz).x : flowerDrift(wxz);
        const ceil = T.ceilingAt(wxz);
        const cov = float(1).sub(smoothstep(SHELL_FADE_0, SHELL_FADE_1, camD));
        const giveJit = float(0).toVar();
        If(camD.greaterThan(SHELL_FADE_0 - 6), () => {
          giveJit.assign(vnoise2(wxz.div(MEADOW.fadePatch * 0.5).add(vec2(9.7, 33.1))).sub(0.5).mul(5.0));
        });
        b0.element(i).assign(vec4(wx, h, wz, grassV));
        b1.element(i).assign(vec4(Nt, light));
        b2.element(i).assign(vec4(tone, gust));
        b3.element(i).assign(vec4(drift, cov.mul(grassV), ceil, giveJit));
      }).Else(() => {
        b0.element(i).assign(vec4(wx, h, wz, 0));
        b1.element(i).assign(vec4(0, 1, 0, 1));
        b2.element(i).assign(vec4(0.5, 0.5, 0.5, 0));
        b3.element(i).assign(vec4(0, 0, 0, 0));
      });
    })();
  }

  private material(sh: GroundShading, b0: N, b1: N, b2: N, b3: N, layerCount: number, useBlend: boolean) {
    const m = new MeshBasicNodeMaterial();
    m.alphaToCoverage = !useBlend;
    if (useBlend) {
      // Without 4x MSAA alphaToCoverage, smooth bottom-to-top alpha blending reproduces Beer-Lambert
      // canopy volume with zero screen-door dither while staying depth-tested behind opaque blades/wall.
      m.transparent = true;
      m.depthWrite = false;
    }
    const L = layerCount;
    const S0A: N = b0.toAttribute();
    const S1A: N = b1.toAttribute();
    const S2A: N = b2.toAttribute();
    const S3A: N = b3.toAttribute();

    // Alpha-blend (msaa<=1): skip k=0 (Terrain floor) and dead k=L-1 (s=1.0):
    // desktop L=4 -> s = 1/3, 2/3; mobile L=3 -> s = 0.30, 0.65.
    // MSAA alphaToCoverage (msaa>1): draw top-to-bottom k=0..L-1 for Early-Z.
    const k = useBlend ? float(instanceIndex).add(1) : float(instanceIndex);
    const s: N = useBlend
      ? (L <= 3 ? float(0.30).add(float(instanceIndex).mul(0.35)) : k.div(L - 1))
      : float(1).sub(k.div(L - 1));
    const hk = mix(float(MEADOW.shellH[0]), float(MEADOW.shellH[1]), s);
    const wpos = vec3(S0A.x, S0A.y.add(hk.mul(S3A.y)), S0A.z);
    m.positionNode = wpos;

    const vTone: N = varying(S2A.xyz, 'vShellTone');
    const vGust: N = varying(S2A.w, 'vShellGust');
    const vLight: N = varying(S1A.w, 'vShellLight');
    const vN: N = varying(S1A.xyz, 'vShellN');
    const vS: N = varying(s, 'vShellS');
    const vSPow: N = varying(pow(max(s, 1e-5), 1.3), 'vShellSPow');
    const vH: N = varying(hk, 'vShellH');
    const vDrift: N = varying(S3A.x, 'vShellDrift');
    const vCeil: N = varying(S3A.z, 'vShellCeil');
    const vGiveJit: N = varying(S3A.w, 'vShellGiveJit');
    const vWorld: N = varying(wpos, 'vShellWorld');
    const grassV: N = varying(S0A.w, 'vShellGrass');

    const cache = sh.cache;
    const vorTex = voronoiFibreTexture();
    const shellTopTweak = tweak('grass_shelltop', MEADOW.shellNearTop);
    const lift0 = tweak('grass_lift0', MEADOW.shellFarLiftAt[0]);
    const lift1 = tweak('grass_lift1', MEADOW.shellFarLiftAt[1]);
    const farLiftVal = tweak('grass_farlift', MEADOW.shellFarLift);
    const farVisVal = tweak('grass_farvis', MEADOW.shellFarVis);
    const nearBodyVal = tweak('grass_nearbody', MEADOW.nearBody);
    const nb0 = tweak('grass_nb0', MEADOW.nearBodyAt[0]);
    const nb1 = tweak('grass_nb1', MEADOW.nearBodyAt[1]);

    m.colorNode = Fn(() => {
      const p: N = vWorld;
      const sL: N = vS;
      const toCam = cameraPosition.sub(p);
      const dist = length(toCam);
      If(dist.greaterThan(SHELL_FADE_1).or(grassV.lessThan(0.02)), () => { Discard(); });

      // Smooth fade into Terrain's painted canopy over [38, 52] m with organic patch wander.
      const giveFade = float(1).sub(smoothstep(SHELL_FADE_0, SHELL_FADE_1 - 2, dist.add(vGiveJit)))
        .mul(float(1).sub(smoothstep(SHELL_FADE_1 - 3, SHELL_FADE_1, dist)));
      If(giveFade.lessThan(0.01), () => { Discard(); });

      const isFloor: N = useBlend ? null : sL.lessThan(0.001);
      const nearD = dist.add(vTone.x.sub(0.5).mul(6)).add(vTone.z.sub(0.5).mul(3));
      const nearFade = smoothstep(MEADOW.shellNear[0], MEADOW.shellNear[1], nearD.add(float(1).sub(sL).mul(4)).sub(sL.mul(shellTopTweak)));
      const td = p.xz.sub(sh.trail.u.center);
      const inTrail = max(abs(td.x), abs(td.y)).lessThan(TRAIL_SIZE * 0.5 - 1.0);
      // Upper layers near the camera outside the trail window are completely transparent: drop before heavy noise
      if (useBlend) {
        If(inTrail.not().and(nearFade.lessThan(0.01)), () => { Discard(); });
      } else {
        If(isFloor.not().and(inTrail.not()).and(nearFade.lessThan(0.01)), () => { Discard(); });
      }

      const V = toCam.div(max(dist, 0.001));
      const nrm = vN.div(max(length(vN), 1e-4));
      const mu = abs(dot(V, nrm));
      // Shells live strictly inside 52 m < L0_VALID (72 m): read L0 directly with zero clipmap branch.
      const cacheC: N = cache ? cache.sampleC0(p.xz) : null;
      // Materialize clump in outer uniform flow via .toVar() so clumpTex's implicit-LOD textureSample never sinks into If(inTrail).
      const clump: N = (cache ? clumpFromWarp(p.xz, cacheC.zw) : clumpAt(p.xz)).toVar();
      const tone: N = vTone;
      const gust: N = vGust;

      // ---- the tyre's trench: gate trailRag vnoise2 x 2 behind a cheap 1-tap trail probe so 96% of pixels skip 8 sin()s
      const trench = float(0).toVar();
      const part = float(0).toVar();
      const crease = float(0).toVar();
      const trPush = vec2(0, 0).toVar();
      If(inTrail, () => {
        const baseRag = clump.xz.sub(0.5).mul(MEADOW.trailRag * 2.6);
        const rawMark = sh.trail.readNode.sample(fract(p.xz.add(baseRag).div(TRAIL_SIZE))).level(float(0));
        If(rawMark.z.greaterThan(0.002), () => {
          const rag = baseRag.add(vec2(vnoise2(p.xz.div(0.23).add(vec2(6.1, 2.7))), vnoise2(p.xz.div(0.23).add(vec2(31.4, 17.9)))).sub(0.5).mul(MEADOW.trailBite));
          const tr = sh.trail.sample(p.xz.add(rag), hash21(floor(p.xz.mul(9))).mul(6.28));
          trench.assign(tr.trench);
          part.assign(tr.part);
          crease.assign(tr.crease);
          trPush.assign(tr.push);
        });
      });
      const hasTrail = trench.add(part).greaterThan(0.001);
      const nearMask = mix(nearFade, smoothstep(3, 9, dist.add(float(1).sub(sL).mul(4))), saturate(trench.add(part).mul(3)));
      if (useBlend) {
        If(nearMask.mul(giveFade).mul(grassV).lessThan(0.01), () => { Discard(); });
      } else {
        If(isFloor.not().and(nearMask.mul(giveFade).mul(grassV).lessThan(0.01)), () => { Discard(); });
      }

      // ---- tuft-scale relief & hollows
      const tuftSee = smoothstep(MEADOW.shellTuftSee[0], MEADOW.shellTuftSee[1], mu);
      const gapK = float(1).sub(smoothstep(MEADOW.bedGapFar[0], MEADOW.bedGapFar[1], dist));
      const tk = mix(float(0.72), float(MEADOW.bedGap[0]), gapK).toVar();
      const tuftSun = float(0.5).toVar();
      const holX = float(0).toVar();
      if (cache) {
        If(dist.lessThan(MEADOW.hollowFar[1]), () => {
          holX.assign(cache.sampleHollow(p.xz).y.mul(hollowFade(dist)));
          If(dist.lessThan(MEADOW.tuftFieldFar[1]), () => {
            const cT = cache.sampleTuft(p.xz);
            const fadeT = smoothstep(MEADOW.tuftFieldFar[0], MEADOW.tuftFieldFar[1], dist);
            const tf0 = mix(cT.x, float(0.72), fadeT);
            const tfDiff = cT.y.sub(0.5).mul(2).mul(float(1).sub(fadeT));
            tk.assign(mix(tk, tf0, tuftSee));
            tuftSun.assign(mix(mix(float(0.5), float(MEADOW.bedGap[1]), gapK), smoothstep(-MEADOW.tuftLitSlope, MEADOW.tuftLitSlope, tfDiff), tuftSee));
          }).Else(() => {
            tk.assign(mix(tk, float(0.72), tuftSee));
          });
        }).Else(() => {
          tk.assign(mix(tk, float(0.72), tuftSee));
        });
      } else {
        If(dist.lessThan(MEADOW.tuftFieldFar[1]), () => {
          const tf0 = tuftField(p.xz, dist);
          tk.assign(mix(tk, tf0, tuftSee));
          const tfSun = tuftField(p.xz.add(normalize(sunDirNode.xz).mul(MEADOW.tuftLitStep)), dist);
          tuftSun.assign(mix(mix(float(0.5), float(MEADOW.bedGap[1]), gapK), smoothstep(-MEADOW.tuftLitSlope, MEADOW.tuftLitSlope, tf0.sub(tfSun)), tuftSee));
        }).Else(() => {
          tk.assign(mix(tk, float(0.72), tuftSee));
        });
        If(dist.lessThan(MEADOW.hollowFar[1]), () => {
          holX.assign(hollowAt(p.xz.add(vec2(vnoise2(p.xz.div(0.11)), vnoise2(p.xz.div(0.11).add(vec2(9.3, 4.7)))).sub(0.5).mul(MEADOW.hollowRag)), dist).x);
        });
      }

      const stand = clump.y.mul(0.75).add(0.25).mul(mix(float(MEADOW.shellTuft[0]), float(MEADOW.shellTuft[1]), tk)).mul(mix(float(1), float(MEADOW.hollowBed), holX.mul(tuftSee)));
      const press = float(1).sub(trench.mul(MEADOW.shellPress)).mul(part.mul(0.12).add(1));
      const standPress = stand.mul(press);
      // Bit-exact early discard: when shellJitter == 0 and sL >= stand*press, both strand and thick are 0!
      if (MEADOW.shellJitter === 0) {
        if (useBlend) {
          If(sL.greaterThanEqual(standPress), () => { Discard(); });
        } else {
          If(isFloor.not().and(sL.greaterThanEqual(standPress)), () => { Discard(); });
        }
      }

      // ---- expected coverage + discrete strands (prebaked mipmapped 256x256 dual-Voronoi LUT)
      const graze = float(1).sub(smoothstep(0.22, 0.55, mu));
      const farK = max(smoothstep(MEADOW.fibreFar[0], MEADOW.fibreFar[1], dist), graze);
      const strand = float(0).toVar();
      const rel = sL.toVar();
      const r2 = float(0.5).toVar();
      If(farK.lessThan(0.999).or(hasTrail), () => {
        const sh2 = sL.mul(sL);
        const lean = float(0.1).add(gust.mul(0.34));
        const shear: N = WIND_DIR.mul(lean.mul(sh2).mul(vH).mul(1.6))
          .add(trPush.mul(trench.mul(0.9).add(part.mul(0.35)).mul(sL).mul(0.55)));
        const q: N = p.xz.sub(shear);
        const foot = dist.mul(meadowFrame.pxAngle);
        const sNorm: N = sL.div(max(standPress, 0.001));
        const vorSample = (pitch: number, ang: number, offU: number, offV: number) => {
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const period = pitch * VOR_CELLS;
          const uv: N = vec2(q.x.mul(ca).sub(q.y.mul(sa)), q.x.mul(sa).add(q.y.mul(ca))).div(period).add(vec2(offU, offV));
          const lod: N = max(float(0), log2(max(foot.div(period / VOR_SIZE), 1e-4)));
          const v = texture(vorTex, uv).level(lod);
          const aaS = clamp(foot.div(pitch), 0.03, 0.32).mul(0.85);
          const a: N = smoothstep(sNorm.sub(aaS), sNorm.add(aaS), v.r).mul(smoothstep(0.0, 0.02, v.r));
          const relv: N = sNorm.div(max(v.g, 0.001));
          return { a, rel: relv, r2: v.b };
        };
        const A1 = vorSample(MEADOW.shellFiber, 0.52, 0, 0);
        const A2 = vorSample(MEADOW.shellFiber * 1.37, 1.93, 0.37, 0.71);
        const pickB = A2.a.greaterThan(A1.a);
        strand.assign(max(A1.a, A2.a));
        rel.assign(select(pickB, A2.rel, A1.rel));
        r2.assign(select(pickB, A2.r2, A1.r2));
      });

      // Scale optical depth by (shellLayers - 1) / (L - 1) so fewer-layer stacks integrate to the exact same Beer-Lambert coverage
      const extinct = MEADOW.shellExtinct * ((MEADOW.shellLayers - 1) / (L - 1));
      const calcUpperAlpha = () => {
        const sLj: N = MEADOW.shellJitter > 0
          ? max(sL.add(hash21(floor(p.xz.mul(MEADOW.shellJitterCells))).sub(0.5).mul(MEADOW.shellJitter / (MEADOW.shellLayers - 1))), 0)
          : sL;
        const frac = saturate(float(1).sub(sLj.div(max(standPress, 0.001))).mul(1.15));
        const one = frac.mul(frac).mul(0.5);
        const expect = float(1).sub(float(1).sub(one).mul(float(1).sub(one)));
        const thick = saturate(float(1).sub(pow(max(float(1).sub(saturate(expect)), 1e-5), float(1).div(max(mu, 0.06)).mul(extinct))));
        return mix(strand, thick, farK).mul(nearMask).mul(giveFade).mul(grassV);
      };

      const alpha: N = useBlend
        ? calcUpperAlpha()
        : smoothstep(0, 0.55, giveFade).mul(grassV).toVar();
      if (!useBlend) {
        If(isFloor.not(), () => { alpha.assign(calcUpperAlpha()); });
      }
      If(alpha.lessThan(0.01), () => { Discard(); });

      // ---- sun visibility FIRST so sunlit fragments skip shade and shadowed fragments skip the entire lit tree
      const vis = float(1).toVar();
      If(p.x.greaterThan(WALL_X + 8), () => {
        vis.assign(groundVis(sh, p, vH.add(0.02), 1));
      }).Else(() => {
        const ceilVis = ceilingLight(vCeil, vH.add(0.02).add(smoothstep(lift0, lift1, dist).mul(farVisVal)), dist);
        vis.assign(ceilVis);
        const d = p.xz.sub(sh.dyn.center.xz);
        const farD = smoothstep(sh.dyn.halfWidth * 0.62, sh.dyn.halfWidth * 0.74, max(abs(d.x), abs(d.y)));
        If(farD.lessThan(0.999).and(ceilVis.greaterThan(0.001)), () => {
          vis.assign(mix(sh.dyn.visibilitySmooth(p, 1).mul(ceilVis), ceilVis, farD));
        });
      });

      const sc0 = mix(sL, sL.mul(0.6).add(rel.mul(0.4)), float(1).sub(farK));
      const sc = max(mix(sc0, max(sc0, float(MEADOW.shellFarS)), smoothstep(lift0, lift1, dist)),
        float(MEADOW.shellNearFloorS).mul(float(1).sub(smoothstep(MEADOW.shellNear[0], MEADOW.shellNear[1], dist))));
      const Vin = V.negate();

      // ---- lit canopy (only evaluated where vis > 0)
      const litOut = vec3(0, 0, 0).toVar();
      If(vis.greaterThan(0.001), () => {
        const c = canopyAt(sc, tone).toVar();
        c.assign(c.mul(mix(float(MEADOW.tuftVary[0]), float(MEADOW.tuftVary[1]), clump.w)).mul(mix(float(0.9), float(1.08), r2.mul(float(1).sub(farK)))).mul(mix(float(MEADOW.tuftPocketShade), float(1.04), tk))
          .mul(mix(float(MEADOW.tuftLit[0]), mix(float(1), float(MEADOW.tuftLit[1]), 0.4), tuftSun))
          .mul(mix(float(1), float(MEADOW.hollowShade), holX.mul(mix(float(0.45), float(1), tuftSee)))));
        c.assign(c.mul(domeLight(clump, vSPow)));
        const up = smoothstep(0.45, 1.0, sc);
        c.assign(c.add(col(MEADOW.gust).mul(MEADOW.gustGain).mul(gust).mul(up)));
        c.assign(c.add(translucency(Vin, gust).mul(up).mul(c.g.mul(1.6).add(0.2))));
        c.assign(c.add(tipGlow(V, nrm).mul(up).mul(grazeOf(V, nrm)).mul(0.4)));
        const farD = smoothstep(MEADOW.driftPatchAt[0], MEADOW.driftPatchAt[1], dist);
        const sk = skim(mu);
        const cacheA: N = cache ? cache.sampleA0(p.xz) : null;
        const { patch: dpv, rawHeart } = cache
          ? driftPatchFromCache(cacheA.x, cacheA.y, vDrift, dist, sk)
          : driftPatchWithHeart(p.xz, vDrift, dist, sk);
        const dp: N = dpv.x.mul(mix(up, smoothstep(0.12, 0.45, sc), farD.mul(sk)));
        const bloomVal: N = cache
          ? bloomInFromRaw(cacheA.z, mix(float(MEADOW.flowerScatter), float(MEADOW.flowerDrift), vDrift).mul(0.86))
          : bloomIn(p.xz, mix(float(MEADOW.flowerScatter), float(MEADOW.flowerDrift), vDrift).mul(0.86));
        const patchK: N = max(max(rawHeart, smoothstep(MEADOW.patchLitDrift[0], MEADOW.patchLitDrift[1], vDrift).mul(MEADOW.patchLitRound)), bloomVal.mul(MEADOW.bloomLit)).mul(MEADOW.heartGlow).mul(smoothstep(0.1, 0.5, sc)).mul(0.85);
        c.assign(c.mul(mix(vec3(1, 1, 1), vec3(...MEADOW.patchLift), patchK)));
        c.assign(mix(c, max(c, col(MEADOW.patchFloor)), patchK.mul(MEADOW.patchFloorAmt).mul(smoothstep(MEADOW.patchFloorAt[0], MEADOW.patchFloorAt[1], dist))));
        c.assign(mix(c, driftColor(dist, sk, dpv.y), dp));

        If(hasTrail, () => {
          const pressedLit = canopyAt(float(0.58).add(rel.mul(0.2)), tone).mul(mix(float(0.62), float(0.82), r2));
          const bite = smoothstep(0.42, 0.7, vnoise2(p.xz.div(0.33).add(vec2(15.2, 4.1))).mul(0.65).add(vnoise2(p.xz.div(0.12).add(vec2(2.8, 11.6))).mul(0.35)));
          const laidK = smoothstep(0.04, 0.35, trench.add(part.mul(MEADOW.shoulderLaid).mul(bite)));
          c.assign(mix(c, mix(pressedLit.mul(mix(float(0.85), float(1), smoothstep(0.0, 0.3, sL))), col(MEADOW.trail), crease.mul(MEADOW.trailDark)), laidK));
          const streak = smoothstep(0.35, 0.75, vnoise2(vec2(dot(p.xz, trPush).mul(1.7), (p.x.mul(trPush.y).sub(p.z.mul(trPush.x))).mul(4.5))));
          const floorK = float(1).sub(smoothstep(0.0, 0.3, sL));
          c.assign(c.mul(float(1).sub(streak.mul(0.12).mul(laidK).mul(floorK))));
          c.assign(c.mul(float(1).sub(crease.mul(MEADOW.trenchShade).mul(smoothstep(0.0, 0.3, sL)))));
          const lip = saturate(trench.sub(crease).mul(1.6).add(part));
          const sunSide = dot(trPush, normalize(sunDirNode.xz));
          c.assign(c.mul(lip.mul(sunSide).mul(MEADOW.lipLight).add(1)));
          c.assign(c.mul(float(1).sub(part.mul(MEADOW.shoulderShade))));
        });

        c.assign(farGold(c.mul(vLight), dist, sk));
        if (cache) {
          If(dist.greaterThan(MEADOW.grainFrom[0]), () => {
            const grain = swardGrainFromParts(cacheC.x, cacheC.y, dist.mul(meadowFrame.pxAngle)).mul(smoothstep(MEADOW.grainFrom[0], MEADOW.grainFrom[1], dist));
            c.assign(c.mul(float(1).add(grain.mul(MEADOW.grainAmt))));
          });
          const cacheB = cache.sampleB0(p.xz);
          const farK2 = smoothstep(MEADOW.patchNear[0], MEADOW.patchNear[1], dist);
          c.assign(mix(c, col(MEADOW.farStroke).mul(vLight), cacheB.x.mul(farK2).mul(MEADOW.farStrokeAmt)));
          c.assign(mix(c, col(MEADOW.farBloom).mul(vLight), farBloomFromBase(cacheB.y, dist).mul(MEADOW.farBloomAmt)));
          const pp = cacheB.z.mul(farK2);
          c.assign(mix(c, col(MEADOW.patch).mul(vLight), pp.mul(sqrt(max(pp, 0))).mul(MEADOW.patchAmt)));
          const farLift = mix(float(1), float(farLiftVal), smoothstep(lift0, lift1, dist));
          const nearBodyBase = mix(vec3(...MEADOW.nearBodyTint).mul(mix(float(MEADOW.nearBodyClose), float(nearBodyVal), smoothstep(MEADOW.nearBodyCloseAt[0], MEADOW.nearBodyCloseAt[1], dist))), vec3(1, 1, 1), smoothstep(nb0, nb1, dist))
            .mul(nearMottleFromRaw(cacheB.w, dist));
          litOut.assign(c.mul(farLift).mul(nearBodyBase));
        } else {
          If(dist.greaterThan(MEADOW.grainFrom[0]), () => {
            const grain = swardGrain(p.xz, dist.mul(meadowFrame.pxAngle)).mul(smoothstep(MEADOW.grainFrom[0], MEADOW.grainFrom[1], dist));
            c.assign(c.mul(float(1).add(grain.mul(MEADOW.grainAmt))));
          });
          If(dist.greaterThan(MEADOW.patchNear[0]), () => {
            const farK2 = smoothstep(MEADOW.patchNear[0], MEADOW.patchNear[1], dist);
            c.assign(mix(c, col(MEADOW.farStroke).mul(vLight), farStroke(p.xz).mul(farK2).mul(MEADOW.farStrokeAmt)));
            const pp = palePatch(p.xz, vDrift).mul(farK2);
            c.assign(mix(c, col(MEADOW.patch).mul(vLight), pow(max(pp, 1e-5), 1.5).mul(MEADOW.patchAmt)));
          });
          If(dist.greaterThan(MEADOW.farBloomAt[0]), () => {
            c.assign(mix(c, col(MEADOW.farBloom).mul(vLight), farBloom(p.xz, vDrift, dist).mul(MEADOW.farBloomAmt)));
          });
          const farLift = mix(float(1), float(farLiftVal), smoothstep(lift0, lift1, dist));
          const nearBodyBase = mix(vec3(...MEADOW.nearBodyTint).mul(mix(float(MEADOW.nearBodyClose), float(nearBodyVal), smoothstep(MEADOW.nearBodyCloseAt[0], MEADOW.nearBodyCloseAt[1], dist))), vec3(1, 1, 1), smoothstep(nb0, nb1, dist))
            .mul(nearMottle(p.xz, dist));
          litOut.assign(c.mul(farLift).mul(nearBodyBase));
        }
      });

      // ---- shaded canopy (only evaluated where vis < 1)
      const shadeOut = vec3(0, 0, 0).toVar();
      If(vis.lessThan(0.999), () => {
        const skyK = mix(float(MEADOW.shadeVary[0]), float(MEADOW.shadeVary[1]), clump.w.mul(0.4).add(r2.mul(0.35)).add(clump.z.mul(0.25)));
        const shC = fieldShadow(max(sL, float(0.14).mul(float(1).sub(smoothstep(5, 33, dist))))).mul(vLight.mul(0.4).add(0.6)).mul(skyK).mul(sL.mul(0.35).add(0.85)).mul(float(1).sub(crease.mul(MEADOW.trailShadeDark))).toVar();
        If(dist.lessThan(34).and(tuftSee.greaterThan(0.001)).and(vDrift.greaterThan(0.001)), () => {
          const poolN: N = cache
            ? cache.sampleA0(p.xz).x
            : vnoise2(p.xz.div(0.8).add(vec2(7.1, 2.9))).mul(0.7).add(vnoise2(p.xz.div(0.27).add(vec2(3.3, 9.6))).mul(0.3));
          shC.assign(mix(shC, col(MEADOW.flowerShade), vDrift.mul(smoothstep(0.12, 0.45, sc)).mul(smoothstep(MEADOW.flowerShadePool[0], MEADOW.flowerShadePool[1], poolN)).mul(MEADOW.flowerShadePatch).mul(tuftSee).mul(float(1).sub(smoothstep(14, 34, dist)))
            .mul(float(1).sub(saturate(trench.add(part).mul(4))))));
        });
        shadeOut.assign(shC);
      });

      const out: N = mix(shadeOut, litOut, vis);
      return vec4(out, alpha);
    })();
    if (QUALITY.useMrt) {
      // Alpha-blended shells (msaa<=1) sit over opaque turf that already wrote mask=1, so leave mask untouched;
      // opaque alphaToCoverage shells (msaa>1) write turf mask=1 directly.
      m.mrtNode = useBlend ? mrt({ mask: vec4(0, 0, 0, 0) }) : mrt({ mask: vec4(1, 0, 0, 1) });
    }
    return m;
  }

  update(cam: Vector3, heightAt?: (x: number, z: number) => number) {
    const o0x = Math.round(cam.x / (2 * S0)) * 2 * S0;
    const o0z = Math.round(cam.z / (2 * S0)) * 2 * S0;
    if (o0x !== this.lastO0x || o0z !== this.lastO0z) {
      this.lastO0x = o0x; this.lastO0z = o0z;
      (this.off0.value as Vector3).set(o0x, 0, o0z);
    }
    const maxR = SHELL_FADE_1 + 4;
    for (const t of this.tiles) {
      const wx = o0x + t.lcx;
      const wz = o0z + t.lcz;
      const hw = t.halfW;
      const dMin = Math.hypot(wx - cam.x, wz - cam.z) - hw * Math.SQRT2;
      t.mesh.visible = dMin <= maxR;
      if (!t.mesh.visible) continue;
      if (heightAt) {
        if (wx === t.bsWx && wz === t.bsWz) continue;
        t.bsWx = wx;
        t.bsWz = wz;
        // 3x3 heightfield sample grid prevents false frustum culling on ridges/valleys inside a tile
        let yMin = Infinity, yMax = -Infinity;
        for (let sj = -1; sj <= 1; sj++) {
          for (let si = -1; si <= 1; si++) {
            const y = heightAt(wx + si * hw, wz + sj * hw);
            if (y < yMin) yMin = y;
            if (y > yMax) yMax = y;
          }
        }
        const cy = (yMin + yMax) * 0.5;
        const hy = (yMax - yMin) * 0.5 + 18;
        const bs = t.geo.boundingSphere!;
        bs.center.set(wx, cy, wz);
        bs.radius = Math.hypot(hw + 2, hy, hw + 2);
      } else {
        const bs = t.geo.boundingSphere!;
        bs.center.set(wx, cam.y, wz);
        bs.radius = Math.hypot(hw + 2, 300, hw + 2);
      }
    }
  }

  compute(renderer: WebGPURenderer) {
    renderer.compute(this.computeNode);
  }

  dispose() {
    for (let i = 0; i < this.tiles.length; i++) {
      const g = this.tiles[i].geo;
      // Shared position attribute disposed once on tile 0
      if (i > 0) g.deleteAttribute('position');
      g.dispose();
    }
    this.mat.dispose();
  }
}
