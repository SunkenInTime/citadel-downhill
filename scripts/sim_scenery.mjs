// Run from the project root with node scripts/sim_scenery.mjs.
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
try {
  const { buildCliff } = await server.ssrLoadModule('/src/world/placement.ts');
  const { cliffCell, formation, CLIFF_STEP } = await server.ssrLoadModule('/src/world/geology.ts');
  const { EndlessGenerator } = await server.ssrLoadModule('/src/world/course/endless.ts');

  // Hold the course constant to isolate the seed used for the rock itself.
  function cliffs(seed, step) {
    const course = { placements: [], wallBase: z => z * 0.1, placeHeight: (x, z) => x * 0.05 + z * 0.1 };
    for (let z = 120; z > -9880; z -= step) buildCliff(course, z, Math.max(-9880, z - step), seed);
    return course.placements;
  }
  for (const seed of [0, 7, 1234, 2147483647]) {
    const rock = cliffs(seed, 10000);
    assert.deepEqual(cliffs(seed, 80), rock);
    assert.deepEqual(cliffs(seed, CLIFF_STEP), rock);
    assert.notDeepEqual(cliffs(seed + 1, 10000), rock);
    for (const p of rock) {
      if (p.asset === 'cliffButtress') continue;
      // The renderer recovers the owning cell from the displaced centre.
      const k = cliffCell(p.z);
      const a = formation(seed, k), b = formation(seed, k + 1);
      assert.equal(a.z, p.z);
      assert.ok(Math.abs((a.z - a.width / 2) - (b.z + b.width / 2)) < 1e-8);
    }
  }

  // Record each piece once, even after the ring buffer has discarded it.
  function traverse(stride) {
    const run = new EndlessGenerator(1234);
    const seen = new Map();
    const walls = [];
    const assets = new Set(['cliffA', 'cliffB', 'cliffButtress', 'wall', 'wallB', 'wallC', 'turretL', 'turretLB', 'turretS']);
    const visited = new WeakSet();
    for (let z = -14; z >= -5000; z -= stride) {
      run.stream(z);
      for (const p of run.course.placements) {
        if (visited.has(p) || p.corner || p.z > 0 || p.z < -5000 || !assets.has(p.asset)) continue;
        visited.add(p);
        const key = p.asset + '@' + p.z;
        assert.ok(!seen.has(key), 'duplicated ' + key);
        seen.set(key, { ...p });
        if (p.asset.startsWith('wall')) walls.push(p);
      }
    }
    walls.sort((a, b) => b.z - a.z);
    assert.ok(walls.length > 200);
    for (let i = 1; i < walls.length; i++) {
      const a = walls[i - 1], b = walls[i];
      assert.equal(a.z - b.z, 24, 'missing bay at ' + b.z);
      assert.notEqual(a.asset, b.asset, 'adjacent matching bays at ' + b.z);
    }
    return seen;
  }

  const slow = traverse(0.45);
  assert.deepEqual(traverse(1.3), slow);
  console.log('Matched', slow.size, 'placements over 5 km at two streaming rates. No adjacent bay repeats.');
} finally {
  await server.close();
}
