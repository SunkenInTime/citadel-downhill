// Studio has no user fragment shaders. Rasterise Mountains.ts and the rocky
// face of StoneMaterial.ts in the GLB's own UV space. These are surface
// textures on the 3D source meshes, so the camera can still go anywhere.
import sharp from 'sharp';
import { pack } from './data.mjs';

const sat = t => Math.min(1, Math.max(0, t));
const lerp = (a,b,t) => a+(b-a)*t;
const fract = x => x - Math.floor(x);
const smooth = (a,b,x) => {
  const t = sat((x-a)/(b-a));
  return t*t*(3-2*t);
};
// Keep the dot product in WGSL's float32 domain. At the far end of a
// massif a double-precision sine hash gives a different set of peaks.
const f32 = Math.fround;
const hash = (x,y) => {
  const p=f32(f32(x*f32(127.1))+f32(y*f32(311.7)));
  return fract(f32(f32(Math.sin(p))*f32(43758.5453123)));
};
function noise(x,y) {
  const i=Math.floor(x), j=Math.floor(y);
  const u=smooth(0,1,x-i), v=smooth(0,1,y-j);
  return lerp(lerp(hash(i,j),hash(i+1,j),u),lerp(hash(i,j+1),hash(i+1,j+1),u),v);
}
const unit = (x,y,z) => {
  const l = Math.hypot(x,y,z)||1;
  return [x/l,y/l,z/l];
};
const mix = (a,b,t) => [lerp(a[0],b[0],t), lerp(a[1],b[1],t), lerp(a[2],b[2],t)];
const tint = (a,k) => [a[0]*k,a[1]*k,a[2]*k];
const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const rgb = new Map();
const toLinear = Array.from({length:256}, (_,i)=>i<11 ? i/3294.6 : ((i/255+0.055)/1.055)**2.4);
function col(c) {
  let x=rgb.get(c);
  if (!x) {
    x = [toLinear[c>>16], toLinear[(c>>8)&255], toLinear[c&255]];
    rgb.set(c,x);
  }
  return x;
}
function byte(n) {
  return Math.round(255*sat(n<0.0031308 ? n*12.92 : 1.055*n**(1/2.4)-0.055));
}

// HangingValley draws pigment on the cut face, and uses the water's
// flight-time coordinate to carry two scales of streaks down the falls.
// Put both noise fields in shared tiles. Studio only animates UV offsets.
export function hangingGardens(L) {
  const span = 32, size = 256;
  const grain = Buffer.alloc(size*size*4, 255);
  const sheet = Buffer.alloc(size*size*8);
  const streak = (x,y,period) => lerp(noise(x,y),noise(x,y-period),smooth(period-1,period,y));
  for (let j=0;j<size;j++) {
    for (let i=0;i<size;i++) {
      const x=i*span/size,y=j*span/size;
      const stroke=noise(x*1.25,y*.24)*.63+noise(x*2,y*2)*.32+.56;
      const value=byte(stroke/1.32);
      const a=(j*size+i)*4;
      grain[a]=grain[a+1]=grain[a+2]=value;
      grain[a+3]=74;
      const u=(i+.5)/size*2-1,v=(j+.5)/size;
      const veil=streak(u*5,v*7,7);
      const white=smooth(.21,.85,veil*.64+streak(u*19,v*13,13)*.48);
      const edge=1-smooth(.58,1,Math.abs(u));
      const radius=Math.hypot(u,v*2-1)+(veil-.5)*.3;
      const c=mix(col(L.water),col(L.foam),white);
      const p=(j*size*2+i)*4, mist=p+size*4;
      for (let k=0;k<3;k++) sheet[p+k]=sheet[mist+k]=byte(c[k]*1.18);
      sheet[p+3]=Math.round(255*edge*(white*.52+.45));
      sheet[mist+3]=Math.round(255*(1-smooth(.02,.85,radius))*(white*.15+.25));
      // Reserve four otherwise transparent rows for the fixed foaming lip.
      if (j<4) {
        sheet[mist]=240;sheet[mist+1]=253;sheet[mist+2]=255;
        sheet[mist+3]=Math.round(255*edge);
      }
    }
  }
  pack('ShelfGrain',grain);
  pack('WaterSheet',sheet);
}

