// Fixed lighting in sRGB, baked into the source normals. Neutral light in the
// place keeps these pigments independent of the player's shadow resolution.
const rgb = hex => [hex >> 16, (hex >> 8) & 255, hex & 255];
const clamp = n => Math.min(1, Math.max(0, n));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * clamp(t));
const tint = (a, f) => a.map(v => v * f);
const smooth = (lo, hi, x) => {
  const t = clamp((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
};
const linear = c => (c < 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;

export function shader(asset, look, sun, unoccluded) {
  const { RIDER: r, CITADEL: c } = look;
  const rider = {
    Rider_Boots: [r.bootShade, r.bootLit], Rider_Skin: [r.skinShade, r.skinLit],
    Rider_SuitWhite: [r.suitShade, r.suitLit], Rider_Hair: [r.hairLit, r.hairTip],
    Rider_HairCap: [r.hairShade, r.hairLit], Bike_TireGum: [r.tireGumShade, r.tireGumLit],
    Bike_TireTread: [r.trimShade, r.tread], Bike_DarkTrim: [r.trimShade, r.trim],
    Bike_MetalAlloy: [r.metalShade, r.metalLit], Bike_FrameCobalt: [r.frameShade, r.frame],
  };
  return (p, i) => {
    const m = p.material, a = p.colors, k = 3 * i;
    const x = p.position[k], y = p.position[k + 1], z = p.position[k + 2];
    const nx = p.normals[k], ny = p.normals[k + 1], nz = p.normals[k + 2];
    const light = nx * sun[0] + ny * sun[1] + nz * sun[2];
    const ao = a ? a[4 * i] : 1, sky = ny * 0.5 + 0.5;
    if (asset.startsWith('ship')) {
      const blue = a[i*4+2];
      const canvas = smooth(0.036,0.21,blue-ao)*(1-smooth(0.16,0.44,ao));
      const pigment = mix([ao,a[i*4+1],blue],p.dye.map(v=>v*blue+ao*0.37),canvas).map(linear);
      const amount = smooth(-0.2, 0.6, light);
      const lit = mix([0.42, 0.52, 0.84], [1.13, 1.08, 1.03], amount);
      return mix(pigment.map((v, j) => v * lit[j]), rgb(0x9bb6ed), 0.09);
    }
    if (asset === 'rider') {
      const [shade, lit] = rider[m];
      if (m.includes('Hair')) {
        const f = 0.3 * sky + 0.4 * smooth(-0.3, 0.6, light) + 0.45 * (a[i * 4 + 1] || 0);
        return mix(rgb(shade), rgb(lit), f);
      }
      const key = m === 'Rider_SuitWhite' ? light - 0.26 * nz - (1 - ao) * 0.95 : light;
      return tint(mix(rgb(shade), rgb(lit), smooth(-0.04, 0.36, key)), 0.8 + ao * 0.24);
    }
    if (asset.startsWith('pine')) {
      const peak = smooth(0.5, 18, y);
      return tint(mix(rgb(0x112f36), rgb(0x507123), smooth(-0.4, 0.75, light)),
        (0.65 + peak * 0.58) * (0.58 + ao * 0.5));
    }
    if (asset === 'alpine') {
      const snow = smooth(280, 410, y + ny * 46 + Math.cos(z * 0.022) * 28);
      const rock = mix(rgb(0x627bd7), rgb(0xa0b4f4), smooth(-0.08, 0.56, light));
      return mix(mix(rock, rgb(0xf6f5ff), snow), rgb(0xd4cefd), 0.21 + 0.64 * Math.exp(-y / 190));
    }
    if (asset.startsWith('cliff')) {
      const sunK = smooth(-0.11, 0.62, light);
      const granite = mix(rgb(0x39499f), rgb(0x97b2e1), clamp(0.7 * ao + 0.46 * ny));
      const moss = smooth(0.48, 0.86, ny) * smooth(145, 12, y);
      return mix(mix(granite, rgb(0xebdcbd), sunK * 0.9), rgb(0x587444), moss);
    }
    const lit = light > 0.03 && (!unoccluded || unoccluded(p.position, k));
    if (asset === 'city' || ['gate', 'aqueduct', 'ramp'].includes(asset)) {
      if (m === 'Meridian') return mix(rgb(0xeb912b), rgb(0xfffcac), 0.65 + 0.5 * light);
      const dome = m === 'Citadel_DomeCream', recess = m === 'Citadel_DarkRecess';
      const crease = smooth(0.82, 0.32, ao);
      const half = rgb(dome ? c.domeHalf : c.limestoneHalf);
      let shadow = mix(rgb(c.shadowCore), rgb(c.shadowUp), clamp(0.11 + ny * 0.48));
      shadow = tint(shadow, 0.8 + 0.2 * ao);
      if (asset === 'city') {
        const q = c.portal;
        const radius = Math.hypot(x - q.x, Math.max(0, y - q.spring));
        const throat = radius >= q.inner - 2 && radius <= q.outer + 2 &&
          y > q.base - 1 && z >= q.z[0] - 1 && z <= q.z[1] + 1;
        if (throat) {
          const across = radius ? ((q.x - x) * nx - Math.max(0, y - q.spring) * ny) / radius : 0;
          shadow = mix(shadow, half, Math.pow(clamp(across), 0.7) * q.bounce);
        }
        if (Math.abs(x - c.spire.x) < c.spire.half && Math.abs(z - c.spire.z) < 16 && y > c.spire.from)
          shadow = mix(shadow, half, 0.44);
      }
      const cream = mix(rgb(dome ? c.domeLit : c.limestoneLit), half, 0.31 * crease);
      const key = mix(half, cream, smooth(0.02, 0.29, light));
      let color = recess ? rgb(c.recess) : lit ? key : shadow;
      if (asset === 'city') {
        color = mix(color, rgb(0x7585ec), lit ? 0.015 : 0.16);
        color = mix(color, rgb(c.mist), 0.92 * Math.exp(-Math.max(0, y - 6) / 53));
      }
      return color;
    }
    const moss = m === 'Fortress_Moss';
    const trim = m === 'Fortress_TrimLight';
    const shade = moss ? rgb(0x143431) : trim ? rgb(0x5669a9) : rgb(0x253476);
    const skyColor = moss ? rgb(0x42772d) : trim ? rgb(0xa6b7e3) : rgb(0x7687c6);
    const fill = mix(shade, skyColor, clamp(0.2 + ny * 0.64 + ao * 0.37));
    const key = rgb(moss ? 0x98ab32 : trim ? 0xffebbb : 0xddcea9);
    return tint(lit ? mix(fill, key, smooth(0, 0.42, light)) : fill, 0.7 + ao * 0.34);
  };
}
