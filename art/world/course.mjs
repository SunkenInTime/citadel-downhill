// Everything with a shape the bike can touch: ramps, bridges, roofs, rails, balloons, walls. Each
// entry also places its model, so what you see and what you ride come from one line.
import { trails, jumps, kickers, viaduct, dragon, village, plaza, canyon, TOP } from './plan.mjs';
import fs from 'node:fs';
import { NX, ND, X0, D0, clamp, mix } from './terrain.mjs';

export function layout({ T, H }) {
  const decks = [], rails = [], items = [], posts = [], blocks = [], props = [], blocked = [];
  const r2 = (...a) => a.map(x => (typeof x === 'number' ? Math.round(x * 1000) / 1000 : x));
  /** A model. yaw 0 faces an approaching rider coming down the island. tilt leans its far end up (radians). */
  const prop = (mesh, x, y, d, yaw = 0, scale = 1, tint = '', tilt = 0) => props.push(r2(mesh, x, y, -d, yaw, scale, tint, tilt));
  const keep = (x, d, r) => blocked.push([x, d, r]);
  const run = T.jumps.path, at = (path, d) => path[clamp(path.findIndex(p => p.d >= d), 0, path.length - 1)];
  const yawOf = p => Math.atan2(-p.dir[0], p.dir[1]);
  const kicker = (kind, x, y, d, yaw = 0, slope = 0) => { const k = kickers[kind]; decks.push(r2(x, y, -d, yaw, k.half, k.len, slope, k.lip, 'ramp')); prop('Kicker' + kind, x, y, d, yaw, 1, '', Math.atan(slope)); keep(x, d + k.len / 2, k.len * 0.8); };
  const deck = (x, y, d, yaw, half, len, slope, name) => decks.push(r2(x, y, -d, yaw, half, len, slope, 0, name));
  const canvas = (x, y, d, r, sag = 0, to) => items.push(r2('canvas', x, y, -d, r, sag, ...(to ? [to[0], to[1], -to[2]] : [])));
  const post = (x, d, r, lo, hi) => posts.push(r2(x, -d, r, lo, hi));
  const block = (x, d, hx, hz, turn, lo, hi) => blocks.push(r2(x, -d, hx, hz, turn, lo, hi));

  // ---- the summit
  prop('Keep', 0, TOP + 0.4, -64, Math.PI); block(0, -64, 34, 19, 0, TOP - 2, TOP + 60); keep(0, -64, 48);
  prop('SpireSnow', -92, 176, -146, 0.4, 1.15); prop('SpireSnow', 20, 180, -178, 2.1, 1.5); prop('SpireSnow', 118, 170, -140, 4, 1.05); prop('SpireSnow', -30, 190, -140, 5.1, 0.8);
  const starts = [['easy', -32, 'ROYAL ROAD', 'green'], ['jumps', 0, 'DRAGON RUN', 'orange'], ['sky', 32, 'CLOUD LINE', 'purple']];
  for (const [, x, text, tint] of starts) { prop('StartGate', x, TOP, 42, 0); prop('StartGateTint', x, TOP, 42, 0, 1, tint); for (const s of [-1, 1]) post(x + s * 5.4, 42, 0.8, TOP - 1, TOP + 7); keep(x, 42, 9); props.push(['@sign', x, TOP + 7, -42, 0, 1, text, 0]); }
  for (const s of [-1, 1]) {
    for (const [x, d] of [[16, 41], [50, 40]]) { prop('Brazier', s * x, TOP, d); post(s * x, d, 1, TOP, TOP + 2); }
    for (const [x, d] of [[16, -30], [40, -30], [58, 6]]) { prop('BannerPole', s * x, H(s * x, d), d, s * 0.3); prop('BannerCloth', s * x, H(s * x, d), d, s * 0.3, 1, s > 0 ? 'blue' : 'red'); post(s * x, d, 0.4, TOP - 3, TOP + 9); }
    prop('Tower', s * 62, H(s * 62, -28) - 1, -28); post(s * 62, -28, 4, TOP - 5, TOP + 24); keep(s * 62, -28, 9);
    for (let k = 0; k < 4; k++) { const x = s * (64.5 + k * 0.5), d = -18 + 12 * k; prop('Wall', x, H(x, d) - 0.8, d, Math.PI / 2 + s * 0.02 * k); block(x, d, 1.3, 6, 0, TOP - 6, TOP + 5); }
  }
  prop('Statue', 0, TOP, -16, Math.PI, 0.8); post(0, -16, 3.2, TOP, TOP + 9); keep(0, -16, 8);

  // Three nests before the gates (roblox/park/shared/Eggs.luau has the same places), and a plinth for each dragon.
  for (const x of [-25.5, 6.5, 38.5]) { prop('Nest', x, H(x, 31) - 0.06, 31, x * 0.2); keep(x, 31, 4); }
  for (const x of [0.6, -2.9, 26, 29.5]) for (let g = 0; g < 4; g++) { const d = 990 + g * 5.6; prop('HatchPad', x, H(x, d) - 0.02, d, 0, 0.8); post(x, d, 0.95, H(x, d) - 1, H(x, d) + 0.6); keep(x, d, 2); }
  // The boards behind the shop pads. Heist.luau writes on them.
  for (const x of [-20, -13, -6, 10, 17, 24]) { prop('HatchSign', x, H(x, 1022) - 0.05, 1022, 0, 1.9); post(x, 1022, 0.7, H(x, 1022) - 1, H(x, 1022) + 4); keep(x, 1021, 4); }

  // ---- Dragon Run
  for (const j of jumps) {
    const k = kickers[j.kind], toe = at(run, j.d - k.len), lip = at(run, j.d), slope = clamp((lip.y - toe.y) / k.len, -0.3, 0);
    kicker(j.kind, toe.x, toe.y - 0.03, toe.d, yawOf(toe), slope);
  }
  // The canyon: miss the far side and a trampoline on a rock in the river sends you on.
  const far = at(run, canyon.d1 + 2); const perch = far.y - 3.5;
  canvas(24, perch, canyon.perch, 8, 0.3, [20, 24, canyon.d1 + 20]); prop('TrampRing', 24, perch, canyon.perch); prop('TrampMat', 24, perch, canyon.perch); prop('CliffB', 24, perch - 24.5, canyon.perch, 0.3, 0.98); keep(24, canyon.perch, 24);
  // The dragon.
  const dg = at(run, dragon.d), slope = (at(run, dragon.to - 2).y - at(run, dragon.from + 2).y) / (dragon.to - dragon.from - 4), tilt = Math.atan(slope), c = Math.cos(tilt), s = Math.sin(tilt);
  for (const m of ['Dragon', 'DragonTail1', 'DragonTail2', 'DragonTail3']) prop(m, dragon.x, dg.y, dragon.d, 0, 1, '', tilt); keep(dragon.x, 520, 40); keep(dragon.x, 570, 34);
  const bone = []; const sp = dragon.spine; for (let i = 0; i < sp.length - 1; i++) for (let k = 0; k < 4; k++) { const q = j => sp[clamp(j, 0, sp.length - 1)], t = k / 4, f = a => 0.5 * (2 * q(i)[a] + (q(i + 1)[a] - q(i - 1)[a]) * t + (2 * q(i - 1)[a] - 5 * q(i)[a] + 4 * q(i + 1)[a] - q(i + 2)[a]) * t * t + (3 * q(i)[a] - q(i - 1)[a] - 3 * q(i + 1)[a] + q(i + 2)[a]) * t ** 3); bone.push([f(0), f(1)]); } bone.push(sp[sp.length - 1]);
  rails.push(bone.flatMap(([a, u]) => r2(dragon.x, dg.y + a * s + u * c + 0.02, -(dragon.d + a * c - u * s))));
  for (const sx of [-1, 1]) for (let a = 2; a < 62; a += 6) block(dragon.x + sx * 8.2, dragon.d + a, 0.8, 3.2, 0, dg.y + a * slope - 2, dg.y + a * slope + 5);
  // Old Town: over the roofs, or down the streets either side.
  village.rows.forEach((d, i) => {
    const g = at(run, d).y; prop('RoofHouse' + 'ABC'[i % 3], village.x, g, d);
    for (const e of [-1, 1]) deck(village.x, g + 6.1, d + e * 5, 0, 6.5, 5.02, -e * 0.18, 'roof');
    // Pads down the far side keep the speed up from roof to roof.
    if (i < 4) { const e = 4.4, y = g + 6.1 + 0.9 - e * 0.18; items.push(r2('boost', village.x, y, -(d + e), 3, 0)); prop('BoostPad', village.x, y + 0.04, d + e, 0, 0.8, '', -Math.atan(0.18)); }
    block(village.x, d, 5.6, 9, 0, g - 5, g + 5); keep(village.x, d, 13);
  });
  // Planks: off the ledge, from each roof down to the next, and off the last one. Fast riders fly over them.
  const eave = d => at(run, d).y + 5.2, rows = village.rows, hops = [[631, H(24, 630.5) + 0.02, rows[0] - 9.6, eave(rows[0]) + 0.05]];
  rows.forEach((d, i) => { const n = rows[i + 1]; hops.push(n ? [d + 9.6, eave(d) + 0.1, n - 9.6, eave(n) + 0.05] : [d + 9.6, eave(d) + 0.1, d + 30, at(run, d + 30).y]); });
  for (const [a, ya, b, yb] of hops) { const slope = (yb - ya) / (b - a), n = Math.ceil((b - a) / 5.9), size = 0.5; deck(village.x, (ya + yb) / 2, (a + b) / 2, 0, 3, (b - a) / 2 + 0.2, slope, 'plank'); for (let k = 0; k < n; k++) { const t = (k + 0.5) / n; prop('Pier', village.x, mix(ya, yb, t) - 0.01, mix(a, b, t), 0, size, '', Math.atan(slope)); } }
  // ---- the viaduct on the Royal Road
  const vy = x => { const p = T.easy.path.filter(q => q.d > 560 && q.d < 620).reduce((a, b) => (Math.abs(a.x - x) < Math.abs(b.x - x) ? a : b)); return p.y; };
  const ya = vy(viaduct.x0 - 2), yb = vy(viaduct.x1 + 2), bay = (viaduct.x1 - viaduct.x0) / viaduct.bays, vs = (yb - ya) / (viaduct.x1 - viaduct.x0);
  for (let i = 0; i < viaduct.bays; i++) { const x = viaduct.x0 + bay * (i + 0.5), y = ya + (x - viaduct.x0) * vs + 0.05; deck(x, y, viaduct.d, -Math.PI / 2, 5, bay / 2 + 0.6, vs, 'bridge'); prop('BridgeStone', x, y, viaduct.d, -Math.PI / 2, bay / 16, '', Math.atan(vs)); for (const e of [-1, 1]) block(x, viaduct.d + e * 5.1, bay / 2 + 0.4, 0.4, 0, y - 1.5, y + 1); keep(x, viaduct.d, 14); }

  // ---- Cloud Line: a ramp off the summit, then whatever sky.mjs hung up there
  const launch = T.sky.path, toe = at(launch, 66), lip = at(launch, 78); kicker('M', toe.x, toe.y - 0.03, toe.d, yawOf(toe), clamp((lip.y - toe.y) / 12, -0.3, 0));
  const hues = ['red', 'yellow', 'teal', 'purple', 'orange', 'blue', 'pink', 'green'];
  JSON.parse(fs.readFileSync(new URL('./skyline.json', import.meta.url), 'utf8')).forEach((o, i, all) => {
    const next = all[i + 1], to = next && [24, next.x, next.d];
    const ux = -Math.sin(o.yaw), ud = Math.cos(o.yaw);
    if (o.kind === 'balloon') { const big = o.size ?? 1; canvas(o.x, o.y, o.d, 7.8 * big, 0.3, to); prop('BalloonBody', o.x, o.y, o.d, i, big); prop('BalloonTint', o.x, o.y, o.d, i, big, hues[i % 8]); }
    else if (o.kind === 'perch') { const big = o.size ?? 1; canvas(o.x, o.y, o.d, 7.6 * big, 0.3, to); prop('TrampRing', o.x, o.y, o.d, 0, big); prop('TrampMat', o.x, o.y, o.d, 0, big); const g = H(o.x, o.d), h = o.y - 2.2 - g; prop('CliffA', o.x, o.y - 2.4 - 22 * Math.max(0.75, (h + 3) / 22), o.d, i, Math.max(0.75, (h + 3) / 22)); keep(o.x, o.d, 11 * big); }
    else {
      deck(o.x, o.y, o.d, o.yaw, 13, 16, 0, 'isle'); prop('IsletB', o.x, o.y, o.d, o.yaw + 0.4, 1.35);
      if (o.kind === 'isle') { items.push(r2('boost', o.x + ux * 0.8, o.y, -(o.d + ud * 0.8), 3, 0)); prop('BoostPad', o.x + ux * 0.8, o.y + 0.02, o.d + ud * 0.8, o.yaw, 0.8); }
      if (o.kind === 'isle') kicker('S', o.x + ux * 4, o.y - 0.02, o.d + ud * 4, o.yaw);
      else { // the last isle: a long rail down to the harbour
        const a = [o.x + ux * 6, o.y + 0.75, o.d + ud * 6], b = [44, plaza.y + 1, 982], n = 14, pts = [];
        for (let k = 0; k <= n; k++) { const t = k / n; pts.push([mix(a[0], b[0], t * t * (3 - 2 * t)), mix(a[1], b[1], t) - Math.sin(t * Math.PI) * 5, mix(a[2], b[2], t)]); }
        rails.push(pts.flatMap(p => r2(p[0], p[1], -p[2]))); for (let k = 0; k < n; k++) props.push(['@rail', ...r2(...pts[k], ...pts[k + 1])]);
      }
    }
  });
  // ---- the harbour
  const P = plaza.y;
  kicker('M', -70, P, 1010, Math.PI / 2); kicker('M', 78, P, 1010, -Math.PI / 2); kicker('S', 0, P, 1038, Math.PI); kicker('S', -96, P, 984, Math.PI); kicker('S', 98, P, 984, Math.PI);
  for (const [x, d, y] of [[-46, 1036, 1.6], [46, 1036, 1.6], [-96, 1040, 2], [100, 1040, 2]]) { canvas(x, P + y, d, 8, 0.3); prop('TrampRing', x, P + y, d); prop('TrampMat', x, P + y, d); keep(x, d, 9); }
  const plain = (a, b) => { rails.push([a[0], a[1], -a[2], b[0], b[1], -b[2]].map(v => Math.round(v * 1000) / 1000)); props.push(['@rail', ...a, ...b]); };
  plain([-40, P + 0.8, 976], [-40, P + 0.8, 1014]); plain([52, P + 0.8, 976], [52, P + 0.8, 1016]); plain([-20, P + 0.8, 1052], [26, P + 0.8, 1052]);
  prop('FinishArch', run.at(-1).x, P, 984); for (const e of [-1, 1]) post(run.at(-1).x + e * 7.9, 984, 0.9, P, P + 8);
  for (const x of [-30, 34]) { prop('LiftStation', x, P, 1024, x < 0 ? 0.5 : -0.5); keep(x, 1024, 12); }
  for (let k = 0; k < 6; k++) { const d = 1067 + 12 * k; prop('Pier', 8, P + 0.02, d); deck(8, P + 0.02, d, 0, 6, 6.05, 0, 'pier'); }
  for (let k = 0; k < 3; k++) { const d = 1067 + 12 * k; prop('Pier', -84, P + 0.02, d); deck(-84, P + 0.02, d, 0, 6, 6.05, 0, 'pier'); }
  kicker('M', 8, P + 0.02, 1121);
  prop('Galleon', 62, 0.2, 1112, 0.25); prop('Sailboat', -58, 0.1, 1100, 2.3); prop('Sailboat', -190, 0.1, 1150, 0.9, 1.1, ''); prop('Sailboat', 170, 0.1, 1190, 5.2, 1); prop('Rowboat', -76, 0.1, 1082, 0.4); prop('Rowboat', 20, 0.1, 1084, 1.9); for (const [x, d] of [[-120, 1110], [-20, 1160], [110, 1150], [60, 1165]]) prop('Buoy', x, 0, d);
  prop('Lighthouse', 196, H(196, 1040) - 0.5, 1040, 0.6); post(196, 1040, 6, -5, 40); keep(196, 1040, 16);
  // ---- the lift line up the hill
  const lift = [[-30, 1024], [-36, 900], [-24, 780], [-18, 660], [-22, 520], [-34, 400], [-30, 260], [-52, 130], [-52, 26]];
  const cable = lift.map(([x, d], i) => { const y = H(x, d); if (i && i < lift.length - 1) { prop('LiftPylon', x, y - 0.5, d, 0); post(x, d, 1, y - 2, y + 15); keep(x, d, 5); } return [x, y + (i && i < lift.length - 1 ? 15 : 8), d]; });
  prop('LiftStation', -52, H(-52, 26), 26, 1.2, 0.9); keep(-52, 26, 11);
  return { decks, rails, items, posts, blocks, props, blocked, cable, prop, canvas, deck, kicker, post, block, keep, plain, at };
}
