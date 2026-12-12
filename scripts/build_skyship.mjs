// Run from the repo root. Vesper is a single vertex-painted glTF primitive.
// Local +X points forward. The UV coordinates carry animation data for
// the streamers in src/render/objects/Skyships.ts.
import * as T from 'three';
import fs from 'node:fs';
const { PI, sin, cos, abs, pow, max, min } = Math,
  TAU = 2 * PI;
const V = (...a) => new T.Vector3(...a),
  C = (c) => new T.Color(c);
const p = [],
  n = [],
  c = [],
  uv = [],
  ind = [];
const ivory = 0xfff6dd,
  opal = 0xd5def9,
  blue = 0x2448ae,
  deep = 0x142d6c,
  navy = 0x12204e,
  bronze = 0x926134,
  gold = 0xf4c369,
  light = 0xffe194,
  pearl = 0xfff9e6;
function vertex(q, N, col, st = [0, 0]) {
  let i = p.length / 3;
  p.push(...q);
  n.push(...N);
  let color = C(col);
  c.push(...color.toArray().map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255)), 255);
  uv.push(...st);
  return i;
}
function surface(I, J, F, col, rev = false, st) {
  const base = p.length / 3;
  for (let j = 0; j <= J; j++)
    for (let i = 0; i <= I; i++) {
      let u = i / I,
        v = j / J,
        q = F(u, v);
      const e = 0.0001,
        du = F(min(1, u + e), v).sub(F(max(0, u - e), v)),
        dv = F(u, min(1, v + e)).sub(F(u, max(0, v - e)));
      let N = du.cross(dv).normalize();
      if (rev) N.negate();
      if (N.lengthSq() < 0.5) N.set(0, 1, 0);
      vertex(q, N, typeof col === 'function' ? col(u, v, q) : col, st?.(u, v));
      if (i < I && j < J) {
        let a = base + j * (I + 1) + i,
          b = a + 1,
          d = a + I + 1,
          h = d + 1;
        ind.push(...(rev ? [a, h, b, a, d, h] : [a, b, h, a, h, d]));
      }
    }
}
function ell(q, r, col, m = 12, k = 7) {
  surface(
    m,
    k,
    (a, t) => {
      a *= TAU;
      t = PI * (t - 0.5) * 0.99999;
      return V(q[0] + r[0] * cos(t) * cos(a), q[1] + r[1] * sin(t), q[2] + r[2] * cos(t) * sin(a));
    },
    col,
    true,
  );
}
function tube(points, r, col, seg = 5) {
  let start = p.length / 3,
    l = points.length,
    b;
  points = points.map((a) => (a.isVector3 ? a : V(...a)));
  for (let i = 0; i < l; i++) {
    const t = points[min(i + 1, l - 1)]
      .clone()
      .sub(points[max(0, i - 1)])
      .normalize();
    if (!b) b = abs(t.y) > 0.95 ? V(0, 0, 1) : V(0, 1, 0);
    const d = t.clone().cross(b).normalize();
    b = d.clone().cross(t);
    for (let j = 0; j < seg; j++) {
      let a = (j * TAU) / seg,
        N = b.clone().multiplyScalar(cos(a)).addScaledVector(d, sin(a));
      vertex(points[i].clone().addScaledVector(N, typeof r === 'number' ? r : r(i / (l - 1))), N, col);
      if (i) {
        let k = start + i * seg + j,
          g = start + i * seg + ((j + 1) % seg);
        ind.push(k - seg, g - seg, g, k - seg, g, k);
      }
    }
  }
}
const range = (k, f) => Array.from({ length: k + 1 }, (_, i) => f(i / k, i));
const cable = (a, b, r = 0.045, col = navy, sag = 0.25) =>
  tube(
    range(sag ? 5 : 1, (t) =>
      V(...a)
        .lerp(V(...b), t)
        .add(V(0, -4 * sag * t * (1 - t), 0)),
    ),
    r,
    col,
    4,
  );
