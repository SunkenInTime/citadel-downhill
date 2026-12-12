// Run from the repo root with ffmpeg (including libwebp) on PATH.
import { execFileSync } from 'node:child_process';
// A sea of clouds built from overlapping banks. Bake the visible surface
// at 24 pixels per degree, from -110° to +82° around the riding direction.
const W = 4608,
  H = 896,
  S = 24,
  n = W * H,
  { sin, cos, PI, abs, pow, sqrt, min, max, floor } = Math;
let seed = 15546;
const rand = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
const grid = Float32Array.from({ length: 65536 }, () => rand() - 0.5),
  real = (x) => x * x * (3 - 2 * x);
const sat = (x) => min(1, max(0, x)),
  mix = (a, b, t) => a + (b - a) * t;
function noise(x, y) {
  let i = floor(x),
    j = floor(y),
    u = real(x - i),
    v = real(y - j),
    k = i + j * 137;
  return mix(mix(grid[k & 65535], grid[(k + 1) & 65535], u), mix(grid[(k + 137) & 65535], grid[(k + 138) & 65535], u), v);
}
const shape = new Float32Array(n).fill(-999),
  buf = Buffer.alloc(n * 4),
  albedo = new Float32Array(n),
  level = new Float32Array(n);
function bulb(cx, cy, r, ry, z, bottom, high, light) {
  cx = (cx + 110) * S;
  cy = cy * S;
  r *= S;
  ry *= S;
  z *= S;
  for (let y = max(0, floor(cy - ry)); y < min(H, cy + ry); y++) {
    let yk = (y - cy) / ry,
      dx = r * sqrt(max(0, 1 - yk * yk));
    if (y < (bottom - 0.8) * S) continue;
    for (let x = max(0, floor(cx - dx)); x < min(W, cx + dx); x++) {
      let i = y * W + x,
        dist = 1 - yk * yk - ((x - cx) / r) ** 2;
      if (dist < 0) continue;
      let h = z + Math.sqrt(dist) * (0.6 * r + 0.4 * ry);
      let d = h - shape[i],
        k = min(13, max(2, r * 0.26));
      if (d > -k) {
        shape[i] = max(h, shape[i]) + k * 0.25 * max(0, 1 - abs(d) / k) ** 2;
        albedo[i] = mix(albedo[i], light, sat(0.5 + (0.5 * d) / k));
        level[i] = mix(level[i], sat((y / S - bottom) / high), sat(0.5 + (0.5 * d) / k));
      }
    }
  }
}
// Each knot specifies its horizontal offset, height and radius relative
// to this bank. Smaller lobes break up the silhouette at two more scales.
function bank(x, y, w, h, dep, light, knots) {
  for (let [s, a, b] of knots) {
    let X = x + s * w * 0.5,
      r = w * b * 0.5,
      rh = h * a;
    let z = dep + rand() * h * 0.27;
    bulb(X, y + rh * 0.39, r, min(rh * 0.65, 1.4 * r), z, y, h, light);
    for (let i = 0; i < 26; i++) {
      let angle = rand() * PI,
        rad = 0.43 + 0.45 * rand(),
        v = 0.11 + rand() * 0.36;
      let t = X + r * cos(angle) * rad,
        u = y + rh * (0.25 + 0.68 * sin(angle) * rad),
        r1 = r * v * (0.91 + rand() * 0.41);
      let z1 = z + r * (rand() * 0.7 - 0.07);
      let R = min(r1 * 1.6, rh * 0.51);
      bulb(t, u, r1, R, z1, y, h, light);
      for (let j = 0; j < 9; j++) {
        let f = rand() * 2 * PI,
          rr = 0.22 + rand() * 0.24;
        bulb(t + r1 * cos(f) * 0.82, u + R * sin(f) * 0.82, r1 * rr, R * rr, z1 + R * (0.2 + rand() * 0.6), y, h, light);
      }
    }
  }
}
bank(-50, 3, 104, 11, -17, 0.63, [
  [-0.88, 0.56, 0.09],
  [-0.71, 1, 0.24],
  [-0.4, 0.5, 0.14],
  [-0.2, 0.7, 0.18],
  [0.25, 0.62, 0.15],
  [0.4, 0.41, 0.15],
  [0.53, 0.7, 0.14],
  [0.78, 0.36, 0.14],
  [0.91, 0.16, 0.09],
]);
bank(-43, 5, 62, 15, -4, 0.99, [
  [-0.82, 0.44, 0.25],
  [-0.61, 0.58, 0.17],
  [-0.46, 0.85, 0.18],
  [-0.26, 1, 0.25],
  [-0.11, 0.85, 0.19],
  [0.02, 0.64, 0.17],
  [0.17, 0.48, 0.2],
  [0.38, 0.52, 0.19],
  [0.57, 0.34, 0.12],
  [0.78, 0.23, 0.13],
]);
bank(-33, 4, 48, 11.8, 1, 1, [
  [-0.81, 0.4, 0.18],
  [-0.54, 0.68, 0.2],
  [-0.31, 0.52, 0.25],
  [0.01, 0.55, 0.23],
  [0.13, 0.67, 0.16],
  [0.28, 0.92, 0.21],
  [0.48, 0.52, 0.12],
  [0.63, 0.29, 0.21],
  [0.85, 0.15, 0.11],
]);
bank(-60, 7.35, 58, 21, 8, 0.92, [
  [-0.71, 0.3, 0.26],
  [-0.44, 0.44, 0.22],
  [-0.25, 0.29, 0.21],
  [0.06, 0.4, 0.17],
  [0.12, 0.67, 0.26],
  [0.41, 0.75, 0.25],
  [0.57, 0.87, 0.18],
  [0.66, 0.63, 0.15],
  [0.78, 0.32, 0.13],
]);
bank(-29, 4, 34, 4.3, 14, 0.78, [
  [-0.77, 0.59, 0.17],
  [-0.4, 1, 0.22],
  [-0.11, 0.61, 0.31],
  [0.33, 0.43, 0.21],
  [0.62, 0.21, 0.12],
]);
bank(-11, 4.5, 13, 2.75, 7, 0.82, [
  [-0.54, 0.46, 0.42],
  [-0.31, 0.95, 0.28],
  [0.18, 0.63, 0.28],
  [0.68, 0.32, 0.26],
]);
bank(51, 3.3, 54, 12, 6, 0.95, [
  [-0.77, 0.45, 0.2],
  [-0.43, 0.73, 0.19],
  [-0.19, 0.62, 0.22],
  [0.02, 1, 0.25],
  [0.32, 0.83, 0.18],
  [0.49, 0.63, 0.22],
  [0.87, 0.29, 0.16],
]);
// Displace the surface, then sample up-sun along the depth envelope
// to find occlusion. Bake the resulting wash into the sky panorama.
const at = (x, y) => shape[Math.round(x) + Math.round(y) * W] ?? -999;
for (let y = 0; y < H; y++)
  for (let x = 0; x < W; x++) {
    const i = y * W + x,
      u = x / S,
      v = y / S;
    let dx =
      noise(u * 0.23, v * 0.23) * 0.82 +
      noise(u * 0.62, v * 0.72) * 0.56 +
      noise(u * 2, v * 2) * 0.22 +
      noise(u * 4, v * 5) * 0.088 +
      noise(u * 10, v * 13) * 0.054;
    let dy =
      noise(v * 0.23, u * 0.23) * 1.26 +
      noise(v * 0.7, u * 0.84) * 0.44 +
      noise(v * 2, u * 2) * 0.2 +
      noise(v * 5, u * 6) * 0.07 +
      noise(v * 12, u * 14) * 0.052;
    let X = Math.round(x + dx * S),
      Y = Math.round(y + dy * S);
    let k = X + Y * W,
      z = shape[k],
      col = [255, 255, 255],
      a = 0;
    if (z > -980) {
      let gx = (max(z - 12, at(X + 3, Y)) - max(z - 12, at(X - 3, Y))) / 6,
        gy = (max(z - 12, at(X, Y + 3)) - max(z - 12, at(X, Y - 3))) / 6;
      let nl = (0.33 - 0.68 * gx - 0.65 * gy) / sqrt(gx * gx + gy * gy + 1);
      let shadow = 0;
      for (let j = 5; j < 290; j *= 1.18) {
        shadow = max(shadow, sat((at(X + j, Y + j * 0.83) - z - 0.52 * j) / (6 + j * 0.21)));
      }
      let high = level[k],
        lit = sat(0.34 + 0.69 * nl + 0.38 * high - 0.48 * shadow + 0.12 * noise(u * 3, v * 4) + 0.14 * noise(u, v)),
        t = sat((lit - 0.19) * 2.4);
      lit = mix(lit, real(t), 0.36);
      const shade = [119, 158, 235],
        mid = [204, 218, 252],
        sun = [255, 253, 244];
      col = shade.map((c, k) => mix(mix(c, mid[k], sat(lit / 0.55)), sun[k], sat((lit - 0.55) / 0.42)));
      let edge = real(sat((v - 2.35 + 0.81 * noise(u * 0.27, v * 0.19) + dy * 0.45) * 0.145));
      col = col.map((c, t) => mix([179, 208, 254][t], c, edge));
      a = albedo[k] * (0.57 + 0.43 * edge) * (0.88 + 0.12 * lit) * real(sat(0.4 * (v + dy - 1.4)));
      if (shape[k - 1] < -980 || shape[k + 1] < -980 || shape[k - W] < -980 || shape[k + W] < -980) a *= 0.68;
    }
    // wind-sheared shelf clouds
    let aa = 0;
    for (let j = 0; j < 4; j++) {
      let ax = [-28, -51, -40, -13][j],
        e = [14.4, 23.5, 19.1, 9.4][j],
        span = [13, 32, 28, 10][j];
      let q = (u - 110 - ax) / span,
        b = (v - e + q * 0.85 - 0.3 * noise(u * 0.13, v * 1.3) - 0.17 * dy) / (j === 1 ? 0.72 : 0.39);
      if (abs(b) < 2 && abs(q) < 1) aa = max(aa, pow(1 - q * q, 2) * sat(1 - abs(b)) * (0.28 + 0.46 * noise(u * 0.18, v * 2)));
    }
    let o = (x + (H - 1 - y) * W) * 4;
    for (let j = 0; j < 3; j++) buf[o + j] = mix(col[j], 255, aa);
    buf[o + 3] = Math.round(sat(a + aa * (1 - a)) * 255);
  }
execFileSync(
  'ffmpeg',
  [
    '-v',
    'error',
    '-f',
    'rawvideo',
    '-s',
    W + 'x' + H,
    '-pix_fmt',
    'rgba',
    '-i',
    'pipe:0',
    '-frames:v',
    '1',
    '-c:v',
    'libwebp',
    '-quality',
    '94',
    '-y',
    'public/assets/cumulus.webp',
  ],
  { input: buf },
);
