import type { Station } from './park';
import {
  adaptiveViaduct, bastionWallRide, cairnAt, drystoneWall, parapetGrindLine,
  seatGate, type LevelCtx,
} from '../modules';
import { buildAqueduct, buildParapet, buildRamp, collider, cylCaster, place, TURRET_S_PROF, TURRET_S_ROOF } from '../placement';
import { L } from '../stamps';

// A detached watchtower has the same plinth, overhang and recessed roof as a wall turret.
export function watch(ctx: LevelCtx, x: number, z: number) {
  const { c, ground } = ctx;
  const foot = ground.height(x, z) - 0.45;
  place(c, 'turretS', x, foot, z);
  collider(c, {
    kind: 'cyl', x, z, r: 2.4, y0: foot - 2, y1: foot + 14, thread: true, name: 'watchman',
    prof: TURRET_S_PROF, foot, roof: foot + TURRET_S_ROOF[0], roofR: TURRET_S_ROOF[1],
  });
  c.casters.push(cylCaster(x, z, 2.4, foot - 2, foot + 14));
}

// Keep the openings and the steering cues on the same line. The last two
// gaps line up so there is room to straighten the bike before the squeeze.
export const needles = [0, -3, 3.5, -3.5, 2.5, -2, 0, 0].map((dx, i) => ({
  dx, distance: 40 + 45 * i, width: [15, 12, 10, 8, 6.5, 5, 4, 3][i],
}));

// The suggested route and the rider's prompts use the same coordinates as the obstacles.
// Riders can carry extra speed from a trick over each row. Give the last
// two jumps another metre to get both wheels above the taller stones.
export const stoneRows = [15, 16, 16, 16, 17, 17].map((lead, i) => ({
  distance: 50 + 57 * i, opening: i % 2 ? 5 : -5, lead,
}));
export const piers = Array.from({ length: 5 }, (_, i) => ({
  distance: 55 + 72 * i, dx: i % 2 ? 8.5 : -8.5,
}));

function towerRamp(ctx: LevelCtx, x: number, z: number, height: number) {
  const y = ctx.ground.height(x, z);
  const slope = (ctx.ground.height(x, z - 18) - y) / 18;
  ctx.ground.add(L.pad(x, z - 9, y + 9 * slope, 4, 2, { halfL: 10, slope, tag: 'tower-ramp' }));
  buildRamp(ctx.c, x, z, 0, { y: y - 0.025, slope, name: 'Tower jump' });
  ctx.c.decks[ctx.c.decks.length - 1].rampH = height;
}

