// A rider that plays the race the way a person does: follows the track, brakes into a slide when a
// bend is too tight to carve, looks one row ahead and hops or ducks when it gets there. It only
// produces an InputFrame, so it is held to the same physics.
import { clamp } from '../core/math';
import type { Course } from '../world/Course';
import { offset, parkItems, type ParkItem } from '../world/course/parkItems';
import { surfaces } from '../world/course/surfaces';
import { balloonRamp, balloons, raceGaps } from '../world/course/race';
import { fork, RACE, tracks, trackSlope } from '../world/course/raceTrack';
import { panelDelay } from './surfaces';
import { emptyInput, type InputFrame, type RiderState } from './RiderState';

/** Half the width each piece blocks, plus the bike. */
const reach = { hurdle: 4.9, duck: 6.3, shutter: 6.3, sweep: 3, boost: 2.4, spring: 2.4, manual: 3.8, canvas: 0, needle: 0 };
/** What a bot plans a row around. It takes the rest as it comes. */
const solid = (i: ParkItem) => i.kind !== 'canvas' && i.kind !== 'needle' && i.kind !== 'spring';

export interface BotSkill {
  /** Seconds late (positive) or early that it acts on a bar. */
  delay: number;
  /** Lateral preference (m from the centre): keeps a field of bots from riding in single file. */
  lane: number;
  /** 0 never tricks, 1 always does. */
  flair: number;
  /** 0..1: how hard it pedals. */
  effort?: number;
  /** Takes the gaps at the fork. */
  brave?: boolean;
  /** Never slides: carves and brakes instead. */
  careful?: boolean;
}

export class RaceBot {
  private inp = emptyInput();
  private row = -Infinity;
  private goal = 0;
  private hop = 0;
  /** Seconds into a slide it chose. A crooked landing also slides, and is left to straighten itself. */
  private slideT = -1;
  private tricked = false;

  constructor(readonly skill: BotSkill = { delay: 0, lane: 0, flair: 1, brave: true }) {}

  private rowAhead(c: Course, s: RiderState) {
    let z = -Infinity;
    for (const i of parkItems(c)) if (solid(i) && i.z < s.z - 1 && i.z > z) z = i.z;
    return s.z - z < 75 ? parkItems(c).filter(i => solid(i) && Math.abs(i.z - z) < 1) : [];
  }

  /** The cheapest place to cross the next row, in metres from the middle of the road. */
  private choose(s: RiderState, row: ParkItem[], at: number, half: number) {
    const mid = tracks[0].x(RACE.z0 - row[0].z), here = s.x - mid, lane = clamp(this.skill.lane, -half + 3, half - 3);
    let best = lane, cost = Infinity;
    for (let u = -half + 1.5; u <= half - 1.5; u += 1) {
      let k = Math.abs(u - clamp(here, -half, half)) * 0.3 + Math.abs(u - lane) * 0.12;
      for (const i of row) {
        const dx = Math.abs(u - (i.x + offset(i, at) - mid));
        if (dx > reach[i.kind]) continue;
        if (i.kind === 'boost' || i.kind === 'spring') k -= dx < 1.6 ? 5 : 0;
        else k += i.kind === 'sweep' ? 20 : dx > reach[i.kind] - 1.2 ? 6 : 2.4;
      }
      if (k < cost) { cost = k; best = u; }
    }
    return best;
  }

