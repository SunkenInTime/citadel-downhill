// Terrain surface: three camera-snapped grids displaced on the GPU from the world height array.
// The near grid matches the sim's triangulation exactly. Carries the sward between tufts and beyond the last skyline blades.
import { BufferGeometry, Float32BufferAttribute, Uint32BufferAttribute, Mesh, MeshBasicNodeMaterial, Group, Vector3, Vector4 } from 'three/webgpu';
import {
  Fn, uniform, positionLocal, positionWorld, cameraPosition, vec2, vec3, vec4, float, normalize, varying, mix, max, abs, smoothstep, Discard, If,
  mrt, saturate, dot, select, length, floor, step, exp, sin,
} from 'three/tsl';
import { MEADOW, CITADEL, SUN_DIR, EMBANK, AERIAL } from '../../config/look';
import { QUALITY } from '../../config/quality';
import { col } from '../tsl/palette';
import type { TerrainGPU } from '../tsl/terrainSample';
import { type SunMap, sunDirNode } from '../tsl/sunVisibility';
import {
  fieldShadow, shadeCanopy, meadowTone, groundDiffuse, canopyColor, fieldLight, bladeCover, WIND_DIR, riderContact, clumpAt, domeLight, windBand, flowerDrift, grazeOf, farGold, palePatch, driftPatch, driftColor, skim, farStroke, farMass, farBloom, swardGrain, meadowFrame,
} from '../tsl/wind';
import { applyWorldAerial, hazeTransmit, hazeColor, aerialUniforms } from '../tsl/aerial';
import { skyColorClamped, farMeadowColor } from '../tsl/skyColor';
import { stepAA } from '../tsl/ramp';
import { vnoise2, hash21, detailNoise } from '../tsl/noise';
import { WALL_X } from '../../world/types';
import { tweak } from '../../debug/tweak';
import { TRAIL_SIZE, type TrailMap } from './TrailMap';
import type { MeadowCache } from './MeadowCache';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

function gridGeometry(cells: number, spacing: number) {
  const n = cells + 1;
  const pos = new Float32Array(n * n * 3);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = (j * n + i) * 3;
      pos[k] = (i - cells / 2) * spacing;
      pos[k + 1] = 0;
      pos[k + 2] = (cells / 2 - j) * spacing; // row j runs toward -Z
    }
  const idx = new Uint32Array(cells * cells * 6);
  let o = 0;
  for (let j = 0; j < cells; j++)
    for (let i = 0; i < cells; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      // split along (c,r)->(c+1,r+1) to match Heightfield
      idx[o++] = a; idx[o++] = b; idx[o++] = d;
      idx[o++] = a; idx[o++] = d; idx[o++] = c;
    }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(new Uint32BufferAttribute(idx, 1));
  return g;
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
  u0: uniform(new Vector4(0, 0, 0, 0)), // (a1, k1, ph1, a2)
  u1: uniform(new Vector4(0, 0, 0, 0)), // (k2, ph2, at0, 0)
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


export class Terrain {
  readonly group = new Group();
  private lods: { mesh: Mesh; spacing: number; offset: ReturnType<typeof uniform> }[] = [];

  constructor(sh: GroundShading) {
    const specs = [
      { cells: 224, spacing: 1, inner: 0 },
      { cells: 192, spacing: 4, inner: 224 / 2 - 2 },
      { cells: 192, spacing: 16, inner: (192 * 4) / 2 - 8 },
      { cells: 160, spacing: 64, inner: (192 * 16) / 2 - 32 },
    ];
    let prevOffset: N = null;
    this.group.matrixAutoUpdate = false;
    for (const s of specs) {
      const offset = uniform(new Vector3());
      const geo = gridGeometry(s.cells, s.spacing);
      const mat = this.makeMaterial(sh, offset, s.inner, prevOffset, s.spacing);
      const mesh = new Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.name = `terrain-lod${s.spacing}`;
      this.group.add(mesh);
      this.lods.push({ mesh, spacing: s.spacing, offset });
      prevOffset = offset;
    }
  }