export const stoneStations: Station[] = [
  {
    name: 'Needle Gates',
    hint: 'Weave through eight openings. The last one is just 3 m wide.',
    build(ctx, x, z) {
      const chain = ctx.chain();
      needles.forEach(({ dx, distance, width }, i) => {
        seatGate(ctx, x + dx, z - distance, i, chain, { scale: width / 18, alabaster: i % 2 === 1 });
      });
    },
  },
  {
    name: 'Watchmen',
    hint: 'Ride the ramps between narrowing towers. Land tricks for speed.',
    build(ctx, x, z) {
      [0, 2, -1.7, 0, 0, 0].forEach((offset, index) => {
        const cx = x + offset, cz = z - 44 - 60 * index;
        const spread = 7 - 0.54 * index;
        if (index === 3 || index === 5) towerRamp(ctx, cx, cz + 32, index === 3 ? 1.9 : 2.7);
        watch(ctx, cx - spread, cz);
        watch(ctx, cx + spread, cz);
      });
    },
  },
  {
    name: 'Shepherd’s Hurdles',
    hint: 'Hop at yellow or steer through the green openings.',
    build(ctx, x, z) {
      for (const [i, { distance, opening }] of stoneRows.entries()) {
        const cz = z - distance;
        for (let j = -5; j <= 5; j++) {
          if (Math.abs(2 * j - opening) < 2) continue;
          cairnAt(ctx, x + 2 * j, cz, 0, 0.8 + 0.04 * i);
        }
        ctx.c.gaps.push({ name: 'Hurdle ' + (i + 1), x, halfW: 1, zTop: cz + 1, zBot: cz - 1, points: 100 });
      }
    },
  },
  {
    name: 'Serpent Spine',
    hint: 'Roll onto the coping. Hold a manual around the bends.',
    build(ctx, x, z) {
      ctx.spine.weave(z - 72, 256, 5.5, 4);
      drystoneWall(ctx, z - 39, { len: 300, offset: 0, gaps: 0, name: 'Serpent' });
      const chain = ctx.chain();
      for (let i = 0; i < 4; i++) {
        const cz = z - 104 - i * 64;
        seatGate(ctx, ctx.spine.x(cz), cz, i, chain, { scale: 0.55 });
      }
    },
  },
  {
    name: 'Rail Bypass',
    hint: 'Hop to the right rail before the break, then back to the left.',
    build(ctx, x, z) {
      // Leave a full transfer window at either end of the bypass. No run-out
      // beneath the middle rail: the rider reaches it from the first coping.
      parapetGrindLine(ctx, z - 31, { x, len: 114, name: 'Outbound' });
      parapetGrindLine(ctx, z - 201, { x, len: 142, name: 'Return' });
      buildParapet(ctx.c, x + 3, z - 80, z - 307, 'Bypass');
    },
  },
  {
    name: 'Missing Teeth',
    hint: 'Grind the blue ledge. Hop three longer breaks, from yellow to green.',
    build(ctx, x, z) {
      parapetGrindLine(ctx, z - 35, { x, len: 66, name: 'First tooth' });
      for (const [edge, gap, end] of [[113, 6, 200], [200, 9, 272], [272, 12, 365]]) {
        const zTop = z - edge, zBot = zTop - gap;
        buildParapet(ctx.c, x, zBot, z - end, 'Tooth');
        ctx.c.gaps.push({ name: gap + ' m break', x, halfW: 1, zTop, zBot, points: gap * 35, crossing: 'rail' });
      }
    },
  },
  {
    name: 'Underbridge',
    hint: 'Follow the blue dashes under the bridge. Pass the first pillar on the left.',
    build(ctx, x, z) {
      const spans: [number, number][] = [];
      for (let i = 1; i < piers.length; i++) spans.push([z - piers[i - 1].distance, z - piers[i].distance]);
      buildAqueduct(ctx.c, x, spans, (zz) => ctx.ground.height(x, zz) + 13, 'High Arches');
    },
  },
  {
    name: 'Broken Causeway',
    hint: 'Ride the middle or either blue edge. Hop at both yellow stripes.',
    build(ctx, x, z) {
      const first = ctx.c.gaps.length;
      adaptiveViaduct(ctx, z - 47, {
        x, name: 'Broken Causeway', spans: 8, halfW: 9, bankSoft: 5, depth: 8, floorBerms: 3,
        gaps: [
          { after: 2, len: 6, points: 250, name: 'Hairline' },
          { after: 5, len: 10, points: 500, name: 'The Breach', updraft: true },
        ],
      });
      for (const gap of ctx.c.gaps.slice(first)) gap.crossing = 'bridge';
    },
  },
  {
    name: 'High Road',
    hint: 'Take the ramp onto the bridge or grind the left wall.',
    build(ctx, x, z) {
      const toe = z - 40, cx = x + 1;
      const y = ctx.ground.height(cx, toe);
      const slope = (ctx.ground.height(cx, toe - 18) - y) / 18;
      ctx.ground.add(L.pad(cx, toe - 5, y + 5 * slope, 4.3, 2, { halfL: 14, slope, tag: 'high-road' }));
      buildRamp(ctx.c, cx, toe, 0, { y: y - 0.04, slope, name: 'High Road' });
      const spans: [number, number][] = [];
      for (let i = 0; i < 6; i++) spans.push([toe - 24 - i * 36, toe - 60 - i * 36]);
      buildAqueduct(ctx.c, cx, spans, (zz) => ctx.ground.height(cx, zz) + 3.6, 'High Road', { alabaster: true });
      parapetGrindLine(ctx, z - 30, { x: x - 7, len: 254, name: 'Low Road' });
      seatGate(ctx, x, z - 356, 0, ctx.chain(), { scale: 0.86 });
    },
  },
  {
    name: 'Wall to Wall',
    hint: 'Turn right up each ramp. Ride the battlements, then peel left.',
    build(ctx, x, z) {
      for (const d of [43, 197]) {
        bastionWallRide(ctx, z - d, { snap: false, runIn: 16, name: 'Wall to Wall' });
      }
    },
  },
];
