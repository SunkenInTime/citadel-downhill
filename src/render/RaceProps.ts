// The playground's bars, pads, shields and falling bridges, standing on the mountain.
import { Group, type Mesh } from 'three/webgpu';
import { BLOCKOUT as B } from '../config/whitebox';
import type { Course } from '../world/Course';
import { raceGaps } from '../world/course/race';
import { fork, offTrack, RACE, raceLength, tracks, trackBend, trackSlope, type Track } from '../world/course/raceTrack';
import { TOWN } from '../world/course/town';
import { downhillBarLead, parkItems } from '../world/course/parkItems';
import { ParkItems } from './ParkItems';
import { LAYER_DYNAMIC, type SunMap } from './tsl/sunVisibility';
import { TownView } from './TownView';
import { Blocks, blockSurface, surfaceMeshes } from './Whitebox';

/** A board on two posts beside the track, facing the riders. `turn` is the way its arrows point: 1 right, -1 left, 0 straight on. */
function board(b: Blocks, c: Course, t: Track, d: number, w: number, turn: number, color: number, size = 1) {
  const m = trackSlope(t, d), n = Math.hypot(1, m), x = t.x(d) + w * n, z = RACE.z0 - d;
  // Right of travel, and back up the track toward whoever is coming.
  const rx = 1 / n, rz = m / n, bx = -m / n, bz = 1 / n;
  const y = c.hf.heightAt(x, z), W = 2.1 * size, H = 1.05 * size, mid = y + 1.1 + H;
  const at = (u: number, v: number, out: number): [number, number, number] => [x + rx * u + bx * out, mid + v, z + rz * u + bz * out];
  const face = (hex: number, u0: number, u1: number, v0: number, v1: number, out: number, lean = 0) =>
    b.quad(hex, at(u0, v0, out), at(u1, v0, out), at(u1 + lean, v1, out), at(u0 + lean, v1, out));
  for (const side of [-1, 1]) face(B.navy, side * W * 0.7 - 0.13, side * W * 0.7 + 0.13, -H - 1.6, -H, 0);
  face(B.navy, -W - 0.12, W + 0.12, -H - 0.12, H + 0.12, 0);
  face(color, -W, W, -H, H, 0.05);
  if (!turn) for (const v of [-0.75, 0]) for (const side of [-1, 1]) {
    const s = side * 0.95 * size, th = 0.36 * size, lo = v * size, hi = lo + 0.5 * size;
    b.quad(B.white, at(s, lo, 0.1), at(0, hi, 0.1), at(0, hi + th, 0.1), at(s, lo + th, 0.1));
  }
  else for (const k of [-0.95, 0.15]) for (const up of [-1, 1]) {
    const u = k * size * turn, tip = 0.8 * size * turn, th = 0.42 * size;
    b.quad(B.white, at(u, up * 0.78 * H, 0.1), at(u + th, up * 0.78 * H, 0.1), at(u + tip + th, 0, 0.1), at(u + tip, 0, 0.1));
  }
}

function signs(b: Blocks, c: Course) {
  for (const t of tracks) {
    let last = -99;
    for (let d = Math.max(30, t.from + 25); d < Math.min(raceLength, t.to - 12); d += 2) {
      const bend = trackBend(t, d);
      if (Math.abs(bend) < 0.013 || (d > TOWN.from - 40 && d < TOWN.to + 60) || d - last < 13) continue;
      const w = -Math.sign(bend) * (t.half(d) + 3);
      // At the fork the outside of one road is the middle of the other.
      if (offTrack(t.x(d) + w * Math.hypot(1, trackSlope(t, d)), RACE.z0 - d) < 2) continue;
      last = d;
      // On the outside of the bend, where a rider who misses it would go.
      board(b, c, t, d, w, Math.sign(bend), B.coral);
    }
  }
  board(b, c, tracks[1], fork.from + 48, tracks[1].half(0) + 3, 1, B.blue, 1.5);
  board(b, c, tracks[0], fork.from + 40, -tracks[0].half(fork.from + 40) - 4, 0, B.yellow, 1.5);
}

export class RaceProps {
  readonly group = new Group();
  private items: ParkItems;
  private town: TownView;
  private floors = new Group();
  private animate: (time: number) => void;
  private material;

  constructor(c: Course, sun: SunMap) {
    this.material = blockSurface(sun, false);
    this.items = new ParkItems(c, 300, true);
    this.animate = surfaceMeshes(c, this.floors, this.material);
    this.town = new TownView(c, this.material);
    this.floors.add(this.town.group);
    const b = new Blocks();
    // Hop or crouch at the yellow line, as in the sandbox.
    for (const i of parkItems(c)) {
      if (i.kind !== 'hurdle' && i.kind !== 'duck' && i.kind !== 'shutter') continue;
      const z = i.z + downhillBarLead, half = i.kind === 'hurdle' ? 4 : 5.5;
      const at = (x: number, z: number): [number, number, number] => [x, c.hf.heightAt(x, z) + 0.05, z];
      for (let u = -half; u < half; u++) b.quad(B.yellow, at(i.x + u, z), at(i.x + u + 1, z), at(i.x + u + 1, z - 1), at(i.x + u, z - 1));
    }
    for (const g of raceGaps) for (const [from, to, color] of [[-2.2, -0.4, B.yellow], [g.len + 1, g.len + 3, B.green]] as const) {
      const at = (w: number, d: number): [number, number, number] => { const x = tracks[0].x(g.d) + w, z = RACE.z0 - g.d - d; return [x, c.hf.heightAt(x, z) + 0.06, z]; };
      for (let w = -6; w < 6; w++) for (let k = from; k < to; k += 0.6) b.quad(color, at(w, k), at(w + 1, k), at(w + 1, k + 0.6), at(w, k + 0.6));
    }
    signs(b, c);
    // The rail's blue cap, as in the sandbox: blue stone is stone you can ride.
    for (const r of c.rails) if (r.name === 'High Line') for (let i = 0; i + 5 < r.pts.length; i += 3) {
      const [x0, y0, z0, x1, y1, z1] = r.pts.slice(i, i + 6), w = r.halfWidth;
      b.quad(B.blue, [x0 - w, y0 + 0.03, z0], [x0 + w, y0 + 0.03, z0], [x1 + w, y1 + 0.03, z1], [x1 - w, y1 + 0.03, z1]);
    }
    this.floors.add(b.mesh(this.material));
    this.group.add(this.items.group, this.floors);
    this.group.traverse(o => { if ((o as Mesh).isMesh) o.layers.enable(LAYER_DYNAMIC); });
    this.group.updateMatrixWorld(true);
  }

  update(time: number, z: number) {
    this.items.update(time, z);
    this.animate(time);
    this.town.update(time);
    this.group.updateMatrixWorld();
  }

  dispose() {
    this.items.dispose();
    this.floors.traverse(o => (o as Mesh).geometry?.dispose());
    this.material.dispose();
  }
}
