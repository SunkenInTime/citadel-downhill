import { buildPark, stations, startAt } from '../world/course/park';
import {
  approachItems, buildYard, canPlace, defaultPlot, defaults, home, palette, yardStart, type Plot, type Yard,
} from '../world/course/yard';
import type { RiderState } from '../sim/RiderState';
import { GhostTrack } from '../sim/ghost';
import type { Course } from '../world/Course';

export const speeds = [0, 10, 17, 24] as const;
export const approaches = [16, 24, 36] as const;
export type Destination = 'yard' | 'lines';

/** The editable floor and the longer lines are separate courses. Retrying never rebuilds either. */
export class Practice {
  layout = defaults.map((_, i) => defaultPlot(i));
  destination: Destination = 'yard';
  spot = home;
  line = 0;
  solo = false;
  slow = false;
  side = false;
  speed = 0;
  private yard?: Yard;
  private lines?: Course;
  readonly lastRide = new Map<number, GhostTrack>();
  private attempt = new GhostTrack();

  constructor(params: URLSearchParams) {
    const index = Number(params.get('park')) - 1;
    if (Number.isInteger(index) && stations[index]) {
      this.destination = 'lines';
      this.line = index;
    }
    const slot = Number(params.get('at')) - 1;
    if (Number.isInteger(slot) && defaults[slot]) this.spot = slot;
    this.solo = params.get('solo') === '1';
    this.slow = params.get('slow') === '1';
    this.side = params.get('side') === '1';
    const speed = Number(params.get('speed'));
    if (speeds.some(v => v === speed)) this.speed = speed;
    // Each override is slot, piece id, size, run-up and an optional item on the approach. The address reproduces the whole floor.
    for (const change of (params.get('layout') ?? '').split('.')) {
      if (!/^\d+-\d+-[012]-\d+(?:-\d+)?$/.test(change)) continue;
      const [i, kind, size, approach, extra] = change.split('-').map(Number);
      if (extra !== undefined && !approachItems[extra]) continue;
      const piece = palette[kind];
      if (defaults[i] && piece && canPlace(piece, i) && approaches.some(v => v === approach)) {
        this.layout[i] = { piece, size, approach, extra: approachItems[extra] };
      }
    }
  }

  get isYard() { return this.destination === 'yard'; }
  get index() { return this.isYard ? this.spot : this.line; }
  get spots() { return this.isYard ? this.yard?.spots ?? [] : []; }
  get launchSpeed() { return this.isYard ? this.speed : 17; }

  restart() { this.attempt = new GhostTrack(); }

  // Keep one short trace at each start. A retry or a glance at the editor must not
  // replace the previous attempt with an empty one. No sandbox data enters the PB save.
  record(s: RiderState, dt: number) {
    if (!this.isYard || s.runTime > 12) return;
    this.attempt.record(s.runTime, s.x, s.y, s.z, s.heading, dt);
    if (this.attempt.samples.length === 13) this.lastRide.set(this.spot, this.attempt);
  }

  select(destination: Destination, index: number) {
    this.destination = destination;
    if (this.isYard) {
      if (this.solo && this.spot !== index) this.yard = undefined;
      this.spot = index;
    } else this.line = index;
  }

  preview(plot: Plot, index: number) {
    const layout = this.layout.slice();
    layout[index] = plot;
    return buildYard(layout, index);
  }

  change(plot: Plot, solo: boolean) {
    this.layout[this.spot] = plot;
    this.solo = solo;
    this.yard = undefined;
  }

  course() {
    if (!this.isYard) {
      this.lines ??= buildPark();
      this.lines.start = startAt(this.line);
      return this.lines;
    }
    this.yard ??= buildYard(this.layout, this.solo ? this.spot : undefined);
    this.yard.course.start = yardStart(this.spot);
    return this.yard.course;
  }

  address(leave = false) {
    const url = new URL(location.href);
    const p = url.searchParams;
    for (const key of ['park', 'at', 'solo', 'slow', 'side', 'speed', 'layout']) p.delete(key);
    if (!leave) {
      p.set('park', this.isYard ? 'yard' : String(this.line + 1));
      if (this.spot !== home) p.set('at', String(this.spot + 1));
      if (this.solo) p.set('solo', '1');
      if (this.slow) p.set('slow', '1');
      if (this.side) p.set('side', '1');
      if (this.speed) p.set('speed', String(this.speed));
      const changes = this.layout.flatMap(({ piece, size, approach, extra }, i) => {
        if (!extra && piece === defaults[i] && size === 1 && approach === 24) return [];
        const values = [i, palette.indexOf(piece), size, approach];
        if (extra) values.push(approachItems.indexOf(extra));
        return [values.join('-')];
      });
      if (changes.length) p.set('layout', changes.join('.'));
    }
    if (url.href !== location.href) history.replaceState(null, '', url);
  }
}
