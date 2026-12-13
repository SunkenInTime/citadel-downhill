// Export the actual colonies from WallMoss. The browser grows thousands of
// pillows per placement plus the smaller buds on their rims. For Studio use
// two reusable weatherings of each piece, keeping the largest cushions, the
// full curtain paths and the sedge on its parapet and at the foot of the wall.
import { Color, Matrix4, Vector3 } from 'three/webgpu';

const clamp = x => Math.max(0,Math.min(1,x));
function pigment(L) {
  const ramp = swatches => swatches.map(c=>new Color(c));
  const humus=ramp(L.humus), core=ramp(L.core), rim=ramp(L.rim), wet=new Color(L.wet);
  const root=new Color(), mid=new Color(), tip=new Color();
  return (hue,rain,ao,tipAmount) => {
    root.lerpColors(...humus,hue);
    mid.lerpColors(...core,hue).lerp(wet,0.53*rain);
    tip.lerpColors(...rim,hue);
    return root.lerp(mid,clamp(ao*1.8)).lerp(tip,tipAmount*ao*0.66)
      .convertLinearToSRGB().toArray().map(v=>255*v);
  };
}

// Keep the original frond tips and their scalloped edges. Over this distance
// three strips per curtain strand and a triangle per blade retain the outline.
function outline(g,kind) {
  const {position:P,color:C}=g.attributes;
  if (kind==='cushion') return {P,C,index:g.index.array};
  const index=[];
  for (let i=0;i<P.count;) {
    const width=kind==='tuft'?2:3;
    let end=i+width;
    while (end<P.count && C.getY(end)>0) end+=width;
    const tip=end-width;
    if (kind==='tuft') {
      index.push(i,tip,i+1);
    } else {
      const cuts=[i,i+3*Math.round((tip-i)/9),i+3*Math.round((tip-i)*2/9),tip];
      for (let j=1;j<cuts.length;j++) {
        const a=cuts[j-1],b=cuts[j];
        index.push(a,b,a+2,a+2,b,b+2);
      }
    }
    i=end;
  }
  return {P,C,index};
}

function colony(shapes,paint,grown,placement,hold) {
  const positions=[],colors=[],indices=[];
  const inverse=placement.clone().invert(), m=new Matrix4(), point=new Vector3();
  for (const kind of ['cushion','drape','tuft']) {
    const {P,C,index}=shapes[kind];
    const {mats,inst,main}=grown[kind];
    const order=Array.from({length:main},(_,i)=>i);
    if (kind==='cushion') {
      order.sort((a,b)=>inst[b*4+2]-inst[a*4+2]);
      order.length=Math.min(order.length,1420);
    }
    const scale=kind==='cushion' ? Math.min(1+hold,1.24*Math.sqrt(main/order.length)) : 1;
    for (const i of order) {
      m.fromArray(mats,i*16).premultiply(inverse);
      const remap=new Map();
      for (const j of index) {
        let id=remap.get(j);
        if (id===undefined) {
          point.fromBufferAttribute(P,j);
          point.x*=scale;
          point.y*=scale;
          point.applyMatrix4(m);
          id=positions.length/3;
          remap.set(j,id);
          positions.push(point.x,point.y,point.z);
          colors.push(paint(inst[4*i],inst[4*i+1],C.getX(j),C.getY(j)));
        }
        indices.push(id);
      }
    }
  }
  return {position:Float32Array.from(positions),indices:Uint32Array.from(indices),
    colorAt:i=>colors[i],material:'Paint'};
}

export async function moss(load,look,emit) {
  const {placementMatrix}=await load('render/objects/Fortress');
  const W=await load('render/objects/WallMoss');
  const {TURRET}=await load('world/wallBank');
  const course=(await load('world/course/descent')).buildDescent();
  const ground=W.groundSampler(course);
  const towers=course.placements.filter(p=>W.SPECS[p.asset]?.kind==='turret').map(p=>({
    x:p.x,z:p.z,r:(W.SPECS[p.asset].large?TURRET.large:TURRET.small).base*Math.max(p.sx,p.sz),
  }));
  const env={course,ground,nearTurret(x,z){
    let dist=Infinity;
    for (const t of towers) if (Math.abs(z-t.z)<64) dist=Math.min(dist,Math.hypot(x-t.x,z-t.z)-t.r);
    return dist;
  }};
  const shapes={
    cushion:outline(W.cushionOutlineLod(1,7).geo,'cushion'),
    drape:outline(W.drapeGeometry().geo,'drape'),
    tuft:outline(W.tuftGeometry().geo,'tuft'),
  };
  const paint=pigment(look.WALL_MOSS_LOOK);
  return (asset,stone,bank)=>{
    const spec=W.SPECS[asset];
    if (bank) W.reshapeBank(asset,bank,stone);
    const samples=W.sampleMasonry(stone,spec),turf=bank?W.sampleTurf(bank,spec):null;
    const rain=p=>W.mossProvince(p.x,p.y+6,p.z-(spec.kind==='turret'?0:12));
    const sites=course.placements.filter(p=>p.asset===asset && !p.alabaster && !p.corner)
      .sort((a,b)=>rain(a)-rain(b));
    if (!sites.length) throw Error('No suitable walls for '+asset);
    for (const [suffix,rank] of [['Dry',0.15],['Wet',0.78]]) {
      const p=sites[Math.floor(rank*sites.length)];
      const m=placementMatrix(p,new Matrix4());
      const growth=W.grow(spec,samples,turf,{p,m,asset},env);
      let result;
      do { result=growth.next(); } while (!result.done);
      emit(asset+'Moss'+suffix,colony(shapes,paint,result.value,m,look.WALL_MOSS.hold));
    }
  };
}
