import { Vector3, type PerspectiveCamera } from 'three/webgpu';
import { type Destination, Practice, approaches, speeds } from '../app/Practice';
import type { RiderState } from '../sim/RiderState';
import type { GameEvent } from '../core/events';
import { stations, runLength, laneAt } from '../world/course/park';
import { panelDelay } from '../sim/surfaces';
import { approachItems, pieces, defaults, palette, columns, canPlace, defaultPlot, dimensions, type Piece, type Plot, type TestSpot } from '../world/course/yard';
import type { Course } from '../world/Course';
import { approaching, cap, closest, coaching, pastBox } from './PracticeCoach';
import { icon } from './yardIcons';
import './park.css';

interface Commands {
  ride: () => void;
  leave: () => void;
  pause: (paused: boolean) => void;
  retry: () => void;
  preview: (plot: Plot, speed: number, index: number) => { jump: number; last: boolean };
  framePreview: (panel?: DOMRect) => void;
}

const num = (i: number) => String(i + 1).padStart(2, '0');
const names = ['Terrain', 'Gates, rails & walls', 'Pads, bars & surfaces'];
// Course numbers as printed in the picker. Match the part actually in
// the selected plot, so a custom grid offers the same shortcuts.
const courseFor: Partial<Record<Piece, number>> = {
  rollers: 1, ramp: 2, drop: 2, steps: 3, pipe: 4, bank: 5, gap: 7, ledge: 9, landing: 10,
  gates: 11, towers: 12, chute: 12, cones: 13, curve: 14, twin: 15, rail: 16, bridge: 18, wall: 20,
  boost: 21, spring: 22, hurdle: 23, duck: 23, sweep: 24, shutter: 25, manual: 26,
  ice: 27, seesaw: 28, collapse: 29, belt: 30,
};
type Page = Destination | 'edit';
const label = (el: HTMLElement, value: string) => { if (el.textContent !== value) el.textContent = value; };

export class ParkMenu {
  private el = document.createElement('div');
  private sheet: HTMLElement;
  private cue: HTMLElement;
  private instruction: HTMLElement;
  private goal: HTMLElement;
  private note: HTMLElement;
  private readout: HTMLElement;
  private speed: HTMLElement;
  private title: HTMLElement;
  private progress: HTMLElement;
  private pins: HTMLButtonElement[] = [];
  private point = new Vector3();
  private pinX: number[] = [];
  private pinY: number[] = [];
  private page: Page = 'yard';
  private choice = 0;
  private activeSpot?: number;
  private pinIds: number[] = [];
  private until = 0;
  private air = 0;
  private peakSpeed = 0;
  private best = new Map<number, number>();
  private reward = '';
  private jumps = new Map<number, number>();
  private lastBrake?: TestSpot;
  private brakingFrom?: number;
  private landedTrick = '';
  private trickTick = -1;
  private finishing = false;
  private mixed = false;

