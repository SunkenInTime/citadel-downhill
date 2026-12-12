// ?shot=establishing|chase|wide|air|rail|railSide|railFish|railFishSide : deterministic rider + camera placement, time frozen
// (GAME_DESIGN §3.5 / §4.3). Sets __telemetry.shotReady once the frame has settled.
import { Vector3 } from 'three/webgpu';
import type { Game } from '../app/Game';
import { DT, PHYS, TITLE_VISTA } from '../config/tuning';
import { emptyInput, snapshot, emptySnapshot } from '../sim/RiderState';
import { step } from '../sim/step';
import { telemetry, resetFrameWindow } from './telemetry';
import { WALL_X } from '../world/types';

interface Recipe {
  x: number; z: number; speed: number; heading: number; lean: number; tuck?: number; sim?: boolean;
  /** Onto the named rail with the real sim, D held from the latch for `slideT` s: a stone slide. Or `keys`: A / D in turn from the latch ([steer, seconds]...), a fishtail. */
  rail?: string; slideT?: number; keys?: readonly (readonly [number, number])[];
  /** Air moving past the rider (world m/s) for the cape in this still; default is the live breeze. */
  air?: readonly [number, number, number];
}

export const RECIPES: Record<string, Recipe> = {
  // frame 01: the rider has only just pushed off, the cape hangs on the diagonal off the right shoulder
  establishing: { x: WALL_X - 38, z: -2450, speed: 9, heading: 0.02, lean: 0, air: [3.3, 0.75, 1.5] },
  // frame 05: behind and above the rear wheel on the sunny side of the wall's shadow, whose edge
  // runs down the meadow a few metres to the right: the wall's shadow, the bike's own and the
  // furrow it has carved are all in the frame
  // (below the five-gate chain, so no pillar stands between the lens and the wall,
  // and between two large turrets' shadows, which reach x = -19 every 96 m)
  chase: { x: WALL_X - 40, z: -1140, speed: 21, heading: 0.1, lean: -0.14 },
  // in open sun between the wall's shadow and the last slalom gate's, so the bike's own shadow and trench read
  wide: { x: -9, z: -2300, speed: 24, heading: 0.01, lean: 0.04 },
  air: { x: -16, z: -2582, speed: 25, heading: 0, lean: 0, sim: true },
  // a stone slide on the Causeway: thrown right across the coping, the front tyre carved toward the
  // right edge and the rear swung out past the left one round it
  rail: { x: 0, z: 0, speed: 20, heading: 0, lean: 0, rail: 'Causeway', slideT: 0.45 },
  railSide: { x: 0, z: 0, speed: 20, heading: 0, lean: 0, rail: 'Causeway', slideT: 0.45 },
  // a fishtail on the Causeway, swung from A onto D: the front tyre back near the middle of the
  // coping, the rear thrown out past its left edge and dropped off it
  railFish: { x: 0, z: 0, speed: 20, heading: 0, lean: 0, rail: 'Causeway', keys: [[-1, 0.3], [1, 0.32]] },
  railFishSide: { x: 0, z: 0, speed: 20, heading: 0, lean: 0, rail: 'Causeway', keys: [[-1, 0.3], [1, 0.32]] },
  title: { x: TITLE_VISTA.x, z: TITLE_VISTA.z, speed: 0, heading: TITLE_VISTA.heading, lean: 0 },
};

