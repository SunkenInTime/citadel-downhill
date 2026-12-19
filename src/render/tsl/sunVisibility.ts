// sunVis: our own orthographic sun maps (GAME_DESIGN §3.6 item 1, fallback path).
// Casters write dot(P - camPos, SUN) + OFFSET into an r32float target (nearest-to-sun wins by depth test).
// Receivers compare against their own value through a 9-tap Vogel disk, rotated per pixel, whose
// radius is set in world metres: a soft penumbra the width a real sun gives a 14 m wall, with a
// slope-scaled bias so the wider kernel never self-shadows a tilted face.
import {
  OrthographicCamera, RenderTarget, NoBlending, FloatType, RedFormat, NearestFilter, MeshBasicNodeMaterial, Vector3, Vector2, Matrix4, Layers,
  type WebGPURenderer, type Scene,
} from 'three/webgpu';
import {
  uniform, frameGroup, textureLoad, ivec2, vec4, vec3, vec2, float, floor, clamp, mix, step, dot, positionWorld, select, smoothstep, max, min, sqrt,
  saturate, screenCoordinate, cos, sin,
} from 'three/tsl';
import { SUN_DIR, SHADOW } from '../../config/look';
import { QUALITY } from '../../config/quality';
import { ign } from './noise';

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

export const LAYER_CASTER = 1;
export const LAYER_CITADEL = 2;
/**
 * Static fortress kit only (wall bays, turrets, gates, spans). The wide fortress map is re-rendered
 * only every few tens of metres, so nothing that moves may be drawn into it: the rider and cape
 * stay on LAYER_CASTER alone, or their shadow would freeze where it stood at the last refresh.
 */
export const LAYER_KIT = 3;
const OFFSET = 10000;
const SUN = new Vector3(SUN_DIR[0], SUN_DIR[1], SUN_DIR[2]);

/** `n` taps on a Vogel (golden-angle) disk of unit radius. */
const vogel = (n: number): ReadonlyArray<readonly [number, number]> => Array.from({ length: n }, (_, i) => {
  const r = Math.sqrt((i + 0.5) / n), a = i * 2.399963229728653;
  return [r * Math.cos(a), r * Math.sin(a)] as const;
});

export class SunMap {
  readonly cam: OrthographicCamera;
  readonly rt: RenderTarget;
  readonly size: number;
  readonly matrix = uniform(new Matrix4()).setGroup(frameGroup);
  readonly camPos = uniform(new Vector3()).setGroup(frameGroup);
  readonly center = uniform(new Vector3()).setGroup(frameGroup);
  readonly halfWidth: number;
  /** Receiver bias: offset along the normal and toward the sun (metres). Uniforms: set any time. */
  readonly normalBias = uniform(SHADOW.normalBias).setGroup(frameGroup);
  readonly depthBias = uniform(SHADOW.depthBias).setGroup(frameGroup);
  /** Penumbra radius on the light plane (metres), and the same radius in map UV per axis. */
  readonly penumbra = uniform(SHADOW.penumbra).setGroup(frameGroup);
  private readonly radiusUV = uniform(new Vector2(0, 0)).setGroup(frameGroup);
  /** Where the map fades to "lit" toward its border, as |uv - 0.5| (0.5 is the edge). */
  private readonly edge: readonly [number, number];
  private readonly tmpInv = new Matrix4();
  private readonly tmpP = new Vector3();
  private readonly tmpRight = new Vector3();
  private readonly tmpUp = new Vector3();

