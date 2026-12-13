// Read the baked Blender geometry directly. The source GLBs have no sparse or
// compressed accessors. Their linear COLOR_0 holds the same AO / pigment the
// WebGPU materials use. Studio does not need to download any of the GLBs.
import fs from 'node:fs';
import path from 'node:path';
import { MeshoptSimplifier as simplify } from 'meshoptimizer';
import { root } from './compile.mjs';

const types = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const channels = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const zero = [0, 0, 0];

export async function readGLB(name) {
  await simplify.ready;
  const bytes = fs.readFileSync(path.join(root, 'public/assets/models', name + '.glb'));
  const end = 20 + bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.toString('utf8', 20, end));
  function read(id) {
    const a = doc.accessors[id], b = doc.bufferViews[a.bufferView];
    const C = types[a.componentType], size = channels[a.type];
    if (a.sparse || b.buffer || !C || !size) throw Error('Re-export ' + name + ' without compression');
    const stride = (b.byteStride ?? size * C.BYTES_PER_ELEMENT) / C.BYTES_PER_ELEMENT;
    const start = bytes.byteOffset + end + 8 + (b.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const raw = new C(bytes.buffer, start, stride * (a.count - 1) + size);
    if (!a.normalized && stride === size) return raw;
    const max = a.normalized ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType] : 1;
    const result = new Float32Array(a.count * size);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < size; k++)
      result[i * size + k] = Math.max(-1, raw[i * stride + k] / max);
    return result;
  }

  function image(id) {
    if (id == null) return;
    const texture = doc.textures[id];
    const source = texture.source ?? texture.extensions?.EXT_texture_webp?.source;
    if (source == null) return;
    const entry = doc.bufferViews[doc.images[source].bufferView];
    const start = end + 8 + (entry.byteOffset ?? 0);
    return bytes.subarray(start, start + entry.byteLength);
  }
  const nodes = {}, primitives = [];
  function visit(index, parent, anchor) {
    const node = doc.nodes[index];
    if (node.scale || node.rotation || node.matrix) throw Error(name + ' needs a full matrix transform');
    const offset = (node.translation ?? zero).map((x, i) => x + anchor[i]);
    if (node.mesh == null) nodes[node.name] = { parent, offset };
    else {
      const joints = doc.skins?.[node.skin]?.joints.map(j => doc.nodes[j].name);
      for (const p of doc.meshes[node.mesh].primitives) {
        const { POSITION, COLOR_0, NORMAL, JOINTS_0, WEIGHTS_0, TEXCOORD_0, TANGENT } = p.attributes;
        const material = doc.materials[p.material];
        if (p.mode != null && p.mode !== 4) throw Error('Expected triangle geometry');
        const position = read(POSITION);
        if (name === 'rider_bike')
          for (let i = 0; i < position.length; i++) position[i] += offset[i % 3];
        let colors = COLOR_0 == null ? null : read(COLOR_0);
        if (colors && doc.accessors[COLOR_0].type === 'VEC3') {
          const rgb = colors;
          colors = Float32Array.from({ length: rgb.length * 4 / 3 }, (_, i) =>
            i % 4 === 3 ? 1 : rgb[3 * Math.floor(i / 4) + i % 4]);
        }
        primitives.push({ node: node.name, parent, position, indices: Uint32Array.from(read(p.indices)),
          normals: read(NORMAL), colors,
          material: material.name, joints,
          uv: TEXCOORD_0 == null ? null : read(TEXCOORD_0), tangent: TANGENT == null ? null : read(TANGENT),
          pigment: image(material.pbrMetallicRoughness?.baseColorTexture?.index),
          normalMap: image(material.normalTexture?.index), relief: material.normalTexture?.scale ?? 1,
          weights: joints && read(WEIGHTS_0), bones: joints && read(JOINTS_0) });
      }
    }
    for (const child of node.children ?? []) visit(child, node.name, offset);
  }
  for (const index of doc.scenes[doc.scene ?? 0].nodes) visit(index, null, zero);
  return { nodes, primitives };
}

