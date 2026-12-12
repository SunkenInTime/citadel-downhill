// Each gate carries a pair of standards on its front cornice. Keep the pair
// in the same local frame as the stone so it follows the gate's turn and scale.
import { CanvasTexture, DoubleSide, MeshBasicNodeMaterial, PlaneGeometry, SRGBColorSpace } from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { float, normalLocal, positionLocal, positionWorld, sin, texture, uv, varying } from 'three/tsl';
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

// Paint the braid once at boot and let mipmaps filter the filigree down to
// a few bright pixels in the distance. The compass matches the rider's cape.
function damask() {
  const cloth = document.createElement('canvas');
  cloth.width = 256;
  cloth.height = 1200;
  const c = cloth.getContext('2d')!;
  const blue = c.createLinearGradient(0, 0, 0, cloth.height);
  blue.addColorStop(0, REGALIA.silk);
  blue.addColorStop(0.62, REGALIA.azure);
  blue.addColorStop(1, REGALIA.silk);
  c.fillStyle = blue;
  c.fillRect(0, 0, cloth.width, cloth.height);
  c.strokeStyle = c.fillStyle = REGALIA.braid;
  c.lineWidth = 10;
  c.strokeRect(6, 6, 244, 1188);
  c.lineWidth = 3;
  c.strokeRect(18, 35, 220, 1130);
  c.fillRect(0, 0, 256, 22);
  c.beginPath();
  c.arc(128, 269, 76, Math.PI, 2 * Math.PI);
  c.lineTo(204, 740);
  c.lineTo(128, 1050);
  c.lineTo(52, 740);
  c.lineTo(52, 269);
  c.stroke();
  c.fillStyle = c.strokeStyle = REGALIA.ivory;
  c.beginPath();
  c.arc(128, 329, 62, 0, Math.PI * 2);
  c.lineWidth = 7;
  c.stroke();
  for (const [y, w, h] of [[329, 97, 184], [563, 16, 26], [669, 10, 17]]) {
    c.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4;
      c.lineTo(128 + Math.cos(a) * (i % 2 ? Math.min(28, w * 0.3) : w), y + Math.sin(a) * (i % 2 ? Math.min(28, w * 0.3) : h));
    }
    c.fill();
  }
  const map = new CanvasTexture(cloth);
  map.colorSpace = SRGBColorSpace;
  return map;
}

export function standardMaterial() {
  const m = new MeshBasicNodeMaterial();
  m.side = DoubleSide;
  const drop = float(1).sub(uv().y);
  const phase = drop.mul(10).add(positionLocal.x.mul(0.42)).sub(skyUniforms.time.mul(2.4));
  const fold = sin(uv().x.mul(13).add(sin(phase).mul(1.7)));
  const wave = sin(phase).mul(0.49).add(0.72).add(fold.mul(0.21));
  // Pin the top seam. Positive deflection keeps the folds off the stone.
  m.positionNode = positionLocal.add(normalLocal.mul(wave.mul(drop)));
  const light = varying(fold.mul(0.25).add(sin(phase).mul(0.13)).add(0.93));
  m.colorNode = applyWorldAerial(texture(damask()).rgb.mul(light), positionWorld, float(0.42));
  return m;
}
