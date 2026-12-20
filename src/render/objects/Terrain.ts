// Terrain surface: four camera-snapped LOD rings displaced on the GPU from the world height array.
// Each ring omits its interior hole at geometry build time (zero fragment Discard -> full Early-Z)
// and is split into 4 frustum-culled quadrants. Inside MeadowCache bounds (<= 460 m) Terrain reads
// cached noise fields from sh.cache to replace ~27 vnoise2 calls per pixel with 3 bilinear fetches,
// handing off seamlessly from GrassShells over [38, 52] m.
import {
  BufferGeometry, Float32BufferAttribute, Uint32BufferAttribute, Mesh, MeshBasicNodeMaterial, Group, Sphere, Vector3, Vector4,
} from 'three/webgpu';
import {
  Fn, uniform, frameGroup, positionLocal, positionWorld, cameraPosition, vec2, vec3, vec4, float, normalize, varying, mix, max, abs, smoothstep, If,
  mrt, saturate, dot, select, length, exp, sin,
} from 'three/tsl';
import { MEADOW, CITADEL, SUN_DIR, EMBANK, AERIAL } from '../../config/look';
import { QUALITY } from '../../config/quality';
import { col } from '../tsl/palette';
import type { TerrainGPU } from '../tsl/terrainSample';
import type { Heightfield } from '../../world/Heightfield';
import { type SunMap, sunDirNode } from '../tsl/sunVisibility';
import {
  fieldShadow, shadeCanopy, meadowTone, groundDiffuse, canopyColor, fieldLight, WIND_DIR, riderContact, clumpAt, clumpFromWarp, clumpWarpRaw,
  domeLight, windBand, flowerDrift, grazeOf, farGold, palePatch, driftPatchWithHeart, driftPatchFromCache, driftColor, skim, farStroke, farMass,
  farMassFactorFromRaw, farBloom, farBloomFromBase, bloomIn, bloomInFromRaw, swardGrain, swardGrainFromParts, nearMottle, nearMottleFromRaw, meadowFrame,
} from '../tsl/wind';
import { applyWorldAerial, hazeTransmit, hazeColor, aerialUniforms } from '../tsl/aerial';
import { skyColorClamped, farMeadowColor } from '../tsl/skyColor';
import { stepAA } from '../tsl/ramp';
import { vnoise2, detailNoise } from '../tsl/noise';
import { WALL_X } from '../../world/types';
import { tweak } from '../../debug/tweak';
import { TRAIL_SIZE, type TrailMap } from './TrailMap';
import type { MeadowCache } from './MeadowCache';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

/** Matches GrassShells fade-out range so Terrain smoothly takes over as painted canopy beyond 38..52 m. */
const SHELL_FADE_0 = 38;
const SHELL_FADE_1 = 52;
/** Safe half-extent (m) inside MeadowCache L1 (492 m half-extent minus >30 m step/bilinear margin). */
const CACHE_L1_VALID = 460;

interface QuadrantGeo {
  geo: BufferGeometry;
  lcx: number;
  lcz: number;
  hx: number;
  hz: number;
}

/**
 * Build 4 quadrant geometries for a terrain LOD ring, omitting interior quads strictly inside
 * `holeHalf` so no runtime Discard() is needed (restoring hardware Early-Z / Hi-Z).
 */
