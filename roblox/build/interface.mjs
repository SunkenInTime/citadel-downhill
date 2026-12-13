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
  await controller();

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

// Use the original per-control CC0 paths. Crop the moving parts into a single
// atlas so pressure and stick travel only change UI rectangles at ride time.
async function controller() {
  const { XBOX_PARTS: parts, XBOX_REGIONS: regions, XBOX_VIEWBOX: box } =
    await web(load => load('ui/xboxSeriesDiagram'));
  const [,, width, height] = box;
  const gold = '#ffd98a', ink = '#101f4d';
  const paths = (key, pressed = false) => {
    const { s, f } = parts[key];
    const band = pressed && regions[key];
    const color = band ? gold : pressed ? ink : 'white';
    const prefix = band ? `<path d="${band}" fill="${gold}" opacity=".55"/>` : '';
    return prefix + s.map(([[w, cap, join], d], i) => {
      const ring = pressed && !band && i === 0;
      return `<path d="${d}" stroke-width="${(w * 1.6).toFixed(2)}" stroke-linecap="${cap}" stroke-linejoin="${join}" fill="${ring ? gold : 'none'}" stroke="${ring ? gold : color}"/>`;
    }).join('') + (f ? `<path d="${f}" fill="${color}"/>` : '');
  };
  const sprite = async (svg) => sharp(Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box.join(' ')}" width="${width}" height="${height}">${svg}</svg>`
  )).ensureAlpha().raw().toBuffer();
  const buttons = ['view','menu','share','dUp','dDown','dLeft','dRight','a','b','x','y','lb','rb'];
  const body = ['body','guide','dpadRing','lt','rt',...buttons].map(k => paths(k)).join('');
  const pixels = Buffer.alloc(width * 768 * 4);
  (await sprite(body)).copy(pixels);
  const rects = { body: [0, 0, width, height, 0, 0] };
  let left = 1, top = height + 2, row = 0;
  for (const key of [...buttons, 'lt','rt','ls','rs']) {
    const src = await sprite(key === 'lt' || key === 'rt'
      ? `<path fill="#e4dfff" d="${regions[key]}"/>` : paths(key, buttons.includes(key)));
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (!src[(y * width + x) * 4 + 3]) continue;
      x0 = Math.min(x, x0); y0 = Math.min(y, y0);
      x1 = Math.max(x + 1, x1); y1 = Math.max(y + 1, y1);
    }
    const w = x1 - x0, h = y1 - y0;
    if (left + w >= width) { top += row + 2; row = 0; left = 1; }
    if (w <= 0 || h <= 0 || top + h >= 768) throw Error('Cannot pack controller part ' + key);
    rects[key] = [left, top, w, h, x0, y0];
    for (let y = 0; y < h; y++) {
      const a = (x0 + (y0 + y) * width) * 4;
      src.copy(pixels, (left + (top + y) * width) * 4, a, a + w * 4);
    }
    left += w + 2;
    row = Math.max(h, row);
  }
  pack('Controller', pixels);
  pack('PadRects', Buffer.from(JSON.stringify(rects)));
}
