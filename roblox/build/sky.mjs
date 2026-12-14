import path from 'node:path';
import sharp from 'sharp';
import { root } from './compile.mjs';
import { pack, web } from './data.mjs';

// Roblox names the faces looking *into* the cube. In the riding camera,
// -Z is Front and +X is Left. The poles have their own quarter turn.
const faces = {
  Front: (u, v) => [u, v, -1],
  Left: (u, v) => [1, v, u],
  Back: (u, v) => [-u, v, 1],
  Right: (u, v) => [-1, v, -u],
  Up: (u, v) => [v, 1, -u],
  Down: (u, v) => [-v, -1, -u],
};

const deg = 180 / Math.PI;
const srgb = x => Math.min(255, Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)));

// Reproject the web sky shader into a true environment for the lighting
// engine. This preserves the horizon around the full turn, including the
// part reflected in a wheel or a polished capstone, with no lit sky mesh.
export async function sky() {
  const { data, info: { width, height } } = await sharp(path.join(root, 'public/assets/cumulus.webp'))
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (width !== 4608 || height !== 896) throw Error('Update the angular UVs for this panorama');
  const [{ SKY_STOPS, SKY }, math] = await web(load => Promise.all([load('config/look'), load('core/math')]));
  const { lerp, smoothstep, hexToRgb, monotoneCubic, srgbToLinear } = math;
  const ch = [0, 1, 2].map(k => monotoneCubic(
    SKY_STOPS.map(s => s[0]), SKY_STOPS.map(s => hexToRgb(s[1])[k])));
  const colors = Array.from({ length: 9001 }, (_, i) => ch.map(f => srgbToLinear(f(i / 100))));
  const floor = hexToRgb(SKY.valleyFloor).map(srgbToLinear);
  const meadow = hexToRgb(SKY.farMeadow).map((v, k) => lerp(srgbToLinear(v), colors[50][k], 0.14));
  const linear = Array.from({ length: 256 }, (_, i) => srgbToLinear(i / 255));

  function sample(az, e, out, dst) {
    // At the middle of the run the camera sits about 150 m above the basin.
    // The terrain hides this edge except on long views over the outside bank.
    const foot = SKY.floorFoot - 0.006 * 150;
    if (e < foot) {
      // Keep the horizon continuous outside the ridge line, including
      // the wide opening pan and the far edge of an Endless turn.
      const haze = smoothstep(0, 3.2, foot - e);
      const blend = smoothstep(3.2, 7, foot - e);
      for (let k = 0; k < 3; k++) {
        out[dst + k] = srgb(lerp(colors[0][k], lerp(meadow[k], floor[k], blend), haze));
      }
      return;
    }
    const base = colors[Math.max(0, Math.round(e * 100))];
    const x = (az + 110) * 24 - 0.5, y = height - 0.5 - e * 24;
    if (x < 0 || y < 0 || x >= width - 1 || y >= height - 1) {
      for (let k = 0; k < 3; k++) out[dst + k] = srgb(base[k]);
      return;
    }
    const a = Math.floor(x), b = Math.floor(y);
    const f = x - a, g = y - b;
    const lo = (b * width + a) * 4, hi = lo + width * 4;
    const clear = smoothstep(0.055, 0.19, Math.abs(az / deg - 0.08));
    const alpha = clear * lerp(lerp(data[lo + 3], data[lo + 7], f), lerp(data[hi + 3], data[hi + 7], f), g) / 255;
    for (let k = 0; k < 3; k++) {
      const cloud = lerp(lerp(linear[data[lo + k]], linear[data[lo + 4 + k]], f),
        lerp(linear[data[hi + k]], linear[data[hi + 4 + k]], f), g);
      out[dst + k] = srgb(lerp(base[k], cloud, alpha));
    }
  }

  for (const [name, dir] of Object.entries(faces)) {
    for (const yard of [false, true]) {
      const size = yard ? 128 : 1024;
      const pixels = Buffer.alloc(size * size * 4, 255);
      for (let j = 0; j < size; j++) {
        const v = 1 - (2 * j + 1) / size;
        for (let i = 0; i < size; i++) {
          const [x, y, z] = dir((2 * i + 1) / size - 1, v);
          const elevation = deg * Math.atan2(y, Math.hypot(x, z));
          const dst = (j * size + i) * 4;
          if (yard) {
            const t = Math.min(1, Math.max(0, elevation / 22));
            pixels[dst] = Math.round(lerp(221, 112, t));
            pixels[dst + 1] = Math.round(lerp(234, 153, t));
            pixels[dst + 2] = Math.round(lerp(251, 213, t));
          } else sample(deg * Math.atan2(x, -z), elevation, pixels, dst);
        }
      }
      pack((yard ? 'YardSky' : 'ValleySky') + name, pixels);
    }
  }
}
