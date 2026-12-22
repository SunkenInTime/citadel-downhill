// Render the same triangles, ramp equations and collision extents the tyres meet.
// One material per surface type. Static faces share a buffer per stretch of floor.
import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Fog,
  Group, Mesh, MeshBasicNodeMaterial, OrthographicCamera, Scene, Vector3, type Vector3Tuple, type Node,
} from 'three/webgpu';
import {
  abs, attribute, cameraPosition, dot, float, fract, fwidth, length, max, mix,
  normalWorld, positionLocal, positionWorld, smoothstep, vec3,
} from 'three/tsl';
import type { GhostTrack } from '../sim/ghost';
import type { Course } from '../world/Course';
import { stations, runLength, startAt } from '../world/course/park';
import { downhillBarLead, parkItems } from '../world/course/parkItems';
import { piers, stoneRows } from '../world/course/parkStone';
import { surfaces } from '../world/course/surfaces';
import { panelDelay } from '../sim/surfaces';
import type { Deck } from '../world/types';
import { dimension, inLane, type TestSpot, type Yard, yardStart, yardEnd } from '../world/course/yard';
import { BLOCKOUT as B } from '../config/whitebox';
import { LAYER_CASTER, type SunMap, sunDirNode } from './tsl/sunVisibility';
import { col } from './tsl/palette';
import { ParkItems } from './ParkItems';

type Point = Vector3Tuple;
const colors = new Map<number, Color>();
function rgb(hex: number) {
  if (!colors.has(hex)) colors.set(hex, new Color(hex));
  return colors.get(hex)!;
}

export function blockSurface(sun: SunMap, grid: boolean, overhead = false) {
  const m = new MeshBasicNodeMaterial({ side: DoubleSide });
  const p = positionWorld;
  const n = normalWorld;
  const light = dot(n, sunDirNode).mul(0.32).add(n.y.mul(0.2)).add(0.65);
  const shade = mix(vec3(0.54, 0.66, 0.85), vec3(1), sun.visibility(p, n));
  let paint: Node<'vec3'> = attribute('paint', 'vec3');
  if (grid) {
    // Feather each graduation by its screen footprint. A hard 1 m grid shimmers at riding speed.
    const line = (period: number, width: number) => {
      const at = p.xz.div(period);
      const d = abs(fract(at.add(0.5)).sub(0.5));
      const aa = max(fwidth(at), 0.00001);
      const ink = float(1).sub(smoothstep(width / period, aa.add(width / period), d));
      const fade = float(1).sub(smoothstep(0.08, 0.55, aa));
      return max(ink.x.mul(fade.x), ink.y.mul(fade.y));
    };
    const dist = overhead ? float(12) : length(p.sub(cameraPosition));
    const fine = line(1, 0.007).mul(float(0.65).sub(smoothstep(14, 40, dist).mul(0.65)));
    const bold = line(5, 0.018).mul(float(0.63).sub(smoothstep(30, 100, dist).mul(0.63)));
    paint = mix(mix(paint, col(B.minor), overhead ? fine.mul(0.32) : fine), col(B.major), overhead ? bold.mul(0.64) : bold);
  }
  m.colorNode = paint.mul(shade).mul(light);
  return m;
}

/** Four corners in world space. Duplicate edges so the normals stay crisp on white blocks. */
export class Blocks {
  positions: number[] = [];
  colors: number[] = [];
  indices: number[] = [];

  quad(hex: number, a: Point, b: Point, c: Point, d: Point) {
    const start = this.positions.length / 3;
    this.positions.push(...a, ...b, ...c, ...d);
    const { r, g, b: blue } = rgb(hex);
    for (let i = 0; i < 4; i++) this.colors.push(r, g, blue);
    this.indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }

