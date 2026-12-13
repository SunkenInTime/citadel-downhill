// Data-only adapters for CameraDirector. The client applies this pose to CurrentCamera.
export class Vector3 {
  order = 'YXZ';
  constructor(public x = 0, public y = 0, public z = 0) {}
  set(x: number, y: number, z: number, _order?: string) {
    this.x = x; this.y = y; this.z = z;
    return this;
  }
  copy(other: Vector3) { return this.set(other.x, other.y, other.z); }
}

export class PerspectiveCamera {
  position = new Vector3();
  rotation = new Vector3();
  userData = { riderDist: 0 };
  constructor(public fov: number, public aspect: number, public near: number, public far: number) {}
  lookAt(x: number, y: number, z: number) {
    const dx = x - this.position.x, dz = z - this.position.z;
    this.rotation.set(Math.atan2(y - this.position.y, Math.hypot(dx, dz)), Math.atan2(-dx, -dz), 0);
  }
  updateProjectionMatrix() {}
  updateMatrixWorld(_force: boolean) {}
}