// Derivatives across a displaced triangle in its atlas. Taking these in
// texture space lets the same surface-gradient code light mirrored ridges
// and the rock facing the valley, even on the far side of a UV seam.
const cross = ([x,y,z],[a,b,c]) => [y*c-z*b,z*a-x*c,x*b-y*a];
function facet(range, position, a, b, c, bx, by, cx, cy, det) {
  const { position: world, heights } = range;
  const frame = (source, vertical, scale) => {
    const at = (i,k) => scale * (vertical && k === 1 ? vertical[i] : source[3*i+k]);
    const edge = i => [0,1,2].map(k => at(i,k) - at(a,k));
    const u = edge(b), v = edge(c);
    return [u.map((q,k) => (q*cy - v[k]*by)/det), v.map((q,k) => (q*bx - u[k]*cx)/det)];
  };
  const [du,dv] = frame(world, null, 10);
  const [su,sv] = frame(position, heights, 1);
  const n = unit(...cross(du,dv));
  const ray = [-world[3*a]*10, 220-world[3*a+1]*10, -1100-world[3*a+2]*10];
  const dist = Math.hypot(...ray);
  const sign = dot(n,ray) < 0 ? -1 : 1;
  return { du, dv, su, sv, sign, outward:tint(n,sign), dist };
}

function paintFaces(g,size,albedo,normalMap,relief,shade,displaced) {
  const bytes=Buffer.alloc(size*size*4);
  const {indices,uv,position,normals,tangent,colors}=g;
  for (let f=0; f<indices.length; f+=3) {
    const a=indices[f], b=indices[f+1], c=indices[f+2];
    const x=uv[a*2]*size-0.5, y=uv[a*2+1]*size-0.5;
    const bx=uv[b*2]*size-0.5-x, by=uv[b*2+1]*size-0.5-y;
    const cx=uv[c*2]*size-0.5-x, cy=uv[c*2+1]*size-0.5-y;
    const det=bx*cy-by*cx;
    if (Math.abs(det)<0.0001) continue;
    const face=displaced && facet(displaced,position,a,b,c,bx,by,cx,cy,det);
    const xmin=Math.max(0,Math.ceil(x+Math.min(0,bx,cx))), xmax=Math.min(size-1,Math.floor(x+Math.max(0,bx,cx)));
    const ymin=Math.max(0,Math.ceil(y+Math.min(0,by,cy))), ymax=Math.min(size-1,Math.floor(y+Math.max(0,by,cy)));
    for (let j=ymin;j<=ymax;++j) for (let i=xmin;i<=xmax;++i) {
      const t=((i-x)*cy-(j-y)*cx)/det, u=((j-y)*bx-(i-x)*by)/det;
      if (t<0 || u<0 || t+u>1) continue;
      const at = (p,h,n=3) => p[a*n+h]*(1-t-u)+p[b*n+h]*t+p[c*n+h]*u;
      const p=[at(position,0),at(position,1),at(position,2)];
      const n=unit(at(normals,0),at(normals,1),at(normals,2));
      const [nx,ny,nz]=n, [tx,ty,tz]=unit(at(tangent,0,4),at(tangent,1,4),at(tangent,2,4));
      const k=3*(j*size+i);
      const dx=(normalMap[k]/127.5-1)*relief;
      const dy=(normalMap[k+1]/127.5-1)*relief*at(tangent,3,4);
      const dz=Math.max(0.2,normalMap[k+2]/127.5-1);
      const bumped=unit(nx*dz+tx*dx+(ny*tz-nz*ty)*dy,ny*dz+ty*dx+(nz*tx-nx*tz)*dy,nz*dz+tz*dx+(nx*ty-ny*tx)*dy);
      const color=shade(p,n,bumped,[at(colors,0,4),at(colors,1,4),at(colors,2,4)],
        [toLinear[albedo[k]],toLinear[albedo[k+1]],toLinear[albedo[k+2]]],face,
        face && at(displaced.heights,0,1),face && [dx,dy*at(tangent,3,4),dz]);
      const o=4*(j*size+i);
      bytes[o]=byte(color[0]); bytes[o+1]=byte(color[1]); bytes[o+2]=byte(color[2]); bytes[o+3]=color[3] ?? 255;
    }
  }
  // Pad across the atlas gutters before mipmapping. Opaque black seams in a
  // distant silhouette are especially visible against the sky.
  const pixels=new Uint32Array(bytes.buffer,bytes.byteOffset,size*size);
  for (let pass=0;pass<7;pass++) {
    const before=pixels.slice();
    for (let k=0; k<pixels.length;k++) if (!before[k])
      pixels[k]=before[k-1]||before[k+1]||before[k-size]||before[k+size]||0;
  }
  for (let k=0;k<pixels.length;k++) if (!pixels[k]) pixels[k]=0xff87472d;
  return bytes;
}

