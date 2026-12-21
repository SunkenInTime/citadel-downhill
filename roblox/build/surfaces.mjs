import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { pack } from './data.mjs';

// glTF and Roblox both use OpenGL tangent normals. The colour texture
// on these particular models is a grain mask. The dye and occlusion are
// on the vertices, including underneath the cape and in the mortar.
const rider = {
  Rider_SuitWhite: { rough: 0.84, bump: 0.84, grain: 0.42 },
  Rider_Boots: { rough: 0.53, bump: 1.2, grain: 0.8 },
  Rider_Skin: { rough: 0.56 },
  Rider_Portrait: { rough: 0.57 },
  Rider_Twill: { rough: 0.8, bump: 1.2, grain: 0.65 },
  Rider_Hair: { rough: 0.44 },
  Rider_HairCap: { rough: 0.49 },
  Bike_TireGum: { rough: 0.68, bump: 1, grain: 0.7 },
  Bike_TireTread: { rough: 0.82, bump: 1, grain: 0.8 },
  Bike_DarkTrim: { rough: 0.41, metal: 0.26 },
  Bike_MetalAlloy: { rough: 0.26, metal: 0.88 },
  Bike_FrameCobalt: { rough: 0.3, metal: 0.24 },
};
const stone = { rough: 0.89, bump: 0.95, grain: 0.68 };
const trim = { rough: 0.56, bump: 0.8, grain: 0.41 };
const brass = { rough: 0.31, metal: 0.85 };
const plaster = { rough: 0.83 };
const clampByte = n => Math.max(0, Math.min(255, Math.round(n)));

async function resize(bytes, size) {
  return sharp(bytes).resize(size, size).removeAlpha().raw().toBuffer();
}

async function detail(id, p, style, size, wall) {
  const file = id + 'Detail';
  const rgb = await resize(p.pigment, size);
  const texels = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    // Alpha is the strength of the glaze over the base pigment.
    // An opaque colour map would replace the vertex shading entirely.
    const y = (rgb[3*i] * 0.2126 + rgb[3*i+1] * 0.7152 + rgb[3*i+2] * 0.0722) / 255;
    // StoneMaterial leans up and down its blue ramp with the relief
    // normal and the luminance of the block. Carry that contrast in
    // the same overlay without raising the skylight in mortar joints.
    const shadow = wall && style === stone ? 0.58 + (0.69 - y)*3.25 : 1 - y ** 2.2;
    const opacity = clampByte(255 * shadow * style.grain);
    texels[4*i+3] = opacity;
    if (wall) {
      // Leave the glaze tintable. Counter its opacity in linear light so
      // a dark vein retains its texture as the sky reflection brightens.
      const sky = clampByte(255 * (62 / Math.max(1, opacity)) ** (1 / 2.2));
      texels[4*i] = texels[4*i+1] = texels[4*i+2] = sky;
    }
  }
  pack(file, texels);
  return { id: file, size };
}

async function normal(id, p, gain, limit) {
  // The small basalt slab is a 320px source. Enlarging it adds no
  // surface detail and holds almost 2 MiB of the live mesh budget.
  const { width, height } = await sharp(p.normalMap).metadata();
  const size = Math.min(limit, Math.max(width, height));
  const file = id + 'Relief';
  const map = await resize(p.normalMap, size);
  const texels = Buffer.alloc(size * size * 4, 255);
  for (let i = 0; i < size * size; i++) {
    const x = (map[3*i] - 127.5) * gain, y = (map[3*i+1] - 127.5) * gain;
    const z = Math.max(1, map[3*i+2] - 127.5);
    const k = 127.5 / Math.hypot(x, y, z);
    texels[4*i] = clampByte(127.5 + x * k);
    texels[4*i+1] = clampByte(127.5 + y * k);
    texels[4*i+2] = clampByte(127.5 + z * k);
  }
  pack(file, texels);
  return { id: file, size };
}