function radius(x) {
  let t = x / 26;
  return 8.4 * pow(max(0.0000001, 1 - t * t), 0.56) * (1 + 0.26 * t);
}
const cy = (x) => 0.6 * pow((x - 4) / 30, 2);
function skin(x, a, off = 0) {
  let r = radius(x) * (1 - 0.022 * pow((cos(a * 16) + 1) / 2, 2)) + off;
  return V(x, cy(x) + sin(a) * r, cos(a) * r * 0.94);
}
// Sixteen inflated silk gores, an ultramarine stern, gold ropes, tapered nose.
const seam = (a) => -11.6 + 1.7 * cos(4 * a) + 1.2 * cos(8 * a) + 0.8 * cos(a * 2);
const nose = (a) => 20.8 + 1.4 * cos(4 * a);
const belts = [
  [(a) => -25.998, (a) => -24.35, gold, 5],
  [(a) => -24.35, (a) => -23.6, navy, 2],
  [(a) => -23.6, (a) => -22.95, gold, 2],
  [(a) => -22.95, (a) => seam(a) - 1.7, blue, 9],
  [(a) => seam(a) - 1.7, (a) => seam(a) - 1.43, light, 1],
  [(a) => seam(a) - 1.43, (a) => seam(a) - 0.53, deep, 1],
  [(a) => seam(a) - 0.53, seam, gold, 1],
  [seam, (a) => seam(a) + 0.56, pearl, 1],
  [(a) => seam(a) + 0.56, (a) => seam(a) + 0.74, bronze, 1],
  [(a) => seam(a) + 0.74, (a) => nose(a) - 1.05, ivory, 15],
  [(a) => nose(a) - 1.05, (a) => nose(a) - 0.8, gold, 1],
  [(a) => nose(a) - 0.8, nose, blue, 1],
  [nose, (a) => nose(a) + 0.52, light, 1],
  [(a) => nose(a) + 0.52, (a) => 24.15, ivory, 5],
  [(a) => 24.15, (a) => 24.5, gold, 1],
  [(a) => 24.5, (a) => 25.998, deep, 6],
];
for (const [lo, hi, tone, res] of belts) {
  surface(
    res,
    96,
    (t, w) => {
      let a = TAU * w;
      return skin(lo(a) * (1 - t) + hi(a) * t, a);
    },
    (t, w, q) => {
      let a = TAU * w,
        ls = 0.99 - 0.12 * pow((cos(a * 16) + 1) / 2, 2);
      const color = C(tone);
      if (tone === ivory) {
        color.lerp(C(0x9cb7f5), 0.48 * pow(max(0, -sin(a)), 2));
        color.lerp(C(0xffe5bc), 0.28 * max(0, sin(a)));
      }
      if (tone === blue) color.lerp(C(0x6eb5f3), 0.41 * max(0, sin(a)));
      return color.multiplyScalar(ls);
    },
  );
}
for (let i = 0; i < 16; i++) {
  let a = (TAU * i) / 16;
  tube(
    range(28, (t) => skin(-25.3 + 50.6 * t, a, 0.027)),
    i % 4 === 0 ? 0.066 : 0.036,
    i % 4 === 0 ? gold : 0xc9ae7e,
    4,
  );
}
ell([26.1, cy(26), 0], [0.8, 0.85, 0.85], gold);
tube(
  [
    [26, cy(26), 0],
    [28.7, cy(26) + 0.1, 0],
  ],
  (t) => 0.32 * (1 - t) + 0.02,
  light,
  8,
);
// Compass roundels follow the hull. Thin inlays are real geometry.
for (let side of [-1, 1]) {
  function inlay(x, y, d) {
    let a = Math.asin(y / radius(x));
    return skin(x, side > 0 ? a : PI - a, d);
  }
  function ann(r0, r1, col, d) {
    surface(
      1,
      48,
      (t, w) => {
        let r = r0 + (r1 - r0) * t;
        return inlay(6 + cos(TAU * w) * r, sin(TAU * w) * r, d);
      },
      col,
      side < 0,
    );
  }
  ann(0.01, 4.86, blue, 0.092);
  ann(4.82, 5.09, light, 0.098);
  ann(4.38, 4.49, gold, 0.118);
  ann(2.6, 2.76, gold, 0.143);
  for (let i = 0; i < 8; i++) {
    let a = (i * PI) / 4,
      r = i % 2 ? 2.65 : i % 4 ? 5.92 : 7.92;
    for (let j of [-1, 1]) {
      surface(
        7,
        2,
        (t, w) => {
          const x = t * r + 0.9 * (1 - t) * w,
            y = j * (i % 2 ? 0.55 : 1.1) * (1 - t) * w;
          return inlay(6 + x * cos(a) - y * sin(a), x * sin(a) + y * cos(a), 0.21 + (i % 2 ? 0 : 0.137));
        },
        j > 0 ? pearl : gold,
        side * j < 0,
      );
    }
  }
  for (let a of [-1, 1]) {
    tube(
      range(18, (t) => inlay(12.5 + t * 6.5, a * (0.18 + 0.5 * sin(t * PI)), 0.11)),
      0.08,
      gold,
      4,
    );
  }
  ell([6, 0, side * 8.34], [0.67, 0.67, 0.43], gold);
}
// Twin-forked tail rudders, raked mast and crescent-shaped lateral fins.
function sail(leading, trailing, normal, drop, plumage = false) {
  const curve = (ps, t) => {
    let ar = ps.map((a) => V(...a));
    while (ar.length > 1) ar = ar.slice(1).map((x, i) => ar[i].clone().lerp(x, t));
    return ar[0];
  };
  const F = (u, v) =>
    curve(leading, u)
      .lerp(curve(trailing, u), v)
      .addScaledVector(V(...normal), sin(PI * v) * sin(PI * u) * drop);
  for (let [a, b, tone] of [
    [0, 0.055, light],
    [0.055, 0.19, blue],
    [0.19, 0.226, gold],
    [0.226, 0.75, plumage ? opal : ivory],
    [0.75, 0.78, light],
    [0.78, 0.96, deep],
    [0.96, 1, gold],
  ]) {
    surface(12, b - a > 0.2 ? 4 : 1, (t, w) => F(t, a + (b - a) * w), tone, normal[2] < 0);
  }
  tube(
    range(16, (t) => F(t, 0)),
    (t) => 0.2 - 0.145 * t,
    bronze,
  );
  tube(
    range(12, (t) => F(t, 1)),
    0.074,
    gold,
  );
  for (let i = 0; i < 4; i++)
    tube(
      range(6, (w) => F((i + 0.2) / 4, w)),
      0.051,
      gold,
      4,
    );
}
for (let sign of [1, -1]) {
  let mult = sign < 0 ? 0.74 : 1.0;
  sail(
    [
      [-13, 4 * sign, 0],
      [-19, 14 * sign * mult, 0],
      [-24, 12 * sign * mult, 0],
      [-31, 12.8 * sign * mult, 0],
    ],
    [
      [-23, sign, 0],
      [-30, sign * 3, 0],
      [-24, 8 * sign * mult, 0],
      [-31.1, 12.6 * sign * mult, 0],
    ],
    [0, 0, sign],
    0.5,
  );
  sail(
    [
      [-15, 0, 3 * sign],
      [-22, 1, 10 * sign],
      [-25, 1.5, 11 * sign],
      [-32, 1.2, 12 * sign],
    ],
    [
      [-23, 0, sign],
      [-28, 1, 3 * sign],
      [-26, 2, 6 * sign],
      [-32.1, 1.12, 11.93 * sign],
    ],
    [0, 1, 0],
    0.88,
    true,
  );
  sail(
    [
      [9, -3, 5 * sign],
      [5, -3, 12 * sign],
      [-9, -2, 16 * sign],
      [-19, 0.2, 17.8 * sign],
    ],
    [
      [-6, -4, 4 * sign],
      [-15, -6, 9 * sign],
      [-12, -3, 13 * sign],
      [-19.1, 0.16, 17.75 * sign],
    ],
    [0, 1, 0],
    1.32,
  );
}
// Slender sweeping gondola and the illuminated cabin running through it.
function hull(t, w, off = 0) {
  const x = -14 + 31 * t,
    taper = pow(max(0.00001, sin(t * PI)), 0.72),
    width = (2.06 + off) * taper;
  let a = TAU * w;
  return V(x, -12.18 + 2 * pow((t - 0.49) * 2, 2) + (0.46 + 1.2 * taper + off) * sin(a), width * cos(a));
}
surface(
  26,
  20,
  (t, w) => hull(t, w),
  (t, w) => C(sin(w * TAU) < -0.25 ? navy : blue),
);
for (let a of [-0.08, 0, 0.115, 0.19])
  for (let side of [-1, 1]) {
    tube(
      range(23, (t) => hull(t, side > 0 ? a : 0.5 - a, 0.066)),
      a === 0.115 ? 0.143 : 0.085,
      a === 0.19 ? pearl : gold,
      5,
    );
  }
