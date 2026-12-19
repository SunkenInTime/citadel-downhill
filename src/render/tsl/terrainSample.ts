// GPU view of the world Heightfield: same Float32 heights, same triangulation, ring-addressed rows.
import { DataTexture, RedFormat, FloatType, RGBAFormat, UnsignedByteType, NearestFilter, LinearFilter, ClampToEdgeWrapping, RepeatWrapping } from 'three/webgpu';
import { Fn, uniform, frameGroup, textureLoad, texture, ivec2, float, floor, clamp, select, vec2, vec3, normalize, min, max } from 'three/tsl';
import type { Heightfield } from '../../world/Heightfield';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

export class TerrainGPU {
  readonly heightTex: DataTexture;
  readonly ceilTex: DataTexture;
  readonly mapTex: DataTexture;
  readonly u = {
    x0: uniform(0).setGroup(frameGroup),
    z0: uniform(0).setGroup(frameGroup),
    cell: uniform(1).setGroup(frameGroup),
    nx: uniform(1).setGroup(frameGroup),
    nz: uniform(1).setGroup(frameGroup),
    rowLo: uniform(0).setGroup(frameGroup),
    rowHi: uniform(1).setGroup(frameGroup),
  };
  private version = -1;
  private fullUploaded = false;
  readonly hf: Heightfield;

  constructor(hf: Heightfield) {
    this.hf = hf;
    this.heightTex = new DataTexture(hf.h, hf.nx, hf.nz, RedFormat, FloatType);
    this.ceilTex = new DataTexture(hf.ceil, hf.nx, hf.nz, RedFormat, FloatType);
    this.mapTex = new DataTexture(hf.map, hf.nx, hf.nz, RGBAFormat, UnsignedByteType);
    for (const t of [this.heightTex, this.ceilTex]) {
      t.magFilter = t.minFilter = NearestFilter;
      t.generateMipmaps = false;
      t.wrapS = t.wrapT = ClampToEdgeWrapping;
    }
    this.mapTex.magFilter = this.mapTex.minFilter = LinearFilter;
    this.mapTex.generateMipmaps = false;
    this.mapTex.wrapS = ClampToEdgeWrapping;
    this.mapTex.wrapT = RepeatWrapping;
    this.u.x0.value = hf.x0; this.u.z0.value = hf.z0; this.u.cell.value = hf.cell;
    this.u.nx.value = hf.nx; this.u.nz.value = hf.nz;
    this.sync();
  }

  sync(renderer?: { backend?: unknown }) {
    const hf = this.hf;
    this.u.rowLo.value = hf.rowLo;
    this.u.rowHi.value = hf.rowHi;
    if (hf.version !== this.version) {
      this.version = hf.version;
      const dLo = hf.dirtyLo, dHi = hf.dirtyHi;
      hf.dirtyLo = 0;
      hf.dirtyHi = 0;
      if (this.fullUploaded && dHi > dLo && dHi - dLo < hf.nz && this.uploadRowsWebGPU(renderer, dLo, dHi)) {
        return;
      }
      this.heightTex.needsUpdate = true;
      this.ceilTex.needsUpdate = true;
      this.mapTex.needsUpdate = true;
      this.fullUploaded = true;
    }
  }

  /**
   * Partial WebGPU ring-buffer row upload: uploads only the 1-2 contiguous physical row strips
   * covering world rows [r0, r1) (~100 KB instead of 12 MB per Endless streaming tick).
   */
  private uploadRowsWebGPU(renderer: { backend?: unknown } | undefined, r0: number, r1: number): boolean {
    const backend = renderer?.backend as {
      device?: GPUDevice;
      get?: (t: unknown) => { texture?: GPUTexture; isDefaultTexture?: boolean } | undefined;
    } | undefined;
    const device = backend?.device;
    const get = backend?.get;
    if (!device || !get) return false;
    const hData = get.call(backend, this.heightTex);
    const cData = get.call(backend, this.ceilTex);
    const mData = get.call(backend, this.mapTex);
    if (
      !hData?.texture || hData.isDefaultTexture ||
      !cData?.texture || cData.isDefaultTexture ||
      !mData?.texture || mData.isDefaultTexture
    ) {
      return false;
    }
    const hf = this.hf;
    const nx = hf.nx, nz = hf.nz;
    if (hData.texture.width !== nx || hData.texture.height !== nz) return false;
    const count = Math.min(nz, r1 - r0);
    const p0 = ((r0 % nz) + nz) % nz;
    const first = Math.min(count, nz - p0);
    const second = count - first;
    const bytesPerRow = nx * 4;
    const uploadBand = (tex: GPUTexture, data: ArrayBufferView, startRow: number, rows: number) => {
      const byteOffset = data.byteOffset + startRow * bytesPerRow;
      device.queue.writeTexture(
        { texture: tex, mipLevel: 0, origin: { x: 0, y: startRow, z: 0 } },
        data.buffer,
        { offset: byteOffset, bytesPerRow, rowsPerImage: rows },
        { width: nx, height: rows, depthOrArrayLayers: 1 },
      );
    };
    uploadBand(hData.texture, hf.h, p0, first);
    uploadBand(cData.texture, hf.ceil, p0, first);
    uploadBand(mData.texture, hf.map, p0, first);
    if (second > 0) {
      uploadBand(hData.texture, hf.h, 0, second);
      uploadBand(cData.texture, hf.ceil, 0, second);
      uploadBand(mData.texture, hf.map, 0, second);
    }
    return true;
  }

