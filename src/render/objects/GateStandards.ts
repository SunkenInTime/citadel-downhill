// Each gate carries a pair of standards on its front cornice. Keep the pair
// in the same local frame as the stone so it follows the gate's turn and scale.
import { CanvasTexture, DoubleSide, MeshBasicNodeMaterial, PlaneGeometry, SRGBColorSpace } from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { abs, attribute, float, floor, fract, mix, normalLocal, positionLocal, positionWorld, sin, texture, uv, varying, vec2, vec3 } from 'three/tsl';
import { hash2 } from '../../core/rng';
import { REGALIA } from '../../config/look';
import { applyWorldAerial } from '../tsl/aerial';
import { skyUniforms } from '../tsl/skyColor';

export function gateStandards() {
  const silk = new PlaneGeometry(3, 14, 12, 30);
  const { position: p, uv: st } = silk.attributes;
  for (let i = 0; i < p.count; i++) {
    const drop = 1 - st.getY(i), edge = Math.abs(2 * st.getX(i) - 1);
    // A split hem. Concentrate the bias in the last fifth of the weave.
    p.setY(i, p.getY(i) + 1.72 * (1 - edge) * drop ** 6);
  }
  silk.translate(0, 13.91, 2.55);
  return mergeGeometries([silk.clone().translate(-11.96, 0, 0), silk.translate(11.96, 0, 0)]);
}

// Nearby towers and gates share a dye and device. The fractional part
// keys the cut of each hem.
const dyes = [
  [REGALIA.silk, REGALIA.azure], ['#771b37', '#dd4834'],
  ['#004855', '#0fa79a'], ['#312268', '#8453b4'], ['#103576', '#3d8cca'],
];
export function livery(z: number, seed: number) {
  const district = Math.floor((-z + 77 + 38 * Math.sin(z / 154)) / 207);
  // Step by two with a one-place jitter. Neighbours can never match.
  const pick = district * 2 + Math.floor(hash2(district, 107, seed) * 2) + 1;
  const family = ((pick % dyes.length) + dyes.length) % dyes.length;
  return family + hash2(Math.round(z), 191, seed) * 0.99;
}

// One mipmapped atlas serves the wall hangings, flying colours and gate
// standards. Inset UVs keep the gilding of neighbouring cloths separate.
let atlas: CanvasTexture | undefined;
function damask() {
  if (atlas) return atlas;
  const cloth = document.createElement('canvas');
  cloth.width = 256 * dyes.length;
  cloth.height = 1024;
  const c = cloth.getContext('2d')!;
  for (const [i, [selvedge, field]] of dyes.entries()) {
    c.save();
    c.translate(i * 256, 0);
    const silk = c.createLinearGradient(0, 0, 0, 1024);
    silk.addColorStop(0, selvedge);
    silk.addColorStop(0.57, field);
    silk.addColorStop(1, selvedge);
    c.fillStyle = silk;
    c.fillRect(0, 0, 256, 1024);
    c.strokeStyle = c.fillStyle = REGALIA.braid;
    c.lineWidth = 10;
    c.strokeRect(9, 8, 238, 1008);
    c.lineWidth = 3;
    c.strokeRect(22, 31, 212, 957);
    c.fillRect(0, 0, 256, 22);
    c.beginPath();
    c.arc(128, 218, 77, Math.PI, 2 * Math.PI);
    c.lineTo(205, 656);
    c.lineTo(128, 909);
    c.lineTo(51, 656);
    c.closePath();
    c.stroke();
    c.translate(128, 308);
    c.fillStyle = c.strokeStyle = REGALIA.ivory;
    const star = (x: number, y: number, points: number, w: number, h: number, inner: number) => {
      c.beginPath();
      for (let j = 0; j < points * 2; j++) {
        const a = Math.PI * j / points;
        const r = j % 2 ? inner : 1;
        c.lineTo(x + Math.sin(a) * w * r, y - Math.cos(a) * h * r);
      }
      c.fill();
    };
    c.lineWidth = 7;
    c.beginPath();
    c.arc(0, 0, 64, 0, Math.PI * 2);
    c.stroke();
    if (i === 1) {
      // Radiant sun.
      star(0, 0, 12, 99, 125, 0.38);
      c.fillStyle = REGALIA.braid;
      c.beginPath(); c.arc(0, 0, 27, 0, Math.PI * 2); c.fill();
    } else if (i === 2) {
      // A trio of mountain peaks.
      for (const x of [-49, 49, 0]) {
        c.beginPath();
        c.moveTo(x - 38, 48); c.lineTo(x, x === 0 ? -111 : -26);
        c.lineTo(x + 38, 48); c.lineTo(x, 22); c.fill();
      }
    } else if (i === 3) {
      c.beginPath(); c.arc(0, 0, 58, 0, Math.PI * 2);
      c.arc(20, -8, 49, 0, Math.PI * 2); c.fill('evenodd');
      star(24, -14, 4, 22, 37, 0.28);
    } else star(0, 0, i === 0 ? 4 : 8, 98, 165, 0.2);
    c.fillStyle = REGALIA.braid;
    for (let j = 0; j <= i % 3; j++) star(0, 230 + j * 68, 4, 16, 29, 0.51);
    c.restore();
  }
  atlas = new CanvasTexture(cloth);
  atlas.colorSpace = SRGBColorSpace;
  return atlas;
}

export function brocade() {
  const style = attribute('kitInstId', 'float');
  const lane = varying(floor(style), 'vClothLane');
  return texture(damask(), vec2(uv().x.mul(0.97).add(0.015).add(lane).div(dyes.length), uv().y)).rgb;
}

export function standardMaterial() {
  const m = new MeshBasicNodeMaterial();
  m.side = DoubleSide;
  const style = attribute('kitInstId', 'float');
  const cut = fract(style);
  const drop = float(1).sub(uv().y);
  const phase = drop.mul(10).add(positionLocal.x.mul(0.42)).sub(skyUniforms.time.mul(2.4)).add(cut.mul(6));
  const fold = sin(uv().x.mul(13).add(sin(phase).mul(1.7)));
  const wave = sin(phase).mul(0.49).add(0.72).add(fold.mul(0.21));
  // Pin the seam and ease from a deep swallowtail to a pointed pendant.
  const middle = float(1).sub(abs(uv().x.mul(2).sub(1)));
  const hem = drop.pow(6).mul(middle).mul(cut).mul(-3.36);
  const lift = mix(float(0), float(4.3), cut).mul(drop).add(hem);
  m.positionNode = positionLocal.add(normalLocal.mul(wave.mul(drop))).add(vec3(0, lift, 0));
  const light = varying(fold.mul(0.25).add(sin(phase).mul(0.13)).add(0.93));
  m.colorNode = applyWorldAerial(brocade().mul(light), positionWorld, float(0.42));
  return m;
}