// Reduce in object space before quantizing. Permit seam crossings so a band of
// decorative stone or a row of shingles doesn't blow the near-camera budget.
export function reduce(p, ratio) {
  if (ratio >= 1 || p.indices.length <= 36) return p.indices;
  const count = Math.max(12, Math.round(p.indices.length / 3 * ratio)) * 3;
  const [out] = simplify.simplify(p.indices, p.position, 3, count, 0.08, ['Permissive', 'Prune']);
  if (out.length < 3 || (out.length > count * 2 && count > 6000)) {
    return simplify.simplifySloppy(p.indices, p.position, 3, null, count, 0.1)[0];
  }
  return out;
}

// Orthographic depth bake in the original sun direction. It retains the light
// between the seven nested arch rings, even in Studio's lowest lighting mode.
export function shadowMap(primitives, sun, size, fit) {
  const [sx, sy, sz] = sun;
  const len = Math.hypot(sx, sz);
  const u = [sz / len, 0, -sx / len], v = [-sy * sx / len, len, -sy * sz / len];
  const dot = (p, i, a) => p[i] * a[0] + p[i + 1] * a[1] + p[i + 2] * a[2];
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const { position: p } of primitives) for (let i = 0; i < p.length; i += 3) {
    const x = dot(p, i, u), y = dot(p, i, v);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const pad = fit?.pad ?? 0;
  const k = (size - 3) / (Math.max(x1 - x0, y1 - y0) + 2 * pad);
  const kx = fit ? (size - 3) / (x1 - x0 + 2 * pad) : k;
  const ky = fit ? (size - 3) / (y1 - y0 + 2 * pad) : k;
  const depth = new Float32Array(size * size).fill(-Infinity);
  const project = (p, i) => [1 + (dot(p, i, u) - x0 + pad) * kx, 1 + (dot(p, i, v) - y0 + pad) * ky, dot(p, i, sun)];
  for (const { indices, position: p } of primitives) for (let f = 0; f < indices.length; f += 3) {
    const [x, y, z] = project(p, 3 * indices[f]);
    const [a, b, c] = project(p, 3 * indices[f + 1]);
    const [d, e, h] = project(p, 3 * indices[f + 2]);
    const det = (a - x) * (e - y) - (b - y) * (d - x);
    if (Math.abs(det) < 0.0001) continue;
    for (let j = Math.ceil(Math.min(y, b, e)); j <= Math.max(y, b, e); j++)
      for (let i = Math.ceil(Math.min(x, a, d)); i <= Math.max(x, a, d); i++) {
        const l = ((i - x) * (e - y) - (j - y) * (d - x)) / det;
        const r = ((a - x) * (j - y) - (b - y) * (i - x)) / det;
        if (l >= 0 && r >= 0 && l + r <= 1)
          depth[j * size + i] = Math.max(depth[j * size + i], z + l * (c - z) + r * (h - z));
      }
  }
  const taps = fit?.taps ?? 7;
  const disk = Array.from({length:taps}, (_,i) => {
    const r = fit ? Math.sqrt((i+0.5)/taps) : Math.sqrt(i/6);
    const angle = i * 2.399963229728653;
    return [kx*r*Math.cos(angle), ky*r*Math.sin(angle)];
  });
  const sample = (position, index, kernel) => {
    const [x, y, z] = project(position, index);
    if (!kernel) return depth[Math.round(y) * size + Math.round(x)] < z + 1.8 / k;
    let lit = 0;
    for (const [dx,dy] of disk) {
      const col = Math.round(x + kernel * dx), row = Math.round(y + kernel * dy);
      if (col < 0 || col >= size || row < 0 || row >= size ||
          depth[row * size + col] < z + (fit ? 1.6 : 1.8) / k) lit++;
    }
    if (!fit) return lit / taps;
    // As in SunMap.visibility, fade to open sun at the edge of the fit.
    const edge = Math.max(Math.abs(x/size-0.5),Math.abs(y/size-0.5));
    const fade = Math.min(1,Math.max(0,(edge-0.47)/0.03));
    return (lit + (taps-lit) * fade*fade*(3-2*fade)) / taps;
  };
  sample.texel=1/k;
  return sample;
}
