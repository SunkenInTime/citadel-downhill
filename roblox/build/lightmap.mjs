import { pack } from './data.mjs';
import { shadowMap } from './glb.mjs';
import { grainMap, kitSurface } from './surfaces.mjs';

// The prop GLBs reuse the same four palette swatches on every piece of
// the carving. Make a second, non-overlapping unwrap for light. Large
// surfaces get a texel bake. All vertices also carry the same lighting
// for clients without room for an editable image. Small details always
// use their vertex colours through the white strip above the charts.
const size = 1024;
const firstChartRow = 16;
const gutter = 3;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (v) => v.map((c) => c / Math.max(1e-12, Math.hypot(...v)));
const point = (p, i) => [p[3 * i], p[3 * i + 1], p[3 * i + 2]];

function islands(p, goldU) {
  const pts = Array.from({ length: p.position.length / 3 }, (_, i) => point(p.position, i));
  const edges = new Map(),
    triangles = [];
  for (let k = 0; k < p.indices.length; k += 3) {
    const ids = [p.indices[k], p.indices[k + 1], p.indices[k + 2]];
    if (p.uv[2 * ids[0]] >= goldU) continue;
    const [a, b, c] = ids.map((i) => pts[i]);
    const vector = cross(
      b.map((x, i) => x - a[i]),
      c.map((x, i) => x - a[i]),
    );
    const face = { k, ids, normal: unit(vector), area: Math.hypot(...vector) / 2, adj: [] };
    triangles.push(face);
    for (let j = 0; j < 3; j++) {
      const x = ids[j],
        y = ids[(j + 1) % 3];
      const edge = Math.min(x, y) * pts.length + Math.max(x, y);
      if (edges.has(edge)) {
        const other = edges.get(edge);
        other.adj.push(face);
        face.adj.push(other);
      } else edges.set(edge, face);
    }
  }
  const groups = [];
  for (const root of triangles) {
    if (root.done) continue;
    const faces = [root],
      ids = new Set();
    root.done = true;
    let area = 0;
    for (const f of faces) {
      for (const i of f.ids) ids.add(i);
      area += f.area;
      // Preserve a one-to-one projection across curved courses and
      // never project a fold back through the underside of its arch.
      for (const n of f.adj)
        if (!n.done && dot(n.normal, root.normal) > 0.83) {
          n.done = true;
          faces.push(n);
        }
    }
    if (area < 0.38) continue;
    let best;
    // Use the tightest of three frames, so a sloping bevel does not
    // reserve a large empty square in the atlas.
    for (const axis of [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]) {
      if (Math.abs(dot(axis, root.normal)) > 0.99) continue;
      const u = unit(cross(root.normal, axis)),
        v = cross(u, root.normal);
      let x0 = Infinity,
        x1 = -Infinity,
        y0 = Infinity,
        y1 = -Infinity;
      const chart = new Map();
      for (const i of ids) {
        const x = dot(pts[i], u),
          y = dot(pts[i], v);
        chart.set(i, [x, y]);
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
      const w = x1 - x0,
        h = y1 - y0;
      if (!best || w * h < best.w * best.h) best = { w, h, x0, y0, chart, faces, p };
    }
    // The thin concentric ribs ring a large empty opening. Assigning
    // that space to them would starve the spandrels of resolution.
    if (!best || area < best.w * best.h * 0.12 || Math.min(best.w, best.h) < 0.09) continue;
    // Riders see the approach, the opening and soffits from close up.
    // Back faces and roofs carry the same light at lower texel density.
    best.density = root.normal[2] < -0.6 ? 0.42 : root.normal[1] > 0.8 ? 0.62 : 1;
    groups.push(best);
  }
  return groups;
}

function layout(charts, density) {
  // Place the longest side along each shelf. Leave the strip above the
  // first shelf clear for the vertex-lit details, including in the mips.
  let x = 0,
    y = firstChartRow,
    row = 0;
  for (const c of charts) {
    const scale = density * c.density;
    const w = 2 * gutter + Math.max(4, Math.ceil(Math.max(c.w, c.h) * scale));
    const h = 2 * gutter + Math.max(4, Math.ceil(Math.min(c.w, c.h) * scale));
    if (x + w > size) {
      y += row;
      x = row = 0;
    }
    if (w > size || y + h > size) return false;
    c.left = x;
    c.top = y;
    c.width = w;
    c.height = h;
    x += w;
    row = Math.max(row, h);
  }
  return true;
}

function unwrap(primitives, goldU) {
  const charts = primitives.flatMap((p) => islands(p, goldU));
  charts.sort((a, b) => Math.min(b.w, b.h) * b.density - Math.min(a.w, a.h) * a.density);
  let density = 36;
  while (!layout(charts, density)) {
    density -= 0.25;
    if (density < 3) throw Error('Stone lightmap overflow');
  }
  const lookup = new Map(primitives.map((p) => [p, new Array(p.indices.length / 3)]));
  for (const c of charts) {
    for (const [i, [s, t]] of c.chart) {
      const a = (s - c.x0) / c.w,
        b = (t - c.y0) / c.h;
      const x = c.left + gutter + 0.5 + (c.w >= c.h ? a : b) * (c.width - 2 * gutter - 1);
      const y = c.top + gutter + 0.5 + (c.w >= c.h ? b : a) * (c.height - 2 * gutter - 1);
      c.chart.set(i, [x / size, y / size]);
    }
    for (const f of c.faces) lookup.get(c.p)[f.k / 3] = c.chart;
  }
  return { charts, lookup, size, density, open: new Float32Array(size * size).fill(-1) };
}

// A two-sided contact bake in the frame of the model. All yaw variants
// share this mask. Height is stored along each ray, so a cornice shades
// its moulding more than the meadow 20 metres below it.
function visibility(primitives) {
  const count = 48;
  const rays = Array.from({ length: count }, (_, i) => {
    const y = ((i + 0.5) * 2) / count - 1,
      r = Math.sqrt(1 - y * y);
    const dir = [r * Math.cos(i * 2.39996323), y, r * Math.sin(i * 2.39996323)];
    const depth = shadowMap(primitives, dir, 512);
    return { dir, test: depth.blocker, bias: depth.texel * 0.54 };
  });
  return (x, y, z, nx, ny, nz) => {
    let coverage = 0,
      sum = 0;
    for (const { dir, test, bias } of rays) {
      const cost = nx * dir[0] + ny * dir[1] + nz * dir[2];
      if (cost <= 0.05) continue;
      const delta = test(x, y, z);
      const w = cost * (1 + dir[1] * 0.37);
      sum += w;
      if (delta * cost > bias) coverage += w / (1 + delta * 0.86);
    }
    return 1 - coverage / Math.max(sum, 0.01);
  };
}

// Rasterize the original positions, smooth normals, AO and swatch
// coordinates. The same sample function shades the vertices and texels.
function lightmap(atlas, shade, contact) {
  const out = Buffer.alloc(size * size * 4);
  const pixels = new Uint32Array(out.buffer, out.byteOffset, size * size);
  const sample = { position: [0, 0, 0], normals: [0, 0, 0], colors: [0], uv: [0, 0] };
  const byte = (x) => {
    if (!Number.isFinite(x)) throw Error('Invalid limestone radiance');
    return Math.max(0, Math.min(255, Math.round(x)));
  };
  const queue = new Uint32Array(size * size);
  function store(q, color) {
    for (let k = 0; k < 3; k++) out[q * 4 + k] = byte(color[k]);
    out[q * 4 + 3] = 255;
  }
  for (const { p, chart, faces, left, top, width, height } of atlas.charts) {
    for (const {
      ids: [a, b, c],
    } of faces) {
      const A = chart.get(a),
        B = chart.get(b),
        C = chart.get(c);
      const x = A[0] * size - 0.5,
        y = A[1] * size - 0.5;
      const bx = B[0] * size - 0.5 - x,
        by = B[1] * size - 0.5 - y;
      const cx = C[0] * size - 0.5 - x,
        cy = C[1] * size - 0.5 - y;
      const det = bx * cy - by * cx;
      if (Math.abs(det) < 1e-7) continue;
      const x0 = Math.ceil(x + Math.min(0, bx, cx) - 1e-5),
        x1 = Math.floor(x + Math.max(0, bx, cx) + 1e-5);
      const y0 = Math.ceil(y + Math.min(0, by, cy) - 1e-5),
        y1 = Math.floor(y + Math.max(0, by, cy) + 1e-5);
      for (let j = y0; j <= y1; j++)
        for (let i = x0; i <= x1; i++) {
          const t = ((i - x) * cy - (j - y) * cx) / det,
            u = ((j - y) * bx - (i - x) * by) / det;
          if (t < -1e-5 || u < -1e-5 || t + u > 1.00001) continue;
          const at = (field, n, k) =>
            field[n * a + k] * (1 - t - u) + field[n * b + k] * t + field[n * c + k] * u;
          for (let k = 0; k < 3; k++) {
            sample.position[k] = at(p.position, 3, k);
            sample.normals[k] = at(p.normals, 3, k);
          }
          const len = Math.max(Math.hypot(...sample.normals), 1e-5);
          for (let k = 0; k < 3; k++) sample.normals[k] /= len;
          sample.colors[0] = at(p.colors, 4, 0);
          sample.uv[0] = at(p.uv, 2, 0);
          sample.uv[1] = at(p.uv, 2, 1);
          const q = j * size + i;
          if (atlas.open[q] < 0) atlas.open[q] = contact(...sample.position, ...sample.normals);
          sample.open = atlas.open[q];
          store(q, shade(sample, 0));
        }
    }
    // A tapering rib can end between texel centres. Seed its tip from
    // the real vertex before extending the colours into the gutter.
    for (const [n, [u, v]] of chart) {
      const q = Math.floor(v * size) * size + Math.floor(u * size);
      if (pixels[q]) continue;
      if (atlas.open[q] < 0) atlas.open[q] = contact(...point(p.position, n), ...point(p.normals, n));
      store(q, shade({ ...p, open: atlas.open[q] }, n));
    }
    // Flood each rectangle separately, including its empty corners.
    // A fixed-width dilation leaves white seams on very thin islands
    // in the lower mip levels seen during the approach.
    const right = left + width,
      bottom = top + height;
    let end = 0;
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) {
        const q = y * size + x;
        if (pixels[q]) queue[end++] = q;
      }
    const fill = (next, from) => {
      if (pixels[next]) return;
      pixels[next] = pixels[from];
      queue[end++] = next;
    };
    for (let k = 0; k < end; k++) {
      const q = queue[k],
        x = q % size,
        y = Math.floor(q / size);
      if (x > left) fill(q - 1, q);
      if (x + 1 < right) fill(q + 1, q);
      if (y > top) fill(q - size, q);
      if (y + 1 < bottom) fill(q + size, q);
    }
    if (end !== width * height) throw Error('Unlit stone island');
  }
  // Unmapped ornament samples a white strip above the atlas.
  for (let i = 0; i < pixels.length; i++) if (!pixels[i]) pixels[i] = 0xffffffff;
  return out;
}