  box(hex: number, x: number, y: number, z: number, w: number, h: number, len: number, yaw = 0, slope = 0) {
    const co = Math.cos(yaw), si = Math.sin(yaw);
    const point = (u: number, v: number, f: number): Point =>
      [x + u * co - f * si, y + v + slope * f, z - u * si - f * co];
    const layer = (v: number) => [
      point(-w / 2, v, -len / 2), point(w / 2, v, -len / 2),
      point(w / 2, v, len / 2), point(-w / 2, v, len / 2),
    ];
    const lo = layer(-h / 2), hi = layer(h / 2);
    this.quad(hex, hi[0], hi[1], hi[2], hi[3]);
    this.quad(hex, lo[3], lo[2], lo[1], lo[0]);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quad(hex, lo[i], lo[j], hi[j], hi[i]);
    }
  }

  drum(x: number, z: number, low: number, high: number, r0: number, r1: number, hex: number) {
    const at = (i: number, h: number, r: number): Point => [x + Math.cos(i * Math.PI / 16) * r, h, z + Math.sin(i * Math.PI / 16) * r];
    for (let i = 0; i < 32; i++) {
      this.quad(hex, at(i, low, r0), at(i, high, r1), at(i + 1, high, r1), at(i + 1, low, r0));
    }
  }

  mesh(material: MeshBasicNodeMaterial) {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    g.setAttribute('paint', new Float32BufferAttribute(this.colors, 3));
    g.setIndex(this.indices);
    g.computeVertexNormals();
    const mesh = new Mesh(g, material);
    mesh.layers.enable(LAYER_CASTER);
    return mesh;
  }
}

function floor(c: Course, start: number, end: number, material: MeshBasicNodeMaterial) {
  const hf = c.hf;
  const left = Math.max(0, Math.floor(hf.xToCol(c.boundsX[0] - 60)));
  const right = Math.min(hf.nx - 1, Math.ceil(hf.xToCol(c.boundsX[1] + 60)));
  const w = right - left + 1;
  const positions = new Float32Array(3 * w * (end - start + 1));
  const colors = new Float32Array(positions.length);
  const indices = new Uint32Array((w - 1) * (end - start) * 6);
  let t = 0;
  for (let r = start; r <= end; r++) for (let j = left; j <= right; j++) {
    const i = (r - start) * w + j - left;
    const x = hf.colX(j), z = hf.rowZ(r), y = hf.h[hf.idx(j, r)];
    positions[3 * i] = x; positions[3 * i + 1] = y; positions[3 * i + 2] = z;
    const slope = Math.abs(hf.heightAt(x, z + 1) - y) + Math.abs(hf.heightAt(x + 1, z) - y);
    const tint = Math.min(1, Math.max(0, (slope - 0.11) * 2.8));
    const a = rgb(B.floor), b = rgb(B.pale);
    colors[3 * i] = a.r + (b.r - a.r) * tint;
    colors[3 * i + 1] = a.g + (b.g - a.g) * tint;
    colors[3 * i + 2] = a.b + (b.b - a.b) * tint;
    if (r === end || j === right) continue;
    // Heightfield.sample splits from the near left to the far right.
    indices[t++] = i; indices[t++] = i + 1; indices[t++] = i + w + 1;
    indices[t++] = i; indices[t++] = i + w + 1; indices[t++] = i + w;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(positions, 3));
  g.setAttribute('paint', new BufferAttribute(colors, 3));
  g.setIndex(new BufferAttribute(indices, 1));
  g.computeVertexNormals();
  return new Mesh(g, material);
}

