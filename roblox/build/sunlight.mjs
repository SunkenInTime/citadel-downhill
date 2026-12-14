// The web renderer shadows nearby stone with the original mesh. The field's
// one-metre sun ceiling is for gameplay and the distant horizon. Preserve it
// byte for byte and export the finer receiver separately for the fixed descent.
import { shadowMap } from './glb.mjs';
import { pack } from './data.mjs';

const density = 6;
const tile = 64;
const border = 3;
const side = tile * density + border * 2;

// A cast edge reaches the seed heads before the soil. Use one
// reproducible sample per texel, shared across adjoining receivers.
// The sample moves up a blade, never sideways across a stone path.
function tuft(i, j) {
  let v = Math.imul(i, 0x9e3779b1) ^ Math.imul(j, 0x45d9f3b);
  v = Math.imul(v ^ (v >>> 16), 0x21f0aaad);
  return ((v ^ (v >>> 15)) >>> 0) / 4294967296;
}

function cast(field, width, coverage, sun, p, source) {
  const c = Math.cos(p.rotY), s = Math.sin(p.rotY);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const geometry = source.map(({position: vertices, indices}) => {
    const position = new Float32Array(vertices.length);
    for (let i = 0; i < vertices.length; i += 3) {
      const x = vertices[i] * p.sx, z = vertices[i + 2] * p.sz;
      position[i] = p.x + c * x + s * z;
      position[i + 1] = p.y + vertices[i + 1] * p.sy - p.shear * z;
      position[i + 2] = p.z + c * z - s * x;
      for (let j = 0; j < 3; j++) {
        lo[j] = Math.min(lo[j], position[i + j]);
        hi[j] = Math.max(hi[j], position[i + j]);
      }
    }
    return { position, indices };
  });
  // Bound the receiver on the actual grade, including the falling ground
  // beyond the back edge of the asset. Shadow-map depth rejects buried stone.
  let left = lo[0], back = lo[2];
  const rx = sun[0] / sun[1], rz = sun[2] / sun[1];
  for (const x of [lo[0], hi[0]]) for (const z of [lo[2], hi[2]]) {
    let drop = 0;
    for (let i = 0; i < 8; i++) {
      drop = Math.max(drop, hi[1] - field.heightAt(x - drop * rx, z - drop * rz));
    }
    left = Math.min(left, x - drop * rx);
    back = Math.min(back, z - drop * rz);
  }
  const scale = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const small = scale < 12;
  const light = shadowMap(geometry, sun, small ? 256 : 768, { pad: small ? 1 : 4, taps: 12 });
  const start = Math.max(0, Math.floor((left - field.x0 - 3) * density));
  const end = Math.min(width, Math.ceil((hi[0] - field.x0 + 1) * density));
  const startRow = Math.max(0, Math.floor((field.z0 - hi[2] - 1) * density));
  const endRow = Math.min(coverage.length / width, Math.ceil((field.z0 - back + 3) * density));
  const pt = [0, 0, 0];
  const kernel = small ? 0.07 : 0.138;
  for (let j = startRow; j < endRow; j++) {
    pt[2] = field.z0 - (j + 0.5) / density;
    for (let i = start; i < end; i++) {
      const k = j * width + i;
      if (coverage[k] === 255) continue;
      pt[0] = field.x0 + (i + 0.5) / density;
      const blade = field.map[4 * (Math.round(j / density) * field.nx + Math.round(i / density))] / 255;
      pt[1] = field.heightAt(pt[0], pt[2]) + 0.045 + blade * (0.06 + 0.29 * tuft(i, j));
      const shade = Math.round(255 * (1 - light(pt, 0, kernel)));
      if (shade > coverage[k]) coverage[k] = shade;
    }
  }
  return { start, end, startRow, endRow };
}

