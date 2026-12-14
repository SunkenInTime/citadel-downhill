import { pack, web } from './data.mjs';

// The web crest is drawn in metres on the flat cut. Keep that metric as
// the collar narrows, then let the deformed surface carry the embroidery.
export async function damask() {
  const { weaveTextures, WEAVE: w, CLOTH, CAPE_CLOTH: cut, REGALIA } = await web(
    load => load('render/objects/CapeView'), [{
      name: 'citadel-damask', enforce: 'pre',
      transform(source, id) {
        if (id.endsWith('/objects/CapeView.ts'))
          return source + '\nexport { weaveTextures, WEAVE, CLOTH, CAPE_CLOTH, REGALIA };\n';
      },
    }]);
  const wool = weaveTextures();
  const n = 768, pad = 8;
  const texture = Buffer.alloc(n * n * 4);
  const normals = Buffer.alloc(texture.length, 255);
  const roughness = Buffer.alloc(texture.length, 255);
  const sat = t => Math.min(1, Math.max(0, t));
  const ink = (d, r) => sat(0.5 + (r - Math.abs(d)) * n / cut.length);
  const sample = x => Math.floor((x - Math.floor(x)) * 256);
  for (let j = 0; j < n; j++) {
    const v = sat((j + 0.5 - pad) / (n - 2 * pad));
    const width = cut.widthTop + (cut.widthBottom - cut.widthTop) * v ** cut.yoke;
    const length = v * cut.length;
    const y = Math.abs((v - 0.61) * cut.length);
    for (let i = 0; i < n; i++) {
      const u = sat((i + 0.5 - pad) / (n - 2 * pad));
      const a = (u - 0.5) * width, x = Math.abs(a);
      const side = width * 0.5 - x, hem = cut.length - length;
      const border = Math.min(side, hem);
      const radius = Math.hypot(x, y);
      const point = Math.min(x + 0.215 * y, y + 0.31 * x);
      const compass = Math.max(ink(point, 0.061) * sat((radius - 0.013) / 0.025), ink(radius - 0.155, 0.007));
      const braid = Math.max(ink(border - 0.035, 0.011), ink(border - 0.06, 0.0035));
      const gold = Math.max(compass, braid);
      const sideways = side < w.sideBand;
      const trim = sideways || hem < w.hemBand || length < w.collarBand;
      const along = sideways ? length : a;
      const stitch = ink(Math.min(border, length) - w.stitchInset, w.stitchHalf)
        * sat(0.72 + 0.9 * Math.cos(along * 2 * Math.PI / w.stitchPitch));
      const tx = a / w.tile, ty = length / w.tile;
      const set = trim ? wool.trim : wool.body;
      const data = set.tex.image.data;
      const t = (sample(sideways ? tx : ty) * 256 + sample(sideways ? ty : tx)) * 4;
      const h = data[t+2] / 255 - set.hMean, tone = data[t+3] / 255 - set.tMean;
      const warp = 0.5 * w.bump * (1 - 0.6 * gold);
      const dx = (data[t + (sideways ? 1 : 0)] - 127.5) / 127.5 * warp;
      const dy = -(data[t + (sideways ? 0 : 1)] - 127.5) / 127.5 * warp;
      const inv = 127.5 / Math.hypot(dx, dy, 1);
      const k = (n * j + i) * 4;
      normals[k] = Math.round(127.5 + inv * dx);
      normals[k+1] = Math.round(127.5 + inv * dy);
      normals[k+2] = Math.round(127.5 + inv);
      // A transparent body shows the current per-vertex fold colour.
      // Stitching and braid take a separate pigment and a narrower highlight.
      const pigment = gold > stitch ? REGALIA.gold : CLOTH.stitch;
      const thread = Math.max(gold * 0.89, stitch * 0.72);
      const dye = (trim ? 0.18 : 0.046) - h * 0.11 - tone * 0.31;
      const alpha = sat(thread + Math.max(0, dye) * (1 - thread));
      for (let k2 = 0; k2 < 3; k2++) {
        const shift = (2-k2) * 8;
        const base = (pigment >> shift) & 255;
        // Dye in the underside of the cord catches the warm fill, while
        // the roughness map supplies the much brighter crest highlight.
        const c = gold > stitch ? base * 0.38 + ((REGALIA.amber >> shift) & 255) * 0.62 : base;
        texture[k+k2] = Math.round(Math.min(255, c * (0.98 + tone * 0.17)) * Math.sqrt(thread / Math.max(0.001, alpha)));
        roughness[k+k2] = Math.round(255 * sat(0.91 - gold * 0.46 - h * 0.11));
      }
      texture[k+3] = Math.round(255 * alpha);
    }
  }
  pack('Twill', texture);
  pack('TwillRelief', normals);
  pack('TwillRoughness', roughness);
}
