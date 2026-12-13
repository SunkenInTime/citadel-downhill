// One straight pedal run on the preview's private copy of the obstacle. Uses the same
// input, collision and obstacle steps as a real attempt. Never touches the live rider.
import { DT } from '../config/tuning';
import { EventBus } from '../core/events';
import type { Yard } from '../world/course/yard';
import { createRiderState, emptyInput } from './RiderState';
import { createSimContext, step } from './step';
import { resetItems, stepItems } from './parkItems';
import { GhostTrack } from './ghost';

export function testRide(yard: Yard, speed: number, pure: boolean) {
  const { course, spots: [spot] } = yard;
  const { x, z } = course.start;
  const ev = new EventBus();
  const ctx = createSimContext(course, ev, 'park');
  ctx.pure = pure;
  const s = createRiderState(x, course.heightAt(x, z, 1e9), z, 0);
  s.speed = speed;
  s.vz = -speed;
  s.zone = course.zoneAt(z);
  const input = emptyInput();
  input.up = 1;
  input.pitch = -1;
  const path = new GhostTrack();
  let jump = 0;
  ev.on(e => {
    if (e.type === 'land') jump = Math.max(jump, Math.hypot(s.x - s.takeoffX, s.z - s.takeoffZ));
  });
  const end = Math.min(spot.z - 25, spot.end - 8);
  for (let i = 0; i < 12 / DT; i++) {
    path.record(s.runTime, s.x, s.y, s.z, s.heading, DT);
    if (s.mode === 'bail' || (s.z < end && s.mode !== 'air') || s.z < z - 118) break;
    step(s, input, ctx, DT);
    stepItems(course, s, DT, () => {}, ev);
  }
  resetItems(course);
  return { path, jump };
}