function kicker(b: Blocks, d: Deck) {
  const w = d.halfW, n = d.len;
  const at = (u: number, f: number, dy = 0, base = false): Point => [
    d.x + u * d.cos - f * d.sin, d.y0 + d.slope * f + dy + (base ? 0 : d.rampH * (f / n) ** d.rampExp),
    d.z - u * d.sin - f * d.cos,
  ];
  const strip = (color: number, a: number, z: number, l: number, r: number, h = 0) =>
    b.quad(color, at(l, a, h), at(r, a, h), at(r, z, h), at(l, z, h));
  for (let i = 0; i < 36; i++) {
    const a = n * i / 36, z = n * (i + 1) / 36;
    strip(i >= 33 ? B.yellow : i === 32 ? B.navy : B.blue, a, z, -w, w);
    for (const side of [-w, w]) {
      b.quad(B.white, at(side, a, -0.4, true), at(side, z, -0.4, true), at(side, z), at(side, a));
      strip(B.white, a, z, side < 0 ? side : side - 0.22, side < 0 ? side + 0.22 : side, 0.014);
    }
  }
  b.quad(B.edge, at(-w, n), at(w, n), at(w, n, -0.4, true), at(-w, n, -0.4, true));
  // Broad up-arrows follow the curved deck, with a yellow release band at the lip.
  for (const f of [0.3, 0.54, 0.78]) for (const side of [-1, 1]) {
    const x = side * w * 0.47, z = f * n;
    b.quad(B.white, at(0, z, 0.04), at(x, z - 1, 0.04), at(x, z - 0.22, 0.04), at(0, z + 0.78, 0.04));
  }
}

