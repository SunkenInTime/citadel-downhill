import sharp from 'sharp';
import { grainMap } from './surfaces.mjs';

// One alabaster repeat spans eight model units. Even on the final
// approach it covers a few dozen pixels. Sample that mip so the chisel
// marks light the edge of a face without turning into distant speckle.
const size = 32;
export async function stoneRelief(primitives, look) {
  for (const p of primitives) {
    if (!p.pigment || !p.normalMap || !p.uv) continue;
    const grain = await grainMap(p.pigment, look.CITADEL.mapGrain, 0.86, 1.1, size);
    const normal = await sharp(p.normalMap).resize(size, size).removeAlpha().raw().toBuffer();
    const scale = p.relief * look.CITADEL.mapRelief;
    const { position, uv } = p;
    // Derive the surface frame from the edges like bumpNormalGrad, so
    // the fluted and mirrored surfaces don't require stored tangents.
    const dx = [0, 0, 0],
      dy = [0, 0, 0];
    let ux, uy, vx, vy;
    p.maps = {
      face(i, j, k) {
        for (let axis = 0; axis < 3; axis++) {
          dx[axis] = position[3 * j + axis] - position[3 * i + axis];
          dy[axis] = position[3 * k + axis] - position[3 * i + axis];
        }
        ux = uv[2 * j] - uv[2 * i];
        uy = uv[2 * k] - uv[2 * i];
        vx = uv[2 * j + 1] - uv[2 * i + 1];
        vy = uv[2 * k + 1] - uv[2 * i + 1];
      },
      sample(surface, u, v) {
        surface.grain = grain(u, v);
        const at =
          3 * (Math.floor((u - Math.floor(u)) * size) + size * Math.floor((v - Math.floor(v)) * size));
        const x = normal[at] / 127.5 - 1,
          y = normal[at + 1] / 127.5 - 1,
          z = Math.max(0.2, normal[at + 2] / 127.5 - 1);
        const n = surface.normals,
          out = surface.bump;
        let tt = 0,
          bb = 0;
        for (let a = 0; a < 3; a++) {
          const b = (a + 1) % 3,
            c = (a + 2) % 3;
          const s = dy[b] * n[c] - dy[c] * n[b],
            t = n[b] * dx[c] - n[c] * dx[b];
          const du = s * ux + t * uy,
            dv = s * vx + t * vy;
          tt += du * du;
          bb += dv * dv;
          out[a] = du * x + dv * y;
        }
        const inv = scale / Math.sqrt(Math.max(tt, bb, 1e-12));
        for (let a = 0; a < 3; a++) out[a] = out[a] * inv + n[a] * z;
        const length = Math.max(1e-8, Math.hypot(...out));
        for (let a = 0; a < 3; a++) out[a] /= length;
      },
    };
  }
}

