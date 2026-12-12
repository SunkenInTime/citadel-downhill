// The blind culvert is sealed in the collision model. A recessed grille
// keeps the bank and the step up to the wall walk out of sight through it.
import {
  BoxGeometry, BufferGeometry, Color, CylinderGeometry, DoubleSide, Float32BufferAttribute,
  InstancedMesh, MeshBasicNodeMaterial, Shape, ShapeGeometry, TorusGeometry,
} from 'three/webgpu';
import { attribute, float, positionWorld } from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DRAIN } from '../../world/wallBank';
import { applyWorldAerial } from '../tsl/aerial';
import { GRILLE } from '../../config/fortressLook';

export function culvertGrilles() {
  // Work in elevation, +Z towards the viewer. Rotate into the wall's
  // frame once at the end. The instance matrix supplies its grade and yaw.
  const { spring, r, along } = DRAIN;
  const parts: BufferGeometry[] = [];
  const add = (g: BufferGeometry, paint: number) => {
    const n = g.getAttribute('normal'), colors = new Float32Array(n.count * 3);
    const tint = new Color(paint);
    for (let i = 0; i < n.count; i++) {
      const light = Math.max(0.19, 0.48 + 0.43 * n.getZ(i) + 0.92 * n.getY(i) - 0.36 * n.getX(i));
      colors.set([tint.r * light, tint.g * light, tint.b * light], 3 * i);
    }
    g.setAttribute('metal', new Float32BufferAttribute(colors, 3));
    parts.push(g);
  };
  const arch = new Shape();
  arch.moveTo(-r - 0.08, 0);
  arch.lineTo(-r - 0.08, spring);
  arch.absarc(0, spring, r + 0.08, Math.PI, 0, true);
  arch.lineTo(r + 0.08, 0);
  arch.closePath();
  add(new ShapeGeometry(arch, 12).translate(0, 0, -1.02), GRILLE.interior);
  const bar = (x: number, y: number, depth: number, w: number, h: number, angle = 0) =>
    add(new BoxGeometry(w, h, 0.07).rotateZ(angle).translate(x, y, -depth), GRILLE.iron);
  for (let i = -4; i <= 4; i++) {
    const x = i * 0.328, top = spring + Math.sqrt(r * r - x * x) + 0.04;
    bar(x, top / 2, 0.91, 0.069, top);
    bar(x - 0.032, top / 2, 0.87, 0.011, top);
  }
  for (const y of [1.96, spring]) {
    bar(0, y, 0.82, 2 * r + 0.02, 0.125);
    for (let i = -4; i <= 4; i++) {
      if (i === 0 && y === spring) continue;
      add(new CylinderGeometry(0.028, 0.048, 0.04, 6).rotateX(Math.PI / 2).translate(0.328 * i, y, -0.77), GRILLE.bronze);
    }
  }
  // Bronze arch, fanlight and a four-point compass over the crossbar.
  add(new TorusGeometry(r - 0.055, 0.052, 5, 24, Math.PI).translate(0, spring, -0.82), GRILLE.bronze);
  for (const a of [-1.06, -0.55, 0.55, 1.06]) {
    bar(-Math.sin(a) * 0.91, spring + Math.cos(a) * 0.91, 0.834, 0.049, 1.12, a);
  }
  add(new CylinderGeometry(0.32, 0.34, 0.075, 16).rotateX(Math.PI / 2).translate(0, spring, -0.75), GRILLE.interior);
  add(new TorusGeometry(0.307, 0.039, 6, 20).translate(0, spring, -0.696), GRILLE.bronze);
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2;
    add(new CylinderGeometry(0.002, 0.073, 0.316, 4).rotateZ(a)
      .translate(-Math.sin(a) * 0.158, spring + Math.cos(a) * 0.158, -0.646), GRILLE.gold);
  }
  const g = mergeGeometries(parts).rotateY(-Math.PI / 2).translate(0, 0, -along);
  const m = new MeshBasicNodeMaterial();
  m.side = DoubleSide;
  m.colorNode = applyWorldAerial(attribute('metal', 'vec3'), positionWorld, float(0.24));
  const mesh = new InstancedMesh(g, m, 128);
  mesh.name = 'Culvert grilles';
  mesh.count = 0;
  return mesh;
}