  constructor(private root: HTMLElement, private practice: Practice, private commands: Commands) {
    this.el.className = 'lab';
    this.el.hidden = true;
    root.append(this.el);
    this.el.innerHTML = `
      <div class="lab-play">
        <div class="lab-top">
          <nav>
            <button data-tool="yard" title="Practice grid (M)">${icon('map')} Grid <kbd>M</kbd></button>
            <button data-tool="edit" title="Change this obstacle and its approach (B)">${icon('edit')} Edit <kbd>B</kbd></button>
            <button data-tool="lines" title="30 downhill courses · ${runLength} m each">${icon('lines')} Downhill</button>
          </nav>
          <nav>
            <button data-tool="side" aria-pressed="false" aria-label="Side view" title="Side view (C)">${icon('camera')}<span>Side view</span> <kbd>C</kbd></button>
            <button data-tool="slow" aria-pressed="false" title="Toggle slow motion (T)">½ speed</button>
            <button data-tool="retry" title="Retry (R)">${icon('retry')} Retry <kbd>R</kbd></button>
            <button data-tool="share" title="Copy setup link" aria-label="Copy setup link">${icon('link')}</button>
            <button data-tool="exit" title="Back to the mountain" aria-label="Exit sandbox">${icon('close')}</button>
          </nav>
        </div>
        <div class="lab-pins"></div>
        <div class="lab-bottom">
          <div class="lab-instruments"><div><b>0</b> km/h</div><small></small></div>
          <div class="lab-coach"><small></small><div><kbd></kbd><span></span></div><p></p><strong></strong></div>
        </div>
        <div class="lab-progress"></div>
      </div>
      <div class="lab-sheet" hidden></div>`;
    const q = (sel: string) => this.el.querySelector<HTMLElement>(sel)!;
    this.sheet = q('.lab-sheet');
    this.speed = q('.lab-instruments b');
    this.readout = q('.lab-instruments small');
    this.title = q('.lab-coach small');
    this.cue = q('.lab-coach kbd');
    this.instruction = q('.lab-coach span');
    this.goal = q('.lab-coach p');
    this.note = q('.lab-coach strong');
    this.progress = q('.lab-progress');
    for (let j = 0; j < columns; j++) {
      const pin = document.createElement('button');
      pin.className = 'lab-pin';
      pin.hidden = true;
      pin.onclick = () => this.choose('yard', this.pinIds[j]);
      q('.lab-pins').append(pin);
      this.pins.push(pin);
    }
    addEventListener('resize', () => this.fitEditor());
    this.el.addEventListener('click', e => {
      const b = (e.target as Element).closest<HTMLButtonElement>('button');
      if (!b) return;
      b.blur();
      switch (b.dataset.tool) {
        case 'slow': this.toggleSlow(); break;
        case 'side': this.toggleView(); break;
        case 'share': void this.copySetup(); break;
        case 'retry': this.commands.retry(); break;
        case 'yard': case 'lines': case 'edit': this.open(b.dataset.tool); break;
        case 'exit': this.commands.leave(); break;
        case 'close': this.resume(); break;
        case 'apply': this.apply(); break;
      }
    });
  }

  hide() {
    this.commands.framePreview();
    this.el.hidden = true;
    this.root.classList.remove('in-lab');
  }

  start() {
    this.commands.framePreview();
    this.sheet.hidden = true;
    this.el.hidden = false;
    this.root.classList.add('in-lab');
    this.until = this.air = this.peakSpeed = 0;
    this.lastBrake = undefined;
    this.brakingFrom = undefined;
    this.trickTick = -1;
    this.activeSpot = this.practice.isYard ? this.practice.spot : undefined;
    this.finishing = this.mixed = false;
    this.note.textContent = '';
    const jump = this.practice.isYard ? this.jumps.get(this.practice.spot) : null;
    this.readout.textContent = jump ? 'Last jump  ' + jump.toFixed(1) + ' m' : '';
    this.progress.hidden = this.practice.isYard;
    this.el.querySelector<HTMLElement>('[data-tool="edit"]')!.hidden = !this.practice.isYard;
    this.updateToggles();
    this.practice.address();
  }

  private async copySetup() {
    try {
      await navigator.clipboard.writeText(location.href);
      this.feedback('Setup link copied');
    } catch {
      this.feedback('Copy the address bar to share this setup');
    }
  }

  private updateToggles() {
    this.el.querySelector('[data-tool="side"]')!.setAttribute('aria-pressed', String(this.practice.side));
    this.el.querySelector('[data-tool="slow"]')!.setAttribute('aria-pressed', String(this.practice.slow));
  }

  toggleSlow() {
    this.practice.slow = !this.practice.slow;
    this.updateToggles();
    this.practice.address();
  }

  toggleView() {
    this.practice.side = !this.practice.side;
    this.updateToggles();
    this.practice.address();
  }

  private choose(destination: Destination, index: number) {
    this.practice.select(destination, index);
    this.commands.ride();
  }

  skip(delta: number) {
    const p = this.practice;
    const n = p.isYard ? defaults.length : stations.length;
    this.choose(p.destination, (p.index + delta + n) % n);
  }

  resume() {
    if (this.finishing) { this.commands.ride(); return; }
    this.commands.framePreview();
    this.sheet.hidden = true;
    this.commands.pause(false);
  }

