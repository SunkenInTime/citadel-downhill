import { DoubleSide, DynamicDrawUsage, InstancedMesh, Mesh, MeshBasicNodeMaterial, Object3D, type Vector3 } from 'three/webgpu';
import { attribute, cameraPosition, dot, float, length, max, mix, normalize, normalWorld, positionLocal, positionWorld, sin, smoothstep, uniform, uv, vec3 } from 'three/tsl';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { REGALIA } from '../../config/look';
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

export class Skyships {
  readonly mesh: InstancedMesh | undefined;
  private pose = new Object3D();
  private clock = uniform(0);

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
    const silk = attribute('color', 'vec4').rgb.mul(light);
    m.colorNode = applyAerial(silk.add(rim.mul(max(sun, 0)).mul(0.33)), positionWorld, float(0.36));
    m.alphaToCoverage = true;
    m.opacityNode = float(1).sub(smoothstep(770, 1200, length(eye)));
    this.mesh = new InstancedMesh(hull.geometry, m, ports.length);
    this.mesh.name = 'Vesper';
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  }

  update(course: Course, eye: Vector3, time: number) {
    const mesh = this.mesh;
    if (!mesh) return;
    this.clock.value = time;
    const pose = this.pose;
    let count = 0;
    const flight = (x: number, y: number, z: number, radius: number, scale: number, phase: number) => {
      if (Math.abs(z - eye.z) > 1330) return;
      const a = phase + time * 4.4 / radius;
      const u = Math.sin(a), v = Math.cos(a);
      pose.position.set(x + radius * u, y + 3 * Math.sin(time * 0.2 + phase * 4), z - radius * 0.42 * v);
      if (pose.position.distanceToSquared(eye) > 1260 ** 2) return;
      pose.rotation.set(-0.054 * u, Math.atan2(-0.42 * u, v), 0.023 * Math.cos(time * 0.2 + phase * 4), 'YXZ');
      pose.scale.setScalar(scale);
      pose.updateMatrix();
      mesh.setMatrixAt(count++, pose.matrix);
    };
    if (course.kind === 'endless') {
      // Fixed stations survive ring-buffer refills, restarts and reversing.
      const station = Math.floor(-eye.z / 690);
      for (let i = station - 2; i <= station + 2; i++) {
        const z = -325 - 690 * i;
        flight(course.wallX(z) - 225, course.wallBase(z) + 108, z, 119, 1.03, 0.55 + 1.93 * i);
      }
    } else {
      for (const p of ports) flight(...p);
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
  }
}
