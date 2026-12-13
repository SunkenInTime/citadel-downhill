// The flight planner uses a few mutable vector operations. Positions and
// pose angles pass straight through to Roblox's editable swallow mesh.
class Vector3 {
  constructor(public x = 0, public y = 0, public z = 0) {}
  set(x: number, y: number, z: number) {
    this.x = x; this.y = y; this.z = z;
    return this;
  }
  copy(other: Vector3) { return this.set(other.x, other.y, other.z); }
  clone() { return new Vector3(this.x, this.y, this.z); }
  addScaledVector(p: Vector3, k: number) {
    return this.set(this.x+p.x*k, this.y+p.y*k, this.z+p.z*k);
  }
  sub(p: Vector3) { return this.addScaledVector(p,-1); }
  add(p: Vector3) { return this.addScaledVector(p,1); }
  multiplyScalar(n: number) { return this.set(this.x*n, this.y*n, this.z*n); }
  divideScalar(n: number) { return this.multiplyScalar(1/n); }
}