// Position each riding face from its live collision plane. Board length is measured
// horizontally in the simulation, so compensate for foreshortening during rotation.
export function surfaceMeshes(c: Course, group: Group, material: MeshBasicNodeMaterial) {
  const updates: ((time: number) => void)[] = [];
  const place = (b: Blocks, x: number, y: number, z: number, grade: number) => {
    const mesh = b.mesh(material);
    mesh.position.set(x, y, z);
    mesh.rotation.x = Math.atan(grade);
    mesh.scale.z = Math.hypot(1, grade);
    group.add(mesh);
    return mesh;
  };
  for (const m of surfaces(c)) {
    const { x, z, halfW: w, length: len, grade, base, setting } = m;
    const y = base + grade * len / 2;
    const mid = z - len / 2;
    const baseMesh = new Blocks();
    if (m.kind === 'ice') {
      // Follow the terrain triangles all the way through the bank. The
      // downhill edge is darker and the white skates run across the fall.
      const at = (u: number, d: number, dy = 0.026): Point =>
        [x + u, c.hf.heightAt(x + u, z - d) + dy, z - d];
      for (let d = 0; d < len; d++) for (let u = -w; u < w; u++) {
        const edge = u === -w || u === w - 1;
        const tint = edge ? B.blue : m.crossSlope * (u + 0.5) < 0 ? 0x4cc2f4 : 0x82d8f7;
        baseMesh.quad(tint, at(u, d), at(u + 1, d), at(u + 1, d + 1), at(u, d + 1));
      }
      for (let d = 2; d <= len - 4; d += 4) {
        const x0 = ((d * 3) % 9 - 4) * 0.9;
        const dir = m.crossSlope < 0 ? 1 : -1;
        for (const u of [x0, x0 + 0.46]) {
          const a = u - dir * 1.5, b = u + dir * 1.5;
          baseMesh.quad(B.white, at(a, d, 0.065), at(a + 0.18, d, 0.065),
            at(b + 0.18, d + 2, 0.065), at(b, d + 2, 0.065));
        }
      }
      group.add(baseMesh.mesh(material));
      continue;
    }
    if (m.kind === 'belt') {
      baseMesh.box(B.navy, 0, -0.05, 0, w * 2, 0.18, len);
      for (const sign of [-1, 1]) {
        baseMesh.box(B.yellow, sign * (w - 0.13), 0.055, 0, 0.26, 0.025, len);
      }
      // Chevron rows travel at the same metres per second as the tyre contact.
      for (let j = 0; j < 6; j++) {
        const row = new Blocks();
        row.box(0x287a98, 0, 0.052, 0, 1.91, 0.012, len - 0.4);
        const edge = Math.floor((len / 2 - 1.4) / 4) * 4;
        for (let i = -edge; i <= edge; i += 4) for (const side of [-1, 1]) {
          row.box(B.white, 0, 0.075, i + 0.45 * side, 0.24, 0.02, 1.38, -Math.sign(setting) * side * 0.72);
        }
        const mesh = place(row, x, y, mid, grade);
        updates.push(t => {
          const u = ((2 * j + t * setting + 1) % (2 * w) + 2 * w) % (2 * w) - w;
          mesh.position.x = x + u;
          mesh.scale.x = Math.min(1, w - Math.abs(u));
        });
      }
      place(baseMesh, x, y, mid, grade);
      continue;
    }
    const pivot = m.kind === 'seesaw';
    if (pivot) {
      baseMesh.box(B.navy, 0, 0.06, 0, 2 * w + 1.6, 0.24, 4.2);
      for (const side of [-1, 1]) {
        const u = side * (w + 0.34);
        baseMesh.box(B.yellow, u, setting / 2, 0, 0.55, setting, 0.8);
        baseMesh.box(B.navy, u, setting, 0, 0.75, 0.72, 0.72, 0);
      }
      place(baseMesh, x, y, mid, grade);
    }
    m.boards.forEach(({ deck }, i) => {
      const slab = new Blocks();
      const length = deck.len * 2 - 0.06;
      slab.box(B.navy, 0, -0.22, 0, 2 * w, 0.39, length);
      slab.box(pivot ? B.blue : i % 2 ? B.pale : B.white, 0, -0.05, 0, 2 * w, 0.1, length);
      for (const side of [-1, 1]) {
        slab.box(pivot ? B.white : B.coral, side * (w - 0.24), 0.015, 0, 0.44, 0.025, length);
      }
      if (pivot) {
        slab.box(B.yellow, 0, 0.025, 0, 2 * w, 0.045, 1.2);
        for (const side of [-1, 1]) for (const j of [-8, -5, 5, 8]) {
          slab.box(B.white, side * 0.69, 0.026, j, 1.7, 0.03, 0.32, -side * 0.52);
        }
      } else {
        slab.box(B.navy, 0, 0.01, deck.len - 0.18, 2 * w, 0.02, 0.25);
        for (let j = -3; j <= 3; j++) slab.box(B.yellow, j, 0.03, deck.len - 0.18, 0.44, 0.02, 0.25);
      }
      const mesh = place(slab, deck.x, deck.y0, deck.z, deck.slope);
      updates.push(() => {
        mesh.position.y = deck.y0;
        mesh.rotation.x = Math.atan(deck.slope);
        mesh.scale.z = Math.hypot(1, deck.slope);
      });
      if (!pivot) {
        const flash = new Blocks();
        for (const side of [-1, 1]) flash.box(B.coral, 0, 0.028, 0, 0.4, 0.03, 4.8, side * 0.95);
        const warning = place(flash, deck.x, deck.y0, deck.z, grade);
        updates.push(t => {
          const delay = panelDelay(m, i, t);
          warning.visible = delay < 0.6 && delay > -0.45;
          warning.position.y = deck.y0;
        });
      }
    });
  }
  return (time: number) => { for (const update of updates) update(time); };
}