function buildQuadrants(cells: number, spacing: number, holeHalf: number): QuadrantGeo[] {
  const half = cells / 2;
  const quads: QuadrantGeo[] = [];
  for (let qj = 0; qj < 2; qj++) {
    for (let qi = 0; qi < 2; qi++) {
      const i0 = qi * half, i1 = i0 + half;
      const j0 = qj * half, j1 = j0 + half;
      const vn = half + 1;
      const remap = new Int32Array(vn * vn).fill(-1);
      const pos: number[] = [];
      const idx: number[] = [];
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;

      const getVert = (i: number, j: number) => {
        const k = (j - j0) * vn + (i - i0);
        let id = remap[k];
        if (id < 0) {
          id = pos.length / 3;
          remap[k] = id;
          const x = (i - half) * spacing;
          const z = (half - j) * spacing;
          // Encode a tiny downward skirt bias in local Y only for innermost rim vertices of outer rings
          // so the overlap strip tucks cleanly beneath LOD k-1 with zero cracks and zero z-fighting.
          const isInnerRim = holeHalf > 0 && Math.max(Math.abs(x), Math.abs(z)) <= holeHalf + 0.01;
          pos.push(x, isInnerRim ? -0.04 * spacing : 0, z);
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
        return id;
      };

      for (let j = j0; j < j1; j++) {
        for (let i = i0; i < i1; i++) {
          if (holeHalf > 0) {
            const cx = (i + 0.5 - half) * spacing;
            const cz = (half - j - 0.5) * spacing;
            if (Math.max(Math.abs(cx), Math.abs(cz)) < holeHalf) continue;
          }
          const a = getVert(i, j), b = getVert(i + 1, j), c = getVert(i, j + 1), d = getVert(i + 1, j + 1);
          // split along (c,r)->(c+1,r+1) to match Heightfield
          idx.push(a, b, d, a, d, c);
        }
      }

      if (idx.length === 0) continue;
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(new Float32Array(pos), 3));
      g.setIndex(new Uint32BufferAttribute(new Uint32Array(idx), 1));
      const lcx = (minX + maxX) * 0.5;
      const lcz = (minZ + maxZ) * 0.5;
      const hx = (maxX - minX) * 0.5;
      const hz = (maxZ - minZ) * 0.5;
      g.boundingSphere = new Sphere(new Vector3(lcx, 0, lcz), Math.hypot(hx, 300, hz));
      quads.push({ geo: g, lcx, lcz, hx, hz });
    }
  }
  return quads;
}

export interface GroundShading {
  terrain: TerrainGPU;
  dyn: SunMap;
  trail: TrailMap;
  cache?: MeadowCache;
}

/**
 * Shared sunVis for ground-level things: dynamic map near, baked ceiling everywhere. The meadow
 * takes the fixed bilinear kernel: grass shadows are a clean velvet edge, never a stipple.
 */
/** GPU mirror of Course.wallX(z) = WALL_X - at0 + a1*sin(z*k1+ph1) + a2*sin(z*k2+ph2) (0 on Descent). */
export const wallCurveUniforms = {
  u0: uniform(new Vector4(0, 0, 0, 0)).setGroup(frameGroup), // (a1, k1, ph1, a2)
  u1: uniform(new Vector4(0, 0, 0, 0)).setGroup(frameGroup), // (k2, ph2, at0, 0)
};

export const wallXNode = (z: N): N => {
  const u0 = wallCurveUniforms.u0, u1 = wallCurveUniforms.u1;
  return float(WALL_X).sub(u1.z)
    .add(u0.x.mul(sin(z.mul(u0.y).add(u0.z))))
    .add(u0.w.mul(sin(z.mul(u1.x).add(u1.y))));
};

// Broaden the shadow penumbra beyond the dynamic map. The ceiling is
// clamped at zero on open ground, so widen only towards the shaded side.
export const ceilingLight = (ceil: N, height: N, dist: N): N => {
  const soft = smoothstep(48, 185, dist).mul(1.35);
  return smoothstep(ceil.sub(0.09).sub(soft), ceil.add(0.09), height);
};

export const groundVis = (sh: GroundShading, p: N, heightAbove: N, taps: number = QUALITY.shadow.groundTaps) => {
  const ceil = sh.terrain.ceilingAt(p.xz);
  const ceilVis = ceilingLight(ceil, heightAbove, length(p.xz.sub(meadowFrame.camXZ)));
  const d = p.xz.sub(sh.dyn.center.xz);
  const far = smoothstep(sh.dyn.halfWidth * 0.62, sh.dyn.halfWidth * 0.74, max(abs(d.x), abs(d.y)));
  const vis = ceilVis.toVar();
  If(far.lessThan(0.999).and(ceilVis.greaterThan(0.001)), () => {
    const dynVis = sh.dyn.visibilitySmooth(p, taps);
    vis.assign(mix(dynVis.mul(ceilVis), ceilVis, far));
  });
  const wx = wallXNode(p.z);
  If(p.x.greaterThan(wx.add(8)), () => {
    const shade = spurShade(p.xz, wx).mul(mix(float(EMBANK.openHill), float(1), wallStands(sh, p.z, wx)));
    vis.assign(vis.mul(float(1).sub(shade)));
  });
  return vis;
};

