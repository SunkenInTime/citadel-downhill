// Instanced kit pieces (wall bays, turrets, cliff, aqueducts, gates, ramps, parapets, cairns).
// One InstancedMesh per (asset, material family, alabaster): Fortress_Stone and Fortress_TrimLight
// of a piece are merged into one draw (told apart by a `kitMat` vertex flag), which pays for the
// extra wall-bay, turret and cliff variants without growing the draw-call count.
import {
  Group, InstancedMesh, Matrix4, Mesh, BufferGeometry, BoxGeometry, BufferAttribute, InstancedBufferAttribute, Quaternion, Vector3, Euler,
  type Material, type Texture,
} from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type { Course } from '../../world/Course';
import { cliffCell, formation } from '../../world/geology';
import { type AssetId, type Placement, ASSET_FALLBACK, CLIFF_KIT, COPING_WIDTH } from '../../world/types';
import { QUALITY } from '../../config/quality';
import { stoneMaterialFor, type StoneCtx, type StoneTex } from '../materials/StoneMaterial';
import { LAYER_CASTER, LAYER_KIT } from '../tsl/sunVisibility';
import { gateStandards, livery, standardMaterial } from './GateStandards';
import { culvertGrilles } from './Culvert';
import { RampartSignals } from './RampartSignals';
import { HangingValley } from './HangingValley';
import { WallMoss, reshapeBank, type MossItem } from './WallMoss';

interface Prim {
  geo: BufferGeometry; mat: string; tex: StoneTex; casts: boolean; foot?: boolean; rampart?: 'wall' | 'turret';
  /** Lit as the Citadel (CITADEL_LIT pieces); its UVs index the props' palette-swatch map. */
  citadel?: boolean;
  ramp?: boolean;
  /** Cliff pieces: the crest's height in the piece's own frame (m). */
  crown?: number;
}

/** Pieces that stand on the meadow with their origin at the ground: they get wall-foot weathering and contact shade. */
const FOOTED: ReadonlySet<AssetId> = new Set<AssetId>(['wall', 'wallB', 'wallC', 'turretL', 'turretLB', 'turretS', 'gate', 'ramp']);

/** The rampart proper: these take the dark-body / sunlit-crown light, each from its own crown height. */
const RAMPART: Partial<Record<AssetId, 'wall' | 'turret'>> = {
  wall: 'wall', wallB: 'wall', wallC: 'wall', turretL: 'turret', turretLB: 'turret', turretS: 'turret',
};

/**
 * Course props that are the Citadel's own architecture standing out on the meadow: every instance,
 * on the Descent and in Endless, is lit by the Citadel's engine (alabaster, lilac half-tone, cobalt
 * shade), whatever zone it stands in. Their carved masonry has no per-block mask, so it also skips
 * the rampart's block identity and block-normal smoothing.
 */
const CITADEL_LIT: ReadonlySet<AssetId> = new Set<AssetId>(['aqueduct', 'gate', 'ramp']);

const KIT_ASSETS: AssetId[] = ['wall', 'wallB', 'wallC', 'turretL', 'turretLB', 'turretS', 'cliff', 'cliffA', 'cliffB', 'cliffButtress', 'aqueduct', 'gate', 'ramp'];
const KEEP: Record<string, number> = { position: 3, normal: 3, uv: 2, color: 4, _wind: 1, blockId: 1, kitMat: 1 };

/** Plain Float32 copy of an attribute (de-normalises packed GLB data so pieces can be merged). */
function floatAttr(src: { count: number; itemSize: number; getComponent(i: number, c: number): number } | undefined, count: number, size: number, fill: number) {
  const out = new Float32Array(count * size).fill(fill);
  if (src) {
    const n = Math.min(src.itemSize, size);
    for (let i = 0; i < count; i++) for (let c = 0; c < n; c++) out[i * size + c] = src.getComponent(i, c);
  }
  return new BufferAttribute(out, size);
}

/**
 * Per-block identity from connectivity. COLOR_0.g is an exact block-face mask, so welding the
 * block-face triangles by position and labelling connected components finds every individual
 * stone (about 400 per wall bay). Each gets one random in 0..1; mortar and beds stay at 0.5.
 */
function blockIds(g: BufferGeometry): { ids: Float32Array; root: Int32Array | null } {
  const pos = g.getAttribute('position'), colr = g.getAttribute('color');
  const n = pos.count;
  const out = new Float32Array(n).fill(0.5);
  const index = g.getIndex();
  if (!index) return { ids: out, root: null };
  const par = new Int32Array(n);
  for (let i = 0; i < n; i++) par[i] = i;
  const find = (a: number) => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  const uni = (a: number, b: number) => { a = find(a); b = find(b); if (a !== b) par[a] = b; };
  const block = new Uint8Array(n);
  for (let i = 0; i < n; i++) block[i] = colr.getY(i) > 0.5 ? 1 : 0;
  for (let t = 0; t < index.count; t += 3) {
    const a = index.getX(t), b = index.getX(t + 1), c = index.getX(t + 2);
    if (block[a] && block[b] && block[c]) { uni(a, b); uni(b, c); }
  }
  const weld = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    if (!block[i]) continue;
    const key = (Math.round(pos.getX(i) * 200) * 73856093) ^ (Math.round(pos.getY(i) * 200) * 19349663) ^ (Math.round(pos.getZ(i) * 200) * 83492791);
    const o = weld.get(key);
    if (o === undefined) weld.set(key, i); else uni(i, o);
  }
  const root = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (!block[i]) continue;
    root[i] = find(i);
    let h = Math.imul(root[i] + 1, 2654435761) >>> 0;
    h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
    out[i] = ((h ^ (h >>> 13)) >>> 0) / 4294967296;
  }
  return { ids: out, root };
}

