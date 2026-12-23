// The one look every model in the bike park shares: flat facets, chamfered edges that catch the light,
// and colour painted into the corners (a warm-to-cool gradient, soft shade in the creases, and a
// little drift from facet to facet). Metres. +Z up, +Y is the way a rider travels, origin on the ground.
import bpy from 'bpy';
import { Vector } from 'mathutils';
const D = bpy.data, C = bpy.context;

const hex = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
/** Use these names, never loose hex, so the whole world can be re-graded in one place. */
export const PAL = Object.fromEntries(Object.entries({
  snow: '#f4f8ff', snowShade: '#c3d6f5', ice: '#9fe3f2',
  stone: '#cfc4b4', stoneDark: '#8f8798', stoneWarm: '#e8d3b0', rock: '#8c8299', rockWarm: '#c98f6b', rockDark: '#5d5876',
  roofBlue: '#3f74d9', roofRed: '#e2573f', roofTeal: '#25a59b', roofPlum: '#8a4fb5', gold: '#ffc23d',
  plaster: '#fbeed6', plasterPink: '#f7c4a8', plasterBlue: '#bfe0ea', timber: '#8a5538', timberDark: '#5b3a34', plank: '#c98e58', plankLight: '#e6b57c',
  pine: '#2f8f6b', pineDeep: '#1f6a63', leaf: '#6cc04a', leafLight: '#a5dc58', autumn: '#f28a2e', autumnRed: '#dd4b3e', blossom: '#ffa3c4', palm: '#53b956', trunk: '#8b5e4a', birch: '#efe6dc',
  grass: '#7fcf52', dirt: '#c98a5a', dirtDark: '#9b6349', sand: '#ffe0a0', water: '#2fb7e0', foam: '#e6fbff',
  metal: '#aeb9cc', metalDark: '#4d5470', rubber: '#2b2d42', bone: '#f6ead0', boneShade: '#d9bf9b',
  red: '#f0483e', orange: '#ff8a2a', yellow: '#ffd23c', green: '#3ecf6b', teal: '#1fc8b8', blue: '#2e8bff', purple: '#9a5cff', pink: '#ff6fae', white: '#fffaf2', ink: '#2a2744',
}).map(([k, v]) => [k, hex(v)]));

export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(...a), unit = a => mul(a, 1 / (len(a) || 1));
export const vec = { sub, add, mul, cross, len, unit };
/** Rotate a point by degrees about X, then Y, then Z. */
export function turn(p, [rx = 0, ry = 0, rz = 0]) {
  let [x, y, z] = p; const r = Math.PI / 180;
  let c = Math.cos(rx * r), s = Math.sin(rx * r); [y, z] = [y * c - z * s, y * s + z * c];
  c = Math.cos(ry * r); s = Math.sin(ry * r); [x, z] = [x * c + z * s, -x * s + z * c];
  c = Math.cos(rz * r); s = Math.sin(rz * r); [x, y] = [x * c - y * s, x * s + y * c];
  return [x, y, z];
}

