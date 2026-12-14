// Bake the web materials' colour bands and occlusion into vertex pigment.
// Moving surfaces leave headroom for the native key light and reflection.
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
  const {FORTRESS_SHADE:Sh,FORTRESS_LIT:L,FORTRESS_SUN:S, FORTRESS_GEOM:G} = look;
  const courses = Sh.ramp.map(([t,hex]) => [t,paint(hex)]);
  const stoneAt = t => {
    for (let j=1;j<courses.length;j++) {
      const [u,q] = courses[j];
      if (t<=u) {
        const [v,p] = courses[j-1];
        return mix(p,q,(t-v)/(u-v));
      }
    }
    return courses.at(-1)[1];
  };
  // The chase view looks down over the back. Match the sky sample at
  // RiderMaterial's low clamp, between the 1.2 and 2.5 degree stops.
  const stops = look.SKY_STOPS;
  const hi = stops.findIndex(([angle]) => angle >= 2);
  const [a0, c0] = stops[hi-1], [a1, c1] = stops[hi];
  const skyShade = mix(paint(c0),paint(c1),(2-a0)/(a1-a0));
  const suitShade = mix(paint(r.suitShade),skyShade,r.suitShadeSkyMix);
  const turn = r.suitKeyTurn * Math.PI / 180;
  const suitX = sun[0] * Math.cos(turn) + sun[2] * Math.sin(turn);
  const suitZ = sun[2] * Math.cos(turn) - sun[0] * Math.sin(turn);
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
      const sails = look.REGALIA, blue = a[i * 4 + 2];
      const canvas = smooth(0.036, 0.21, blue - ao) * (1 - smooth(0.16, 0.44, ao));
      const pigment = mix([ao, a[i * 4 + 1], blue], p.dye.map(v => v * blue + ao * 0.37), canvas);
      // Tint the underside with the original skylight. The live normal
      // rotates with the ship, so leave the moving highlight to the sun.
      const wrap = smooth(-0.21, 0.55, light);
      const fill = mix(paint(sails.sailShade), paint(sails.sailSky), sky);
      const lit = mix(fill, tint(paint(sails.sailSun), 1.24), wrap);
      const silk = pigment.map((v, j) => linear(v * lit[j]) * (1.19 - wrap * 0.24));
      return mix(silk, rgb(0xa6c6f4), 0.08);
    }
    if (asset === 'rider') {
      const [shade, lit] = rider[m];
      if (m === 'Rider_Hair' && p.tangent) {
        const t = a[i*4+1], id = a[i*4+2];
        const strand = mix(paint(r.hairRoot), paint(r.hairTip), t**0.85);
        return tint(strand, (0.58 + 0.42*sky) * (0.92 + id * 0.16) * (0.78 + 0.22*ao)).map(linear);
      }
      if (m === 'Rider_HairCap') return mix(rgb(r.hairShade), rgb(r.hairRoot), 1-sky);
      if (m === 'Rider_Hair') return mix(rgb(r.hairRoot), rgb(r.hairLit), 0.45);
      if (m === 'Rider_Skin') return tint(mix(rgb(shade),rgb(lit),0.58+0.22*sky),0.73+0.25*ao);
      if (m === 'Bike_MetalAlloy') return tint(rgb(lit),0.66+0.34*ao);
      if (m === 'Rider_SuitWhite') {
        // RiderMaterial's turned key, fold occlusion and three-value paint.
        // Preserve the broad lilac band across the trousers at chase distance.
        const key = nx * suitX + ny * sun[1] + nz * suitZ;
        const fold = smooth(...r.suitFoldAo,ao);
        const D = clamp((key+0.02)/1.02)**2.2 * smooth(-0.25,0.08,key)
          * (1-fold*r.suitFoldDepth) * r.suitUnderCape;
        const [a,b,c] = r.suitHalfBand;
        const half = paint(r.suitHalf);
        let base = mix(suitShade,paint(r.suitFold),fold*0.75+clamp(-ny)*0.3);
        base = mix(base,half,clamp(ny)*0.3*(1-fold));
        const full = paint(lit).map((v,j) => v*paint(look.SUN_COLOR)[j]);
        const tone = mix(base,mix(half,full,smooth(b,c,D)),smooth(a,b,D));
        const facing = clamp(0.34*ny+0.94*nz);
        const cloth = mix(tone,half,(1-facing)**3.2*0.35*(1-D));
        // The moving normal map supplies the last highlight. Reserving
        // it here keeps the knit visible on the sleeve in direct sun.
        return tint(cloth, 1.06-0.44*smooth(0.12,0.68,key)).map(linear);
      }
      return tint(mix(rgb(shade), rgb(lit), 0.53+0.34*sky), 0.71 + ao * 0.25);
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
    if (asset.startsWith('gate') || asset === 'aqueduct' || asset === 'ramp') {
      // makeCitadelKit uses the UV swatch and a separate AO window. The
      // creases on these small pieces bake much darker than the citadel.
      const K = look.CITADEL_KIT, S = look.SHADOW, key = look.SKY_KEY;
      const u = p.uv?.[i * 2] ?? 0;
      const tilt = Math.min(Math.sqrt(clamp(1-light*light)) / Math.max(light, 0.22), 3.2);
      const along = tilt * S.penumbra * 0.85, normal = S.normalBias * 1.5;
      const sample = [x + nx*normal + sun[0]*along, y + ny*normal + sun[1]*along, z + nz*normal + sun[2]*along];
      const vis = light > 0.05 && unoccluded ? unoccluded(sample, 0, S.penumbra) : 0;
      const a = smooth(0.33, 0.47, light) * vis, b = Math.max(0, smooth(0.05, 0.19, light) * vis - a);
      const open = smooth(...K.ao, ao);
      if (u >= K.goldU) return tint(mix(paint(K.goldShade), paint(K.gold), vis),
        (0.55 + 0.45*open) * (0.94 + 0.5*clamp(ny))).map(linear);
      const dome = u >= K.domeU[0] && u <= K.domeU[1];
      const half = paint(dome ? c.domeHalf : c.limestoneHalf);
      const full = tint(paint(dome ? c.domeLit : c.limestoneLit), dome ? c.domeLitGain : c.limestoneLitGain);
      const cream = mix(full, half, (1-open) * K.creaseLit);
      const valley = (nx*key[0] + ny*key[1] + nz*key[2]) * 0.5 + 0.5;
      let fill = mix(paint(K.shadeDeep), paint(K.shade), valley*valley*0.68 + sky*0.32);
      fill = mix(fill, paint(c.shadowUp), clamp(ny) * c.shadowUpMix);
      fill = mix(fill, mix(paint(K.cavity), paint(K.recess), smooth(0, 0.45, open)), (1-open)*c.aoDeepen);
      fill = mix(fill, half, K.bounce * open * (1 - Math.abs(ny)*0.6));
      fill = mix(fill, paint(K.meadowBounce), smooth(0.25, 0.9, -ny) * open * K.meadowMix);
      const foot = asset === 'aqueduct' ? 1 : 1 - K.contact * Math.exp(-Math.max(0, y)/K.contactH);
      // Reserve the direct specular highlight for the live sun. On the
      // shaded faces restore the skylight lost to the native diffuse pass.
      return fill.map((v, j) => linear(foot * (cream[j]*a*0.86 + half[j]*(0.74 + 0.38*open)*b
        + v*(1-a-b)*[1.12, 1.23, 1.26][j])));
    }
    if (asset === 'meridian') return mix(paint(look.REGALIA.amber), tint(paint(look.REGALIA.gold), 2.2),
      smooth(-0.45, 0.58, light)).map(linear);
    if (asset === 'city') {
      const dome = m === 'Citadel_DomeCream', recess = m === 'Citadel_DarkRecess';
      const spire = Math.abs(x - c.spire.x) < c.spire.half &&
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
      if (!dome && !recess) {
        const q = c.portal, dy = Math.max(0, y - q.spring), dx = x - q.x;
        const r = Math.hypot(dx, dy), inv = 1 / Math.max(1, r);
        const throat = smooth(q.z[0]-1, q.z[0]+1, z) * smooth(q.z[1]+1, q.z[1]-1, z) *
          smooth(q.inner-2, q.inner, r) * smooth(q.outer+2, q.outer, r) * smooth(q.base-1, q.base+2, y);
        const across = clamp((-dx * nx - dy * ny) * inv);
        const source = smooth(-0.15, 0.45, (dx * sun[0] + dy * sun[1]) * inv);
        shadow = mix(shadow, half, throat * across ** 0.7 * source * q.bounce);
      }
      if (recess) return paint(c.recess).map(linear);
      // Match the fitted SunMap texel offset and the soft shadow filter.
      // A single depth comparison at each vertex loses the light on the
      // thin upright flutes that frame the arch.
      const normal = unoccluded.texel * 1.3;
      const penumbra = Math.max(unoccluded.texel * 1.25, look.SHADOW.citadelPenumbra / look.CITADEL_PLACEMENT.scale);
      const slope = Math.min(Math.sqrt(clamp(1-light*light))/Math.max(light,0.22),3.2) * penumbra * 0.85;
      const sample = [x+nx*normal+sun[0]*slope,y+ny*normal+sun[1]*slope,z+nz*normal+sun[2]*slope];
      const vis = spire ? 1 : light>0.05 ? unoccluded(sample,0,penumbra) : 0;
      const lit = mix(mix(shadow,mid,smooth(0.05,0.19,light)),top,smooth(0.33,0.47,light));
      return mix(shadow,lit,vis).map(linear);
    }
    if (p.blocks) {
      // FortressStone, at the scale of individual dressed blocks. The extra
      // bay upstream shadows the wall's end and the foot of each drum.
      const trim = m === 'Fortress_TrimLight';
      const bid = p.blocks[i];
      const g = a[4*i+1], face = smooth(0.3,0.7,g);
      const valley = 0.5+0.5*(nx*look.SKY_KEY[0]+ny*look.SKY_KEY[1]+nz*look.SKY_KEY[2]);
      const elevation = valley*valley*0.68+sky*0.32;
      const open = smooth(Sh.aoBlack,Sh.aoOpen,ao);
      const exposure = (elevation-Sh.skyAt[0])/(Sh.skyAt[1]-Sh.skyAt[0])
        +(bid-0.5)*Sh.block+(clamp(y/G.walkwayH)-0.5)*Sh.height+(trim?Sh.trim:0);
      let shade = stoneAt(clamp(exposure)*1.08);
      const crevice = mix(paint(Sh.crevice[0]),paint(Sh.crevice[1]),elevation*1.2);
      // Corners of a bevel are darker than the middle of its original
      // face. Keep some of that face colour when the fan is simplified.
      shade = mix(crevice,tint(shade,0.45+0.55*open),face*(0.31+0.69*smooth(0,0.35,open)));
      shade = tint(shade,1-(1-Sh.underside)*smooth(0.12,0.55,-ny));
      const contact = Math.exp(-Math.max(0,y)/Sh.contactH);
      shade = mix(shade,paint(Sh.contact),contact*contact*Sh.contactMix);
      // A freestanding cairn or parapet has no rampart behind it.
      // The wide-map normal offset would jump across its mortar gaps.
      const small = asset === 'parapet' || asset === 'cairn';
      const shoulder = small ? 1 : smooth(G.walkwayH-0.6,G.walkwayH+0.4,y);
      const bias = small ? 0.003 : 0.09;
      const sample = [x+bias*nx,y+bias*ny,z+bias*nz];
      const vis = light > -0.2 ? unoccluded(sample,0,small ? 0.006 : look.SHADOW.penumbra) : 0;
      const direct = shoulder*vis*smooth(...S.roll,(light+S.wrap)/(1+S.wrap));
      const warm = trim ? paint(L.trim) : mix(paint(L.stone[0]),paint(L.stone[1]),bid);
      const lit = tint(mix(paint(L.mortar),warm,face),0.34+0.66*smooth(0.04,0.29,ao));
      const air = mix(paint(0x9baaea),paint(0xbec6fd),sky);
      // The ramp and blue air are radiance in the web shader. Compensate
      // only the indirect band for the lighting pass on our masonry.
      const bounce = trim ? [1.62, 2.03, 2.23] : [1.24, 1.57, 1.72];
      const pigment = mix(mix(shade.map((v,j) => v*bounce[j]), lit, direct),air,0.026*(1-direct));
      return (small ? tint(pigment,(0.92+0.08*bid)*(1-0.36*Math.exp(-y/0.13))) : pigment).map(linear);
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
