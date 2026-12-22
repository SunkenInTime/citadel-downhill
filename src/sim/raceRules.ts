// Keeping a race on the track. Shared by the rider and the bots.
import { nearest, offTrack, RACE, trackSlope } from '../world/course/raceTrack';
import type { RiderState } from './RiderState';
import { doBail, type SimContext } from './step';

/** Metres past the edge, and seconds out there, before the race puts a rider back. The hill is open, so this only catches somebody who is lost. */
const OUT = 48, PATIENCE = 2;

/** Pick the bike up and set it down in the middle of the track, a little way back. */
export function rescue(s: RiderState, ctx: SimContext, reason: string) {
  const at = Math.max(2, RACE.z0 - s.z - 10), { track } = nearest(s.x, at);
  s.safe = [{ x: track.x(at), y: 0, z: RACE.z0 - at, heading: -Math.atan(trackSlope(track, at)), speed: 10 }];
  doBail(s, ctx, reason);
}

/** Call every tick with the seconds spent off the track so far. Returns the new count. */
export function keepOnTrack(s: RiderState, ctx: SimContext, out: number, dt: number) {
  if (s.finished || s.mode === 'bail' || offTrack(s.x, s.z) < OUT) return 0;
  if (out + dt < PATIENCE || s.mode === 'air') return out + dt;
  rescue(s, ctx, 'off course');
  return 0;
}
