import { BufferAttribute, DoubleSide, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Mesh, MeshBasicNodeMaterial, Object3D, Sphere, type BufferGeometry, type Vector3 } from 'three/webgpu';
import { attribute, cameraPosition, dot, float, frameGroup, length, max, mix, normalize, normalWorld, positionLocal, positionWorld, sin, smoothstep, uniform, uv, varying, vec3 } from 'three/tsl';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { REGALIA } from '../../config/look';
import { QUALITY } from '../../config/quality';
import { hash2 } from '../../core/rng';
import type { Course } from '../../world/Course';
import { sunDirNode } from '../tsl/sunVisibility';
import { applyAerial } from '../tsl/aerial';
import { col } from '../tsl/palette';

// Each port describes an elliptical turn over the open valley. The nose (+X in
// the model) follows its tangent, so the sails go edge-on before it turns back.
const ports: readonly [number, number, number, number, number, number][] = [
  // [centre x, altitude, centre z, turn radius, scale, initial phase]
  [-166, 342, -279, 147, 1.18, 0.46],
  [-306, 377, -471, 128, 0.67, 0.41],
  [-413, 419, -565, 152, 0.91, 0.27],
  [-183, 309, -1020, 136, 1.12, -1.3],
  [-350, 313, -1150, 150, 0.68, -1.6],
  [-137, 221, -1730, 116, 1, -2.3],
  [-328, 240, -1960, 161, 0.77, 1.5],
  [-248, 312, -2770, 100, 1.08, 0.62],
  [-362, 171, -2920, 142, 0.7, 0.42],
  [-393, 154, -2985, 131, 0.62, 0.21],
];

// Only the blue canvas takes dye. Keep the foil, rigging and ivory silk.
const pigments = [
  [0.09, 0.24, 1], [0.025, 0.65, 0.62], [0.08, 0.43, 0.95], [0.47, 0.14, 0.93], [1, 0.095, 0.075],
];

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

export class Skyships {
  readonly mesh: InstancedMesh | undefined;
  private pose = new Object3D();
  private clock = uniform(0).setGroup(frameGroup);
  private readonly dye = new InstancedBufferAttribute(new Float32Array(ports.length * 3), 3).setUsage(DynamicDrawUsage);
  private readonly lastDyeIdx = new Int8Array(ports.length).fill(-1);
  private lastDyeSeed = NaN;
  private baseRadius = 25;
  private nearCount = 0;
  private farCount = 0;
  private isFar = false;
  private lodInit = false;
  private readonly boundSphere = new Sphere();

  constructor(model?: GLTF) {
    const hull = model?.scene.children.find((o): o is Mesh => o instanceof Mesh);
    if (!hull) return;
    const m = new MeshBasicNodeMaterial();
    m.side = DoubleSide;
    // TEXCOORD_0 stores metres from the pennant pin and the phase of that
    // ribbon. The hull and rigging have zero weight. The wave travels aft.
    const d = uv().x;
    const phase = d.mul(0.76).add(uv().y).sub(this.clock.mul(4.6));
    const lift = sin(phase).add(sin(phase.mul(1.9)).mul(0.26)).mul(d).mul(0.055);
    m.positionNode = positionLocal.add(vec3(0, lift, lift.mul(0.36)));
    const N = normalize(normalWorld);
    const sun = dot(N, sunDirNode);
    const wrap = smoothstep(-0.21, 0.55, sun);
    const fill = mix(col(REGALIA.sailShade), col(REGALIA.sailSky), N.y.mul(0.5).add(0.5));
    const light = mix(fill, col(REGALIA.sailSun).mul(1.24), wrap);
    const eye = positionWorld.sub(cameraPosition);
    const rim = smoothstep(0.68, 1, float(1).sub(dot(N, normalize(eye)).abs()));
    const paint = attribute('color', 'vec4').rgb;
    const canvas = smoothstep(0.036, 0.21, paint.b.sub(paint.r)).mul(float(1).sub(smoothstep(0.16, 0.44, paint.r)));
    const coloured = attribute('fleetDye', 'vec3').mul(paint.b).add(paint.r.mul(0.37));
    const silk = varying(mix(paint, coloured, canvas)).mul(light);
    m.colorNode = applyAerial(silk.add(rim.mul(max(sun, 0)).mul(0.33)), positionWorld, float(0.36));
    m.alphaToCoverage = QUALITY.msaa > 1;
    if (QUALITY.msaa <= 1) m.alphaTest = 0.25;
    m.opacityNode = float(1).sub(smoothstep(770, 1200, length(eye)));
    hull.geometry.computeBoundingSphere();
    this.baseRadius = hull.geometry.boundingSphere?.radius ?? 25;
    hull.geometry.setAttribute('fleetDye', this.dye);
    this.mesh = new InstancedMesh(hull.geometry, m, ports.length);
    this.mesh.name = 'Vesper';
    this.mesh.frustumCulled = true;
    this.mesh.boundingSphere = this.boundSphere;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  }

