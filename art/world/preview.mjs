// A static .rbxlx with real mesh files, for Rook (https://github.com/AsyncFinn/rook) to draw in a couple of seconds.
import fs from 'node:fs'; import path from 'node:path'; import { build, out } from './build.mjs';
const S = 3.2, content = path.join(out, 'content/island'); fs.mkdirSync(content, { recursive: true });
console.time('build'); const w = build(); console.timeEnd('build');
const TINT = { red: [255, 92, 80], orange: [255, 146, 52], yellow: [255, 212, 64], green: [70, 214, 112], teal: [40, 208, 192], blue: [64, 146, 255], purple: [162, 104, 255], pink: [255, 122, 182] };
let tris = 0; const info = new Map();
for (const m of w.meshes) { // version 2.00: 40-byte vertices with colour
  const n = m.t.length, head = Buffer.from('version 2.00\n'), h = Buffer.alloc(12), v = Buffer.alloc(n * 40), f = Buffer.alloc(n * 4);
  h.writeUInt16LE(12, 0); h[2] = 40; h[3] = 12; h.writeUInt32LE(n, 4); h.writeUInt32LE(n / 3, 8);
  for (let i = 0; i < n; i += 3) { const p = [0, 1, 2].map(k => [0, 1, 2].map(a => (m.v[m.t[i + k] * 3 + a] - m.center[a]) * S)), u = p[1].map((x, a) => x - p[0][a]), q = p[2].map((x, a) => x - p[0][a]); let N = [u[1] * q[2] - u[2] * q[1], u[2] * q[0] - u[0] * q[2], u[0] * q[1] - u[1] * q[0]]; const l = Math.hypot(...N) || 1; N = N.map(x => x / l);
    for (let k = 0; k < 3; k++) { const o = (i + k) * 40; p[k].forEach((x, a) => v.writeFloatLE(x, o + a * 4)); N.forEach((x, a) => v.writeFloatLE(x, o + 12 + a * 4)); const c = m.corner[i + k] * 3; v[o + 36] = m.rgb[c]; v[o + 37] = m.rgb[c + 1]; v[o + 38] = m.rgb[c + 2]; v[o + 39] = 255; f.writeUInt32LE(i + k, (i + k) * 4); } }
  fs.writeFileSync(path.join(content, m.id + '.mesh'), Buffer.concat([head, h, v, f])); info.set(m.id, m);
}
const parts = []; let ref = 0;
const mesh = (id, x, y, z, yaw, scale, tint, tilt) => { const m = info.get(id); if (!m) return; tris += m.t.length / 3; const cy = Math.cos(yaw), sy = Math.sin(yaw), ct = Math.cos(tilt), st = Math.sin(tilt);
  const R = [[cy, sy * st, sy * ct], [0, ct, -st], [-sy, cy * st, cy * ct]], o = R.map(r => r.reduce((s, q, a) => s + q * m.center[a] * scale, 0)), p = [x + o[0], y + o[1], z + o[2]].map(q => (q * S).toFixed(3)), c = TINT[tint] ?? [255, 255, 255];
  const vec = (n, s) => `<Vector3 name="${n}"><X>${s[0]}</X><Y>${s[1]}</Y><Z>${s[2]}</Z></Vector3>`, sz = m.size.map(q => (q * S).toFixed(4)), full = m.size.map(q => (q * S * scale).toFixed(4));
  parts.push(`<Item class="MeshPart" referent="R${ref++}"><Properties><string name="Name">${id}</string><bool name="Anchored">true</bool><bool name="CanCollide">false</bool><bool name="CastShadow">${id.startsWith("Ground") || id.startsWith("Cloud") || id.startsWith("Sea") || id === "Lake" || id === "River" ? "false" : "true"}</bool><token name="Material">272</token><Color3uint8 name="Color3uint8">${(255 << 24 | c[0] << 16 | c[1] << 8 | c[2]) >>> 0}</Color3uint8><Content name="MeshId"><url>rbxasset://island/${id}.mesh</url></Content>${vec('InitialSize', sz)}${vec('size', full)}<CoordinateFrame name="CFrame"><X>${p[0]}</X><Y>${p[1]}</Y><Z>${p[2]}</Z>${R.flatMap((r, i) => r.map((q, j) => `<R${i}${j}>${q.toFixed(6)}</R${i}${j}>`)).join('')}</CoordinateFrame></Properties></Item>`); };
for (const m of w.meshes) if (m.ground || m.water) mesh(m.id, 0, 0, 0, 0, 1, '', 0);
for (const [id, x, y, z, yaw, s, tint, tilt] of w.L.props) if (id[0] !== '@') mesh(id, x, y, z, yaw, s, tint, tilt);
const light = `<Item class="Lighting" referent="L"><Properties><string name="TimeOfDay">14:55:00</string><float name="GeographicLatitude">4</float><float name="Brightness">2.6</float><bool name="GlobalShadows">true</bool><Color3 name="Ambient"><R>0.36</R><G>0.38</G><B>0.52</B></Color3><Color3 name="OutdoorAmbient"><R>0.5</R><G>0.54</G><B>0.7</B></Color3></Properties><Item class="Atmosphere" referent="A"><Properties><float name="Density">0.24</float><float name="Offset">0.1</float><Color3 name="Color"><R>0.78</R><G>0.88</G><B>1</B></Color3><Color3 name="Decay"><R>0.6</R><G>0.76</G><B>1</B></Color3><float name="Haze">1.2</float><float name="Glare">0.2</float></Properties></Item></Item>`;
fs.writeFileSync(path.join(out, 'preview.rbxlx'), `<roblox version="4"><Item class="Workspace" referent="W"><Properties><string name="Name">Workspace</string><bool name="StreamingEnabled">false</bool></Properties>${parts.join('')}</Item>${light}</roblox>`);
console.log(parts.length, 'parts', (tris / 1e3).toFixed(0) + 'k triangles', JSON.stringify(w.counts), 'missing:', w.missing.join(' '));