  open(page: Page, result?: RiderState) {
    const p = this.practice;
    if (page === 'edit' && !p.isYard) return;
    this.commands.framePreview();
    const highlighted = !this.sheet.hidden && this.page === 'yard' ? this.choice : undefined;
    this.page = page;
    const plot = highlighted ?? this.activeSpot ?? p.spot;
    const related = p.isYard && courseFor[p.layout[plot].piece];
    this.choice = page === 'lines' ? related ? related - 1 : p.line : plot;
    this.sheet.hidden = false;
    this.commands.pause(true);
    this.sheet.innerHTML = `<section>
      <header><h2>${icon('cube')} Sandbox</h2>
        <button data-tool="close" aria-label="Resume">${icon('close')}</button></header>
      <nav><button data-tool="yard">Practice grid</button><button data-tool="lines">Downhill courses</button>
        ${p.isYard ? '<button data-tool="edit">Edit spot</button>' : ''}</nav>
      <p></p><div class="lab-options"></div>
      <small class="lab-pad-help">A Ride · B Resume · X Tabs · Y Exit</small>
      <footer><button data-tool="exit">Exit sandbox</button><button data-tool="apply"></button></footer>
      </section>`;
    const q = (sel: string) => this.sheet.querySelector<HTMLElement>(sel)!;
    q('[data-tool="' + page + '"]').setAttribute('aria-pressed', 'true');
    const description = q('p');
    const content = q('.lab-options');
    if (page === 'edit') {
      q('h2').innerHTML = icon('edit') + 'Edit spot ' + num(this.choice);
      q('nav').hidden = true;
      const cancel = q('[data-tool="exit"]');
      cancel.dataset.tool = 'close';
      cancel.textContent = 'Cancel';
      this.editor(content);
      q('[data-tool="apply"]').textContent = 'Apply & ride';
      return;
    }
    const yard = page === 'yard';
    this.reward = '';
    if (result) {
      this.finishing = true;
      const parts = [this.mixed ? 'Free ride across courses' : stations[p.line].name, result.runTime.toFixed(2) + ' s',
        Math.round(this.peakSpeed * 3.6) + ' km/h peak', this.air.toFixed(1) + ' s airborne'];
      if (!this.mixed) {
        const best = Math.min(result.runTime, this.best.get(p.line) ?? Infinity);
        this.best.set(p.line, best);
        parts.push('Best ' + best.toFixed(2) + ' s');
      }
      this.reward = parts.join('  ·  ');
    }
    content.classList.add(yard ? 'lab-map' : 'lab-lines');
    if (!yard) for (const name of names) {
      const col = document.createElement('div');
      col.innerHTML = '<h3>' + name + '</h3>';
      content.append(col);
    }
    for (let i = 0; i < (yard ? p.layout.length : stations.length); i++) {
      const b = document.createElement('button');
      b.dataset.i = String(i);
      if (yard) {
        const piece = p.layout[i].piece;
        // The rider faces up the map. The next test on a straight run is directly above.
        b.style.gridRow = String(p.layout.length / columns - Math.floor(i / columns));
        b.style.gridColumn = String(i % columns + 1);
        b.innerHTML = icon(piece) + '<span>' + pieces[piece] + '</span>';
        content.append(b);
      } else {
        b.innerHTML = '<small>' + num(i) + '</small>' + stations[i].name + (this.best.has(i) ? ' ✓' : '');
        b.title = stations[i].hint;
        content.children[Math.floor(i / 10)].append(b);
      }
      b.onclick = () => this.choose(yard ? 'yard' : 'lines', i);
    }
    this.highlight();
  }

  private highlight() {
    for (const b of this.sheet.querySelectorAll<HTMLElement>('[data-i]')) {
      b.setAttribute('aria-pressed', String(Number(b.dataset.i) === this.choice));
    }
    this.sheet.querySelector<HTMLElement>('[data-i="' + this.choice + '"]')?.scrollIntoView({ block: 'nearest' });
    const yard = this.page === 'yard';
    this.sheet.querySelector('p')!.textContent = this.reward || (yard
      ? 'Pick one obstacle to practice or edit. Ride ↑ to reach the next one.'
      : runLength + ' m downhill  ·  ' + stations[this.choice].hint);
    this.sheet.querySelector<HTMLElement>('[data-tool="apply"]')!.textContent = 'Ride ' +
      (yard ? pieces[this.practice.layout[this.choice].piece] : stations[this.choice].name);
  }