const luminance = [0.2126,0.7152,0.0722];

function basalt(C,top,sun) {
  const key=unit(...C.key);
  return ([x,y,z],n,N,[ao,bend,shelf],pigment) => {
    const u = (z*Math.abs(n[0])+(x+41.7)*Math.abs(n[2]))/Math.max(0.01,Math.abs(n[0])+Math.abs(n[2]));
    const province=noise(u*0.019+9.1,y*0.013+2.7)*0.65+noise(u*0.04+43,y*0.028+29)*0.35;
    const stroke=noise(u*0.62+y*0.035,y*0.028)*0.6+noise(u*1.7-y*0.05+5.5,y*0.07+5.5)*0.4-0.5;
    const lum=dot(luminance,pigment);
    const broad=lerp(0.5,smooth(0.34,0.56,pigment[2]/(pigment[2]+pigment[1]*1.3+0.004)),smooth(0.015,0.06,lum));
    const crack=smooth(0.3,0.8,lum/lerp(0.125,0.36,broad));
    const kd=dot(key,N), w=C.edge;
    const E=kd+(broad-0.5)*C.pigment+(bend-0.55)*C.bend+(province-0.5)*C.province+stroke*C.stroke;
    const deep = mix(col(C.deep[0]), col(C.deep[1]),smooth(-0.35,C.deepAt,E));
    const mass = mix(col(C.mass[0]), col(C.mass[1]),smooth(C.deepAt,C.litAt,E));
    const lit = mix(col(C.lit[0]), col(C.lit[1]),smooth(C.litAt,C.litAt+0.38,E));
    let c=mix(mix(deep,mass,smooth(C.deepAt-w,C.deepAt+w,E)),lit,smooth(C.litAt-w,C.litAt+w,E));
    const edge=sat(smooth(0.74,0.95,bend)*0.6+smooth(0.08,0.26,kd-dot(n,key))*0.5);
    c=mix(c,col(C.bevel),edge*smooth(0.1,0.55,kd)*C.bevelMix);
    const open=Math.max(smooth(0.26,0.78,y/top),smooth(0.16,0.7,n[1]));
    // The cliff is backlit. Projecting every spur in isolation exposes
    // the vertical planes that are shadowed by the next overlapping spur.
    const exposed=smooth(0.13,0.79,n[1])*0.56+smooth(0.66,0.96,y/top)*0.3+0.14;
    const sunK=smooth(...C.sunAt,dot(N,sun))*smooth(-0.2,0.05,dot(n,sun))*smooth(...C.sunAo,ao)*exposed;
    c=mix(c,col(C.sun),sunK*(open*0.93+0.07)*C.sunMix);
    c=tint(c,lerp(C.aoSoft,1,smooth(C.ao[1]-0.1,0.98,ao))*lerp(C.crack,1,crack));
    c=mix(mix(col(C.crevice[0]),col(C.crevice[1]),sat(kd+0.3)),c,smooth(...C.ao,ao));
    const crest=smooth(...C.crest,y/top);
    c=mix(c,col(C.crestLit),crest*C.crestMix*sunK);
    const damp=smooth(...C.dampAt,noise(z/C.dampLen+27,x/C.dampLen+y/91));
    const banks=noise(u/C.colonyLen[0],y/4.7)*0.65+noise(u/C.colonyLen[1],y/1.7)*0.35;
    const tongue=noise(u/C.tongue[0],y/C.tongue[1]);
    const growth=C.grow.ledge*Math.max(shelf,smooth(0.39,0.82,n[1]))+
      (1-smooth(...C.jointAo,ao))*C.grow.joint+(banks-0.53)*C.grow.colony+(tongue-0.55)*C.grow.tongue;
    const moss=smooth(C.mossAt-C.mossEdge,C.mossAt+C.mossEdge,growth+(damp-0.5)*0.35);
    const under=mix(col(C.mossFold),col(C.moss[1]),sat(ao*0.65+0.42*kd));
    const leaves=mix(col(C.mossTop),col(C.mossSun),sunK);
    c=mix(c,mix(under,leaves,smooth(0.34,0.94,kd)*smooth(0.24,0.82,banks)),moss);
    const beds=y*0.19+z*0.034+province*3+bend;
    const layer=Math.sin(beds)*0.075+smooth(0.8,1,Math.sin(beds*2.17))*0.11;
    const mineral=mix([0.8,1.03,1.02],[1.21,1.08,0.96],province);
    c=c.map((v,i)=>v*mineral[i]*(1+layer*(province+0.45)));
    const rock = tint(c,1-C.foot*Math.exp(-Math.max(0,y)/C.footH));
    // The original crest catches the sun above the haze. The dark growth
    // below also takes less skylight than the exposed mineral faces.
    const fill = (1-crest*0.6)*(1-moss*(1-C.mossAir));
    const face = mix(rock, col(C.air), (0.066+0.12*sat(y/top))*fill);
    return [...face, Math.round(255 * (1 - 0.45 * fill))];
  };
}

