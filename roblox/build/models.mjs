import fs from 'node:fs';
import path from 'node:path';
import { ConeGeometry, OctahedronGeometry, TorusGeometry, CatmullRomCurve3, Vector3, TubeGeometry } from 'three';
import { output } from './compile.mjs';
import { pack, web } from './data.mjs';
import { readGLB, reduce, shadowMap } from './glb.mjs';
import { shader } from './palette.mjs';
import { rockTexture, massif } from './rock.mjs';
import { scenery } from './scenery.mjs';
import { limestone } from './limestone.mjs';

const sources = {
  city: ['citadel', 1],
  rider: ['rider_bike', 0.32],
  gate: ['gate_arch', 0.49], aqueduct: ['aqueduct_arch', 0.46], ramp: ['bastion_ramp', 0.4],
  wall: ['fortress_wall_bay', 0.52], wallB: ['fortress_wall_bay_b', 0.52], wallC: ['fortress_wall_bay_c', 0.52],
  turretL: ['fortress_turret_large', 0.51], turretLB: ['fortress_turret_large_b', 0.48],
  turretS: ['fortress_turret_small', 0.49],
  cliff: ['cliff_slab', 0.2], cliffA: ['cliff_monolith_a', 0.35], cliffB: ['cliff_monolith_b', 0.35],
  cliffButtress: ['cliff_buttress', 0.33], ship: ['skyship', 0.3], alpine: ['alpine_range', 0.25],
  pines: ['pine_ridge_trees', 0.25],
};

// The rose above the arch is procedural in the original Citadel.ts.
function meridian() {
  const pieces = [new TorusGeometry(21, 1.28, 8, 64), new TorusGeometry(17.4, 0.53, 6, 64), new OctahedronGeometry(6)];
  for (let i = 0; i < 4; i++) {
    const angle = i * Math.PI / 2, length = i % 2 ? 23 : 27;
    pieces.push(new ConeGeometry(4.2, length, 4).translate(0, length / 2, 0).rotateZ(angle));
    pieces.push(new OctahedronGeometry(1).scale(1.35, 5, 1.35).translate(0, 18, 0).rotateZ(angle + Math.PI / 4));
  }
  for (const s of [-1, 1]) {
    const arc = [[62, -28], [40, -24], [27, -16], [20, -4]].map(([x, y]) => new Vector3(x * s, y, 0));
    pieces.push(new TubeGeometry(new CatmullRomCurve3(arc), 24, 1.04, 6));
    pieces.push(new ConeGeometry(5, 22, 6).translate(s * 12, -18, 0));
  }
  return pieces.map(geo => {
    geo.translate(85, 427, -19);
    const position = geo.attributes.position.array;
    const indices = geo.index?.array ?? Uint32Array.from({ length: position.length / 3 }, (_, i) => i);
    return { position, normals: geo.attributes.normal.array, indices, material: 'Meridian' };
  });
}

const byte = value => Math.min(255, Math.max(0, Math.round(value)));
const bounds = () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
function extend(b, p) {
  for (let k = 0; k < 3; k++) {
    b[k] = Math.min(b[k], p[k]); b[k + 3] = Math.max(b[k + 3], p[k]);
  }
}

// Keep triangles spatially local for camera culling, and under both Roblox limits.
function split(faces, emit, limit = 2000) {
  const box = bounds();
  for (const f of faces) for (const p of f) extend(box, p);
  const size = box.slice(3).map((max, k) => Math.max(0.001, max - box[k]));
  if (faces.length <= 19000 && (Math.max(...size) <= limit || faces.length < 240))
    return emit(faces, box, size);
  const k = size.indexOf(Math.max(...size));
  const average = face => face[0][k] + face[1][k] + face[2][k];
  faces.sort((a, b) => average(a) - average(b));
  const mid = Math.floor(faces.length / 2);
  split(faces.slice(0, mid), emit, limit);
  split(faces.slice(mid), emit, limit);
}

function encode(id, faces, box, size, rigged, texture) {
  const ids = new Map(), vertices = [], indices = [];
  for (const face of faces) for (const vertex of face) {
    if (!ids.has(vertex)) {
      ids.set(vertex, vertices.length); vertices.push(vertex);
    }
    indices.push(ids.get(vertex));
  }
  const stride = rigged ? 17 : texture ? 13 : 9;
  const bytes = Buffer.alloc(vertices.length * stride + indices.length * 2);
  let offset = 0;
  for (const v of vertices) {
    for (let i = 0; i < 3; i++) {
      bytes.writeUInt16LE(Math.round((v[i] - box[i]) / size[i] * 65535), offset);
      offset += 2;
    }
    for (let i = 3; i < (texture ? 6 : v.length); i++) bytes[offset++] = byte(v[i]);
    if (texture) for (const value of [v[6],v[7]]) {
      bytes.writeUInt16LE(Math.round(Math.min(1,Math.max(0,value))*65535),offset);
      offset+=2;
    }
  }
  for (const index of indices) { bytes.writeUInt16LE(index, offset); offset += 2; }
  pack(id, bytes);
  return { id, texture, center: size.map((s, i) => box[i] + s * 0.5), size, vertices: vertices.length, triangles: faces.length };
}