for (let s of [-1, 1]) {
  for (let i = 0; i < 12; i++) {
    let t = 0.17 + i * 0.059;
    let q = hull(t, s > 0 ? 0.06 : 0.44, 0.09);
    ell(q.toArray(), [0.31, 0.31, 0.12], light, 7, 4);
  }
  for (let i = 0; i < 7; i++) {
    let x = -15 + i * 5.4,
      q = skin(x, -(i % 2 ? 0.68 : 0.98), 0.01);
    q.z *= s;
    const dest = hull(0.09 + i * 0.137, s > 0 ? 0.16 : 0.34, 0.1);
    cable(q.toArray(), dest.toArray(), 0.068, navy, 0.046);
    if (!(i % 2)) cable(q.toArray(), hull(0.48 + (i - 3) * 0.059, s > 0 ? 0.16 : 0.34).toArray(), 0.04, bronze, 0);
    ell(q.toArray(), [0.23, 0.29, 0.23], bronze, 6, 4);
  }
  for (let i = 0; i < 6; i++) {
    const t = 0.25 + i * 0.084;
    const q = hull(t, s > 0 ? 0.18 : 0.32);
    let y = q.y;
    tube(
      [
        [q.x, y, s * 0.93],
        [q.x, y + 1.26, s * 0.93],
      ],
      0.11,
      bronze,
      5,
    );
  }
}
ell([0.1, -10.64, 0], [8.4, 0.96, 1.44], deep, 16, 7);
ell([0.1, -9.85, 0], [8.7, 0.34, 1.58], gold, 16, 6);
for (let x of [-4.6, 1, 6]) {
  ell([x, -9.6, 0], [1.42, 0.97, 1.21], ivory);
  ell([x, -8.77, 0], [0.3, 0.72, 0.3], gold, 7, 4);
}
tube(
  [
    [-13, -9.66, 0],
    [-15, -8.03, 0],
    [-16, -7.1, 0],
  ],
  (t) => 0.3 - 0.23 * t,
  gold,
);
tube(
  [
    [10, -11, 0],
    [17, -9.6, 0],
    [21, -8.2, 0],
  ],
  (t) => 0.29 - 0.2 * t,
  gold,
);
cable([21, -8.2, 0], [18, -4.8, 0], 0.067, bronze, 0.12);
cable([20, -8.6, 0], [10, -6.4, 0], 0.055, bronze, 0.15);
ell([21, -8.2, 0], [0.3, 0.3, 0.3], light);
for (let [x, f] of [
  [-11, 0.6],
  [-4.1, 1.05],
  [4, 0.88],
  [11, 0.46],
]) {
  let y = hull((x + 14) / 31, 0.75).y;
  tube(
    [
      [x, y, 0],
      [x, y - 1.4 * f, 0],
    ],
    0.075,
    bronze,
    4,
  );
  ell([x, y - 1.7 * f, 0], [0.31 * f, 0.85 * f, 0.31 * f], gold, 6, 5);
}
for (let [x, y, z] of [
  [-30.73, 12.6, 0],
  [-30.78, -9.25, 0],
  [-16, -7.1, 0],
])
  ell([x, y, z], [0.36, 0.29, 0.29], gold, 7, 4);