export class Kit {
  constructor(name, seed = 1) { this.name = name; this.v = []; this.f = []; this.rand = rng(seed); this.stack = [p => p]; }
  /** Everything built inside `fn` is turned (degrees), scaled, then moved. Nests. */
  at(move, rot, fn, scale = 1) {
    const s = Array.isArray(scale) ? scale : [scale, scale, scale], outer = this.stack[this.stack.length - 1];
    this.stack.push(p => outer(add(turn([p[0] * s[0], p[1] * s[1], p[2] * s[2]], rot ?? [0, 0, 0]), move)));
    fn(this); this.stack.pop(); return this;
  }
  vert(p) { this.v.push(this.stack[this.stack.length - 1](p)); return this.v.length - 1; }
  /** A facet from vertex ids, counter-clockwise from outside. `lift` lightens (+) or darkens (-) it. */
  poly(ids, color, lift = 0, glow = false) { this.f.push({ ids, color, lift, glow }); }
  face(points, color, lift = 0) { this.poly(points.map(p => this.vert(p)), color, lift); }
  /** A box with chamfered, lighter edges. `at` is its centre. `taper` scales the top in x and y. */
  box(at, size, color, { rot, bevel = Math.min(...size) * 0.12, taper = [1, 1], edge = 0.16, top, bottom } = {}) {
    return this.at(at, rot, k => {
      const h = size.map(s => s / 2), b = Math.min(bevel, ...h.map(x => x * 0.9));
      const id = {};
      // Three vertices per corner, one for each face that meets there.
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) for (const a of [0, 1, 2]) {
        const p = [x, y, z].map((s, i) => s * (h[i] - (i === a || b === 0 ? 0 : b)));
        const t = z > 0 ? taper : [1, 1];
        id[[x, y, z, a]] = k.vert([p[0] * t[0], p[1] * t[1], p[2]]);
      }
      const quad = (q, c, l) => { // wind it outwards
        const [a, bb, cc] = q.map(i => k.v[i]), n = cross(sub(bb, a), sub(cc, a)), mid = mul(q.map(i => k.v[i]).reduce(add), 1 / q.length), o = k.stack[k.stack.length - 1]([0, 0, 0]);
        k.poly((n[0] * (mid[0] - o[0]) + n[1] * (mid[1] - o[1]) + n[2] * (mid[2] - o[2])) < 0 ? [...q].reverse() : q, c, l);
      };
      for (const a of [0, 1, 2]) for (const s of [-1, 1]) {
        const [u, w] = [0, 1, 2].filter(i => i !== a), key = (p, q) => { const c = [0, 0, 0]; c[a] = s; c[u] = p; c[w] = q; return id[[...c, a]]; };
        quad([key(-1, -1), key(1, -1), key(1, 1), key(-1, 1)], a === 2 ? (s > 0 ? top ?? color : bottom ?? color) : color);
      }
      if (b > 0) {
        for (const a of [0, 1, 2]) { // the twelve edges, along axis a
          const [u, w] = [0, 1, 2].filter(i => i !== a);
          for (const p of [-1, 1]) for (const q of [-1, 1]) {
            const c = (t, f) => { const r = [0, 0, 0]; r[a] = t; r[u] = p; r[w] = q; return id[[...r, f]]; };
            quad([c(-1, u), c(1, u), c(1, w), c(-1, w)], color, edge);
          }
        }
        for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) quad([id[[x, y, z, 0]], id[[x, y, z, 1]], id[[x, y, z, 2]]], color, edge * 1.3);
      }
    });
  }
  /** Spin a [radius, height] outline round Z. `color` may be a function of (segment, height index). Radii may be 0. */
  lathe(at, outline, sides, color, { rot, wobble = 0, twist = 0, cap = true, lift = 0, squash = 1 } = {}) {
    return this.at(at, rot, k => {
      const pick = (i, j) => (typeof color === 'function' ? color(i, j) : color), rings = outline.map(([r, z], j) => {
        if (r < 1e-4) return [k.vert([0, 0, z])];
        return Array.from({ length: sides }, (_, i) => { const a = ((i + twist * j) / sides) * Math.PI * 2, q = r * (1 + (k.rand() - 0.5) * wobble); return k.vert([Math.cos(a) * q, Math.sin(a) * q * squash, z + (k.rand() - 0.5) * wobble * r * 0.5]); });
      });
      for (let j = 1; j < rings.length; j++) {
        const a = rings[j - 1], b = rings[j];
        for (let i = 0; i < sides; i++) {
          const n = (i + 1) % sides, l = typeof lift === 'function' ? lift(i, j) : lift;
          if (a.length === 1 && b.length === 1) continue;
          if (a.length === 1) k.poly([a[0], b[n], b[i]], pick(i, j), l);
          else if (b.length === 1) k.poly([a[i], a[n], b[0]], pick(i, j), l);
          else { k.poly([a[i], a[n], b[n]], pick(i, j), l); k.poly([a[i], b[n], b[i]], pick(i, j), l); }
        }
      }
      if (cap) {
        if (rings[0].length > 1) k.poly([...rings[0]].reverse(), pick(0, 0), l0(lift));
        if (rings[rings.length - 1].length > 1) k.poly(rings[rings.length - 1], pick(0, rings.length - 1), l0(lift));
      }
    });
    function l0(l) { return typeof l === 'function' ? 0 : l; }
  }
  /** A tube between two points. */
  rod(a, b, r, sides, color, r2 = r) {
    const d = sub(b, a), l = len(d), yaw = Math.atan2(d[1], d[0]) * 180 / Math.PI, pitch = Math.acos(Math.max(-1, Math.min(1, d[2] / l))) * 180 / Math.PI;
    return this.at(a, [0, pitch, yaw], k => k.lathe([0, 0, 0], [[r, 0], [r2, l]], sides, color));
  }
  /** A lumpy faceted ball: rocks, leaves, clouds, snow. detail 1 = 80 facets, 2 = 320. */
  blob(at, radius, color, { detail = 1, rough = 0.18, rot, flat = null } = {}) {
    const r = Array.isArray(radius) ? radius : [radius, radius, radius], t = (1 + Math.sqrt(5)) / 2;
    let vs = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(unit);
    let fs = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    for (let d = 0; d < detail; d++) {
      const mid = new Map(), m = (a, b) => { const key = a < b ? a + '_' + b : b + '_' + a; if (!mid.has(key)) { vs.push(unit(add(vs[a], vs[b]))); mid.set(key, vs.length - 1); } return mid.get(key); };
      fs = fs.flatMap(([a, b, c]) => { const x = m(a, b), y = m(b, c), z = m(c, a); return [[a, x, z], [b, y, x], [c, z, y], [x, y, z]]; });
    }
    return this.at(at, rot, k => {
      const ids = vs.map(p => { const q = 1 + (k.rand() - 0.5) * 2 * rough; const o = [p[0] * r[0] * q, p[1] * r[1] * q, p[2] * r[2] * q]; if (flat !== null) o[2] = Math.max(flat, o[2]); return k.vert(o); });
      for (const f of fs) k.poly(f.map(i => ids[i]), typeof color === 'function' ? color(k.v[ids[f[0]]]) : color);
    });
  }
  /** Take in a Blender object you modelled with bpy: `colors` maps material names (or slot numbers) to palette names. */
  take(ob, colors, lift = 0) {
    const e = ob.evaluated_get(C.evaluated_depsgraph_get()), me = e.data, w = ob.matrix_world, base = this.v.length;
    for (const v of me.vertices) { const p = w.matmul(v.co); this.vert([p[0], p[1], p[2]]); }
    for (const p of me.polygons) { const m = me.materials[p.material_index]; this.poly(Array.from(p.vertices).map(i => i + base), colors[m ? m.name : p.material_index] ?? colors[p.material_index] ?? Object.values(colors)[0], lift); }
    return this;
  }
}