function createAsset(name, primitives, ratio, look, bones, texture, outputName=name) {
  const yaw = name === 'city' ? look.CITADEL_PLACEMENT.rotY :
    name === 'gateSun' ? 0.46 : name === 'gateShade' ? -0.42 : name === 'gateBright' ? 0.11 : 0;
  const [x, y, z] = look.SUN_DIR, s = Math.sin(yaw), c = Math.cos(yaw);
  const sun = [x * c - z * s, y, z * c + x * s];
  const city = name === 'city';
  const shade = shader(name, look, sun, city || /^(gate|wall)/.test(name) || ['aqueduct', 'ramp', 'turretL', 'turretLB', 'turretS'].includes(name)
    ? shadowMap(primitives, sun, city ? look.SHADOW.citadelSize : 768,
      city ? { pad: 4/look.CITADEL_PLACEMENT.scale, taps: look.SHADOW.taps } : null) : null);
  const faces = [];
  for (const p of primitives) {
    if (city && p.material === 'Citadel_Limestone') {
      limestone(p, shade, sun, faces);
      continue;
    }
    const indices = reduce(p, p.material === 'Meridian' ? 1 : p.material === 'Rider_Hair' ? 0.043 : ratio);
    const vertices = new Map();
    function vertex(i) {
      if (vertices.has(i)) return vertices.get(i);
      const v = [p.position[i * 3], p.position[i * 3 + 1], p.position[i * 3 + 2], ...(texture ? [255,255,255,p.uv[i*2],p.uv[i*2+1]] : p.colorAt ? p.colorAt(i) : shade(p, i))];
      if (bones) {
        const joints = [0, 0, 0, 0], weights = [0, 0, 0, 0];
        if (p.joints) {
          for (let k = 0; k < 4; k++) {
            joints[k] = bones.indexOf(p.joints[p.bones[i * 4 + k]]) + 1;
            weights[k] = p.weights[i * 4 + k] * 255;
          }
        } else {
          joints[0] = bones.indexOf(p.parent) + 1;
          weights[0] = 255;
        }
        if (!joints[0]) throw Error('Missing bone on ' + p.node);
        v.push(...joints, ...weights);
      }
      if (v.some(n => !Number.isFinite(n))) throw Error('Invalid color or position on ' + p.material);
      vertices.set(i, v);
      return v;
    }
    for (let i = 0; i < indices.length; i += 3)
      faces.push([vertex(indices[i]), vertex(indices[i + 1]), vertex(indices[i + 2])]);
  }
  const chunks = [];
  split(faces, (batch, b, size) => chunks.push(encode(outputName + (city ? 'Fine' : name.startsWith('alpine') ? '_' : '') + (chunks.length + 1), batch, b, size, !!bones, texture)), name === 'alpine' || name === 'alpine1' ? 106 : name.startsWith('alpine') ? 225 : 2000);
  console.log(outputName, faces.length, 'triangles,', chunks.length, 'chunks');
  return chunks;
}

// RiderView.buildBackFields samples the unsimplified jersey in bind space.
// Store the same 4 cm collision fields before reducing the rendered model.
function backField(name, primitives) {
  const points = [], box = bounds(), cell = 0.04;
  for (const p of primitives) {
    if (!p.joints?.includes(name)) continue;
    for (let i = 0; i < p.position.length / 3; i++) {
      let weight = 0;
      for (let j = i * 4; j < i * 4 + 4; j++)
        if (p.joints[p.bones[j]] === name) weight += p.weights[j];
      if (weight < 0.3) continue;
      const point = p.position.slice(3 * i, 3 * i + 3);
      extend(box, point);
      points.push(point);
    }
  }
  if (points.length < 30) throw Error('Missing cloth collider ' + name);
  const [x0, y0, , x1, y1] = box;
  const nx = Math.ceil((x1 - x0) / cell) + 1, ny = Math.ceil((y1 - y0) / cell) + 1;
  let z = Array(nx * ny).fill(-Infinity);
  for (const [x, y, height] of points) {
    const i = Math.round((y - y0) / cell) * nx + Math.round((x - x0) / cell);
    z[i] = Math.max(z[i], height);
  }
  for (let pass = 0; pass < 2; pass++) {
    z = z.map((value, i) => {
      for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        if (i % nx + k < 0 || i % nx + k >= nx) continue;
        value = Math.max(value, z[i + j * nx + k] ?? -Infinity);
      }
      return value;
    });
  }
  const min = Math.min(...z.filter(Number.isFinite));
  return { name, x0, y0, cell, nx, ny, z: z.map(x => Number.isFinite(x) ? x : min) };
}