  private coords = (xz: N) => {
    const u = this.u;
    const fc = clamp(xz.x.sub(u.x0).div(u.cell), 0, u.nx.sub(1.001));
    const fr = clamp(u.z0.sub(xz.y).div(u.cell), u.rowLo, u.rowHi.sub(1.001));
    return { fc, fr };
  };

  private load(tex: DataTexture, c: N, r: N) {
    const u = this.u;
    const pr = r.sub(u.nz.mul(floor(r.div(u.nz))));
    return textureLoad(tex, ivec2(c, pr)).x;
  }

  /** Height with the exact (c,r)->(c+1,r+1) triangle split; extrapolated drop beyond the left edge. */
  heightAt = (xz: N): N => {
    const { fc, fr } = this.coords(xz);
    const c = floor(fc), r = floor(fr);
    const uu = fc.sub(c), vv = fr.sub(r);
    const h00 = this.load(this.heightTex, c, r);
    const h10 = this.load(this.heightTex, c.add(1), r);
    const h01 = this.load(this.heightTex, c, r.add(1));
    const h11 = this.load(this.heightTex, c.add(1), r.add(1));
    const a = h00.add(uu.mul(h10.sub(h00))).add(vv.mul(h11.sub(h10)));
    const b = h00.add(vv.mul(h01.sub(h00))).add(uu.mul(h11.sub(h01)));
    const h = select(uu.greaterThanEqual(vv), a, b);
    const beyond = min(xz.x.sub(this.u.x0), 0);
    return h.add(beyond.mul(0.035));
  };

  /**
   * Both height and smooth surface normal from the SAME 4 texels (h00, h10, h01, h11).
   * Cuts heightfield textureLoad calls from 20 (or 12) down to 4!
   * Note: Heightfield rows run toward -Z (fr = (z0 - z)/cell), so dh/dx = dhdu/cell and dh/dz = -dhdv/cell,
   * giving normal = normalize((-dhdu, cell, +dhdv)).
   */
  heightAndNormalAt = (xz: N): { height: N; normal: N } => {
    const { fc, fr } = this.coords(xz);
    const c = floor(fc), r = floor(fr);
    const uu = fc.sub(c), vv = fr.sub(r);
    const h00 = this.load(this.heightTex, c, r);
    const h10 = this.load(this.heightTex, c.add(1), r);
    const h01 = this.load(this.heightTex, c, r.add(1));
    const h11 = this.load(this.heightTex, c.add(1), r.add(1));
    const a = h00.add(uu.mul(h10.sub(h00))).add(vv.mul(h11.sub(h10)));
    const b = h00.add(vv.mul(h01.sub(h00))).add(uu.mul(h11.sub(h01)));
    const h = select(uu.greaterThanEqual(vv), a, b);
    const beyond = min(xz.x.sub(this.u.x0), 0);
    const height = h.add(beyond.mul(0.035));
    const dhdu = select(
      xz.x.lessThan(this.u.x0),
      this.u.cell.mul(0.035),
      h10.sub(h00).mul(float(1).sub(vv)).add(h11.sub(h01).mul(vv)),
    );
    const dhdv = h01.sub(h00).mul(float(1).sub(uu)).add(h11.sub(h10).mul(uu));
    const normal = normalize(vec3(dhdu.negate(), this.u.cell, dhdv));
    return { height, normal };
  };

  /** Smooth terrain normal from central differences (lighting "the field, not the blade"). */
  normalAt = (xz: N): N => {
    const e = float(1.0);
    const hl = this.heightAt(xz.sub(vec2(e, 0)));
    const hr = this.heightAt(xz.add(vec2(e, 0)));
    const hd = this.heightAt(xz.sub(vec2(0, e)));
    const hu = this.heightAt(xz.add(vec2(0, e)));
    return normalize(vec3(hl.sub(hr), e.mul(2), hd.sub(hu)));
  };

  /** Sun ceiling (bilinear). */
  ceilingAt = (xz: N): N => {
    const { fc, fr } = this.coords(xz);
    const c = floor(fc), r = floor(fr);
    const uu = fc.sub(c), vv = fr.sub(r);
    const a = this.load(this.ceilTex, c, r), b = this.load(this.ceilTex, c.add(1), r);
    const d = this.load(this.ceilTex, c, r.add(1)), e = this.load(this.ceilTex, c.add(1), r.add(1));
    return a.mul(float(1).sub(uu)).add(b.mul(uu)).mul(float(1).sub(vv)).add(d.mul(float(1).sub(uu)).add(e.mul(uu)).mul(vv));
  };

  /** Course map RGBA (grass, flowers, hint, stone), filtered. */
  mapAt = (xz: N): N => {
    const u = this.u;
    const fc = xz.x.sub(u.x0).div(u.cell);
    const fr = clamp(u.z0.sub(xz.y).div(u.cell), u.rowLo, u.rowHi.sub(1));
    const uvx = fc.add(0.5).div(u.nx);
    const uvy = fr.add(0.5).div(u.nz);
    const m = texture(this.mapTex, vec2(uvx, uvy));
    const outside = max(float(0).sub(fc), fc.sub(u.nx)).greaterThan(0);
    return select(outside, m.mul(0).add(vec2(1, 0).xyyy), m);
  };

  dispose() {
    this.heightTex.dispose();
    this.ceilTex.dispose();
    this.mapTex.dispose();
  }
}