function triangulate(f, v) {
  const t = []; // a fan from the corner that keeps the thinnest triangle fattest
  const n = f.ids.length; if (n === 3) return [f.ids];
  let best = null, score = -1;
  for (let s = 0; s < (n > 12 ? 1 : n); s++) {
    let worst = Infinity; const list = [];
    for (let i = 1; i < n - 1; i++) { const q = [f.ids[s], f.ids[(s + i) % n], f.ids[(s + i + 1) % n]]; list.push(q); worst = Math.min(worst, len(cross(sub(v[q[1]], v[q[0]]), sub(v[q[2]], v[q[0]])))); }
    if (worst > score) { score = worst; best = list; }
  }
  return best ?? t;
}
const mix = (a, b, k) => a.map((x, i) => x + (b[i] - x) * k), clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));

/**
 * Paint and place the model in the scene, and write `<out>/<name>.json`.
 * ground: shade creases against the floor. tones: strength of the height gradient. drift: facet colour drift.
 * Returns { name, tris, verts, size }.
 */
export function finish(kit, { out, at = [0, 0, 0], ground = true, tones = 0.3, drift = 0.05, ao = 0.62, rays = 22, reach = null, pivot = null } = {}) {
  const weld = new Map(), v = [], map = kit.v.map(p => { const k = p.map(x => Math.round(x * 2000)).join(); if (!weld.has(k)) { weld.set(k, v.length); v.push(p); } return weld.get(k); });
  const tris = [], src = [];
  for (const f of kit.f) for (const t of triangulate({ ids: f.ids.map(i => map[i]) }, v)) {
    if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2] || len(cross(sub(v[t[1]], v[t[0]]), sub(v[t[2]], v[t[0]]))) < 1e-7) continue;
    tris.push(t); src.push(f);
  }
  if (!tris.length) throw Error(kit.name + ' is empty');
  const lo = [0, 1, 2].map(i => v.reduce((m, p) => Math.min(m, p[i]), Infinity)), hi = [0, 1, 2].map(i => v.reduce((m, p) => Math.max(m, p[i]), -Infinity));
  const size = sub(hi, lo), far = reach ?? Math.max(0.4, Math.min(6, Math.max(...size) * 0.35));
  const old = D.objects.get(kit.name); if (old) D.objects.remove(old, { do_unlink: true });
  const me = D.meshes.new(kit.name); me.from_pydata(v, [], tris); me.update();
  const ob = D.objects.new(kit.name, me); C.scene.collection.objects.link(ob); C.view_layer.update();
  // Shade: how much of the sky each corner can see. Hits near by count most.
  const rand = rng(99), dirs = Array.from({ length: rays }, (_, i) => { const y = 1 - (i + 0.5) / rays, r = Math.sqrt(1 - y * y), a = i * 2.39996 + rand(); return [r * Math.cos(a), r * Math.sin(a), y]; });
  const seen = new Map(), dg = C.evaluated_depsgraph_get(), ev = ob.evaluated_get(dg);
  function sky(vi, n) {
    const key = vi + ':' + n.map(x => Math.round(x * 6)).join(); if (seen.has(key)) return seen.get(key);
    const u = unit(Math.abs(n[2]) < 0.9 ? cross([0, 0, 1], n) : cross([1, 0, 0], n)), w = cross(n, u), o = add(v[vi], mul(n, 0.01 + far * 0.004)); let sum = 0;
    for (const d of dirs) {
      const q = unit(add(add(mul(u, d[0]), mul(w, d[1])), mul(n, d[2])));
      let t = Infinity; const h = ev.ray_cast(Vector(o), Vector(q), { distance: far }); if (h[0]) t = len(sub([h[1][0], h[1][1], h[1][2]], o));
      if (ground && q[2] < -0.02) t = Math.min(t, Math.max(0, o[2] - lo[2]) / -q[2]);
      sum += t >= far ? 1 : (t / far) ** 0.7;
    }
    const s = sum / rays; seen.set(key, s); return s;
  }
  const COOL = [92, 84, 168], WARM = [255, 236, 190], colors = new Float32Array(tris.length * 12), rgb = [];
  tris.forEach((t, i) => {
    const f = src[i], base = PAL[f.color]; if (!base) throw Error(`${kit.name}: no colour called "${f.color}"`);
    const n = unit(cross(sub(v[t[1]], v[t[0]]), sub(v[t[2]], v[t[0]]))), jit = 1 + (kit.rand() - 0.5) * 2 * drift, warm = (kit.rand() - 0.5) * drift;
    t.forEach((vi, k) => {
      const h = clamp((v[vi][2] - lo[2]) / (size[2] || 1)); let c = base.map(x => x * jit); c = mix(c, warm > 0 ? WARM : COOL, Math.abs(warm));
      if (!f.glow) {
        // Low is cooler and deeper, high is warmer: the painted gradient.
        c = mix(c, c.map((x, j) => x * (0.62 + 0.18 * (j / 2))), tones * (1 - h)); c = mix(c, WARM, tones * 0.3 * h * h);
        const s = 1 - ao * (1 - sky(vi, n)); c = c.map((x, j) => x * (s + (1 - s) * [0.06, 0.08, 0.3][j]));
        if (n[2] < -0.3) c = mix(c, COOL, 0.12);
      }
      if (f.lift > 0) c = mix(c, WARM, f.lift); else if (f.lift < 0) c = c.map(x => x * (1 + f.lift));
      c = c.map(x => Math.round(clamp(x, 0, 255))); rgb.push(...c);
      const lin = c.map(x => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); colors.set([...lin, 1], (i * 3 + k) * 4);
    });
  });
  const layer = me.color_attributes.new({ name: 'Paint', type: 'FLOAT_COLOR', domain: 'CORNER' }); layer.data.foreach_set('color', colors);
  me.materials.append(paint()); ob.location = at;
  const p = pivot ?? [0, 0, 0], q = x => Math.round(x * 1e4) / 1e4;
  if (out) fs.write(`${out}/${kit.name}.json`, JSON.stringify({ name: kit.name, v: v.flatMap(a => [q(a[0] - p[0]), q(a[2] - p[2]), q(-(a[1] - p[1]))]), t: tris.flat(), c: rgb }));
  return { name: kit.name, tris: tris.length, verts: v.length, size: size.map(x => +x.toFixed(2)) };
}
function paint() {
  let m = D.materials.get('Paint'); if (m) return m;
  m = D.materials.new('Paint'); m.use_nodes = true; const t = m.node_tree, b = t.nodes.get('Principled BSDF'), a = t.nodes.new('ShaderNodeVertexColor');
  a.layer_name = 'Paint'; t.links.new(a.outputs.get('Color'), b.inputs.get('Base Color')); b.inputs.get('Roughness').default_value = 0.85; return m;
}

