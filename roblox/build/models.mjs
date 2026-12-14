import fs from 'node:fs';
import path from 'node:path';
import { output } from './compile.mjs';
import { pack, web } from './data.mjs';
import { readGLB, reduce, shadowMap } from './glb.mjs';
import { shader } from './palette.mjs';
import { rockTexture, massif } from './rock.mjs';
import { scenery } from './scenery.mjs';
import { surfaces, kitSurface, paving } from './surfaces.mjs';
import { limestone } from './limestone.mjs';
import { riderCaster } from './caster.mjs';
import { sunlight } from './sunlight.mjs';

const sources = {
  city: 'citadel', rider: 'rider_bike',
  gate: 'gate_arch', aqueduct: 'aqueduct_arch', ramp: 'bastion_ramp',
  wall: 'fortress_wall_bay', wallB: 'fortress_wall_bay_b', wallC: 'fortress_wall_bay_c',
  turretL: 'fortress_turret_large', turretLB: 'fortress_turret_large_b', turretS: 'fortress_turret_small',
  cliff: 'cliff_slab', cliffA: 'cliff_monolith_a', cliffB: 'cliff_monolith_b', cliffButtress: 'cliff_buttress',
  ship: 'skyship', alpine: 'alpine_range', pines: 'pine_ridge_trees',
};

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

function encode(id, faces, box, size, rigged, texture, finish) {
  const ids = new Map(), vertices = [], indices = [];
  for (const face of faces) for (const vertex of face) {
    if (!ids.has(vertex)) {
      ids.set(vertex, vertices.length); vertices.push(vertex);
    }
    indices.push(ids.get(vertex));
  }
  const stride = 9 + (rigged ? 8 : 0) + (texture || finish?.normal ? 4 : 0) + (finish ? 3 : 0);
  const joints = new Set();
  const bytes = Buffer.alloc(vertices.length * stride + indices.length * 2);
  let offset = 0;
  for (const v of vertices) {
    for (let i = 0; i < 3; i++) {
      bytes.writeUInt16LE(Math.round((v[i] - box[i]) / size[i] * 65535), offset);
      offset += 2;
    }
    for (let i = 3; i < 6; i++) bytes[offset++] = byte(v[i]);
    let j = 6;
    if (texture || finish?.normal) {
      for (const value of [v[j++], v[j++]]) {
        if (rigged) bytes.writeInt16LE(Math.round(value * 1024), offset);
        else bytes.writeUInt16LE(Math.round(Math.min(1, Math.max(0, value)) * 65535), offset);
        offset += 2;
      }
    }
    if (finish) for (let i = 0; i < 3; i++) bytes[offset++] = byte(128 + v[j++] * 127);
    if (rigged) {
      for (let i = 0; i < 4; i++) if (byte(v[j + i + 4])) joints.add(v[j + i]);
      for (let i = 0; i < 8; i++) bytes[offset++] = byte(v[j++]);
    }
    if (j !== v.length) throw Error('Incorrect vertex format for ' + id);
  }
  for (const index of indices) { bytes.writeUInt16LE(index, offset); offset += 2; }
  pack(id, bytes);
  return { id, texture, finish, joints: rigged ? [...joints] : undefined, center: size.map((s, i) => box[i] + s * 0.5), size, vertices: vertices.length, triangles: faces.length };
}

// RiderMaterial carries strand thickness in the ribbon edges. At a typical
// chase-camera distance the smallest tips fall between pixel centres.
// Widen in the authored tangent plane, with a tapered tip. Group the
// flutter phases into locks to let Roblox skin all the ribbons on the GPU.
const lockCount = 12;
function strand(p, i, v, bones, look) {
  const t = p.colors[4*i+1], id = p.colors[4*i+2];
  const ax = p.normals[3*i], ay = p.normals[3*i+1], az = p.normals[3*i+2];
  const tx = p.tangent[4*i], ty = p.tangent[4*i+1], tz = p.tangent[4*i+2];
  const side = [ay*tz-az*ty, az*tx-ax*tz, ax*ty-ay*tx];
  const width = 0.000125 + (1-t)**1.9 * 0.001075;
  const wanted = 5 * (2*Math.tan(Math.PI/6)/1080) * look.RIDER.hairMinPx * 0.5 * (1-0.7*t*t);
  const widen = Math.max(0, wanted-width) * (p.uv[2*i]*2-1) / Math.max(1e-5,Math.hypot(...side));
  for (let j=0; j<3; j++) v[j] += side[j]*widen;
  const lock = Math.min(lockCount-1, Math.floor(id*lockCount));
  const tip = Math.round(t*t*255);
  v.push(bones.indexOf('Head')+1, bones.indexOf('Lock'+lock)+1, 0, 0, 255-tip, tip, 0, 0);
}

