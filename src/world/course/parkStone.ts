import type { Station } from './park';
import {
  adaptiveViaduct, bastionWallRide, cairnAt, drystoneWall, parapetGrindLine,
  seatGate, type LevelCtx,
} from '../modules';
import { buildAqueduct, buildParapet, buildRamp, collider, cylCaster, place, TURRET_S_PROF, TURRET_S_ROOF } from '../placement';
import { L } from '../stamps';

// A detached watchtower has the same plinth, overhang and recessed roof as a wall turret.
function watch(ctx: LevelCtx, x: number, z: number) {
  const { c, ground } = ctx;
  const foot = ground.height(x, z) - 0.45;
  place(c, 'turretS', x, foot, z);
  collider(c, {
    kind: 'cyl', x, z, r: 2.4, y0: foot - 2, y1: foot + 14, thread: true, name: 'watchman',
    prof: TURRET_S_PROF, foot, roof: foot + TURRET_S_ROOF[0], roofR: TURRET_S_ROOF[1],
  });
  c.casters.push(cylCaster(x, z, 2.4, foot - 2, foot + 14));
}

export const stoneStations: Station[] = [
  {
    name: 'Needle Gates',
    hint: 'Chain eight arches. The openings shrink as you gain speed.',
    build(ctx, x, z) {
      const chain = ctx.chain();
      [0, -3, 4, -4, 4.5, -4.5, 4.5, 0].forEach((dx, i) => {
        seatGate(ctx, x + dx, z - 40 - i * 45, i, chain, {
          scale: i === 0 ? 0.9 : 0.67 - i * 0.035, alabaster: i % 2 === 1,
        });
      });
    },
  },
  {
    name: 'Watchmen',
    hint: 'Pass between the towers. Steer early for the next pair.',
    build(ctx, x, z) {
      const chain = ctx.chain();
      [0, 4, -4, 4, -4, 0].forEach((offset, index) => {
        const cx = x + offset, cz = z - 44 - 60 * index;
        const spread = 6 - 0.3 * index;
        watch(ctx, cx - spread, cz);
        watch(ctx, cx + spread, cz);
        ctx.c.rings.push({ x: cx, y: ctx.ground.height(cx, cz) + 1.45, z: cz, r: 1.4, index, chain });
      });
    },
  },
  {
    name: 'Shepherd’s Hurdles',
    hint: 'Hop the stone rows or carve through alternating gaps.',
    build(ctx, x, z) {
      for (let i = 0; i < 6; i++) {
        const cz = z - 50 - i * 57;
        const side = i % 2 ? 1 : -1;
        for (let j = -5; j <= 5; j++) {
          if (j * side === 2 || j * side === 3) continue;
          cairnAt(ctx, x + 2 * j, cz, 0, 1 + 0.06 * i);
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
    name: 'Relay Rails',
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
    hint: 'Pop across the breaks. Cairns mark each landing.',
    build(ctx, x, z) {
      drystoneWall(ctx, z - 35, { len: 120, offset: 0, gaps: 1, gapLen: 3.5, cairns: true, name: 'First Cut' });
      drystoneWall(ctx, z - 193, { len: 155, offset: 0, gaps: 2, gapLen: 5.5, cairns: true, name: 'Twin Cuts' });
    },
  },
  {
    name: 'Underbridge',
    hint: 'Start on the left. Cross under each arch to the next ring.',
    build(ctx, x, z) {
      const top = z - 55;
      const spans: [number, number][] = [];
      const chain = ctx.chain();
      for (let i = 0; i <= 4; i++) {
        const cz = top - 72 * i;
        if (i < 4) spans.push([cz, cz - 72]);
        const cx = x + (i % 2 ? 8 : -8);
        ctx.c.rings.push({ x: cx, z: cz, y: ctx.ground.height(cx, cz) + 1.9, r: 1.8, index: i, chain });
      }
      buildAqueduct(ctx.c, x, spans, (zz) => ctx.ground.height(x, zz) + 13, 'High Arches');
    },
  },
  {
    name: 'Broken Causeway',
    hint: 'Hop twice to stay on the bridge, or drop into the ravine.',
    build(ctx, x, z) {
      adaptiveViaduct(ctx, z - 47, {
        x, name: 'Broken Causeway', spans: 8, halfW: 9, bankSoft: 5, depth: 8, floorBerms: 3,
        gaps: [
          { after: 2, len: 6, points: 250, name: 'Hairline' },
          { after: 5, len: 10, points: 500, name: 'The Breach', updraft: true },
        ],
      });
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
