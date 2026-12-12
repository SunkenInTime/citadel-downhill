// Above the rampart the joints open into stepped hanging gardens. Stone, turf
// and firs share one coloured mesh. The second draw carries moving water.
import {
  BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, InstancedMesh,
  Matrix4, MeshBasicNodeMaterial, Vector3,
} from 'three/webgpu';
import {
  abs, attribute, cameraPosition, float, length, mix, mrt, positionWorld, select,
  smoothstep, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { LEDGES as L } from '../../config/fortressLook';
import { GI } from '../../config/giLook';
import { mulberry32 } from '../../core/rng';
import { tweak } from '../../debug/tweak';
import type { Course } from '../../world/Course';
import { CLIFF_STEP } from '../../world/placement';
import { applyCliffAerial } from '../tsl/aerial';
import { vnoise2 } from '../tsl/noise';
import { skyUniforms } from '../tsl/skyColor';

type Point = [number, number, number];
const tint = (hex: number) => vec3(...new Color(hex).toArray());

function terrace() {
  const rng = mulberry32(4098);
  const moss = mulberry32(112);
  const xyz: number[] = [], rgb: number[] = [];
  const tri = (a: Point, b: Point, c: Point, colour: number, light = 1, fade = 1) => {
    xyz.push(...a, ...b, ...c);
    const { r, g, b: blue } = new Color(colour).multiplyScalar(light);
    for (const w of [1, fade, fade]) rgb.push(r * w, g * w, blue * w);
  };
  const fir = (x: number, y: number, z: number, h: number) => {
    const lean = (rng() - 0.7) * h * 0.18;
    for (let j = 0; j < 4; j++) {
      const top: Point = [x + lean * (0.4 + j * 0.2), y + h * (0.52 + j * 0.16), z];
      const base: Point[] = [];
      for (let k = 0; k < 6; k++) {
        const a = k * Math.PI / 3 + j;
        const r = h * (0.215 - j * 0.035) * (0.78 + rng() * 0.42);
        base.push([x + lean * j * 0.22 + Math.cos(a) * r, y + (0.16 * j + rng() * 0.12 - 0.06) * h, z + Math.sin(a) * r]);
      }
      for (let k = 0; k < 6; k++) {
        const high = k === 1 && j === 3;
        tri(top, base[k], base[(k + 1) % 6], high ? L.tips : k < 3 ? L.bough : L.needles, 0.82 + rng() * 0.52, 0.35);
      }
    }
  };

  // Adjacent fractured columns taper back into the face. Leave the notch
  // in the middle low so a stream can run right over the lip.
  for (let i = -5; i <= 5; i++) {
    const z = i * 5.2;
    const edge = Math.abs(i);
    const x = edge * edge * 0.64 + rng() * (edge < 2 ? 2 : 7);
    const y = edge < 2 ? -0.4 : (rng() * 7 - 2) + (i < 0 ? -1.9 : 1.8) * edge;
    const drop = 18 + rng() * 37;
    const top: Point = [x + 7, y + 0.2, z];
    const rim: Point[] = [[x + 34, y, z - 4], [x + 3, y, z - 3.6], [x, y, z - 2], [x + rng(), y, z + 1.8], [x + 2, y, z + 3.6], [x + 34, y, z + 4]];
    const lip: Point[] = rim.map(([u, v, w]) => [u + rng() - 0.55, v - 0.65 - rng() * 3.2, w]);
    const knee: Point[] = rim.map(([u, v, w]) => [u + rng() * 6, v - (0.2 + rng() * 0.45) * drop, w + rng() * 2]);
    const root: Point[] = rim.map(([u, v, w]) => [u + 29 + rng() * 8, v - drop, w]);
    for (let n = 0; n < rim.length - 1; n++) {
      const a = n + 1;
      const face = n < 2 ? L.seam : n === 2 ? L.basalt : L.plane;
      tri(top, rim[n], rim[a], L.grass, 0.65 + rng() * 0.56);
      tri(rim[n], rim[a], lip[n], L.turf, 1.55);
      tri(rim[a], lip[a], lip[n], L.turf, 1, 0.52);
      tri(lip[n], lip[a], knee[n], face, 0.49 + rng() * 1.05, 0.67);
      tri(lip[a], knee[a], knee[n], face, 0.28 + rng() * 1.12, 0.51);
      tri(knee[n], knee[a], root[n], L.basalt, 0.78, 0.3);
      tri(knee[a], root[a], root[n], L.seam, 0.91, 0.43);
    }
    if (edge >= 2) {
      // Irregular curtains of saxifrage hanging from the wet turf.
      for (let j = 0; j < 13; j++) {
        const start = rim[2].map((u, k) => u + (rim[3][k] - u) * j / 13) as Point;
        const [a, b, c] = start;
        const h = (0.4 + moss() * 0.8) * (2 + 10 * Math.sin(Math.PI * j / 13));
        tri([a - 0.19, b + 0.28, c], [a - 0.31, b - 0.4, c + 0.95],
          [a - 0.56, b - h, c + 0.9], j % 3 ? L.bough : L.turf, 1.47, 0.48);
      }
      fir(x + 1.35, y, z + 0.4, 9 + rng() * 17);
      if (rng() > 0.4) fir(x + 4, y, z - 2.6, 4 + rng() * 6);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(xyz, 3));
  geo.setAttribute('tint', new Float32BufferAttribute(rgb, 3));
  const mat = new MeshBasicNodeMaterial();
  mat.side = DoubleSide;
  const air = smoothstep(60, 690, length(positionWorld.sub(cameraPosition))).mul(0.17).add(0.009);
  const rock = positionWorld.zy.add(positionWorld.x.mul(0.41));
  const stroke = vnoise2(rock.mul(vec2(1.25, 0.24))).mul(0.63).add(vnoise2(rock.mul(2)).mul(0.32)).add(0.56);
  const pigment = attribute('tint', 'vec3').mul(stroke);
  mat.colorNode = applyCliffAerial(mix(pigment, tint(L.haze), air), positionWorld, float(0.08), float(100));
  return { geo, mat };
}

function waterfall() {
  const xyz: number[] = [], coords: number[] = [], indices: number[] = [];
  // v measures flight time, not height. The same streak accelerates down
  // the arc and breaks into spray without animating any vertices on the CPU.
  for (const [z, width, reach, drift] of [[0, 14, 12, 1.3], [-8, 2.8, 10, -2], [8, 2.8, 9, 0.5], [2.6, 6.2, 15, -3.4]]) {
    for (let j = 0; j <= 26; j++) {
      const t = j / 26;
      const x = 4 - 6 * (1 - Math.exp(-30 * t)) - t * reach;
      const y = 0.8 - 160 * t * t;
      const r = width * (0.52 - t * 0.14 + t ** 5 * 0.85);
      const i = xyz.length / 3;
      for (const side of [-1, 1]) {
        xyz.push(x, y, z + side * r + drift * t * t);
        coords.push(side, t);
      }
      if (j) indices.push(i - 2, i, i - 1, i - 1, i, i + 1);
    }
  }
  // Two overlapping lobes of mist share the water draw. Leave a gap
  // in the UVs so their soft boundary can never bleed into the streams.
  for (const [x, y, z, r] of [[-14, -123, 3, 31], [-10, -105, -3, 20]]) {
    const i = xyz.length / 3;
    for (const t of [-1, 1]) for (const side of [-1, 1]) {
      xyz.push(x + t * 2, y + t * r * 1.18, z + side * r);
      coords.push(side, t + 3);
    }
    indices.push(i, i + 2, i + 1, i + 1, i + 2, i + 3);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(xyz, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(coords, 2));
  geo.setIndex(indices);
  const mat = new MeshBasicNodeMaterial();
  mat.transparent = true;
  mat.depthWrite = false;
  mat.side = DoubleSide;
  mat.forceSinglePass = true;
  const u = uv().x, v = uv().y;
  const mist = v.greaterThan(1.5);
  const flow = v.sub(skyUniforms.time.mul(0.174)).add(positionWorld.z.mul(0.025));
  const veil = vnoise2(vec2(u.mul(5), flow.mul(7)));
  const streak = vnoise2(vec2(u.mul(19), flow.mul(13)));
  const white = smoothstep(0.21, 0.85, veil.mul(0.64).add(streak.mul(0.48)));
  const foam = mix(white, float(1), float(1).sub(smoothstep(0.05, 0.19, v)));
  const edge = float(1).sub(smoothstep(0.58, 1, abs(u)));
  const sheet = edge.mul(float(1).sub(smoothstep(0.69, 1, v))).mul(white.mul(0.52).add(0.45));
  const radius = length(vec2(u, v.sub(3))).add(veil.sub(0.5).mul(0.3));
  const spray = float(1).sub(smoothstep(0.02, 0.85, radius)).mul(white.mul(0.15).add(0.25));
  mat.opacityNode = select(mist, spray, sheet);
  mat.colorNode = applyCliffAerial(mix(tint(L.water), tint(L.foam), foam), positionWorld, float(0.2), float(90));
  const none = vec4(0, 0, 0, 0);
  mat.mrtNode = tweak('gi', GI.enabled) > 0.5 ? mrt({ gbuf: none, nrm: none }) : mrt({ gbuf: none });
  return { geo, mat };
}

function batch({ geo, mat }: ReturnType<typeof terrace>, name: string) {
  const mesh = new InstancedMesh(geo, mat, 192);
  mesh.name = name;
  mesh.count = 0;
  return mesh;
}

export class HangingValley {
  readonly group = new Group();
  private shelves = batch(terrace(), 'Spruce ledges');
  private falls = batch(waterfall(), 'Bridal falls');

  constructor() {
    this.group.add(this.shelves, this.falls);
  }

  sync(course: Course) {
    this.shelves.count = this.falls.count = 0;
    for (const p of course.placements) {
      if (p.asset !== 'cliffA' && p.asset !== 'cliffB') continue;
      const k = Math.round(-p.z / CLIFF_STEP);
      const rng = mulberry32(87342 + k);
      // Alternate broad, quiet stretches with pairs of hanging streams.
      const reach = ((k % 21) + 21) % 21;
      const wet = reach === 4 || reach === 9 || reach === 18;
      if (!wet && rng() < 0.54) continue;
      const frame = new Matrix4().makeRotationY(p.rotY).setPosition(p.x, p.y, p.z);
      const h = wet ? 151 + rng() * 56 : 59 + rng() * 165;
      const offset = wet ? -14 : -5 - rng() * 12;
      const centre = frame.multiply(new Matrix4().makeTranslation(offset, h, (rng() - 0.5) * 35));
      const span = wet ? (reach === 4 ? 1.48 : 0.67 + rng() * 0.52) : 0.46 + rng() * 0.6;
      this.shelves.setMatrixAt(this.shelves.count++, centre.clone().scale(new Vector3(1, 0.68 + rng() * 0.56, span)));
      if (wet) this.falls.setMatrixAt(this.falls.count++, centre.scale(new Vector3(1, h / 160, span)));
    }
    for (const mesh of [this.shelves, this.falls]) {
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }
}
