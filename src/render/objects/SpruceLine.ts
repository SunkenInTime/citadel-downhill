// Closest belt of the forest. A real trunk and overlapping whorls of
// drooping boughs survive uphill views and gaps between neighbouring trees.
// The boundary with the baked copses is geographical, never camera-relative.
import {
  BufferGeometry, DoubleSide, DynamicDrawUsage, Float32BufferAttribute, Frustum,
  InstancedMesh, Matrix4, MeshBasicNodeMaterial, Sphere, type Camera,
} from 'three/webgpu';
import {
  attribute, cameraPosition, dot, float, mix, normalLocal, normalize, positionWorld,
  saturate, sin, smoothstep, varying, vec3,
} from 'three/tsl';
import { mulberry32 } from '../../core/rng';
import { PINES } from '../../config/horizonLook';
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
  for (let level = 0; level < 11; level++) {
    const u = level / 11, top = level === 10;
    const h = 2.35 + 14 * u + (rng() - 0.5) * 0.72;
    const span = (1 - u) ** 0.76 * (3.95 + rng() * 0.88);
    const n = 9 - Math.floor(u * 4);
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
  private readonly trees: number[] = [];
  private readonly frustum = new Frustum();
  private readonly bounds = new Sphere();
  private readonly mat = new Matrix4();

  constructor(sites: number[]) {
    const rand = mulberry32(5317);
    for (let i = 0; i < sites.length; i += 4) {
      const [x, z, yaw, scale] = sites.slice(i, i + 4);
      const count = 2 + Math.floor(rand() * 2);
      for (let j = 0; j < count; j++) {
        const a = yaw + j * 2.4;
        const r = j === 0 ? 0 : (3.8 + rand() * 3.4) * scale;
        const s = scale * (j === 0 ? 1 : 0.47 + rand() * 0.48);
        this.trees.push(x + Math.cos(a) * r, z + Math.sin(a) * r, a, s, s * (0.65 + rand() * 0.56));
      }
    }
    this.mesh = new InstancedMesh(spruce(), needles(), this.trees.length / 5);
    this.mesh.name = 'Rim spruces';
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  }

  update(cam: Camera, hf: Heightfield) {
    const { trees, mesh, mat, bounds, frustum } = this;
    const len = PINES.tileZ, center = cam.position.z - len * 0.22;
    frustum.setFromProjectionMatrix(mat.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), cam.coordinateSystem);
    mesh.count = 0;
    for (let i = 0; i < trees.length; i += 5) {
      const x = trees[i], turn = Math.round((center - trees[i + 1]) / len);
      const z = trees[i + 1] + turn * len;
      const fade = Math.min(1, Math.max(0, (len / 2 - Math.abs(z - center) - 40) / 180));
      if (!fade) continue;
      const h = trees[i + 3] * fade, w = trees[i + 4] * fade;
      const y = hf.heightAt(x, z) - h * 0.25;
      bounds.center.set(x, y + 8 * h, z);
      bounds.radius = 12 * h;
      if (!frustum.intersectsSphere(bounds)) continue;
      const a = trees[i + 2] + turn * 2.39996;
      const co = Math.cos(a) * w, si = Math.sin(a) * w;
      mat.set(co, 0, si, x, 0, h, 0, y, -si, 0, co, z, 0, 0, 0, 1);
      mesh.setMatrixAt(mesh.count++, mat);
    }
    mesh.visible = mesh.count > 0;
    if (mesh.visible) {
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
