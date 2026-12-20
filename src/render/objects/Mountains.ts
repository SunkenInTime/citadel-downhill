// The western alpine range: real hydraulically eroded 3D geometry (alpine_range.glb) standing on the
// valley floor 2 km west of the route, replacing the painted sky-shader ridges. One draw call: the
// same 50k-triangle massif several times, the second mirrored and swung across the head of the
// valley so the range still closes the horizon from the last zone of the Descent.
//
// The baked 2K rock-and-neve maps are ~2.3 m a texel across the massif and mip into mush at 2-4 km,
// so everything that has to stay sharp is resolution independent:
//   - relief: strata ledges and an erosion fbm in the massif's own frame, bump-mapped through the
//     screen-space surface gradient, each octave faded out as it drops under a few pixels;
//   - snow: a continuous snow field (baked mask, painted albedo, height, slope, three octaves of
//     edge noise) cut with a pixel-wide anti-aliased step, so every snowfield and couloir has a hard
//     painted edge at any distance;
//   - light: a narrow terminator, so a face is one sunlit plane or one cobalt shadow plane;
//   - air: lilac mist pooled low in the troughs and thickening tier by tier, while the crests and
//     sunlit snow of the front massif stay clear (frames 11 and 14).
import { BufferAttribute, BufferGeometry, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshBasicNodeMaterial, FrontSide, type Material, type Texture } from 'three/webgpu';
import {
  Fn, attribute, normalWorld, positionLocal, positionWorld, positionGeometry, normalGeometry, cameraPosition, normalize, saturate, mix, float, dot, max,
  smoothstep, pow, exp, texture, uv, dFdx, dFdy, fwidth, cross, inverseSqrt, varying, length, vec3, vec2, select, abs, sign, fract, If,
} from 'three/tsl';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import { vnoise2 } from '../tsl/noise';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { SUN_COLOR } from '../../config/look';
import { ALPINE } from '../../config/horizonLook';
import { col } from '../tsl/palette';
import { sunDirNode } from '../tsl/sunVisibility';
import { skyColor } from '../tsl/skyColor';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

const LUMA = vec3(0.2126, 0.7152, 0.0722);

/** 0 when a feature of wavelength `len` (m) spans under `fadePx` pixels, 1 from twice that. */
const keep = (len: number, fp: N): N => saturate(float(len).div(fp).sub(ALPINE.fadePx).div(ALPINE.fadePx));

/**
 * Relief height (m) and snow-edge noise (-0.5..0.5) on one face plane: `u` runs along the strike,
 * `v` is height. Gullies are stretched down the fall line; strata are tilted ledges.
 */
function facePlane(u: N, v: N, fp: N, seed: number): [N, N] {
  const S = ALPINE.strataLen, R = ALPINE.reliefLen;
  const h = float(0).toVar();
  // strata: soft ledges tilted 35% across the face and broken by the warp, so they never run level
  const kS = keep(S * 1.5, fp);
  If(kS.greaterThan(0.001), () => {
    const warp = vnoise2(vec2(u.div(R * 0.9), v.div(R * 0.6)).add(seed)).sub(0.5).mul(2.6)
      .add(vnoise2(vec2(u.div(S * 2.3), v.div(S * 1.1)).add(seed + 3.3)).sub(0.5).mul(0.9));
    const s = fract(v.add(u.mul(0.35)).div(S).add(warp));
    const ledge = smoothstep(0.0, 0.75, s).sub(smoothstep(0.8, 1.0, s)).mul(S * 0.04).mul(kS);
    h.addAssign(ledge);
  });
  // erosion: four octaves of fall-line streaks, guarded when subpixel
  let amp = R * 0.11, len = R;
  for (let o = 0; o < 4; o++) {
    const k = keep(len, fp);
    If(k.greaterThan(0.001), () => {
      const n = vnoise2(vec2(u.div(len), v.div(len * 2.4)).add(seed + o * 7.3));
      h.addAssign(n.sub(0.5).mul(amp).mul(k));
    });
    amp *= 0.5; len /= 2.15;
  }
  // snow edge noise: ragged ribs, faded & guarded the same way so a far snowline is still clean
  const [a, b, c] = ALPINE.snowNoise;
  const e = float(0).toVar();
  const kA = keep(a, fp);
  If(kA.greaterThan(0.001), () => {
    e.addAssign(vnoise2(vec2(u.div(a), v.div(a * 2.4)).add(seed + 40)).sub(0.5).mul(kA));
  });
  const kB = keep(b, fp);
  If(kB.greaterThan(0.001), () => {
    e.addAssign(vnoise2(vec2(u.div(b), v.div(b * 3.2)).add(seed + 51)).sub(0.5).mul(0.3).mul(kB));
  });
  const kC = keep(c, fp);
  If(kC.greaterThan(0.001), () => {
    e.addAssign(vnoise2(vec2(u.div(c), v.div(c * 3.4)).add(seed + 63)).sub(0.5).mul(0.14).mul(kC));
  });
  return [h, e];
}

