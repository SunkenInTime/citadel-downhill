// Wildflower meadow: GPU-instanced leaves and flowers with toroidal world-stable wrap (GAME_DESIGN §1.6).
//
// Every instanced layer is fed by a compute pass. Once per frame, per tuft, a kernel does all the
// work that belongs to the tuft: where it stands (toroidal wrap round the camera, world-stable),
// whether the lens can see it at all, the ground under it, its stand in the clump field, the gust
// swell, the trail and the bike's wake, its light and its sun-shadow at root and at tip. It writes
// six vec4s. The vertex stage then only bends a leaf: a cubic Bezier spine laid over by wind, wake
// and speed, tapered to a needle, with a rounded cross-section (each half's normal turned
// `MEADOW.bladeRound` degrees about the spine) so a leaf catches a soft cylindrical highlight
// instead of reading as card. Nothing per tuft is computed more than once.
//
// Layers: `hero` (five-segment silk leaves, densest round the lens and the bike), `blade` (the mid
// sward), `far` (single strokes over the shells out to ~150 m), and `flower` (soft five-petal
// cream and buttercup heads, gathered into wind-laid drifts). Under them all the shell canopy
// (objects/GrassShells) is the volume, so wherever leaves thin the sward is still deep.
import {
  InstancedBufferGeometry, BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicNodeMaterial, Group, Vector3, Matrix4, DoubleSide, IndirectStorageBufferAttribute,
  type WebGPURenderer, type PerspectiveCamera,
} from 'three/webgpu';
import {
  Fn, attribute, instanceIndex, hash, float, vec2, vec3, vec4, floor, mix, smoothstep, max, abs, normalize, cos, sin, clamp,
  varying, cameraPosition, mrt, length, dot, select, step, min, pow, sqrt, saturate, instancedArray, If, cross, sign, storage, atomicAdd, atomicStore, uint,
  Discard,
} from 'three/tsl';
import { MEADOW, SUN_DIR } from '../../config/look';
import { QUALITY } from '../../config/quality';
import { col } from '../tsl/palette';
import {
  fieldShadow, windBand, WIND_DIR, meadowUniforms, meadowFrame, meadowTone, fieldLight, riderCapsule, clumpAt, clumpFromWarp, domeLight, canopyAt,
  translucency, flowerDrift, farGold, palePatch, driftPatchWithHeart, driftPatchFromCache, tuftField, tuftFieldFromRaw, skim, driftHeart, driftHeartFromCache,
  hollowAt, hollowFade, nearMottle, nearMottleFromRaw, farMassFactor, farMassFactorFromRaw, farBloom, farBloomFromBase, bloomIn, bloomInFromRaw,
} from '../tsl/wind';
import { TRAIL_SIZE } from './TrailMap';
import { vnoise2 } from '../tsl/noise';
import { sunDirNode } from '../tsl/sunVisibility';
import { groundVis, groundContact, type GroundShading } from './Terrain';
import { hazeTransmit, hazeTransmitFrom, endlessVeil, hazeColor, aerialUniforms } from '../tsl/aerial';
import { farMeadowColor } from '../tsl/skyColor';
import { tweak } from '../../debug/tweak';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

export { meadowFrame };

const fmod = (a: N, b: N) => a.sub(b.mul(floor(a.div(b))));
const sunXzLen = Math.hypot(SUN_DIR[0], SUN_DIR[2]) || 1;
const SUN_XZ_N = vec2(SUN_DIR[0] / sunXzLen, SUN_DIR[2] / sunXzLen);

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