  private makeMaterial(sh: GroundShading, offset: N, inner: number, innerOffset: N, spacing: number) {
    const m = new MeshBasicNodeMaterial();
    const T = sh.terrain;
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
    const h = T.heightAt(wxz);
    m.positionNode = vec3(wxz.x, h, wxz.y);
    const Nt: N = varying(T.normalAt(wxz), 'vTerrainN');
    const mapV: N = varying(T.mapAt(wxz), 'vCourseMap');
    m.colorNode = Fn(() => {
      const p = positionWorld;
      if (inner > 0) {
        const d = p.xz.sub(innerOffset.xz);
        If(max(abs(d.x), abs(d.y)).lessThan(inner), () => { Discard(); });
      }
      const N = normalize(Nt);
      const toCam = cameraPosition.sub(p);
      const dist = length(toCam);
      const V = toCam.div(max(dist, 0.001));
      const vis = groundVis(sh, p, float(0.15));
      const tone = meadowTone(p.xz);
      // Under the shell canopy this surface is its floor: forest-emerald dark, all but hidden.
      // Past the shells it is the canopy itself, as paint, lit by the same stands and swells.
      // A cropped approach and the bank at a wall see sky between the
      // short stems. Only darken the undergrowth where a canopy exists.
      const turf = smoothstep(0.04, 0.98, mapV.x);
      const cover = bladeCover(p.xz).mul(turf);
      const farK = smoothstep(60, 240, dist);
      // the painted canopy keeps the sward's grain: wind-combed strokes of tip light, and the dark
      // between stands at the same 1 m and 3 m scales the blades clump at. Each scale fades out
      // before it would drop under a pixel.
      const airK = float(1).sub(smoothstep(MEADOW.paintFade[0], MEADOW.paintFade[1], dist));
      const clump = clumpAt(p.xz).toVar();
      const openCov = float(1).sub(cover);
      const grain = float(0).toVar();
      If(openCov.greaterThan(0.001), () => {
        grain.assign(swardGrain(p.xz, dist.mul(meadowFrame.pxAngle)));
      });
      const fl = fieldLight(N, p.xz);
      const sk = skim(abs(dot(V, N)));
      const driftRaw = float(0).toVar();
      const c = vec3(0, 0, 0).toVar();
      If(vis.greaterThan(0.001), () => {
        const paint = canopyColor(tone, V, N, farK).mul(domeLight(clump, airK.mul(0.9))).toVar();
        If(airK.greaterThan(0.001), () => {
          paint.assign(paint.add(col(MEADOW.gust).mul(MEADOW.gustGain).mul(windBand(p.xz)).mul(max(grazeOf(V, N), farK.mul(0.6))).mul(airK)));
        });
        If(dist.lessThan(220), () => {
          const along = dot(p.xz, WIND_DIR), across = dot(p.xz, vec2(WIND_DIR.y.negate(), WIND_DIR.x));
          const warp = vnoise2(p.xz.div(9).add(vec2(2.2, 5.1))).sub(0.5).mul(6);
          const comb = vnoise2(vec2(across.add(warp).mul(2.9), along.mul(0.75))).mul(0.6).add(vnoise2(vec2(across.mul(0.9), along.mul(0.28)).add(31.7)).mul(0.4)).sub(0.5);
          const fineK = float(1).sub(smoothstep(90, 220, dist));
          paint.assign(paint.mul(float(1).add(saturate(comb.mul(2.2)).mul(0.12).mul(fineK)).sub(saturate(comb.mul(-2.2)).mul(0.1).mul(fineK))));
        });
        If(openCov.greaterThan(0.001), () => {
          paint.assign(paint.mul(float(1).add(grain.mul(MEADOW.grainAmt).mul(openCov))));
        });
        c.assign(farGold(mix(paint, groundDiffuse(tone), cover.mul(0.92)).mul(fl), dist, sk));
        If(dist.greaterThan(MEADOW.farMassAt[0]), () => {
          c.assign(c.mul(farMass(p.xz, dist)));
        });
        const needDrift = openCov.greaterThan(0.001).or(dist.greaterThan(40));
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
        });
        // tyre furrow and landing disc: only sampled inside the 64 m trail window
        const td = p.xz.sub(sh.trail.u.center);
        If(max(abs(td.x), abs(td.y)).lessThan(TRAIL_SIZE * 0.5 - 1.0), () => {
          const tr = sh.trail.sample(p.xz);
          c.assign(mix(c, col(MEADOW.trail), saturate(tr.trench.mul(0.96).add(tr.landed.mul(0.45)))));
        });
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
      // distant wildflower drifts: a soft cream bloom over the tips where the heads are too small to draw
      If(dist.greaterThan(40).and(vis.greaterThan(0.001)), () => {
        const drift = driftRaw.mul(smoothstep(40, 90, dist)).mul(airK.mul(0.7).add(0.3)).mul(mapV.x);
        const dpv: N = driftPatch(p.xz, drift, dist, sk);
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
      m.mrtNode = mrt({ gbuf: vec4(positionWorld.sub(cameraPosition), 1), nrm: vec4((normalize(Nt) as N).mul(0.5).add(0.5), 1) });
    }
    return m;
  }

  update(cam: Vector3) {
    for (const l of this.lods) {
      const s = l.spacing * 2;
      (l.offset.value as Vector3).set(Math.round(cam.x / s) * s, 0, Math.round(cam.z / s) * s);
    }
  }

  dispose() {
    for (const l of this.lods) {
      l.mesh.geometry.dispose();
      (l.mesh.material as MeshBasicNodeMaterial).dispose();
    }
  }
}

