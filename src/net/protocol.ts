// What a race room and its riders say to each other. Shared by the page and the room server.
// Control messages are JSON. Poses are binary: a slot byte, three spare bytes, then Float32s of race
// time and every RiderSnapshot field in the order below.
import type { RiderSnapshot } from '../sim/RiderState';

export const PROTOCOL = 1;
export const MAX_RIDERS = 8;
/** A race always starts with at least this many riders. Bots fill the gaps. */
export const MIN_FIELD = 5;
export const COUNTDOWN_MS = 4500;
/** Once somebody is ready, the race leaves after this long with whoever else is. */
export const READY_MS = 20000;
/** How long the rest of the field has once the first rider is home. */
export const CLOSE_MS = 30000;
export const POSE_HZ = 20;

export const POSE_KEYS = [
  'x', 'y', 'z', 'vx', 'vy', 'vz', 'heading', 'lean', 'pitch', 'speed', 'tuck', 'pedalPhase', 'wheelSpin', 'steerAngle',
  'nx', 'ny', 'nz', 'trickYaw', 'trickPitch', 'trickRoll', 'trickFork', 'trickFrame', 'arms',
  'wallRoll', 'wallOn', 'wallFace', 'wallYaw', 'wallKick', 'wallGrip', 'driftAngle', 'drift', 'driftCharge', 'driftBoost',
  'squash', 'whip', 'air', 'pedal', 'manual', 'slide', 'scrub', 'revertYaw', 'trickHands', 'trickFeet', 'trickCurl',
  'steer', 'brake', 'grind', 'railYaw', 'railCharge', 'railSnap', 'railScrape',
] as const satisfies readonly (keyof RiderSnapshot)[];
// A field added to the snapshot has to be added here too, or rivals would silently miss it.
type Missing = Exclude<keyof RiderSnapshot, (typeof POSE_KEYS)[number]>;
export const poseIsComplete: [Missing] extends [never] ? true : Missing = true;
export const POSE_BYTES = 4 + 4 * (1 + POSE_KEYS.length);

export function packPose(slot: number, time: number, s: RiderSnapshot) {
  const buf = new ArrayBuffer(POSE_BYTES), f = new Float32Array(buf, 4);
  new Uint8Array(buf)[0] = slot;
  f[0] = time;
  POSE_KEYS.forEach((k, i) => { f[i + 1] = s[k]; });
  return buf;
}

export function unpackPose(buf: ArrayBuffer, out: RiderSnapshot) {
  const f = new Float32Array(buf, 4);
  POSE_KEYS.forEach((k, i) => { out[k] = f[i + 1]; });
  return { slot: new Uint8Array(buf)[0], time: f[0] };
}

/** `ran`: took part in the race the current results are from. Slots are reused, so a slot alone does not say. */
export interface Racer { slot: number; name: string; bot: boolean; ready: boolean; racing: boolean; ran: boolean }
export interface Result { slot: number; name: string; bot: boolean; time: number | null }

export type ToServer =
  | { t: 'hello'; v: number; name: string }
  | { t: 'name'; name: string }
  | { t: 'ready'; on: boolean }
  | { t: 'ping'; c: number }
  /** The first tyre touched bridge `i` at race time `at`. */
  | { t: 'fall'; i: number; at: number }
  /** `slot` is the sender's own, or a bot's when the sender is the host. */
  | { t: 'finish'; slot: number; time: number };

export type ToClient =
  | { t: 'room'; code: string; you: number; host: number; racers: Racer[]; startAt: number | null; goAt: number | null; results: Result[] | null }
  | { t: 'pong'; c: number; s: number }
  | { t: 'fall'; i: number; at: number }
  /** `slot` just finished. `order` is everyone home so far, since a close finish can arrive out of order. */
  | { t: 'finish'; slot: number; order: number[] }
  | { t: 'full' }
  | { t: 'stale' };

export const cleanName = (name: unknown) =>
  (typeof name === 'string' ? name : '').replace(/[^\p{L}\p{N} _.\-]/gu, '').trim().slice(0, 14) || 'Rider';
/** No vowels or lookalikes: codes are read aloud and never spell anything. */
const LETTERS = 'BCDFGHJKMNPQRTVWXZ';
export const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), v => LETTERS[v % LETTERS.length]).join('');
export const isCode = (s: string | null | undefined): s is string => !!s && /^[A-Z]{5}$/.test(s);
