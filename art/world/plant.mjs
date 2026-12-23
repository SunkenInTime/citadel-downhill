// Trees, rocks and flowers. Denser in groves, thinner by the trails, a different wood at every height.
import { clamp, ss, noise, rng, inland, NX, ND, X0, D0 } from './terrain.mjs';
import { lake, plaza, village, gully, river, canyon, viaduct } from './plan.mjs';
export function plant(L, { T, near }, H) {
  const R = rng(77), { prop, post, blocked } = L, placed = new Map(), G = 8;
  const free = (x, d, gap) => { for (const [a, b, r] of blocked) if (Math.hypot(a - x, b - d) < r + gap * 0.3) return false; const i = Math.floor(x / G), j = Math.floor(d / G); for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) for (const p of placed.get(i + a + ',' + (j + b)) ?? []) if (Math.hypot(p[0] - x, p[1] - d) < Math.max(gap, p[2]) * 0.9) return false; return true; };
  const claim = (x, d, gap) => { const k = Math.floor(x / G) + ',' + Math.floor(d / G); if (!placed.has(k)) placed.set(k, []); placed.get(k).push([x, d, gap]); };
  const off = (x, d) => near[clamp(Math.round(d - D0), 0, ND - 1) * NX + clamp(Math.round(x - X0), 0, NX - 1)];
  const steep = (x, d) => Math.hypot(H(x + 2, d) - H(x - 2, d), H(x, d + 2) - H(x, d - 2)) / 4;
  const pick = a => a[Math.floor(R() * a.length)], turn = () => R() * Math.PI * 2;
  const wetDist = (line, x, d) => { let m = 1e9; for (let i = 1; i < line.length; i++) { const [ax, ay, h] = line[i - 1], [bx, by] = line[i], ex = bx - ax, ey = by - ay, t = clamp(((x - ax) * ex + (d - ay) * ey) / (ex * ex + ey * ey)); m = Math.min(m, Math.hypot(x - ax - ex * t, d - ay - ey * t) - h); } return m; };

  // ---- houses along the streets, by hand and by rule
  const house = (m, x, d, yaw, r, h) => { if (!free(x, d, r)) return; prop(m, x, H(x, d) - 0.3, d, yaw); post(x, d, r * 0.72, H(x, d) - 6, H(x, d) + h); L.keep(x, d, r); };
  for (let i = 0; i < 6; i++) for (const s of [-1, 1]) { const d = 640 + i * 33, x = village.x + s * (24 + (i % 2) * 2); house(['HouseTallA', 'HouseTallB', 'Cottage'][(i * 2 + (s > 0 ? 1 : 0)) % 3], x, d, s > 0 ? -Math.PI / 2 : Math.PI / 2, 7.5, 15); }
  house('ClockTower', 64, 700, 0.3, 7, 28);
  const e = T.easy.path; for (let i = 0; i < e.length; i += 21) { const p = e[i]; if (p.d < 612 || p.d > 762) continue; for (const s of [-1, 1]) { const w = p.half + 9.5, x = p.x + p.dir[1] * w * s, d = p.d - p.dir[0] * w * s; if (off(x, d) < 6.5 || R() < 0.12) continue; house(pick(['HouseTallA', 'HouseTallB', 'Cottage', 'Cottage']), x, d, Math.atan2(-p.dir[0], p.dir[1]) + (s > 0 ? -1 : 1) * Math.PI / 2, 7.2, 14); } }
  for (const [x, d] of [[-300, 520], [-210, 690], [150, 640], [-330, 620]]) { const y = H(x, d) - 0.4; prop('Windmill', x, y, d, 0.5); prop('@sails', x, y, d, 0.5); post(x, d, 4, y - 4, y + 18); L.keep(x, d, 12); }
  for (const [m, x, d] of [['Stall', 54, 668], ['StallB', 58, 684], ['Well', 70, 676], ['Cart', 62, 660], ['Barrels', 50, 690], ['Stall', -108, 1000], ['StallB', -108, 1014], ['Crates', -100, 1050], ['Barrels', -110, 1046], ['Crates', 108, 1030], ['Stall', 112, 1006]]) { if (H(x, d) > 0) { prop(m, x, H(x, d), d, R() * 0.8 - 0.4); post(x, d, 1.5, H(x, d) - 1, H(x, d) + 3); L.keep(x, d, 4); } }

  // ---- trail furniture: lamps in town and on the quay, fences where it drops away, signs at bends
  for (const [name, t] of Object.entries(T)) for (let i = 12; i < t.path.length - 6; i += 1) {
    const p = t.path[i], side = s => { const w = p.half + 3.4; return [p.x + p.dir[1] * w * s, p.d - p.dir[0] * w * s]; };
    if (i % 22 === 0 && ((p.d > 612 && p.d < 835) || p.d > 950)) { const s = i % 44 ? 1 : -1, [x, d] = side(s * 0.95); if (free(x, d, 1) && off(x, d) > 1.4) { prop('LampPost', x, H(x, d), d, s > 0 ? 1.57 : -1.57); post(x, d, 0.3, H(x, d) - 1, H(x, d) + 4); } }
    if (i % 3 === 0 && name === 'easy' && p.d < 940 && !(p.x > -200 && p.x < -92 && p.d > 570 && p.d < 605)) for (const s of [-1, 1]) {
      const [x, d] = side(s * 0.86), out = [p.x + p.dir[1] * (p.half + 13) * s, p.d - p.dir[0] * (p.half + 13) * s]; const outer = Math.abs(p.bend) > 0.006 && s === Math.sign(p.bend) * -1; if (off(x, d) < 1.6 || (H(x, d) - H(...out) < 4 && !outer)) continue;
      const ya = H(x - p.dir[0] * 1.5, d - p.dir[1] * 1.5), yb = H(x + p.dir[0] * 1.5, d + p.dir[1] * 1.5); prop('Fence', x, (ya + yb) / 2 - 0.05, d, Math.atan2(-p.dir[0], p.dir[1]), 1.02, '', Math.atan((yb - ya) / 3)); L.block(x, d, 0.2, 1.6, Math.atan2(-p.dir[0], p.dir[1]), H(x, d) - 1, H(x, d) + 3);
    }
    if (name === 'easy' && i % 5 === 0 && Math.abs(p.bend) > 0.014 && Math.abs(t.path[Math.max(0, i - 28)].bend) < 0.012 && Math.abs(t.path[Math.max(0, i - 14)].bend) < 0.0145) { const s = p.bend < 0 ? -1 : 1, q = t.path[Math.max(0, i - 6)], w = q.half + 4.6, x = q.x + q.dir[1] * w * s * -1, d = q.d - q.dir[0] * w * s * -1; if (free(x, d, 5)) { const yaw = Math.atan2(-q.dir[0], q.dir[1]) + (p.bend < 0 ? Math.PI : 0); prop('SignArrow', x, H(x, d), d, yaw); prop('SignArrowTint', x, H(x, d), d, yaw, 1, 'yellow'); claim(x, d, 5); } }
  }

  // ---- woods
  let trees = 0, rocks = 0, small = 0;
  for (let k = 0; k < 160000 && trees < 2300; k++) {
    const x = X0 + R() * NX, d = -210 + R() * 1290, y = H(x, d); if (y < 1.6 || (d > plaza.d0 - 4 && Math.abs(x) < 126)) continue;
    const e0 = inland(x, d), g = steep(x, d), n = off(x, d), grove = noise(x / 48, d / 48, 60); if (e0 < 6 || g > 0.62 || n < 5.4 || (grove < -0.12 && R() > 0.13) || (n > 70 && R() > 0.3)) continue;
    if (Math.hypot(x - lake.x, d - lake.d) < lake.r + 5 || wetDist(river, x, d) < 7 || wetDist(gully, x, d) < 2 || Math.hypot(x, d + 4) < 66) continue;
    if (Math.abs(x - 24) < 26 && d > 394 && d < 446) continue;
    const gap = 6.6 + R() * 4 - grove * 2; if (!free(x, d, gap)) continue; const near0 = n < 9;
    const w = noise(x / 30, d / 30, 61) * 26; let m, s = near0 ? 0.95 + R() * 0.3 : 1.15 + R() * 0.75;
    // Group species by hillside. Keep one random pick per tree so the next
    // planting position and the post collision map are unchanged.
    if (y + w * 0.3 > 151) m = pick(w > 12 ? ['PineB', 'PineC'] : ['PineSnowA', 'PineSnowB']);
    else if (d + w < 560) m = pick(d > 330 && w > 5 ? ['OakA', 'OakB'] : ['PineA', 'PineB', 'PineC']);
    else if (d + w < 850) m = pick(w < -5 ? ['AutumnB', 'AutumnA'] : ['AutumnA', 'AutumnC']);
    else if (y > 9) m = pick(w > 7 ? ['Blossom', 'OakA'] : ['OakA', 'OakB']);
    else m = pick(['PalmA', 'PalmB', 'PalmA']);
    if (d > 300 && d < 420 && x < -40 && grove > 0.45) m = 'Blossom';
    prop(m, x, y - 0.25 - g * 0.5, d, turn(), s); post(x, d, 0.45, y - 1, y + 5); claim(x, d, gap); trees++;
  }
  for (let k = 0; k < 30000 && rocks < 300; k++) {
    const x = X0 + R() * NX, d = -200 + R() * 1270, y = H(x, d), g = steep(x, d), n = off(x, d); if (y < 0.5 || inland(x, d) < 2 || n < 4.5 || Math.hypot(x, d + 4) < 64 || (d > plaza.d0 - 4 && Math.abs(x) < 126)) continue;
    if (Math.abs(x - 24) < 30 && d > 394 && d < 446) continue;
    if (g > 1.1 && n > 16 && R() < 0.5) { const dx = H(x + 3, d) - H(x - 3, d), dd = H(x, d + 3) - H(x, d - 3); if (free(x, d, 13)) { prop(pick(['CliffA', 'CliffB', 'CliffC']), x, y - 13, d, Math.atan2(dx, -dd) + Math.PI, 0.8 + R() * 0.3); claim(x, d, 13); rocks++; } continue; }
    if (g > 0.8 || R() > 0.25) continue; const m = pick(['RockA', 'RockA', 'RockB', 'RockB', 'RockC']), r = { RockA: 0.8, RockB: 1.5, RockC: 3 }[m]; if (!free(x, d, r + 2) || n < r + 3.5) continue;
    prop(m, x, y - r * 0.25, d, turn(), 0.8 + R() * 0.5); post(x, d, r * 0.9, y - 1, y + r * 1.5); claim(x, d, r + 1); rocks++;
  }
  // ---- close to the trails, where a rider can see it
  for (let k = 0; k < 90000 && small < 3000; k++) {
    const t = pick([T.easy, T.easy, T.easy, T.jumps, T.jumps]), p = t.path[Math.floor(R() * t.path.length)], w = p.half + 2.7 + R() ** 1.7 * 17, s = R() < 0.5 ? -1 : 1, x = p.x + p.dir[1] * w * s, d = p.d - p.dir[0] * w * s, y = H(x, d);
    if (wetDist(river, x, d) < 8 || off(x, d) < 2.5 || steep(x, d) > 0.6 || y < 2 || d > 962 || Math.hypot(x, d + 4) < 62 || Math.hypot(x - lake.x, d - lake.d) < lake.r + 1 || !free(x, d, 1.1)) continue; const patch = noise(x / 11, d / 11, 70), high = y > 150; let m;
    if (high) { if (R() < 0.7) continue; m = pick(['RockA', 'PineSnowA', 'Crystal']); if (m !== 'RockA' && !free(x, d, 4)) continue; } else if (patch > 0.35) m = pick(d > 580 ? ['FlowersRed', 'FlowersYellow', 'Grass'] : ['FlowersBlue', 'FlowersYellow', 'FlowersRed', 'Grass']); else if (patch < -0.45) m = pick(['Fern', 'Bush', 'Mushroom', 'BushFlower', 'Grass', 'Log', 'Stump']); else m = pick(['Grass', 'Grass', 'Grass', 'Bush', 'BushFlower']);
    const scale = m === 'PineSnowA' ? 0.45 : m === 'Crystal' ? 0.6 : 0.85 + R() * 0.6; prop(m, x, y - 0.06, d, turn(), scale); claim(x, d, m === 'Grass' || m[0] === 'F' ? 1 : 2.2); small++;
  }
  // stones kicked to the side of the trail
  for (const t of [T.easy, T.jumps]) for (let i = 20; i < t.path.length - 30; i += 3) { if (R() < 0.45) continue; const p = t.path[i], s = R() < 0.5 ? -1 : 1, w = p.half + 0.5 + R() * 1.6, x = p.x + p.dir[1] * w * s, d = p.d - p.dir[0] * w * s; if (off(x, d) < 0.3 || off(x, d) > 2.6 || (d > canyon.d0 - 6 && d < canyon.d1 + 4 && Math.abs(x - 24) < 30) || (d > 632 && d < 850 && t === T.jumps) || (x > viaduct.x0 - 3 && x < viaduct.x1 + 3 && Math.abs(d - viaduct.d) < 12)) continue; prop('RockA', x, H(x, d) - 0.12, d, turn(), 0.14 + R() * 0.13); }
  for (const [m, x, d, yaw] of [['HouseTallA', -113, 975, 2.7], ['Cottage', -96, 957, 3.0], ['HouseTallB', 113, 975, -2.7], ['Cottage', 96, 957, 3.3], ['HouseTallA', 80, 953, 3.1], ['HouseTallB', -80, 952, 3.2]]) house(m, x, d, yaw, 6.5, 14);
  // ---- the quay: a market along the back, lamps and flags along the water
  for (let i = 0; i < 9; i++) { const x = -112 + i * 28; if (Math.abs(x + 50) < 13 || Math.abs(x - 10) < 14 || Math.abs(x - 44) < 8) continue; const d = 968; if (free(x, d, 4)) { prop(i % 2 ? 'Stall' : 'StallB', x, H(x, d), d, Math.PI + (R() - 0.5) * 0.3); post(x, d, 1.8, 4, 9); claim(x, d, 5); prop(pick(['Barrels', 'Crates', 'Bench', 'Bench']), x + 4.6, H(x + 4.6, d), d + 1, R() * 3); } }
  for (let i = 0; i < 12; i++) { const x = -116 + i * 21, d = 1056; if (Math.abs(x - 8) < 9 || Math.abs(x + 84) < 9) continue; if (i % 3 === 1) { prop('BannerPole', x, H(x, d), d); prop('BannerCloth', x, H(x, d), d, 0, 1, ['red', 'yellow', 'teal', 'purple'][Math.floor(i / 3)]); } else prop('LampPost', x, H(x, d), d, Math.PI); post(x, d, 0.4, 4, 13); }
  for (const [x, d] of [[-62, 1034], [-14, 1000], [66, 1036], [-112, 1026], [86, 1050], [24, 1046], [-30, 1052], [112, 972]]) if (free(x, d, 3)) { prop('PalmA', x, H(x, d) - 0.1, d, turn(), 1.05); post(x, d, 0.45, 4, 10); claim(x, d, 4); }
  for (let k = 0; k < 40; k++) { const a = (k / 40) * Math.PI * 2, x = lake.x + Math.cos(a) * (lake.r + 1), d = lake.d + (Math.sin(a) * (lake.r + 1)) / 1.15; if (R() < 0.6) prop('Reeds', x, H(x, d), d, turn(), 1 + R() * 0.5); }
  // ---- beach
  for (let k = 0, n = 0; k < 4000 && n < 46; k++) { const s = R() < 0.5 ? -1 : 1, x = s * (134 + R() * 130), d = 960 + R() * 110, y = H(x, d); if (y < 1.2 || y > 4.6 || steep(x, d) > 0.3 || !free(x, d, 6)) continue; const m = pick(['Parasol', 'Parasol', 'Lounger', 'Sandcastle', 'Surfboards']); prop(m, x, y, d, turn()); if (m === 'Parasol') prop('Lounger', x + 1.8, H(x + 1.8, d + 1), d + 1, Math.PI + R() * 0.6); claim(x, d, 7); n++; }
  // ---- sea and sky
  for (const [x, d, s] of [[-430, 720, 1.2], [430, 260, 1.3], [-420, 180, 0.9], [410, 860, 0.8], [-330, 1160, 1], [330, 1160, 1.2], [-470, 500, 0.8]]) prop('SeaStack', x, -3, d, turn(), s);
  for (let k = 0; k < 34; k++) { const a = R() * Math.PI * 2, r = 330 + R() * 620; prop(pick(['CloudA', 'CloudB', 'CloudC']), Math.cos(a) * r, 120 + R() * 170, 450 + Math.sin(a) * r * 1.35, turn(), 1.2 + R() * 1.6); }
  for (let k = 0; k < 7; k++) prop('CloudB', -150 + k * 60 + R() * 20, 168 + R() * 34, -260 - R() * 90, turn(), 1.6);
  return { trees, rocks, small };
}