function createAsset(name, primitives, ratio, look, bones, texture, outputName=name) {
  const yaw = name === 'city' || name === 'meridian' ? look.CITADEL_PLACEMENT.rotY :
    name === 'gateSun' ? 0.46 : name === 'gateShade' ? -0.42 : name === 'gateBright' ? 0.11 : 0;
  const [x, y, z] = look.SUN_DIR, s = Math.sin(yaw), c = Math.cos(yaw);
  const sun = [x * c - z * s, y, z * c + x * s];
  const city = name === 'city';
  const shade = shader(name, look, sun, city || /^(gate|wall|parapet|cairn)/.test(name) || ['aqueduct', 'ramp', 'turretL', 'turretLB', 'turretS'].includes(name)
    ? shadowMap(primitives, sun, city ? look.SHADOW.citadelSize : 768,
      city ? { pad: 4/look.CITADEL_PLACEMENT.scale, taps: look.SHADOW.taps } : null) : null);
  const faces = [], groups = new Map();
  const kit = !outputName.startsWith('vista_') && /^(gate|aqueduct|ramp)/.test(name);
  for (const p of primitives) {
    if (city && p.material === 'Citadel_Limestone') {
      limestone(p, shade, sun, faces);
      continue;
    }
    const finish = outputName === name ? p.finish : null;
    // Keep UV islands and rig vertices intact at riding distance. The
    // distant silhouettes have their own geometry budget and no maps.
    const indices = reduce(p, finish?.normal ? 1 : ratio);
    const vertices = new Map();
    function vertex(i) {
      if (vertices.has(i)) return vertices.get(i);
      const rgb = texture ? [255, 255, 255] : p.colorAt ? p.colorAt(i) : shade(p, i);
      const v = [p.position[i * 3], p.position[i * 3 + 1], p.position[i * 3 + 2], ...rgb];
      if (texture || finish?.normal) v.push(p.uv[i * 2], p.uv[i * 2 + 1]);
      if (finish || kit) v.push(p.normals[i * 3], p.normals[i * 3 + 1], p.normals[i * 3 + 2]);
      if (p.binding) {
        v.push(p.binding.get(i), 0, 0, 0, 255, 0, 0, 0);
      } else if (bones && p.material === 'Rider_Hair' && p.tangent) {
        strand(p, i, v, bones, look);
      } else if (bones) {
        const joints = [0, 0, 0, 0], weights = [0, 0, 0, 0];
        if (p.joints) {
          for (let k = 0; k < 4; k++) {
            joints[k] = bones.indexOf(p.joints[p.bones[i * 4 + k]]) + 1;
            weights[k] = p.weights[i * 4 + k] * 255;
          }
        } else {
          // The seat, rails and the top ring of the telescoping post
          // share the frame material. Leave the lower ring on the frame.
          const seat = p.parent === 'FrameGroup' && v[1] > 0.8 && v[2] > 0;
          joints[0] = bones.indexOf(seat ? 'Saddle' : p.parent) + 1;
          weights[0] = 255;
        }
        if (!joints[0]) throw Error('Missing bone on ' + p.node);
        v.push(...joints, ...weights);
      }
      if (v.some(n => !Number.isFinite(n))) throw Error('Invalid color or position on ' + p.material);
      vertices.set(i, v);
      return v;
    }
    for (let i = 0; i < indices.length; i += 3) {
      const surface = kit ? kitSurface(p, indices[i], look.CITADEL_KIT) : finish;
      let batch = faces;
      if (surface) {
        if (!groups.has(surface.id)) groups.set(surface.id, { surface, faces: [] });
        batch = groups.get(surface.id).faces;
      }
      batch.push([vertex(indices[i]), vertex(indices[i + 1]), vertex(indices[i + 2])]);
    }
  }
  const chunks = [];
  if (faces.length) {
    if (texture?.partition) {
      for (const tile of texture.partition(faces)) groups.set(tile.texture.id, tile);
    } else groups.set('plain', { faces });
  }
  for (const { surface, texture: map = texture, faces: group } of groups.values()) {
    split(group, (batch, box, size) => {
      const id = outputName + (city ? 'Fine' : name.startsWith('alpine') ? '_' : '') + (chunks.length + 1);
      chunks.push(encode(id, batch, box, size, !!bones, map, surface));
    }, name.startsWith('alpine') ? 320 : 2000);
  }
  console.log(outputName, chunks.reduce((sum, c) => sum + c.triangles, 0), 'triangles,', chunks.length, 'chunks');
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

// Intersect the collar seam with the back of the actual jersey. Combine
// the three vertices' skin weights per joint so a stitch still lands on
// its triangle when the rider leans or reaches forward for the bars.
function collar(primitives, nodes, cols) {
  const shirt = primitives.find(p => p.node === 'Rider_TShirt' && p.material === 'Rider_SuitWhite');
  const { position, indices, joints, bones, weights } = shirt;
  const center = nodes.CapeAnchorCenter.offset;
  const ends = [nodes.CapeAnchorLeft.offset, nodes.CapeAnchorRight.offset];
  return Array.from({ length: cols }, (_, k) => {
    const u = k * 2 / (cols - 1) - 1, outer = ends[u < 0 ? 0 : 1];
    const x = center[0] + (outer[0] - center[0]) * Math.abs(u);
    const y = center[1] + (outer[1] - center[1]) * Math.abs(u) - 0.016 - 0.016 * u * u;
    let max = -Infinity, hit;
    for (let j = 0; j < indices.length; j += 3) {
      const a = indices[j] * 3, b = indices[j+1] * 3, c = indices[j+2] * 3;
      const ax = position[a], ay = position[a+1];
      const ux = position[b] - ax, uy = position[b+1] - ay;
      const vx = position[c] - ax, vy = position[c+1] - ay;
      const det = ux * vy - uy * vx;
      if (Math.abs(det) < 1e-10) continue;
      const s = ((x - ax) * vy - (y - ay) * vx) / det;
      const t = (ux * (y - ay) - uy * (x - ax)) / det;
      if (s < 0 || t < 0 || s + t > 1) continue;
      const z = (1 - s - t) * position[a+2] + s * position[b+2] + t * position[c+2];
      if (z > max) {
        hit = [[a / 3, 1 - s - t], [b / 3, s], [c / 3, t]];
        max = z;
      }
    }
    if (!hit) throw Error('Cape seam misses the shirt at stitch ' + k);
    const weighted = new Map();
    for (const [i, blend] of hit) {
      // Match the normalized byte weights in Mesh.vertexBones.
      const skin = Array.from({ length: 4 }, (_, j) => byte(weights[i * 4 + j] * 255));
      const sum = skin.reduce((a, b) => a + b);
      for (let j = 0; j < 4; j++) {
        if (!skin[j]) continue;
        const w = blend * skin[j] / sum, bone = joints[bones[i * 4 + j]];
        if (!weighted.has(bone)) weighted.set(bone, [0, 0, 0, 0]);
        const p = weighted.get(bone);
        for (let q = 0; q < 3; q++) p[q] += position[i * 3 + q] * w;
        p[3] += w;
      }
    }
    return Array.from(weighted, ([bone, [a,b,c,w]]) => [bone, a/w, b/w, c/w, w]);
  });
}

// Ask the web renderer for each prop. This includes the high and low shutter,
// the stand behind it and the normal-based light on every painted face.
async function practiceItems(load, manifest) {
  const yard = await load('world/course/yard');
  const { ParkItems } = await load('render/ParkItems');
  const scene = new ParkItems(yard.buildYard(yard.defaults.map((_, i) => yard.defaultPlot(i))).course);
  manifest.propBoxes = {};
  for (const [kind, geometry] of scene.shapes) {
    const { position, color } = geometry.attributes;
    const faces = [], chunks = [];
    const vertex = i => [position.getX(i), position.getY(i), position.getZ(i),
      ...[color.getX(i), color.getY(i), color.getZ(i)].map(v =>
        byte(255 * (v < 0.0031308 ? v * 12.92 : 1.055 * v ** (1/2.4) - 0.055)))];
    if (geometry.index) throw Error('Update the indexed park item exporter');
    // ParkItems.model emits unindexed boxes. Retain the structural solids
    // for the moving silhouettes, omitting the thin painted chevrons.
    if (position.count % 36) throw Error('Update the park item shadow exporter');
    const boxes = manifest.propBoxes[kind] = [];
    for (let i = 0; i < position.count; i += 36) {
      const b = bounds();
      for (let j = i; j < i + 36; j++) extend(b, [position.getX(j), position.getY(j), position.getZ(j)]);
      if (b[4] - b[1] <= 0.14 || b[5] - b[2] <= 0.14) continue;
      // Thin trim around a post or across a tyre bump belongs to its
      // parent solid. Don't cast two layers on the same patch of floor.
      const parent = boxes.find(a => b.slice(0, 3).every((v, k) =>
        v >= a[k] - 0.06 && b[k + 3] <= a[k + 3] + 0.06));
      if (parent) {
        extend(parent, b); extend(parent, b.slice(3));
      } else boxes.push(b);
    }
    if (!boxes.length) throw Error(`No shadow geometry for ${kind}`);
    for (let i = 0; i < position.count; i += 3)
      faces.push([vertex(i), vertex(i+1), vertex(i+2)]);
    split(faces, (batch, b, size) => chunks.push(encode('prop_' + kind, batch, b, size, false)));
    manifest.meshes['prop_' + kind] = chunks;
  }
  scene.dispose();
}

// Keep a single full-resolution hull for the fleet. The sail cloth
// changes dye and the three narrow pennants are the only moving pieces.
// TEXCOORD_0 in skyship.glb stores distance from the pin and wave phase.
function ships(manifest, [p], look) {
  const hull = [], silk = [], tails = [];
  function dyed(i) {
    const k = 4 * i;
    return p.colors[k + 2] - p.colors[k] > 0.036 && p.colors[k] < 0.44;
  }
  for (let i = 0; i < p.indices.length; i += 3) {
    const face = p.indices.subarray(i, i + 3);
    const group = face.some(i => p.uv[2 * i] > 0) ? tails : face.some(dyed) ? silk : hull;
    group.push(...face);
  }
  const stations = new Map();
  const pins = [];
  const binding = new Map();
  for (const i of tails) {
    const d = p.uv[i * 2], phase = p.uv[i * 2 + 1];
    const key = [d, phase].join(',');
    if (!stations.has(key)) {
      pins.push([d, phase]);
      stations.set(key, pins.length);
    }
    binding.set(i, stations.get(key));
  }
  if (!pins.length || pins.length > 255) throw Error('Invalid skyship pennant rig');
  const pigments = [[0.09, 0.24, 1], [0.025, 0.65, 0.62], [0.08, 0.43, 0.95], [0.47, 0.14, 0.93], [1, 0.095, 0.075]];
  const geometry = (triangles, dye, extra) => [{
    ...p, dye, indices: Uint32Array.from(triangles), finish: { id: 'Sailcloth', roughness: 0.72 }, ...extra,
  }];
  const meshes = manifest.meshes;
  manifest.pennants = pins;
  meshes.shipHull = createAsset('shipHull', geometry(hull, pigments[0]), 1, look);
  for (const [i, dye] of pigments.entries()) {
    const id = 'ship' + (i || '');
    meshes[id] = createAsset(id, geometry(silk, dye), 1, look);
    const flag = id + 'Flag';
    meshes[flag] = createAsset(flag, geometry(tails, dye, { binding }), 1, look, pins);
    const all = [...meshes.shipHull, ...meshes[id], ...meshes[flag]];
    if (all.reduce((sum, chunk) => sum + 3 * chunk.triangles, 0) !== p.indices.length) {
      throw Error('Missing skyship geometry for ' + id);
    }
  }
}

export async function models() {
  const look = await web(async load => ({
    ...await load('config/look'), ...await load('config/horizonLook'), ...await load('config/fortressLook'),
    cloth: (await load('sim/cape/ClothSim')).CAPE_CLOTH,
  }));
  const surface = surfaces();
  const manifest = { meshes: {}, moss: look.MOSS_PROVINCE };
  const road = new Map();
  const stone = {};
  const blocks = await scenery(look, (name, geometry) => {
    if (geometry.blocks) road.set(name, geometry);
    else manifest.meshes[name] = createAsset(name,[geometry],1,look);
  });
  for (const [name, file] of Object.entries(sources)) {
    const { primitives, nodes } = await readGLB(file);
    if (/^(wall|turret)/.test(name)) {
      blocks(name,primitives);
    }
    for (const p of primitives) {
      if (p.material !== 'Fortress_Moss') p.finish = await surface(name, p);
    }
    if (name === 'wall') {
      // The untextured procedural stones share the wall's relief and
      // roughness without allocating more runtime images.
      const rock = primitives.find(p => p.material === 'Fortress_Stone');
      await paving(rock);
      const limestone = rock.finish;
      for (const [id, p] of road) {
        stone[id] = [p];
        p.finish = limestone;
        manifest.meshes[id] = createAsset(id, [p], 1, look);
      }
    }
    if (/^(gate|aqueduct|ramp|wall|turret)/.test(name))
      stone[name] = primitives.filter(p => p.material !== 'Fortress_Moss');
    if (name === 'rider') {
      for (let i=0; i<lockCount; i++)
        nodes['Lock'+i] = { parent:'Head', offset:nodes.Head.offset, phase:(i+0.5)/lockCount * 41.3 };
      nodes.Saddle = { parent: 'FrameGroup', offset: [0, 0.996, 0.252] };
      manifest.nodes = nodes;
      manifest.bones = Object.keys(nodes);
      manifest.caster = riderCaster(primitives);
      manifest.collar = collar(primitives, nodes, look.cloth.cols);
      manifest.backs = ['Torso', 'Pelvis'].map(bone => backField(bone, primitives));
    }
    if (name === 'gate') {
      // The first two gates turn in opposite directions on the same slope.
      // Keep their broad sunlit face and their blue returns as separate bakes.
      for (const id of ['gate', 'gateSun', 'gateShade', 'gateBright'])
        manifest.meshes[id] = createAsset(id, primitives, 1, look);
    } else if (name === 'ship') {
      ships(manifest, primitives, look);
    } else if (name === 'alpine') {
      for (let i=0; i<2+look.ALPINE.back.length; i++) {
        const id = i ? name+i : name;
        const mountain = massif(primitives[0],look.ALPINE,i);
        const surface = await rockTexture(id,primitives[0],look,i,mountain);
        manifest.meshes[id] = createAsset(id, [mountain],
          1, look, null, surface);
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
        manifest.meshes['pine' + (i + 1)] = createAsset('pine' + (i + 1), [p], 1, look);
    } else {
      // The mantle is only a source for the grass bank in Fortress.ts.
      const pieces = /^(wall|turret)/.test(name) ? primitives.filter(p => p.material !== 'Fortress_Moss') : primitives;
      manifest.meshes[name] = createAsset(name, pieces, 1, look, name === 'rider' ? manifest.bones : null);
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
  manifest.sunlight = await web(async load =>
    sunlight((await load('world/course/descent')).buildDescent(), stone, look.SUN_DIR));
  const ids = Object.values(manifest.meshes).flatMap(group => group.map(chunk => chunk.id));
  if (new Set(ids).size !== ids.length) throw Error("Duplicate mesh data key");
  fs.writeFileSync(path.join(output, 'generated/Manifest.txt'), JSON.stringify(manifest));
}