function alpineMaterial(map: Texture | null, normalMap: Texture | null, normalScale: number) {
  const m = new MeshBasicNodeMaterial();
  m.name = 'Alpine_Mountain';
  m.side = FrontSide;
  /** Height above the range foot in the massif's own frame: the haze is laid in from this. */
  // Fold each copy along its own ridge line. Anchor the low foothills
  // and let the high rock break into horns and long asymmetric shoulders.
  const idx = attribute('alpineIdx', 'float');
  const phase = idx.mul(37.21);
  const strike = positionGeometry.z.add(positionGeometry.x.mul(0.31));
  const rock = vec2(strike, positionGeometry.x);
  const uplift = vnoise2(rock.div(vec2(760, 1060)).add(phase));
  const bend = vnoise2(rock.div(vec2(213, 524)).add(phase).add(31.76));
  const fold = abs(fract(strike.div(1080).add(bend.mul(0.21)).add(phase)).sub(0.42));
  const peak = float(1).sub(smoothstep(0.01, 0.43, fold));
  const gully = vnoise2(rock.div(vec2(83, 164)).sub(phase));
  const weight = smoothstep(108, 510, positionGeometry.y);
  const offset = uplift.mul(222).add(peak.mul(252)).add(bend.mul(78)).add(gully.mul(48)).sub(204).mul(weight);
  m.positionNode = positionLocal.add(vec3(0, offset, 0));
  const vH: N = varying(positionGeometry.y.add(offset.mul(0.62)), 'vAlpineY');
  /** Which massif this is: 0 near, 1 its mirrored far end, 2.. the ranges standing behind. */
  const vInst: N = varying(idx, 'vAlpineInst');
  const vLocal: N = varying(positionGeometry.xz, 'vAlpineXZ');
  const vNl: N = varying(normalGeometry, 'vAlpineN');
  m.colorNode = Fn(() => {
    const color = attribute('color', 'vec4');
    const cav = smoothstep(0.2, 0.9, color.x);
    const tier = color.z;
    // no faceDirection: the second massif is a mirrored instance (reversed winding, correct normals)
    const st = uv();
    const dpx = dFdx(positionWorld), dpy = dFdy(positionWorld);
    // Geometric facets follow the displaced silhouette. Correct the sign
    // from the viewing ray, including on the two mirrored massifs.
    const facetN = normalize(cross(dpx, dpy));
    const outward = facetN.mul(sign(dot(facetN, cameraPosition.sub(positionWorld))));
    const Ng = normalize(mix(normalize(normalWorld), outward, 0.76));
    let Nn: N = Ng;
    if (normalMap) {
      const n = texture(normalMap, st).xyz.mul(2).sub(1);
      const dux = dFdx(st), duy = dFdy(st);
      const dp2perp = cross(dpy, Ng), dp1perp = cross(Ng, dpx);
      const T = dp2perp.mul(dux.x).add(dp1perp.mul(duy.x));
      const B = dp2perp.mul(dux.y).add(dp1perp.mul(duy.y));
      const inv = inverseSqrt(max(max(dot(T, T), dot(B, B)), float(1e-12)));
      Nn = normalize(T.mul(n.x.mul(normalScale).mul(inv)).add(B.mul(n.y.mul(normalScale).mul(inv))).add(Ng.mul(max(n.z, 0.2))));
    }

    // ---- procedural relief, in the massif's own metres (never swims when the range is re-seated) ----
    // ---- depth: which massif and tier this is, and how far ----
    const toP = positionWorld.sub(cameraPosition);
    const dist = length(toP);
    const far = float(1).sub(exp(dist.negate().div(ALPINE.hazeDist)));
    const low = exp(max(vH, 0).negate().div(ALPINE.hazeH));
    const tierAir = select(tier.lessThan(0.25), float(ALPINE.tierAir[0]), select(tier.lessThan(0.75), float(ALPINE.tierAir[1]), float(ALPINE.tierAir[2])));
    const B = ALPINE.back;
    const behind = select(vInst.lessThan(0.5), float(ALPINE.nearAir), select(vInst.lessThan(1.5), float(ALPINE.farEndAir), select(vInst.lessThan(2.5), float(B[0].air), select(vInst.lessThan(3.5), float(B[1].air), float(B[2].air)))));
    const recede = saturate(behind.add(tierAir.mul(0.4)).add(far.mul(0.08)));
    // every massif is the same mesh: shift its noise phase so no two carry the same snow
    const instShift: N = vInst.mul(977.3);
    const pL: N = vec3(vLocal.x, vH, vLocal.y);
    const fp: N = max(length(fwidth(pL)), 0.05); // metres per pixel here
    const nl: N = normalize(vNl);
    const wx = abs(nl.x), wz = abs(nl.z);
    const wSum = max(wx.add(wz), 1e-3);
    const [hA, eA] = facePlane(vLocal.y.add(instShift), vH, fp, 1.7); // faces looking along local x
    const [hB, eB] = facePlane(vLocal.x.sub(instShift), vH, fp, 9.1); // faces looking along local z
    const smooth = smoothstep(0.35, 0.8, color.y);
    const h: N = hA.mul(wx).add(hB.mul(wz)).div(wSum).mul(ALPINE.relief).mul(float(1).sub(smooth.mul(0.85)));
    const edge: N = eA.mul(wx).add(eB.mul(wz)).div(wSum);
    // surface-gradient bump (Mikkelsen): crisp chiselled facets wherever the octaves survive
    const r1 = cross(dpy, Nn), r2 = cross(Nn, dpx);
    const det = dot(dpx, r1);
    const grad = r1.mul(dFdx(h)).add(r2.mul(dFdy(h))).mul(sign(det));
    Nn = normalize(Nn.mul(abs(det)).sub(grad));

    const alb: N = map ? texture(map, st).rgb : col(ALPINE.rockLit);
    const albLum = dot(alb, LUMA);
    // The range faces the valley sun almost squarely. Raking light from
    // the same side of the sky separates the ribs from their lee slopes.
    const key = normalize(sunDirNode.mul(vec3(0.39, 0.91, 1.88)));
    const ndl = dot(Nn, key);
    const hN = saturate(vH.div(590));

    // ---- snow: one continuous field, cut with a pixel-wide step ----
    const albSoft = map ? dot((texture(map, st) as N).bias(2.5).rgb, LUMA) : albLum;
    const baked = max(smoothstep(0.25, 0.75, color.y), smoothstep(0.5, 0.82, albSoft));
    // snow load: whole faces differ, one carries a broad apron, the next is mostly bare rock
    const loadP: N = vec2(vLocal.x.add(instShift), vLocal.y.sub(instShift.mul(0.6))).div(ALPINE.snowLoadLen);
    const load = vnoise2(loadP.add(vec2(5.3, 1.9))).mul(0.7).add(vnoise2(loadP.mul(2.3).add(vec2(17.1, 3.3))).mul(0.3));
    // couloirs: above the snowline snow lies in the gullies (low cavity) and streams down the fall line
    const fall = vnoise2(vec2(vLocal.x.add(vLocal.y.mul(0.6)).add(instShift).mul(0.021), vH.mul(0.0035)).add(vec2(3.1, 7.7))).mul(0.6)
      .add(vnoise2(vec2(vLocal.x.sub(vLocal.y).mul(0.058), vH.mul(0.009)).add(vec2(11.9, 1.3))).mul(0.4));
    const line = smoothstep(0.3, 0.6, hN.add(fall.sub(0.5).mul(0.3)));
    const gully = smoothstep(0.48, 0.66, fall.add(float(1).sub(cav).mul(0.18))).mul(line);
    // ledges and gentler slopes hold snow, sheer walls shed it
    const flat = smoothstep(0.25, 0.75, Ng.y);
    const shoulder = smoothstep(0.49, 0.91, hN);
    const ledgeSnow = smoothstep(0.12, 0.74, Nn.y.add(edge.mul(0.36)));
    const F: N = baked.mul(0.32)
      .add(ledgeSnow.mul(0.34).mul(line))
      .add(shoulder.mul(0.31))
      .sub(float(1).sub(smoothstep(0.04, 0.45, Ng.y)).mul(0.31))
      .add(gully.mul(0.26))
      .add(smoothstep(0.74, 1.0, hN).mul(0.12))
      .add(flat.mul(line).mul(0.1))
      .sub(float(1).sub(cav).mul(0.1))
      .add(edge.mul(0.5))
      .add(load.sub(0.5).mul(ALPINE.snowLoad))
      .add(smoothstep(0.1, 0.75, dot(normalize(vec2(Ng.x, Ng.z).add(vec2(1e-4, 0))), vec2(ALPINE.leeDir[0], ALPINE.leeDir[1]))).mul(line).mul(ALPINE.leeSnow))
      // a rear tier keeps only its big snowfields: the small patches go first with depth
      .sub(recede.mul(0.21))
      .sub(0.04);
    // (never tighter than `snowSoft`: the snowline is a feathered brush edge, not a cut-out)
    const aw = max(fwidth(F).mul(0.75), ALPINE.snowSoft);
    const snow: N = smoothstep(float(0.5).sub(aw), float(0.5).add(aw), F);

    // ---- light: hard painterly terminator, gullies hold their shadow a little longer ----
    const [t0, t1] = ALPINE.terminator;
    const ndlBroad = dot(Ng, key);
    const D = smoothstep(t0, t1, mix(ndl, ndlBroad, ALPINE.planeBias)).mul(mix(float(0.8), float(1), cav));
    const streak = saturate(albLum.div(0.34));
    const rockLit = mix(col(ALPINE.rockShade), col(ALPINE.rockLit), streak.mul(0.55).add(0.45)).mul(mix(float(0.82), float(1.08), cav)).mul(mix(float(0.88), float(1.1), smoothstep(0.1, 0.8, hN)));
    const rockShade = mix(col(ALPINE.cavity), col(ALPINE.rockShade), cav.mul(0.75).add(streak.mul(0.25)));
    const snowK = snow.mul(float(1).sub(recede.mul(0.55)));
    const lit = mix(rockLit, col(ALPINE.snowLit), snowK);
    const shade = mix(rockShade, col(ALPINE.snowShade), snowK.mul(0.95));
    // past the terminator the lit planes keep turning: facets catch more or less sun, so the relief reads
    const facet = mix(float(0.74), float(1.12), smoothstep(0.1, 0.9, ndl));
    const broad = smoothstep(-0.25, 0.95, ndlBroad);
    const model = mix(float(0.8), float(1.1), broad);
    // a snowfield is modelled too: planes off the sun fall toward its own blue shade
    const snowBody = mix(float(ALPINE.snowBody[0]), float(ALPINE.snowBody[1]), smoothstep(0.15, 0.85, mix(ndl, ndlBroad, 0.5)));
    const litM = mix(lit.mul(facet.mul(model)), mix(col(ALPINE.snowShade), lit, snowBody.sub(ALPINE.snowBody[0]).div(ALPINE.snowBody[1] - ALPINE.snowBody[0]).mul(0.55).add(0.45)).mul(snowBody), snow);
    let c: N = mix(shade.mul(mix(model, float(1), snow.mul(0.5))), litM.mul(col(SUN_COLOR)), D);

    const rib = saturate(ledgeSnow.mul(0.6).add(edge.mul(0.52)).add(0.22));
    const mineral = mix(float(0.66), float(1.17), rib);
    c = c.mul(mix(mineral, float(1), snow));
    const glint = shoulder.mul(smoothstep(0.4, 0.89, ndl)).mul(snow);
    c = mix(c, col(ALPINE.alpenglow), glint.mul(0.34));

    // ---- air: mist pooled in the troughs, thicker per tier; crests stay clear ----
    // depth flattens value before it hides it: a rear tier's snow and rock close toward one mid value
    const cLum = dot(c, LUMA);
    c = mix(c, mix(vec3(cLum, cLum, cLum), c, 0.75).mul(0.85).add(col(ALPINE.hazeHigh).mul(0.15)), recede.mul(ALPINE.recedeFlatten));
    // the far massifs fade as a whole; the near one only at its foot and a little with distance
    const air = saturate(
      low.mul(mix(float(0.45), float(0.85), far))
        .add(far.mul(ALPINE.hazeUpper))
        .add(tierAir.mul(mix(float(0.6), float(1), far)))
        .add(behind.mul(mix(float(1), float(0.8), hN))),
    );
    // shadow planes converge toward the sky behind them before the whole mass goes to haze
    c = mix(c, mix(c, skyColor(normalize(toP)), 0.35), saturate(far.mul(0.3).add(behind)).mul(float(1).sub(D)).mul(0.35));
    const airCol = mix(col(ALPINE.haze), col(ALPINE.hazeHigh), smoothstep(0.05, 0.6, hN));
    // Wisps hug a common elevation across the hollows. Noise runs
    // along the contours so the banks sit within the range in parallax.
    const mistP = vec2(vLocal.y.add(instShift).add(vLocal.x.mul(0.47)), vH);
    const plume = vnoise2(mistP.div(vec2(378, 43))).mul(0.68)
      .add(vnoise2(mistP.div(vec2(116, 17))).mul(0.32));
    const cloud = smoothstep(0.48, 0.79, plume).mul(smoothstep(0.12, 0.36, hN))
      .mul(float(1).sub(smoothstep(0.34, 0.59, hN))).mul(float(1).sub(recede.mul(0.7)));
    return mix(mix(c, airCol, air), col(ALPINE.spindrift), cloud.mul(0.48));
  })();
  return m;
}