  action(a: string, pad: boolean) {
    if (pad && a === 'style') { this.commands.leave(); return; }
    if (pad && a === 'trick') {
      this.open(this.page === 'yard' ? 'lines' : this.page === 'lines' && this.practice.isYard ? 'edit' : 'yard');
      return;
    }
    if (a === 'pause' || (pad && a === 'heavy')) { this.resume(); return; }
    if (a === 'confirm' || a === 'light' || a === 'restart') { this.apply(); return; }
    if (this.page === 'edit') {
      if (pad) this.padEdit(a);
      return;
    }
    const yard = this.page === 'yard';
    const dx = a === 'left' ? -1 : a === 'right' ? 1 : 0;
    const dy = a === 'up' ? -1 : a === 'down' ? 1 : 0;
    if (!dx && !dy) return;
    const n = yard ? defaults.length : stations.length;
    this.choice = (this.choice + (yard ? dx - columns * dy : dy + 10 * dx) + n) % n;
    this.reward = '';
    this.highlight();
  }

  private padEdit(action: string) {
    const fields = [...this.sheet.querySelectorAll<HTMLSelectElement | HTMLInputElement>('.lab-editor select, .lab-editor input')]
      .filter(field => field.offsetHeight > 0);
    let index = fields.findIndex(field => field === document.activeElement);
    if (action === 'up' || action === 'down') {
      index = (index + (action === 'up' ? -1 : 1) + fields.length) % fields.length;
    }
    const field = fields[Math.max(0, index)];
    field.focus();
    if (action !== 'left' && action !== 'right') return;
    if (field instanceof HTMLSelectElement) {
      const n = field.options.length;
      field.selectedIndex = (field.selectedIndex + (action === 'left' ? -1 : 1) + n) % n;
    } else field.checked = !field.checked;
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }

  private fitEditor() {
    if (!this.sheet.hidden && this.page === 'edit') {
      this.commands.framePreview(this.sheet.querySelector('section')!.getBoundingClientRect());
    }
  }

  private draft() {
    const value = (name: string) => this.sheet.querySelector<HTMLSelectElement>('[name=' + name + ']')!.value;
    const plot: Plot = { piece: value('piece') as Piece, size: Number(value('size') || 1),
      approach: Number(value('approach')), extra: (value('extra') || undefined) as Plot['extra'] };
    const solo = this.sheet.querySelector<HTMLInputElement>('[name=solo]')!.checked;
    return { plot, solo, speed: Number(value('speed')) };
  }

  private editor(content: HTMLElement) {
    const p = this.practice;
    const current = p.layout[this.choice];
    content.classList.add('lab-editor');
    const options = (values: readonly number[], unit: string, selected: number) =>
      values.map(v => '<option value="' + v + '"' + (v === selected ? ' selected' : '') + '>' +
        (v ? v + unit : 'Standing start') + '</option>').join('');
    content.innerHTML = `
      <label>Obstacle<select name="piece">${palette.filter(k => canPlace(k, this.choice)).map(k =>
        '<option value="' + k + '">' + pieces[k] + '</option>').join('')}</select></label>
      <label><span></span><select name="size"></select></label>
      <label>Run-up<select name="approach">${options(approaches, ' m', current.approach)}</select></label>
      <label>Starting speed<select name="speed">${options(speeds, ' m/s', p.speed)}</select></label>
      <label>Add to run-up<select name="extra"><option value="">None</option>${approachItems.map(k =>
        '<option value="' + k + '">' + pieces[k] + '</option>').join('')}</select></label>
      <label><input type="checkbox" name="solo" ${p.solo ? 'checked' : ''}>Hide other spots when riding</label>
      <button type="button">Restore this spot</button>`;
    const piece = content.querySelector<HTMLSelectElement>('[name=piece]')!;
    const size = content.querySelector<HTMLSelectElement>('[name=size]')!;
    const approach = content.querySelector<HTMLSelectElement>('[name=approach]')!;
    const extra = content.querySelector<HTMLSelectElement>('[name=extra]')!;
    extra.value = current.extra ?? '';
    const preview = () => {
      const { plot, speed } = this.draft();
      const { jump, last } = this.commands.preview(plot, speed, this.choice);
      const out = this.sheet.querySelector('p')!;
      out.innerHTML = '<span>Pedal straight' + (jump > 3 ? ' · ' + jump.toFixed(1) + ' m jump' : '') + '</span>' +
        (last ? '<span>Last ride</span>' : '');
      this.fitEditor();
    };
    const update = (part: Piece, scale: number) => {
      piece.value = part;
      const spec = dimensions[part];
      size.parentElement!.hidden = !spec;
      size.previousElementSibling!.textContent = spec?.[0] ?? '';
      const unit = part === 'ice' ? '%' : part === 'collapse' ? ' m/s' : ' m';
      size.innerHTML = spec ? spec.slice(1).map((v, i) => {
        const label = part === 'belt' ? Math.abs(Number(v)) + ' m/s ' + (Number(v) < 0 ? 'left' : 'right') : v + unit;
        return '<option value="' + i + '">' + label + '</option>';
      }).join('') : '';
      size.value = String(scale);
    };
    piece.onchange = () => update(piece.value as Piece, 1);
    update(current.piece, current.size);
    content.onchange = preview;
    preview();
    content.querySelector('button')!.onclick = () => {
      const plot = defaultPlot(this.choice);
      update(plot.piece, plot.size);
      approach.value = String(plot.approach);
      extra.value = '';
      content.querySelector<HTMLInputElement>('[name=solo]')!.checked = false;
      content.querySelector<HTMLSelectElement>('[name=speed]')!.value = '0';
      preview();
    };
  }

