import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { root } from './compile.mjs';
import { pack, web } from './data.mjs';

export async function ui() {
  // librsvg ignores SVG textLength. Give each lower wordmark letter its
  // explicit centre so the in-game tracking matches the browser.
  const original = fs.readFileSync(path.join(root, 'public/citadel.svg'), 'utf8');
  const svg = original.replace(/<text [^>]*>DOWNHILL<\/text>/, () =>
    [...'DOWNHILL'].map((ch, i) => '<text x="' + (135 + i * 35.7) +
      '" y="221" text-anchor="middle" font-family="Arial,sans-serif" font-size="24" font-weight="600">' +
      ch + '</text>').join(''));
  const logo = await sharp(Buffer.from(svg), { density: 144 })
    .resize(910, 392).ensureAlpha().raw().toBuffer();
  pack('Logo', logo);
  const icons = await web(async load => {
    const { palette } = await load('world/course/yard');
    const { icon } = await load('ui/yardIcons');
    const names = ['cube', 'map', 'edit', 'retry', 'close', 'lines', 'link', 'camera', ...palette];
    return names.map((name, i) => {
      const svg = icon(name).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" ')
        .replace('currentColor', '#ffffff');
      return { input: Buffer.from(svg), left: i % 8 * 64, top: Math.floor(i / 8) * 64 };
    });
  });
  const star = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">' +
    '<path fill="white" d="M32 1L38 27L57 32L38 37L32 63L26 37L7 32L26 27Z"/></svg>';
  icons.push({ input: Buffer.from(star), left: 448, top: 256 });
  const sheet = await sharp({ create: { width: 512, height: 320, channels: 4, background: '#00000000' } })
    .composite(icons).raw().toBuffer();
  pack('Icons', sheet);

  // The three overlapping gradients behind the logo in hud.css.
  const wash = Buffer.alloc(256 * 144 * 4);
  for (let j = 0; j < 144; j++) for (let i = 0; i < 256; i++) {
    const x = i/255, y = j/143, k = 4 * (j*256+i);
    const a = 0.39*Math.max(0,1-x/0.43);
    const b = 0.57*Math.max(0,1-Math.hypot((x-0.13)/0.4,(y-0.44)/0.62));
    const c = 0.44*Math.max(0,(y-0.84)/0.16);
    wash[k] = 7;
    wash[k+1] = 23;
    wash[k+2] = 65;
    wash[k+3] = Math.round(255*(1-(1-a)*(1-b)*(1-c)));
  }
  pack('Wash', wash);
}
