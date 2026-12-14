// Check the serialized buffers Studio will actually load. Run after "npm run build".
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { output } from '../build/compile.mjs';
import { readGLB } from '../build/glb.mjs';

const dir = path.join(output, 'generated');
const { meshes, sunlight } = JSON.parse(fs.readFileSync(path.join(dir, 'Manifest.txt')));
function read(id) {
  const part = n => fs.readFileSync(path.join(dir, 'Data', id, n + '.txt'), 'utf8');
  const [count, first] = part(1).split(':');
  let base64 = first;
  for (let i = 2; i <= Number(count); i++) base64 += part(i);
  return zstdDecompressSync(Buffer.from(base64, 'base64'));
}

const sources = {
  gate: 'gate_arch', aqueduct: 'aqueduct_arch', ramp: 'bastion_ramp', city: 'citadel',
  wall: 'fortress_wall_bay', wallB: 'fortress_wall_bay_b', wallC: 'fortress_wall_bay_c',
  turretL: 'fortress_turret_large', turretLB: 'fortress_turret_large_b', turretS: 'fortress_turret_small',
  cliff: 'cliff_slab', cliffA: 'cliff_monolith_a', cliffB: 'cliff_monolith_b', cliffButtress: 'cliff_buttress',
};
// Read the same u16 coordinates as Mesh.decode. Colour, normal and
// position each use three components, and each face uses three u16 indices.
const vertexBytes = 6 + 3 + 4 + 3;
for (const [key, source] of Object.entries(sources)) {
  const { primitives } = await readGLB(source);
  const solid = /^(wall|turret)/.test(key) ? primitives.filter(p => p.material !== 'Fortress_Moss') : primitives;
  const faces = solid.reduce((sum, p) => sum + p.indices.length / 3, 0);
  const maps = [];
  for (const name of key === 'gate' ? ['gate', 'gateSun', 'gateShade', 'gateBright'] : [key]) {
    const total = meshes[name].reduce((sum, chunk) => sum + chunk.triangles, 0);
    if (name === 'city') assert(total > faces, 'No refinement at the citadel shadow boundaries');
    else assert.equal(total, faces, name + ' lost original faces');
    for (const chunk of meshes[name]) {
      assert(chunk.triangles <= 20000 && chunk.vertices <= 60000, chunk.id + ' exceeds the mesh budget');
      const style = chunk.finish;
      if (!style?.lightmap) continue;
      const { id, size, chartV } = style.lightmap;
      assert(chartV > 0 && chartV < 1, id + ' lost the white strip');
      const rgba = read(id);
      maps.push(rgba);
      assert.equal(rgba.length, size * size * 4);
      const bytes = read(chunk.id);
      assert.equal(bytes.length, vertexBytes * chunk.vertices + 6 * chunk.triangles, chunk.id);
      const fallback = new Set();
      for (let i = 0; i < chunk.vertices; i++) {
        const offset = i * vertexBytes;
        const uv = k => Math.floor(bytes.readUInt16LE(offset + k) / 65535 * size);
        const x = uv(9), y = uv(11);
        const texel = rgba.readUInt32LE(4 * (y * size + x));
        assert.equal(texel >>> 24, 255, id + ' has a transparent seam');
        if (bytes.readUInt16LE(offset + 11) / 65535 >= chartV) {
          assert.notEqual(texel, 0xffffffff, id + ' samples outside a chart');
          fallback.add(bytes.readUIntLE(offset + 6, 3));
        } else assert.equal(texel, 0xffffffff, id + ' shades an ornament twice');
      }
      assert(fallback.size > 1, chunk.id + ' lost its vertex lighting on the painted stone');
    }
    console.log(name, total);
  }
  if (['aqueduct', 'ramp'].includes(key)) assert(maps.length, key + ' lost its lightmap');
  if (key === 'gate') {
    assert.equal(maps.length, 4);
    for (const [i, map] of maps.entries()) {
      for (const other of maps.slice(i + 1)) assert(!map.equals(other), 'Gate orientation lost');
    }
  }
}

const edges = Object.values(sunlight.verges);
assert(edges.length > 0, 'No contact grass');
for (const key of edges) {
  for (const chunk of meshes[key]) {
    assert(chunk.triangles > 0 && chunk.triangles <= 20000 && chunk.vertices <= 60000, chunk.id);
    assert.equal(read(chunk.id).length, 9 * chunk.vertices + 6 * chunk.triangles, chunk.id);
  }
}
console.log('Verified contact grass at', edges.length, 'arches');