export function setupShot(game: Game, name: string) {
  const r = RECIPES[name] ?? RECIPES.establishing;
  const s = game.s;
  const c = game.course;
  s.x = r.x; s.z = r.z;
  s.y = c.heightAt(s.x, s.z, 1e9);
  const n = c.hf.sample(s.x, s.z, { h: 0, nx: 0, ny: 1, nz: 0 });
  s.nx = n.nx; s.ny = n.ny; s.nz = n.nz;
  s.heading = r.heading; s.speed = r.speed; s.lean = r.lean; s.started = true;
  const fx = -Math.sin(s.heading), fz = -Math.cos(s.heading);
  s.vx = fx * s.speed; s.vz = fz * s.speed;
  s.pedaling = s.speed < 12;
  s.pedalPhase = 1.1; s.wheelSpin = 0.4;
  s.flow = 60; s.tier = 2;
  const inp = emptyInput();
  // rear-wheel ground contacts leading up to the still, [x, z, seconds ago, lean]: the furrow in the grass
  const track: [number, number, number, number][] = [];
  const rear = (): [number, number] => [s.x + Math.sin(s.heading) * 0.52, s.z + Math.cos(s.heading) * 0.52];
  if (r.rail) {
    const rail = c.rails.find((q) => q.name === r.rail)!;
    // in the air just over the rail 20 m in, moving down it
    const p = rail.pts, l = Math.hypot(p[3] - p[0], p[5] - p[2]), u = Math.min(1, 20 / l);
    const tx = (p[3] - p[0]) / l, tz = (p[5] - p[2]) / l;
    s.x = p[0] + (p[3] - p[0]) * u; s.y = p[1] + (p[4] - p[1]) * u + 0.25; s.z = p[2] + (p[5] - p[2]) * u;
    s.vx = tx * r.speed; s.vz = tz * r.speed; s.vy = -0.6; s.heading = Math.atan2(-tx, -tz);
    s.mode = 'air'; s.airT = 0.3; s.pedaling = false;
    let on = -1;
    const keys = r.keys ?? [[1, r.slideT ?? 0.4]];
    const total = keys.reduce((a, k) => a + k[1], 0);
    for (let i = 0; i < 120 * 3; i++) {
      if ((s.mode as string) === 'grind' && on < 0) on = i;
      let since = on >= 0 ? (i - on) * DT : -1;
      inp.steer = 0;
      for (const [k, d] of keys) { if (since >= 0 && since < d) { inp.steer = k; break; } since -= d; }
      step(s, inp, game.ctx, DT);
      if (on >= 0 && (i - on) * DT >= total) break;
    }
    // (no furrow on stone: one point far behind keeps the trail primed with nothing near the bike)
    track.push([s.x + Math.sin(s.heading) * 60, s.z + Math.cos(s.heading) * 60, 3, 0], [s.x + Math.sin(s.heading) * 59, s.z + Math.cos(s.heading) * 59, 2.9, 0]);
  } else if (r.sim) {
    // ride into the kicker with the real physics and freeze at the apex
    let airborne = false;
    let i = 0;
    for (; i < 120 * 6; i++) {
      inp.heavy = s.mode === 'ground' ? 1 : 0;
      if (s.mode === 'ground' && i % 2 === 0) track.push([...rear(), i * DT, s.lean]);
      step(s, inp, game.ctx, DT);
      if (s.mode === 'air' && s.airT > 0.05) airborne = true;
      if (airborne && s.vy <= 0) break;
    }
    for (const p of track) p[2] = i * DT - p[2];
    s.lean = 0.12;
    s.trick.arms = 0.0;
  } else {
    // a posed still has no past: lay the line the bike would have ridden in, a steady carve at this lean
    const turn = (PHYS.G * Math.tan(s.lean)) / Math.max(s.speed, 4); // rad/s, toward the lean
    const [rx, rz] = rear();
    const N = 110, T = 2.9;
    for (let k = N; k >= 0; k--) {
      const tau = (k / N) * T;
      // integrate the arc backwards from the wheel: heading tau seconds ago, and where that put it
      const h0 = s.heading + turn * tau;
      const hm = (s.heading + h0) / 2;
      track.push([rx + Math.sin(hm) * s.speed * tau, rz + Math.cos(hm) * s.speed * tau, tau, s.lean]);
    }
  }
  if (s.mode !== 'grind') s.pitch = s.mode === 'air' ? Math.atan2(s.vy, Math.hypot(s.vx, s.vz)) * 0.5 : Math.atan(-(s.nx * fx + s.nz * fz) / s.ny);
  // freeze the pose, then let the cape fly in the live breeze for four seconds so it is caught
  // mid-billow streaming off the rider's right shoulder (never a first-frame droop)
  const snap = emptySnapshot();
  snapshot(s, snap);
  const g = game as unknown as { prevSnap: typeof snap; curSnap: typeof snap; drawSnap: typeof snap };
  snapshot(s, g.prevSnap); snapshot(s, g.curSnap); snapshot(s, g.drawSnap);
  const view = game.view;
  view.riderPose(snap, { bail: 0, glide: 0, banner: 0, time: 0, verticalAccel: 0 }, DT);
  const groundY = c.heightAt(s.x, s.z, s.y + 1);
  for (let i = 0; i < 480; i++) {
    view.stepCape(snap, { glide: 0, grind: 0, updraft: 0, still: 0, chargeLeft: 1, groundY, shadowed: s.shadowed ? 1 : 0, tier: 2, frozen: true, air: r.air }, DT, i * DT, i === 0);
  }
  view.primeTrail(track, s.speed);
  view.director.applyShot(name, c, new Vector3(s.x, s.y, s.z), s.heading);
  game.shotAir = r.air ?? null;
  game.setFrozen(true);
  game.hud.root.style.display = new URLSearchParams(location.search).has('hud') ? '' : 'none';
  // count rendered game frames (not rAF ticks): boot warms the GPU up before the loop starts
  const f0 = telemetry.frames;
  const tick = () => {
    if (telemetry.frames - f0 > 34) { resetFrameWindow(); telemetry.shotReady = true; return; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  (window as unknown as { __shot: unknown }).__shot = { name, rider: { x: s.x, y: s.y, z: s.z, mode: s.mode, vy: s.vy, airT: s.airT, railYaw: s.railYaw, railOffset: s.railOffset, railScrape: s.railScrape } };
}