function flipIndex(index: BufferAttribute): BufferAttribute {
  const src = index.array;
  const out = src instanceof Uint16Array ? new Uint16Array(src.length) : new Uint32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    out[i] = src[i];
    out[i + 1] = src[i + 2];
    out[i + 2] = src[i + 1];
  }
  return new BufferAttribute(out, 1);
}

function shareGeometry(base: BufferGeometry, ids: number[], index: BufferAttribute | null = base.index): BufferGeometry {
  const g = new BufferGeometry();
  for (const [k, a] of Object.entries(base.attributes)) g.setAttribute(k, a);
  if (index) g.setIndex(index);
  g.setAttribute('alpineIdx', new InstancedBufferAttribute(new Float32Array(ids), 1));
  g.boundingBox = base.boundingBox;
  g.boundingSphere = base.boundingSphere;
  return g;
}

function positionsFloat32(g: BufferGeometry): Float32Array {
  const pos = g.getAttribute('position');
  if (pos instanceof BufferAttribute && pos.array instanceof Float32Array && pos.itemSize === 3) {
    return pos.array;
  }
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    out[i * 3] = pos.getX(i);
    out[i * 3 + 1] = pos.getY(i);
    out[i * 3 + 2] = pos.getZ(i);
  }
  return out;
}

export class Mountains {
  readonly group = new Group();
  readonly ok: boolean;
  private baseGeo: BufferGeometry | null = null;
  private nearMesh: InstancedMesh | null = null;
  private nearMirrorMesh: InstancedMesh | null = null;
  private backMesh: InstancedMesh | null = null;
  private backMirrorMesh: InstancedMesh | null = null;
  private base = new Matrix4();
  private far = new Matrix4();