function foldHeight(x,y,z,i) {
  const phase=i*37.21, strike=z+x*0.31;
  const uplift=noise(strike/760+phase,x/1060+phase);
  const bend=noise(strike/213+phase+31.76,x/524+phase+31.76);
  const fold=Math.abs(fract(strike/1080+bend*0.21+phase)-0.42);
  const peak=1-smooth(0.01,0.43,fold), gully=noise(strike/83-phase,x/164-phase);
  return (uplift*222+peak*252+bend*78+gully*48-204)*smooth(108,510,y);
}

// The ledges and fall-line erosion in Mountains.facePlane. Use the
// projected footprint at the original 1080p reference camera. Image
// mipmaps then filter finer features as the player goes further away.
function facePlane(A, u, v, fp, seed) {
  const S=A.strataLen, R=A.reliefLen;
  const keep = period => sat(period/(fp*A.fadePx)-1);
  const warp=(noise(u/(R*0.9)+seed,v/(R*0.6)+seed)-0.5)*2.6
    +(noise(u/(S*2.3)+seed+3.3,v/(S*1.1)+seed+3.3)-0.5)*0.9;
  const f=fract((v+u*0.35)/S+warp);
  let h=(smooth(0,0.75,f)-smooth(0.8,1,f))*S*0.04*keep(1.5*S);
  for (let i=0, len=R, amp=R*0.11; i<4; i++, len/=2.15, amp*=0.5) {
    const k=keep(len);
    if (!k) break;
    h+=(noise(u/len+seed+i*7.3,v/(len*2.4)+seed+i*7.3)-0.5)*amp*k;
  }
  return h;
}

function snowEdge(A, u, v, fp, seed) {
  const [a,b,c]=A.snowNoise;
  const band=(n,y,t)=> (noise(u/n+seed+t,v/(n*y)+seed+t)-0.5)*sat(n/(fp*A.fadePx)-1);
  return band(a,2.4,40)+0.3*band(b,3.2,51)+0.14*band(c,3.4,63);
}

