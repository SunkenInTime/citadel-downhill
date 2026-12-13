// GLB loading with graceful fallbacks. Assets may be rebuilt in place by the asset pipeline,
// so nothing here assumes a primitive count: materials are bound by SPEC name at load time.
// Optional upgrade variants (extra wall bays, a second large turret, the planar-fractured cliff
// kit) are probed and used when present; when they are absent the base pieces stand in silently.
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import type { AssetId } from '../world/types';

const DIR = 'assets/models/';

/** Pieces the game cannot look right without. A failure here is reported. */
export const MODEL_URLS: Record<string, string> = {
  wall: 'fortress_wall_bay.glb',
  turretL: 'fortress_turret_large.glb',
  turretS: 'fortress_turret_small.glb',
  cliff: 'cliff_slab.glb',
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

export async function loadModels(onProgress?: (done: number, total: number) => void, riderOnly = false): Promise<{ models: Models; errors: string[] }> {
  const loader = new GLTFLoader();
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
  return { models, errors };
}