  constructor(gltf: GLTF | undefined) {
    this.group.name = 'Mountains';
    let src: Mesh | null = null;
    gltf?.scene.traverse((o) => { if (!src && (o as Mesh).isMesh) src = o as Mesh; });
    this.ok = !!src;
    if (!src) return;
    const s = src as Mesh;
    const mat = (Array.isArray(s.material) ? s.material[0] : s.material) as Material;
    const t = mat as unknown as { map?: Texture | null; normalMap?: Texture | null; normalScale?: { x: number } };
    const geo = s.geometry as BufferGeometry;
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    this.baseGeo = geo;
    const alpineMat = alpineMaterial(t.map ?? null, t.normalMap ?? null, (t.normalScale?.x ?? 1) * 0.6);
    const flippedIdx = geo.index ? flipIndex(geo.index) : null;
    // Split mirrored (negative-Z scale) massifs onto flipped triangle indices so ALL 5 massifs
    // share the exact same FrontSide material & WebGPU pipeline with full hardware backface culling.
    const nearMesh = new InstancedMesh(shareGeometry(geo, [0], geo.index), alpineMat, 1);
    nearMesh.name = 'alpine_range';
    nearMesh.frustumCulled = true;
    const nearMirrorMesh = new InstancedMesh(shareGeometry(geo, [1], flippedIdx), alpineMat, 1);
    nearMirrorMesh.name = 'alpine_range_mirror';
    nearMirrorMesh.frustumCulled = true;
    this.nearMesh = nearMesh;
    this.nearMirrorMesh = nearMirrorMesh;
    this.group.add(nearMesh, nearMirrorMesh);

    const backNormalIds: number[] = [];
    const backMirrorIds: number[] = [];
    ALPINE.back.forEach((b, i) => {
      if (b.scale[0] * b.scale[1] * b.scale[2] < 0) backMirrorIds.push(2 + i);
      else backNormalIds.push(2 + i);
    });
    if (backNormalIds.length) {
      const backMesh = new InstancedMesh(shareGeometry(geo, backNormalIds, geo.index), alpineMat, backNormalIds.length);
      backMesh.name = 'alpine_range_back';
      backMesh.frustumCulled = true;
      this.backMesh = backMesh;
      this.group.add(backMesh);
    }
    if (backMirrorIds.length) {
      const backMirrorMesh = new InstancedMesh(shareGeometry(geo, backMirrorIds, flippedIdx), alpineMat, backMirrorIds.length);
      backMirrorMesh.name = 'alpine_range_back_mirror';
      backMirrorMesh.frustumCulled = true;
      this.backMirrorMesh = backMirrorMesh;
      this.group.add(backMirrorMesh);
    }
    this.place(0, 0);
  }