/** A sunny little studio for judging models as they will look in the game. */
export function studio() {
  const s = C.scene; s.render.engine = 'BLENDER_EEVEE'; s.eevee.taa_render_samples = 16; s.view_settings.view_transform = 'Standard';
  s.render.resolution_x = 1280; s.render.resolution_y = 800;
  const w = s.world ?? D.worlds.new('Sky'); s.world = w; w.use_nodes = true; const bg = w.node_tree.nodes.get('Background'); bg.inputs.get('Color').default_value = [0.42, 0.62, 0.95, 1]; bg.inputs.get('Strength').default_value = 0.85;
  if (!D.objects.get('Sun')) { const l = D.lights.new({ name: 'Sun', type: 'SUN' }); l.energy = 3.4; l.angle = 0.02; l.color = [1, 0.93, 0.8]; const o = D.objects.new('Sun', l); o.rotation_euler = [0.75, 0.15, -0.7]; s.collection.objects.link(o); }
  if (!D.objects.get('Floor')) { const me = D.meshes.new('Floor'); me.from_pydata([[-900, -900, 0], [900, -900, 0], [900, 900, 0], [-900, 900, 0]], [], [[0, 1, 2, 3]]); const o = D.objects.new('Floor', me); const m = D.materials.new('Floor'); m.use_nodes = true; m.node_tree.nodes.get('Principled BSDF').inputs.get('Base Color').default_value = [0.21, 0.5, 0.13, 1]; me.materials.append(m); s.collection.objects.link(o); o.location = [0, 0, -0.01]; }
}