function structures(c: Course, group: Group, material: MeshBasicNodeMaterial) {
  const chunks = new Map<number, Blocks>();
  const section = (z: number) => {
    const k = Math.floor(-z / 100);
    if (!chunks.has(k)) chunks.set(k, new Blocks());
    return chunks.get(k)!;
  };
  for (const d of c.decks) {
    if (d.moving) continue;
    const b = section(d.z);
    if (d.kind === 'ramp') { kicker(b, d); continue; }
    b.box(B.white, d.x, d.y0 - 1, d.z, d.halfW * 2, 2, d.len * 2, d.rotY, d.slope);
    for (const s of [-1, 1]) b.box(B.blue, d.x + s * (d.halfW - 0.1), d.y0 + 0.012, d.z, 0.18, 0.02, d.len * 2, d.rotY, d.slope);
    if (d.name === 'Rail approach') {
      for (const f of [-3, 0, 3]) for (const side of [-1, 1]) {
        const at = (u: number, l: number): Point => [d.x + u, d.y0 + d.slope * l + 0.03, d.z - d.cos * l];
        const w = side * 0.68;
        b.quad(B.blue, at(w, f - 0.7), at(0, f + 0.1), at(0, f + 0.7), at(w, f - 0.1));
      }
    }
  }
  // On bridges the marks follow both the deck and its two raised edges.
  // Use the collision rails' own slope so the paint never hangs over a gap.
  for (const gap of c.gaps) {
    if (!gap.crossing) continue;
    for (const landing of [false, true]) {
      const z = landing ? gap.zBot - 1.5 : gap.zTop + 9;
      const color = landing ? B.green : B.yellow;
      const b = section(z);
      for (const rail of c.railsNear(z)) {
        if (z > rail.maxZ || z < rail.minZ || Math.abs(rail.pts[0] - gap.x) > gap.halfW + 1) continue;
        const a = rail.pts, end = a.length - 3;
        const grade = (a[end + 1] - a[1]) / (a[2] - a[end + 2]);
        const y = a[1] + grade * (a[2] - z);
        b.box(color, a[0], y + 0.045, z, rail.halfWidth * 2 + 0.04, 0.06, 2.1, 0, grade);
        if (gap.crossing === 'bridge' && a[0] < gap.x) {
          b.box(color, gap.x, y - 0.69, z, 7, 0.045, 1.2, 0, grade);
        }
      }
    }
  }
  for (const o of c.colliders) {
    const b = section(o.z);
    if (o.kind === 'box') {
      const yaw = Math.atan2(o.sin, o.cos);
      const rail = o.name === 'parapet';
      b.box(o.name === 'cairn' ? B.coral : B.white, o.x, (o.y0 + o.y1) / 2, o.z, o.halfX * 2, o.y1 - o.y0, o.halfZ * 2, yaw, o.shear);
      if (o.name === 'gate') {
        b.box(B.green, o.x, o.y0 + 1.65, o.z, o.halfX * 2 + 0.06, 0.9, o.halfZ * 2 + 0.06, yaw);
      }
      if (rail || o.name === 'gate' || o.name === 'cairn') {
        b.box(rail ? B.blue : o.name === 'gate' ? B.green : B.yellow, o.x, o.y1 - 0.06, o.z,
          o.halfX * 2 + 0.02, rail ? 0.2 : 0.16, o.halfZ * 2 + 0.01, yaw, o.shear);
      }
    } else if (o.kind === 'cyl') {
      const prof = o.prof ?? [[0, o.r], [o.y1 - o.y0, o.r]];
      let y = o.y0, r = prof[0][1];
      for (const [dy, next] of prof) {
        const top = (o.foot ?? o.y0) + dy;
        b.drum(o.x, o.z, y, top, r, next, B.white);
        y = top; r = next;
      }
      b.drum(o.x, o.z, y - 0.5, y, r + 0.03, r + 0.03, B.blue);
      b.drum(o.x, o.z, y, y, r, o.roofR ?? 0, B.white);
      if (o.roof !== undefined) {
        b.drum(o.x, o.z, o.roof, y, o.roofR!, o.roofR!, B.edge);
        b.drum(o.x, o.z, o.roof, o.roof, o.roofR!, 0, B.white);
      }
    }
  }
  // Gate triggers are open above the posts. A lintel would imply a solid overhead obstacle.
  for (const w of c.wallBays) {
    const b = section(w.z);
    const y = w.y + w.shear * w.len / 2, z = w.z - w.len / 2;
    b.box(B.white, w.x + 3.25, y + 5.69, z, 5.5, 14, w.len, 0, w.shear);
    b.box(B.edge, w.x + 0.85, y + 13.3, z, 0.68, 1.4, w.len, 0, w.shear);
    b.box(B.blue, w.x + 0.85, y + 13.86, z, 0.71, 0.28, w.len, 0, w.shear);
    b.box(B.blue, w.x + 0.48, y + 3.8, z, 0.07, 1.1, w.len, 0, w.shear);
  }
  for (const b of chunks.values()) group.add(b.mesh(material));
}