/** 1 where the retaining wall stands at this z (the sun ceiling is several metres tall at its face), 0 on the open hill. */
export const wallStands = (sh: GroundShading, z: N, wx: N = wallXNode(z)): N => smoothstep(4, 9, sh.terrain.ceilingAt(vec2(wx.sub(0.6), z)));

const SHADE_FROM = tweak('embankEdge', EMBANK.shadeFrom);
export const spurShade = (xz: N, wx: N = wallXNode(xz.y)): N => {
  const d = xz.x.sub(wx);
  // shadows run down-sun: constant along (z - x * sunZ / sunX)
  const along = xz.y.sub(xz.x.mul(SUN_DIR[2] / SUN_DIR[0]));
  const sky = vnoise2(vec2(along.div(23), 0.5).add(vec2(8.3, 2.1)));
  // a spur is a peak of this noise: the higher the peak, the longer its shadow
  const spur = smoothstep(0.55, 0.78, vnoise2(vec2(along.div(11), 3.7)));
  const edge = float(SHADE_FROM).add(sky.sub(0.5).mul(EMBANK.wander)).sub(spur.mul(EMBANK.tongue));
  return smoothstep(edge.sub(EMBANK.feather), edge.add(EMBANK.feather), d).mul(0.97);
};

export const groundContact = (sh: GroundShading, xz: N): N => {
  const wall = float(0).toVar();
  const wx = wallXNode(xz.y);
  // exp(-10 / 1.25) = 0.00033: skip wallStands (ceilingAt texture fetch) + exp() on ~90% of the meadow
  If(xz.x.greaterThan(wx.sub(10)), () => {
    wall.assign(exp(max(wx.sub(xz.x), 0).negate().div(1.25)).mul(wallStands(sh, xz.y, wx)).mul(MEADOW.contactWall));
  });
  return float(1).sub(max(wall, riderContact(xz)));
};

type CacheMode = 'all' | 'l1' | 'hybrid' | 'none';

interface TerrainQuad {
  mesh: Mesh;
  geo: BufferGeometry;
  lcx: number;
  lcz: number;
  hx: number;
  hz: number;
}

interface TerrainLod {
  spacing: number;
  offset: ReturnType<typeof uniform>;
  mat: MeshBasicNodeMaterial;
  quads: TerrainQuad[];
  lastOx: number;
  lastOz: number;
}

export class Terrain {
  readonly group = new Group();
  private readonly hf: Heightfield;
  private lods: TerrainLod[] = [];

  constructor(sh: GroundShading) {
    this.hf = sh.terrain.hf;
    const specs: { cells: number; spacing: number; holeHalf: number; cacheMode: CacheMode }[] = [
      { cells: 224, spacing: 1, holeHalf: 0, cacheMode: 'all' },
      { cells: 192, spacing: 4, holeHalf: 100, cacheMode: 'l1' },
      { cells: 192, spacing: 16, holeHalf: 336, cacheMode: 'hybrid' },
      { cells: 160, spacing: 64, holeHalf: 1344, cacheMode: 'none' },
    ];
    this.group.matrixAutoUpdate = false;
    for (const s of specs) {
      const offset = uniform(new Vector3());
      const mat = this.makeMaterial(sh, offset, s.spacing, s.cacheMode);
      const built = buildQuadrants(s.cells, s.spacing, s.holeHalf);
      const quads: TerrainQuad[] = [];
      for (let q = 0; q < built.length; q++) {
        const b = built[q];
        const mesh = new Mesh(b.geo, mat);
        mesh.frustumCulled = true;
        mesh.matrixAutoUpdate = false;
        mesh.name = `terrain-lod${s.spacing}-q${q}`;
        this.group.add(mesh);
        quads.push({ mesh, geo: b.geo, lcx: b.lcx, lcz: b.lcz, hx: b.hx, hz: b.hz });
      }
      this.lods.push({ spacing: s.spacing, offset, mat, quads, lastOx: NaN, lastOz: NaN });
    }
  }

