// Everyone else in the race: a full rig per rival, posed from the snapshots that arrive for them,
// with a light cape in their own colour. The hero's cape is a cloth solve; these are a chain each.
import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Mesh, MeshBasicNodeMaterial, Vector3, type Object3D,
} from 'three/webgpu';
import { attribute, normalWorld } from 'three/tsl';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { RIVAL_COLORS } from '../../config/race';
import { MAX_RIDERS } from '../../net/protocol';
import { emptySnapshot, type RiderSnapshot } from '../../sim/RiderState';
import { LAYER_CASTER, LAYER_DYNAMIC, sunDirNode, type SunMap } from '../tsl/sunVisibility';
import { RiderView } from './RiderView';

const ROWS = 8, COLS = 5, LINK = 0.155;
/** Radius of the back the cape lies on (m). */
const BACK = 0.24;
/** Loose strands of hair stop reading past here (m). The cap under them keeps the shape. */
const STRANDS = 9;

class Pennant {
  readonly mesh: Mesh;
  private pos = new Float32Array(ROWS * COLS * 3);
  private at = Array.from({ length: ROWS }, () => new Vector3());
  private was = Array.from({ length: ROWS }, () => new Vector3());
  private v = new Vector3();
  private side = new Vector3();
  constructor(material: MeshBasicNodeMaterial, color: number) {
    const g = new BufferGeometry(), paint = new Float32Array(this.pos.length), index: number[] = [], c = new Color(color);
    for (let r = 0; r < ROWS; r++) for (let j = 0; j < COLS; j++) {
      // A pale hem and a darker fold down the middle, so it still reads as cloth from behind.
      const k = r === ROWS - 1 ? 1.5 : j === 2 ? 0.82 : 1;
      paint.set([Math.min(1, c.r * k), Math.min(1, c.g * k), Math.min(1, c.b * k)], (r * COLS + j) * 3);
      if (r === ROWS - 1 || j === COLS - 1) continue;
      const i = r * COLS + j;
      index.push(i, i + COLS, i + 1, i + 1, i + COLS, i + COLS + 1);
    }
    g.setAttribute('position', new BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.pos.length), 3));
    g.setAttribute('paint', new BufferAttribute(paint, 3));
    g.setIndex(index);
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.layers.enable(LAYER_CASTER);
    this.mesh.layers.enable(LAYER_DYNAMIC);
  }
  /** `hip` to `neck` is the rider's spine: the cloth lies over it, never through it. */
  update(l: Vector3, r: Vector3, hip: Vector3, neck: Vector3, s: RiderSnapshot, time: number, dt: number) {
    const { at, was, v } = this;
    const top = at[0], back = Math.sin(s.heading), backZ = Math.cos(s.heading);
    top.addVectors(l, r).multiplyScalar(0.5);
    const cut = was[0].distanceToSquared(top) > 81;
    was[0].copy(top);
    if (cut) for (let i = 1; i < ROWS; i++) was[i].copy(at[i].set(top.x + back * i * 0.05, top.y - i * LINK, top.z + backZ * i * 0.05));
    const n = 2, h = Math.min(dt, 0.04) / n, wind = Math.min(34, 5 + s.speed * 1.5);
    for (let k = 0; k < n && h > 0; k++) for (let i = 1; i < ROWS; i++) {
      const p = at[i];
      v.subVectors(p, was[i]).multiplyScalar(0.93);
      was[i].copy(p);
      p.add(v);
      const gust = Math.sin(time * 11 - i * 0.9) * s.speed * 0.35;
      p.x += back * wind * h * h; p.z += backZ * wind * h * h;
      p.y += (gust - 13) * h * h;
      v.subVectors(p, at[i - 1]).setLength(LINK);
      p.addVectors(at[i - 1], v);
      const spine = this.side.subVectors(neck, hip), k = Math.min(1, Math.max(0, v.subVectors(p, hip).dot(spine) / spine.lengthSq()));
      v.subVectors(p, spine.multiplyScalar(k).add(hip));
      const out = v.length();
      if (out < BACK) {
        // Off the shirt toward the camera side: up and back, whichever way the rider is bent.
        v.x += back * 0.12; v.z += backZ * 0.12; v.y += 0.06;
        p.addVectors(spine, v.setLength(BACK));
      }
    }
    this.side.subVectors(r, l).normalize();
    for (let i = 0; i < ROWS; i++) for (let j = 0; j < COLS; j++) {
      const u = j / (COLS - 1) - 0.5, w = (0.36 + 0.36 * i / (ROWS - 1)) * u;
      const ripple = Math.sin(time * 9 - i * 1.1 + j * 1.7) * 0.012 * i;
      const o = (i * COLS + j) * 3;
      this.pos[o] = at[i].x + this.side.x * w + back * ripple;
      this.pos[o + 1] = at[i].y + this.side.y * w - Math.abs(u) * 0.05;
      this.pos[o + 2] = at[i].z + this.side.z * w + backZ * ripple;
    }
    this.mesh.geometry.getAttribute('position').needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
  }
}