// Fill the half-metre transition at an arch with individual blades.
// A distant skinned patch can span both sides of a cast shadow. Give
// the edge its own root heights and light, fixed to the same texels as
// the receiver. The moving meadow grows through these short tufts.
function verge(f, width, mask, ao, p, bounds) {
  const position = [], indices = [], colors = [];
  function triangle(a, b, c, base, tip) {
    const i = position.length / 3;
    position.push(...a, ...b, ...c);
    indices.push(i, i + 1, i + 2);
    colors.push(base, base, tip);
  }
  const first = Math.max(3, bounds.start - density * 3);
  const last = Math.min(width - 3, bounds.end + density * 3);
  const front = Math.max(3, bounds.startRow - density * 3);
  const back = Math.min(mask.length / width - 3, bounds.endRow + density * 3);
  for (let j = front; j < back; j++) {
    for (let i = first; i < last; i++) {
      const k = j * width + i;
      const dark = Math.max(mask[k], ao[k]) / 255;
      const edge = Math.max(
        Math.abs(mask[k] - mask[k - 3]), Math.abs(mask[k] - mask[k + 3]),
        Math.abs(mask[k] - mask[k - 3 * width]), Math.abs(mask[k] - mask[k + 3 * width]),
      ) / 255;
      if (tuft(i, j) > 0.054 * dark + 0.67 * edge + ao[k] / 530) continue;
      const x = f.x0 + (i + tuft(j, i)) / density, z = f.z0 - (j + tuft(i + 100, j)) / density;
      const grass = f.mapAt(x, z, 0);
      if (grass < 0.5) continue;
      const h = (0.089 + 0.183 * tuft(i - 63, j)) * grass;
      const u = x - p.x, v = f.heightAt(x, z) - p.y, w = z - p.z;
      const fade = 0.76 + 0.38 * tuft(i, j + 99);
      const light = (r, g, b) => [r * fade, g * fade, b * fade];
      const leaf = light(80 - dark * 66, 103 - dark * 49, 35 + dark * 12);
      const tip = light(128 - dark * 83, 157 - dark * 59, 58 + dark * 30);
      const angle = tuft(i, j + 13) * Math.PI * 2;
      const dx = Math.cos(angle) * 0.052, dz = Math.sin(angle) * 0.052;
      triangle([u - dx, v - 0.035, w - dz], [u + dx, v - 0.035, w + dz],
        [u + 2 * dz, v + h, w - 2 * dx], leaf, tip);
      const flowers = f.mapAt(x, z, 1);
      if (tuft(j, i + 6) > flowers * 0.22 + 0.048) continue;
      const petal = tuft(j - 31, i) < 0.61
        ? light(286 - 174 * dark, 278 - 145 * dark, 235 - 90 * dark)
        : light(174 - 81 * dark, 139 - 41 * dark, 265 - 91 * dark);
      const r = 0.038 + 0.048 * tuft(i, j + 5), y = v + h + 0.024;
      triangle([u - r, y, w], [u + r, y, w], [u, y + r, w + r], tip, petal);
      triangle([u, y, w - r], [u, y, w + r], [u + r, y + r, w], petal, petal);
    }
  }
  return { position, indices, colorAt: i => colors[i] };
}

// A short, direction-independent contact where a pier enters the grass.
// The collision boxes follow each gate's actual rotation and pillar spacing.
function contact(field, width, ao, o) {
  const reach = Math.ceil((o.r + o.halfX + o.halfZ + 2) * density);
  const sx = Math.floor((o.x - field.x0) * density);
  const sz = Math.floor((field.z0 - o.z) * density);
  const circle = o.kind !== 'box';
  for (let j = Math.max(0, sz - reach); j <= sz + reach && j * width < ao.length; j++) {
    const z = field.z0 - (j + 0.5) / density;
    for (let i = Math.max(0, sx - reach); i <= sx + reach && i < width; i++) {
      const x = field.x0 + (i + 0.5) / density;
      const dx = x - o.x, dz = z - o.z;
      const u = Math.abs(o.cos * dx - o.sin * dz) - o.halfX;
      const v = Math.abs(o.sin * dx + o.cos * dz) - o.halfZ;
      const d = circle ? Math.max(0, Math.hypot(dx, dz) - o.r)
        : Math.hypot(Math.max(0, u), Math.max(0, v));
      if (d > 2) continue;
      const h = field.heightAt(x, z);
      const pier = o.name === 'gate';
      if (h < o.y0 - (pier ? 1.1 : 0.35) || h > o.y1 + 0.1) continue;
      const k = j * width + i;
      // The fluted bases splay out beyond the collision box. Shade
      // their whole foot, leaving the grassy edge of the contact soft.
      const foot = pier ? Math.max(0, d - 0.42 - tuft(i, j) * 0.22) : d;
      ao[k] = Math.max(ao[k], Math.round(255 * Math.exp(-foot / 0.56)));
    }
  }
}