// The last meadow flows into the limestone causeway. Sample the twelve
// stone faces in the fortress atlas, avoiding its mortar and trim rows.
// The shallow joints repeat over eight metres, aligned to the course.
export async function paving(p) {
  const face = await resize(p.pigment, 512), relief = await resize(p.normalMap, 512);
  const size = 256, matte = Buffer.alloc(size * size * 4), normal = Buffer.alloc(size * size * 4, 255);
  for (let y = 0; y < size; y++) {
    const row = y >> 5, v = (y & 31) + 0.5;
    for (let x = 0; x < size; x++) {
      const along = x + (row & 1) * 32, column = (along >> 6) & 3, u = (along & 63) + 0.5;
      const seed = row * 41 + column * 7, swatch = seed % 12;
      const sx = seed & 2 ? 1 : -1, sy = seed & 4 ? 1 : -1;
      const a = Math.floor((swatch % 4) * 128 + 64 + sx * (u - 32) * 1.88);
      const b = Math.floor((swatch >> 2) * 128 + 64 + (row % 3 - 1) * 25 + sy * (v - 16) * 1.88);
      const j = 3 * (a + 512 * b), k = 4 * (x + y * size);
      const bevelU = Math.max(0, 1 - Math.min(u, 64 - u) / 1.45);
      const bevelV = Math.max(0, 1 - Math.min(v, 32 - v) / 1.45);
      const wear = 1 - (face[j] + face[j+1] + face[j+2]) / 765;
      matte[k+3] = clampByte(255 * (0.033 + 0.102 * wear + 0.155 * Math.max(bevelU, bevelV)));
      const nx = sx * (relief[j] - 127.5) * 0.23 + Math.sign(u - 32) * bevelU * 32;
      const ny = sy * (relief[j+1] - 127.5) * 0.23 - Math.sign(v - 16) * bevelV * 32;
      const gain = 127.5 / Math.hypot(nx, ny, 127.5);
      normal[k] = clampByte(127.5 + nx * gain);
      normal[k+1] = clampByte(127.5 + ny * gain);
      normal[k+2] = clampByte(127.5 + 127.5 * gain);
    }
  }
  pack('PavingMatte', matte);
  pack('PavingNormal', normal);
}

// Share a single copy of both maps across repeated bays, trims and turrets.
// Use the source UVs even where they span several turns around a tyre.
export function surfaces() {
  const known = new Map();
  return async (name, p, texture) => {
    const bike = name === 'rider';
    const cliff = name.startsWith('cliff');
    const block = /^(wall|turret)/.test(name);
    if (!(bike || cliff || block)) return;
    if (cliff && p.material !== 'Cliff_Basalt') return;
    const style = bike ? rider[p.material] : p.material === 'Fortress_TrimLight' ? trim : stone;
    if (!style) throw Error('Missing surface for ' + p.material);
    const sig = createHash('sha1').update(p.material).update(p.normalMap ?? '').update(p.pigment ?? '')
      .update(texture?.id ?? '').digest('hex');
    if (known.has(sig)) return known.get(sig);
    const id = 'Finish' + known.size;
    const surface = { id, roughness: style.rough, metalness: style.metal };
    if (p.normalMap) {
      // Keep the basalt's UV bake as the base colour. Its green channel is
      // a mineral mask in the GLB and can't be used as limestone grain.
      surface.normal = await normal(id, p, style.bump, bike ? 256 : 768);
      if (p.pigment && !cliff) {
        surface.overlay = await detail(id, p, style, bike ? 256 : 512, block);
        if (block) surface.skyFill = true;
      }
    }
    known.set(sig, surface);
    return surface;
  };
}

// StoneMaterial uses the luminance of an albedo sample relative to the
// final mip. The source colours themselves come from config/look.
export async function grainMap(pigment, amount, min, max, width) {
  const image = sharp(pigment).removeAlpha();
  if (width) image.resize(width, width);
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
  const linear = Array.from({ length: 256 }, (_, i) =>
    i < 11 ? i / 3294.6 : ((i / 255 + 0.055) / 1.055) ** 2.4);
  const light = Float32Array.from({ length: info.width * info.height }, (_, i) =>
    0.2126 * linear[data[i * 3]] + 0.7152 * linear[data[i * 3 + 1]] + 0.0722 * linear[data[i * 3 + 2]]);
  const mean = Math.max(0.02, light.reduce((sum, value) => sum + value, 0) / light.length);
  for (let i = 0; i < light.length; i++)
    light[i] = Math.max(min, Math.min(max, 1 + (light[i] / mean - 1) * amount));
  return (u, v) => {
    const x = Math.floor((u - Math.floor(u)) * info.width);
    const y = Math.floor((v - Math.floor(v)) * info.height);
    return light[x + y * info.width];
  };
}

export function kitSurface(p, i, kit) {
  const gold = p.uv[i * 2] >= kit.goldU;
  return gold ? { id: 'Brass', roughness: brass.rough, metalness: brass.metal }
    : { id: 'Limestone', roughness: plaster.rough };
}
