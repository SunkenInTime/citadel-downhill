import {
  BoxGeometry, BufferGeometry, Color, Float32BufferAttribute, Group, Mesh,
  MeshBasicNodeMaterial,
} from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LAYER_CASTER } from './tsl/sunVisibility';
import type { Course } from '../world/Course';
import { barThickness, lift, offset, parkItems, type ItemKind, type ParkItem } from '../world/course/parkItems';

type Shape = ItemKind | 'frame' | 'raised';
const gold = '#ffc652', cream = '#fff2bd', blue = '#1543aa', red = '#df332e', ink = '#21203c';
const lilac = '#ae72fa';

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
  switch (kind) {
    case 'frame':
      for (const side of [-1, 1]) {
        box(ink, side * 6, 1.1, 0, 0.35, 3.25, 0.54);
        box(gold, side * 6, 2.65, 0, 0.46, 0.23, 0.64);
        box(cream, side * 6, 1.38, 0.28, 0.07, 2.24, 0.05);
      }
      break;
    case 'raised': case 'shutter': {
      const high = kind === 'raised', mid = barThickness / 2, color = high ? blue : red;
      box(color, 0, mid, 0.09, 12, barThickness, 0.25);
      for (const sign of [-1, 1]) box(color, sign * 6, mid, 0, 0.56, barThickness + 0.12, 0.72);
      for (let j = -2; j <= 2; j++) {
        for (const sign of [-1, 1]) {
          box(cream, 2.25 * j + sign * 0.2, mid, 0.23, 0.47, 0.08, 0.06, (high ? 1 : -1) * sign * 0.47);
        }
      }
      break;
    }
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
      }
      break;
    case 'manual':
      box(ink, 0, 0.1, 0, 7.2, 0.2, 0.44);
      for (let i = -5; i <= 5; i++) box(gold, 0.64 * i, 0.125, 0, 0.34, 0.23, 0.46);
      break;
  }
  return mergeGeometries(parts);
}

export class ParkItems {
  readonly group = new Group();
  private props: { i: ParkItem; mesh: Mesh; frame?: Mesh }[] = [];
  private shapes = new Map<Shape, BufferGeometry>();

  constructor(private course: Course, private range = 125, private clearView = false) {
    const shapes = this.shapes;
    const material = new MeshBasicNodeMaterial({ vertexColors: true });
    const make = (kind: Shape) => {
      if (!shapes.has(kind)) shapes.set(kind, model(kind));
      const mesh = new Mesh(shapes.get(kind), material);
      mesh.layers.enable(LAYER_CASTER);
      this.group.add(mesh);
      return mesh;
    };
    for (const i of parkItems(course)) {
      if (i.kind === 'canvas' || i.kind === 'needle') continue;
      const mesh = make(i.kind);
      if (i.kind === 'boost' || i.kind === 'spring') mesh.rotation.x =
        -Math.atan((course.hf.heightAt(i.x, i.z + 2) - course.hf.heightAt(i.x, i.z - 2)) / 4);
      const frame = i.kind === 'shutter' ? make('frame') : undefined;
      if (frame && !shapes.has('raised')) shapes.set('raised', model('raised'));
      frame?.position.set(i.x, course.hf.heightAt(i.x, i.z), i.z);
      this.props.push({ i, mesh, frame });
    }
    this.update(0);
  }

  dispose() {
    const meshes = this.group.children as Mesh[];
    for (const geometry of this.shapes.values()) geometry.dispose();
    this.shapes.clear();
    for (const material of new Set(meshes.flatMap(m => m.material))) material.dispose();
    this.group.clear();
  }

  update(time: number, riderZ = 0) {
    for (const { i, mesh, frame } of this.props) {
      const dz = riderZ - i.z;
      mesh.visible = dz > -125 && dz < this.range;
      if (frame) frame.visible = mesh.visible;
      if (!mesh.visible) continue;
      const x = i.x + offset(i, time);
      const h = lift(i, time);
      mesh.position.set(x, this.course.hf.heightAt(x, i.z) + h, i.z);
      if (frame) mesh.geometry = this.shapes.get((i.bar?.high ?? h >= 0.94) ? 'raised' : 'shutter')!;
      const age = i.hit < 0 ? -1 : time - i.hit;
      // The chase camera follows the bike under a raised bar and would fly straight into it.
      if (this.clearView && dz < -0.4 && dz > -12 && (i.kind === 'duck' || (i.kind === 'shutter' && i.bar?.high))) mesh.visible = false;
      if (i.kind === 'hurdle' || i.kind === 'duck' || i.kind === 'shutter' || i.kind === 'sweep') {
        mesh.rotation.x = age >= 0 && !i.success ? -Math.min(1.55, age * 10) : 0;
      } else if (i.kind === 'spring' && age >= 0) {
        mesh.position.y += Math.max(0, 1 - age * 4) * Math.sin(Math.min(1, age * 4) * Math.PI) * 0.8;
      }
    }
  }
}
