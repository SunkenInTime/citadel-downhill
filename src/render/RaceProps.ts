// The playground's bars, pads, shields and falling bridges, standing on the mountain.
import { Group, type Mesh } from 'three/webgpu';
import { BLOCKOUT as B } from '../config/whitebox';
import type { Course } from '../world/Course';
import { downhillBarLead, parkItems } from '../world/course/parkItems';
import { ParkItems } from './ParkItems';
import { LAYER_DYNAMIC, type SunMap } from './tsl/sunVisibility';
import { Blocks, blockSurface, surfaceMeshes } from './Whitebox';

export class RaceProps {
  readonly group = new Group();
  private items: ParkItems;
  private floors = new Group();
  private animate: (time: number) => void;
  private material;

  constructor(c: Course, sun: SunMap) {
    this.material = blockSurface(sun, false);
    this.items = new ParkItems(c, 300, true);
    this.animate = surfaceMeshes(c, this.floors, this.material);
    const b = new Blocks();
    // Hop or crouch at the yellow line, as in the sandbox.
    for (const i of parkItems(c)) {
      if (i.kind !== 'hurdle' && i.kind !== 'duck' && i.kind !== 'shutter') continue;
      const z = i.z + downhillBarLead, half = i.kind === 'hurdle' ? 4 : 5.5;
      const at = (x: number, z: number): [number, number, number] => [x, c.hf.heightAt(x, z) + 0.05, z];
      for (let u = -half; u < half; u++) b.quad(B.yellow, at(i.x + u, z), at(i.x + u + 1, z), at(i.x + u + 1, z - 1), at(i.x + u, z - 1));
    }
    this.floors.add(b.mesh(this.material));
    this.group.add(this.items.group, this.floors);
    this.group.traverse(o => { if ((o as Mesh).isMesh) o.layers.enable(LAYER_DYNAMIC); });
    this.group.updateMatrixWorld(true);
  }

  update(time: number, z: number) {
    this.items.update(time, z);
    this.animate(time);
    this.group.updateMatrixWorld();
  }

  dispose() {
    this.items.dispose();
    this.floors.traverse(o => (o as Mesh).geometry?.dispose());
    this.material.dispose();
  }
}
