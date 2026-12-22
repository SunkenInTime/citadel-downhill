// Old Town, the parasols and the needle, drawn from the same data the tyres meet. Blue roofs carry a
// bike. The tall houses' gold ones do not.
import { Group, type Mesh, type MeshBasicNodeMaterial } from 'three/webgpu';
import { BLOCKOUT as B } from '../config/whitebox';
import type { Course } from '../world/Course';
import { parkItems, type ParkItem } from '../world/course/parkItems';
import { houses, type House } from '../world/course/town';
import { Blocks } from './Whitebox';

type P = [number, number, number];
const walls = [0xfdf9f0, 0xf6eee2, 0xeef1fa, 0xfbf3e4], roof = 0x3d6fdc, roofShade = 0x3260c6, gold = 0xe9b13c, goldShade = 0xd99a2c;
const glass = 0x2b3f7a, trim = 0xffffff, stone = 0xcfd6ea, red = 0xe8412f, cream = 0xfff4d6;

function house(b: Blocks, h: House) {
  // u right, f down the street from the centre, v up from the ground there.
  const at = (u: number, f: number, v: number): P => [h.x + u, h.y + h.grade * f + v, h.z - f];
  const { w, l } = h, wall = walls[Math.floor(h.tint * walls.length)];
  const side = (s: number, f0: number, f1: number, v0: number, v1: number, hex: number, out = 0) =>
    b.quad(hex, at(s * (w + out), f0, v0), at(s * (w + out), f1, v0), at(s * (w + out), f1, v1), at(s * (w + out), f0, v1));
  const end = (s: number, u0: number, u1: number, v0: number, v1: number, hex: number, out = 0) =>
    b.quad(hex, at(u0, s * (l + out), v0), at(u1, s * (l + out), v0), at(u1, s * (l + out), v1), at(u0, s * (l + out), v1));
  const window = (put: typeof side, s: number, mid: number, v: number, half: number, high: number) => {
    put(s, mid - half - 0.16, mid + half + 0.16, v - 0.16, v + high + 0.2, trim, 0.03);
    put(s, mid - half, mid + half, v, v + high, glass, 0.06);
    put(s, mid - half - 0.3, mid + half + 0.3, v - 0.34, v - 0.16, gold, 0.12);
  };
  for (const s of [-1, 1]) {
    side(s, -l, l, -6, h.h, wall);
    end(s, -w, w, -6, h.h, wall);
    side(s, -l, l, -6, 0.7, stone, 0.08);
    end(s, -w, w, -6, 0.7, stone, 0.08);
    for (let v = 1.7; v < h.h - 1.6; v += 3.4) {
      for (const f of [-8.6, -2.9, 2.9, 8.6]) window(side, s, f, v, 0.62, 1.75);
      for (const u of [-2.9, 2.9]) window(end, s, u, v, 0.62, 1.75);
    }
  }
  const W = w + 0.5, L = l + 0.1, top = h.h + h.ridge;
  if (h.tall) {
    const peak = at(0, 0, h.h + 6.5);
    const c = [at(-W, -L, h.h), at(W, -L, h.h), at(W, L, h.h), at(-W, L, h.h)];
    c.forEach((p, i) => b.quad(i % 2 ? goldShade : gold, p, c[(i + 1) % 4], peak, peak));
    return;
  }
  // The two faces of the roof, course by course, exactly where the decks are.
  const rows = 8;
  for (const s of [-1, 1]) for (let i = 0; i < rows; i++) {
    const f0 = s * L * i / rows, f1 = s * L * (i + 1) / rows, v = (f: number) => top - h.ridge * Math.abs(f) / L;
    b.quad(i % 2 ? roof : roofShade, at(-W, f0, v(f0)), at(W, f0, v(f0)), at(W, f1, v(f1)), at(-W, f1, v(f1)));
    for (const e of [-1, 1]) b.quad(trim, at(e * W, f0, v(f0) + 0.02), at(e * (W - 0.35), f0, v(f0) + 0.02), at(e * (W - 0.35), f1, v(f1) + 0.02), at(e * W, f1, v(f1) + 0.02));
  }
  b.quad(trim, at(-W, -0.3, top + 0.02), at(W, -0.3, top + 0.02), at(W, 0.3, top + 0.02), at(-W, 0.3, top + 0.02));
  for (const s of [-1, 1]) {
    b.quad(wall, at(s * w, -l, h.h), at(s * w, l, h.h), at(s * w, 0, top), at(s * w, 0, top));
    b.quad(trim, at(-W, s * L, h.h - 0.3), at(W, s * L, h.h - 0.3), at(W, s * L, h.h + 0.03), at(-W, s * L, h.h + 0.03));
  }
}

