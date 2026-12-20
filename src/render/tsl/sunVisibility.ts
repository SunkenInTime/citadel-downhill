// sunVis: pure Depth16Unorm orthographic sun maps with hardware 2x2 bilinear PCF (textureSampleCompareLevel).
// Casters write reversed-Z hardware depth directly into a depth-only target (zero color attachments,
// nearest-to-sun = 1.0 wins by GreaterEqual depth test). Receivers evaluate hardware 2x2 PCF taps
// across a Vogel disk: rotated per pixel on stone/hero surfaces, fixed-disk noise-free on meadow &
// compute/vertex stages (textureSampleCompareLevel is valid in fragment, vertex and compute shaders).
import {
  OrthographicCamera, RenderTarget, DepthTexture, Scene, NoBlending, DoubleSide,
  DepthFormat, UnsignedShortType, LinearFilter, ClampToEdgeWrapping, GreaterEqualCompare, WebGPUCoordinateSystem,
  MeshBasicNodeMaterial, Vector3, Vector2, Matrix4, Layers,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  uniform, frameGroup, texture, wgslFn, vec4, vec3, vec2, float, mix, dot, select, smoothstep, max, min, sqrt,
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
 * Static fortress kit only (wall bays, turrets, gates, spans). The wide fortress map and cached
 * `dynStatic` map are re-rendered only every few tens of metres, so nothing that moves may be drawn
 * into them: the rider and cape stay on LAYER_CASTER + LAYER_DYNAMIC.
 */
export const LAYER_KIT = 3;
/** Moving casters (rider + cape) overlaid on top of the cached `dynStatic` depth map every frame. */
export const LAYER_DYNAMIC = 4;

const SUN = new Vector3(SUN_DIR[0], SUN_DIR[1], SUN_DIR[2]);
const EMPTY_SCENE = new Scene();

/** Hardware 2x2 bilinear comparison filter valid in fragment (including non-uniform branches), vertex, and compute stages. */
const sampleShadowCmp = wgslFn(`
  fn sampleShadowCmp(t: texture_depth_2d, s: sampler_comparison, uv: vec2f, z: f32) -> f32 {
    return textureSampleCompareLevel(t, s, uv, z);
  }
`);

/** `n` taps on a Vogel (golden-angle) disk of unit radius. */
const vogel = (n: number): ReadonlyArray<readonly [number, number]> => Array.from({ length: n }, (_, i) => {
  const r = Math.sqrt((i + 0.5) / n), a = i * 2.399963229728653;
  return [r * Math.cos(a), r * Math.sin(a)] as const;
});

export class SunMap {
  readonly cam: OrthographicCamera;
  readonly depthTex: DepthTexture;
  /** Alias for `depthTex`. */
  readonly tex: DepthTexture;
  readonly rt: RenderTarget;
  readonly size: number;
  readonly matrix = uniform(new Matrix4()).setGroup(frameGroup);
  /** Light-camera world position (CPU-only metadata; shaders use `matrix` directly). */
  readonly camPos = { value: new Vector3() };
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
  private depthReady = false;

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
    this.cam.coordinateSystem = WebGPUCoordinateSystem;
    (this.cam as any)._reversedDepth = true;
    this.cam.updateProjectionMatrix();
    this.cam.layers = new Layers();
    this.cam.layers.set(layer);
    const depthTex = new DepthTexture(size, size, UnsignedShortType);
    depthTex.format = DepthFormat;
    depthTex.minFilter = LinearFilter;
    depthTex.magFilter = LinearFilter;
    depthTex.wrapS = ClampToEdgeWrapping;
    depthTex.wrapT = ClampToEdgeWrapping;
    depthTex.compareFunction = GreaterEqualCompare;
    this.depthTex = depthTex;
    this.tex = depthTex;
    this.rt = new RenderTarget(size, size, { count: 0, depthBuffer: true, depthTexture: depthTex, samples: 0 });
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

  /** Copy frustum, transform, projection/shadow matrices and bias/penumbra parameters from `src` (e.g. `dynStatic` -> `dyn`). */
  copyParamsFrom(src: SunMap) {
    const sc = src.cam, dc = this.cam;
    dc.left = sc.left; dc.right = sc.right; dc.top = sc.top; dc.bottom = sc.bottom;
    dc.near = sc.near; dc.far = sc.far;
    dc.position.copy(sc.position);
    dc.quaternion.copy(sc.quaternion);
    dc.projectionMatrix.copy(sc.projectionMatrix);
    dc.projectionMatrixInverse.copy(sc.projectionMatrixInverse);
    dc.matrixWorld.copy(sc.matrixWorld);
    dc.matrixWorldInverse.copy(sc.matrixWorldInverse);
    this.matrix.value.copy(src.matrix.value);
    this.center.value.copy(src.center.value);
    this.camPos.value.copy(src.camPos.value);
    this.penumbra.value = src.penumbra.value;
    this.radiusUV.value.copy(src.radiusUV.value);
    this.normalBias.value = src.normalBias.value;
    this.depthBias.value = src.depthBias.value;
  }

  /**
   * Copy cached static depth and camera/matrix parameters from `src` into this map.
   * Ensures `this.rt` has been initialized once via `render()` so a subsequent
   * `renderDynamicOverlay()` with `autoClear = false` never triggers Three's one-time
   * `depthInitialized` clear on frame 0.
   */
  copyFrom(renderer: WebGPURenderer, src: SunMap) {
    if (!this.depthReady) {
      const prevTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(this.rt);
      renderer.render(EMPTY_SCENE, this.cam);
      renderer.setRenderTarget(prevTarget);
      this.depthReady = true;
    }
    renderer.copyTextureToTexture(src.depthTex, this.depthTex);
    this.copyParamsFrom(src);
  }

  render(renderer: WebGPURenderer, scene: Scene, mat: MeshBasicNodeMaterial, _casterCam?: { value: Vector3 }) {
    const bg = scene.backgroundNode;
    const prevOverride = scene.overrideMaterial;
    const prevTarget = renderer.getRenderTarget();
    const prevSort = renderer.sortObjects;
    scene.backgroundNode = null;
    scene.overrideMaterial = mat;
    renderer.sortObjects = false;
    renderer.setRenderTarget(this.rt);
    renderer.render(scene, this.cam);
    this.depthReady = true;
    renderer.sortObjects = prevSort;
    renderer.setRenderTarget(prevTarget);
    scene.overrideMaterial = prevOverride;
    scene.backgroundNode = bg;
  }

  /** Render ONLY `layer` (default `LAYER_DYNAMIC`) into `this.rt` without clearing existing depth (preserves copied static shadow depth). */
  renderDynamicOverlay(renderer: WebGPURenderer, scene: Scene, mat: MeshBasicNodeMaterial, layer = LAYER_DYNAMIC) {
    const bg = scene.backgroundNode;
    const prevOverride = scene.overrideMaterial;
    const prevTarget = renderer.getRenderTarget();
    const prevSort = renderer.sortObjects;
    const prevAutoClear = renderer.autoClear;
    const prevAutoClearDepth = renderer.autoClearDepth;
    const prevLayersMask = this.cam.layers.mask;
    scene.backgroundNode = null;
    scene.overrideMaterial = mat;
    renderer.sortObjects = false;
    renderer.autoClear = false;
    renderer.autoClearDepth = false;
    this.cam.layers.set(layer);
    renderer.setRenderTarget(this.rt);
    renderer.render(scene, this.cam);
    this.depthReady = true;
    this.cam.layers.mask = prevLayersMask;
    renderer.autoClearDepth = prevAutoClearDepth;
    renderer.autoClear = prevAutoClear;
    renderer.sortObjects = prevSort;
    renderer.setRenderTarget(prevTarget);
    scene.overrideMaterial = prevOverride;
    scene.backgroundNode = bg;
  }

  dispose() {
    this.rt.dispose();
    this.depthTex.dispose();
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
    p = p.add(sunV.mul(this.depthBias.add(slope)));
    const clip = this.matrix.mul(vec4(p, 1));
    const uv: N = clip.xy.mul(vec2(0.5, -0.5)).add(0.5);
    const refZ: N = saturate(clip.z);
    const ang = ign(screenCoordinate.xy).mul(Math.PI * 2);
    const ca = cos(ang), sa = sin(ang);
    const texNode = texture(this.depthTex);
    let acc: N = float(0);
    const disk = vogel(taps);
    for (const [ox, oy] of disk) {
      const d = vec2(ca.mul(ox).sub(sa.mul(oy)), sa.mul(ox).add(ca.mul(oy))).mul(this.radiusUV);
      acc = acc.add(sampleShadowCmp({ t: texNode, s: texNode, uv: uv.add(d), z: refZ }));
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
   * Noise-free visibility for the meadow and stone: a fixed (never per-pixel rotated) Vogel disk
   * using hardware 2x2 bilinear PCF (`textureSampleCompareLevel`). No screen-space inputs, so it
   * runs cleanly in compute shaders (`Meadow.ts`), vertex shaders, and non-uniform fragment branches.
   */
  visibilitySmooth = (pIn: N, taps: number = QUALITY.shadow.groundTaps): N => {
    const sunV = vec3(SUN.x, SUN.y, SUN.z);
    const p: N = pIn.add(sunV.mul(this.depthBias));
    const clip = this.matrix.mul(vec4(p, 1));
    const uv: N = clip.xy.mul(vec2(0.5, -0.5)).add(0.5);
    const refZ: N = saturate(clip.z);
    const texNode = texture(this.depthTex);
    let vis: N;
    if (taps <= 1) {
      vis = sampleShadowCmp({ t: texNode, s: texNode, uv, z: refZ });
    } else {
      let acc: N = float(0);
      const disk = vogel(taps);
      for (const [ox, oy] of disk) {
        const suv = uv.add(vec2(ox, oy).mul(this.radiusUV));
        acc = acc.add(sampleShadowCmp({ t: texNode, s: texNode, uv: suv, z: refZ }));
      }
      vis = acc.div(disk.length);
    }
    const edge = max(uv.x.sub(0.5).abs(), uv.y.sub(0.5).abs());
    return mix(vis, float(1), smoothstep(this.edge[0], this.edge[1], edge));
  };
}

/** Caster material: pure depth-only (zero color attachments / writes). */
export function makeCasterMaterial(_casterCam?: { value: Vector3 } & N) {
  const m = new MeshBasicNodeMaterial();
  m.colorWrite = false;
  m.outputNode = vec4(0, 0, 0, 1);
  m.side = DoubleSide; // thin geometry (cape, wheels) still casts
  m.blending = NoBlending;
  m.fog = false;
  return m;
}

export const sunDirNode = vec3(SUN.x, SUN.y, SUN.z);
export const insideMap = (m: SunMap, p: N) => {
  const d = p.sub(m.center);
  return select(max(d.x.abs(), d.z.abs()).lessThan(m.halfWidth * 0.9), float(1), float(0));
};
