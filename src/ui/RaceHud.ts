// The race's own screen furniture: the lobby and results card, the countdown, your place, a line
// showing where everybody is, and a name over each rival.
import { Vector3, type PerspectiveCamera } from 'three/webgpu';
import { css } from '../config/race';
import type { RaceClient } from '../net/RaceClient';
import type { RiderSnapshot } from '../sim/RiderState';
import { raceLength, raceSections } from '../world/course/race';
import './race.css';

export interface RaceCommands { ready: () => void; leave: () => void; rename: (name: string) => void; resume: () => void }
const NTH = ['th', 'st', 'nd', 'rd'];
export const ordinal = (n: number) => n + (NTH[n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? 'th');
const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;
const REASONS = {
  full: 'That race is full. Eight riders is the limit.',
  stale: 'The game has been updated. Reload the page to race.',
  lost: 'Lost the connection to the race.',
};

export class RaceHud {
  private el = document.createElement('div');
  private q = <T extends HTMLElement>(s: string) => this.el.querySelector<T>(s)!;
  private tags = new Map<number, HTMLElement>();
  private dots = new Map<number, HTMLElement>();
  private p = new Vector3();
  private shown = '';
  private count = '';
  private noteT = 0;
  /** Opened mid-race with Esc. */
  menu = false;

  constructor(private root: HTMLElement, name: string, private commands: RaceCommands) {
    this.el.className = 'race';
    this.el.hidden = true;
    this.el.innerHTML = `
      <div class="rc-tags"></div>
      <div class="rc-top"><div class="rc-place"><b></b><small></small></div><div class="rc-line"></div></div>
      <div class="rc-note"></div>
      <div class="rc-count"></div>
      <div class="rc-card">
        <header><h2></h2><p></p></header>
        <ol></ol>
        <label class="rc-name">Your name <input maxlength="14" spellcheck="false" autocomplete="off"></label>
        <ul class="rc-keys">
          <li><i style="background:#df332e"></i>Red bar: hop with <kbd>Space</kbd><kbd class="t">Hop</kbd></li>
          <li><i style="background:#1543aa"></i>Blue bar: hold <kbd>Shift</kbd><kbd class="t">Pump</kbd> to duck</li>
          <li><i style="background:#ffb42e"></i>Tight bend: brake and steer to slide, let go for a boost</li>
          <li><i style="background:linear-gradient(90deg,#e8412f 50%,#fff4d6 50%)"></i>Parasol: land on it to bounce, dive in with <kbd>Shift</kbd><kbd class="t">Pump</kbd> to go higher</li>
          <li><i style="background:#f0f4fb"></i>Bridges fall behind the first rider across</li>
        </ul>
        <footer><button data-do="ready"></button><button data-do="link">Copy invite link</button><button data-do="leave">Leave</button></footer>
      </div>`;
    root.append(this.el);
    const line = this.q('.rc-line');
    for (const s of raceSections.slice(1)) line.insertAdjacentHTML('beforeend', `<s style="left:${100 * s.d / raceLength}%"></s>`);
    const input = this.q<HTMLInputElement>('input');
    input.value = name;
    // Typing a name must not hop the bike or toggle the HUD.
    for (const type of ['keydown', 'keyup'] as const) input.addEventListener(type, e => { e.stopPropagation(); if (e.key === 'Enter') input.blur(); });
    input.addEventListener('change', () => commands.rename(input.value));
    this.el.addEventListener('click', e => {
      const b = (e.target as Element).closest<HTMLButtonElement>('button');
      if (!b) return;
      b.blur();
      if (b.dataset.do === 'ready') (this.menu ? commands.resume : commands.ready)();
      if (b.dataset.do === 'leave') commands.leave();
      if (b.dataset.do === 'link') void navigator.clipboard.writeText(location.href).then(
        () => { b.textContent = 'Link copied'; setTimeout(() => { b.textContent = 'Copy invite link'; }, 1600); },
        () => { prompt('Copy this link', location.href); });
    });
  }

  show(on: boolean) {
    this.el.hidden = !on;
    this.root.classList.toggle('in-race', on);
    if (!on) this.root.classList.remove('rc-open');
    this.menu = false;
    this.shown = '';
    this.note('');
  }
  get cardOpen() { return !this.el.hidden && this.root.classList.contains('rc-open'); }

  /** Redraw the card. Cheap to call every frame: it only touches the page when something changed. */
  card(c: RaceClient | null, riding: boolean) {
    const open = !riding || this.menu;
    this.root.classList.toggle('rc-open', open);
    if (!open) { this.shown = ''; return; }
    const room = c?.room, late = !!room && room.startAt !== null && !c.me?.racing;
    const key = JSON.stringify([room, c?.state, c?.reason, c?.leavesIn, this.menu, riding]);
    if (key === this.shown) return;
    this.shown = key;
    const title = this.q('h2'), sub = this.q('header p'), list = this.q('ol'), go = this.q<HTMLButtonElement>('[data-do=ready]');
    const people = room?.racers.filter(r => !r.bot) ?? [], waiting = people.filter(r => !r.ready).length;
    list.replaceChildren();
    go.disabled = !this.menu && (!room || c.state === 'closed' || late);
    this.q('.rc-name').hidden = riding || !!room?.results;
    this.q('.rc-keys').hidden = !!room?.results && !this.menu;
    if (this.menu) {
      title.textContent = 'The race is still on'; sub.textContent = 'Your bike keeps rolling while this is open.'; go.textContent = 'Keep riding';
      return;
    }
    go.textContent = room?.results ? 'Race again' : 'Ready';
    if (!c || c.state === 'closed') { title.textContent = 'Not connected'; sub.textContent = REASONS[c?.reason ?? 'lost']; return; }
    if (!room) { title.textContent = 'Joining…'; sub.textContent = ''; return; }
    const row = (slot: number, name: string, note: string, me: boolean, place?: number) => {
      const li = document.createElement('li');
      li.classList.toggle('me', me);
      const dot = document.createElement('i'), who = document.createElement('span'), what = document.createElement('em');
      dot.style.background = css(slot);
      if (place) { dot.className = 'n'; dot.textContent = String(place); }
      who.textContent = name; what.textContent = note;
      li.append(dot, who, what);
      list.append(li);
    };
    if (room.results) {
      const mine = c.me?.ran ? room.results.findIndex(r => r.slot === room.you) : -1;
      title.textContent = mine < 0 ? 'Race over' : room.results[mine].time === null ? 'Out of time' : mine === 0 ? 'You won' : `You came ${ordinal(mine + 1)}`;
      const lead = room.results[0]?.time ?? 0;
      room.results.forEach((r, i) => row(r.slot, r.name, r.time === null ? 'still riding' : i ? `+${(r.time - lead).toFixed(2)}` : clock(r.time), i === mine, i + 1));
    } else {
      title.textContent = late ? 'Race in progress' : 'The Gauntlet';
      for (const r of late ? people : room.racers) row(r.slot, r.name, late ? '' : r.ready ? 'ready' : 'not ready', r.slot === room.you);
    }
    const ready = c.me?.ready;
    if (ready) go.textContent = 'Not ready';
    sub.textContent = late ? 'You are in the next one.'
      : c.leavesIn !== null ? (ready ? `Starting in ${c.leavesIn} s, or as soon as everyone is ready.` : `Starting in ${c.leavesIn} s. Press ${go.textContent} to be in it.`)
      : ready ? `Waiting for ${waiting} ${waiting === 1 ? 'rider' : 'riders'}.`
        : people.length === 1 ? 'Ride the bots now, or send the invite link first.'
          : room.results ? 'The next race starts when everyone is ready.' : `Room ${room.code}. It starts when everyone is ready.`;
  }

  countdown(t: number | null) {
    const text = t === null || t > 0.9 ? '' : t >= 0 ? 'GO' : t > -3 ? String(Math.ceil(-t)) : 'Get ready';
    if (text === this.count) return false;
    this.count = text;
    const el = this.q('.rc-count');
    el.textContent = text;
    el.classList.toggle('word', text.length > 2);
    el.classList.remove('hit'); void el.offsetWidth;
    if (text) el.classList.add('hit');
    return text !== '' && text !== 'Get ready';
  }

  /** Said once on the way in: the choice ahead, not the instructions for it. */
  hint(section: string) {
    const text = { 'The Fork': 'Left: hop the gaps · Middle: over the hill · Right: round it', 'Old Town': 'Down into the streets, or off a ramp and stay on the roofs',
      'The Needle': 'Thread the gold gap for a boost' }[section];
    if (text) this.note(text, 3);
  }

  note(text: string, seconds = 1.6) { this.q('.rc-note').textContent = text; this.noteT = text ? seconds : 0; }

  place(place: number, field: number, riding: boolean) {
    this.q('.rc-top').classList.toggle('on', riding);
    const [b, s] = [this.q('.rc-place b'), this.q('.rc-place small')];
    if (b.textContent !== ordinal(place)) b.textContent = ordinal(place);
    if (s.textContent !== `of ${field}`) s.textContent = `of ${field}`;
  }

  /** Rivals as drawn this frame, plus the rider. */
  riders(all: { slot: number; name: string; snap: RiderSnapshot; d: number; me: boolean }[], cam: PerspectiveCamera, dt: number) {
    if (this.noteT > 0 && (this.noteT -= dt) <= 0) this.note('');
    const live = new Set(all.map(r => r.slot));
    for (const map of [this.tags, this.dots]) for (const [slot, el] of map) if (!live.has(slot)) { el.remove(); map.delete(slot); }
    for (const r of all) {
      let dot = this.dots.get(r.slot);
      if (!dot) {
        dot = document.createElement('i');
        dot.style.background = css(r.slot);
        this.q('.rc-line').append(dot);
        this.dots.set(r.slot, dot);
      }
      dot.classList.toggle('me', r.me);
      dot.style.left = `${(100 * Math.min(1, Math.max(0, r.d / raceLength))).toFixed(2)}%`;
      if (r.me) continue;
      let tag = this.tags.get(r.slot);
      if (!tag) {
        tag = document.createElement('span');
        tag.style.setProperty('--c', css(r.slot));
        this.q('.rc-tags').append(tag);
        this.tags.set(r.slot, tag);
      }
      if (tag.textContent !== r.name) tag.textContent = r.name;
      const p = this.p.set(r.snap.x, r.snap.y + 2.25, r.snap.z), far = p.distanceTo(cam.position);
      p.project(cam);
      const on = p.z > 0 && p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05 && far < 170;
      tag.hidden = !on;
      if (!on) continue;
      tag.style.transform = `translate(-50%,-100%) translate(${((p.x * 0.5 + 0.5) * innerWidth).toFixed(1)}px,${((0.5 - p.y * 0.5) * innerHeight).toFixed(1)}px) scale(${Math.max(0.72, Math.min(1, 26 / far)).toFixed(3)})`;
      tag.style.opacity = Math.min(1, (170 - far) / 60).toFixed(2);
    }
  }
}