/** A striped parasol: the dome is the surface that throws the bike back up. Its top is the origin. */
function parasol(i: ParkItem, ground: number) {
  const b = new Blocks(), r = i.r!, sag = i.sag!, slices = 16, rings = 4;
  const at = (a: number, k: number, drop = 0): P => [Math.cos(a) * r * k, -sag * k * k - drop, Math.sin(a) * r * k];
  for (let s = 0; s < slices; s++) {
    const a = s / slices * Math.PI * 2, z = (s + 1) / slices * Math.PI * 2, hex = s % 2 ? red : cream;
    for (let k = 0; k < rings; k++) b.quad(hex, at(a, k / rings), at(z, k / rings), at(z, (k + 1) / rings), at(a, (k + 1) / rings));
    b.quad(hex, at(a, 1), at(z, 1), at((a + z) / 2 + 0.05, 1, r * 0.16), at((a + z) / 2 - 0.05, 1, r * 0.16));
  }
  const pole = Math.max(0.12, r * 0.035), high = i.y! - ground;
  b.box(gold, 0, -high / 2 - 0.1, 0, pole * 2, high, pole * 2);
  b.drum(0, 0, 0, r * 0.12, r * 0.06, 0.02, gold);
  return b;
}

export class TownView {
  readonly group = new Group();
  private canvases: { i: ParkItem; mesh: Mesh }[] = [];

  constructor(c: Course, material: MeshBasicNodeMaterial) {
    // One mesh per row, so whatever is behind the rider is not drawn.
    const rows = new Map<number, Blocks>();
    for (const h of houses(c)) {
      if (!rows.has(h.z)) rows.set(h.z, new Blocks());
      house(rows.get(h.z)!, h);
    }
    const marks = new Blocks();
    for (const i of parkItems(c)) {
      const y = c.hf.heightAt(i.x, i.z);
      if (i.kind === 'canvas') {
        const mesh = parasol(i, y).mesh(material);
        mesh.position.set(i.x, i.y!, i.z);
        this.canvases.push({ i, mesh });
        this.group.add(mesh);
      } else if (i.kind === 'needle') {
        // Gold on the inside of both towers, and arrows on the ground that lead in.
        for (const s of [-1, 1]) marks.box(B.yellow, i.x + s * (i.r! + 0.12), y + 2.1, i.z, 0.16, 4.4, 0.5);
        for (let k = 0; k < 5; k++) for (const s of [-1, 1]) {
          const z = i.z + 6 + k * 5, h = (x: number, dz: number): P => [x, c.hf.heightAt(x, z + dz) + 0.06, z + dz];
          marks.quad(B.yellow, h(i.x, -0.9), h(i.x, -0.1), h(i.x + s * 1.3, 0.9), h(i.x + s * 1.3, 0.1));
        }
      }
    }
    for (const b of rows.values()) this.group.add(b.mesh(material));
    if (marks.positions.length) this.group.add(marks.mesh(material));
  }

  update(time: number) {
    for (const { i, mesh } of this.canvases) {
      const age = i.hit < 0 ? 9 : time - i.hit;
      // It gives under the wheels, then snaps back.
      const dip = age >= 0 && age < 0.7 ? Math.exp(-age * 6) * Math.cos(age * 22) : 0;
      mesh.position.y = i.y! - dip * i.r! * 0.13;
      mesh.scale.set(1 + dip * 0.05, 1 + dip * 0.5, 1 + dip * 0.05);
    }
  }
}
