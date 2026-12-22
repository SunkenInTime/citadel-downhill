// A race from this rider's side: joins a room, rides the bots when hosting, reports and applies
// falling bridges, and works out who is where. Game owns the bike, the camera and the frame.
import { DT } from '../config/tuning';
import { EventBus } from '../core/events';
import { clamp } from '../core/math';
import { BEHIND, RaceClient } from '../net/RaceClient';
import { POSE_HZ, cleanName, isCode } from '../net/protocol';
import { ItemMemory, stepItems } from '../sim/parkItems';
import { RaceBot } from '../sim/raceBot';
import { keepOnTrack } from '../sim/raceRules';
import { createRiderState, emptySnapshot, snapshot, type RiderSnapshot, type RiderState } from '../sim/RiderState';
import { createSimContext, step, type SimContext } from '../sim/step';
import type { GameView } from '../render/Renderer';
import { RaceHud } from '../ui/RaceHud';
import type { Course } from '../world/Course';
import { RACE, buildRace, gridSlot, raceLength } from '../world/course/race';
import { tracks } from '../world/course/raceTrack';
import { surfaces } from '../world/course/surfaces';

const NAME = 'citadel-downhill:name';
const silent = () => {};
interface Bot { slot: number; s: RiderState; ctx: SimContext; ev: EventBus; memory: ItemMemory; brain: RaceBot; snap: RiderSnapshot; base: number; done: boolean; out: number }

export class Race {
  readonly hud: RaceHud;
  client: RaceClient | null = null;
  private built?: Course;
  private bots: Bot[] = [];
  private startedAt: number | null = null;
  private poseT = 0;
  private place = 1;
  private finished = new Map<number, number>();
  private name: string;
  private slot = 0;
  private entering = 0;
  /** A new race is counting down: put the bike on its grid slot. */
  onGrid: () => void = silent;
  onBeep: (go: boolean) => void = silent;

  constructor(root: HTMLElement, leave: () => void) {
    let name = '';
    try { name = localStorage.getItem(NAME) ?? ''; } catch { /* private mode */ }
    this.name = name ? cleanName(name) : 'Rider ' + (10 + Math.floor(Math.random() * 90));
    this.hud = new RaceHud(root, this.name, {
      ready: () => this.ready(), leave, resume: () => { this.hud.menu = false; },
      rename: value => {
        this.name = cleanName(value);
        try { localStorage.setItem(NAME, this.name); } catch { /* private mode */ }
        this.client?.send({ t: 'name', name: this.name });
      },
    });
  }

  static linked() {
    const code = new URLSearchParams(location.search).get('race')?.toUpperCase();
    return isCode(code) ? code : null;
  }

  course() {
    this.built ??= buildRace();
    this.built.start = gridSlot(this.slot);
    return this.built;
  }

  /** Join `code`, or whichever public race is filling up. */
  async enter(code: string | null) {
    const visit = ++this.entering;
    this.hud.show(true);
    try { code ??= (await (await fetch('/api/race/quick')).json() as { code: string }).code; } catch { code = null; }
    if (visit !== this.entering) return;
    if (code) this.connect(code);
  }

  private connect(code: string) {
    this.client?.close();
    const url = new URL(location.href);
    url.searchParams.set('race', code);
    history.replaceState(null, '', url);
    const c = this.client = new RaceClient(location.origin, code, this.name);
    this.startedAt = null;
    c.onFall = (i, at) => {
      const m = surfaces(this.built!)[i];
      if (m && (m.started < 0 || at < m.started)) m.started = at;
    };
    c.onFinish = m => {
      m.order.forEach((slot, i) => this.finished.set(slot, i + 1));
      const who = c.room?.racers.find(r => r.slot === m.slot);
      if (who && m.slot !== c.room!.you && m.order[0] === m.slot) this.hud.note(who.name + ' takes the win');
    };
  }

  leave() {
    this.entering++;
    this.client?.close();
    this.client = null;
    this.bots = [];
    this.startedAt = null;
    this.hud.show(false);
    const url = new URL(location.href);
    url.searchParams.delete('race');
    history.replaceState(null, '', url);
  }

  ready() { const me = this.client?.me; if (me && !me.racing) this.client!.send({ t: 'ready', on: !me.ready }); }
  get racing() { return !!this.client?.me?.racing && this.client.state === 'open'; }
  /** Race clock in seconds, negative in the countdown. Null between races. */
  get time() { return this.racing ? this.client!.raceTime() : null; }

  finish(s: RiderState) {
    const c = this.client;
    if (!c?.room) return;
    c.send({ t: 'finish', slot: c.room.you, time: s.runTime });
  }

  /** After the bike's own obstacle step: tell the room about any bridge it was first to touch. */
  reportFalls() {
    const c = this.client;
    if (!c) return;
    surfaces(this.built!).forEach((m, i) => {
      if (m.started >= 0 && m.started < (c.falls.get(i) ?? Infinity)) {
        c.falls.set(i, m.started);
        c.send({ t: 'fall', i, at: m.started });
      }
    });
  }

