import { createServer } from 'vite';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { zstdCompressSync, constants } from 'node:zlib';
import { root, output } from './compile.mjs';
import { canopy, fieldPigment, meadowSurface } from './meadow.mjs';

// Import exactly the TypeScript that Vite serves. No HTTP listener or browser.
export async function web(build, plugins = []) {
  const vite = await createServer({
    root, plugins, configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  try {
    return await build(id => vite.ssrLoadModule('/src/' + id + '.ts'));
  } finally {
    await vite.close();
  }
}

// Each child is a StringValue. This keeps the data out of script source and
// lets clients decode it directly in Studio, without HTTP or uploaded assets.
export function pack(name, bytes) {
  const dir = path.join(output, 'generated/Data', name);
  fs.mkdirSync(dir, { recursive: true });
  const compressed = zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: 10 } });
  const string = compressed.toString('base64');
  const count = Math.ceil(string.length / 160000);
  for (let i = 0; i < count; i++) {
    // A folder can arrive before its last child in a networked session.
    const header = i === 0 ? count + ':' : '';
    fs.writeFileSync(path.join(dir, (i + 1) + '.txt'), header + string.slice(i * 160000, (i + 1) * 160000));
  }
  for (const file of fs.readdirSync(dir)) {
    if (/^\d+\.txt$/.test(file) && parseInt(file, 10) > count) fs.unlinkSync(path.join(dir, file));
  }
  return compressed.length;
}

function terrain(name, course, hashes) {
  let total = 0;
  for (const channel of ['h', 'map', 'ceil']) {
    const src = course.hf[channel];
    // A byte-plane transpose makes the long runs in the high-order bytes
    // visible to zstd. Reassemble without a lossy change to any height.
    const bytes = Buffer.from(src.buffer, src.byteOffset, src.byteLength);
    hashes[name + channel] = createHash('sha256').update(bytes).digest('base64');
    // Height benefits from transposition by several MiB. The other
    // channels compress almost as well in memory order. Preserve that
    // order so the client copies two full fields in two buffer calls.
    if (channel !== 'h') {
      total += pack(name + channel, bytes);
      continue;
    }
    const planes = Buffer.alloc(bytes.length);
    for (let k = 0; k < 4; k++) {
      for (let i = k, j = k * bytes.length / 4; i < bytes.length; i += 4) planes[j++] = bytes[i];
    }
    total += pack(name + channel, planes);
  }
  console.log(name, course.hf.nx, '×', course.hf.nz, Math.round(total / 1024), 'KiB');
}

// Use the meadow's real sun-facing slopes and stand heights. Keep the
// light and height planes of mip 1, which is also the cloud-shadow source.
export async function sward(load) {
  const { data, width } = (await load('render/tsl/wind')).clumpTexture().image;
  const n = width / 2;
  const bytes = Buffer.alloc(n * n * 2);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    for (let ch = 0; ch < 2; ch++) {
      const a = (j * 2 * width + i * 2) * 4 + ch, b = a + width * 4;
      bytes[j * n + i + ch * n * n] = Math.round((data[a] + data[a+4] + data[b] + data[b+4]) / 4);
    }
  }
  pack('Stands', bytes);

  // The web shell shader lights closed stands with the sun-facing dome and
  // deepens their creases. Carry the full-resolution field onto distant
  // terrain so the slope stays textured past the last physical blades.
  const pixels = Buffer.alloc(data.length);
  const {mulberry32} = await load('core/rng');
  const rand = mulberry32(193);
  const { MEADOW } = await load('config/look');
  pack('Canopy', canopy(MEADOW));
  const pigment = fieldPigment(MEADOW);
  const sat = n => Math.min(255, Math.max(0, Math.round(n)));
  const sample = (x,z,k) => data[((z & (width-1))*width+(x & (width-1)))*4+k]/255;
  for (let j=0;j<width;j++) for (let i=0;i<width;i++) {
    const pixel=(j*width+i)*4;
    const sun = sample(i,j,0), height = sample(i,j,1), crease=sample(i,j,2);
    const stroke = (sample(i,j,3)+sample(i-1,j+1,3)+sample(i-2,j+2,3))/3;
    const [mass, heads, grain, tips, patch] = pigment(96 * (i+0.5)/width, 96 * (j+0.5)/width);
    const crown = (height-0.7)*82+(sun-0.5)*87-(1-crease)*36;
    const seed = Math.max(0,stroke-0.68)*260*rand();
    // Bake the contrast around the mean colour here. The terrain mesh
    // still supplies the underlying slope light and cool-to-hot palette.
    const v = (215 + crown + (rand()-0.5)*42) * Math.sqrt(grain);
    const petals = heads * MEADOW.farBloomAmt * (94+seed) + patch * MEADOW.patchAmt * 104;
    const glint = (tips - 0.35) * MEADOW.farStrokeAmt * 115;
    pixels[pixel] = sat(v*(1-mass*(1-MEADOW.farMassTint[0])) + seed + petals*1.55 + glint*1.3);
    pixels[pixel+1] = sat((v+4)*(1-mass*(1-MEADOW.farMassTint[1])) + seed*0.51 + petals + glint);
    pixels[pixel+2] = sat((v-7)*(1-mass*(1-MEADOW.farMassTint[2])) + seed*1.2 + petals*2.8 + glint*0.58);
    pixels[pixel+3] = 255;
  }
  const { overlay, normal } = meadowSurface(pixels, bytes, width);
  pack('SwardMatte', overlay);
  pack('SwardNormal', normal);
  pack('Sward', pixels);
}

export async function bake() {
  await web(async load => {
    await sward(load);
    const hashes = {};
    terrain('Descent', (await load('world/course/descent')).buildDescent(), hashes);
    terrain('Park', (await load('world/course/park')).buildPark(), hashes);
    // Read only by the Studio test runner. The place doesn't need a copy.
    fs.writeFileSync(path.join(output, 'fields.json'), JSON.stringify(hashes));
  });
}
