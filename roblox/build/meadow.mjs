// Bake the web shader's distant flower heads and shadowed grass masses
// in the same rotated, repeating 96 m coordinates as the stand texture.
const lerp = (a, b, t) => a + (b - a) * t;
const cubic = t => t * t * (3 - 2 * t);
const smooth = (a, b, x) => cubic(Math.max(0, Math.min(1, (x - a) / (b - a))));
const hash = (x, z) => {
  const n = Math.sin(Math.fround(x * Math.fround(127.1) + z * Math.fround(311.7))) * 43758.5453123;
  return n - Math.floor(n);
};
function noise(x, z) {
  const i = Math.floor(x), j = Math.floor(z), u = cubic(x - i), v = cubic(z - j);
  return lerp(lerp(hash(i, j), hash(i + 1, j), u), lerp(hash(i, j + 1), hash(i + 1, j + 1), u), v);
}

// The masses and the individual pieces are separate frequencies in
// render/tsl/wind.ts. Keep both so the drifts survive texture filtering.
export function fieldPigment(m) {
  const c = Math.cos(0.41), s = Math.sin(0.41);
  const sample = (u, v) => {
    const x = u * c + v * s, z = v * c - u * s;
    const ax = x + (noise(x / 17 + 3.9, z / 17 + 41.2) - 0.5) * 9;
    const az = z + (noise(x / 17 + 28.6, z / 17 + 7.3) - 0.5) * 9;
    const q = m.farMassScale, d = m.farBloomScale, p = m.farBloomPiece;
    const mass = smooth(...m.farMassCut, 0.6 * noise(ax / q + 61.7, az / q + 12.4) +
      0.4 * noise(ax / (q * 0.38) + 8.2, az / (q * 0.38) + 53.9));
    const wx = (noise(x / 7.3 + 13.1, z / 7.3 + 2.4) - 0.5) * 5;
    const wz = (noise(x / 7.3 + 5.6, z / 7.3 + 29.8) - 0.5) * 5;
    const nx = x + wx, nz = z + wz;
    const b = 0.6 * noise(nx / d + 31.9, nz / d + 6.2) +
      0.4 * noise(nx / (d * 0.36) + 4.4, nz / (d * 0.36) + 47.1);
    const drift = smooth(...m.driftCut, noise(ax / 17 + 17.3, az / 43 + 4.9));
    const cut = lerp(...m.farBloomCut, drift);
    const piece = smooth(...m.farBloomBreak, 0.7 * noise((x + wx * 0.35) / p + 17.7, (z + wz * 0.35) / p + 39.2) +
      0.3 * noise(x / (p * 0.4) + 52.1, z / (p * 0.4) + 3.8));
    return [mass, smooth(cut, cut + 0.12, b) * piece];
  };
  // Crossfade the last strip into the adjacent repeat. There is no
  // rectangular seam even at the highest mip visible from the bike.
  const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
  const row = (u, v) => {
    const a = sample(u, v);
    return u > 84 ? mix(a, sample(u - 96, v), smooth(84, 96, u)) : a;
  };
  return (u, v) => {
    const a = row(u, v);
    return v > 84 ? mix(a, row(u, v - 96), smooth(84, 96, v)) : a;
  };
}