  private makeMaterial(sh: GroundShading, offset: N, spacing: number, cacheMode: CacheMode) {
    const m = new MeshBasicNodeMaterial();
    const T = sh.terrain;
    const cache = sh.cache;
    let wxz: N = positionLocal.xz.add(offset.xz);
    if (spacing > 1) {
      // The retaining wall is a 12.7 m step that lives inside the wall body. A coarse grid cannot
      // hold a step: it smears it into a ramp that pokes out of the wall base as dark triangles.
      // Pull grid columns spanning the step onto the meadow side of the wall face instead.
      const z = wxz.y;
      const wx = wallXNode(z);
      const curved = abs(wallCurveUniforms.u0.x).add(abs(wallCurveUniforms.u0.w)).greaterThan(0.01);
      const stepCenter = select(curved, wx.add(3.2), wx.add(1.0));
      const lift = T.heightAt(vec2(stepCenter.add(1.2), z)).sub(T.heightAt(vec2(wx.sub(0.5), z)));
      const inStep = wxz.x.greaterThan(wx.sub(0.5)).and(wxz.x.lessThan(stepCenter.add(spacing * 0.5 + 0.5))).and(lift.greaterThan(6));
      wxz = vec2(select(inStep, wx.sub(0.02), wxz.x), z);
    }
    // Single 4-texel height + normal lookup (cuts 20 loads -> 4!). Local Y carries the tiny inner-rim skirt bias.
    const hn = T.heightAndNormalAt(wxz);
    m.positionNode = vec3(wxz.x, hn.height.add(positionLocal.y), wxz.y);
    const Nt: N = varying(hn.normal, 'vTerrainN');
    const mapV: N = varying(T.mapAt(wxz), 'vCourseMap');

    const nearBodyVal = tweak('grass_nearbody', MEADOW.nearBody);
    const nb0 = tweak('grass_nb0', MEADOW.nearBodyAt[0]);
    const nb1 = tweak('grass_nb1', MEADOW.nearBodyAt[1]);
    const useCache = !!cache && cacheMode !== 'none';
    const isNearLod = spacing <= 4;

    m.colorNode = Fn(() => {
      const p = positionWorld;
      const N = normalize(Nt);
      const toCam = cameraPosition.sub(p);
      const dist = length(toCam);
      const V = toCam.div(max(dist, 0.001));
      const vis = groundVis(sh, p, float(0.15));

      // Under the 5..52 m shell canopy this surface is the undergrowth floor; beyond 38..52 m it
      // smoothly takes over as the painted canopy itself.
      const turf = smoothstep(0.04, 0.98, mapV.x);
      const cover: N = spacing === 1
        ? float(1).sub(smoothstep(SHELL_FADE_0, SHELL_FADE_1, dist)).mul(turf)
        : float(0);
      const farK = smoothstep(60, 240, dist);
      const airK = float(1).sub(smoothstep(MEADOW.paintFade[0], MEADOW.paintFade[1], dist));
      const openCov = float(1).sub(cover);

      // Fetch MeadowCache C (grain + clumpWarp) and dynamicField (tone + gust) in uniform control flow
      // so clumpFromWarp's mipmapped textureSample always runs in uniform control flow (WGSL requirement).
      const dCam = p.xz.sub(cameraPosition.xz);
      const inCache: N = cacheMode === 'hybrid'
        ? max(abs(dCam.x), abs(dCam.y)).lessThan(CACHE_L1_VALID)
        : float(useCache ? 1 : 0).greaterThan(0.5);

      let tone: N;
      let cachedGust: N = null;
      if (useCache && cacheMode !== 'hybrid') {
        const dyn: N = cacheMode === 'l1' ? cache!.sampleDynamicL1(p.xz) : cache!.sampleDynamic(p.xz);
        tone = dyn.xyz;
        cachedGust = dyn.w;
      } else if (useCache && cacheMode === 'hybrid') {
        const dynVar = vec4(0.5, 0.5, 0.5, 0).toVar();
        If(inCache, () => {
          dynVar.assign(cache!.sampleDynamicL1(p.xz));
        }).Else(() => {
          dynVar.assign(vec4(meadowTone(p.xz), float(0)));
        });
        tone = dynVar.xyz;
        cachedGust = dynVar.w;
      } else {
        tone = meadowTone(p.xz);
      }

      let clump: N;
      let cacheC: N = null;
      const grain = float(0).toVar();
      if (useCache && cacheMode !== 'hybrid') {
        cacheC = cacheMode === 'l1' ? cache!.sampleC1(p.xz) : cache!.sampleC(p.xz);
        clump = clumpFromWarp(p.xz, cacheC.zw).toVar();
        If(openCov.greaterThan(0.001), () => {
          grain.assign(swardGrainFromParts(cacheC.x, cacheC.y, dist.mul(meadowFrame.pxAngle)));
        });
      } else if (useCache && cacheMode === 'hybrid') {
        const cWarp = vec2(0.5, 0.5).toVar();
        const cGrain = vec2(0.5, 0.5).toVar();
        If(inCache, () => {
          const c1 = cache!.sampleC1(p.xz);
          cWarp.assign(c1.zw);
          cGrain.assign(c1.xy);
        }).Else(() => {
          cWarp.assign(clumpWarpRaw(p.xz));
        });
        clump = clumpFromWarp(p.xz, cWarp).toVar();
        If(openCov.greaterThan(0.001).and(dist.lessThan(850)), () => {
          If(inCache, () => {
            grain.assign(swardGrainFromParts(cGrain.x, cGrain.y, dist.mul(meadowFrame.pxAngle)));
          }).Else(() => {
            grain.assign(swardGrain(p.xz, dist.mul(meadowFrame.pxAngle)));
          });
        });
      } else {
        clump = clumpAt(p.xz).toVar();
        // LOD 3 is >1280 m where px > 1.2 m and swardGrain is identically 0; skip grain on LOD 3.
        if (spacing < 64) {
          If(openCov.greaterThan(0.001), () => {
            grain.assign(swardGrain(p.xz, dist.mul(meadowFrame.pxAngle)));
          });
        }
      }

      const fl = fieldLight(N, p.xz);
      const sk = skim(abs(dot(V, N)));
      const driftRaw = float(0).toVar();
      const cacheAVal = vec4(0, 0, 0, 0).toVar();
      const hasCacheA = float(0).toVar();
      const c = vec3(0, 0, 0).toVar();

      If(vis.greaterThan(0.001), () => {
        const paint = canopyColor(tone, V, N, farK).mul(domeLight(clump, airK.mul(0.9))).toVar();
        If(airK.greaterThan(0.001), () => {
          let gustVal: N;
          if (useCache && cacheMode !== 'hybrid') {
            gustVal = cachedGust;
          } else if (useCache && cacheMode === 'hybrid') {
            const gVar = float(0).toVar();
            If(inCache, () => {
              gVar.assign(cachedGust);
            }).Else(() => {
              gVar.assign(windBand(p.xz));
            });
            gustVal = gVar;
          } else {
            gustVal = windBand(p.xz);
          }
          paint.assign(paint.add(col(MEADOW.gust).mul(MEADOW.gustGain).mul(gustVal).mul(max(grazeOf(V, N), farK.mul(0.6))).mul(airK)));
        });
        if (spacing <= 4) {
          If(dist.lessThan(220), () => {
            const along = dot(p.xz, WIND_DIR), across = dot(p.xz, vec2(WIND_DIR.y.negate(), WIND_DIR.x));
            const warp = vnoise2(p.xz.div(9).add(vec2(2.2, 5.1))).sub(0.5).mul(6);
            const comb = vnoise2(vec2(across.add(warp).mul(2.9), along.mul(0.75))).mul(0.6).add(vnoise2(vec2(across.mul(0.9), along.mul(0.28)).add(31.7)).mul(0.4)).sub(0.5);
            const fineK = float(1).sub(smoothstep(90, 220, dist));
            paint.assign(paint.mul(float(1).add(saturate(comb.mul(2.2)).mul(0.12).mul(fineK)).sub(saturate(comb.mul(-2.2)).mul(0.1).mul(fineK))));
          });
        }
        If(openCov.greaterThan(0.001), () => {
          paint.assign(paint.mul(float(1).add(grain.mul(MEADOW.grainAmt).mul(openCov))));
        });
        c.assign(farGold(mix(paint, groundDiffuse(tone), cover.mul(0.92)).mul(fl), dist, sk));

        const fetchCacheAB = () => {
          const cA: N = cacheMode === 'all' ? cache!.sampleA(p.xz) : cache!.sampleA1(p.xz);
          const cB: N = cacheMode === 'all' ? cache!.sampleB(p.xz) : cache!.sampleB1(p.xz);
          cacheAVal.assign(cA);
          hasCacheA.assign(1);
          If(dist.greaterThan(MEADOW.farMassAt[0]), () => {
            c.assign(c.mul(mix(vec3(1, 1, 1), vec3(...MEADOW.farMassTint), farMassFactorFromRaw(cA.w, dist))));
          });
          If(openCov.greaterThan(0.001), () => {
            If(airK.greaterThan(0.001), () => {
              c.assign(mix(c, col(MEADOW.farStroke).mul(fl), cB.x.mul(airK).mul(openCov).mul(MEADOW.farStrokeAmt)));
              c.assign(mix(c, col(MEADOW.patch).mul(fl), cB.z.mul(airK).mul(openCov).mul(MEADOW.patchAmt)));
            });
            If(dist.greaterThan(MEADOW.farBloomAt[0]), () => {
              c.assign(mix(c, col(MEADOW.farBloom).mul(fl), farBloomFromBase(cB.y, dist).mul(openCov).mul(MEADOW.farBloomAmt)));
            });
            if (isNearLod) {
              // Match GrassShells' nearBodyTint + nearMottle across the 38..110 m handoff (becomes 1.0 past 110 m)
              If(dist.lessThan(MEADOW.mottleFar[1]), () => {
                const nearBodyBase = mix(
                  vec3(...MEADOW.nearBodyTint).mul(mix(float(MEADOW.nearBodyClose), float(nearBodyVal), smoothstep(MEADOW.nearBodyCloseAt[0], MEADOW.nearBodyCloseAt[1], dist))),
                  vec3(1, 1, 1),
                  smoothstep(nb0, nb1, dist),
                ).mul(nearMottleFromRaw(cB.w, dist));
                c.assign(c.mul(mix(vec3(1, 1, 1), nearBodyBase, openCov)));
              });
            }
          });
        };

        const runAnalyticAB = () => {
          If(dist.greaterThan(MEADOW.farMassAt[0]), () => {
            c.assign(c.mul(farMass(p.xz, dist)));
          });
          const needDrift = openCov.greaterThan(0.001).or(dist.greaterThan(36));
          If(needDrift, () => {
            driftRaw.assign(flowerDrift(p.xz));
          });
          If(openCov.greaterThan(0.001), () => {
            If(airK.greaterThan(0.001), () => {
              c.assign(mix(c, col(MEADOW.farStroke).mul(fl), farStroke(p.xz).mul(airK).mul(openCov).mul(MEADOW.farStrokeAmt)));
            });
            If(dist.greaterThan(MEADOW.farBloomAt[0]), () => {
              c.assign(mix(c, col(MEADOW.farBloom).mul(fl), farBloom(p.xz, driftRaw, dist).mul(openCov).mul(MEADOW.farBloomAmt)));
            });
            If(airK.greaterThan(0.001), () => {
              const pp = palePatch(p.xz, driftRaw).mul(airK).mul(openCov);
              c.assign(mix(c, col(MEADOW.patch).mul(fl), pp.mul(MEADOW.patchAmt)));
            });
            if (isNearLod) {
              If(dist.lessThan(MEADOW.mottleFar[1]), () => {
                const nearBodyBase = mix(
                  vec3(...MEADOW.nearBodyTint).mul(mix(float(MEADOW.nearBodyClose), float(nearBodyVal), smoothstep(MEADOW.nearBodyCloseAt[0], MEADOW.nearBodyCloseAt[1], dist))),
                  vec3(1, 1, 1),
                  smoothstep(nb0, nb1, dist),
                ).mul(nearMottle(p.xz, dist));
                c.assign(c.mul(mix(vec3(1, 1, 1), nearBodyBase, openCov)));
              });
            }
          });
        };

        if (useCache && cacheMode !== 'hybrid') {
          fetchCacheAB();
          If(dist.greaterThan(36), () => {
            driftRaw.assign((cacheMode === 'all' ? cache!.sampleD(p.xz) : cache!.sampleDL1(p.xz)).x);
          });
        } else if (useCache && cacheMode === 'hybrid') {
          If(inCache, () => {
            fetchCacheAB();
            driftRaw.assign(cache!.sampleDL1(p.xz).x);
          }).Else(() => {
            runAnalyticAB();
          });
        } else {
          runAnalyticAB();
        }

        // tyre furrow and landing disc: only possible inside the 64 m trail window (LOD 0 only)
        if (spacing === 1) {
          const td = p.xz.sub(sh.trail.u.center);
          If(max(abs(td.x), abs(td.y)).lessThan(TRAIL_SIZE * 0.5 - 1.0), () => {
            const tr = sh.trail.sample(p.xz);
            c.assign(mix(c, col(MEADOW.trail), saturate(tr.trench.mul(0.96).add(tr.landed.mul(0.45)))));
          });
        }
      });

      const ndl = dot(N, sunDirNode);
      const shade = vec3(0, 0, 0).toVar();
      If(vis.lessThan(0.999), () => {
        const shBase = fieldShadow(float(0.25)).toVar();
        If(openCov.greaterThan(0.001), () => {
          shBase.assign(mix(shBase, shadeCanopy(tone, clump, fl, grain), openCov));
        });
        shade.assign(shBase);
      });
      const grassCol = mix(shade, c, vis).mul(groundContact(sh, p.xz)).toVar();

      // Wildflower drifts & warm patch glow on painted canopy past GrassShells (> 36 m)
      If(dist.greaterThan(36).and(vis.greaterThan(0.001)), () => {
        const drift = driftRaw.mul(smoothstep(SHELL_FADE_0, SHELL_FADE_1 + 20, dist)).mul(airK.mul(0.7).add(0.3)).mul(mapV.x);
        const dpv = vec2(0, 0).toVar();
        const rawHeart = float(0).toVar();
        const bloomVal = float(0).toVar();
        if (useCache) {
          If(hasCacheA.greaterThan(0.5), () => {
            const res = driftPatchFromCache(cacheAVal.x, cacheAVal.y, drift, dist, sk);
            dpv.assign(res.patch);
            rawHeart.assign(res.rawHeart);
            bloomVal.assign(bloomInFromRaw(cacheAVal.z, mix(float(MEADOW.flowerScatter), float(MEADOW.flowerDrift), driftRaw).mul(0.86)));
          }).Else(() => {
            const res = driftPatchWithHeart(p.xz, drift, dist, sk);
            dpv.assign(res.patch);
            rawHeart.assign(res.rawHeart);
            bloomVal.assign(bloomIn(p.xz, mix(float(MEADOW.flowerScatter), float(MEADOW.flowerDrift), driftRaw).mul(0.86)));
          });
        } else {
          const res = driftPatchWithHeart(p.xz, drift, dist, sk);
          dpv.assign(res.patch);
          rawHeart.assign(res.rawHeart);
        }
        if (isNearLod) {
          // Carry GrassShells' flowering-patch warmth across the 38..110 m mid-field seamlessly
          const midK = openCov.mul(float(1).sub(smoothstep(90, 180, dist))).mul(turf);
          If(midK.greaterThan(0.001), () => {
            const patchK = max(
              max(rawHeart, smoothstep(MEADOW.patchLitDrift[0], MEADOW.patchLitDrift[1], driftRaw).mul(MEADOW.patchLitRound)),
              bloomVal.mul(MEADOW.bloomLit),
            ).mul(MEADOW.heartGlow).mul(0.75).mul(midK);
            grassCol.assign(grassCol.mul(mix(vec3(1, 1, 1), vec3(...MEADOW.patchLift), patchK)));
          });
        }
        grassCol.assign(mix(grassCol, driftColor(dist, sk, dpv.y).mul(fl), dpv.x.mul(vis)));
      });

      // R below one marks worn turf, ground under a deck or the hidden
      // step up to the wall walk. Keep the latter dark inside embrasures.
      If(mapV.x.lessThan(0.998).and(mapV.w.lessThan(0.99)), () => {
        const level = float(1).sub(turf);
        const soil = detailNoise(p.xz.mul(vec2(1.05, 0.54)));
        const grit = detailNoise(vec2(p.x.mul(12).sub(p.z.mul(7)), p.z.mul(11).add(p.x.mul(6))));
        const scratch = detailNoise(p.xz.mul(vec2(6.3, 1.81)).add(soil.mul(2)));
        const tiny = float(1).sub(smoothstep(9, 44, dist));
        const wear = soil.mul(0.4).add(scratch.mul(0.35)).add(grit.mul(0.25));
        const chips = smoothstep(0.65, 0.89, grit).sub(smoothstep(0.7, 0.9, float(1).sub(grit)).mul(0.73));
        const mottling = saturate(wear.add(chips.mul(0.46).mul(tiny)));
        const path = MEADOW.runIn;
        const bed = mix(mix(col(path.shade[0]), col(path.shade[1]), mottling),
          mix(col(path.light[0]), col(path.light[1]), mottling), vis);
        const recess = smoothstep(-0.15, 0.86, p.x.sub(wallXNode(p.z))).mul(level);
        const exposed = smoothstep(0.26, 0.94, level.add(wear.sub(0.5).mul(0.48)));
        grassCol.assign(mix(mix(grassCol, bed, exposed), col(path.recess), recess));
      });

      // stone causeway: the Citadel's limestone ramp (keep fwidth-based stepAA in uniform flow, branch skyColor+aerial on stone > 0.001)
      const stone = mapV.w;
      const stoneLit = stepAA(float(0.3), ndl).mul(vis);
      const stoneHalf = stepAA(float(0.02), ndl).mul(vis).mul(0.4);
      const viewDir = V.negate();
      const outCol = grassCol.toVar();
      If(dist.greaterThan(AERIAL.hazeNear), () => {
        outCol.assign(mix(farMeadowColor(viewDir), outCol, hazeTransmit(p)));
        If(aerialUniforms.endlessMist.greaterThan(0.5).and(dist.greaterThan(250)), () => {
          const vt = smoothstep(float(250), float(565), dist);
          outCol.assign(mix(outCol, hazeColor(viewDir), vt.mul(vt)));
        });
      });
      If(stone.greaterThan(0.001), () => {
        const sky = skyColorClamped(viewDir, 2, 35);
        const stoneShade = mix(col(CITADEL.shadowCore), sky, 0.6);
        const stoneCol = mix(mix(stoneShade, col(CITADEL.limestoneHalf), stoneHalf), col(MEADOW.pathStone), stoneLit);
        const stoneFar = applyWorldAerial(stoneCol, p, float(1).sub(vis).mul(0.6));
        outCol.assign(mix(outCol, stoneFar, stone));
      });
      return outCol;
    })();
    if (QUALITY.useMrt) {
      m.mrtNode = mrt({ mask: vec4(1, 0, 0, 1) });
    }
    return m;
  }

