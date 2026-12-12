// Ballistic predictor: integrates the current arc up to 2.5 s ahead (GAME_DESIGN §2.3 "Air").
// The landing assist, camera and audio all read its result.
import { PHYS, GLIDE } from '../config/tuning';
import type { Course, GroundHit } from '../world/Course';

export interface Prediction {
  valid: boolean;
  t: number;
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
}

export const newPrediction = (): Prediction => ({
  valid: false, t: 0, x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0,
});

const hit: GroundHit = { h: 0, nx: 0, ny: 1, nz: 0, stone: false, deck: null, walkway: false };

export function predictArc(
  course: Course,
  x: number, y: number, z: number,
  vx: number, vy: number, vz: number,
  dive: boolean, glide: boolean,
  out: Prediction,
) {
  const dt = PHYS.predictStep;
  const n = Math.min(150, Math.ceil(PHYS.predictHorizon / dt));
  out.valid = false;
  let t = 0;
  for (let i = 0; i < n; i++) {
    if (glide) vy = Math.max(vy - PHYS.G * GLIDE.gravScale * dt, -GLIDE.sinkCap);
    else vy -= (dive ? PHYS.gravDive : vy > 0 ? PHYS.gravRise : PHYS.gravFall) * dt;
    x += vx * dt; y += vy * dt; z += vz * dt;
    t += dt;
    course.groundAt(x, z, y + 0.3, hit);
    if (y <= hit.h) {
      out.valid = true;
      out.t = t; out.x = x; out.y = hit.h; out.z = z;
      out.nx = hit.nx; out.ny = hit.ny; out.nz = hit.nz;
      return out;
    }
  }
  return out;
}