  /** Build a ~15K-tri Meshopt LOD for the 3 distant ALPINE.back massifs (4-7 km away). */
  async prepareDistanceMeshes() {
    if (!MeshoptSimplifier.supported || !this.baseGeo || !this.nearMesh) return;
    const g = this.baseGeo;
    if (!g.index || g.index.count < 3000) return;
    await MeshoptSimplifier.ready;
    const src = g.index.array;
    const count = src.length;
    const tris = Math.floor(count / 3);
    const target = 3 * Math.max(12, Math.min(15000, Math.floor(tris * 0.32)));
    const [far] = MeshoptSimplifier.simplify(
      new Uint32Array(src), positionsFloat32(g), 3, target, 25, ['Permissive', 'Prune', 'ErrorAbsolute'],
    );
    if (!far.length || far.length >= count * 0.85) return;
    const indices = src instanceof Uint16Array ? new Uint16Array(count + far.length) : new Uint32Array(count + far.length);
    indices.set(src, 0);
    indices.set(far, count);
    const idxAttr = new BufferAttribute(indices, 1);
    const flippedIdxAttr = flipIndex(idxAttr);
    g.setIndex(idxAttr);
    this.nearMesh.geometry.setIndex(idxAttr);
    this.nearMesh.geometry.setDrawRange(0, count);
    if (this.nearMirrorMesh) {
      this.nearMirrorMesh.geometry.setIndex(flippedIdxAttr);
      this.nearMirrorMesh.geometry.setDrawRange(0, count);
    }
    if (this.backMesh) {
      this.backMesh.geometry.setIndex(idxAttr);
      this.backMesh.geometry.setDrawRange(count, far.length);
    }
    if (this.backMirrorMesh) {
      this.backMirrorMesh.geometry.setIndex(flippedIdxAttr);
      this.backMirrorMesh.geometry.setDrawRange(count, far.length);
    }
  }