function runMarkings(c: Course, material: MeshBasicNodeMaterial) {
  const b = new Blocks();
  const stripe = (paint: number, x: number, z: number, w: number, length: number) => {
    const at = (x: number, z: number): Point => [x, c.hf.heightAt(x, z) + 0.036, z];
    for (let i = x - w / 2; i < x + w / 2; i++) {
      b.quad(paint, at(i, z), at(i + 1, z), at(i + 1, z - length), at(i, z - length));
    }
  };
  for (const item of parkItems(c)) {
    if (item.kind === 'hurdle' || item.kind === 'duck' || item.kind === 'spring' || item.kind === 'shutter') {
      stripe(B.yellow, item.x, item.z + (item.kind === 'spring' ? 7 : downhillBarLead), 7, 1);
    }
  }
  for (let j = 0; j < stations.length; j++) {
    const { x, z } = startAt(j);
    if (j === 12) for (const row of stoneRows) {
      stripe(B.yellow, x, z - row.distance + row.lead, 6, 1);
      stripe(B.green, x + row.opening, z - row.distance + 1.5, 3, 3);
    }
    if (j === 16) {
      let from = { dx: 0, distance: 0 };
      for (const pier of piers) {
        const span = pier.distance - from.distance;
        for (let m = 5; m <= span; m += 5) {
          const t = 0.5 - 0.5 * Math.cos(Math.PI * m / span);
          stripe(B.blue, x + from.dx + (pier.dx - from.dx) * t, z - from.distance - m, 1, 1.8);
        }
        from = pier;
      }
    }
    stripe(B.blue, x, z, 7, 0.25);
    for (let i = -20; i < 20; i++) {
      for (let k = 0; k < 2; k++) stripe((i + k) % 2 ? B.navy : B.white, x + i + 0.5, z - runLength - k, 1, 1);
    }
  }
  return b.mesh(material);
}

// At rider height a low step or a rounded crest disappears against the grid.
// Follow the actual terrain triangles so these markings stay on the riding surface at any size.
function terrainPaint(b: Blocks, c: Course, spot: TestSpot) {
  const { x, z, piece } = spot;
  const at = (u: number, d: number): Point => [x + u, c.hf.heightAt(x + u, z - d) + 0.028, z - d];
  const stripe = (paint: number, left: number, right: number, start: number, end: number) => {
    if (left > right) [left, right] = [right, left];
    for (let i = start; i < end; i++) {
      const j = Math.min(i + 1, end);
      b.quad(paint, at(left, i), at(right, i), at(right, j), at(left, j));
    }
  };
  const edges = (width: number, length: number) => {
    stripe(B.blue, -width, -width + 0.28, 0, length);
    stripe(B.blue, width - 0.28, width, 0, length);
  };
  switch (piece) {
    case 'steps':
      for (let i = 5; i <= 20; i += 5) stripe(B.blue, -4, 4, i - 1, i + 0.35);
      break;
    case 'rollers':
      edges(4, 66);
      for (let i = 11; i <= 55; i += 22) {
        stripe(B.blue, -4, 4, i - 1, i + 1);
        stripe(B.pale, -3.7, 3.7, i + 1, i + 10);
      }
      break;
    case 'pipe': case 'bank':
      for (const side of piece === 'pipe' ? [-1, 1] : [1]) {
        stripe(B.blue, side * 6.5, side * 7, 0, 66);
        stripe(B.edge, side * 1, side * 1.28, 0, 66);
        for (let d = 12; d <= 54; d += 7) {
          for (let u = 2; u < 7; u++) stripe(B.blue, side * u, side * (u + 1), d, d + 0.28);
        }
      }
      break;
    case 'drop': edges(5, 64); break;
    case 'gap': {
      const landing = 12 + dimension(spot);
      stripe(B.green, -4, 4, landing, landing + 1.5);
      edges(4, landing);
      break;
    }
    case 'rail': case 'curve': case 'twin':
      for (let i = 0; i < 10; i++) for (const sign of [-1, 1]) {
        const w = sign * (1.8 - i * 0.12);
        b.quad(B.blue, at(w, i), at(w + sign * 0.2, i), at(w + sign * 0.08, i + 1), at(w - sign * 0.12, i + 1));
      }
      break;
    case 'ledge': edges(2, 10); break;
  }
}

