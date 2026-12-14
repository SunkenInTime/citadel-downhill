// Extract the handmade ledge shapes, waterfall paths, needles and seeded
// forest sites from the existing object builders. No browser is needed.
import { BufferAttribute, BufferGeometry, Color, TextureLoader, Texture } from 'three/webgpu';
import { createCanvas } from '@napi-rs/canvas';
import { pack, web } from './data.mjs';
import { moss } from './moss.mjs';
import { hangingGardens } from './rock.mjs';

function surface(geometry,colorAt) {
  const position=geometry.attributes.position.array;
  const indices=geometry.index?.array ?? Uint32Array.from({length:position.length/3},(_,i)=>i);
  return {position, indices, colorAt, material:'Paint'};
}
const srgb = c => c.convertLinearToSRGB().toArray().map(v=>v*255);

function canopy(geometry,look) {
  const {position,normal,needle}=geometry.attributes;
  const {PINES:p,SUN_DIR:s}=look;
  const dark=new Color(p.shade).lerp(new Color(p.skyFill),0.31);
  const lit=new Color(p.lit), rim=new Color(p.rim), bark=new Color(p.bark);
  return surface(geometry,i=>{
    const x=normal.getX(i), y=normal.getY(i), z=normal.getZ(i);
    const ndl=(x*s[0]+y*s[1]+z*s[2])/Math.max(0.001,Math.hypot(x,y,z));
    const h=Math.min(1,Math.max(0,position.getY(i)/18));
    const t=Math.max(0,Math.min(1,(ndl+0.25)/1.16)), light=t*t*(3-2*t);
    const face=lit.clone().lerp(rim,h*light*0.88);
    const c=dark.clone().lerp(face,light*(h*0.54+0.46)).lerp(bark,needle.getY(i));
    return srgb(c.multiplyScalar(needle.getX(i)*(h*0.46+0.77)));
  });
}

async function masonry(load, emit) {
  const {parapetPrims, cairnPrims} = await load('render/objects/Fortress');
  const {culvertGrilles} = await load('render/objects/Culvert');
  const {beacon} = await load('render/objects/RampartSignals');
  const {damask} = await load('render/objects/GateStandards');
  for (const [name, fn] of [['parapet',parapetPrims],['cairn',cairnPrims]]) {
    const [{geo,mat}]=fn();
    const {position,normal,color,blockId,uv}=geo.attributes;
    // Each box spans [0,1]. The fortress atlas has twelve individual
    // limestone samples above the brick strip. Pick one per block and
    // crop the short faces so the chisel marks keep their proportions.
    for (let i=0; i<uv.count; i++) {
      const swatch = Math.floor(blockId.getX(i) * 12) % 12;
      const w = Math.abs(normal.getZ(i)) > 0.65 ? 0.15 : 0.24;
      const h = Math.abs(normal.getY(i)) > 0.65 ? 0.21 : 0.092;
      uv.setXY(i, (swatch%4 + 0.5)/4 + (uv.getX(i)-0.5)*w,
        (Math.floor(swatch/4)+0.5)/4 + (uv.getY(i)-0.5)*h);
    }
    emit(name, {material:mat, position:position.array, normals:normal.array, colors:color.array,
      blocks:blockId.array, uv:uv.array, indices:geo.index.array});
  }
  for (const [name,mesh,attribute] of [['grille',culvertGrilles(),'metal'],['lamp',beacon(),'lacquer']]) {
    const geo = mesh.geometry;
    emit(name, surface(geo,i=>srgb(new Color().fromBufferAttribute(geo.attributes[attribute],i))));
  }
  const cloth = damask(createCanvas).image;
  const ctx = cloth.getContext('2d');
  for (let lane=0;lane<5;lane++) {
    pack('Regalia'+lane,Buffer.from(ctx.getImageData(256*lane,0,256,1024).data));
  }
}