// Use the GLB's luminance relative to its coarsest mip, like grainOf
// in StoneMaterial. UV.x still selects limestone, cream or bell bronze.
export async function masonry(primitives, look) {
  const atlas = unwrap(primitives, look.CITADEL_KIT.goldU);
  const contact = visibility(primitives);
  const grain = await grainMap(primitives[0].pigment, look.CITADEL.mapGrain, 0.9, 1.08);
  return {
    grain,
    build(name, shade, groups) {
      const id = name + 'Light';
      pack(id, lightmap(atlas, shade, contact));
      for (const p of primitives) {
        const charts = atlas.lookup.get(p),
          cache = new Map();
        for (let i = 0; i < p.indices.length; i += 3) {
          const finish = kitSurface(p, p.indices[i], look.CITADEL_KIT);
          const brass = !!finish.metalness;
          const key = brass ? finish.id : id;
          if (!groups.has(key))
            groups.set(key, {
              surface: brass ? finish : { ...finish, lightmap: { id, size, chartV: firstChartRow / size } },
              faces: [],
            });
          const chart = charts[i / 3];
          const surface = chart ?? key;
          let vertices = cache.get(surface);
          if (!vertices) cache.set(surface, (vertices = new Map()));
          const face = [];
          for (let j = 0; j < 3; j++) {
            const n = p.indices[i + j];
            if (!vertices.has(n)) {
              const pos = point(p.position, n),
                normal = point(p.normals, n);
              const uv = brass ? [] : (chart?.get(n) ?? [0.5, 5 / size]);
              const rgb = shade({ ...p, open: contact(...pos, ...normal) }, n);
              vertices.set(n, [...pos, ...rgb, ...uv, ...normal]);
            }
            face.push(vertices.get(n));
          }
          groups.get(key).faces.push(face);
        }
      }
    },
  };
}