  /** Append a ~4K-tri Meshopt LOD range for skyships beyond 320 m. */
  async prepareDistanceMeshes() {
    if (!MeshoptSimplifier.supported || !this.mesh) return;
    const g = this.mesh.geometry;
    if (!g.index || g.index.count < 3000) return;
    await MeshoptSimplifier.ready;
    const src = g.index.array;
    const count = src.length;
    const tris = Math.floor(count / 3);
    const [far] = MeshoptSimplifier.simplify(
      new Uint32Array(src), positionsFloat32(g), 3,
      3 * Math.max(12, Math.floor(tris * 0.12)), 0.45, ['Permissive', 'Prune', 'ErrorAbsolute'],
    );
    if (!far.length || far.length >= count * 0.85) return;
    const indices = src instanceof Uint16Array ? new Uint16Array(count + far.length) : new Uint32Array(count + far.length);
    indices.set(src, 0);
    indices.set(far, count);
    g.setIndex(new BufferAttribute(indices, 1));
    g.setDrawRange(0, count);
    this.nearCount = count;
    this.farCount = far.length;
  }

  update(course: Course, eye: Vector3, time: number) {
    const mesh = this.mesh;
    if (!mesh) return;
    this.clock.value = time;
    const pose = this.pose;
    const seed = course.spine?.recipe.seed ?? course.seed;
    if (seed !== this.lastDyeSeed) {
      this.lastDyeIdx.fill(-1);
      this.lastDyeSeed = seed;
    }
    let count = 0;
    let dyeDirty = false;
    let minDistSq = Infinity;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const flight = (x: number, y: number, z: number, radius: number, scale: number, phase: number) => {
      if (Math.abs(z - eye.z) > 1330) return;
      // Identity follows the home port, never the visible instance index.
      const key = Math.round(z);
      const hull = hash2(key, 52, seed);
      const cruise = 3.4 + 1.86 * hull;
      const a = phase + time * cruise / radius;
      const u = Math.sin(a), v = Math.cos(a);
      pose.position.set(x + radius * u, y + 3 * Math.sin(time * 0.2 + phase * 4), z - radius * 0.42 * v);
      const distSq = pose.position.distanceToSquared(eye);
      if (distSq > 1260 ** 2) return;
      if (distSq < minDistSq) minDistSq = distSq;
      pose.rotation.set(-0.054 * u, Math.atan2(-0.42 * u, v), 0.023 * Math.cos(time * 0.2 + phase * 4), 'YXZ');
      const long = 0.91 + hull * 0.2;
      const sy = 1.1 - 0.19 * hull;
      pose.scale.set(scale * long, scale * sy, scale);
      const pad = this.baseRadius * scale * Math.max(long, sy, 1) + 4;
      const px = pose.position.x, py = pose.position.y, pz = pose.position.z;
      if (px - pad < minX) minX = px - pad;
      if (px + pad > maxX) maxX = px + pad;
      if (py - pad < minY) minY = py - pad;
      if (py + pad > maxY) maxY = py + pad;
      if (pz - pad < minZ) minZ = pz - pad;
      if (pz + pad > maxZ) maxZ = pz + pad;
      const dyeIdx = Math.floor(hash2(key, 87, seed) * pigments.length);
      if (this.lastDyeIdx[count] !== dyeIdx) {
        const dye = pigments[dyeIdx];
        this.dye.setXYZ(count, dye[0], dye[1], dye[2]);
        this.lastDyeIdx[count] = dyeIdx;
        dyeDirty = true;
      }
      pose.updateMatrix();
      mesh.setMatrixAt(count++, pose.matrix);
    };
    if (course.kind === 'endless') {
      // Fixed stations survive ring-buffer refills, restarts and reversing.
      const station = Math.floor(-eye.z / 690);
      for (let i = station - 2; i <= station + 2; i++) {
        const z = -325 - 690 * i;
        flight(course.wallX(z) - 169 - 138 * hash2(i, 1, seed),
          course.wallBase(z) + 78 + 86 * hash2(i, 2, seed), z,
          85 + 61 * hash2(i, 3, seed), 0.7 + 0.49 * hash2(i, 4, seed), 6.28 * hash2(i, 5, seed));
      }
    } else {
      for (const p of ports) flight(...p);
    }
    mesh.count = count;
    mesh.visible = count > 0;
    if (count > 0) {
      const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
      const hx = maxX - cx, hy = maxY - cy, hz = maxZ - cz;
      this.boundSphere.center.set(cx, cy, cz);
      this.boundSphere.radius = Math.hypot(hx, hy, hz);
      if (this.farCount > 0) {
        const wantFar = !this.lodInit ? minDistSq > 320 * 320 : this.isFar ? minDistSq > 305 * 305 : minDistSq > 335 * 335;
        if (!this.lodInit || wantFar !== this.isFar) {
          this.isFar = wantFar;
          this.lodInit = true;
          mesh.geometry.setDrawRange(wantFar ? this.nearCount : 0, wantFar ? this.farCount : this.nearCount);
        }
      }
      if (dyeDirty) {
        this.dye.clearUpdateRanges();
        this.dye.addUpdateRange(0, count * 3);
        this.dye.needsUpdate = true;
      }
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, count * 16);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