  update(cam: Vector3) {
    const hf = this.hf;
    for (const l of this.lods) {
      const s = l.spacing * 2;
      const ox = Math.round(cam.x / s) * s;
      const oz = Math.round(cam.z / s) * s;
      if (ox === l.lastOx && oz === l.lastOz) continue;
      l.lastOx = ox;
      l.lastOz = oz;
      (l.offset.value as Vector3).set(ox, 0, oz);
      const yPad = Math.max(40, l.spacing * 2);
      for (const q of l.quads) {
        const wx = ox + q.lcx;
        const wz = oz + q.lcz;
        let yMin = Infinity, yMax = -Infinity;
        for (let sj = -1; sj <= 1; sj++) {
          for (let si = -1; si <= 1; si++) {
            const y = hf.heightAt(wx + si * q.hx, wz + sj * q.hz);
            if (y < yMin) yMin = y;
            if (y > yMax) yMax = y;
          }
        }
        const cy = (yMin + yMax) * 0.5;
        const hy = (yMax - yMin) * 0.5 + yPad;
        const bs = q.geo.boundingSphere!;
        bs.center.set(wx, cy, wz);
        bs.radius = Math.hypot(q.hx + l.spacing, hy, q.hz + l.spacing);
      }
    }
  }

  dispose() {
    for (const l of this.lods) {
      for (const q of l.quads) q.geo.dispose();
      l.mat.dispose();
    }
  }
}