// A long triangle on the distant, eight-metre valley mesh can cut through
// a hollow in the riding surface and erase part of a shadow. Find the worst
// overlap on each triangle at the actual field vertices. Both meshes share a
// diagonal, so a linear height difference has its maximum on this lattice.
function valleyInset(f) {
  const step = 8;
  const x0 = Math.ceil(f.x0 / step) * step, z0 = Math.floor(f.z0 / step) * step;
  const nx = 1 + Math.floor((f.x0 + f.nx - 1 - x0) / step);
  const nz = 1 + Math.floor((z0 - f.z0 + f.nz - 1) / step);
  const extra = Buffer.alloc(nx * nz);
  for (let row = 0; row < nz - 1; row++) {
    for (let col = 0; col < nx - 1; col++) {
      const x = x0 + col * step, z = z0 - row * step;
      const a = f.heightAt(x, z), b = f.heightAt(x + step, z);
      const c = f.heightAt(x, z - step), d = f.heightAt(x + step, z - step);
      let north = 0, south = 0;
      for (let j = 0; j <= step; j++) for (let i = 0; i <= step; i++) {
        const h = a + ((d - a) * Math.min(i, j) + (i > j ? b - a : c - a) * Math.abs(i - j)) / step;
        const over = h - f.heightAt(x + i, z - j);
        if (i >= j) north = Math.max(north, over);
        if (i <= j) south = Math.max(south, over);
      }
      const k = row * nx + col;
      // Keep the existing 0.54 m clearance on gentle slopes, with at
      // least 0.16 m remaining over the deepest part of a hollow.
      for (const [index, gap] of [[k, Math.max(north, south)], [k + nx + 1, Math.max(north, south)],
        [k + 1, north], [k + nx, south]]) {
        extra[index] = Math.min(255, Math.max(extra[index], Math.ceil((gap - 0.38) * 16)));
      }
    }
  }
  pack('ValleyInset', extra);
  return { x0, z0, nx, nz, step };
}

export function sunlight(course, shapes, sun, emit) {
  const f = course.hf;
  if (f.cell !== 1) throw Error('Descent sunlight expects the one-metre riding field');
  const width = (f.nx - 1) * density, height = (f.nz - 1) * density;
  const coverage = new Uint8Array(width * height), ao = new Uint8Array(coverage.length);
  const arches = new Map();
  for (const p of course.placements) {
    if (!p.castShadow) continue;
    if (!shapes[p.asset]) throw Error('Missing sun caster ' + p.asset);
    const bounds = cast(f, width, coverage, sun, p, shapes[p.asset]);
    if (p.asset === 'gate') arches.set(p, bounds);
  }
  for (const o of course.colliders) contact(f, width, ao, o);

  const verges = {};
  for (const [p, bounds] of arches) {
    const grass = verge(f, width, coverage, ao, p, bounds);
    if (!grass.indices.length) continue;
    const key = 'verge' + Math.abs(Math.round(p.z)) + '_';
    emit(key, grass);
    verges[Math.round(p.z)] = key;
  }

  // Low frequency for grass tint and distant tiles. A sub-cell average
  // avoids snapping a four-metre patch to black at a single sample point.
  const coarse = Buffer.alloc(f.nx * f.nz);
  const r = density / 2;
  for (let j = 1; j < f.nz - 1; j++) for (let i = 1; i < f.nx - 1; i++) {
    const k = (j * width + i) * density;
    let total = 0;
    for (let y = -r; y < r; y++) for (let x = -r; x < r; x++) total += coverage[k + y * width + x];
    coarse[j * f.nx + i] = Math.round(total / (density * density));
  }
  const tiles = {};
  let bytes = pack('SunCoverage', coarse);
  // Match Terrain.tilePart exactly. A halo samples over the shared edge;
  // no seam and no runtime atlas updates as the rider enters another tile.
  for (let tz = Math.ceil((f.z0 - f.nz + 1) / tile); tz < Math.floor(f.z0 / tile); tz++) {
    const first = (f.z0 - (tz + 1) * tile) * density - border;
    for (let tx = Math.ceil(f.x0 / tile); tx < Math.floor((f.x0 + f.nx - 1) / tile); tx++) {
      const start = (tx * tile - f.x0) * density - border;
      const image = Buffer.alloc(side * side * 4);
      let used = false;
      for (let row = 0; row < side; row++) {
        const offset = (first + row) * width + start;
        for (let col = 0; col < side; col++) {
          const k = offset + col, p = (row * side + col) * 4;
          const inside = start + col >= 0 && start + col < width && k >= 0 && k < coverage.length;
          const a = inside ? coverage[k] : 0, b = inside ? ao[k] : 0;
          if (a || b) used = true;
          // The field shader keeps blue-green skylight inside the cast
          // shadow. Ground contact at the stone foot still occludes it.
          const contact = b / 255;
          const grass = a || b ? tuft((start + col) & 31, (first + row) & 31) : 0.5;
          const light = (0.8 + 0.4 * grass) * (1 - 0.38 * contact);
          image[p] = 5;
          image[p + 1] = Math.round(73 * light);
          image[p + 2] = Math.round(78 * light);
          image[p + 3] = Math.round(0.91 * a + (255 - 0.91 * a) * contact);
        }
      }
      if (!used) continue;
      const key = tx + '_' + tz;
      tiles[key] = true;
      bytes += pack('Sun_' + key, image);
    }
  }
  console.log('Sunlight', Object.keys(tiles).length, 'tiles,', Math.round(bytes / 1024), 'KiB');
  return { tiles, side, border, verges, valley: valleyInset(f) };
}