function alpine(A,sun,sunColor,index) {
  const key=unit(sun[0]*0.39,sun[1]*0.91,sun[2]*1.88);
  const shift=index*977.3, back=A.back[index-2];
  const behind = index===0 ? A.nearAir : index===1 ? A.farEndAir : back.air;
  const scale = back?.scale ?? (index===1 ? [1.15,1.1*A.heightScale,-1] : [1,A.heightScale,1]);
  const tilt = index===1 ? -18*Math.PI/180 : 0, cs=Math.cos(tilt), sn=Math.sin(tilt);
  const normal=([nx,ny,nz])=>{
    const x=nx/scale[0],y=ny/scale[1];
    const z=index===1 ? -(nz+ny*0.02) : nz/scale[2]-y*A.fall;
    return unit(cs*x+sn*z,y,cs*z-sn*x);
  };
  return ([x,,z],local,_,[cavity,smoothness,tier],alb,face,h,sample) => {
    const {du,dv,su,sv,dist,sign}=face;
    const n=unit(...mix(normal(local),face.outward,0.76));
    const T=cross(dv,n), B=cross(n,du);
    const inv=sign/Math.sqrt(Math.max(dot(T,T),dot(B,B),1e-12));
    const mapped=unit(...n.map((v,j)=>v*sample[2]+(T[j]*sample[0]+B[j]*sample[1])*inv));
    const cav=smooth(0.2,0.9,cavity), t=sat(h/590);
    const wx=Math.abs(local[0]), wz=Math.abs(local[2]), sum=Math.max(0.001,wx+wz);
    const fp=Math.max(0.05,dist*2*Math.tan(Math.PI/6)/1080);
    const edge=(snowEdge(A,z+shift,h,fp,1.7)*wx+snowEdge(A,x-shift,h,fp,9.1)*wz)/sum;
    const height=(x,y,z)=>(facePlane(A,z+shift,y,fp,1.7)*wx+facePlane(A,x-shift,y,fp,9.1)*wz)
      * A.relief*(1-0.85*smooth(0.35,0.8,smoothness))/sum;
    const bump=height(x,h,z);
    const dx=height(x+su[0],h+su[1],z+su[2])-bump, dy=height(x+sv[0],h+sv[1],z+sv[2])-bump;
    const r1=cross(dv,mapped), r2=cross(mapped,du);
    const det=dot(du,r1);
    const N=Math.abs(det)<1e-8 ? mapped : unit(...mapped.map((v,j)=>v-(r1[j]*dx+r2[j]*dy)/det));
    const low=Math.exp(-Math.max(0,h)/A.hazeH);
    const far=1-Math.exp(-dist/A.hazeDist);
    const tierAir=A.tierAir[tier<0.25?0:tier<0.75?1:2];
    const recede=sat(behind+tierAir*0.4+far*0.08);
    const lum=dot(luminance,alb);
    const baked=Math.max(smooth(0.25,0.75,smoothness),smooth(0.5,0.82,lum));
    const qx=(x+shift)/A.snowLoadLen,qz=(z-shift*0.6)/A.snowLoadLen;
    const load=noise(qx+5.3,qz+1.9)*0.7+noise(2.3*qx+17.1,2.3*qz+3.3)*0.3;
    const fall=noise((x+z*0.6+shift)*0.021+3.1,h*0.0035+7.7)*0.6+
      noise((x-z)*0.058+11.9,h*0.009+1.3)*0.4;
    const line=smooth(0.3,0.6,t+(fall-0.5)*0.3);
    const gully=smooth(0.48,0.66,fall+(1-cav)*0.18)*line;
    const flat=smooth(0.25,0.75,n[1]), shoulder=smooth(0.49,0.91,t);
    const ledgeSnow=smooth(0.12,0.74,N[1]+edge*0.36);
    const lee=(n[0]*A.leeDir[0]+n[2]*A.leeDir[1])/Math.max(1e-4,Math.hypot(n[0],n[2]));
    const field=baked*0.32+ledgeSnow*0.34*line+shoulder*0.31-(1-smooth(0.04,0.45,n[1]))*0.31+
      gully*0.26+smooth(0.74,1,t)*0.12+flat*line*0.1-(1-cav)*0.1+edge*0.5+(load-0.5)*A.snowLoad+
      smooth(0.1,0.75,lee)*line*A.leeSnow-recede*0.21-0.04;
    const snow=smooth(0.5-A.snowSoft,0.5+A.snowSoft,field);
    const rib=sat(ledgeSnow*0.6+edge*0.52+0.22);
    const light=dot(N,key), broad=dot(n,key);
    const exposure=smooth(...A.terminator,lerp(light,broad,A.planeBias))*lerp(0.8,1,cav);
    const streak=sat(lum/0.34);
    const rockLit=tint(mix(col(A.rockShade),col(A.rockLit),streak*0.55+0.45),
      lerp(0.82,1.08,cav)*lerp(0.88,1.1,smooth(0.1,0.8,t)));
    const shade=mix(col(A.cavity),col(A.rockShade),cav*0.75+streak*0.25);
    const snowK=snow*(1-recede*0.55);
    const lit=mix(rockLit,col(A.snowLit),snowK);
    const facet=lerp(0.74,1.12,smooth(0.1,0.9,light));
    const model=lerp(0.8,1.1,smooth(-0.25,0.95,broad));
    const body=smooth(0.15,0.85,(light+broad)*0.5);
    const ice=tint(mix(col(A.snowShade),lit,body*0.55+0.45),lerp(...A.snowBody,body));
    const glow=mix(tint(lit,facet*model),ice,snow).map((v,j)=>v*col(sunColor)[j]);
    let paint=mix(tint(mix(shade,col(A.snowShade),snowK*0.95),lerp(model,1,snow*0.5)),glow,exposure);
    paint=tint(paint,lerp(lerp(0.66,1.17,rib),1,snow));
    paint=mix(paint,col(A.alpenglow),shoulder*smooth(0.4,0.89,light)*snow*0.34);
    const grey=dot(paint,luminance);
    paint=mix(paint,mix(mix([grey,grey,grey],paint,0.75),col(A.hazeHigh),0.15),recede*A.recedeFlatten);
    paint=mix(paint,col(A.hazeHigh),sat(far*0.3+behind)*(1-exposure)*0.1225);
    const air=sat(low*lerp(0.45,0.85,far)+far*A.hazeUpper+tierAir*lerp(0.6,1,far)+behind*lerp(1,0.8,t));
    const plume=noise((z+shift+x*0.47)/378,h/43)*0.68+noise((z+shift+x*0.47)/116,h/17)*0.32;
    const cloud=smooth(0.48,0.79,plume)*smooth(0.12,0.36,t)*(1-smooth(0.34,0.59,t))*(1-recede*0.7);
    const color=mix(mix(paint,mix(col(A.haze),col(A.hazeHigh),smooth(0.05,0.6,t)),air),col(A.spindrift),cloud*0.48);
    // Restore the warm shoulder of sunlit snow after diffuse sky fill.
    // Keep blue rock faces and the fog at the bottom out of the highlight.
    const keyLight=snow*exposure*line*(1-air);
    return color.map((v,j)=>v*([1.13,1.093,1.025][j]+keyLight*[0.44,0.32,0.16][j]));
  };
}