// Ask the web renderer for each prop. This includes the high and low shutter,
// the stand behind it and the normal-based light on every painted face.
async function practiceItems(load, manifest) {
  const yard = await load('world/course/yard');
  const { ParkItems } = await load('render/ParkItems');
  const scene = new ParkItems(yard.buildYard(yard.defaults.map((_, i) => yard.defaultPlot(i))).course);
  for (const [kind, geometry] of scene.shapes) {
    const { position, color } = geometry.attributes;
    const faces = [], chunks = [];
    const vertex = i => [position.getX(i), position.getY(i), position.getZ(i),
      ...[color.getX(i), color.getY(i), color.getZ(i)].map(v =>
        byte(255 * (v < 0.0031308 ? v * 12.92 : 1.055 * v ** (1/2.4) - 0.055)))];
    if (geometry.index) throw Error('Update the indexed park item exporter');
    for (let i = 0; i < position.count; i += 3)
      faces.push([vertex(i), vertex(i+1), vertex(i+2)]);
    split(faces, (batch, b, size) => chunks.push(encode('prop_' + kind, batch, b, size, false)));
    manifest.meshes['prop_' + kind] = chunks;
  }
  scene.dispose();
}

export async function models() {
  const look = await web(async load => ({
    ...await load('config/look'), ...await load('config/horizonLook'), ...await load('config/fortressLook'),
  }));
  const manifest = { meshes: {} };
  const blocks = await scenery(look, (name, geometry) => {
    manifest.meshes[name] = createAsset(name,[geometry],1,look);
  });
  for (const [name, [file, ratio]] of Object.entries(sources)) {
    const { primitives, nodes } = await readGLB(file);
    if (name === 'city') primitives.push(...meridian());
    if (/^(wall|turret)/.test(name)) {
      for (const p of primitives) if (p.material !== 'Fortress_Moss') blocks(p);
    }
    if (name === 'rider') {
      manifest.nodes = nodes;
      manifest.bones = Object.keys(nodes);
      manifest.backs = ['Torso', 'Pelvis'].map(bone => backField(bone, primitives));
    }
    if (name === 'gate') {
      // The first two gates turn in opposite directions on the same slope.
      // Keep their broad sunlit face and their blue returns as separate bakes.
      for (const id of ['gate', 'gateSun', 'gateShade', 'gateBright'])
        manifest.meshes[id] = createAsset(id, primitives, ratio, look);
    } else if (name === 'ship') {
      // Only the blue canvas takes dye. Preserve the hull, rigging and trim.
      const pigments = [[0.09,0.24,1],[0.025,0.65,0.62],[0.08,0.43,0.95],[0.47,0.14,0.93],[1,0.095,0.075]];
      for (const [i,dye] of pigments.entries()) {
        const id=i===0 ? 'ship' : 'ship'+i;
        manifest.meshes[id] = createAsset(id,primitives.map(p=>({...p,dye})),ratio,look);
      }
    } else if (name === 'alpine') {
      for (let i=0; i<2+look.ALPINE.back.length; i++) {
        const id = i ? name+i : name;
        const mountain = massif(primitives[0],look.ALPINE,i);
        const surface = await rockTexture(id,primitives[0],look,i,mountain.position);
        manifest.meshes[id] = createAsset(id, [mountain],
          i<2 ? 0.48 : 0.18, look, null, surface);
      }
    } else if (name.startsWith('cliff') && primitives.length===1 && primitives[0].tangent) {
      const surface = await rockTexture(name, primitives[0],look);
      // The fracture maps contain thousands of tiny UV islands. Simplifying
      // across those seams stretches the dark gutter across an entire face.
      manifest.meshes[name] = createAsset(name, primitives, 1, look, null, surface);
      const vista='vista_'+name;
      manifest.meshes[vista]=createAsset(name,primitives,0.09,look,null,null,vista);
    } else if (name === 'pines') {
      for (const [i, p] of primitives.entries())
        manifest.meshes['pine' + (i + 1)] = createAsset('pine' + (i + 1), [p], ratio, look);
    } else {
      // The mantle is only a source for the grass bank in Fortress.ts.
      const pieces = /^(wall|turret)/.test(name) ? primitives.filter(p => p.material !== 'Fortress_Moss') : primitives;
      manifest.meshes[name] = createAsset(name, pieces, ratio, look, name === 'rider' ? manifest.bones : null);
    }
    // The skyline keeps the original silhouettes beyond the detailed
    // flags and ivy. Unrigged meshes stay inexpensive to move in batches.
    if (/^(wall|turret|aqueduct|gate)/.test(name)) {
      const id = 'vista_'+name;
      const kit = primitives.filter(p=>p.material!=='Fortress_Moss');
      const ratio = name==='gate' ? 0.23 : name==='aqueduct' ? 0.15 : 0.10;
      manifest.meshes[id]=createAsset(name==='gate' ? 'gateBright' : name,kit,ratio,look,null,null,id);
    }
  }
  await web(load => practiceItems(load, manifest));
  const ids = Object.values(manifest.meshes).flatMap(group => group.map(chunk => chunk.id));
  if (new Set(ids).size !== ids.length) throw Error("Duplicate mesh data key");
  fs.writeFileSync(path.join(output, 'generated/Manifest.txt'), JSON.stringify(manifest));
}
