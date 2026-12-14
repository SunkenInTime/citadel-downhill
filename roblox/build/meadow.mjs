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

// A cross-section through the two crossed fibre lattices in GrassShells.
// The same random centre and height survive through all eight slices.
// Leave room between cells for filtered samples as the hill recedes.
export function canopy(m) {
  const pixels = Buffer.alloc(1024 * 1024 * 4, 255);
  const strand = (x, z, h, pitch, angle, salt) => {
    const c = Math.cos(angle), s = Math.sin(angle);
    const a = (x*c - z*s) / pitch, b = (x*s + z*c) / pitch;
    const i = Math.floor(a), j = Math.floor(b);
    const r1 = hash(i + salt, j + salt), r2 = hash(i + 17.1, j + 3.7 + salt);
    const top = 0.4 + 0.6 * hash(i + 5.3 + salt, j + 29.9);
    if (h >= top) return 0;
    const d = Math.hypot(a - i - r1 * 0.36 - 0.32, b - j - r2 * 0.36 - 0.32);
    const r = 0.3 * (1 - (h / top) ** 1.6) * (0.8 + r1 * 0.4);
    const aa = Math.min(0.4, 1 / (56 * pitch));
    return smooth(r + aa, r - aa, d);
  };
  for (let layer = 0; layer < m.shellLayers; layer++) {
    const ox = (layer % 2) * 448 + 32, oz = (layer >> 1) * 256 + 16;
    const h = layer / (m.shellLayers - 1);
    const frac = Math.min(1, 1.15 * (1 - h));
    const coverage = 1 - (1 - 0.5 * frac * frac) ** (2 * m.shellExtinct);
    for (let j = -16; j < 240; j++) for (let i = -32; i < 416; i++) {
      const offset = ((oz + j) * 1024 + ox + i) * 4;
      const x = ((i + 384) % 384 + 0.5) / 48, z = ((j + 224) % 224 + 0.5) / 56;
      const tuft = noise(x * 2.2, z * 2.2);
      const f = h * (1.13 - 0.35 * tuft), sway = h*h * (0.057 + 0.16 * tuft);
      const blade = Math.max(strand(x+sway,z,f,m.shellFiber,0.52,0),
        strand(x+sway,z,f,m.shellFiber*1.37,1.93,41.3));
      const value = 0.77 + 0.19 * tuft + 0.12 * blade;
      const alpha = layer === 0 ? 0.48 : lerp(blade, coverage, 0.41);
      pixels[offset] = Math.round(255 * Math.min(1, value * (0.92 + 0.12*h)));
      pixels[offset+1] = Math.round(255 * Math.min(1, value));
      pixels[offset+2] = Math.round(255 * Math.min(1, value * (1 - 0.16*h)));
      pixels[offset+3] = Math.round(alpha * 255);
    }
  }
  // Reserve a full column, including mip padding, for the leaves and
  // the five-lobed flowers that recede beyond the modelled blooms.
  for (let j = 0; j < 1024; j++) for (let i = 0; i < 128; i++) {
    const x = (i-63.5) / 48, y = (j % 256 - 127.5) / 48;
    const slot = j >> 8;
    let alpha = slot === 0 ? 0.124 : 0.057;
    if (slot % 2 === 1) {
      const r = Math.hypot(x,y);
      const edge = 0.83 + 0.11*Math.cos(5*Math.atan2(y,x));
      alpha = (slot === 1 ? 0.55 : 0.32) * smooth(edge+0.25, edge-0.24, r);
    }
    pixels[(j*1024 + 896 + i)*4+3] = Math.round(alpha*255);
  }
  return pixels;
}

