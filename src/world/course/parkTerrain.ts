import type { Station } from './park';
import {
  type LevelCtx, cairnAt, carveLine, citadelKicker, hipJump, pumpTrack, seatGate,
  sideHit, stepDownJump, tabletopJump,
} from '../modules';
import { band, L, sstep } from '../stamps';

/** Guide rings follow the finished surface so the same line works on any row. */
function trail(ctx: LevelCtx, points: [number, number][], rise = 1.8) {
  const chain = ctx.chain();
  points.forEach(([x, z], index) => {
    ctx.c.rings.push({ x, z, y: ctx.ground.height(x, z) + rise, r: 2, index, chain });
  });
}

/** Cross sections in metres from the lane centre and start. Ease both ends into the meadow. */
function channel(ctx: LevelCtx, x: number, z: number, tag: string, shape: (u: number, d: number) => number) {
  ctx.ground.add({
    x0: x - 14, x1: x + 14, z0: z - 30, z1: z - 370, tag,
    fn(px, pz, h) {
      const u = px - x, d = z - pz;
      return h + shape(u, d) * band(u, 10, 4) * sstep(30, 62, d) * sstep(370, 330, d);
    },
  });
}

export const terrainStations: Station[] = [
  {
    name: 'Bellows',
    hint: 'Pump each downslope. The crests get closer after each arch.',
    build(ctx, x, z) {
      const chain = ctx.chain();
      let toe = z - 34;
      for (const [index, wavelength] of [26, 23, 20].entries()) {
        const end = pumpTrack(ctx, toe, { count: 4, wavelength, amp: 0.45 + index * 0.05, halfW: 6 }).z1;
        seatGate(ctx, x, end - 8, index, chain, { scale: 0.8 });
        toe = end - 16;
      }
    },
  },
  {
    name: 'Three Crowns',
    hint: 'Roll the table, clear the double, then trick the drop.',
    build(ctx, _x, z) {
      tabletopJump(ctx, z - 40, { lip: 2, ramp: 11, speed: 21, halfW: 5, maxDrop: 1, landAngle: 20 });
      tabletopJump(ctx, z - 134, { lip: 2.8, ramp: 13, speed: 27, halfW: 5, double: 2, maxDrop: 1, landAngle: 20 });
      stepDownJump(ctx, z - 234, { lip: 3.6, ramp: 16, speed: 32, halfW: 6, drop: 2, maxDrop: 2, landAngle: 21 });
    },
  },
  {
    name: 'Skip Stones',
    hint: 'Zigzag between the little kickers or skim the centre.',
    build(ctx, x, z) {
      const points: [number, number][] = [];
      for (let i = 0; i < 5; i++) {
        const side = i % 2 ? 1 : -1;
        const toe = z - 43 - i * 68;
        const lip = sideHit(ctx, x + side * 7.5, toe, { halfW: 3.5, lip: 1.6, rotY: side * 0.12 });
        points.push([lip.lipX - side * 1.6, lip.lipZ - 10]);
        cairnAt(ctx, x + side * 13, toe - 6);
      }
      trail(ctx, points, 3.2);
    },
  },
  {
    name: 'The Flume',
    hint: 'Surf the halfpipe. Climb each bank to catch its ring.',
    build(ctx, x, z) {
      channel(ctx, x, z, 'halfpipe', (u) => 0.055 * Math.max(0, Math.abs(u) - 1) ** 2 - 2.6);
      trail(ctx, [70, 137, 204, 271, 338].map((d, i) => [x + (i % 2 ? -7 : 7), z - d]));
    },
  },
  {
    name: 'Serpentine',
    hint: 'Drift along the outer banks. Release to boost across.',
    build(ctx, x, z) {
      carveLine(ctx, z - 32, { turns: 5, turnLen: 66, amp: 5.5, bank: 23, halfW: 8, height: 4, offset: 0 });
      trail(ctx, [65, 131, 197, 263, 329].map((d, i) => [x + (i % 2 ? -5 : 5), z - d]));
    },
  },
  {
    name: 'Wishbone',
    hint: 'Angle off either hip. Cut back through the middle arch.',
    build(ctx, x, z) {
      ctx.ground.add(L.bed(() => x, z - 32, z - 375, 8, 15, ctx.spine.y, x, x));
      for (const [i, d] of [42, 213].entries()) {
        const hip = hipJump(ctx, z - d, {
          lip: 2.5, ramp: 13, band: i ? [23, 30] : [18, 24], halfW: 5, maxDrop: 2, hip: 22, landAngle: 22,
        });
        // Keep a flat crown at the seam of the two faces. Otherwise the tyre normal
        // on a single triangle can throw a straight landing sideways into the next lane.
        const stamp = ctx.ground.stamps[ctx.ground.stamps.length - 1], face = stamp.fn;
        stamp.fn = (px, pz, h) => {
          const u = px - x;
          return face(x + u * sstep(1.5, 5, Math.abs(u)), pz, h);
        };
        for (const lane of hip.lanes) {
          const run = i ? 21 : 17;
          const y = lane.lipY + 1.2;
          ctx.c.rings.push({ x: x + run * lane.gx, z: lane.lipZ + run * lane.gz, y, r: 2.5, index: 0, chain: ctx.chain() });
        }
      }
      seatGate(ctx, x, z - 171, 0, ctx.chain(), { scale: 0.72 });
    },
  },
  {
    name: 'Fault Lines',
    hint: 'Pedal into three wider cuts. Pop at the paired stones.',
    build(ctx, x, z) {
      for (const [i, d] of [40, 144, 263].entries()) {
        const toe = z - d;
        const gap = 13 + 4 * i, lip = 2.6 + i * 0.4;
        // Round both edges of the cut so a short jump can roll out without hitting a wall.
        ctx.ground.add(L.profile(() => x, toe, gap + 25, 5, 7, d => {
          if (d <= 13) return lip * (d / 13) ** 1.7;
          return lip * (1 - sstep(13, 18, d)) - (2.5 + i) * sstep(16, 22, d) * sstep(gap + 25, gap + 13, d);
        }, x, x, 'fault'));
        ctx.c.gaps.push({
          x, zTop: toe - 16, zBot: toe - 16 - gap, halfW: 5,
          name: ['Fissure', 'Cleft', 'Chasm'][i], points: 200 + i * 100,
        });
        for (const side of [-1, 1]) cairnAt(ctx, x + side * 6, toe - 12);
      }
    },
  },
  {
    name: 'Cross Stitch',
    hint: 'Swap sides at the saddles to stay on the raised line.',
    build(ctx, x, z) {
      // Two sinusoidal ridges trade height at every crossing.
      const axis = (d: number) => 5.5 * Math.sin((d - 40) * Math.PI / 64);
      channel(ctx, x, z, 'braid', (u, d) => {
        const a = axis(d);
        const high = 3.4 * band(u - a, 1.4, 6);
        const low = 1.3 * band(u + a, 1.4, 5);
        return Math.max(high, low) - 1.4;
      });
      trail(ctx, [72, 136, 200, 264, 328].map(d => [x + axis(d), z - d]));
    },
  },
  {
    name: 'Razorback',
    hint: 'Balance on the narrowing ridge. Hop both notches.',
    build(ctx, x, z) {
      channel(ctx, x, z, 'knife-edge', (u, d) => {
        const width = 4.5 - 3.5 * sstep(60, 330, d);
        const notches = band(d - 146, 1.5, 6) + band(d - 267, 3, 7);
        return (4.2 - 2 * notches) * band(u, width, 6) - 2;
      });
      for (const d of [146, 267]) {
        ctx.c.gaps.push({ name: d === 146 ? 'First notch' : 'Last notch', x, halfW: 3, zTop: z - d + 4, zBot: z - d - 4, points: 300 });
      }
      trail(ctx, [75, 125, 193, 244, 325].map(d => [x, z - d]));
    },
  },
  {
    name: 'Sky Choir',
    hint: 'Build speed over the rollers. Spin off the stone lips.',
    build(ctx, x, z) {
      const first = ctx.ground.stamps.length;
      ctx.ground.add(L.bed(() => x, z - 28, z - 379, 6, 6, ctx.spine.y, x, x));
      pumpTrack(ctx, z - 32, { count: 3, wavelength: 21, halfW: 6 });
      citadelKicker(ctx, z - 97, { band: [25, 29], halfW: 6, maxDrop: 2, landAngle: 20 });
      citadelKicker(ctx, z - 222, { band: [26, 34], halfW: 6, maxDrop: 2, landAngle: 20 });
      // Keep both landings level across the lane, even beside the wall's guard band.
      for (const stamp of ctx.ground.stamps.slice(first)) {
        const fn = stamp.fn;
        stamp.protect = false;
        stamp.fn = (u, v, h) => h + band(u - x, 6, 6) * (fn(u, v, h) - h);
      }
      seatGate(ctx, x, z - 366, 0, ctx.chain(), { scale: 1, alabaster: true });
    },
  },
];