/** Beyond this a rival is a silhouette: no trims, and no shadow to pay for twice (m). */
const DETAIL = 24;

interface Rival { view: RiderView; cape: Pennant; hair: Object3D[]; trims: Mesh[]; casters: Mesh[]; near: boolean; left: Object3D; right: Object3D; snap: RiderSnapshot; shown: boolean }

export class Rivals {
  readonly group = new Group();
  private template: GLTF | undefined;
  private riders = new Map<number, Rival>();
  private cloth = new MeshBasicNodeMaterial({ side: DoubleSide });
  private l = new Vector3();
  private r = new Vector3();
  private hip = new Vector3();
  private neck = new Vector3();

  /** Build before the hero takes over the model: binding a rig replaces the materials on its meshes. */
  constructor(rider: GLTF | undefined, private sun: SunMap) {
    this.template = rider && { ...rider, scene: clone(rider.scene) as GLTF['scene'] };
    this.cloth.colorNode = attribute<'vec3'>('paint', 'vec3').mul(normalWorld.dot(sunDirNode).abs().mul(0.5).add(0.62));
    this.group.name = 'rivals';
  }

  /** Make every rig up front. Building one mid-race would drop frames. */
  prepare(hero: RiderView) {
    if (!this.template || this.riders.size) return;
    for (let slot = 0; slot < MAX_RIDERS; slot++) {
      const view = new RiderView({ ...this.template, scene: clone(this.template.scene) as GLTF['scene'] }, this.sun, hero.materials);
      const left = view.root.getObjectByName('CapeAnchorLeft'), right = view.root.getObjectByName('CapeAnchorRight');
      if (!left || !right) return;
      const cape = new Pennant(this.cloth, RIVAL_COLORS[slot]);
      const hair = view.meshes.filter(m => m.geometry.getAttribute('tangent') && /hair/i.test(m.name + m.parent?.name));
      // Parts too small to cast a shadow are the ones too small to see from down the hill.
      const casters = view.meshes.filter(m => m.layers.isEnabled(LAYER_DYNAMIC));
      const trims = view.meshes.filter(m => !casters.includes(m) && !hair.includes(m));
      this.riders.set(slot, { view, cape, hair, trims, casters: [...casters, cape.mesh], near: true, left, right, snap: emptySnapshot(), shown: false });
      this.group.add(view.root, cape.mesh);
    }
  }

  snapshot(slot: number) { return this.riders.get(slot)?.snap; }

  /** Pose the rivals that `fill` has a snapshot for and hide the rest. */
  update(time: number, dt: number, eye: Vector3, hero: RiderSnapshot, fill: (slot: number, out: RiderSnapshot) => boolean) {
    const hx = hero.x - eye.x, hz = hero.z - eye.z, reach = Math.hypot(hx, hz) || 1;
    for (const [slot, r] of this.riders) {
      let on = fill(slot, r.snap);
      // Someone tucked in behind sits between the camera and your own bike. Your bike wins.
      const rx = r.snap.x - eye.x, rz = r.snap.z - eye.z, along = (rx * hx + rz * hz) / reach;
      if (along < reach - 0.9 && Math.abs(rx * hz - rz * hx) / reach < 0.5 + 0.28 * Math.max(0, along)) on = false;
      r.view.root.visible = r.cape.mesh.visible = r.shown = on;
      if (!on) continue;
      r.view.pose(r.snap, { bail: 0, glide: 0, banner: r.snap.arms, time, verticalAccel: 0 }, dt);
      r.view.root.updateMatrixWorld(true);
      const d2 = (r.snap.x - eye.x) ** 2 + (r.snap.z - eye.z) ** 2;
      for (const m of r.hair) m.visible = d2 < STRANDS * STRANDS;
      const near = d2 < (r.near ? DETAIL + 2 : DETAIL) ** 2;
      if (near !== r.near) {
        r.near = near;
        for (const m of r.trims) m.visible = near;
        for (const m of r.casters) for (const layer of [LAYER_CASTER, LAYER_DYNAMIC]) near ? m.layers.enable(layer) : m.layers.disable(layer);
      }
      r.view.torso(this.hip, this.neck);
      r.cape.update(r.left.getWorldPosition(this.l), r.right.getWorldPosition(this.r), this.hip, this.neck, r.snap, time, dt);
    }
  }
  hide() { for (const r of this.riders.values()) r.view.root.visible = r.cape.mesh.visible = r.shown = false; }
}
