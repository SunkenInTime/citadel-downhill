import {
  BoxGeometry, BufferGeometry, Color, Float32BufferAttribute, Group, Mesh,
  MeshBasicNodeMaterial, OctahedronGeometry, TorusGeometry,
} from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Ring } from '../world/types';
import type { Course } from '../world/Course';
import { lift, offset, parkItems, type ItemKind, type ParkItem } from '../world/course/parkItems';

type Shape = ItemKind | 'frame';
const gold = '#ffc652', cream = '#fff2bd', blue = '#1543aa', red = '#df332e', ink = '#21203c';
const mint = '#69ffe1', lilac = '#ae72fa', orange = '#ff772b';

// One vertex-coloured mesh per moving piece, built once per design. The scene's light
// is shader-driven, so bake a warm upper edge and a cooler shaded face into the trim.
function model(kind: Shape) {
  const parts: BufferGeometry[] = [];
  function add(raw: BufferGeometry, color: string, x: number, y: number, z: number) {
    const geo = raw.index ? raw.toNonIndexed() : raw;
    const normal = geo.getAttribute('normal');
    const rgb: number[] = [];
    const c = new Color(color);
    for (let n = 0; n < normal.count; n++) {
      const light = 0.82 + normal.getY(n) * 0.35 + normal.getZ(n) * 0.15 - normal.getX(n) * 0.18;
      rgb.push(c.r * light, c.g * light, c.b * (light * 0.85 + 0.15));
    }
    geo.setAttribute('color', new Float32BufferAttribute(rgb, 3));
    parts.push(geo.translate(x, y, z));
  }
  const box = (color: string, x: number, y: number, z: number, w: number, h: number, depth: number, angle = 0) =>
    add(new BoxGeometry(w, h, depth).rotateZ(angle), color, x, y, z);
  const jewel = (color: string, x: number, y: number, w: number, h: number) =>
    add(new OctahedronGeometry(1).scale(w, h, 0.22), color, x, y, 0.2);
  const circle = (color: string, radius: number, y = 0, width = 0.085) =>
    add(new TorusGeometry(radius, width, 6, 24), color, 0, y, 0);

  switch (kind) {
    case 'frame':
      for (const side of [-1, 1]) {
        box(ink, side * 6, 2.8, 0, 0.42, 7.2, 0.65);
        box(gold, side * 6, 6.1, 0, 0.62, 0.29, 0.8);
        jewel(gold, side * 6, 6.7, 0.27, 0.55);
      }
      box(ink, 0, 6.15, 0, 12, 0.4, 0.48);
      break;
    case 'shutter': case 'lock':
      for (let j = -7; j <= 7; j++) {
        box(ink, j * 0.78, 1.6, 0, 0.15, 2.6, 0.23);
        jewel(gold, j * 0.78, 0.4, 0.18, 0.4);
      }
      for (const y of [0.7, 2.55]) box(kind === 'lock' ? gold : red, 0, y, 0.14, 12, 0.33, 0.22);
      if (kind === 'lock') {
        box(ink, 0, 1.55, 0.31, 1.65, 1.65, 0.2, Math.PI / 4);
        box(gold, 0, 1.55, 0.45, 0.35, 1, 0.13);
        box(gold, 0, 1.85, 0.45, 0.6, 0.6, 0.13, Math.PI / 4);
      }
      break;
    case 'hurdle': case 'duck': {
      const low = kind === 'hurdle', x = low ? 4.3 : 6, y = low ? 0.41 : 2.1;
      for (const side of [-1, 1]) box(ink, side * x, y / 2, 0, 0.26, y + 1, 0.26);
      box(low ? red : blue, 0, y, 0, 2 * x, low ? 0.54 : 1.1, 0.24);
      for (let n = -1; n <= 1; n++) for (const side of [-1, 1]) {
        box(cream, 3 * n + side * 0.31, y, 0.14, 0.8, 0.15, 0.1, (low ? -1 : 1) * side * 0.48);
      }
      break;
    }
    case 'sweep':
      box(ink, 0, 1.2, 0, 4.1, 2.8, 0.48);
      box(red, 0, 1.25, 0.25, 3.84, 2.41, 0.06);
      for (const side of [-1, 1]) {
        box(cream, 0, 1.28, 0.35, 2.45, 0.25, 0.1, side * 0.72);
        box(gold, side * 1.64, 1.25, 0.32, 0.09, 2.4, 0.1);
      }
      break;
    case 'boost': case 'spring':
      box(ink, 0, 0, 0, 5.2, 0.32, 5.8);
      box(kind === 'boost' ? blue : lilac, 0, 0.17, 0, 4.9, 0.04, 5.6);
      for (const side of [-1, 1]) {
        box(gold, side * 2.45, 0.21, 0, 0.15, 0.1, 5.8);
        for (let j = -1; j <= 1; j++) {
          add(new BoxGeometry(2.35, 0.08, 0.48).rotateY(-side * 0.44), cream, side, 0.22, j * 1.6);
        }
        jewel(kind === 'boost' ? mint : lilac, side * 2.5, 1.05, 0.27, 0.86);
      }
      break;
    case 'manual':
      circle(mint, 0.85, 0, 0.13);
      for (let j = 0; j < 4; j++) box(cream, 0, 0, 0, 1.7, 0.05, 0.05, j * Math.PI / 4);
      jewel(gold, 0, 0, 0.22, 0.22);
      break;
    case 'drift':
      circle(orange, 0.98, 0, 0.14);
      for (const x of [-0.35, 0.35]) {
        box(cream, x + 0.1, 0.28, 0, 0.2, 0.7, 0.16, -0.5);
        box(gold, x + 0.1, -0.28, 0, 0.2, 0.7, 0.16, 0.5);
      }
      break;
    case 'key':
      circle(gold, 0.55, 0.58, 0.17);
      box(gold, 0, -0.5, 0, 0.26, 1.32, 0.23);
      for (const y of [-0.62, -1.04]) box(gold, 0.23, y, 0, 0.6, 0.2, 0.23);
      break;
    case 'crown':
      circle(cream, 1.43);
      box(gold, 0, -0.51, 0, 1.8, 0.47, 0.3);
      for (const x of [-0.69, 0, 0.69]) jewel(gold, x, 0.12, 0.38, x === 0 ? 0.92 : 0.62);
      break;
    case 'kite':
      jewel(mint, 0, 0, 0.92, 1.18);
      for (const side of [-1, 1]) box(blue, side * 0.34, -0.88, 0, 0.18, 1.04, 0.13, side * 0.66);
      break;
    case 'relay':
      circle(gold, 0.98);
      jewel(orange, 0, 0, 0.54, 0.88);
      jewel(cream, -0.42, 0.45, 0.2, 0.6);
      break;
  }
  return mergeGeometries(parts);
}

