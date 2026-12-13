// Data-only replacement for Three's scene graph. The geometry recipes and
// the animation closures that mutate these transforms stay in Whitebox.ts.
type Point = [number, number, number];
type MeshBasicNodeMaterial = number;
class Axis {
  constructor(public x = 0, public y = 0, public z = 0) {}
  set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; }
}
class Group {
  children: Blocks[] = [];
  add(mesh: Blocks) { this.children.push(mesh); }
}
class Blocks {
  faces: [number, Point, Point, Point, Point][] = [];
  visible = true;
  position = new Axis();
  rotation = new Axis();
  scale = new Axis(1,1,1);
  mesh(_material: MeshBasicNodeMaterial) { return this; }
  quad(hex: number, a: Point, b: Point, c: Point, d: Point) {
    this.faces.push([hex, a, b, c, d]);
  }
  // GEOMETRY
}

export function build(c: Course, spots: TestSpot[], overhead = false) {
  const statics = new Group(), movers = new Group();
  structures(c, statics, 0);
  const animate = surfaceMeshes(c, movers, 0);
  statics.add(spots.length ? markings(c, spots, 0, overhead) : runMarkings(c, 0));
  return { statics: statics.children, movers: movers.children, animate };
}
