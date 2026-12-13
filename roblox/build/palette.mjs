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
  const paints = new Map();
  const paint = hex => {
    if (!paints.has(hex)) paints.set(hex, rgb(hex).map(v => v < 10.314 ? v / (12.92*255) : ((v/255+0.055)/1.055)**2.4));
    return paints.get(hex);
  };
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
    if (asset === 'city' || ['gate', 'aqueduct', 'ramp'].includes(asset)) {
      if (m === 'Meridian') return mix(rgb(look.REGALIA.amber), tint(rgb(look.REGALIA.gold), 1.43),
        smooth(-0.45, 0.58, light));
      const dome = m === 'Citadel_DomeCream', recess = m === 'Citadel_DarkRecess';
      const spire = asset === 'city' && Math.abs(x - c.spire.x) < c.spire.half &&
        Math.abs(z - c.spire.z) < c.spire.half && y > c.spire.from;
      // StoneMaterial's band edges and portal bounce, evaluated in model
      // space. Keep the blue fill separate from the moving aerial veil.
      const crease = dome ? 0 : smooth(...c.creaseAo, ao);
      const half = paint(dome ? c.domeHalf : c.limestoneHalf);
      const cream = tint(paint(dome ? c.domeLit : c.limestoneLit),
        dome ? c.domeLitGain : c.limestoneLitGain);
      const top = tint(mix(cream, half, crease * c.creaseLit), 1 - (1 - ao) * c.litAoStrength);
      const mid = tint(half, (1 + ao) * 0.5);
      let shadow = mix(paint(c.shadowCore), paint(c.shadowUp), clamp(ny) * c.shadowUpMix);
      shadow = mix(shadow, paint(c.recess), (1 - ao) * c.aoDeepen);
      if (dome) shadow = mix(shadow, [1, 1, 1], 0.08);
      shadow = tint(shadow, 1 - crease * c.creaseShade);
      if (spire) shadow = mix(shadow, half, 0.42);
      if (asset === 'city' && !dome && !recess) {
        const q = c.portal, dy = Math.max(0, y - q.spring), dx = x - q.x;
        const r = Math.hypot(dx, dy), inv = 1 / Math.max(1, r);
        const throat = smooth(q.z[0]-1, q.z[0]+1, z) * smooth(q.z[1]+1, q.z[1]-1, z) *
          smooth(q.inner-2, q.inner, r) * smooth(q.outer+2, q.outer, r) * smooth(q.base-1, q.base+2, y);
        const across = clamp((-dx * nx - dy * ny) * inv);
        const source = smooth(-0.15, 0.45, (dx * sun[0] + dy * sun[1]) * inv);
        shadow = mix(shadow, half, throat * across ** 0.7 * source * q.bounce);
      }
      const lit = spire || (light > 0.05 && (!unoccluded || unoccluded(p.position, k)));
      const colors = recess ? paint(c.recess) : lit ? mix(mix(shadow,mid,smooth(0.05,0.19,light)),
        top,smooth(0.33,0.47,light)) : shadow;
      return colors.map(linear);
    }
    const lit = light > 0.03 && (!unoccluded || unoccluded(p.position, k));
    const moss = m === 'Fortress_Moss';
    const trim = m === 'Fortress_TrimLight';
    const shade = moss ? rgb(0x143431) : trim ? rgb(0x5669a9) : rgb(0x253476);
    const skyColor = moss ? rgb(0x42772d) : trim ? rgb(0xa6b7e3) : rgb(0x7687c6);
    const fill = mix(shade, skyColor, clamp(0.2 + ny * 0.64 + ao * 0.37));
    const key = rgb(moss ? 0x98ab32 : trim ? 0xffebbb : 0xddcea9);
    return tint(lit ? mix(fill, key, smooth(0, 0.42, light)) : fill, 0.7 + ao * 0.34);
  };
}