  drive(c: Course, s: RiderState, dt: number): InputFrame {
    const inp = this.inp, v = Math.max(6, Math.hypot(s.vx, s.vz)), down = Math.max(4, -s.vz), d = RACE.z0 - s.z;
    inp.lightPressed = inp.lightReleased = inp.trickPressed = inp.stylePressed = false;
    inp.up = this.skill.effort ?? 1; inp.down = 0; inp.pitch = -1; inp.heavy = 0; inp.trick = inp.style = false;
    const flow = !this.skill.brave && d > fork.from - 30 && d < fork.to;
    const track = flow ? tracks[1] : tracks[0], half = track.half(d);
    const row = flow ? [] : this.rowAhead(c, s), away = row.length ? s.z - row[0].z : Infinity;
    if (row.length && (row[0].z !== this.row || (row.some(i => i.kind === 'sweep') && away > 8))) {
      this.row = row[0].z;
      this.goal = this.choose(s, row, s.runTime + away / down, half);
    }
    let goal = row.length && away < 60 ? this.goal : clamp(this.skill.lane, -half + 3, half - 3);
    let look = clamp(v * 0.62, 9, 24);
    const inGaps = !flow && d > 425 && d < 660;
    if (inGaps || flow) goal *= 0.4;
    if (d > 690 && d < 1172) { goal = clamp(goal, -2.5, 2.5); look = clamp(v * 0.5, 9, 16); }
    // The towers: through the middle if it trusts itself, or the open road to one side.
    if (d > 1150 && d < 1212) { goal = this.skill.brave ? 0 : (this.skill.lane < 0 ? -1 : 1) * 8.5; look = clamp(1212 - d, 10, 22); }
    // The balloons: off the ramp, then steer from one to the next.
    const sky = this.skill.brave && d > 1214 && d < 1530 && (d < 1276 || s.mode === 'air');
    if (sky) {
      const next = d < balloonRamp.d + 16 ? balloonRamp : balloons.find(b => b.d > d);
      if (next) { look = clamp(next.d - d, 8, 40); goal = next.x - track.x(d + look); }
      // Over one with height to spare: dive into it.
      if (s.mode === 'air' && next && next.d - d < 9 && s.vy < 0) inp.heavy = 1;
    }
    // Bridges: take whichever will still be standing on arrival.
    const ahead = surfaces(c).filter(m => s.z > m.z - m.length && s.z - m.z < 60);
    if (ahead.length && !sky) {
      const z = Math.max(...ahead.map(m => m.z));
      let cost = Infinity;
      for (const m of ahead) {
        if (m.z !== z) continue;
        const k = Math.abs(m.x - s.x) + (panelDelay(m, 0, s.runTime + Math.max(0, s.z - m.z) / down) < -0.2 ? 60 : 0);
        if (k < cost) { cost = k; goal = m.x - track.x(d); }
      }
    }

    // Aim at a point down the track, and lean into the bend that is already under the wheels.
    const tx = track.x(d + look) + goal, err = Math.atan2(tx - s.x, look) - Math.atan2(s.vx, down);
    inp.steer = clamp(err * 4.2, -1, 1);
    // The tightest the track gets just ahead, as the grip it asks for at this speed.
    let need = 0;
    for (const k of [4, 10, 16, 22]) {
      const m = trackSlope(track, d + k), bend = (trackSlope(track, d + k + 3) - trackSlope(track, d + k - 3)) / 6;
      need = Math.max(need, v * v * Math.abs(bend) / (1 + m * m) ** 1.5);
    }
    if (s.mode === 'ground') {
      const tight = !sky && need > 15 && Math.abs(err) > 0.17 && v > 13;
      if (s.drifting && this.slideT >= 0) {
        this.slideT += dt;
        if (sky) { inp.down = 0; } else if (this.slideT < 0.45 || (Math.abs(err) > 0.1 && this.slideT < 1.3)) { inp.down = 1; inp.up = 0; }
      } else {
        this.slideT = -1;
        if (tight && !s.drifting && !this.skill.careful) { this.slideT = 0; inp.down = 1; inp.up = 0; inp.steer = Math.sign(err); }
        else if (need > 17 && v > 17) { inp.down = Math.abs(inp.steer) > 0.34 ? 0 : 0.6; inp.up = 0; }
      }
    }

    const gap = !flow && raceGaps.find(g => g.d > d - 1);
    if (gap && Math.abs(s.x - track.x(d)) < 11 && gap.d - d < v * 0.17 + 0.5 && s.mode === 'ground' && this.hop <= 0 && gap.d - d < 6) this.hop = 0.1;
    for (const i of row) {
      if (i.kind === 'sweep' || i.kind === 'boost' || Math.abs(s.x - i.x) > reach[i.kind]) continue;
      const t = away / down + this.skill.delay;
      if (i.kind === 'spring') { if (t < 0.5) inp.heavy = 1; }
      else if (i.kind === 'duck' || (i.kind === 'shutter' && i.bar?.high)) { if (t < 0.55) inp.heavy = 1; }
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
