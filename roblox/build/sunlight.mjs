// The web renderer shadows nearby stone with the original mesh. The field's
// one-metre sun ceiling is for gameplay and the distant horizon. Preserve it
// byte for byte and export the finer receiver separately for the fixed descent.
import { shadowMap } from './glb.mjs';
import { pack } from './data.mjs';

const density = 6;
const tile = 64;
const border = 3;
const side = tile * density + border * 2;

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
  const endRow = Math.min(coverage.length / width, Math.ceil((field.z0 - back + 3) * density));
  const pt = [0, 0, 0];
  const kernel = small ? 0.07 : 0.138;
  for (let j = Math.max(0, Math.floor((field.z0 - hi[2] - 1) * density)); j < endRow; j++) {
    pt[2] = field.z0 - (j + 0.5) / density;
    for (let i = start; i < end; i++) {
      const k = j * width + i;
      if (coverage[k] === 255) continue;
      pt[0] = field.x0 + (i + 0.5) / density;
      pt[1] = field.heightAt(pt[0], pt[2]) + 0.09;
      const shade = Math.round(255 * (1 - light(pt, 0, kernel)));
      if (shade > coverage[k]) coverage[k] = shade;
    }
  }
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
      if (h < o.y0 - 0.35 || h > o.y1 + 0.1) continue;
      const k = j * width + i;
      ao[k] = Math.max(ao[k], Math.round(255 * Math.exp(-d / 0.56)));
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

export function sunlight(course, shapes, sun) {
  const f = course.hf;
  if (f.cell !== 1) throw Error('Descent sunlight expects the one-metre riding field');
  const width = (f.nx - 1) * density, height = (f.nz - 1) * density;
  const coverage = new Uint8Array(width * height), ao = new Uint8Array(coverage.length);
  for (const p of course.placements) {
    if (!p.castShadow) continue;
    if (!shapes[p.asset]) throw Error('Missing sun caster ' + p.asset);
    cast(f, width, coverage, sun, p, shapes[p.asset]);
  }
  for (const o of course.colliders) contact(f, width, ao, o);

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
          image[p] = 9;
          image[p + 1] = 33;
          image[p + 2] = 58;
          image[p + 3] = Math.round(0.76 * a + (1 - 0.76 * a / 255) * 0.72 * b);
        }
      }
      if (!used) continue;
      const key = tx + '_' + tz;
      tiles[key] = true;
      bytes += pack('Sun_' + key, image);
    }
  }
  console.log('Sunlight', Object.keys(tiles).length, 'tiles,', Math.round(bytes / 1024), 'KiB');
  return { tiles, side, border, valley: valleyInset(f) };
}
