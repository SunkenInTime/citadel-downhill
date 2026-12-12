// Signal lanterns sit on the outer masonry ring, clear of the roof deck.
// Their pennants and the wall hangings use the same cloth as the gates.
import {
  BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, InstancedBufferAttribute,
  InstancedMesh, Matrix4, MeshBasicNodeMaterial, PlaneGeometry, Vector3,
} from 'three/webgpu';
import { abs, attribute, float, fract, normalLocal, positionLocal, positionWorld, sin, uv, varying, vec3 } from 'three/tsl';
import { hash2, vnoise } from '../../core/rng';
import type { Course } from '../../world/Course';
import { applyWorldAerial } from '../tsl/aerial';
import { skyUniforms } from '../tsl/skyColor';
import { brocade, livery } from './GateStandards';

function beacon() {
  // A faceted bronze foot, glazed lantern and a folded cobalt roof.
  const brass = 0xe6b660, slate = 0x233576, shade = 0x353856, ivory = 0xffebae;
  const rings = [
    [0, 0.84, shade], [0.44, 0.84, brass], [0.62, 0.68, slate], [1.26, 0.48, shade],
    [1.68, 0.88, brass], [1.84, 0.9, slate], [1.99, 0.71, ivory], [3.56, 0.71, brass],
    [3.74, 1.11, slate], [3.86, 1.14, brass], [3.98, 1.06, slate], [4.48, 0.54, slate],
    [5.48, 0.16, brass], [5.61, 0.27, ivory], [5.85, 0.11, brass], [7.81, 0.09, brass],
    [7.99, 0.24, ivory], [8.45, 0, brass],
  ];
  const positions: number[] = [], colors: number[] = [];
  for (let j = 0; j < rings.length - 1; j++) {
    const [y, r, paint] = rings[j], [top, cap] = rings[j + 1];
    for (let i = 0; i < 10; i++) {
      const a = Math.PI * 0.2 * i, b = Math.PI * 0.2 * (i + 1);
      const glass = j === 6;
      const lit = new Color(paint).multiplyScalar(glass ? 1.6 : 0.7 + Math.cos(a - 0.7) * 0.38);
      for (const [angle, upper] of [[a, 0], [b, 0], [a, 1], [a, 1], [b, 0], [b, 1]]) {
        const radius = upper ? cap : r;
        positions.push(radius * Math.cos(angle), upper ? top : y, radius * Math.sin(angle));
        const colour = glass && angle === b ? new Color(shade) : lit;
        colors.push(colour.r, colour.g, colour.b);
      }
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geo.setAttribute('lacquer', new Float32BufferAttribute(colors, 3));
  const m = new MeshBasicNodeMaterial();
  m.side = DoubleSide;
  m.colorNode = applyWorldAerial(attribute('lacquer', 'vec3'), positionWorld, float(0.28));
  return new InstancedMesh(geo, m, 128);
}

function colours() {
  // +X spans the seam, -Y runs down the hanging or out from a flagstaff.
  const cloth = new PlaneGeometry(1, 1, 8, 18).translate(0, -0.5, 0);
  const style = new InstancedBufferAttribute(new Float32Array(384), 1);
  const flying = new InstancedBufferAttribute(new Float32Array(style.count), 1);
  cloth.setAttribute('kitInstId', style);
  cloth.setAttribute('flying', flying);
  const m = new MeshBasicNodeMaterial();
  m.side = DoubleSide;
  const cut = fract(attribute('kitInstId', 'float'));
  const drop = float(1).sub(uv().y);
  const phase = drop.mul(9).add(positionLocal.z.mul(0.34)).sub(skyUniforms.time.mul(2.74));
  const fold = sin(phase.add(sin(uv().x.mul(8)).mul(0.74)).add(cut.mul(9)));
  const side = abs(uv().x.sub(0.5)).mul(2);
  const notch = float(1).sub(side).mul(cut.mul(2.5).sub(1.25)).mul(drop.pow(5));
  // The pole's top seam is vertical. The wall's top seam is horizontal.
  const flag = attribute('flying', 'float');
  const along = vec3(0, float(1).sub(flag), flag);
  const belly = drop.mul(fold.mul(flag.mul(0.47).add(0.064)).add(0.08));
  m.positionNode = positionLocal.add(normalLocal.mul(belly)).add(along.mul(notch));
  const light = varying(fold.mul(0.23).add(0.7).add(flag.mul(0.22)));
  m.colorNode = applyWorldAerial(brocade().mul(light), positionWorld, float(0.27));
  return { mesh: new InstancedMesh(cloth, m, style.count), style, flying };
}

export class RampartSignals {
  readonly group = new Group();
  private readonly lamps = beacon();
  private readonly cloth = colours();

  constructor() {
    this.group.add(this.lamps, this.cloth.mesh);
  }

  sync(course: Course) {
    const { lamps, cloth } = this;
    lamps.count = cloth.mesh.count = 0;
    const seed = course.spine?.recipe.seed ?? course.seed;
    const hang = (matrix: Matrix4, style: number, flying = false) => {
      cloth.flying.setX(cloth.mesh.count, Number(flying));
      cloth.style.setX(cloth.mesh.count, style);
      cloth.mesh.setMatrixAt(cloth.mesh.count++, matrix);
    };
    for (const p of course.placements) {
      if (p.corner) continue;
      const large = p.asset === 'turretL' || p.asset === 'turretLB';
      if (!large && p.asset !== 'wall' && p.asset !== 'wallB' && p.asset !== 'wallC') continue;
      const random = (n: number) => hash2(Math.round(p.z), n, seed);
      const district = vnoise(p.z / 177, 32, seed);
      const style = livery(p.z, seed);
      if (large) {
        if (random(1) > 0.43 + district * 0.55) continue;
        const angle = random(2) * 0.9 - 0.45;
        const x = p.x + 5.13 * p.sx * Math.cos(angle);
        const z = p.z + 5.13 * p.sz * Math.sin(angle);
        const y = p.y + 16.76 * p.sy;
        const size = 0.87 + random(3) * 0.76;
        lamps.setMatrixAt(lamps.count++, new Matrix4().makeScale(1, size, 1).setPosition(x, y, z));
        const pole = new Matrix4().makeBasis(
          new Vector3(0, 2.03 * size, 0),
          new Vector3(-1.2, 0, 5.5 + 4 * random(4)),
          new Vector3(1, 0, 0.22),
        );
        hang(pole.setPosition(x, y + 6.84 * size, z), style, true);
      } else if (random(6) < 0.14 + district * 0.27) {
        // Hang from the cornice and leave the central culvert clear.
        const pair = random(7) < district;
        const pos = pair ? [6, 18] : [random(9) < 0.5 ? 7 : 17];
        const length = 5.5 + 3.2 * random(10);
        const frame = new Matrix4().makeRotationY(p.rotY).setPosition(p.x, p.y, p.z);
        for (const d of pos) {
          const at = new Matrix4().makeRotationY(-Math.PI / 2);
          at.setPosition(-0.27, 11.96 + d * p.sz * p.shear, -d * p.sz);
          hang(at.premultiply(frame).scale(new Vector3(pair ? 2.04 : 2.84, length, 1)), style);
        }
      }
    }
    cloth.style.needsUpdate = cloth.flying.needsUpdate = true;
    for (const mesh of [lamps, cloth.mesh]) {
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.boundingSphere!.radius += 2;
    }
  }
}