// The original citadel has single triangles stretching between the foot
// of a tower and the cornice. A single shadow sample at each end turns
// a cast shadow into a gradient the height of the building. Sample the
// same fitted sun map inside each face, and refine across changes of
// illumination. Only the lighting changes, never the surface or silhouette.
export function limestone(p, shade, sun, faces) {
  const { position, normals, indices, colors, maps, uv } = p;
  const count = position.length / 3;
  const sites = new Float32Array(position.length);
  const weight = new Uint16Array(count);
  const vertices = new Array(count);
  const scratch = {
    material: p.material,
    position: [0, 0, 0],
    normals: [0, 0, 0],
    colors: [0],
    bump: [0, 0, 0],
  };

  // Move receivers just inside their incident faces. Clamp the length of
  // this offset, not each component, so it stays on sloping masonry.
  for (let f = 0; f < indices.length; f += 3) {
    for (let a = 0; a < 3; a++) {
      const i = indices[f + a],
        j = indices[f + ((a + 1) % 3)],
        k = indices[f + ((a + 2) % 3)];
      for (let axis = 0; axis < 3; axis++)
        sites[3 * i + axis] += position[3 * j + axis] + position[3 * k + axis] - 2 * position[3 * i + axis];
      weight[i]++;
    }
  }
  for (let i = 0; i < count; i++) {
    const k = 3 * i;
    const bias = Math.min(0.13 / weight[i], 0.32 / Math.hypot(sites[k], sites[k + 1], sites[k + 2]));
    for (let n = k; n < k + 3; n++) sites[n] = position[n] + sites[n] * bias;
  }

  function vertex(i) {
    if (!vertices[i]) {
      const n = 3 * i;
      for (let k = 0; k < 3; k++) {
        scratch.position[k] = sites[n + k];
        scratch.normals[k] = normals[n + k];
      }
      scratch.colors[0] = colors[4 * i];
      maps.sample(scratch, uv[2 * i], uv[2 * i + 1]);
      vertices[i] = [position[n], position[n + 1], position[n + 2], ...shade(scratch, 0)];
    }
    return vertices[i];
  }

  let i, j, k;
  function sample(u, v) {
    const w = 1 - u - v;
    for (let n = 0; n < 3; n++) {
      scratch.position[n] = w * sites[i * 3 + n] + u * sites[j * 3 + n] + v * sites[k * 3 + n];
      scratch.normals[n] = w * normals[i * 3 + n] + u * normals[j * 3 + n] + v * normals[k * 3 + n];
    }
    const length = Math.max(1e-8, Math.hypot(...scratch.normals));
    for (let n = 0; n < 3; n++) scratch.normals[n] /= length;
    scratch.colors[0] = w * colors[4 * i] + u * colors[4 * j] + v * colors[4 * k];
    maps.sample(
      scratch,
      w * uv[2 * i] + u * uv[2 * j] + v * uv[2 * k],
      w * uv[2 * i + 1] + u * uv[2 * j + 1] + v * uv[2 * k + 1],
    );
    return shade(scratch, 0);
  }

  function split(a, b, c, au, av, bu, bv, cu, cv, depth) {
    const ab = length2(a, b),
      bc = length2(b, c),
      ca = length2(c, a);
    const longest = Math.max(ab, bc, ca);
    if (depth === 0 || longest < 3.5 * 3.5) {
      faces.push([a, b, c]);
      return;
    }
    if (bc === longest && bc > ab) return split(b, c, a, bu, bv, cu, cv, au, av, depth);
    if (ca === longest && ca > ab) return split(c, a, b, cu, cv, au, av, bu, bv, depth);
    const u = (au + bu) * 0.5,
      v = (av + bv) * 0.5;
    const mid = sample(u, v);
    const err = Math.abs(mid[1] - (a[4] + b[4]) * 0.5);
    const center = sample((2 * u + cu) / 3, (2 * v + cv) / 3);
    const inner = Math.abs(center[1] - (a[4] + b[4] + c[4]) / 3);
    if (err < 34 && inner < 29) {
      faces.push([a, b, c]);
      return;
    }
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2, ...mid];
    split(a, m, c, au, av, u, v, cu, cv, depth - 1);
    split(m, b, c, u, v, bu, bv, cu, cv, depth - 1);
  }

  for (let f = 0; f < indices.length; f += 3) {
    i = indices[f];
    j = indices[f + 1];
    k = indices[f + 2];
    maps.face(i, j, k);
    const a = vertex(i),
      b = vertex(j),
      c = vertex(k);
    const n = i * 3;
    const dot = normals[n] * sun[0] + normals[n + 1] * sun[1] + normals[n + 2] * sun[2];
    if (dot <= 0.05 || Math.max(a[1], b[1], c[1]) < 10) faces.push([a, b, c]);
    else split(a, b, c, 0, 0, 1, 0, 0, 1, Math.max(a[1], b[1], c[1]) > 150 ? 6 : 4);
  }
}

function length2(a, b) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}