function markings(c: Course, spots: TestSpot[], material: MeshBasicNodeMaterial, overhead: boolean) {
  const b = new Blocks();
  for (const spot of spots) {
    const { x, z, piece } = spot;
    const start = yardStart(spot.index).z;
    // The centre dashes leave room to see the tyres and the shadows underneath.
    for (let j = 0; j < spot.approach - 2; j += 2) {
      for (const sign of [-1, 1]) b.box(B.blue, x + sign * 1.6, 0.012, start - j, 0.13, 0.018, 1.16);
    }
    for (const sign of [-1, 1]) {
      b.box(B.blue, x + sign * 2.6, 0.012, start, 2, 0.018, 0.24);
      b.box(B.blue, x + sign * 3.6, 0.012, start - 0.5, 0.2, 0.018, 1.25);
    }
    const bands: number[] = [];
    if (piece === 'steps') bands.push(z + 2);
    if (piece === 'hurdle' || piece === 'duck' || piece === 'spring' || piece === 'manual' || piece === 'shutter') bands.push(z + 7);
    if (spot.extra === 'hurdle' || spot.extra === 'duck') bands.push(z + spot.approach / 2 + 6);
    for (const line of bands) {
      const h = line < z ? 0.055 : 0.018;
      b.box(B.yellow, x, h, line, 7, 0.018, 1.2);
      for (let j = -3; j <= 3; j++) b.box(B.navy, x + j, h + 0.013, line, 0.26, 0.016, 1.1, -0.44);
    }
    if (piece === 'drop' || piece === 'brake') {
      b.box(B.yellow, x, 0.016, z + 0.65, 9, 0.018, 1.2);
    }
    if (spot.zone) {
      const { z: centre, length } = spot.zone;
      b.box(B.green, x, 0.012, centre, 8, 0.018, length);
      for (const sign of [-1, 1]) {
        b.box(B.white, x, 0.023, centre + sign * (length / 2 - 0.24), 8, 0.018, 0.35);
        b.box(B.white, x + sign * 3.8, 0.023, centre, 0.32, 0.018, length);
      }
      b.box(B.white, x, 0.026, centre, 2, 0.018, 0.2);
      b.box(B.white, x, 0.026, centre, 0.2, 0.018, 2);
    }
    terrainPaint(b, c, spot);
  }
  if (overhead) return b.mesh(material);
  for (const z of [60, yardEnd]) {
    for (let x = -116; x <= 66; x += 4) b.box(B.coral, x, 0.012, z, 1.4, 0.018, 2.5, -0.48);
  }
  for (const x of [-117, 67]) {
    for (let z = yardEnd; z <= 60; z += 4) b.box(B.coral, x, 0.012, z, 2.5, 0.018, 1.4, 0.48);
  }
  return b.mesh(material);
}

export class Whitebox {
  readonly scene = new Scene();
  private ground: MeshBasicNodeMaterial;
  protected blocks: MeshBasicNodeMaterial;
  protected objects = new Group();
  private items?: ParkItems;
  private animateSurfaces?: (time: number) => void;

