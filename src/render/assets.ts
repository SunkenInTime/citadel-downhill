// GLB loading with graceful fallbacks. Assets may be rebuilt in place by the asset pipeline,
// so nothing here assumes a primitive count: materials are bound by SPEC name at load time.
// Optional upgrade variants (extra wall bays, a second large turret, the planar-fractured cliff
// kit) are probed and used when present; when they are absent the base pieces stand in silently.
import type { Texture } from 'three/webgpu';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type { AssetId } from '../world/types';

const DIR = 'assets/models/';

/** Fallback cliff piece: fetched only when `cliffA` fails to load. */
const CLIFF_FALLBACK_FILE = 'cliff_slab.glb';

/** Pieces the game cannot look right without. A failure here is reported. */
export const MODEL_URLS: Record<string, string> = {
  wall: 'fortress_wall_bay.glb',
  turretL: 'fortress_turret_large.glb',
  turretS: 'fortress_turret_small.glb',
  aqueduct: 'aqueduct_arch.glb',
  gate: 'gate_arch.glb',
  ramp: 'bastion_ramp.glb',
  citadel: 'citadel.glb',
  rider: 'rider_bike.glb',
  skyship: 'skyship.glb?v=2',
};

/** Upgrade variants: loaded if on disk and complete, otherwise skipped without a word. */
export const OPTIONAL_URLS: Record<string, string> = {
  wallB: 'fortress_wall_bay_b.glb',
  wallC: 'fortress_wall_bay_c.glb',
  turretLB: 'fortress_turret_large_b.glb',
  cliffA: 'cliff_monolith_a.glb',
  cliffB: 'cliff_monolith_b.glb',
  cliffButtress: 'cliff_buttress.glb',
  mountains: 'alpine_range.glb',
};

export type Models = Partial<Record<AssetId | 'citadel' | 'rider' | 'mountains' | 'skyship', GLTF>>;

/**
 * Fetch and sanity-check a GLB before parsing: dev/preview servers answer a missing file with
 * index.html, and the asset pipeline may be half-way through rewriting a file. Returns null for
 * anything that is not one whole binary glTF.
 */
async function fetchGlb(url: string): Promise<ArrayBuffer | null> {
  const res = await fetch(url);
  if (!res.ok) return null;
  const buf = await res.arrayBuffer();
  if (buf.byteLength < 20) return null;
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67) return null; // 'glTF'
  if (dv.getUint32(8, true) !== buf.byteLength) return null;
  return buf;
}

/** An optional variant only counts once it carries real geometry and its baked maps. */
function complete(g: GLTF): boolean {
  let tris = 0;
  let mapped = false;
  g.scene.traverse((o) => {
    const m = o as unknown as { isMesh?: boolean; geometry?: { index?: { count: number } | null; getAttribute(n: string): { count: number } }; material?: unknown };
    if (!m.isMesh || !m.geometry) return;
    tris += (m.geometry.index ? m.geometry.index.count : m.geometry.getAttribute('position').count) / 3;
    const mats = (Array.isArray(m.material) ? m.material : [m.material]) as { map?: unknown }[];
    if (mats.some((x) => x && x.map)) mapped = true;
  });
  return tris > 4000 && mapped;
}

/** Exact 64-bit content fingerprint (byteLength + two independent 32-bit hashes) for GLB image bufferViews. */
function hashBuffer(buf: ArrayBuffer): string {
  const u8 = new Uint8Array(buf);
  const len = u8.byteLength;
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  const words = len >>> 2;
  const u32 = new Uint32Array(buf, 0, words);
  for (let i = 0; i < words; i++) {
    const v = u32[i];
    h1 = Math.imul(h1 ^ v, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (v + ((i * 0x9e3779b1) | 0)), 0x85ebca6b) >>> 0;
  }
  for (let i = words << 2; i < len; i++) {
    const b = u8[i];
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (b + i), 0x85ebca6b) >>> 0;
  }
  return `${len}:${h1.toString(16)}:${h2.toString(16)}`;
}

/**
 * Deduplicate byte-identical embedded images across all GLBs parsed by `loader` BEFORE
 * `ImageBitmap` decoding and `Texture` creation. Wrapping `parser.loadTextureImage` catches
 * standard glTF images as well as `EXT_texture_webp`, `EXT_texture_avif` and `KHR_texture_basisu`.
 * Returning the same canonical `Texture` instance (keyed by content hash + sampler + sRGB/linear)
 * ensures Three.js WebGPU uploads only ONE `GPUTexture` to VRAM while never clobbering colorSpace.
 */
