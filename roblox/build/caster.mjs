import { Vector3 } from 'three';
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { MeshoptSimplifier } from 'meshoptimizer';

await MeshoptSimplifier.ready;

// The live sun mask needs only the outside of each articulated piece.
// Use the GLB's skin weights, including the shared vertices around the
// elbows and knees. Weld seams and individual hairs before finding hulls.
export function riderCaster(primitives) {
  const groups = new Map();
  function add(name, x, y, z) {
    if (!groups.has(name)) groups.set(name, new Map());
    const key = [x, y, z].map(v => Math.round(v * 125)).join(',');
    const points = groups.get(name);
    if (!points.has(key)) points.set(key, new Vector3(x, y, z));
  }
  for (const p of primitives) {
    if (!p.joints && p.parent !== 'Head' && !p.node.startsWith('Boot')) continue;
    for (let i = 0; i < p.position.length / 3; i++) {
      const [x, y, z] = p.position.subarray(i * 3, i * 3 + 3);
      if (!p.joints) add(p.parent, x, y, z);
      else for (let j = 4 * i; j < 4 * i + 4; j++) {
        if (p.weights[j] >= 0.28) add(p.joints[p.bones[j]], x, y, z);
      }
    }
  }
  const caster = {};
  for (const [name, points] of groups) {
    const hull = new ConvexHull().setFromPoints([...points.values()]);
    const ids = new Map(), xyz = [];
    const triangles = hull.faces.flatMap(face => {
      const indices = [];
      let edge = face.edge;
      do {
        const p = edge.head().point;
        if (!ids.has(p)) {
          ids.set(p, ids.size);
          xyz.push(...p.toArray());
        }
        indices.push(ids.get(p));
        edge = edge.next;
      } while (edge !== face.edge);
      return indices;
    });
    const target = /^(Head|Torso|Pelvis)$/.test(name) ? 48 : 30;
    const [indices] = MeshoptSimplifier.simplify(new Uint32Array(triangles), new Float32Array(xyz),
      3, Math.min(target * 3, triangles.length), 0.08);
    const [remap, count] = MeshoptSimplifier.compactMesh(indices);
    const vertices = Array(count);
    for (const [p, id] of ids) {
      if (remap[id] < count) vertices[remap[id]] = p.toArray().map(v => Math.round(v * 1000));
    }
    caster[name] = { vertices, triangles: Array.from(indices, i => i + 1) };
  }
  return caster;
}
