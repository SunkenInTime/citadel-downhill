// A rider that plays the race the way a person does: looks one row ahead, picks a lane, then hops or
// ducks when it gets there. It only produces an InputFrame, so it is held to the same physics.
import { clamp } from '../core/math';
import type { Course } from '../world/Course';
import { offset, parkItems, type ParkItem } from '../world/course/parkItems';
import { surfaces } from '../world/course/surfaces';
import { RACE, raceSections } from '../world/course/race';
import { panelDelay } from './surfaces';
import { emptyInput, type InputFrame, type RiderState } from './RiderState';

const towers = raceSections.findIndex(s => s.name === 'Watchmen');
/** Half the width each piece blocks, plus the bike. */
const reach = { hurdle: 4.9, duck: 6.3, shutter: 6.3, sweep: 3, boost: 2.4, spring: 2.4, manual: 3.8 };

export interface BotSkill {
  /** Seconds late (positive) or early that it acts on a bar. */
  delay: number;
  /** Lateral preference (m from the centre): keeps a field of bots from riding in single file. */
  lane: number;
  /** 0 never tricks, 1 always does. */
  flair: number;
  /** 0..1: how hard it pedals. */
  effort?: number;
}

export class RaceBot {
  private inp = emptyInput();
  private row = -Infinity;
  private goal = 0;
  private hop = 0;
  private tricked = false;

  constructor(readonly skill: BotSkill = { delay: 0, lane: 0, flair: 1 }) {}

  private rowAhead(c: Course, s: RiderState) {
    let z = -Infinity;
    for (const i of parkItems(c)) if (i.z < s.z - 1 && i.z > z) z = i.z;
    return s.z - z < 90 ? parkItems(c).filter(i => Math.abs(i.z - z) < 1) : [];
  }

  /** The cheapest place to cross the next row, in metres from the centre. */
  private choose(s: RiderState, row: ParkItem[], at: number) {
    const u0 = s.x - RACE.x;
    let best = this.skill.lane, cost = Infinity;
    for (let u = -17; u <= 17; u += 1) {
      let k = Math.abs(u - u0) * 0.3 + Math.abs(u - this.skill.lane) * 0.12;
      for (const i of row) {
        const dx = Math.abs(u - (i.x + offset(i, at) - RACE.x));
        if (dx > reach[i.kind]) continue;
        // Straddling the end of a bar is the worst of both lanes.
        if (i.kind === 'boost' || i.kind === 'spring') k -= dx < 1.6 ? 5 : 0;
        else k += i.kind === 'sweep' ? 20 : dx > reach[i.kind] - 1.2 ? 6 : 2.4;
      }
      if (k < cost) { cost = k; best = u; }
    }
    return best;
  }

  drive(c: Course, s: RiderState, dt: number): InputFrame {
    const inp = this.inp, u = s.x - RACE.x, v = Math.max(6, -s.vz);
    inp.lightPressed = inp.lightReleased = inp.trickPressed = inp.stylePressed = false;
    inp.up = this.skill.effort ?? 1; inp.down = 0; inp.pitch = -1; inp.heavy = 0; inp.trick = inp.style = false;
    const row = this.rowAhead(c, s);
    const d = row.length ? s.z - row[0].z : Infinity;
    if (row.length && row[0].z !== this.row) {
      this.row = row[0].z;
      this.goal = this.choose(s, row, s.runTime + d / v);
    }
    // Shields keep moving, so keep looking.
    if (row.some(i => i.kind === 'sweep') && d > 8) this.goal = this.choose(s, row, s.runTime + d / v);
    let goal = row.length ? this.goal : this.skill.lane, look = clamp(d / v, 0.7, 2);
    const run = RACE.z0 - s.z;
    if (run > raceSections[towers].d - 20 && run < raceSections[towers + 1].d - 25) { goal = 0; look = 0.9; }
    // Bridges: take the nearest that will still be standing on arrival.
    const ahead = surfaces(c).filter(m => s.z > m.z - m.length && s.z - m.z < 75);
    if (ahead.length) {
      const z = Math.max(...ahead.map(m => m.z));
      let cost = Infinity;
      for (const m of ahead) {
        if (m.z !== z) continue;
        const arrive = s.runTime + Math.max(0, s.z - m.z) / v;
        const k = Math.abs(m.x - s.x) + (panelDelay(m, 0, arrive) < -0.2 ? 60 : 0);
        if (k < cost) { cost = k; goal = m.x - RACE.x; }
      }
      look = clamp((s.z - z) / v, 0.7, 2);
    }

    inp.steer = clamp(((goal - u) / look - s.vx) / 5, -1, 1);
    for (const i of row) {
      if (i.kind === 'sweep' || i.kind === 'boost' || Math.abs(s.x - i.x) > reach[i.kind]) continue;
      const t = d / v + this.skill.delay;
      const high = i.kind === 'duck' || (i.kind === 'shutter' && i.bar?.high);
      if (i.kind === 'spring') { if (t < 0.5) inp.heavy = 1; }
      else if (high) { if (t < 0.55) inp.heavy = 1; }
      else if ((i.kind !== 'shutter' || i.bar) && t < 0.42 && s.mode === 'ground' && this.hop <= 0) this.hop = 0.12;
    }
    if (this.hop > 0) {
      inp.lightPressed = !inp.light;
      inp.light = true;
      this.hop -= dt;
      if (this.hop <= 0) { inp.light = false; inp.lightReleased = true; this.hop = 0; }
    }
    // Room for a trick: one tailwhip per flight. Pedal stays down, so the nose follows the landing.
    if (s.mode !== 'air') this.tricked = false;
    else if (!this.tricked && s.airT > 0.12 && s.predLand.valid && s.predLand.t > 0.8 && this.skill.flair > 0.5) {
      this.tricked = inp.trick = inp.trickPressed = true;
      inp.steer = 0;
    }
    return inp;
  }
}
