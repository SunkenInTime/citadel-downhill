// Closest belt of the forest. A real trunk and overlapping whorls of
// drooping boughs survive uphill views and gaps between neighbouring trees.
// The boundary with the baked copses is geographical, never camera-relative.
import {
  BufferGeometry, DoubleSide, Float32BufferAttribute,
  InstancedMesh, MeshBasicNodeMaterial, type Camera,
} from 'three/webgpu';
import {
  attribute, cameraPosition, dot, float, mix, normalLocal, normalize, positionWorld,
  saturate, sin, smoothstep, varying, vec3,
} from 'three/tsl';
import { mulberry32 } from '../../core/rng';
import { PINES } from '../../config/horizonLook';
import { QUALITY } from '../../config/quality';
import type { Heightfield } from '../../world/Heightfield';
import { col } from '../tsl/palette';
import { endlessVeil, hazeColor, hazeTransmit } from '../tsl/aerial';
import { farMeadowColor, skyColor } from '../tsl/skyColor';
import { sunDirNode } from '../tsl/sunVisibility';

function spruce() {
  const rng = mulberry32(1723);
  const xyz: number[] = [], normal: number[] = [], pigment: number[] = [], indices: number[] = [];
  const vert = (angle: number, r: number, h: number, pitch: number, light: number, bark = 0) => {
    const x = Math.cos(angle), z = Math.sin(angle);
    normal.push(x, pitch, z);
    xyz.push(x * r, h, z * r);
    pigment.push(light, bark);
    return xyz.length / 3 - 1;
  };
  // Trunk extends below the root so the tree seats on a steep bank.
  for (let j = 0; j < 6; j++) {
    const a = j * Math.PI / 3, next = ((j + 1) % 6) * 2;
    const k = vert(a, 0.2, -1.5, 0, 0.6, 1);
    vert(a, 0.086, 13, 0, 0.82, 1);
    indices.push(k, k + 1, next, next, k + 1, next + 1);
  }
  const levels = QUALITY.mobile ? 6 : 11;
  const maxBranches = QUALITY.mobile ? 6 : 9;
  for (let level = 0; level < levels; level++) {
    const u = level / levels, top = level === levels - 1;
    const h = 2.35 + 14 * u + (rng() - 0.5) * 0.72;
    const span = (1 - u) ** 0.76 * (3.95 + rng() * 0.88);
    const n = maxBranches - Math.floor(u * (QUALITY.mobile ? 2 : 4));
    const phase = level * 2.39996;
    const core = vert(phase, 0.035, top ? 18.3 : h + 4.35 - u, 1.6, 0.89 + u * 0.24);
    const first = core + 1;
    for (let j = 0; j < n; j++) {
      const a = phase + (j + rng() * 0.24) * 2 * Math.PI / n;
      const r = span * (0.8 + 0.38 * rng());
      const y = h + (rng() - 0.5) * 0.98;
      const k = vert(a, r * 0.58, y + 0.53, 0.16, 0.33 + rng() * 0.29);
      const mid = a + Math.PI / n;
      vert(mid, r * 0.66, y + 0.95, 0.51, 0.73 + rng() * 0.28);
      vert(mid + 0.16, r, y - 0.47 - rng() * 0.51, 0.29, 0.6 + 0.45 * rng());
      const next = j === n - 1 ? first : k + 3;
      indices.push(core, k, k + 1, core, k + 1, next, k, k + 2, k + 1, k + 1, k + 2, next);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(xyz, 3));
  g.setAttribute('normal', new Float32BufferAttribute(normal, 3));
  g.setAttribute('needle', new Float32BufferAttribute(pigment, 2));
  g.setIndex(indices);
  return g;
}

function spruceFar() {
  const rng = mulberry32(1723);
  const xyz: number[] = [], normal: number[] = [], pigment: number[] = [], indices: number[] = [];
  const vert = (angle: number, r: number, h: number, pitch: number, light: number, bark = 0) => {
    const x = Math.cos(angle), z = Math.sin(angle);
    normal.push(x, pitch, z);
    xyz.push(x * r, h, z * r);
    pigment.push(light, bark);
    return xyz.length / 3 - 1;
  };
  // 3-sided trunk (6 tris), matching root/crown extents of full spruce.
  for (let j = 0; j < 3; j++) {
    const a = (j * 2 * Math.PI) / 3, next = ((j + 1) % 3) * 2;
    const k = vert(a, 0.2, -1.5, 0, 0.6, 1);
    vert(a, 0.086, 13, 0, 0.82, 1);
    indices.push(k, k + 1, next, next, k + 1, next + 1);
  }
  // 5 overlapping whorls (4, 4, 3, 3, 3 branches = 68 tris; 74 tris total) matching silhouette height & width.
  const levels = 5;
  for (let level = 0; level < levels; level++) {
    const u = (level / (levels - 1)) * (10 / 11), top = level === levels - 1;
    const h = 2.35 + 14 * u + (rng() - 0.5) * 0.72;
    const span = (1 - u) ** 0.76 * (4.1 + rng() * 0.9);
    const n = level < 2 ? 4 : 3;
    const phase = level * 2.39996;
    const core = vert(phase, 0.035, top ? 18.3 : h + 4.35 - u, 1.6, 0.89 + u * 0.24);
    const first = core + 1;
    for (let j = 0; j < n; j++) {
      const a = phase + (j + rng() * 0.24) * 2 * Math.PI / n;
      const r = span * (0.82 + 0.36 * rng());
      const y = h + (rng() - 0.5) * 0.98;
      const k = vert(a, r * 0.58, y + 0.53, 0.16, 0.33 + rng() * 0.29);
      const mid = a + Math.PI / n;
      vert(mid, r * 0.66, y + 0.95, 0.51, 0.73 + rng() * 0.28);
      vert(mid + 0.16, r, y - 0.47 - rng() * 0.51, 0.29, 0.6 + 0.45 * rng());
      const next = j === n - 1 ? first : k + 3;
      indices.push(core, k, k + 1, core, k + 1, next, k, k + 2, k + 1, k + 1, k + 2, next);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(xyz, 3));
  g.setAttribute('normal', new Float32BufferAttribute(normal, 3));
  g.setAttribute('needle', new Float32BufferAttribute(pigment, 2));
  g.setIndex(indices);
  return g;
}

function needles() {
  const m = new MeshBasicNodeMaterial();
  m.side = DoubleSide;
  const needle = attribute('needle', 'vec2');
  const h = saturate(attribute('position', 'vec3').y.div(18));
  const N = normalize(normalLocal);
  const light = smoothstep(-0.25, 0.91, dot(N, sunDirNode));
  // Stand colour drifts over tens of metres, with a little yellow-green
  // caught on the tips of the high branches.
  const cool = sin(positionWorld.x.mul(0.055).add(positionWorld.z.mul(0.101))).mul(0.5).add(0.5);
  const dark = mix(col(PINES.shade), col(PINES.skyFill), cool.mul(0.62));
  const face = mix(col(PINES.lit), col(PINES.rim), h.mul(light).mul(0.88));
  const tint = mix(vec3(1.25, 1.12, 0.9), vec3(0.61, 0.94, 1.55), cool);
  const leaf = mix(dark, face.mul(tint), light.mul(h.mul(0.54).add(0.46)));
  const c = mix(leaf, col(PINES.bark), needle.y).mul(needle.x).mul(h.mul(0.46).add(0.77));
  const dir = normalize(positionWorld.sub(cameraPosition));
  const far = mix(farMeadowColor(dir), skyColor(dir), 0.3);
  const air = float(1).sub(hazeTransmit(positionWorld)).mul(PINES.air);
  m.colorNode = varying(mix(mix(c, far, air), hazeColor(dir), endlessVeil(positionWorld)), 'vSpruce');
  return m;
}

export class SpruceLine {
  readonly mesh: InstancedMesh;
  readonly farMesh: InstancedMesh;
  private readonly trees: Float32Array;
  private readonly treeCount: number;
  private readonly lastTurn: Int32Array;
  private readonly cachedBaseY: Float32Array;
  private readonly cachedCos: Float32Array;
  private readonly cachedSin: Float32Array;
  private lastHf: Heightfield | null = null;
  private lastHfVer = -1;
  private lastCamX = NaN;
  private lastCamZ = NaN;

  constructor(sites: number[]) {
    const rand = mulberry32(5317);
    const list: number[] = [];
    for (let i = 0; i < sites.length; i += 4) {
      const [x, z, yaw, scale] = sites.slice(i, i + 4);
      const count = 2 + Math.floor(rand() * 2);
      for (let j = 0; j < count; j++) {
        const a = yaw + j * 2.4;
        const r = j === 0 ? 0 : (3.8 + rand() * 3.4) * scale;
        const s = scale * (j === 0 ? 1 : 0.47 + rand() * 0.48);
        list.push(x + Math.cos(a) * r, z + Math.sin(a) * r, a, s, s * (0.65 + rand() * 0.56));
      }
    }
    this.trees = new Float32Array(list);
    this.treeCount = list.length / 5;
    this.lastTurn = new Int32Array(this.treeCount).fill(-0x7fffffff);
    this.cachedBaseY = new Float32Array(this.treeCount);
    this.cachedCos = new Float32Array(this.treeCount);
    this.cachedSin = new Float32Array(this.treeCount);
    const cap = Math.ceil(this.treeCount / QUALITY.spruceStep);
    const mat = needles();
    this.mesh = new InstancedMesh(spruce(), mat, cap);
    this.mesh.name = 'Rim spruces';
    this.mesh.frustumCulled = false;
    this.farMesh = new InstancedMesh(spruceFar(), mat, cap);
    this.farMesh.name = 'Rim spruces (far)';
    this.farMesh.frustumCulled = false;
  }

  update(cam: Camera, hf: Heightfield) {
    const { trees, treeCount, mesh, farMesh, lastTurn, cachedBaseY, cachedCos, cachedSin } = this;
    const hfChanged = hf !== this.lastHf || hf.version !== this.lastHfVer;
    if (hfChanged) {
      lastTurn.fill(-0x7fffffff);
      this.lastHf = hf;
      this.lastHfVer = hf.version;
    }
    const camX = cam.position.x, camY = cam.position.y, camZ = cam.position.z;
    // Horizon spruces are 100-900 m away: only re-bucket & upload when camera moves >= 24 m (or heightfield changes)
    // instead of uploading 115 KB via writeBuffer every single frame (which overflowed Dawn Wire's 8 MiB ring!).
    if (!hfChanged && Number.isFinite(this.lastCamZ) && Math.abs(camZ - this.lastCamZ) < 24 && Math.abs(camX - this.lastCamX) < 24) {
      return;
    }
    this.lastCamX = camX;
    this.lastCamZ = camZ;
    const len = PINES.tileZ, halfLen = len * 0.5, invLen = 1 / len;
    const center = camZ - len * 0.22;
    const farDist = QUALITY.mobile ? 260 : 380;
    const farDistSq = farDist * farDist;
    const nearOut = mesh.instanceMatrix.array as Float32Array;
    const farOut = farMesh.instanceMatrix.array as Float32Array;
    const step = QUALITY.spruceStep;
    const widthScale = QUALITY.spruceWidthScale;
    let nearCount = 0, farCount = 0;
    for (let t = 0; t < treeCount; t += step) {
      const i = t * 5;
      const tz = trees[i + 1];
      const turn = Math.round((center - tz) * invLen);
      const z = tz + turn * len;
      if (z > camZ + 120) continue;
      const dz = z - center;
      const distZ = dz < 0 ? -dz : dz;
      const rawFade = (halfLen - distZ - 40) * (1 / 180);
      if (rawFade <= 0) continue;
      const fade = rawFade >= 1 ? 1 : rawFade;
      const x = trees[i];
      const h = trees[i + 3] * fade;
      let baseY: number;
      if (lastTurn[t] === turn) {
        baseY = cachedBaseY[t];
      } else {
        baseY = hf.heightAt(x, z);
        const a = trees[i + 2] + turn * 2.39996;
        cachedBaseY[t] = baseY;
        cachedCos[t] = Math.cos(a);
        cachedSin[t] = Math.sin(a);
        lastTurn[t] = turn;
      }
      const y = baseY - h * 0.25;
      const cy = y + 8 * h;
      const w = trees[i + 4] * fade * widthScale;
      const co = cachedCos[t] * w, si = cachedSin[t] * w;
      const dx = x - camX, dy = cy - camY, dzc = z - camZ;
      const isFar = dx * dx + dy * dy + dzc * dzc >= farDistSq;
      const out = isFar ? farOut : nearOut;
      const o = (isFar ? farCount++ : nearCount++) * 16;
      out[o] = co; out[o + 1] = 0; out[o + 2] = -si; out[o + 3] = 0;
      out[o + 4] = 0; out[o + 5] = h; out[o + 6] = 0; out[o + 7] = 0;
      out[o + 8] = si; out[o + 9] = 0; out[o + 10] = co; out[o + 11] = 0;
      out[o + 12] = x; out[o + 13] = y; out[o + 14] = z; out[o + 15] = 1;
    }
    mesh.count = nearCount;
    mesh.visible = nearCount > 0;
    if (mesh.visible) {
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, nearCount * 16);
      mesh.instanceMatrix.needsUpdate = true;
    }
    farMesh.count = farCount;
    farMesh.visible = farCount > 0;
    if (farMesh.visible) {
      farMesh.instanceMatrix.clearUpdateRanges();
      farMesh.instanceMatrix.addUpdateRange(0, farCount * 16);
      farMesh.instanceMatrix.needsUpdate = true;
    }
  }
}