  constructor(sun: SunMap, private overhead = false) {
    this.ground = blockSurface(sun, true, overhead);
    this.blocks = blockSurface(sun, false);
    this.scene.backgroundNode = mix(col(B.horizon), col(B.sky), smoothstep(0, 0.42, positionLocal.normalize().y));
    if (!overhead) this.scene.fog = new Fog(B.horizon, 43, 145);
    this.scene.add(this.objects);
  }

  setCourse(c: Course, spots: TestSpot[]) {
    for (const mesh of this.objects.children) (mesh as Mesh).geometry.dispose();
    this.objects.clear();
    if (this.items) {
      this.scene.remove(this.items.group);
      this.items.dispose();
    }
    this.items = new ParkItems(c);
    this.scene.add(this.items.group);
    for (let r = 0; r < c.hf.nz - 1; r += 100) {
      this.objects.add(floor(c, r, Math.min(r + 100, c.hf.nz - 1), this.ground));
    }
    structures(c, this.objects, this.blocks);
    this.animateSurfaces = surfaceMeshes(c, this.objects, this.blocks);
    this.objects.add(spots.length ? markings(c, spots, this.blocks, this.overhead) : runMarkings(c, this.blocks));
  }

  update(time: number, z: number) {
    this.animateSurfaces?.(time);
    this.items?.update(time, z);
  }
}

/** A separate orthographic view keeps a draft, including its moving pieces, out of the paused ride. */
export class Workbench extends Whitebox {
  readonly cam = new OrthographicCamera(-1, 1, 1, -1, 0.1, 260);
  readonly focus = new Vector3();
  private span = 0;

  constructor(sun: SunMap) { super(sun, true); }

  show({ course, spots }: Yard, path: GhostTrack, previous?: GhostTrack) {
    this.setCourse(course, spots);
    const spot = spots[0];
    const { x, z } = course.start;
    const last = previous?.samples.at(-1);
    const end = Math.min(path.samples.at(-1)!.z, spot.end, Math.max(last?.z ?? z, z - 95), ...spot.targets.map(t => t.z));
    this.span = z - end;
    // View the approach from the rideable side so the wall cannot hide the ramp or either path.
    const wall = spot.piece === 'wall';
    this.focus.set(wall ? (x + course.wallX(spot.z)) / 2 : x, 1, (z + end) / 2);
    this.cam.position.copy(this.focus).add(new Vector3(wall ? -70 : 70, 51, 40));
    this.cam.lookAt(this.focus);
    this.update(0, this.focus.z);
    const trace = new Blocks();
    const draw = (track: GhostTrack, color: number, shift: number) => {
      let at = Infinity;
      for (const p of track.samples) {
        if (p.z < end - 5 || p.z > z + 1 || !inLane(spot, p.x)) break;
        if (at - p.z < 1.25) continue;
        at = p.z;
        trace.box(color, p.x, p.y + 0.35 + shift, p.z, 0.36, 0.36, 0.52, p.h);
      }
    };
    draw(path, B.coral, 0);
    if (previous) draw(previous, B.blue, 0.34);
    const mesh = trace.mesh(this.blocks);
    mesh.layers.disable(LAYER_CASTER);
    this.objects.add(mesh);
  }

  frame(panel: DOMRect) {
    const width = innerWidth, height = innerHeight;
    const below = panel.width > width * 0.74;
    const left = below ? 0 : panel.right;
    const bottom = below ? panel.top : height;
    const scale = Math.max((this.span * 0.89 + 15) / (width - left), (this.span * 0.28 + 18) / bottom) * 1.08;
    const cx = (width + left) / 2, cy = bottom * 0.52;
    this.cam.left = -cx * scale;
    this.cam.right = (width - cx) * scale;
    this.cam.top = cy * scale;
    this.cam.bottom = (cy - height) * scale;
    this.cam.updateProjectionMatrix();
  }
}