for (let a of [-0.162, -0.215])
  for (let side of [-1, 1]) {
    tube(
      range(25, (t) => hull(t, side > 0 ? a : 0.5 - a, 0.066)),
      a === -0.162 ? 0.081 : 0.052,
      a === -0.162 ? light : gold,
      5,
    );
  }
for (let s of [-1, 1]) {
  for (let i of [-1, 1])
    tube(
      range(15, (t) => {
        let x = 2 + t * 16;
        return skin(x, -Math.PI * 0.5 + s * (0.03 + 0.125 * t + 0.1 * i * sin(t * PI)), 0.021);
      }),
      0.078,
      gold,
      5,
    );
}
// White-and-blue streaming silk. st.x is flexible distance along cloth (metres). st.y is phase.
for (let [x, y, z, len, width, phase] of [
  [-30.55, 12.65, 0, 20, 1.08, 0.3],
  [-30.55, 12.65, 0, 15, 0.53, 2],
  [-30.84, -9.22, 0, 15, 0.78, 5],
  [-16, -7.1, 0, 13, 0.67, 1.5],
]) {
  for (let [a, b, col] of [
    [0, 0.17, gold],
    [0.17, 0.78, phase === 2 ? blue : pearl],
    [0.78, 1, blue],
  ]) {
    surface(
      26,
      2,
      (t, w) => {
        let v = a + (b - a) * w,
          dd = len * t - 0.8 * (1 - abs(2 * v - 1)) * pow(t, 8);
        return V(
          x - dd,
          y - width * v * (0.12 + 0.88 * min(1, dd / 2.2)) - 0.093 * dd + 0.82 * t * sin(phase + 0.55 * dd),
          z + 0.86 * t * cos(phase + 0.27 * dd),
        );
      },
      col,
      false,
      (t, w) => [t * len, phase],
    );
  }
}
console.log(
  'vertices',
  p.length / 3,
  'triangles',
  ind.length / 3,
  'max index',
  ind.reduce((a, x) => max(a, x), 0),
);
// Pad each attribute to glTF's four-byte boundary.
const binary = [],
  views = [],
  accessors = [];