/** A five-petal head: a centre and ten rim verts, petal tips at radius 1 and the notches between them in. */
function flowerGeometry() {
  const P = 5;
  const verts: number[] = [0, 0, 0];
  const uvs: number[] = [0, 0];
  for (let i = 0; i < P * 2; i++) {
    const a = (i / (P * 2)) * Math.PI * 2;
    const r = i % 2 === 0 ? 1 : 0.65;
    verts.push(Math.cos(a) * r, Math.sin(a) * r, 1);
    uvs.push(Math.cos(a) * r, Math.sin(a) * r);
  }
  const idx: number[] = [];
  for (let i = 0; i < P * 2; i++) idx.push(0, 1 + i, 1 + ((i + 1) % (P * 2)));
  const g = new InstancedBufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(verts, 3));
  g.setAttribute('bladeUV', new Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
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

interface Layer {
  spec: LayerSpec;
  mesh: Mesh;
  compute: N;
  reset: N;
}

export class Meadow {
  readonly group = new Group();
  readonly meshes: Mesh[] = [];
  private layers: Layer[] = [];

  constructor(sh: GroundShading, hasFirstInstance = true) {
    const specs: LayerSpec[] = [
      // Two overlapping distributions of simple blades share this draw.
      { kind: 'ridge', count: Math.round(MEADOW.ridgeCount * QUALITY.meadow.ridgeScale), patch: MEADOW.ridgePatch, ahead: MEADOW.ridgeAhead, leaves: MEADOW.ridgeBlades, segs: 1, salt: 503 },
      { kind: 'far', count: Math.round(MEADOW.tuftCount * QUALITY.meadow.farScale), patch: MEADOW.tuftPatch, ahead: MEADOW.tuftAhead, leaves: MEADOW.farBlades, segs: QUALITY.meadow.farSegs, salt: 101 },
      { kind: 'blade', count: Math.round(MEADOW.bladeCount * QUALITY.meadow.bladeScale), patch: MEADOW.bladePatch, ahead: MEADOW.bladeAhead, leaves: MEADOW.tuftBlades, segs: QUALITY.meadow.bladeSegs, lodDist: 10, farSegs: QUALITY.meadow.bladeFarSegs, salt: 0 },
      { kind: 'hero', count: Math.round(MEADOW.heroCount * QUALITY.meadow.heroScale), patch: MEADOW.heroPatch, ahead: MEADOW.heroAhead, leaves: MEADOW.heroBlades, segs: QUALITY.meadow.heroSegs, lodDist: 9, farSegs: QUALITY.meadow.heroFarSegs, salt: 307 },
      { kind: 'flower', count: Math.round(MEADOW.flowerCount * QUALITY.meadow.flowerScale), patch: MEADOW.flowerPatch, ahead: MEADOW.flowerAhead, leaves: 1, segs: 1, salt: 211 },
    ];
    this.group.matrixAutoUpdate = false;
    for (const L of specs) {
      // look-dev: ?debug=1&t.grass_<kind>=0..1 scales a layer's count (0 drops it) for frame-cost study
      L.count = Math.round(L.count * tweak(`grass_${L.kind}`, 1));
      if (L.count === 0) continue;
      // Non-zero firstInstance in drawIndexedIndirect requires WebGPU's optional 'indirect-first-instance' feature.
      // Fall back cleanly to a single zero-offset full-detail draw on devices without it.
      const hasLod = hasFirstInstance && L.kind !== 'flower' && L.lodDist !== undefined && L.farSegs !== undefined;
      const nearCap = hasLod ? Math.ceil(L.count * 0.6) : L.count;
      const totalCap = hasLod ? nearCap + L.count : L.count;
      // Share ONE set of 6 buffers across near [0..nearCap) and far [nearCap..nearCap+count) via drawIndexedIndirect firstInstance -> stays at <= 8 storage buffers (universal WebGPU limit)!
      const bufs = Array.from({ length: 6 }, () => instancedArray(totalCap, 'vec4'));
      const geo = L.kind === 'flower' ? flowerGeometry() : leafGeometry(L.leaves, L.segs);
      geo.instanceCount = nearCap;
      const args = new IndirectStorageBufferAttribute(new Uint32Array([geo.index!.count, 0, 0, 0, 0]), 5);
      geo.setIndirect(args);
      const argsNode: N = storage(args, 'uint', 5).toAtomic();
      const mat = L.kind === 'flower' ? this.flowerMaterial(L, bufs) : this.leafMaterial(L, bufs);

      let farArgsNode: N = null;
      let farMesh: Mesh | null = null;
      if (hasLod) {
        const farGeo = leafGeometry(L.leaves, L.farSegs!);
        farGeo.instanceCount = L.count;
        const farArgs = new IndirectStorageBufferAttribute(new Uint32Array([farGeo.index!.count, 0, 0, 0, nearCap]), 5);
        farGeo.setIndirect(farArgs);
        farArgsNode = storage(farArgs, 'uint', 5).toAtomic();
        farMesh = new Mesh(farGeo as unknown as BufferGeometry, mat);
        farMesh.frustumCulled = false;
        farMesh.matrixAutoUpdate = false;
        farMesh.name = `meadow-${L.kind}`;
        farMesh.renderOrder = L.kind === 'hero' ? -5 : L.kind === 'blade' ? -3 : L.kind === 'far' ? -2 : -1;
      }

      const reset = Fn(() => {
        atomicStore(argsNode.element(1), uint(0));
        if (farArgsNode) atomicStore(farArgsNode.element(1), uint(0));
      })().compute(1);
      const compute = this.kernel(sh, L, bufs, argsNode, nearCap, farArgsNode).compute(L.count);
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
      this.layers.push({ spec: L, mesh, compute, reset });
    }
  }

  /**
   * The per-tuft pass. Writes, per instance:
   *  A (root.xyz, height; 0 = not drawn)   B (wake push + speed streak .xy, base lean angle, lean)
   *  C (hoisted farMassK, farBloomV, half-width, tuft id)   D (tone.xy, glow, tuft value)
   *  E (shadow vis at root, at tip, light, gust)   F (dome, stand crease, furrow crease line, shoulder)
   * Flowers: A (head.xyz, radius)  B (drift offset .xy, centre mix, coverage)  C (to-camera .xy, -, vis)  D (colour.rgb, -).
   */
  private kernel(sh: GroundShading, L: LayerSpec, bufs: N[], argsNode: N, nearCap: number, farArgsNode: N) {
    const T = sh.terrain;
    const cache = sh.cache;
    const [bA, bB, bC, bD, bE, bF] = bufs;
    const useL0Only = L.kind === 'hero' || L.kind === 'blade';
    const sampleA = (xz: N) => (useL0Only ? cache!.sampleA0(xz) : cache!.sampleA(xz));
    const sampleB = (xz: N) => (useL0Only ? cache!.sampleB0(xz) : cache!.sampleB(xz));
    const sampleC = (xz: N) => (useL0Only ? cache!.sampleC0(xz) : cache!.sampleC(xz));
    const flower = L.kind === 'flower';
    const ridge = L.kind === 'ridge';
    const far = L.kind === 'far' || ridge;
    const salt = L.salt;
    const nocull = tweak('grass_nocull', 0);
    const padR = ridge ? 1.8 : flower ? 0.65 : 1.05;
    return Fn(() => {
      const i = instanceIndex;
      const fi = float(i);
      // flowers gather: every `flowerCluster` instances share one site and scatter round it
      const site = flower ? floor(fi.div(MEADOW.flowerCluster)) : fi;
      const h5 = hash(fi.add(salt + 40507));

      // Reject sparse layers before computing positions or scatter hashes.
      let preGate: N = float(1).greaterThan(0);
      if (ridge) {
        preGate = h5.lessThan(MEADOW.ridgeDensity);
      } else if (flower) {
        const knotIdx0 = fi.sub(site.mul(MEADOW.flowerCluster));
        const maxKnots = MEADOW.cushionKnotCount * 1.5;
        preGate = knotIdx0.lessThan(maxKnots).or(h5.lessThan(0.95 * MEADOW.flowerKeep));
      }

      If(preGate, () => {
        const s1 = hash(site.add(salt)), s2 = hash(site.add(salt + 7919));
        // Each candidate always belongs to the same patch. Both grids wrap
        // in world space, so neither can swim or reshuffle with camera motion.
        const outer = fi.lessThan(L.count * MEADOW.skylineShare);
        const ring = (near: number, distant: number): N => ridge ? select(outer, float(distant), float(near)) : float(near);
        const Lp = ring(L.patch, MEADOW.skylinePatch);
        const cam: N = meadowFrame.camPos;
        const c = meadowFrame.camXZ.add(meadowFrame.fwdXZ.mul(ring(L.ahead, MEADOW.skylineAhead)));
        const cell = vec2(s1, s2).mul(Lp);
        let pxz: N = c.add(fmod(cell.sub(c).add(Lp.mul(0.5)), Lp)).sub(Lp.mul(0.5));
        const siteXZ = pxz;
        const edge = max(abs(pxz.x.sub(c.x)), abs(pxz.y.sub(c.y)));
        const baseFade: N = float(1).sub(smoothstep(Lp.mul(L.kind === 'hero' ? 0.22 : 0.42), Lp.mul(0.5), edge));
        let s3: N = float(0), fh1: N = float(0), fh2: N = float(0), fh3: N = float(0);
        if (flower) {
          s3 = hash(site.add(salt + 15731));
          fh1 = hash(fi.add(salt + 3));
          fh2 = hash(fi.add(salt + 7922));
          fh3 = hash(fi.add(salt + 15737));
          const ang = fh1.mul(Math.PI * 2);
          const rad = mix(float(MEADOW.clusterR[0]), float(MEADOW.clusterR[1]), s3).mul(sqrt(fh2).mul(0.75).add(pow(fh3, 5).mul(1.6)));
          pxz = pxz.add(vec2(cos(ang), sin(ang)).mul(rad));
        }
        const toCam = pxz.sub(cam.xz);
        const camDist = length(toCam);

        // Cheap pre-heightAt distance + conservative 2D XZ frustum cone rejection (eliminates ~75% of threads before T.heightAt & vnoise2!)
        const range = (i: number) => ring(MEADOW.ridgeFade[i], MEADOW.skylineFade[i]);
        let passCheap: N = baseFade.greaterThan(0.002);
        if (!nocull) {
          passCheap = passCheap.and(camDist.lessThan(8).or(dot(toCam, meadowFrame.coneDirXZ).greaterThan(camDist.mul(meadowFrame.coneCos))));
        }
        if (flower) {
          const knotIdx0 = fi.sub(site.mul(MEADOW.flowerCluster));
          const canBeLead = knotIdx0.lessThan(MEADOW.cushionKnotCount * 1.5);
          const canBeNearHead = camDist.lessThan(MEADOW.flowerIsland[1]).and(h5.lessThan(0.95 * MEADOW.flowerKeep));
          passCheap = passCheap.and(camDist.greaterThan(MEADOW.flowerLensClear[0])).and(canBeLead.or(canBeNearHead));
        } else if (ridge) {
          passCheap = passCheap
            .and(camDist.greaterThan(range(0)))
            .and(camDist.lessThan(range(3).add(MEADOW.ridgeFadeJit * 0.5 + 0.5)));
        } else if (far) {
          passCheap = passCheap
            .and(camDist.greaterThan(MEADOW.bladeFade[0] - 7 - MEADOW.bladeFadeJit * 0.5 - 0.5))
            .and(camDist.lessThan(MEADOW.farFade[1] + MEADOW.farFadeJit * 0.5 + 0.5));
        } else if (L.kind === 'blade') {
          passCheap = passCheap
            .and(camDist.greaterThan(0.5))
            .and(camDist.lessThan(MEADOW.bladeFade[1] + MEADOW.bladeFadeJit * 0.5 + 0.5));
        } else {
          passCheap = passCheap.and(camDist.greaterThan(0.5));
        }

        If(passCheap, () => {
          const baseY = T.heightAt(pxz);
          // Exact 6-plane clip-space frustum check BEFORE depthJit/ridgeStand vnoise2 (skips 8-16 sin ops on off-screen tufts!)
          const clip = meadowFrame.viewProj.mul(vec4(pxz.x, baseY.add(0.35), pxz.y, 1));
          const inFrustum = camDist.lessThan(3).or(
            clip.w.greaterThan(-padR)
              .and(abs(clip.x).lessThan(clip.w.add(meadowFrame.projPad.x.mul(padR))))
              .and(abs(clip.y).lessThan(clip.w.add(meadowFrame.projPad.y.mul(padR))))
          );
          const inView = nocull ? float(1).greaterThan(0) : inFrustum;
          If(inView, () => {
            const fade = baseFade.toVar();
            const ridgeStand0 = float(0.5).toVar();
            if (ridge || far || L.kind === 'blade') {
              const depthJit: N = vnoise2(pxz.div(MEADOW.fadePatch).add(vec2(9.7, 33.1))).mul(0.65).add(vnoise2(pxz.div(MEADOW.fadePatch * 0.37).add(vec2(27.4, 5.2))).mul(0.35)).sub(0.5);
              if (ridge) {
                // Let individual tufts grow through the changeover instead
                // of switching a whole patch on as it crosses a radius.
                const d = camDist.add(depthJit.mul(MEADOW.ridgeFadeJit));
                const crown = smoothstep(range(0), range(1), camDist).mul(float(1).sub(smoothstep(range(2), range(3), d)));
                const rs0 = vnoise2(pxz.div(MEADOW.ridgeStandSize).add(vec2(18.4, 7.7))).mul(0.62).add(vnoise2(pxz.div(MEADOW.ridgeStandSize * 0.34).add(vec2(3.3, 22.1))).mul(0.38));
                ridgeStand0.assign(rs0);
                fade.assign(fade.mul(crown).mul(ring(1, 1.26))
                  .mul(smoothstep(MEADOW.ridgeStand[0], MEADOW.ridgeStand[1], rs0)));
              } else if (far) {
                fade.assign(fade.mul(smoothstep(MEADOW.bladeFade[0] - 7, MEADOW.bladeFade[1] - 6, camDist.add(depthJit.mul(MEADOW.bladeFadeJit)))).mul(float(1).sub(smoothstep(MEADOW.farFade[0], MEADOW.farFade[1], camDist.add(depthJit.mul(MEADOW.farFadeJit))))));
              } else {
                fade.assign(fade.mul(float(1).sub(smoothstep(MEADOW.bladeFade[0], MEADOW.bladeFade[1], camDist.add(depthJit.mul(MEADOW.bladeFadeJit))))));
              }
            }
            // Dense foreground tufts used to sink in unison along a square
            // centred ahead of the bike. Feather individual tufts over the
            // full overlap with the mid field, anchored to their world site.
            if (L.kind === 'hero') {
              const patch = vnoise2(pxz.mul(0.38)).sub(0.5).mul(3.8);
              const order = hash(fi.add(6931)).mul(7.2);
              const dropout = smoothstep(4.4, 13.5, camDist.add(patch).sub(order));
              fade.assign(sqrt(baseFade).mul(float(1).sub(dropout)));
            }
            if (!far) fade.assign(fade.mul(smoothstep(0.5, 1.9, camDist)));
            if (flower) fade.assign(fade.mul(smoothstep(MEADOW.flowerLensClear[0], MEADOW.flowerLensClear[1], camDist)));

            If(fade.greaterThan(0.002), () => {
              const map = T.mapAt(pxz);
              const grass = (flower ? smoothstep(0.46, 0.85, map.x) : smoothstep(0.04, 0.98, map.x)).mul(float(1).sub(map.w));
              If(grass.greaterThan(0.001), () => {
                const h1 = flower ? fh1 : hash(fi.add(salt + 3));
                const h2 = flower ? fh2 : hash(fi.add(salt + 7922));
                const h3 = flower ? fh3 : hash(fi.add(salt + 15737));
                const s4 = hash(site.add(salt + 26699));
                const h4 = hash(fi.add(salt + 26711));
                const dc: N = normalize(toCam.negate().add(vec2(0.0001, 0)));
                const rootP: N = vec3(pxz.x, baseY, pxz.y);
                const td = pxz.sub(sh.trail.u.center);
                const inTrail = max(abs(td.x), abs(td.y)).lessThan(TRAIL_SIZE * 0.5 - 1.0);

              if (flower) {
                // Reject non-flowering sites/heads BEFORE Nt, clumpAt, windBand, trail, and groundVis (~98% rejected here!)
                // Exact analytic driftHeart + bloomIn for flowers so binary step(s4, ...) keeps 100% identical flower positions
                const drift = flowerDrift(siteXZ);
                const heartK = driftHeart(siteXZ, drift);
                const island = smoothstep(MEADOW.flowerIsland[0], MEADOW.flowerIsland[1], camDist);
                const dens = clamp(map.y.mul(1.5), 0, 1);
                const keepSite = step(s4, bloomIn(siteXZ, mix(float(MEADOW.flowerScatter).mul(float(1).sub(island.mul(0.45))), float(MEADOW.flowerDrift), drift).mul(dens.mul(0.35).add(0.65))).mul(MEADOW.bloomFill)
                  .mul(mix(float(MEADOW.heartDensity[0]), float(MEADOW.heartDensity[1]), heartK)));
                const knotIdx = fi.sub(site.mul(MEADOW.flowerCluster));
                const knotN = mix(float(MEADOW.cushionKnotEdge), float(MEADOW.cushionKnotCount), heartK)
                  .mul(mix(float(1), float(MEADOW.cushionFarKeep), smoothstep(MEADOW.cushionFarAt[0], MEADOW.cushionFarAt[1], camDist)))
                  .mul(mix(float(0.5), float(1.5), s1));
                const isLead = knotIdx.lessThan(knotN.sub(0.5));
                const keepHead = step(h5, mix(float(0.5), float(0.95), s3).mul(MEADOW.flowerKeep));
                const farThin = step(hash(fi.add(salt + 55511)), float(1).sub(smoothstep(tweak('grass_thin0', MEADOW.flowerFarThin[0]), tweak('grass_thin1', MEADOW.flowerFarThin[1]), camDist)));
                const preKeep = select(isLead, fade.mul(keepSite).mul(grass).mul(farThin), fade.mul(keepSite).mul(keepHead).mul(grass).mul(float(1).sub(island)));
                If(preKeep.greaterThan(1e-4), () => {
                  const Nt = normalize(vec3(baseY.sub(T.heightAt(pxz.add(vec2(1, 0)))), 1, baseY.sub(T.heightAt(pxz.add(vec2(0, 1))))));
                  const clump: N = clumpAt(pxz);
                  const gust = windBand(pxz);
                  const flutter = sin(meadowUniforms.time.mul(7).add(h1.mul(6.28))).mul(0.03);
                  const furrow = float(0).toVar(), part = float(0).toVar(), landed = float(0).toVar(), crease = float(0).toVar(), pocket = float(0.5).toVar();
                  const trPush = vec2(0, 0).toVar();
                  If(inTrail, () => {
                    const rag = vec2(vnoise2(pxz.mul(3.1)), vnoise2(pxz.mul(3.1).add(vec2(5.2, 1.3)))).sub(0.5).mul(MEADOW.trailRag * 2);
                    const tr = sh.trail.sample(pxz.add(rag), h5.mul(6.28));
                    furrow.assign(tr.trench); part.assign(tr.part); landed.assign(tr.landed); crease.assign(tr.crease); pocket.assign(tr.pocket); trPush.assign(tr.push);
                  });
                  const cap = riderCapsule(pxz);
                  const push = meadowFrame.riderPush.mul(float(1).sub(meadowUniforms.riderAir));
                  const wake = float(1).sub(smoothstep(0.1, mix(float(0.75), float(1.35), saturate(push)), cap.dist)).mul(push);
                  const wakeRaw = cap.dir.sub(meadowUniforms.riderFwd.mul(0.45));
                  const wakeDir = wakeRaw.div(max(length(wakeRaw), 1e-4));
                  const laid = furrow.mul(mix(float(0.35), float(1), pocket));
                  let pushVec: N = trPush.mul(laid.mul(2.2).add(part.mul(0.85).mul(select(h5.greaterThan(MEADOW.shoulderInward), float(-0.9), float(1)))).add(landed.mul(1.3))).add(wakeDir.mul(wake.mul(1.1)));
                  const flat = saturate(furrow.add(landed.mul(0.7)).add(wake.mul(0.3)));
                  const sp = length(meadowFrame.camVel);
                  const streakDir = meadowFrame.camVel.div(max(sp, 0.01)).negate();
                  const fwd = meadowFrame.fwdXZ;
                  const lateral = abs(toCam.x.mul(fwd.y).sub(toCam.y.mul(fwd.x)));
                  const edgeW = smoothstep(2.5, 8, lateral).mul(0.6).add(0.4).mul(float(1).sub(smoothstep(12, 32, camDist)));
                  const streakLen = clamp(sp.sub(10).mul(0.014).mul(meadowUniforms.flowGain), 0, 0.3).mul(edgeW);
                  pushVec = pushVec.add(streakDir.mul(streakLen.mul(2.2)));
                  const lip = saturate(furrow.sub(crease).mul(1.6).add(part));
                  const sunSide = dot(trPush, normalize(sunDirNode.xz));
                  const light: N = fieldLight(Nt, pxz).mul(groundContact(sh, pxz)).mul(lip.mul(sunSide).mul(MEADOW.lipLight).add(1));

                  const tall = MEADOW.bladeH[1];
                  const stand = clump.y.mul(0.45).add(0.55);
                  const height: N = float(tall).mul(stand).mul(mix(float(MEADOW.flowerStand[0]), float(MEADOW.flowerStand[1]), pow(h3, mix(float(MEADOW.flowerStandSkew), float(MEADOW.flowerStandHeart), heartK)))).mul(float(1).sub(flat.mul(0.75)));
                  const f2c = preKeep.mul(float(1).sub(furrow));
                  const distV = length(cam.sub(rootP));
                  const pxR = distV.mul(meadowFrame.pxAngle).mul(MEADOW.flowerMinPx);
                  const rim = smoothstep(0.5, 0.9, sqrt(h2).mul(0.75).add(pow(h3, 5).mul(1.6)));
                  const r = mix(float(MEADOW.flowerR[0]), float(MEADOW.flowerR[1]), pow(h4, 1.4)).mul(mix(float(MEADOW.flowerNearSize), float(1), smoothstep(2.5, 8, camDist))).mul(mix(float(1), float(MEADOW.flowerIslandGrow), island)).mul(mix(float(1.2), float(0.68), rim))
                    .mul(mix(float(1), float(MEADOW.heartHead), heartK));
                  const leadK = select(isLead, island, float(0));
                  const heartFarK = heartK.mul(float(1).sub(smoothstep(MEADOW.heartFarEase[0], MEADOW.heartFarEase[1], camDist).mul(0.75)));
                  const farPx = pxR.mul(mix(float(MEADOW.farHeadPx[0]), float(MEADOW.farHeadPx[1]), pow(h4, 3.2))).mul(mix(float(1), float(MEADOW.heartFarHead), heartFarK));
                  const width: N = mix(max(r, pxR), max(r, farPx), leadK).mul(f2c);
                  If(width.greaterThan(1e-4), () => {
                    const fadeOut: N = max(smoothstep(0.8, 2.8, r.div(max(pxR, 1e-4))), island.mul(MEADOW.flowerIslandCover));
                    const bend = float(0.1).add(gust.mul(0.3)).add(flutter);
                    const off: N = WIND_DIR.mul(bend.mul(0.5)).add(pushVec.mul(0.3));
                    const gxz: N = mix(pxz, siteXZ, mix(heartK.mul(MEADOW.heartPull),
                      select(isLead, mix(float(MEADOW.farHeadPull), float(MEADOW.heartFarSpread), heartFarK), float(MEADOW.flowerIslandPull)), island));
                    const head: N = vec3(gxz.x.add(off.x), baseY.add(height).add(leadK.mul(farPx).mul(0.6)), gxz.y.add(off.y));
                    const isCup = select(s3.lessThan(MEADOW.buttercupShare).or(h4.lessThan(0.04)), float(1), float(0));
                    const isFleck = select(map.z.greaterThan(h2.mul(0.8).add(0.35)), float(1), float(0));
                    let fc: N = mix(col(MEADOW.daisy), col(MEADOW.buttercup), isCup);
                    fc = mix(fc, col(MEADOW.flowerIslandCol), island.mul(0.75));
                    // A whole drift shares its pigment. Heights and the lighter
                    // outer petals still vary from flower to flower.
                    const blue = smoothstep(0.54, 0.66, vnoise2(siteXZ.div(vec2(8, 13))));
                    const violet = mix(col(MEADOW.gentian), col(MEADOW.lupine), h1);
                    fc = mix(fc, violet, blue);
                    fc = mix(fc, col(MEADOW.fleck), isFleck);
                    fc = mix(fc, col(MEADOW.flowerIslandCol), rim.mul(0.15)).mul(mix(float(MEADOW.flowerVary[0]), float(MEADOW.flowerVary[1]), h1)).mul(mix(float(1.06), float(MEADOW.flowerRimDim), rim)).mul(light.mul(0.85).add(0.15))
                      .mul(mix(float(1), float(MEADOW.farHeadBright), island));
                    const vis: N = groundVis(sh, rootP.add(vec3(0, 0.03, 0)), float(0.2), 2);
                    const shade = mix(fieldShadow(float(0.9)), mix(col(MEADOW.flowerShade).mul(mix(float(MEADOW.flowerShadeVary[0]), float(MEADOW.flowerShadeVary[1]), pow(h1, 4))), fieldShadow(float(1)).mul(1.5), isCup),
                      mix(float(MEADOW.flowerShadeEdge), float(0.82), heartK));
                    const outC: N = mix(shade, fc, vis);
                    const centre: N = float(1).sub(smoothstep(3.2, 7.5, camDist)).mul(float(1).sub(isCup.mul(0.6)));
                    const slot = (atomicAdd(argsNode.element(1), uint(1)) as N).toVar('slot');
                    bA.element(slot).assign(vec4(head, width));
                    bB.element(slot).assign(vec4(off, centre, fadeOut.mul(mix(mix(float(MEADOW.flowerShadeKeep[0]), float(MEADOW.flowerShadeKeep[1]), heartK), float(1), vis))));
                    bC.element(slot).assign(vec4(dc, leadK, vis));
                    bD.element(slot).assign(vec4(outC, fi));
                  });
                });
              } else {
                const Nt = normalize(vec3(baseY.sub(T.heightAt(pxz.add(vec2(1, 0)))), 1, baseY.sub(T.heightAt(pxz.add(vec2(0, 1))))));
                const clump: N = cache ? clumpFromWarp(pxz, sampleC(pxz).zw) : clumpAt(pxz);
                const gust = windBand(pxz);
                const flutter = sin(meadowUniforms.time.mul(7).add(h1.mul(6.28))).mul(0.03);
                const furrow = float(0).toVar(), part = float(0).toVar(), landed = float(0).toVar(), crease = float(0).toVar(), pocket = float(0.5).toVar();
                const trPush = vec2(0, 0).toVar();
                If(inTrail, () => {
                  const rag = vec2(vnoise2(pxz.mul(3.1)), vnoise2(pxz.mul(3.1).add(vec2(5.2, 1.3)))).sub(0.5).mul(MEADOW.trailRag * 2);
                  const tr = sh.trail.sample(pxz.add(rag), h5.mul(6.28));
                  furrow.assign(tr.trench); part.assign(tr.part); landed.assign(tr.landed); crease.assign(tr.crease); pocket.assign(tr.pocket); trPush.assign(tr.push);
                });
                const cap = riderCapsule(pxz);
                const push = meadowFrame.riderPush.mul(float(1).sub(meadowUniforms.riderAir));
                const wake = float(1).sub(smoothstep(0.1, mix(float(0.75), float(1.35), saturate(push)), cap.dist)).mul(push);
                const wakeRaw = cap.dir.sub(meadowUniforms.riderFwd.mul(0.45));
                const wakeDir = wakeRaw.div(max(length(wakeRaw), 1e-4));
                const laid = furrow.mul(mix(float(0.35), float(1), pocket));
                const pushVec = trPush.mul(laid.mul(2.2).add(part.mul(0.85).mul(select(h5.greaterThan(MEADOW.shoulderInward), float(-0.9), float(1)))).add(landed.mul(1.3))).add(wakeDir.mul(wake.mul(1.1))).toVar();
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

                // Guard tuftField (2x5 noises) and hollowAt (2x4 noises) by distance; keep hero tuftField analytic for pixel-exact foreground blades
                const tk = float(0.72).toVar();
                const tuftSun = float(0.5).toVar();
                const holX = float(0).toVar();
                const lipFar = float(0).toVar();
                if (!ridge) {
                  if (cache && L.kind !== 'hero') {
                    If(camDist.lessThan(MEADOW.hollowFar[1]), () => {
                      const hk = hollowFade(camDist);
                      const hx = cache.sampleHollow(pxz.add(vec2(h1, h2).sub(0.5).mul(MEADOW.hollowRag))).x.mul(hk);
                      holX.assign(hx);
                      lipFar.assign(cache.sampleHollow(pxz.add(dc.mul(MEADOW.hollowLipReach))).x.mul(hk).mul(float(1).sub(hx)));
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
                      if (cache) {
                        const hk = hollowFade(camDist);
                        const hx = cache.sampleHollow(pxz.add(vec2(h1, h2).sub(0.5).mul(MEADOW.hollowRag))).x.mul(hk);
                        holX.assign(hx);
                        lipFar.assign(cache.sampleHollow(pxz.add(dc.mul(MEADOW.hollowLipReach))).x.mul(hk).mul(float(1).sub(hx)));
                      } else {
                        const hx = hollowAt(pxz.add(vec2(h1, h2).sub(0.5).mul(MEADOW.hollowRag)), camDist).x;
                        holX.assign(hx);
                        lipFar.assign(hollowAt(pxz.add(dc.mul(MEADOW.hollowLipReach)), camDist).x.mul(float(1).sub(hx)));
                      }
                    });
                  }
                }
                const seeK: N = smoothstep(MEADOW.shellTuftSee[0], MEADOW.shellTuftSee[1], abs(dot(normalize(cam.sub(rootP)), Nt)));
                const holT: N = holX.mul(step(float(MEADOW.hollowStray), hash(fi.add(salt + 60013))));
                const stand = clump.y.mul(1 - MEADOW.standLow).add(MEADOW.standLow).mul(mix(float(MEADOW.creaseHeight), float(1), clump.z))
                  .mul(mix(mix(float(MEADOW.tuftSkimH[0]), float(MEADOW.tuftSkimH[1]), tk), mix(float(MEADOW.tuftPocket[0]), float(MEADOW.tuftPocket[1]), pow(tk, MEADOW.tuftCurve)), seeK))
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
                // Both fields fade by height. Ease the handoff so their tips do not
                // disappear below the shell canopy together at half fade.
                const heightFade = L.kind === 'far' || L.kind === 'blade' ? sqrt(fade) : fade;
                const height: N = mix(hRange.x, hRange.y, h3).mul(stand).mul(heightFade).mul(grass).mul(float(1).sub(flat.mul(0.3))).mul(trenchH).mul(stalk.mul(MEADOW.stalkTall - 1).add(1));
                If(height.greaterThan(0.003), () => {
                  const halfWBase: N = ridge ? mix(float(MEADOW.ridgeW[0]), float(MEADOW.ridgeW[1]), h5) : far ? mix(float(0.05), float(0.085), h5) : mix(float(MEADOW.bladeW[0]), float(MEADOW.bladeW[1]), h4).mul(mix(float(1), float(MEADOW.stalkW), stalk));
                  const halfW: N = QUALITY.meadow.widthScale === 1 ? halfWBase : halfWBase.mul(QUALITY.meadow.widthScale);
                  const la: N = clump.w.sub(0.5).mul(2.4).add(h2.sub(0.5).mul(0.8));
                  const groupLean: N = far ? float(0.5) : smoothstep(0.22, 0.78, vnoise2(pxz.div(MEADOW.leanGroup).add(vec2(13.9, 44.2))).mul(0.7).add(vnoise2(pxz.div(MEADOW.leanGroup * 0.4).add(vec2(2.1, 8.8))).mul(0.3)));
                  const lean: N = mix(float(MEADOW.leanRange[0]), float(MEADOW.leanRange[1]), groupLean).mul(mix(float(0.82), float(1.18), h1)).add(gust.mul(0.42)).add(flutter).mul(mix(float(1), float(MEADOW.stalkLean), stalk));
                  const tipOff: N = WIND_DIR.mul(lean.mul(0.5)).add(pushVec.mul(0.6)).mul(height);
                  // Sub-pixel fans take a single visibility sample halfway up the canopy.
                  const visRoot: N = groundVis(sh, rootP.add(vec3(0, ridge ? 0.18 : 0.03, 0)), float(ridge ? 0.2 : 0.05), QUALITY.shadow.bladeTaps);
                  const visTip: N = ridge ? visRoot : groundVis(sh, rootP.add(vec3(tipOff.x, height.mul(0.85), tipOff.y)), height.mul(0.85).add(0.02), QUALITY.shadow.bladeTaps);
                  const standN = (q: N): N => vnoise2(q.div(MEADOW.ridgeStandSize).add(vec2(18.4, 7.7))).mul(0.62).add(vnoise2(q.div(MEADOW.ridgeStandSize * 0.34).add(vec2(3.3, 22.1))).mul(0.38));
                  const standSun: N = ridge ? smoothstep(-0.05, 0.05, ridgeStand0.sub(standN(pxz.add(SUN_XZ_N.mul(MEADOW.ridgeStandSize * 0.22))))) : float(0.5);
                  // Compute flowerDrift + cached static fields; skip lit-only work and unused texB fetches on shadowed tufts!
                  const anyLit = visRoot.greaterThan(0.001).or(visTip.greaterThan(0.001));
                  const dr = flowerDrift(pxz);
                  const cA: N = cache ? sampleA(pxz) : null;
                  const rawHeart = float(0).toVar();
                  const glow = float(0).toVar();
                  const fMassK = float(0).toVar();
                  const fBloomV = float(0).toVar();
                  const toneXY = vec2(0.5, 0.5).toVar();
                  const mottleV = float(1).toVar();
                  If(anyLit, () => {
                    const cB: N = cache ? sampleB(pxz) : null;
                    const tone = meadowTone(pxz);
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
                  const tuftV: N = (ridge ? mix(mix(float(MEADOW.ridgeVary[0]), float(MEADOW.ridgeVary[1]), pow(h4, 0.8)).mul(mix(float(MEADOW.ridgeStandLit[0]), float(MEADOW.ridgeStandLit[1]), standSun)), float(tweak('ridge_farv', MEADOW.ridgeFarV)).mul(mix(float(MEADOW.ridgeStandLit[0]), float(MEADOW.ridgeStandLit[1]), standSun)), smoothstep(MEADOW.ridgeFarAt[0], MEADOW.ridgeFarAt[1], camDist))
                    : mix(float(MEADOW.tuftVary[0]), float(MEADOW.tuftVary[1]), pow(h4, 0.8))).mul(mix(float(MEADOW.tuftPocketShade), float(1.04), tk))
                    .mul(mix(float(MEADOW.tuftLit[0]), float(MEADOW.tuftLit[1]), tuftSun))
                    .mul(mix(float(1), float(MEADOW.heartPocket), rawHeart))
                    .mul(mix(float(1), float(MEADOW.hollowShade), holT)).mul(lipFar.mul(0.22).add(1))
                    .mul(mottleV)
                    .mul(mix(float(MEADOW.leanLit[0]), float(MEADOW.leanLit[1]), groupLean));
                  const vA = vec4(rootP, height);
                  const vB = vec4((pushVec as N).add(dc.mul(lipFar.mul(MEADOW.hollowLean))), la, lean);
                  // For near layers (!far), fMassK/fBloomV are unused: pack tuft-level fan hashes (t1, t2) so vertex shader skips 2 hashes x 33 verts/tuft!
                  const cX: N = far ? fMassK : hash(fi.mul(3).add(salt + 81013));
                  const cY: N = far ? fBloomV : hash(fi.mul(3).add(salt + 92041));
                  const vC = vec4(cX, cY, halfW, fi);
                  const vD = vec4(toneXY.x, toneXY.y, saturate(glow), tuftV);
                  // On ridge, visTip === visRoot so E.y is free: precompute hazeTransmit(rootP) ONCE per tuft instead of 15x in the vertex shader!
                  const vE = vec4(visRoot, ridge ? hazeTransmitFrom(cam, rootP) : visTip, light, gust);
                  const vF = vec4(clump.x, clump.z, crease, partB);
                  if (farArgsNode && L.lodDist !== undefined) {
                    const slot = uint(0).toVar('slot');
                    const ok = float(1).toVar('slotOk');
                    // Stagger the segment handoff over six metres. The
                    // immutable tuft index keeps the choice stable in motion.
                    If(camDist.lessThan(hash(fi.add(salt + 6127)).mul(6).add(L.lodDist - 3)), () => {
                      const sN: N = (atomicAdd(argsNode.element(1), uint(1)) as N).toVar('sN');
                      slot.assign(sN);
                      If(sN.greaterThanEqual(uint(nearCap)), () => { ok.assign(0); });
                    }).Else(() => {
                      slot.assign(uint(nearCap).add(atomicAdd(farArgsNode.element(1), uint(1)) as N));
                    });
                    If(ok.greaterThan(0.5), () => {
                      bA.element(slot).assign(vA);
                      bB.element(slot).assign(vB);
                      bC.element(slot).assign(vC);
                      bD.element(slot).assign(vD);
                      bE.element(slot).assign(vE);
                      bF.element(slot).assign(vF);
                    });
                  } else {
                    const slot = (atomicAdd(argsNode.element(1), uint(1)) as N).toVar('slot');
                    bA.element(slot).assign(vA);
                    bB.element(slot).assign(vB);
                    bC.element(slot).assign(vC);
                    bD.element(slot).assign(vD);
                    bE.element(slot).assign(vE);
                    bF.element(slot).assign(vF);
                  }
                });
              }
            });
          });
        });
      });
      });
    })();
  }

  private leafMaterial(L: LayerSpec, bufs: N[]) {
    const m = new MeshBasicNodeMaterial();
    m.side = DoubleSide;
    const [A, B, C, D, E, F] = bufs.map((b) => b.toAttribute()) as N[];
    const far = L.kind === 'far' || L.kind === 'ridge';
    const ridge = L.kind === 'ridge';
    const n = L.leaves;
    const uvA = attribute('bladeUV', 'vec3');
    const side = uvA.x, t = uvA.y;
    const bid = uvA.z;
    // the tuft's own id (the append order changes every frame; the leaves must not)
    const fi: N = C.w;
    const b1 = hash(fi.mul(7).add(bid).add(L.salt + 51001)), b2 = hash(fi.mul(7).add(bid).add(L.salt + 62017)), b3 = hash(fi.mul(7).add(bid).add(L.salt + 73009));
    const root: N = A.xyz;
    const tuftH: N = A.w;
    // fan: the first leaf is the tuft's leader, the others stand a little shorter and splay off it
    const lead = bid.lessThan(0.5);
    // No two tufts the same fan: each opens to its own width and off its own centre, its leaves stand
    // to very different heights and bend by different amounts. (An even fan repeated across the
    // foreground as one pointed V silhouette.)
    const t1: N = far ? hash(fi.mul(3).add(L.salt + 81013)) : C.x;
    const t2: N = far ? hash(fi.mul(3).add(L.salt + 92041)) : C.y;
    const leafH = tuftH.mul(select(lead, float(1), mix(float(MEADOW.fanH[0]), float(MEADOW.fanH[1]), b2)));
    const splay = n > 1 ? bid.sub((n - 1) / 2).add(t2.sub(0.5).mul(MEADOW.fanSkew * n)).mul(3.4 / n).mul(mix(float(MEADOW.fanOpen[0]), float(MEADOW.fanOpen[1]), t1)).add(b3.sub(0.5).mul(1.3)) : float(0);
    const la: N = B.z.add(splay);
    const cl = cos(la), sl = sin(la);
    const leanDir = vec2(WIND_DIR.x.mul(cl).sub(WIND_DIR.y.mul(sl)), WIND_DIR.x.mul(sl).add(WIND_DIR.y.mul(cl)));
    const bendV: N = leanDir.mul(B.w.mul(mix(float(MEADOW.fanBend[0]), float(MEADOW.fanBend[1]), pow(max(b1, 1e-5), 1.6)))).add(B.xy);
    // (a far tussock stands nearly upright: splayed as wide as a near tuft, each one drew a little crown on the slope)
    const bendLen = length(bendV);
    const bm = min(bendLen, 1.5).mul(ridge ? MEADOW.ridgeBend : 1);
    const bd = bendV.div(max(bendLen, 1e-4));
    const bd3 = vec3(bd.x, 0, bd.y);
    // cubic Bezier spine in the (bend, up) plane: straight from the root, curving over to the tip
    // For segs===1 (ridge), t is strictly 0 (root) or 1 (tip): bz = p3*t and dz = select(t>0.5, (p3-p2)*3, p1*3) exactly!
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
    // leaves of a tuft rise from a root a few centimetres across, not one point
    const rootSpread = n > 1 ? vec3(cos(b1.mul(6.283)), 0, sin(b1.mul(6.283))).mul(b2.mul(ridge ? C.z.mul(1.54) : float(MEADOW.tuftRoot))) : vec3(0, 0, 0);
    const spine = root.add(rootSpread).add(bd3.mul(bz.x.mul(leafH))).add(vec3(0, bz.y.mul(leafH), 0));
    // the leaf's face: square to its bend, turned partway toward the lens so none is seen edge-on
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
    // needle taper; a leaf keeps to about half a pixel as it recedes, so the far sward is strokes, not shimmer
    const camD = length(camToRoot);
    const wLeaf = select(lead, float(1), mix(float(0.72), float(1), b3));
    const halfW: N = max(C.z.mul(wLeaf), camD.mul(meadowFrame.pxAngle).mul(ridge ? MEADOW.ridgeMinPx : far ? 0.7 : 0.45)).mul(smoothstep(0, 0.02, tuftH));
    // (and tips of different cuts: some needle-fine, some broad almost to the end)
    // For segs===1 (ridge), t===0 has u===1 -> prof===0.85, and t===1 has side===0 -> skips pow() on all ridge verts
    const prof = L.segs === 1 ? float(0.85) : pow(max(u, 1e-5), mix(float(MEADOW.fanTip[0]), float(MEADOW.fanTip[1]), b3)).mul(t.mul(0.5).add(0.85));
    const wpos = spine.add(ax3.mul(side.mul(halfW).mul(prof)));
    m.positionNode = wpos;

    // rounded cross-section: the two halves' normals turned +-bladeRound about the spine
    // Guard cross(ax3, tan3) for blades laid flat into XZ by tyre furrow/wake (avoids normalize(0)=NaN on Metal).
    const tanRaw = bd3.mul(dz.x).add(vec3(0, dz.y, 0)).add(vec3(0, 1e-4, 0));
    const tan3 = tanRaw.div(max(length(tanRaw), 1e-4));
    const nfRaw = cross(ax3, tan3);
    const nfLen = length(nfRaw);
    let nf: N = select(nfLen.greaterThan(1e-4), nfRaw.div(max(nfLen, 1e-4)), vec3(0, 1, 0));
    const camToW = cameraPosition.sub(wpos);
    const toEye = far ? camToRoot.div(max(camD, 0.001)) : camToW.div(max(length(camToW), 1e-4));
    nf = nf.mul(sign(dot(nf, toEye)).add(0.001));
    const rr = (MEADOW.bladeRound * Math.PI) / 180;
    const cosRR = Math.cos(rr), sinRR = Math.sin(rr);

    const furrow: N = F.z, part: N = F.w;
    const s = max(mix(saturate(bz.y.mul(leafH).div(max(tuftH, 0.04))), t.mul(0.45).add(0.4), furrow), ridge ? mix(float(MEADOW.ridgeFloor), float(tweak('ridge_farfloor', MEADOW.ridgeFarFloor)), smoothstep(MEADOW.ridgeFarAt[0], MEADOW.ridgeFarAt[1], camD)) : float(far ? tweak('grass_farfloor', MEADOW.farLeafFloor) : MEADOW.leafFloor));
    const light: N = E.z;
    const vis: N = tweak('grass_novis', 0) ? float(1) : ridge ? E.x : mix(E.x, E.y, smoothstep(0.1, 0.9, s));
    const lv = far ? MEADOW.leafVary : MEADOW.leafVaryNear;
    const nearBodyVal = tweak('grass_nearbody', MEADOW.nearBody);
    const nearTipVal = tweak('grass_neartip', MEADOW.nearTip);
    const nb0 = tweak('grass_nb0', MEADOW.nearBodyAt[0]);
    const nb1 = tweak('grass_nb1', MEADOW.nearBodyAt[1]);
    const farLiftVal = tweak('grass_farlift', MEADOW.shellFarLift);
    const lift0 = tweak('grass_lift0', MEADOW.shellFarLiftAt[0]);
    const lift1 = tweak('grass_lift1', MEADOW.shellFarLiftAt[1]);

    // Branch on vis so shadowed vertices skip the full sunlit canopy stack and sunlit vertices skip shade
    const leafCol = Fn(() => {
      const lit = vec3(0, 0, 0).toVar();
      If(vis.greaterThan(0.001), () => {
        // nf and ax3 are orthonormal and side is in {-1, 0, +1}, so dot(normalize(nf*cosRR + ax3*side*sinRR), sunDir) needs no rsqrt!
        const nfSun = dot(nf, sunDirNode);
        const nrSun = select(abs(side).greaterThan(0.5), nfSun.mul(cosRR).add(dot(ax3, sunDirNode).mul(side.mul(sinRR))), nfSun);
        const wrap = saturate(nrSun.mul(0.6).add(0.45));
        const face = mix(float(1), mix(float(0.7), float(1.22), wrap), MEADOW.bladeFace);
        const offT = spine.sub(root).div(max(tuftH, 0.05));
        const tuftN = normalize(vec3(offT.x.mul(1.5), offT.y.mul(0.9).add(0.35), offT.z.mul(1.5)));
        const tuftLit = mix(float(MEADOW.tuftShade[0]), float(MEADOW.tuftShade[1]), smoothstep(-0.25, 0.75, dot(tuftN, sunDirNode)));
        const tone: N = D.xyz;
        const clump = vec4(F.x, 0, F.y, 0);
        let c: N = canopyAt(s.mul(MEADOW.leafTop), tone).mul(D.w).mul(mix(float(lv[0]), float(lv[1]), pow(max(b3, 1e-5), 1.3)));
        if (!far) c = c.mul(mix(float(MEADOW.tuftFlank[0]), float(MEADOW.tuftFlank[1]), smoothstep(-0.7, 0.7, dot(bd, SUN_XZ_N))));
        if (!far) c = mix(c, col(MEADOW.glint), step(float(1 - MEADOW.glintShare), hash(fi.mul(7).add(bid).add(L.salt + 99013))).mul(smoothstep(0.3, 0.9, t)).mul(MEADOW.glintAmt));
        if (ridge) c = mix(c.mul(MEADOW.ridgeBody), col(MEADOW.ridgeTip), smoothstep(0.5, 0.95, t).mul(MEADOW.ridgeTipAmt));
        c = c.mul(domeLight(clump, pow(max(s, 1e-5), 1.3))).mul(face).mul(tuftLit);
        if (!ridge) c = c.mul(mix(mix(vec3(...MEADOW.nearBodyTint).mul(mix(float(MEADOW.nearBodyClose), float(nearBodyVal), smoothstep(MEADOW.nearBodyCloseAt[0], MEADOW.nearBodyCloseAt[1], camD))), mix(vec3(1, 1, 1), vec3(...MEADOW.nearBodyTint), 0.6).mul(nearTipVal), smoothstep(MEADOW.nearBodyTip[0], MEADOW.nearBodyTip[1], s)), vec3(1, 1, 1), smoothstep(nb0, nb1, camD)));
        const up = smoothstep(0.5, 1.0, s);
        c = mix(c, col(MEADOW.driftGlow), D.z.mul(up).mul(far ? MEADOW.leafGlow * 0.6 : MEADOW.leafGlow));
        c = c.mul(mix(vec3(1, 1, 1), vec3(...MEADOW.patchLift), D.z.mul(smoothstep(0.03, 0.4, s))));
        c = mix(c, max(c, col(MEADOW.patchFloor)), D.z.mul(smoothstep(0.0, 0.25, s)).mul(MEADOW.patchFloorAmt).mul(smoothstep(MEADOW.patchFloorAt[0], MEADOW.patchFloorAt[1], camD)));
        const gust: N = E.w;
        const Vin = toEye.negate();
        c = c.add(col(MEADOW.gust).mul(MEADOW.gustGain).mul(gust).mul(up));
        c = c.add(translucency(Vin, gust).mul(up).mul(smoothstep(0.55, 1, t)));
        c = mix(c, col(MEADOW.trail), furrow.mul(MEADOW.trailDark).mul(float(1).sub(t.mul(MEADOW.trailTipLit))));
        c = c.mul(float(1).sub(part.mul(MEADOW.shoulderShade))).mul(float(1).sub(furrow.mul(MEADOW.trenchShade).mul(0.6)));
        const bloomK: N = far ? C.y.mul(smoothstep(0.2, 0.7, t)) : float(0);
        const fMass: N = far ? mix(vec3(1, 1, 1), vec3(...MEADOW.farMassTint), C.x) : vec3(1, 1, 1);
        lit.assign(mix(farGold(c.mul(light), camD, skim(abs(toEye.y))).mul(fMass), col(MEADOW.farBloom).mul(light), bloomK).mul(mix(float(1), float(farLiftVal), smoothstep(lift0, lift1, camD))));
      });
      const shade = vec3(0, 0, 0).toVar();
      If(vis.lessThan(0.999), () => {
        const skyK = mix(float(MEADOW.shadeVary[0]), float(MEADOW.shadeVary[1]), saturate(b3.mul(0.5).add(saturate(D.w.sub(MEADOW.tuftVary[0]).div(MEADOW.tuftVary[1] - MEADOW.tuftVary[0])).mul(0.5))));
        // ax3 is horizontal (ax3.y === 0) and orthogonal to unit nf, so nr.y === nf.y * (|side| > 0.5 ? cosRR : 1)
        const nrY = nf.y.mul(select(abs(side).greaterThan(0.5), float(cosRR), float(1)));
        const skyUp = saturate(nrY.mul(0.5).add(0.5));
        shade.assign(fieldShadow(s).mul(light.mul(0.4).add(0.6)).mul(ridge ? skyK.mul(t.mul(0.42).add(0.96)) : skyK).mul(skyUp.mul(0.4).add(0.8)).mul(float(1).sub(furrow.mul(MEADOW.trailShadeDark))));
      });
      const blade = mix(shade, lit, vis);
      if (!ridge) return blade;
      // Match the terrain underneath as hill crests dissolve into valley haze (hazeTransmit precomputed per tuft in E.y).
      const dir = toEye.negate();
      const hill = mix(farMeadowColor(dir), blade, E.y).toVar();
      If(aerialUniforms.endlessMist.greaterThan(0.5), () => {
        hill.assign(mix(hill, hazeColor(dir), endlessVeil(root)));
      });
      return hill;
    })();
    const vCol: N = varying(leafCol, 'vLeafCol');
    m.colorNode = vCol;
    if (QUALITY.useMrt) {
      const vRel: N = varying(wpos.sub(cameraPosition), 'vLeafRel');
      m.mrtNode = mrt({ gbuf: vec4(vRel, 1), nrm: vec4(0.5, 1, 0.5, 1) });
    }
    return m;
  }

  private flowerMaterial(_L: LayerSpec, bufs: N[]) {
    const m = new MeshBasicNodeMaterial();
    m.side = DoubleSide;
    // soft petal rims, resolved by the MSAA samples on desktop and smooth alpha blending on mobile
    m.alphaToCoverage = QUALITY.msaa > 1;
    if (QUALITY.msaa <= 1) {
      m.transparent = true;
      m.depthWrite = false;
    }
    const [A, B, C, D] = bufs.map((b) => b.toAttribute()) as N[];
    const fiF: N = D.w;
    const cushion: N = C.z;
    const uvA = attribute('bladeUV', 'vec2');
    const head: N = A.xyz;
    const width: N = A.w;
    const dc: N = C.xy;
    // head tilted 55% toward the camera
    const up = vec3(0, 1, 0);
    const toCRaw = vec3(dc.x, 0.0, dc.y);
    const toC = toCRaw.div(max(length(toCRaw), 1e-4));
    // heads face mostly up, some tipped toward the lens: broad low marks, not a field of discs
    // a single head lies mostly face-up; a knot is a clump of heads on stems of different heights,
    // so from the side it has height: it turns to the lens (laid flat on the canopy, the knots and
    // patches of a skimmed slope squashed into parallel streaks)
    // (each tipped its own way, not all toward the lens: the same flat oval repeated at one angle read as stamped discs)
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
    // a soft golden eye near the lens, petals paling to the rim (resolved per pixel)
    const vPetal: N = varying(D.xyz, 'vFlowerCol');
    const vEye: N = varying(col(MEADOW.daisyCenter).mul(C.w.mul(0.8).add(0.2)), 'vFlowerEye');
    const vR: N = varying(length(uvA), 'vFlowerR');
    const vCentre: N = varying(B.z, 'vFlowerCentre');
    // a head in cast shadow is a soft dim accent, not a hard disc
    // (a knot in shade all but vanishes: the shaded slope stays quiet)
    const vCover: N = varying(B.w.mul(mix(mix(float(MEADOW.headShadeCover), float(MEADOW.cushionShadeCover), C.z), float(1), C.w)), 'vFlowerCover');
    const vCushion: N = varying(cushion, 'vFlowerCushion');
    const vLightF: N = varying(C.w.mul(0.75).add(0.25), 'vFlowerLight');
    const vUV: N = varying(uvA, 'vFlowerUV');
    const vSeed: N = varying(hash(fiF.add(17)).mul(40), 'vFlowerSeed');
    const vWorld: N = varying(wpos, 'vFlowerWorld');
    m.colorNode = Fn(() => {
      const rr: N = vR;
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
        const aFar: N = float(1).sub(smoothstep(0.55, 0.85, lob)).mul(vCover).mul(float(1).sub(faceK.mul(MEADOW.flowerFaceThin)));
        const aBase = mix(aHead, aFar, vCushion).toVar();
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
        outA.assign(aBase);
      });
      if (QUALITY.msaa <= 1) {
        If(outA.lessThan(0.02), () => { Discard(); });
      }
      return vec4(outCol, outA);
    })();
    if (QUALITY.useMrt) {
      m.mrtNode = mrt({ gbuf: vec4(vWorld.sub(cameraPosition), 1) });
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

  /** Run the per-tuft passes (plus optional shell vertex compute) in a single compute submission. */
  compute(renderer: WebGPURenderer, extra?: N) {
    if (!this.layers.length && !extra) return;
    if (!this.computeList) {
      this.computeList = [
        ...(extra ? [extra] : []),
        ...this.layers.map((l) => l.reset),
        ...this.layers.map((l) => l.compute),
      ];
    }
    renderer.compute(this.computeList);
  }

  /** Indirect draws are invisible to `renderer.info`; the caller adds them back for honest telemetry. */
  get indirectDraws() { return this.meshes.length; }

  dispose() {
    const mats = new Set<MeshBasicNodeMaterial>();
    for (const m of this.meshes) {
      m.geometry.dispose();
      if (m.material) mats.add(m.material as MeshBasicNodeMaterial);
    }
    for (const mat of mats) mat.dispose();
  }
}
