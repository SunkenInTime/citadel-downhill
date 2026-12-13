// A single GLB face can cover an entire pilaster. Both ends are often
// shadowed by cornices while the shaft between them is in full sunlight.
// Refine only where linear colour across an edge misses a band of light.
// These extra samples are baked once, with no shadow-map work in Play.
export function limestone(p, shade, sun, faces) {
  const { position, normals, indices, colors } = p;
  const count = position.length / 3;
  const sites = new Float32Array(position.length);
  const weight = new Uint16Array(count);
  const vertices = new Array(count);
  const mids = new Map();
  const scratch = {material: p.material, position: [0, 0, 0], normals: [0, 0, 0], colors: [0]};

  // Sample just inside the face. On the exact edge, even a small
  // depth bias can put a flute's entire front behind its return.
  for (let f = 0; f < indices.length; f += 3) {
    for (let a = 0; a < 3; a++) {
      const i = indices[f + a], j = indices[f + (a+1)%3], k = indices[f + (a+2)%3];
      for (let axis = 0; axis < 3; axis++) {
        const x = position[3*i+axis], u = position[3*j+axis], v = position[3*k+axis];
        sites[3*i+axis] += Math.min(0.62, Math.max(-0.62, (u+v-2*x)*0.13));
      }
      weight[i]++;
    }
  }

  function sample(i, j, t) {
    for (let k = 0; k < 3; k++) {
      const a = 3*i+k, b = 3*j+k;
      scratch.position[k] = (position[a]+sites[a]/weight[i])*(1-t)+(position[b]+sites[b]/weight[j])*t;
      scratch.normals[k] = normals[a]*(1-t)+normals[b]*t;
    }
    scratch.colors[0] = colors[4*i]*(1-t)+colors[4*j]*t;
    return shade(scratch, 0);
  }
  function vertex(i) {
    return vertices[i] ??= [position[3*i],position[3*i+1],position[3*i+2],...sample(i,i,0)];
  }
  // Keep the sunlit middle broad when an occluded cornice overhangs a
  // long wall. Reuse edge samples on both triangles of each quad.
  function edge(i, j) {
    if (i > j) return edge(j, i).toReversed();
    const key = i*count + j;
    if (mids.has(key)) return mids.get(key);
    const a = vertex(i), b = vertex(j), span = Math.abs(a[1]-b[1]);
    const points = [];
    if (span > 15) {
      const steps = span > 42 ? [0.14,0.5,0.86] : [0.5];
      for (const t of steps) {
        const rgb = sample(i,j,t);
        const diff = Math.abs(rgb[1] - (a[4]*(1-t)+b[4]*t));
        if (diff > 36) points.push([
          a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t,...rgb,
        ]);
      }
    }
    mids.set(key, points);
    return points;
  }
  for (let f = 0; f < indices.length; f += 3) {
    const i = indices[f], j = indices[f+1], k = indices[f+2];
    const a = vertex(i), b = vertex(j), c = vertex(k);
    const n = i*3;
    const top = Math.max(a[1],b[1],c[1]);
    if (top < 105 || top-Math.min(a[1],b[1],c[1]) < 15 ||
        normals[n]*sun[0]+normals[n+1]*sun[1]+normals[n+2]*sun[2] < 0.06) {
      faces.push([a,b,c]);
      continue;
    }
    const contour = [a,...edge(i,j),b,...edge(j,k),c,...edge(k,i)];
    if (contour.length === 3) {
      faces.push([a,b,c]);
      continue;
    }
    for (let axis = 0; axis < 3; axis++) {
      scratch.position[axis] = (a[axis]+b[axis]+c[axis])/3;
      scratch.normals[axis] = (normals[n+axis]+normals[3*j+axis]+normals[3*k+axis])/3;
    }
    scratch.colors[0] = (colors[4*i]+colors[4*j]+colors[4*k])/3;
    const center = [...scratch.position, ...shade(scratch, 0)];
    for (let t = 0; t < contour.length; t++)
      faces.push([center,contour[t],contour[(t+1)%contour.length]]);
  }
}
