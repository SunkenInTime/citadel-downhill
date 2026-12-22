// One rider's connection to a race room: the shared clock, the room as last announced, and a short
// buffer of every rival's poses so they can be drawn smoothly a moment in the past.
import { emptySnapshot, lerpSnapshot, type RiderSnapshot } from '../sim/RiderState';
import { POSE_BYTES, PROTOCOL, packPose, unpackPose, type ToClient, type ToServer } from './protocol';

export type Room = Extract<ToClient, { t: 'room' }>;
/** Rivals are drawn this far behind the clock (s): enough to ride out a late packet or two. */
export const BEHIND = 0.13;
/** With nothing newer, carry a rival along its own velocity for this long, then hold (s). */
const COAST = 0.25;

class PoseTrack {
  private ring = Array.from({ length: 24 }, () => ({ time: -Infinity, s: emptySnapshot() }));
  private n = 0;
  add(buf: ArrayBuffer) {
    const slot = this.ring[this.n % this.ring.length], latest = this.latest;
    const { time } = unpackPose(buf, slot.s);
    if (!Object.values(slot.s).every(Number.isFinite) || time <= latest) return;
    slot.time = time;
    this.n++;
  }
  get latest() { return this.n ? this.ring[(this.n - 1) % this.ring.length].time : -Infinity; }
  at(time: number, out: RiderSnapshot) {
    if (!this.n) return false;
    const len = this.ring.length, oldest = Math.max(0, this.n - len + 1);
    let b = this.ring[(this.n - 1) % len];
    if (time >= b.time) {
      const over = Math.min(COAST, time - b.time);
      Object.assign(out, b.s);
      out.x += b.s.vx * over; out.y += out.air ? b.s.vy * over : 0; out.z += b.s.vz * over;
      return true;
    }
    for (let i = this.n - 2; i >= oldest; i--) {
      const a = this.ring[i % len];
      if (a.time <= time) {
        // A respawn moves a rider several metres at once. Cut to it instead of sliding there.
        const jump = Math.hypot(b.s.x - a.s.x, b.s.z - a.s.z) > 9;
        lerpSnapshot(a.s, b.s, jump ? 0 : (time - a.time) / (b.time - a.time), out);
        return true;
      }
      b = a;
    }
    Object.assign(out, b.s);
    return true;
  }
}

export class RaceClient {
  room: Room | null = null;
  /** Bridges that have fallen this race, by index, and when. */
  readonly falls = new Map<number, number>();
  state: 'joining' | 'open' | 'closed' = 'joining';
  /** Why the connection ended, for the lobby to show. */
  reason: 'full' | 'stale' | 'lost' | null = null;
  onFall: (i: number, at: number) => void = () => {};
  onFinish: (m: Extract<ToClient, { t: 'finish' }>) => void = () => {};
  private ws: WebSocket;
  private tracks = new Map<number, PoseTrack>();
  private offset = 0;
  private bestTrip = Infinity;
  private timer: ReturnType<typeof setInterval>;
  private startAt: number | null = null;

  constructor(base: string, code: string, name: string) {
    this.ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/race/${code}`);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onopen = () => { this.ping(); this.send({ t: 'hello', v: PROTOCOL, name }); };
    this.ws.onmessage = e => this.receive(e.data as string | ArrayBuffer);
    this.ws.onclose = () => {
      clearInterval(this.timer);
      if (this.state === 'closed') return;
      this.state = 'closed';
      this.reason ??= 'lost';
    };
    // Quick samples first so the countdown is right, then an occasional one to follow drift.
    let n = 0;
    this.timer = setInterval(() => { if (n++ < 6 || n % 12 === 0) this.ping(); }, 400);
  }

  private ping() { this.send({ t: 'ping', c: performance.now() }); }
  send(m: ToServer) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); }

  private receive(data: string | ArrayBuffer) {
    if (typeof data !== 'string') {
      if (data.byteLength !== POSE_BYTES) return;
      const slot = new Uint8Array(data)[0];
      let track = this.tracks.get(slot);
      if (!track) this.tracks.set(slot, track = new PoseTrack());
      track.add(data);
      return;
    }
    const m = JSON.parse(data) as ToClient;
    switch (m.t) {
      case 'pong': {
        // The sample with the shortest round trip has the least room to be wrong.
        const now = performance.now(), trip = now - m.c;
        if (trip <= this.bestTrip) { this.bestTrip = trip; this.offset = m.s + trip / 2 - now; }
        this.bestTrip += 0.5;
        break;
      }
      case 'room':
        if (m.startAt !== this.startAt && m.startAt !== null) { this.falls.clear(); this.tracks.clear(); }
        this.startAt = m.startAt;
        this.room = m;
        this.state = 'open';
        break;
      case 'fall': this.falls.set(m.i, m.at); this.onFall(m.i, m.at); break;
      case 'finish': this.onFinish(m); break;
      case 'full': case 'stale': this.reason = m.t; break;
    }
  }

  get me() { return this.room?.racers.find(r => r.slot === this.room!.you); }
  get isHost() { return !!this.room && this.room.host === this.room.you; }
  /** Seconds since the start, negative during the countdown. Null with no race on. */
  raceTime() { return this.startAt === null ? null : (performance.now() + this.offset - this.startAt) / 1000; }
  /** Whole seconds until the lobby leaves without the riders who are not ready. */
  get leavesIn() { const at = this.room?.goAt; return at ? Math.max(0, Math.ceil((at - performance.now() - this.offset) / 1000)) : null; }
  sendPose(slot: number, time: number, s: RiderSnapshot) { if (this.ws.readyState === 1) this.ws.send(packPose(slot, time, s)); }
  pose(slot: number, time: number, out: RiderSnapshot) { return this.tracks.get(slot)?.at(time - BEHIND, out) ?? false; }
  close() { this.state = 'closed'; clearInterval(this.timer); this.ws.close(); }
}
