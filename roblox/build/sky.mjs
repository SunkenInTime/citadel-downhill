import path from 'node:path';
import sharp from 'sharp';
import { root } from './compile.mjs';
import { pack, web } from './data.mjs';

// Split the same 192-degree panorama used by skyColor.ts into six editable
// images. Angular UVs trade the unused poles for detailed cloud edges.
export async function sky() {
  const { data, info } = await sharp(path.join(root, 'public/assets/cumulus.webp')).ensureAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  if (width !== 4608 || height !== 896) throw Error('Update the angular UVs for this panorama');
  const panels = 6, w = width / panels;
  // The renderer wraps textures. Sample neighbouring sky in the mip
  // gutters so distant ridges never get a line from the opposite edge.
  const margin = 12, stride = w + margin * 2;
  const [look, math] = await web(load => Promise.all([load('config/look'), load('core/math')]));
  const stops = look.SKY_STOPS;
  const channel = [0, 1, 2].map(k => math.monotoneCubic(
    stops.map(s => s[0]), stops.map(s => math.hexToRgb(s[1])[k])));
  const linear = Array.from({ length: 256 }, (_, i) => math.srgbToLinear(i / 255));
  const srgb = n => Math.min(255, Math.round(255 * (n <= 0.0031308 ? 12.92 * n : 1.055 * n ** (1 / 2.4) - 0.055)));
  for (let j = 0; j < panels; j++) {
    const pixels = Buffer.alloc(stride * (height + margin * 2) * 4);
    for (let row = -margin; row < height + margin; row++) {
      const y = Math.min(height - 1, Math.max(0, row));
      const sky = channel.map(f => math.srgbToLinear(f((height - y - 0.5) / 24)));
      for (let x = -margin; x < w + margin; x++) {
        const px = Math.min(width - 1, Math.max(0, j * w + x));
        const src = (y * width + px) * 4, dst = ((row + margin) * stride + x + margin) * 4;
        const angle = (px / 24 - 110) * Math.PI / 180;
        const alpha = data[src + 3] / 255 * math.smoothstep(0.055, 0.19, Math.abs(angle - 0.08));
        for (let k = 0; k < 3; k++)
          pixels[dst + k] = srgb(math.lerp(sky[k], linear[data[src + k]], alpha));
        pixels[dst + 3] = 255;
      }
    }
    pack('Cloud' + (j + 1), pixels);
  }
}