/**
 * Per-block normal smoothing. Each authored stone face is a shallow pillow: a fan of six triangles
 * up to a slightly raised centre, so under a low sun its quarters read as a faint four- to six-facet
 * diamond. Every block's own face normal (area-weighted over all its triangles, where the bevel
 * sides cancel) is blended into the vertices that look its way, so a stone reads as one dressed
 * plane with a soft crown; the bevels, which look elsewhere, keep their own normals and so their
 * contrast. On a turret drum each block's average is its own patch of the curve, so the drum still
 * turns block by block.
 */
const BLOCK_SMOOTH = 0.72;
function smoothBlockNormals(g: BufferGeometry, root: Int32Array) {
  const pos = g.getAttribute('position'), nor = g.getAttribute('normal');
  const index = g.getIndex();
  if (!index || !nor) return;
  const n = pos.count;
  const acc = new Float64Array(n * 3);
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let t = 0; t < index.count; t += 3) {
    const i0 = index.getX(t), i1 = index.getX(t + 1), i2 = index.getX(t + 2);
    const r = root[i0];
    if (r < 0 || root[i1] !== r || root[i2] !== r) continue;
    a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
    b.sub(a); c.sub(a); b.cross(c);
    // winding is not trusted: orient each triangle by its stored vertex normals
    const sx = nor.getX(i0) + nor.getX(i1) + nor.getX(i2), sy = nor.getY(i0) + nor.getY(i1) + nor.getY(i2), sz = nor.getZ(i0) + nor.getZ(i1) + nor.getZ(i2);
    if (b.x * sx + b.y * sy + b.z * sz < 0) b.negate();
    acc[r * 3] += b.x; acc[r * 3 + 1] += b.y; acc[r * 3 + 2] += b.z;
  }
  const v = new Vector3(), avg = new Vector3();
  for (let i = 0; i < n; i++) {
    const r = root[i];
    if (r < 0) continue;
    avg.set(acc[r * 3], acc[r * 3 + 1], acc[r * 3 + 2]);
    if (avg.lengthSq() < 1e-12) continue;
    avg.normalize();
    v.fromBufferAttribute(nor, i).normalize();
    const d = v.dot(avg);
    if (d < 0.78) continue;
    const k = BLOCK_SMOOTH * Math.min(1, Math.max(0, (d - 0.78) / 0.12));
    v.lerp(avg, k).normalize();
    nor.setXYZ(i, v.x, v.y, v.z);
  }
}

/**
 * Flip any triangle whose geometric normal `(p1-p0) x (p2-p0)` disagrees with its stored vertex
 * normals `n0+n1+n2` so `FrontSide` hardware backface culling never drops outward masonry faces.
 */
function fixWinding(g: BufferGeometry) {
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal');
  const index = g.getIndex();
  if (!pos || !nor || !index) return;
  const arr = index.array as Uint16Array | Uint32Array;
  for (let t = 0; t < arr.length; t += 3) {
    const i0 = arr[t], i1 = arr[t + 1], i2 = arr[t + 2];
    const ax = pos.getX(i1) - pos.getX(i0), ay = pos.getY(i1) - pos.getY(i0), az = pos.getZ(i1) - pos.getZ(i0);
    const bx = pos.getX(i2) - pos.getX(i0), by = pos.getY(i2) - pos.getY(i0), bz = pos.getZ(i2) - pos.getZ(i0);
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    const nx = nor.getX(i0) + nor.getX(i1) + nor.getX(i2);
    const ny = nor.getY(i0) + nor.getY(i1) + nor.getY(i2);
    const nz = nor.getZ(i0) + nor.getZ(i1) + nor.getZ(i2);
    if (cx * nx + cy * ny + cz * nz < 0) {
      arr[t + 1] = i2;
      arr[t + 2] = i1;
    }
  }
  index.needsUpdate = true;
}

/** Reduce a geometry to the shared attribute set every kit material reads. */
function normalise(g: BufferGeometry, kit: number, withBlocks: boolean) {
  g.morphAttributes = {};
  g.morphTargetsRelative = false;
  const n = g.getAttribute('position').count;
  const src = { ...g.attributes } as Record<string, BufferAttribute>;
  const blocks = withBlocks && src.color ? blockIds(g) : null;
  const ids = blocks?.ids ?? null;
  for (const name of Object.keys(src)) g.deleteAttribute(name);
  g.setAttribute('position', floatAttr(src.position, n, 3, 0));
  g.setAttribute('normal', floatAttr(src.normal, n, 3, 0));
  if (src.normal) fixWinding(g);
  if (blocks?.root && kit === 0 && src.normal) smoothBlockNormals(g, blocks.root);
  g.setAttribute('uv', floatAttr(src.uv, n, 2, 0));
  g.setAttribute('color', floatAttr(src.color, n, 4, 1));
  g.setAttribute('_wind', floatAttr(src._wind, n, 1, 0));
  g.setAttribute('blockId', new BufferAttribute(ids ?? new Float32Array(n).fill(0.5), 1));
  g.setAttribute('kitMat', new BufferAttribute(new Float32Array(n).fill(kit), 1));
  void KEEP;
  return g;
}

function texOf(m: Material): { map: Texture | null; normalMap: Texture | null; normalScale: number } {
  const s = m as unknown as { map?: Texture | null; normalMap?: Texture | null; normalScale?: { x: number } };
  return { map: s.map ?? null, normalMap: s.normalMap ?? null, normalScale: s.normalScale?.x ?? 1 };
}