function stream(array, Type, type, ct, size, extra = {}) {
  const data = new Type(array),
    buf = Buffer.from(data.buffer);
  let i = views.length;
  views.push({
    buffer: 0,
    byteOffset: binary.reduce((a, x) => a + x.length, 0),
    byteLength: buf.length,
    target: type === 'SCALAR' ? 34963 : 34962,
  });
  binary.push(buf, Buffer.alloc((4 - (buf.length % 4)) % 4));
  accessors.push({ bufferView: i, componentType: ct, count: array.length / size, type, ...extra });
  return i;
}
const box = new T.Box3().setFromArray(p);
const attr = {
  POSITION: stream(p, Float32Array, 'VEC3', 5126, 3, { min: box.min.toArray(), max: box.max.toArray() }),
  NORMAL: stream(n, Float32Array, 'VEC3', 5126, 3),
  COLOR_0: stream(c, Uint8Array, 'VEC4', 5121, 4, { normalized: true }),
  TEXCOORD_0: stream(uv, Float32Array, 'VEC2', 5126, 2),
};
const ix = stream(ind, p.length / 3 > 65535 ? Uint32Array : Uint16Array, 'SCALAR', p.length / 3 > 65535 ? 5125 : 5123, 1);
const bin = Buffer.concat(binary);
const doc = {
  asset: { version: '2.0', generator: 'Citadel Downhill / Vesper' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0, name: 'Vesper' }],
  meshes: [{ primitives: [{ attributes: attr, indices: ix, material: 0 }] }],
  materials: [{ name: 'Skyship', doubleSided: true, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.65 } }],
  buffers: [{ byteLength: bin.length }],
  bufferViews: views,
  accessors,
};
const json = Buffer.from(JSON.stringify(doc)),
  J = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 32)]);
let hdr = (...arr) => Buffer.from(new Uint32Array(arr).buffer);
fs.writeFileSync(
  'public/assets/models/skyship.glb',
  Buffer.concat([hdr(0x46546c67, 2, 28 + J.length + bin.length, J.length, 0x4e4f534a), J, hdr(bin.length, 0x004e4942), bin]),
);