export async function scenery(look,emit) {
  // Imported sky materials kick off a browser texture request at module
  // evaluation. The exporter uses only geometry, never the render material.
  const loadTexture=TextureLoader.prototype.load;
  TextureLoader.prototype.load=()=>new Texture();
  try {
    return await web(async load=>{
      await masonry(load,emit);
      const {BODY,MOTION,RAIL,TRAVEL,NECK}=await load('render/objects/RiderView');
      pack('Posture',Buffer.from(JSON.stringify({BODY,MOTION,RAIL,TRAVEL,NECK})));
      // The compass at the top of the portal has its own luminous brass
      // material. Keep it out of the lookup table used by limestone.
      const {meridian}=await load('render/objects/Citadel');
      const rose=meridian();
      const metal=rose.geometry.translate(...rose.position.toArray());
      emit('meridian',{...surface(metal),normals:metal.attributes.normal.array});
      const {HangingValley}=await load('render/objects/HangingValley');
      const {scatter}=await load('render/objects/PineForest');
      const {SpruceLine}=await load('render/objects/SpruceLine');
      const {PINES:p}=look;
      const sites=scatter(p.count), near=[], far=[];
      for (let i=0;i<sites.length;i+=4) {
        const [x,z,angle,scale]=sites.subarray(i,i+4);
        if (x>p.xNear-p.rimDepth) near.push(x,z,angle,scale);
        else if (x>-620) far.push(x,z,angle,scale,scale);
      }
      const line=new SpruceLine(near);
      emit('spruce',canopy(line.mesh.geometry,look));
      pack('Spruces',Buffer.from(JSON.stringify({period:p.tileZ,rim:[...line.trees],far})));
      hangingGardens(look.LEDGES);
      const valley=new HangingValley();
      const haze=new Color(look.LEDGES.haze);
      for (const [i,mesh] of valley.group.children.entries()) {
        const {tint,position,uv}=mesh.geometry.attributes;
        if (tint) {
          // Bake the air at the middle of the visible corridor. Retain
          // highlight headroom for the projected grain in HangingValley.
          emit('shelf'+(i+1),surface(mesh.geometry,j=>{
            const pigment=new Color().fromBufferAttribute(tint,j).lerp(haze,.106);
            return srgb(pigment.multiplyScalar(1.32));
          }));
        } else {
          pack('Waterfall',Buffer.from(JSON.stringify({
            xyz:[...position.array],uv:[...uv.array],index:[...mesh.geometry.index.array],
            texture:"WaterSheet",
          })));
        }
      }
      console.log('Tree line',line.treeCount,'spruces,',far.length/5,'copses');
      // Share the renderer's flood fill, vertex weld and per-block smoothing.
      const {normalise}=await load('render/objects/Fortress');
      const cover=await moss(load,look,emit);
      function geometry(p) {
        const g=new BufferGeometry();
        g.setAttribute('position',new BufferAttribute(p.position,3));
        g.setAttribute('normal',new BufferAttribute(p.normals,3));
        g.setAttribute('color',new BufferAttribute(p.colors,4));
        g.setIndex(new BufferAttribute(p.indices,1));
        return g;
      }
      return (asset,primitives) => {
        let stone,bank;
        for (const p of primitives) {
          const g=geometry(p);
          if (p.material==='Fortress_Moss') { bank=g; continue; }
          normalise(g,p.material==='Fortress_TrimLight' ? 1 : 0,true);
          p.normals=g.attributes.normal.array;
          p.blocks=g.attributes.blockId.array;
          if (p.material==='Fortress_Stone') stone=g;
        }
        cover(asset,stone,bank);
      };
    },[{
      name:'citadel-scenery', enforce:'pre',
      transform(source,id) {
        if (id.endsWith('/objects/WallMoss.ts')) return source+
          '\nexport { SPECS,sampleMasonry,sampleTurf,grow,groundSampler,cushionOutlineLod,drapeGeometry,tuftGeometry };\n';
        if (id.endsWith('/objects/RiderView.ts')) return source+'\nexport {BODY,MOTION,RAIL,TRAVEL,NECK};\n';
        if (id.endsWith('/objects/Citadel.ts')) return source+'\nexport {meridian};\n';
        if (id.endsWith('/objects/Fortress.ts')) return source+'\nexport {parapetPrims,cairnPrims,normalise};\n';
        if (id.endsWith('/objects/RampartSignals.ts')) return source+'\nexport {beacon};\n';
        if (id.endsWith('/objects/GateStandards.ts')) return source
          .replace('function damask()', 'export function damask(createCanvas)')
          .replace("document.createElement('canvas')", "createCanvas(256 * dyes.length,1024)");
        if (id.endsWith('/objects/PineForest.ts')) return source+'\nexport {scatter};\n';
      },
    }]);
  } finally {
    TextureLoader.prototype.load=loadTexture;
  }
}