// The two front ranges have 2048px albedo and relief. Preserve the
// authored texel scale with overlapping pages. Each triangle belongs to
// exactly one page, including triangles straddling a cut. Keeping the
// neighbours in the gutter also prevents filter seams at grazing angles.
function pages(id, pixels, size) {
  const side = 784, pitch = size / 3;
  const starts = [0, 1, 2].map(i => Math.round((i + 0.5) * pitch - side / 2));
  const tiles = [];
  for (const z of starts) for (const x of starts) {
    const bytes = Buffer.alloc(side * side * 4);
    for (let j = 0; j < side; j++) {
      const row = Math.max(0, Math.min(size - 1, z + j)) * size;
      for (let i = 0; i < side; i++) {
        const src = row + Math.max(0, Math.min(size - 1, x + i));
        bytes.writeUInt32LE(pixels.readUInt32LE(src * 4), (j * side + i) * 4);
      }
    }
    const texture = { id: id + (tiles.length + 1), size: side };
    pack(texture.id, bytes);
    tiles.push({ x, z, texture, vertices: new Map(), faces: [] });
  }
  const select = (a, b, c) => Math.min(2, Math.floor((Math.max(a, b, c) + Math.min(a, b, c)) * 1.5));
  return { partition(faces) {
    for (const face of faces) {
      const [a, b, c] = face;
      const tile = tiles[select(a[6], b[6], c[6]) + 3 * select(a[7], b[7], c[7])];
      tile.faces.push(face.map(v => {
        if (tile.vertices.has(v)) return tile.vertices.get(v);
        const point = v.slice();
        point[6] = (v[6] * size - tile.x) / side;
        point[7] = (v[7] * size - tile.z) / side;
        if (point.slice(6).some(t => t < 0.01 || t > 0.99)) throw Error(id + ' crosses texture gutter');
        tile.vertices.set(v, point);
        return point;
      }));
    }
    return tiles.filter(t => t.faces.length);
  } };
}