  /**
   * `width` x `height` are the frustum on the light plane (m); `height` defaults to square. A map
   * that follows a long thin subject (the rampart) takes a shorter height and spends the rows it
   * saves on resolution up the sun's slope.
   */
  constructor(size: number, width: number, depth: number, layer: number, height = width, edge: readonly [number, number] = [0.47, 0.5]) {
    this.size = size;
    this.halfWidth = width / 2;
    this.edge = edge;
    this.cam = new OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.5, depth);
    this.cam.layers = new Layers();
    this.cam.layers.set(layer);
    this.rt = new RenderTarget(size, size, { type: FloatType, format: RedFormat, depthBuffer: true, samples: 0 });
    this.rt.texture.magFilter = this.rt.texture.minFilter = NearestFilter;
    this.rt.texture.generateMipmaps = false;
    this.setPenumbra(SHADOW.penumbra);
  }

  /** Penumbra radius in metres; never tighter than `minTexels` so the disk always spans the grid. */
  setPenumbra(metres: number, minTexels = 1.25) {
    const c = this.cam;
    const w = c.right - c.left, h = c.top - c.bottom;
    const r = Math.max(metres, (minTexels * Math.max(w, h)) / this.size);
    this.penumbra.value = r;
    this.radiusUV.value.set(r / w, r / h);
  }

  /**
   * Fit the frustum exactly round a set of world-space points (a static caster): every texel of
   * the map lands on the subject. `pts` is xyz triplets; `pad` is a margin in metres.
   */
  fitPoints(pts: ArrayLike<number>, pad: number, penumbra: number) {
    const cam = this.cam;
    const c = new Vector3();
    const n = pts.length / 3;
    for (let i = 0; i < n; i++) c.x += pts[i * 3], c.y += pts[i * 3 + 1], c.z += pts[i * 3 + 2];
    c.multiplyScalar(1 / Math.max(n, 1));
    cam.position.copy(c).addScaledVector(SUN, 4000);
    cam.up.set(0, 1, 0);
    cam.lookAt(c);
    cam.updateMatrixWorld(true);
    const inv = cam.matrixWorldInverse, v = new Vector3();
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      v.set(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]).applyMatrix4(inv);
      if (v.x < x0) x0 = v.x; if (v.x > x1) x1 = v.x;
      if (v.y < y0) y0 = v.y; if (v.y > y1) y1 = v.y;
      if (v.z < z0) z0 = v.z; if (v.z > z1) z1 = v.z;
    }
    cam.left = x0 - pad; cam.right = x1 + pad; cam.bottom = y0 - pad; cam.top = y1 + pad;
    cam.near = Math.max(1, -z1 - pad); cam.far = -z0 + pad;
    cam.updateProjectionMatrix();
    this.matrix.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.camPos.value.copy(cam.position);
    this.center.value.copy(c);
    (this as { halfWidth: number }).halfWidth = Math.max(x1 - x0, y1 - y0) / 2 + pad;
    this.setPenumbra(penumbra);
    return { width: cam.right - cam.left, height: cam.top - cam.bottom, texel: Math.max(cam.right - cam.left, cam.top - cam.bottom) / this.size };
  }

  /** Place the sun camera so it looks along -SUN at `target`, texel-snapped to avoid swimming. */
  fit(target: Vector3, depth: number) {
    const cam = this.cam;
    cam.position.copy(target).addScaledVector(SUN, depth * 0.6);
    cam.up.set(0, 1, 0);
    cam.lookAt(target);
    cam.updateMatrixWorld(true);
    // snap in light space
    const tx = (cam.right - cam.left) / this.size, ty = (cam.top - cam.bottom) / this.size;
    const inv = this.tmpInv.copy(cam.matrixWorldInverse);
    const p = this.tmpP.copy(target).applyMatrix4(inv);
    const sx = Math.round(p.x / tx) * tx - p.x;
    const sy = Math.round(p.y / ty) * ty - p.y;
    const right = this.tmpRight.setFromMatrixColumn(cam.matrixWorld, 0);
    const up = this.tmpUp.setFromMatrixColumn(cam.matrixWorld, 1);
    cam.position.addScaledVector(right, -sx).addScaledVector(up, -sy);
    cam.updateMatrixWorld(true);
    this.matrix.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.camPos.value.copy(cam.position);
    this.center.value.copy(target);
  }

  render(renderer: WebGPURenderer, scene: Scene, mat: MeshBasicNodeMaterial, casterCam: { value: Vector3 }) {
    casterCam.value.copy(this.cam.position);
    const bg = scene.backgroundNode;
    const prevOverride = scene.overrideMaterial;
    const prevTarget = renderer.getRenderTarget();
    const prevSort = renderer.sortObjects;
    scene.backgroundNode = null;
    scene.overrideMaterial = mat;
    renderer.sortObjects = false;
    renderer.setRenderTarget(this.rt);
    renderer.setClearColor(0x000000, 0);
    renderer.render(scene, this.cam);
    renderer.sortObjects = prevSort;
    renderer.setRenderTarget(prevTarget);
    scene.overrideMaterial = prevOverride;
    scene.backgroundNode = bg;
  }

  /** Visibility (1 lit, 0 shaded) of a world position; 1 outside the map. Fragment stage only. */
  visibility = (pIn: N, nrm?: N, taps = QUALITY.shadow.taps): N => {
    const sunV = vec3(SUN.x, SUN.y, SUN.z);
    let p: N = pIn;
    // a face tilted from the sun climbs through depth across the kernel: give it that much room
    let slope: N = float(0);
    if (nrm) {
      const ndl = dot(nrm, sunV);
      slope = min(sqrt(saturate(float(1).sub(ndl.mul(ndl)))).div(max(ndl, 0.22)), 3.2).mul(this.penumbra).mul(0.85);
      p = p.add(nrm.mul(this.normalBias));
    }
    p = p.add(sunV.mul(this.depthBias.mul(0.5)));
    const clip = this.matrix.mul(vec4(p, 1));
    const uv: N = clip.xy.mul(vec2(0.5, -0.5)).add(0.5);
    const recv = dot(p.sub(this.camPos), sunV).add(OFFSET).add(this.depthBias.mul(0.5)).add(slope);
    const size = float(this.size);
    const lo: N = float(0), hi: N = float(this.size - 1);
    const ang = ign(screenCoordinate.xy).mul(Math.PI * 2);
    const ca = cos(ang), sa = sin(ang);
    let acc: N = float(0);
    const disk = vogel(taps);
    for (const [ox, oy] of disk) {
      const d = vec2(ca.mul(ox).sub(sa.mul(oy)), sa.mul(ox).add(ca.mul(oy))).mul(this.radiusUV);
      const t: N = floor(uv.add(d).mul(size));
      const s = textureLoad(this.rt.texture, ivec2(clamp(t.x, lo, hi) as N, clamp(t.y, lo, hi) as N)).x;
      acc = acc.add(step(s, recv));
    }
    const vis = acc.div(disk.length);
    const edge = max(uv.x.sub(0.5).abs(), uv.y.sub(0.5).abs());
    // fade to "lit" toward the border of the map so it never shows
    return mix(vis, float(1), smoothstep(this.edge[0], this.edge[1], edge));
  };

  /**
   * How far inside the map a world position lies: 1 well inside, 0 by `to` (fractions of the
   * half-extent on the light plane). The weight this map takes over a coarser one beneath it.
   */
  coverage = (p: N, from = 0.78, to = 0.93): N => {
    const clip = this.matrix.mul(vec4(p, 1));
    return float(1).sub(smoothstep(from, to, max(clip.x.abs(), clip.y.abs())));
  };

  /**
   * Noise-free visibility for the meadow: a fixed (never per-pixel rotated) Vogel disk whose taps
   * are each filtered bilinearly across the four texels they fall between. The rotated hard-step
   * kernel is right for stone, where grain hides it; on grass it showed as a stippled shadow edge.
   * No screen-space inputs, so it runs in the vertex stage too (the blades shade there).
   */
  visibilitySmooth = (pIn: N, taps: number = QUALITY.shadow.groundTaps): N => {
    const sunV = vec3(SUN.x, SUN.y, SUN.z);
    const p: N = pIn.add(sunV.mul(this.depthBias.mul(0.5)));
    const clip = this.matrix.mul(vec4(p, 1));
    const uv: N = clip.xy.mul(vec2(0.5, -0.5)).add(0.5);
    const recv = dot(p.sub(this.camPos), sunV).add(OFFSET).add(this.depthBias.mul(0.5));
    const size = float(this.size);
    const lo: N = float(0), hi: N = float(this.size - 1);
    const lit = (t: N): N => step(textureLoad(this.rt.texture, ivec2(clamp(t.x, lo, hi) as N, clamp(t.y, lo, hi) as N)).x, recv);
    let acc: N = float(0);
    const disk = vogel(taps);
    for (const [ox, oy] of disk) {
      const st: N = uv.add(vec2(ox, oy).mul(this.radiusUV)).mul(size).sub(0.5);
      const i: N = floor(st);
      const f: N = st.sub(i);
      const a = mix(lit(i), lit(i.add(vec2(1, 0))), f.x);
      const b = mix(lit(i.add(vec2(0, 1))), lit(i.add(vec2(1, 1))), f.x);
      acc = acc.add(mix(a, b, f.y));
    }
    const vis = acc.div(disk.length);
    const edge = max(uv.x.sub(0.5).abs(), uv.y.sub(0.5).abs());
    return mix(vis, float(1), smoothstep(this.edge[0], this.edge[1], edge));
  };
}

/** Caster material: writes sun depth into the red channel. */
export function makeCasterMaterial(casterCam: { value: Vector3 } & N) {
  const m = new MeshBasicNodeMaterial();
  m.outputNode = vec4(dot(positionWorld.sub(casterCam), vec3(SUN.x, SUN.y, SUN.z)).add(OFFSET), 0, 0, 1);
  m.side = 2; // DoubleSide: thin geometry (cape, wheels) still casts
  m.blending = NoBlending; // r32float has no alpha; override copies `transparent` from casters
  return m;
}

export const sunDirNode = vec3(SUN.x, SUN.y, SUN.z);
export const insideMap = (m: SunMap, p: N) => {
  const d = p.sub(m.center);
  return select(max(d.x.abs(), d.z.abs()).lessThan(m.halfWidth * 0.9), float(1), float(0));
};