function extractPrims(gltf: GLTF, fallbackMat: string, blocks = true): Prim[] {
  const stone: { geo: BufferGeometry; t: ReturnType<typeof texOf> }[] = [];
  const trim: typeof stone = [];
  const out: Prim[] = [];
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh) return;
    const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as Material;
    const name = mat?.name || fallbackMat;
    const g = m.geometry.clone();
    g.applyMatrix4(m.matrixWorld);
    const t = texOf(mat);
    if (name === 'Fortress_Stone') stone.push({ geo: normalise(g, 0, blocks), t });
    else if (name === 'Fortress_TrimLight') trim.push({ geo: normalise(g, 1, blocks), t });
    else out.push({ geo: normalise(g, 0, false), mat: name, tex: { map: t.map, normalMap: t.normalMap, normalScale: t.normalScale }, casts: false });
  });
  const masonry = [...stone, ...trim];
  if (masonry.length) {
    const indexed = masonry.every((s) => !!s.geo.getIndex());
    const geos = masonry.map((s) => (indexed ? s.geo : s.geo.toNonIndexed()));
    const merged = geos.length > 1 ? mergeGeometries(geos, false) : geos[0];
    const a = stone[0]?.t ?? trim[0].t, b = trim[0]?.t ?? a;
    out.unshift({
      geo: merged ?? geos[0], mat: 'Fortress_Stone', casts: true,
      tex: { map: a.map, normalMap: a.normalMap, normalScale: a.normalScale, mapB: b.map, normalMapB: b.normalMap, normalScaleB: b.normalScale },
    });
  }
  return out;
}

/** One dressed stone (a box), turned and set, its vertex colour carrying AO (x) and the block-face mask (y). */
interface Stone { w: number; h: number; l: number; x: number; y: number; z: number; rot?: number; face?: number; ao?: number; id: number; jitter?: number }

/**
 * Stones merged into one kit geometry in the body-stone channel (kitMat 0), each with its own
 * blockId, so Fortress_Stone's block identity (the stone-by-stone spread of tone) reads course by
 * course as it does on the rampart. A `jitter` nudges each corner by a hash of where it stands
 * (shared corners move together), so a stone set by hand is never a perfect box.
 */
function stonesGeometry(stones: Stone[]): BufferGeometry {
  const geos: BufferGeometry[] = [];
  const ids: number[] = [];
  for (const s of stones) {
    const g = new BoxGeometry(s.w, s.h, s.l);
    if (s.jitter) {
      const pos = g.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const k = (Math.round(x * 211 + s.id * 7919) * 73856093) ^ (Math.round(y * 211) * 19349663) ^ (Math.round(z * 211) * 83492791);
        const hx = ((Math.imul(k, 2654435761) >>> 0) % 1000) / 1000 - 0.5, hz = ((Math.imul(k ^ 0x5bd1e995, 2246822519) >>> 0) % 1000) / 1000 - 0.5;
        pos.setXYZ(i, x + hx * s.jitter, y + (y > 0 ? hz * s.jitter * 0.6 : 0), z + hz * s.jitter);
      }
      g.computeVertexNormals();
    }
    if (s.rot) g.rotateY(s.rot);
    g.translate(s.x, s.y, s.z);
    const n = g.getAttribute('position').count;
    const c = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) { c[i * 4] = s.ao ?? 0.92; c[i * 4 + 1] = s.face ?? 1; c[i * 4 + 2] = 0; c[i * 4 + 3] = 1; }
    g.setAttribute('color', new BufferAttribute(c, 4));
    geos.push(g);
    ids.push(n, s.face === 0 ? 0.5 : s.id);
  }
  const merged = normalise(mergeGeometries(geos, false)!, 0, false);
  const bid = merged.getAttribute('blockId') as BufferAttribute;
  for (let i = 0, v = 0; i < ids.length; i += 2) for (let k = 0; k < ids[i]; k++) bid.setX(v++, ids[i + 1]);
  return merged;
}

/**
 * A parapet / drystone course, one metre of it along local Z (placements stretch it to the course's
 * own length, ~4-5 m, so a stone is about a metre long): a battered base course and a coping course
 * laid to break joint, each stone its own block, a recessed mortar core showing in the joints. Its
 * coping tops out at 0.75 m, where the rail runs.
 */
function parapetPrims(): Prim[] {
  const stones: Stone[] = [{ w: 0.56, h: 0.72, l: 1, x: 0, y: 0.36, z: 0, face: 0, ao: 0.35, id: 0 }];
  const lay = (lens: number[], y0: number, y1: number, w: number, seed: number, dip: number[]) => {
    const gap = 0.006, sum = lens.reduce((a, b) => a + b, 0);
    let z = -0.5;
    lens.forEach((len, i) => {
      const l = len / sum;
      const top = y1 - (dip[i % dip.length] ?? 0);
      stones.push({ w, h: top - y0, l: l - gap, x: 0, y: (y0 + top) / 2, z: z + l / 2, id: ((seed + i * 0.618) % 1) * 0.9 + 0.05 });
      z += l;
    });
  };
  lay([0.27, 0.22, 0.29, 0.22], 0, 0.4, 0.61, 0.13, [0]);
  lay([0.18, 0.24, 0.2, 0.22, 0.16], 0.415, 0.75, COPING_WIDTH, 0.47, [0, 0.012, 0.004, 0.016, 0.007]);
  return [{ geo: stonesGeometry(stones), mat: 'Fortress_Stone', tex: {}, casts: true }];
}