// The masses and the individual pieces are separate frequencies in
// render/tsl/wind.ts. Keep both so the drifts survive texture filtering.
export function fieldPigment(m) {
  const c = Math.cos(0.41), s = Math.sin(0.41);
  const length = Math.hypot(...m.windDir);
  const [dx, dz] = m.windDir.map(x => x / length);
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
    const along = x * dx + z * dz, across = -x * dz + z * dx;
    const warp = (noise(x / 31 + 4.2, z / 31 + 8.8) - 0.5) * 22;
    const tx = (across + warp) / 17 + 17.3, tz = along / 43 + 4.9;
    const knot = noise(x / 3.7 + 1.7, z / 3.7 + 6.1);
    const drift = smooth(...m.driftCut, noise(tx, tz) * 0.65 + noise(tx * 2.13 + 23.7, tz * 2.13 + 23.7) * 0.35
      + (knot - 0.5) * 0.12);
    const cut = lerp(...m.farBloomCut, drift);
    const piece = smooth(...m.farBloomBreak, 0.7 * noise((x + wx * 0.35) / p + 17.7, (z + wz * 0.35) / p + 39.2) +
      0.3 * noise(x / (p * 0.4) + 52.1, z / (p * 0.4) + 3.8));
    // The layers in Terrain.ts above the last physical grass blades.
    // Keep the two scales of combs in wind coordinates. Mip filtering
    // drops the thin one first as their projected width falls below 1px.
    const bend = (noise(x / 9 + 2.2, z / 9 + 5.1) - 0.5) * 6;
    const comb = 0.6 * noise((across + bend) * 2.9, along * 0.75)
      + 0.4 * noise(across * 0.9 + 31.7, along * 0.28 + 31.7) - 0.5;
    const combGain = 1 + Math.min(1, 2.2 * Math.abs(comb)) * (comb > 0 ? 0.12 : -0.1);
    const w = (noise(x / 5.3 + 8.8, z / 5.3 + 1.4) - 0.5) * 2.2;
    const grain = (noise((across + w) / 1.4 + 21.4, along / 4.6 + 6.3) - 0.5) * 0.55
      + noise((across + 2 * w) / 3.8 + 2.2, along / 11 + 31.9) - 0.5;
    const lean = (noise(x / 6.1 + 2.7, z / 6.1 + 9.9) - 0.5) * 3;
    const tips = smooth(0.42, 0.72, 0.6 * noise((across + lean) / 1.1 + 14.2, along / 2.6 + 3.8)
      + 0.4 * noise(across / 0.45 + 6.6, along / 1.2 + 21.3));
    const px = x + (noise(x / 4.7 + 3.3, z / 4.7 + 8.1) - 0.5) * 2.4;
    const pz = z + (noise(x / 4.7 + 9.4, z / 4.7 + 1.7) - 0.5) * 2.4;
    const group = smooth(...m.patchGroup, noise(x / m.patchGroupScale + 41.3, z / m.patchGroupScale + 17.7));
    const threshold = lerp(...m.patchCut, drift);
    const patch = group * smooth(threshold, threshold + 0.1, noise(px / 1.35 + 11.3, pz / 1.35 + 4.2) * 0.62
      + noise(px / 0.52 + 2.1, pz / 0.52 + 17.9) * 0.38);
    return [mass, smooth(cut, cut + 0.12, b) * piece, combGain * (1 + m.grainAmt * grain), tips, patch];
  };
  // Crossfade the last strip into the adjacent repeat. There is no
  // rectangular seam even at the highest mip visible from the bike.
  const mix = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));
  const row = (u, v) => {
    const a = sample(u, v);
    return u > 84 ? mix(a, sample(u - 96, v), smooth(84, 96, u)) : a;
  };
  return (u, v) => {
    const a = row(u, v);
    return v > 84 ? mix(a, row(u, v - 96), smooth(84, 96, v)) : a;
  };
}

// A matte overlay preserves the field's vertex palette and receives the
// moving sun. Store common attenuation in alpha, keeping the colour left
// over for seed heads and blade highlights. This also avoids the mirror
// streak that a smooth surface casts along the slope at grazing angles.
export function meadowSurface(pixels, stands, width) {
  const overlay = Buffer.alloc(pixels.length);
  const curve = Array.from({ length: 256 }, (_, i) => (i / 255) ** 1.31);
  const pigment = (v, base) => Math.round(base * v ** (1 / 2.2));
  for (let i = 0; i < pixels.length; i += 4) {
    const r = curve[pixels[i]], g = curve[pixels[i+1]], b = curve[pixels[i+2]];
    const common = Math.min(r, g, b);
    const scale = 1 / Math.max(1 - common, 1e-6);
    overlay[i] = pigment((r - common) * scale, 145);
    overlay[i+1] = pigment((g - common) * scale, 172);
    overlay[i+2] = pigment((b - common) * scale, 72);
    overlay[i+3] = Math.round(255 * (1 - common) * 0.91);
  }
  // Tangent normals follow the crowns of the same clumps as the blades.
  // Sample across the repeat, including at the two texture boundaries.
  const n = width / 2;
  const normal = Buffer.alloc(n * n * 4, 255);
  const crown = (x, z) => stands[n * n + (z & (n-1)) * n + (x & (n-1))];
  const slope = 0.22 / (255 * 2 * (96 / n));
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const a = (crown(x-1,z) - crown(x+1,z)) * slope;
    const b = (crown(x,z+1) - crown(x,z-1)) * slope;
    const k = 127 / Math.hypot(1, a, b), i = (z * n + x) * 4;
    normal[i] = Math.round(128 + k * a);
    normal[i+1] = Math.round(128 + k * b);
    normal[i+2] = Math.round(128 + k);
  }
  return { overlay, normal };
}