  /**
   * Seat the range. The valley floor falls ~0.08 per metre of -Z, so the massif is sheared to follow
   * it (verticals stay vertical) and its foot stays buried under the plain the whole way down.
   * `dz` / `dy` slide it with the horizon in Endless.
   */
  place(dz: number, dy: number) {
    if (!this.nearMesh || !this.nearMirrorMesh) return;
    const [ox, oy, oz] = ALPINE.origin;
    const k = ALPINE.fall;
    // y' = y + k * z_local : shear in the Y row
    const shear = new Matrix4().set(1, 0, 0, 0, 0, 1, k, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    const tall = ALPINE.heightScale;
    this.base.makeTranslation(ox, oy + dy, oz + dz).multiply(shear).multiply(new Matrix4().makeScale(1, tall, 1));
    // second massif: the same mesh mirrored about the first one's far end (so the ridge line is
    // continuous at the joint), swung 18 degrees toward the route so it closes the head of the
    // valley behind the Citadel instead of running off-screen, and a little larger for the distance
    const endZ = -4200;
    const farShear = new Matrix4().set(1, 0, 0, 0, 0, 1, -0.02, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    this.far.makeTranslation(ox, oy + dy + k * endZ, oz + dz + endZ)
      .multiply(new Matrix4().makeRotationY((-18 * Math.PI) / 180))
      .multiply(new Matrix4().makeScale(1.15, 1.1 * tall, -1))
      .multiply(farShear)
      .multiply(new Matrix4().makeTranslation(0, 0, -endZ));
    this.nearMesh.setMatrixAt(0, this.base);
    this.nearMesh.instanceMatrix.needsUpdate = true;
    this.nearMesh.computeBoundingSphere();
    if (this.nearMesh.boundingSphere) this.nearMesh.boundingSphere.radius += 600;
    this.nearMirrorMesh.setMatrixAt(0, this.far);
    this.nearMirrorMesh.instanceMatrix.needsUpdate = true;
    this.nearMirrorMesh.computeBoundingSphere();
    if (this.nearMirrorMesh.boundingSphere) this.nearMirrorMesh.boundingSphere.radius += 600;
    // the massifs behind: the same mesh again, broader, far taller and deeper into the air, each
    // seated on the valley's fall at its own station so its foot stays buried
    let normalSlot = 0;
    let mirrorSlot = 0;
    ALPINE.back.forEach((b) => {
      const m = new Matrix4().makeTranslation(ox - b.west, oy + dy + k * b.along - 30, oz + dz + b.along)
        .multiply(shear).multiply(new Matrix4().makeScale(b.scale[0], b.scale[1], b.scale[2]));
      if (b.scale[0] * b.scale[1] * b.scale[2] < 0) this.backMirrorMesh?.setMatrixAt(mirrorSlot++, m);
      else this.backMesh?.setMatrixAt(normalSlot++, m);
    });
    if (this.backMesh) {
      this.backMesh.instanceMatrix.needsUpdate = true;
      this.backMesh.computeBoundingSphere();
      if (this.backMesh.boundingSphere) this.backMesh.boundingSphere.radius += 1200;
    }
    if (this.backMirrorMesh) {
      this.backMirrorMesh.instanceMatrix.needsUpdate = true;
      this.backMirrorMesh.computeBoundingSphere();
      if (this.backMirrorMesh.boundingSphere) this.backMirrorMesh.boundingSphere.radius += 1200;
    }
  }
}
