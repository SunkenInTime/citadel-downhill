// The Grand White Citadel: merged static sub-meshes per material, stylized by SPEC material name.
import { CatmullRomCurve3, ConeGeometry, Group, Mesh, MeshBasicNodeMaterial, OctahedronGeometry, TorusGeometry, TubeGeometry, Vector3, type BufferGeometry, type Material } from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { dot, float, mix, normalWorld, positionWorld, smoothstep } from 'three/tsl';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { CITADEL_PLACEMENT, REGALIA, SUN_DIR } from '../../config/look';
import { stoneMaterialFor, type StoneCtx, type StoneTex } from '../materials/StoneMaterial';
import { applyAerial } from '../tsl/aerial';
import { col } from '../tsl/palette';
import { LAYER_CITADEL, sunDirNode } from '../tsl/sunVisibility';
import { tweak } from '../../debug/tweak';

// The brass meridian at the crown of the upper gallery. Build in the
// portal's own metre grid (build_citadel.py), then batch into one draw.
function meridian() {
  const metal: BufferGeometry[] = [
    new TorusGeometry(21, 1.28, 8, 64),
    new TorusGeometry(17.4, 0.53, 6, 64),
    new OctahedronGeometry(6),
  ];
  for (let i = 0; i < 4; i++) {
    const angle = i * Math.PI / 2;
    const length = i % 2 ? 23 : 27;
    metal.push(new ConeGeometry(4.2, length, 4).translate(0, length / 2, 0).rotateZ(angle));
    metal.push(new OctahedronGeometry(1).scale(1.35, 5, 1.35).translate(0, 18, 0).rotateZ(angle + Math.PI / 4));
  }
  for (const s of [-1, 1]) {
    const brace = new CatmullRomCurve3([
      new Vector3(s * 62, -28, 0), new Vector3(s * 40, -24, 0),
      new Vector3(s * 27, -16, 0), new Vector3(s * 20, -4, 0),
    ]);
    metal.push(new TubeGeometry(brace, 24, 1.04, 6));
    metal.push(new ConeGeometry(5, 22, 6).translate(s * 12, -18, 0));
  }
  const m = new MeshBasicNodeMaterial();
  const key = smoothstep(-0.45, 0.58, dot(normalWorld, sunDirNode));
  const gilding = mix(col(REGALIA.amber), col(REGALIA.gold).mul(2.2), key);
  m.colorNode = applyAerial(gilding, positionWorld, float(0.085));
  const rose = new Mesh(mergeGeometries(metal.map(g => g.index ? g.toNonIndexed() : g)), m);
  rose.name = 'Meridian';
  rose.position.set(85, 427, -19);
  return rose;
}

export class Citadel {
  readonly group = new Group();
  readonly basePos = new Vector3(tweak('citX', CITADEL_PLACEMENT.pos[0]), CITADEL_PLACEMENT.pos[1], tweak('citZ', CITADEL_PLACEMENT.pos[2]));
  /** World-space bounding centre & radius for the static shadow fit. */
  readonly center = new Vector3();
  radius = 600;
  /** Corners of the sun-aligned box round every vertex, relative to the group position (xyz x 8). */
  private lightBox = new Float32Array(24);

  constructor(gltf: GLTF | undefined, ctx: StoneCtx) {
    this.group.name = 'Citadel';
    if (!gltf) return;
    const root = gltf.scene;
    root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      const src = (Array.isArray(m.material) ? m.material[0] : m.material) as Material;
      const t = src as unknown as { map?: StoneTex['map']; normalMap?: StoneTex['normalMap']; normalScale?: { x: number } };
      m.material = stoneMaterialFor(src.name, ctx, false, { map: t.map ?? null, normalMap: t.normalMap ?? null, normalScale: t.normalScale?.x ?? 1 });
      m.layers.enable(LAYER_CITADEL);
      m.frustumCulled = true;
    });
    this.group.add(root, meridian());
    this.group.position.copy(this.basePos);
    this.group.rotation.y = (tweak('citYaw', (CITADEL_PLACEMENT.rotY * 180) / Math.PI) * Math.PI) / 180;
    this.group.scale.setScalar(CITADEL_PLACEMENT.scale);
    this.group.updateMatrixWorld(true);
    const s = CITADEL_PLACEMENT.scale;
    this.center.set(this.basePos.x - 60 * s, this.basePos.y + 230 * s, this.basePos.z);
    this.radius = 330 * s;
    this.measure(root);
  }

  /**
   * The static shadow map is fitted to the stone itself, not to a guessed sphere: project every
   * vertex onto the sun camera's axes once and keep the box. At 4096 px that is about 0.37 m a texel.
   */
  private measure(root: Group['children'][number]) {
    const sun = new Vector3(SUN_DIR[0], SUN_DIR[1], SUN_DIR[2]);
    const r = new Vector3(0, 1, 0).cross(sun).normalize();
    const u = new Vector3().copy(sun).cross(r).normalize();
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const v = new Vector3(), o = this.group.position;
    root.traverse((c) => {
      const m = c as Mesh;
      if (!m.isMesh) return;
      const pos = m.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).sub(o);
        const a = [v.dot(r), v.dot(u), v.dot(sun)];
        for (let k = 0; k < 3; k++) { if (a[k] < lo[k]) lo[k] = a[k]; if (a[k] > hi[k]) hi[k] = a[k]; }
      }
    });
    if (!(lo[0] < hi[0])) return;
    for (let k = 0; k < 8; k++) {
      v.set(0, 0, 0).addScaledVector(r, k & 1 ? hi[0] : lo[0]).addScaledVector(u, k & 2 ? hi[1] : lo[1]).addScaledVector(sun, k & 4 ? hi[2] : lo[2]);
      this.lightBox.set([v.x, v.y, v.z], k * 3);
    }
    this.measured = true;
  }
  private measured = false;

  /** World-space corners of the sun-aligned bounds at the Citadel's current position, or null. */
  shadowCorners(): Float32Array | null {
    if (!this.measured) return null;
    const out = new Float32Array(24), p = this.group.position;
    for (let k = 0; k < 8; k++) { out[k * 3] = this.lightBox[k * 3] + p.x; out[k * 3 + 1] = this.lightBox[k * 3 + 1] + p.y; out[k * 3 + 2] = this.lightBox[k * 3 + 2] + p.z; }
    return out;
  }

  /** Endless mode: the Citadel hangs on the horizon and drifts at 0.985x. */
  follow(offsetZ: number) {
    this.group.position.set(this.basePos.x, this.basePos.y, this.basePos.z + offsetZ);
  }
}