function registerImageDedup(loader: GLTFLoader) {
  const sharedTextures = new Map<string, Promise<Texture | null>>();
  loader.register((parser) => {
    const p = parser as unknown as {
      json: {
        textures?: { source?: number; sampler?: number }[];
        images?: { bufferView?: number }[];
        samplers?: { magFilter?: number; minFilter?: number; wrapS?: number; wrapT?: number }[];
        materials?: {
          pbrMetallicRoughness?: { baseColorTexture?: { index: number } };
          emissiveTexture?: { index: number };
          extensions?: Record<string, Record<string, { index?: number }>>;
        }[];
      };
      getDependency(type: string, index: number): Promise<ArrayBuffer>;
      loadTextureImage(textureIndex: number, sourceIndex: number, texLoader: unknown): Promise<Texture | null>;
    };
    const srgbTex = new Set<number>();
    for (const m of p.json.materials ?? []) {
      const bc = m.pbrMetallicRoughness?.baseColorTexture?.index;
      if (bc !== undefined) srgbTex.add(bc);
      const em = m.emissiveTexture?.index;
      if (em !== undefined) srgbTex.add(em);
      const exts = m.extensions;
      if (exts) {
        const sp = exts.KHR_materials_specular?.specularColorTexture?.index;
        if (sp !== undefined) srgbTex.add(sp);
        const sh = exts.KHR_materials_sheen?.sheenColorTexture?.index;
        if (sh !== undefined) srgbTex.add(sh);
      }
    }
    const origLoadTextureImage = p.loadTextureImage.bind(p);
    p.loadTextureImage = (textureIndex: number, sourceIndex: number, texLoader: unknown) => {
      const texDef = p.json.textures?.[textureIndex];
      const imgDef = p.json.images?.[sourceIndex];
      if (!texDef || imgDef?.bufferView === undefined) {
        return origLoadTextureImage(textureIndex, sourceIndex, texLoader);
      }
      const sampler = (p.json.samplers ?? [])[texDef.sampler ?? -1] ?? {};
      const samplerKey = `${sampler.magFilter ?? ''},${sampler.minFilter ?? ''},${sampler.wrapS ?? ''},${sampler.wrapT ?? ''}`;
      const csKey = srgbTex.has(textureIndex) ? 's' : 'l';
      return p.getDependency('bufferView', imgDef.bufferView).then((buf) => {
        const key = `${hashBuffer(buf)}|${samplerKey}|${csKey}`;
        let hit = sharedTextures.get(key);
        if (!hit) {
          hit = origLoadTextureImage(textureIndex, sourceIndex, texLoader);
          sharedTextures.set(key, hit);
        }
        return hit;
      });
    };
    return { name: 'dedup-images' };
  });
}

export async function loadModels(onProgress?: (done: number, total: number) => void, riderOnly = false): Promise<{ models: Models; errors: string[] }> {
  const loader = new GLTFLoader();
  registerImageDedup(loader);
  const base = (import.meta.env.BASE_URL || '/') + DIR;
  const required = Object.entries(MODEL_URLS).filter(([id]) => !riderOnly || id === 'rider');
  const optional = riderOnly ? [] : Object.entries(OPTIONAL_URLS);
  const total = required.length + optional.length;
  const models: Models = {};
  const errors: string[] = [];
  let done = 0;
  const tick = () => { done++; onProgress?.(done, total); };
  await Promise.all([
    ...required.map(async ([id, file]) => {
      try {
        const buf = await fetchGlb(base + file);
        if (!buf) throw new Error('missing or incomplete ' + file);
        models[id as keyof Models] = await loader.parseAsync(buf, base);
      } catch (e) {
        errors.push(`${id}: ${(e as Error).message}`);
      }
      tick();
    }),
    ...optional.map(async ([id, file]) => {
      try {
        const buf = await fetchGlb(base + file);
        if (buf) {
          const g = await loader.parseAsync(buf, base);
          if (complete(g)) models[id as keyof Models] = g;
        }
      } catch { /* optional: the base piece stands in */ }
      tick();
    }),
  ]);
  // Lazy cliff fallback: only fetch cliff_slab.glb when the primary monolith kit failed to load.
  if (!riderOnly && !models.cliffA) {
    try {
      const buf = await fetchGlb(base + CLIFF_FALLBACK_FILE);
      if (!buf) throw new Error('missing or incomplete ' + CLIFF_FALLBACK_FILE);
      models.cliff = await loader.parseAsync(buf, base);
    } catch (e) {
      errors.push(`cliff: ${(e as Error).message}`);
    }
  }
  return { models, errors };
}