  private addBots(t: number) {
    const c = this.client!, course = this.built!, from = emptySnapshot();
    for (const r of c.room!.racers) {
      if (!r.bot || this.bots.some(b => b.slot === r.slot)) continue;
      const at = gridSlot(r.slot), took = t > 1 && c.pose(r.slot, t, from);
      const x = took ? from.x : at.x, z = took ? from.z : at.z;
      const s = createRiderState(x, course.heightAt(x, z, 1e9), z, 0);
      s.started = true;
      if (took) { s.speed = from.speed; s.vz = -from.speed; s.runTime = t; }
      s.zone = course.zoneAt(z);
      const ev = new EventBus(), ctx = createSimContext(course, ev, 'park');
      ctx.trickGain = RACE.trickGain;
      ctx.slam = RACE.slam;
      const base = 0.62 + 0.38 * Math.random();
      this.bots.push({ slot: r.slot, s, ctx, ev, memory: new ItemMemory(course), snap: snapshot(s, emptySnapshot()), base, done: this.finished.has(r.slot), out: 0,
        brain: new RaceBot({ delay: (Math.random() - 0.5) * 0.16, lane: at.x - tracks[0].x(0), brave: Math.random() < 0.6, flair: Math.random(), effort: base }) });
    }
  }

  private rideBots(t: number, leader: number) {
    const c = this.client!, course = this.built!;
    for (const b of this.bots) {
      if (b.done) continue;
      // Stay in the race with whoever is riding: ease off out in front, dig in when dropped.
      const lead = b.s.z - leader;
      b.brain.skill.effort = clamp(b.base + clamp(lead / 90, -0.45, 0.4), 0.25, 1);
      // Coming back from another tab: skip the time that was missed. Replaying it would report stale news.
      b.s.runTime = Math.max(b.s.runTime, t - 24 * DT);
      b.memory.swap();
      for (let n = 0; n < 24 && b.s.runTime < t && !b.s.finished; n++) {
        step(b.s, b.brain.drive(course, b.s, DT), b.ctx, DT);
        stepItems(course, b.s, DT, silent, b.ev);
        b.out = keepOnTrack(b.s, b.ctx, b.out, DT);
      }
      b.memory.swap();
      snapshot(b.s, b.snap);
      if (b.s.finished) { b.done = true; c.send({ t: 'finish', slot: b.slot, time: b.s.runTime }); }
    }
  }

  /**
   * One frame. `s` is the bike (stepped by Game) and `snap` the pose it is drawn in. Returns how deep
   * in a rival's slipstream the bike is.
   */
  frame(dt: number, time: number, s: RiderState, snap: RiderSnapshot, view: GameView) {
    const c = this.client, room = c?.room ?? null, t = this.time;
    const riding = t !== null && c!.state === 'open';
    this.hud.card(c, riding);
    if (this.hud.countdown(riding ? t : null)) this.onBeep(t! >= 0);
    if (riding && room!.startAt !== this.startedAt) {
      this.startedAt = room!.startAt;
      this.slot = room!.you;
      this.bots = [];
      this.finished.clear();
      this.hud.menu = false;
      this.onGrid();
    }
    if (!riding) { this.bots = []; this.startedAt = null; }
    else if (c!.isHost) {
      this.addBots(t);
      if (t > 0) { this.rideBots(t, s.z); this.reportFalls(); }
    } else this.bots = [];
    this.poseT += dt;
    if (riding && this.poseT >= 1 / POSE_HZ) {
      this.poseT %= 1 / POSE_HZ;
      c!.sendPose(room!.you, Math.max(-9, t), snap);
      for (const b of this.bots) c!.sendPose(b.slot, Math.max(-9, t), b.snap);
    }

    const clockNow = c?.raceTime() ?? null, cam = view.director.cam;
    const all: Parameters<RaceHud['riders']>[0] = [];
    let slip = 0, ahead = 0;
    view.rivals.update(time, dt, cam.position, snap, (slot, out) => {
      const who = room?.racers.find(r => r.slot === slot);
      if (!who || clockNow === null || slot === room!.you || !who.racing) return false;
      const bot = this.bots.find(b => b.slot === slot);
      if (bot) Object.assign(out, bot.snap);
      else if (!c!.pose(slot, clockNow, out)) {
        // Nothing from them yet: they are waiting on the line.
        const g = gridSlot(slot);
        Object.assign(out, emptySnapshot(), { x: g.x, z: g.z, y: this.built!.heightAt(g.x, g.z, 1e9) });
      }
      // A rival over the network is drawn a moment ago. Judge the order by where they are now, or two
      // riders side by side would each see themselves in front.
      const z = out.z + (bot ? 0 : out.vz * BEHIND);
      all.push({ slot, name: who.name, snap: out, d: RACE.z0 - z, me: false });
      const gap = s.z - z, dx = Math.abs(s.x - out.x);
      const over = this.finished.has(slot);
      if (over || (gap > 0 && !s.finished)) ahead++;
      if (!over && gap > 2 && gap < 20 && dx < 2.2) slip = Math.max(slip, clamp((20 - gap) / 9, 0, 1) * clamp((2.2 - dx) / 0.9, 0, 1));
      return true;
    });
    if (riding) all.push({ slot: room!.you, name: '', snap, d: RACE.z0 - snap.z, me: true });
    this.place = this.finished.get(room?.you ?? -1) ?? ahead + 1;
    this.hud.place(this.place, room?.racers.filter(r => r.racing).length ?? 1, riding && t > 0);
    this.hud.riders(all, cam, dt);
    return riding && !s.finished && s.speed > 9 ? slip : 0;
  }
  /** For the browser checks: where everyone is, and a bot to hold the controls. */
  get debug() { return { pilot: (brave = true) => new RaceBot({ delay: 0, lane: 0, flair: 0, brave }), tracks, place: this.place, bots: this.bots.map(b => ({ slot: b.slot, d: RACE.z0 - b.s.z, done: b.done })), length: raceLength }; }
}