  private apply() {
    if (this.page !== 'edit') { this.choose(this.page, this.choice); return; }
    const { plot, speed, solo } = this.draft();
    this.practice.select('yard', this.choice);
    this.practice.speed = speed;
    this.practice.change(plot, solo);
    this.commands.ride();
  }

  feedback = (text: string, bad = false) => {
    this.note.textContent = text;
    this.note.classList.toggle('miss', bad);
    this.until = performance.now() + (bad ? 2450 : 1700);
  };

  private measure(spot: TestSpot, s: RiderState) {
    const zone = spot.zone!;
    const delta = zone.z - s.z;
    const side = Math.abs(s.x - spot.x);
    const hit = Math.abs(delta) <= zone.length / 2 && side <= 4;
    const offset = Math.abs(delta).toFixed(1) + ' m ' + (delta > 0 ? 'long' : 'short');
    const result = side > 4 ? 'Off to the side' : hit ? 'In the box' : offset;
    const action = spot.piece === 'brake'
      ? delta > 0 ? 'brake earlier' : 'brake later'
      : delta > 0 ? 'approach slower' : 'try a faster run-up';
    this.feedback(hit ? result : result + ' · ' + (side > 4 ? 'stay centered' : action), !hit);
    this.readout.textContent = hit ? 'From center  ' + Math.hypot(delta, side).toFixed(1) + ' m' : result;
  }

  event(e: GameEvent, s: RiderState) {
    switch (e.type) {
      case 'land': {
        const spot = this.practice.spots.find(t => t.index === this.activeSpot);
        if (spot?.piece === 'landing' && s.takeoffZ < spot.z && s.takeoffZ > spot.z - 16) {
          this.measure(spot, s);
          break;
        }
        const length = Math.hypot(s.x - s.takeoffX, s.z - s.takeoffZ);
        if (length < 3) break;
        this.readout.textContent = 'Last jump  ' + length.toFixed(1) + ' m';
        const previous = this.activeSpot !== undefined ? this.jumps.get(this.activeSpot) : undefined;
        const delta = length - (previous ?? length);
        const diff = Math.abs(delta) > 0.1 ? '  ·  ' + (delta > 0 ? '+' : '') + delta.toFixed(1) + ' m' : '';
        const trick = this.trickTick === s.t ? this.landedTrick + ' · ' : '';
        this.feedback(trick + e.grade + ' landing' + diff, e.grade === 'slam');
        if (this.activeSpot !== undefined) this.jumps.set(this.activeSpot, length);
        break;
      }
      case 'latch': this.feedback('Grinding'); break;
      case 'wallStart': if (this.trickTick !== s.t) this.feedback('Wall ride'); break;
      case 'railTransfer': if (this.trickTick !== s.t) this.feedback('Rail transfer'); break;
      case 'pump': if (e.good) this.feedback('Pump ×' + e.streak); break;
      case 'driftBoost': this.feedback('Slide boost  +' + e.gain.toFixed(1) + ' m/s'); break;
      case 'thread': this.feedback('Near miss'); break;
      case 'trick':
        this.landedTrick = e.name;
        this.trickTick = s.t;
        this.feedback(e.name);
        break;
      case 'trickBoost':
        this.feedback(this.landedTrick + (s.mode === 'grind' ? ' to rail' : s.mode === 'wall' ? ' to wall' : '') +
          ' · +' + (e.gain * 3.6).toFixed(1) + ' km/h');
        break;
      case 'bail': {
        const p = this.practice;
        const line = p.isYard ? undefined : laneAt(p.line, s.x);
        const tower = 'Clipped a tower · aim between the pair';
        const why: Record<string, string> = {
          trick: 'Unfinished rotation · release earlier', slam: 'Hard impact · match the landing slope',
          sketchy: 'Nose too steep · level the bike', wall: 'Hit the wall · approach at a shallower angle',
          bounds: 'Outside the riding area', parapet: 'Hit the ledge · hop onto the blue top',
          pier: line === 16 ? 'Hit a pillar · follow the blue dashes' : 'Caught the bridge · hop before the edge',
          cairn: line === 12 ? 'Hit the stones · hop at yellow or take the green gap' : 'Hit a block · steer around it or hop',
          gate: 'Clipped a post · aim between the green bands',
          Pylon: tower, watchman: tower, under: 'Below the course',
        };
        this.feedback(why[s.bailReason] ?? 'Hit ' + s.bailReason, true);
        break;
      }
    }
  }