/**
 * The trail cairn (world/placement buildCairn): three rough-dressed stones stacked by hand, 1.4 m
 * across at the foot and 0.85 m to the top of the cap, each turned off the one below, in the
 * parapet's procedural Fortress_Stone.
 */
function cairnPrims(): Prim[] {
  const geo = stonesGeometry([
    { w: 1.36, h: 0.36, l: 1.28, x: 0, y: 0.18, z: 0, rot: 0.08, id: 0.21, jitter: 0.05 },
    { w: 1.02, h: 0.3, l: 0.94, x: 0.03, y: 0.51, z: -0.02, rot: 0.46, id: 0.63, jitter: 0.045 },
    { w: 0.7, h: 0.2, l: 0.64, x: -0.02, y: 0.755, z: 0.03, rot: -0.22, id: 0.87, jitter: 0.04 },
  ]);
  return [{ geo, mat: 'Fortress_Stone', tex: {}, casts: true }];
}

const m4 = new Matrix4(), sh = new Matrix4(), sc = new Matrix4(), q = new Quaternion(), e = new Euler(), t = new Vector3(), one = new Vector3(1, 1, 1);

export function placementMatrix(p: Placement, out: Matrix4) {
  // M = T * R * Shear * S ; shear: y += k * (-z)
  sc.makeScale(p.sx, p.sy, p.sz);
  sh.set(1, 0, 0, 0, 0, 1, -p.shear, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  q.setFromEuler(e.set(0, p.rotY, 0));
  out.compose(t.set(p.x, p.y, p.z), q, one);
  out.multiply(sh).multiply(sc);
  return out;
}

const SPARSE_ASSETS: ReadonlySet<AssetId> = new Set<AssetId>(['turretL', 'turretLB', 'gate', 'aqueduct', 'ramp', 'parapet', 'cairn']);
// Descent is a static 2.9 km course: coarser chunks eliminate ~90 draw calls & ~360 uniform writeBuffers/frame
// when looking down the valley from the top, while keeping near/far LOD switches strictly conservative.
// Endless streams dynamically (~640 m window), so it uses finer chunks for tight streaming & shadow invalidation.
const chunkStepFor = (asset: AssetId, isEndless: boolean) => {
  if (QUALITY.mobile) {
    if (asset.startsWith('cliff')) return 280;
    if (SPARSE_ASSETS.has(asset)) return 320;
    return 160;
  }
  if (asset.startsWith('cliff')) return isEndless ? 320 : 560;
  if (SPARSE_ASSETS.has(asset)) return isEndless ? 480 : 1200;
  return isEndless ? 200 : 360;
};
const chunkStepForBaseKey = (baseKey: string, isEndless: boolean) => {
  const id = (baseKey.endsWith(':a') ? baseKey.slice(0, -2) : baseKey) as AssetId;
  return chunkStepFor(id, isEndless);
};

interface LodRange { start: number; count: number }
interface LodInfo {
  kind: 'rampart' | 'cliff';
  near: LodRange;
  lod1: LodRange;
  lod2: LodRange;
}

// The near, LOD1 and LOD2 draw ranges share one vertex buffer and one shader. Append
// the simplified index streams only after the moss sampler has read the masonry.
function addDistantRanges(
  g: BufferGeometry,
  kind: 'rampart' | 'cliff',
  r1: number, e1: number,
  r2: number, e2: number,
) {
  if (!g.index || g.index.count < 3000) return;
  const src = g.index.array;
  const count = src.length;
  const tris = Math.floor(count / 3);
  const src32 = new Uint32Array(src);
  const pos = g.getAttribute('position').array as Float32Array;
  const [i1] = MeshoptSimplifier.simplify(
    src32, pos, 3, 3 * Math.max(12, Math.floor(tris * r1)), e1, ['Permissive', 'Prune', 'ErrorAbsolute'],
  );
  const has1 = i1.length > 0 && i1.length < count * 0.88;
  const [i2] = MeshoptSimplifier.simplify(
    src32, pos, 3, 3 * Math.max(12, Math.floor(tris * r2)), e2, ['Permissive', 'Prune', 'ErrorAbsolute'],
  );
  const has2 = i2.length > 0 && i2.length < (has1 ? i1.length : count) * 0.88;
  if (!has1 && !has2) return;
  const total = count + (has1 ? i1.length : 0) + (has2 ? i2.length : 0);
  const indices = src instanceof Uint16Array ? new Uint16Array(total) : new Uint32Array(total);
  indices.set(src, 0);
  let off = count;
  const near: LodRange = { start: 0, count };
  let lod1: LodRange = near;
  if (has1) {
    indices.set(i1, off);
    lod1 = { start: off, count: i1.length };
    off += i1.length;
  }
  let lod2: LodRange = lod1;
  if (has2) {
    indices.set(i2, off);
    lod2 = { start: off, count: i2.length };
  }
  g.setIndex(new BufferAttribute(indices, 1));
  g.setDrawRange(0, count);
  g.userData.lod = { kind, near, lod1, lod2 } satisfies LodInfo;
}

/** Shallow BufferGeometry sharing `base`'s vertex/index buffers with a per-chunk `kitInstId` attribute. */
function chunkGeometry(base: BufferGeometry, instIds: Float32Array): BufferGeometry {
  const g = new BufferGeometry();
  for (const [k, a] of Object.entries(base.attributes)) g.setAttribute(k, a);
  if (base.index) g.setIndex(base.index);
  const lod = base.userData.lod as LodInfo | undefined;
  const nearCount = lod ? lod.near.count : base.drawRange.count;
  g.setDrawRange(0, nearCount);
  if (lod) {
    g.userData.lod = lod;
    g.userData.lodTier = -1;
    g.userData.sceneRange = lod.near;
  }
  g.setAttribute('kitInstId', new InstancedBufferAttribute(instIds, 1));
  g.boundingBox = base.boundingBox;
  g.boundingSphere = base.boundingSphere;
  return g;
}

/** Dispose only the chunk-owned `kitInstId` GPU buffer without destroying shared base vertex/index buffers. */
function disposeChunkGeometry(g: BufferGeometry) {
  g.setIndex(null);
  for (const k of Object.keys(g.attributes)) {
    if (k !== 'kitInstId' && k !== 'formation') g.deleteAttribute(k);
  }
  g.dispose();
}

export class Fortress {
  readonly group = new Group();
  private prims = new Map<AssetId, Prim[]>();
  private meshes: InstancedMesh[] = [];
  private chunkCache = new Map<string, { baseKey: string; cap: number; sig: string; meshes: InstancedMesh[] }>();
  /** Pool of hidden InstancedMesh chunks per baseKey so Endless recycles already-compiled WebGPU RenderObjects without NodeBuilder stalls. */
  private chunkPool = new Map<string, { cap: number; meshes: InstancedMesh[] }[]>();
  private version = -1;
  private synced: Course | null = null;
  /** Bumped every time the instance buffers are rebuilt: anything baked from them (the wide sun map) is stale. */
  builds = 0;
  /** World-Z range [changedMinZ, changedMaxZ] of chunks created or removed on the last build (Infinity..-Infinity if none). */
  changedMinZ = Infinity;
  changedMaxZ = -Infinity;
  private ctx: StoneCtx;
  private mats = new Map<string, Material>();
  private fixes = new Map<string, Matrix4 | null>();
  /** The rampart's living cover: volumetric instanced moss, curtains and sedge (three draws). */
  readonly moss: WallMoss;
  private readonly valley = new HangingValley();
  private readonly signals = new RampartSignals();
  private readonly grilles = culvertGrilles();

  constructor(models: Partial<Record<AssetId, GLTF>>, ctx: StoneCtx) {
    this.ctx = ctx;
    this.group.name = 'Fortress';
    this.group.matrixAutoUpdate = false;
    this.valley.group.matrixAutoUpdate = false;
    this.signals.group.matrixAutoUpdate = false;
    this.grilles.matrixAutoUpdate = false;
    for (const id of KIT_ASSETS) {
      const g = models[id];
      if (!g) continue;
      const citadel = CITADEL_LIT.has(id);
      const prims = extractPrims(g, id.startsWith('cliff') ? 'Cliff_Basalt' : 'Fortress_Stone', !citadel);
      if (FOOTED.has(id)) for (const pr of prims) pr.foot = true;
      if (RAMPART[id]) for (const pr of prims) pr.rampart = RAMPART[id];
      if (citadel) for (const pr of prims) pr.citadel = true;
      if (id === 'ramp') for (const pr of prims) pr.ramp = true;
      if (id.startsWith('cliff')) {
        for (const pr of prims) {
          pr.geo.computeBoundingBox();
          pr.crown = pr.geo.boundingBox?.max.y;
        }
      }
      if (id === 'gate') prims.push({ geo: gateStandards(), mat: 'Standard', casts: false, tex: {} });
      this.prims.set(id, prims);
    }
    this.prims.set('parapet', parapetPrims());
    this.prims.set('cairn', cairnPrims());
    const masonry: Partial<Record<AssetId, BufferGeometry>> = {}, banks: Partial<Record<AssetId, BufferGeometry>> = {};
    for (const id of Object.keys(RAMPART) as AssetId[]) {
      const pr = this.prims.get(id)?.find((x) => x.mat === 'Fortress_Stone' && x.casts);
      if (pr) masonry[id] = pr.geo;
      const bank = this.prims.get(id)?.find((x) => x.mat === 'Fortress_Moss');
      if (bank) {
        // the sediment banked against the foot, settled into one natural ramp (and its loose stones with it)
        reshapeBank(id, bank.geo, pr?.geo ?? null);
        banks[id] = bank.geo;
      }
    }
    this.moss = new WallMoss(masonry, banks, ctx);
    // The mantle itself is not drawn: the bank is real ground now (world/wallBank rasterises the same
    // settled ramp into the meadow, run out to meet it), so the bike rides it and the meadow's own
    // grass grows on it. Drawn on the piece's base line it stood off the lower meadow as a floating
    // turf shelf with no collision. Its geometry above still seeds the moss along the contact crease.
    for (const id of Object.keys(RAMPART) as AssetId[]) {
      const prims = this.prims.get(id);
      if (prims) this.prims.set(id, prims.filter((x) => x.mat !== 'Fortress_Moss'));
    }
    // Release unused kit GLB textures (roughness/metalness/AO/emissive maps and dropped Fortress_Moss maps)
    // plus the cloned-away original kit geometries & GLB PBR materials. Never touch any texture kept by a live prim.
    const keptTex = new Set<Texture>();
    const keptImg = new Set<unknown>();
    for (const prims of this.prims.values()) {
      for (const pr of prims) {
        for (const t of [pr.tex.map, pr.tex.normalMap, pr.tex.mapB, pr.tex.normalMapB]) {
          if (!t) continue;
          keptTex.add(t);
          if (t.image) keptImg.add(t.image);
        }
      }
    }
    const disposedTex = new Set<Texture>();
    const disposedMat = new Set<Material>();
    for (const id of KIT_ASSETS) {
      const g = models[id];
      if (!g) continue;
      g.scene.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        m.geometry?.dispose();
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          if (!mat || disposedMat.has(mat)) continue;
          disposedMat.add(mat);
          const s = mat as unknown as {
            map?: Texture | null; normalMap?: Texture | null; roughnessMap?: Texture | null;
            metalnessMap?: Texture | null; aoMap?: Texture | null; emissiveMap?: Texture | null;
          };
          for (const t of [s.roughnessMap, s.metalnessMap, s.aoMap, s.emissiveMap, s.map, s.normalMap]) {
            if (!t || keptTex.has(t) || disposedTex.has(t)) continue;
            disposedTex.add(t);
            t.dispose();
            if (typeof ImageBitmap !== 'undefined' && t.image instanceof ImageBitmap && !keptImg.has(t.image) && t.image.width > 0) {
              t.image.close();
            }
          }
          mat.dispose();
        }
      });
    }
    this.group.add(this.moss.group, this.valley.group, this.signals.group, this.grilles);
  }

  async prepareDistanceMeshes() {
    if (!MeshoptSimplifier.supported) return;
    await MeshoptSimplifier.ready;
    for (const [id, prims] of this.prims) {
      if (RAMPART[id] || CITADEL_LIT.has(id)) {
        for (const p of prims) if (p.casts) addDistantRanges(p.geo, 'rampart', 0.22, 0.22, 0.05, 0.65);
      } else if (id.startsWith('cliff')) {
        for (const p of prims) addDistantRanges(p.geo, 'cliff', 0.25, 0.42, 0.08, 1.6);
      }
    }
  }

  // Keep the nearest corner of each chunk at full detail until features fall subpixel,
  // stepping down through LOD1 and LOD2 with hysteresis. The long opening lens sees farther.
  updateDetail(eye: Vector3, focalPx: number) {
    const zoom = Math.min(1.35, Math.max(1, focalPx / 1250));
    const scale = (QUALITY.mobile ? 0.72 : 1) * zoom;
    const rLod1 = 160 * scale, rLod2 = 380 * scale;
    const cLod1 = 440 * scale, cLod2 = 850 * scale;
    for (const mesh of this.meshes) {
      const g = mesh.geometry;
      const lod = g.userData.lod as LodInfo | undefined;
      if (!lod || !mesh.boundingBox) continue;
      const dist = mesh.boundingBox.distanceToPoint(eye);
      const isCliff = lod.kind === 'cliff';
      const t1 = isCliff ? cLod1 : rLod1;
      const t2 = isCliff ? cLod2 : rLod2;
      const hyst = isCliff ? 35 : 22;
      const prev = (g.userData.lodTier as number | undefined) ?? -1;
      let tier = prev;
      if (prev < 0) {
        tier = dist > t2 ? 2 : dist > t1 ? 1 : 0;
      } else if (prev === 0) {
        if (dist > t2 + hyst) tier = 2;
        else if (dist > t1 + hyst) tier = 1;
      } else if (prev === 1) {
        if (dist > t2 + hyst) tier = 2;
        else if (dist < t1 - hyst) tier = 0;
      } else {
        if (dist < t1 - hyst) tier = 0;
        else if (dist < t2 - hyst) tier = 1;
      }
      const range = tier === 2 ? lod.lod2 : tier === 1 ? lod.lod1 : lod.near;
      g.userData.lodTier = tier;
      g.userData.sceneRange = range;
      g.setDrawRange(range.start, range.count);
    }
  }

  /**
   * Swap fortress caster drawRanges to coarser LOD tiers for shadow passes, then restore scene ranges.
   * Uses LOD1 for the dynamic near map and LOD2 for the wide rampart map.
   */
  setShadowLod(mode: 'dyn' | 'wide' | 'scene') {
    for (const mesh of this.meshes) {
      const g = mesh.geometry;
      const lod = g.userData.lod as LodInfo | undefined;
      if (!lod) continue;
      if (mode === 'scene') {
        const range = (g.userData.sceneRange as LodRange | undefined) ?? lod.near;
        g.setDrawRange(range.start, range.count);
      } else if (mode === 'dyn') {
        if (!mesh.layers.isEnabled(LAYER_CASTER)) continue;
        const tier = (g.userData.lodTier as number | undefined) ?? 0;
        const range = tier >= 2 ? lod.lod2 : lod.lod1;
        g.setDrawRange(range.start, range.count);
      } else {
        if (!mesh.layers.isEnabled(LAYER_KIT)) continue;
        g.setDrawRange(lod.lod2.start, lod.lod2.count);
      }
    }
  }

  /** Which optional variants made it onto the GPU (telemetry / reports). */
  get loaded(): AssetId[] { return [...this.prims.keys()]; }

  /** Kit pieces carry copies of the same few maps; one material per distinct set, not per GLB. */
  private material(pr: Prim, alabaster: boolean) {
    const id = (x?: Texture | null) => (x ? x.uuid : '-');
    const key = [pr.mat, alabaster ? 'a' : '', pr.foot ? 'f' : '', pr.rampart ?? '', pr.ramp ? 'r' : pr.citadel ? 'c' : '', pr.crown ? Math.round(pr.crown) : '', id(pr.tex.map), id(pr.tex.normalMap), id(pr.tex.mapB), id(pr.tex.normalMapB)].join('|');
    let m = this.mats.get(key);
    if (!m) {
      m = pr.mat === 'Standard' ? standardMaterial() : stoneMaterialFor(pr.mat, this.ctx, alabaster, pr.tex, { foot: !!pr.foot, rampart: pr.rampart, citadel: pr.citadel, swatch: pr.citadel, ramp: pr.ramp, crown: pr.crown });
      this.mats.set(key, m);
    }
    return m;
  }

  /** Walk the fallback chain to a piece that is actually loaded; rescale cliff stand-ins to the envelope asked for. */
  private resolve(asset: AssetId): { asset: AssetId; fix: Matrix4 | null } {
    let a = asset;
    while (!this.prims.has(a) && ASSET_FALLBACK[a]) a = ASSET_FALLBACK[a]!;
    const key = asset + '>' + a;
    let fix = this.fixes.get(key);
    if (fix === undefined) {
      fix = null;
      const to = CLIFF_KIT[asset], from = CLIFF_KIT[a];
      if (a !== asset && to && from) {
        fix = new Matrix4().makeTranslation(0, -to.skirt, 0)
          .multiply(new Matrix4().makeScale(to.depth / from.depth, (to.height + to.skirt) / (from.height + from.skirt), to.width / from.width))
          .multiply(new Matrix4().makeTranslation(0, from.skirt, 0));
      }
      this.fixes.set(key, fix);
    }
    return { asset: a, fix };
  }

  /** (Re)build instance buffers when the course's placements change, spatially chunked along Z for frustum & shadow culling. */
  sync(course: Course) {
    // keyed on the course as well as its version: the Descent and a fresh Endless course both sit
    // at version 1, and a bare version check left the Descent's wall standing on Endless terrain
    if (course === this.synced && course.version === this.version) { this.moss.update(); return; }
    const resetCourse = course !== this.synced;
    this.synced = course;
    this.version = course.version;
    this.builds++;
    this.valley.sync(course);
    this.signals.sync(course);
    this.changedMinZ = resetCourse ? -Infinity : Infinity;
    this.changedMaxZ = resetCourse ? Infinity : -Infinity;
    if (resetCourse) {
      // Park all existing chunks into the pool (hidden) so switching Descent <-> Endless reuses compiled RenderObjects!
      for (const entry of this.chunkCache.values()) {
        for (const m of entry.meshes) { m.visible = false; m.count = 0; }
        let list = this.chunkPool.get(entry.baseKey);
        if (!list) this.chunkPool.set(entry.baseKey, (list = []));
        list.push({ cap: entry.cap, meshes: entry.meshes });
      }
      this.chunkCache.clear();
    }
    this.grilles.count = 0;
    const mossItems: MossItem[] = [];
    const globalIdx = new Map<string, number>();
    const isEndless = course.kind === 'endless';
    const buckets = new Map<string, { baseKey: string; asset: AssetId; alabaster: boolean; cast: boolean; chunk: number; mats: Matrix4[]; ids: number[]; sigParts: string[] }>();
    for (const p of course.placements) {
      const r = this.resolve(p.asset);
      if (!this.prims.has(r.asset)) continue;
      // Citadel-lit props are one look everywhere: the zone-5 alabaster flag does not split them
      const alabaster = p.alabaster && !CITADEL_LIT.has(r.asset);
      const baseKey = r.asset + (alabaster ? ':a' : '');
      // Endless uses a stable position-based seed so pruning behind the rider never shifts kitInstId ahead
      const id = isEndless
        ? Math.abs(Math.round(p.z * 0.25) * 31 + Math.round(p.x * 0.5) * 7) % 8192
        : (globalIdx.get(baseKey) ?? 0);
      if (!isEndless) globalIdx.set(baseKey, id + 1);
      const step = chunkStepFor(r.asset, isEndless);
      const chunk = Math.floor(p.z / step);
      const key = `${baseKey}#${chunk}`;
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = { baseKey, asset: r.asset, alabaster, cast: p.castShadow, chunk, mats: [], ids: [], sigParts: [] }));
      const m = placementMatrix(p, new Matrix4());
      if (r.fix) m.multiply(r.fix);
      if (r.asset === 'wallC') this.grilles.setMatrixAt(this.grilles.count++, m);
      b.mats.push(m);
      b.ids.push(p.asset === 'gate' ? livery(p.z, course.spine?.recipe.seed ?? course.seed) : id);
      b.sigParts.push(`${id}:${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)},${p.rotY.toFixed(3)},${p.sx.toFixed(3)},${p.sy.toFixed(3)},${p.sz.toFixed(3)},${p.shear.toFixed(4)}`);
      if (RAMPART[r.asset]) mossItems.push({ asset: r.asset, p, m });
    }
    this.grilles.visible = this.grilles.count > 0;
    this.grilles.instanceMatrix.needsUpdate = true;
    this.grilles.computeBoundingSphere();
    const writeChunk = (meshes: InstancedMesh[], prims: Prim[], b: { mats: Matrix4[]; ids: number[]; cast: boolean }) => {
      const count = b.mats.length;
      for (let pi = 0; pi < meshes.length; pi++) {
        const mesh = meshes[pi];
        const pr = prims[pi];
        mesh.count = count;
        mesh.visible = count > 0;
        for (let i = 0; i < count; i++) mesh.setMatrixAt(i, b.mats[i]);
        mesh.instanceMatrix.needsUpdate = true;
        const idAttr = mesh.geometry.getAttribute('kitInstId') as InstancedBufferAttribute;
        const arr = idAttr.array as Float32Array;
        for (let i = 0; i < count; i++) arr[i] = b.ids[i];
        idAttr.needsUpdate = true;
        const shape = mesh.geometry.getAttribute('formation') as InstancedBufferAttribute | undefined;
        if (shape) {
          const seed = course.spine?.recipe.seed ?? course.seed;
          for (let i = 0; i < count; i++) {
            const matrix = b.mats[i].elements;
            const f = formation(seed, cliffCell(matrix[14]));
            shape.setXYZW(i, f.bedding, f.lean, f.rubble, matrix[5]);
          }
          shape.needsUpdate = true;
        }
        mesh.computeBoundingSphere();
        mesh.computeBoundingBox();
        if (mesh.geometry.userData.lod) mesh.geometry.userData.lodTier = -1;
        // Upper rock can lean along the skyline or step back into the range.
        if (shape) {
          mesh.boundingSphere!.radius += 65;
          mesh.boundingBox!.expandByScalar(65);
        }
        if (b.cast && pr.casts) { mesh.layers.enable(LAYER_CASTER); mesh.layers.enable(LAYER_KIT); }
        else { mesh.layers.disable(LAYER_CASTER); mesh.layers.disable(LAYER_KIT); }
      }
    };
    const recycle = (baseKey: string, cap: number, meshes: InstancedMesh[]) => {
      for (const m of meshes) { m.visible = false; m.count = 0; }
      let list = this.chunkPool.get(baseKey);
      if (!list) this.chunkPool.set(baseKey, (list = []));
      list.push({ cap, meshes });
    };
    // Park chunks removed by Endless streaming; update changed chunks in-place when capacity allows
    for (const [key, cached] of [...this.chunkCache]) {
      const b = buckets.get(key);
      if (!b) {
        const hashIdx = key.lastIndexOf('#');
        const cIdx = Number(key.slice(hashIdx + 1));
        if (Number.isFinite(cIdx)) {
          const step = chunkStepForBaseKey(cached.baseKey, isEndless);
          const z0 = cIdx * step, z1 = z0 + step;
          if (z0 < this.changedMinZ) this.changedMinZ = z0;
          if (z1 > this.changedMaxZ) this.changedMaxZ = z1;
        }
        recycle(cached.baseKey, cached.cap, cached.meshes);
        this.chunkCache.delete(key);
      } else {
        const sig = b.sigParts.join(';');
        if (cached.sig !== sig) {
          const step = chunkStepFor(b.asset, isEndless);
          const z0 = b.chunk * step, z1 = z0 + step;
          if (z0 < this.changedMinZ) this.changedMinZ = z0;
          if (z1 > this.changedMaxZ) this.changedMaxZ = z1;
          if (b.mats.length <= cached.cap) {
            writeChunk(cached.meshes, this.prims.get(b.asset)!, b);
            cached.sig = sig;
          } else {
            recycle(cached.baseKey, cached.cap, cached.meshes);
            this.chunkCache.delete(key);
          }
        }
      }
    }
    this.meshes = [];
    for (const [key, b] of buckets) {
      const existing = this.chunkCache.get(key);
      if (existing) {
        for (const m of existing.meshes) this.meshes.push(m);
        continue;
      }
      const step = chunkStepFor(b.asset, isEndless);
      const z0 = b.chunk * step, z1 = z0 + step;
      if (z0 < this.changedMinZ) this.changedMinZ = z0;
      if (z1 > this.changedMaxZ) this.changedMaxZ = z1;
      const count = b.mats.length;
      const prims = this.prims.get(b.asset)!;
      const sig = b.sigParts.join(';');
      // Try to reuse a pooled chunk with sufficient capacity (zero WebGPU NodeBuilder compilation!)
      const pool = this.chunkPool.get(b.baseKey);
      let pickedIdx = -1;
      if (pool) {
        for (let i = 0; i < pool.length; i++) {
          if (pool[i].cap >= count && (pickedIdx < 0 || pool[i].cap < pool[pickedIdx].cap)) pickedIdx = i;
        }
      }
      if (pickedIdx >= 0 && pool) {
        const reused = pool.splice(pickedIdx, 1)[0];
        writeChunk(reused.meshes, prims, b);
        for (const m of reused.meshes) this.meshes.push(m);
        this.chunkCache.set(key, { baseKey: b.baseKey, cap: reused.cap, sig, meshes: reused.meshes });
        continue;
      }
      const cap = Math.max(24, isEndless ? Math.ceil(count * 1.5) : count);
      const idsArr = new Float32Array(cap);
      const created: InstancedMesh[] = [];
      for (const pr of prims) {
        const geo = chunkGeometry(pr.geo, idsArr);
        if (pr.mat === 'Cliff_Basalt') {
          geo.setAttribute('formation', new InstancedBufferAttribute(new Float32Array(cap * 4), 4));
        }
        const mesh = new InstancedMesh(geo, this.material(pr, b.alabaster), cap);
        mesh.name = `${b.asset}:${pr.mat}${b.alabaster ? ':alabaster' : ''}`;
        mesh.matrixAutoUpdate = false;
        // Draw after FrontSide WallMoss (renderOrder=0) so hardware Early-Z rejects wall stone hidden behind thick moss!
        mesh.renderOrder = 1;
        this.group.add(mesh);
        this.meshes.push(mesh);
        created.push(mesh);
      }
      writeChunk(created, prims, b);
      this.chunkCache.set(key, { baseKey: b.baseKey, cap, sig, meshes: created });
    }
    this.moss.sync(course, mossItems);
    void m4; void disposeChunkGeometry;
  }

  get drawables() { return this.meshes.length + this.moss.drawables + this.valley.group.children.length + this.signals.group.children.length + 1; }
}