export class ParkItems {
  readonly group = new Group();
  private guides: { ring: Ring; mesh: Mesh }[] = [];
  private props: { i: ParkItem; mesh: Mesh; frame?: Mesh }[] = [];

  constructor(private course: Course) {
    const shapes = new Map<Shape, BufferGeometry>();
    const material = new MeshBasicNodeMaterial({ vertexColors: true });
    const make = (kind: Shape) => {
      if (!shapes.has(kind)) shapes.set(kind, model(kind));
      const mesh = new Mesh(shapes.get(kind), material);
      this.group.add(mesh);
      return mesh;
    };
    for (const i of parkItems(course)) {
      const mesh = make(i.kind);
      if (i.kind === 'boost' || i.kind === 'spring') mesh.rotation.x = -Math.atan(0.085);
      const frame = i.kind === 'shutter' || i.kind === 'lock' ? make('frame') : undefined;
      frame?.position.set(i.x, course.hf.heightAt(i.x, i.z), i.z);
      this.props.push({ i, mesh, frame });
    }
    // The Descent's faint wind glints get a more legible, broken gold rim for practice.
    const rim = new TorusGeometry(1, 0.042, 6, 48, Math.PI * 1.8);
    const brass = new MeshBasicNodeMaterial({ color: gold });
    for (const ring of course.rings) {
      const mesh = new Mesh(rim, brass);
      mesh.position.set(ring.x, ring.y, ring.z);
      mesh.scale.setScalar(ring.r);
      mesh.rotation.z = -Math.PI * 0.4;
      this.guides.push({ ring, mesh });
      this.group.add(mesh);
    }
    this.update(0);
  }

  update(time: number, riderZ = 0, passed?: Set<Ring>) {
    for (const { ring, mesh } of this.guides) {
      const dz = riderZ - ring.z;
      mesh.visible = dz > -1 && dz < 110 && !passed?.has(ring);
    }
    for (const { i, mesh, frame } of this.props) {
      const dz = riderZ - i.z;
      mesh.visible = dz > -32 && dz < 220;
      if (frame) frame.visible = mesh.visible;
      if (!mesh.visible) continue;
      const x = i.x + offset(i, time);
      mesh.position.set(x, this.course.hf.heightAt(x, i.z) + lift(i, time), i.z);
      const age = i.hit < 0 ? -1 : time - i.hit;
      mesh.scale.setScalar(1);
      if (i.kind === 'hurdle' || i.kind === 'duck' || i.kind === 'lock' || i.kind === 'shutter' || i.kind === 'sweep') {
        mesh.rotation.x = age >= 0 && !i.success ? -Math.min(1.55, age * 10) : 0;
      } else if (i.kind !== 'boost' && i.kind !== 'spring') {
        mesh.rotation.y = Math.sin(time * 3 + i.index) * 0.53;
        if (age >= 0) {
          mesh.position.y += 5 * age;
          mesh.scale.setScalar(Math.max(0.01, 1 - age * 3));
          mesh.visible = age < 0.33;
        }
      }
    }
  }
}