  tick(s: RiderState, dt: number) {
    this.peakSpeed = Math.max(this.peakSpeed, s.speed);
    if (s.mode === 'air') this.air += dt;
    if (!this.practice.isYard) {
      // Crossing into another course is a valid free ride. Returning to
      // the original finish must not earn a best time for a shortcut.
      if (laneAt(this.practice.line, s.x) !== this.practice.line) this.mixed = true;
      return;
    }
    // Riding back to the approach starts another pass, even when facing uphill
    // (closest ignores spots behind the rider). A stationary bike measures once.
    if (this.lastBrake && s.z > this.lastBrake.z + 5) this.lastBrake = undefined;
    if (s.mode !== 'ground') return;
    const spot = closest(this.practice.spots, s);
    if (spot?.piece !== 'brake' || this.lastBrake === spot || s.z > spot.z + 5) return;
    if (s.speed === 0) {
      this.lastBrake = spot;
      this.measure(spot, s);
    } else if (pastBox(spot, s.z)) {
      // Crossing the far stripe is a miss. The stopping distance is still changing.
      label(this.readout, 'Past the box');
    }
  }

  update(s: RiderState, c: Course, cam: PerspectiveCamera, waiting: boolean, touch: boolean, pad: boolean) {
    if (!this.sheet.hidden) return;
    this.el.classList.toggle('lab-pad', pad);
    const p = this.practice;
    const spot = closest(p.spots, s) ?? (s.mode === 'air' ? p.spots.find(t => t.index === this.activeSpot) : undefined);
    if (spot) this.activeSpot = spot.index;
    const { target, surface, crossing } = approaching(c, s);
    const line = p.isYard ? undefined : laneAt(p.line, s.x);
    const cue = coaching(s, spot, line, target, waiting, surface, crossing);
    if (surface && s.z <= surface.z) {
      const m = surface;
      switch (m.kind) {
        case 'seesaw': {
          const angle = Math.round(Math.atan(m.boards[0].deck.slope - m.grade) * 180 / Math.PI);
          label(this.readout, 'Board  ' + (angle > 0 ? '+' : '') + angle + '°');
          break;
        }
        case 'collapse': {
          let standing = 0;
          for (let i = 0; i < m.boards.length; i++) if (panelDelay(m, i, s.runTime) > 0) standing++;
          label(this.readout, 'Panels up  ' + standing + ' / ' + m.boards.length);
          break;
        }
        case 'belt':
          label(this.readout, 'Belt ' + (m.setting > 0 ? '→' : '←') + '  ' + (s.x - m.x).toFixed(1) + ' m');
          break;
        case 'ice':
          if (s.braking && this.brakingFrom === undefined) this.brakingFrom = s.distance;
          if (this.brakingFrom !== undefined) label(this.readout, 'Braking  ' + (s.distance - this.brakingFrom).toFixed(1) + ' m');
          else label(this.readout, Math.abs(s.skidX) > 0.4
            ? 'Slide ' + (s.skidX > 0 ? '→' : '←') + '  ' + Math.abs(s.skidX).toFixed(1) + ' m/s'
            : 'Tyre grip  ' + m.setting + '%');
          break;
      }
    }
    if (!s.braking || surface?.kind !== 'ice') this.brakingFrom = undefined;
    if (p.isYard && s.mode === 'ground' && s.speed > 0.7 && !s.reversing && Math.cos(s.heading) < -0.35) {
      cue[0] = 'map';
      cue[1] = 'Turn toward the blue arrows or pick a start';
    } else if (!spot && p.isYard && p.solo && s.mode === 'ground' && s.speed > 0.7 && !s.reversing) {
      cue[0] = 'retry';
      cue[1] = 'Retry this setup or pick a new spot on the grid';
    }
    const button = cap(cue, touch, pad);
    label(this.cue, button);
    this.cue.classList.toggle('ready', cue[2] === 'soon');
    this.cue.classList.toggle('now', cue[2] === 'now');
    label(this.instruction, waiting ? touch ? 'Push up to pedal' : 'Hold to pedal' : cue[1]);
    const wheelie = waiting && target?.kind === 'manual';
    label(this.goal, wheelie
      ? 'Hold ' + cap(['trick', ''], touch, pad) + ' to wheelie or tap ' + cap(['hop', ''], touch, pad) + ' to hop'
      : waiting ? cue[1] : '');
    const distance = spot ? Math.round(s.z - spot.z) : 0;
    const detail = distance > 0 && (waiting || s.speed > 1) ? ' · ' + distance + ' m' : '';
    const suffix = waiting && p.solo ? ' · Solo' : '';
    const extra = p.isYard ? detail + suffix : '';
    if (this.title.dataset.detail !== extra) this.title.dataset.detail = extra;
    label(this.title, line === undefined ? spot ? pieces[spot.piece] : 'Free ride' : num(line) + ' / ' + stations[line].name);
    label(this.speed, (s.reversing ? '−' : '') + Math.round(s.speed * 3.6));
    if (this.until && performance.now() >= this.until) { this.note.textContent = ''; this.until = 0; }
    if (!p.isYard) this.progress.style.transform = 'scaleX(' + Math.max(0, (c.start.z - s.z) / runLength) + ')';
    if (p.side) for (const pin of this.pins) pin.hidden = true;
    else this.projectPins(s, cam, touch, spot);
  }