export async function rockTexture(name,p,look,index,displaced) {
  const range=index!==undefined;
  const size=range && index<2 ? 2048 : 1024;
  const read = data=>sharp(data).resize(size,size).removeAlpha().raw().toBuffer();
  const [pigment,normal]=await Promise.all([read(p.pigment),read(p.normalMap)]);
  const top=Math.max(...p.position.filter((_,i)=>i%3===1));
  const fn=range?alpine(look.ALPINE,look.SUN_DIR,look.SUN_COLOR,index):basalt(look.CLIFF_LOOK,top,look.SUN_DIR);
  const pixels=paintFaces(p,size,pigment,normal,p.relief*(range?0.6:look.CLIFF_LOOK.relief),fn,displaced);
  const id=name+'Pigment';
  if (size > 1024) return pages(id, pixels, size);
  if (!range) {
    // Expose a fraction of the undercoat to the camera-dependent sky
    // colour. Undo the corresponding reduction in the stone pigment.
    // Keep the brightest highlights opaque enough not to clip their hue.
    for (let i=0; i<pixels.length; i+=4) {
      const alpha = Math.max(pixels[i+3], pixels[i], pixels[i+1], pixels[i+2]);
      pixels[i+3] = alpha;
      for (let channel=i; channel<i+3; channel++) {
        pixels[channel] = Math.round(pixels[channel] * 255 / alpha);
      }
    }
  }
  pack(id,pixels);
  return {id,size};
}

// Fold each massif before simplification, including the mirror and shear at
// the head of the valley. Units stored here are tenths of a source metre.
export function massif(p,A,i) {
  const [ox,oy,oz]=A.origin, k=A.fall;
  const b=A.back[i-2], tall=A.heightScale;
  const q={...p, position:new Float32Array(p.position.length), heights:new Float32Array(p.position.length/3)};
  const theta=-18*Math.PI/180;
  for (let j=0;j<p.position.length;j+=3) {
    const x=p.position[j], y=p.position[j+1], z=p.position[j+2];
    const h=foldHeight(x,y,z,i);
    q.heights[j/3]=y+0.62*h;
    let px,py,pz;
    if (i===0) {
      px=x;py=y*tall+k*z+h;pz=z;
    } else if (i===1) {
      const u=x*1.15, v=-(z+4200);
      px=Math.cos(theta)*u+Math.sin(theta)*v;
      py=(y-0.02*(z+4200))*1.1*tall-k*4200+h;
      pz=Math.cos(theta)*v-Math.sin(theta)*u-4200;
    } else {
      px=x*b.scale[0]-b.west;pz=z*b.scale[2]+b.along;
      py=y*b.scale[1]+k*pz-30+h;
    }
    q.position[j]=(ox+px)/10;
    q.position[j+1]=(oy+py)/10;
    q.position[j+2]=(oz+pz)/10;
  }
  return q;
}