  private projectPins(s: RiderState, cam: PerspectiveCamera, touch: boolean, active?: TestSpot) {
    const width = innerWidth, height = innerHeight;
    let n = 0;
    // Reserve room for each visible sign. The piece the rider is aiming at wins ties.
    const spots = this.practice.spots;
    for (let i = -1; i < spots.length && n < this.pins.length; i++) {
      const spot = i < 0 ? active : spots[i];
      if (!spot || (i >= 0 && spot === active)) continue;
      const d = s.z - spot.z;
      if (d < 6 || d > 78 || Math.abs(spot.x - s.x) > 43) continue;
      const point = this.point.set(spot.x, spot.top, spot.z - 6).project(cam);
      const x = (1 + point.x) * width / 2, y = (1 - point.y) * height / 2 - 17;
      const portrait = touch && height > width;
      const nearSpeed = (touch || height < 500) && x < 220 && !portrait;
      const nearTools = x < 412 || x > width - 355;
      const minY = nearSpeed || portrait ? 185 : nearTools ? 111 : 53;
      if (point.z < 0 || point.z > 1 || x < 79 || x > width - 79 || y < minY || y > height * 0.63) continue;
      let overlap = false;
      for (let j = 0; j < n; j++) {
        if (Math.abs(x - this.pinX[j]) < 155 && Math.abs(y - this.pinY[j]) < 56) overlap = true;
      }
      if (overlap) continue;
      this.pinX[n] = x;
      this.pinY[n] = y;
      const pin = this.pins[n];
      if (this.pinIds[n] !== spot.index || pin.textContent !== pieces[spot.piece]) {
        this.pinIds[n] = spot.index;
        pin.innerHTML = icon(spot.piece) + pieces[spot.piece];
      }
      pin.hidden = false;
      pin.classList.toggle('active', spot === active);
      pin.style.left = x + 'px';
      pin.style.top = y + 'px';
      n++;
    }
    for (; n < this.pins.length; n++) this.pins[n].hidden = true;
  }
}
