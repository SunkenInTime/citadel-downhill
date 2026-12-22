// Minimal DOM HUD (GAME_DESIGN §2.10): the upper 70% of the screen is never touched.
import './hud.css';
import type { GameEvent } from '../core/events';
import { InputViz } from './InputViz';
import { KeyViz } from './KeyViz';
import { TouchControls } from './TouchControls';
import type { Input } from '../input/Input';
import type { Action } from '../config/controls';

export type ModeId = 'race' | 'timeAttack' | 'flowScore' | 'endless' | 'park';
const MODE_LABELS: [ModeId, string][] = [
  ['race', 'Race'],
  ['timeAttack', 'Descent · Time Attack'],
  ['flowScore', 'Descent · Flow Score'],
  ['endless', 'Endless Alpine Flow'],
  ['park', 'Sandbox'],
];

const fmt = (t: number) => {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
};

// ------------------------------------------------------------------ controls (config/controls.ts)

/** A key or pad glyph: `k` keyboard cap (LMB / RMB are the mouse buttons), `p` pad face button (round), `t` pad trigger / shoulder / stick, `+` and `/` joiners. */
type Cap = string;
const cap = (c: Cap) => {
  const [kind, label] = [c[0], c.slice(2)];
  if (kind === '+') return '<i class="kc-plus">+</i>';
  if (kind === '/') return '<i class="kc-plus kc-or">/</i>';
  return `<kbd class="kc kc-${kind}">${label}</kbd>`;
};
const caps = (list: Cap[]) => list.map(cap).join('');

/** Title card rows: keyboard caps, pad caps, what it does, and the small print. */
// Two hands: the left rides (W A S D, Shift, Space), the right throws the tricks (the mouse
// buttons, no pointer lock, or J / K). E / F still work, unlisted.
const CONTROLS: { k: Cap[]; p: Cap[]; t: Cap[]; what: string; sub?: string }[] = [
  { k: ['k:W', '/', 'k:S'], p: ['t:RT', '/', 't:LT'], t: ['k:Stick ↑ ↓'], what: 'pedal / brake', sub: 'on grass and stone · air: tilt nose down / up' },
  { k: ['k:A', 'k:D'], p: ['t:LS', 't:RS'], t: ['k:Stick ← →'], what: 'steer, carve & whip', sub: 'steer & carve · air whip · rail: carve across & slide, let go to snap boost<br>hold one side to ride off the edge · hold a whip to land crooked into a slide' },
  { k: ['k:S', '+', 'k:A/D'], p: ['t:LT', '+', 't:LS'], t: ['k:Stick ↙ ↘'], what: 'power-slide', sub: 'let go of S for a boost · S in the air: refuse a rail' },
  { k: ['k:Space'], p: ['p:A'], t: ['k:Hop'], what: 'hop & tyre tap', sub: 'hop · tap over stone to bounce · rail + A/D: transfer across twin walls<br>tap pops · hold charges' },
  { k: ['k:Shift'], p: ['t:LB'], t: ['k:Pump'], what: 'crouch, pump & scrub', sub: 'pump: hold going down bumps, let go going up<br>hold + A/D over a lip to scrub low · dive in air' },
  { k: ['k:LMB', '/', 'k:J'], p: ['p:X'], t: ['k:Trick'], what: 'bike trick', sub: 'air + A/D barspin · W tailwhip · S tabletop · alone x-up<br>ground and rail: manual' },
  { k: ['k:RMB', '/', 'k:K'], p: ['p:Y'], t: ['k:Spin'], what: 'spin, flip & transfer', sub: 'air + A/D tap 180 revert, hold 360+ · S backflip · W frontflip<br>rail + A/D: transfer across twin walls' },
];
/** The small print names keys; on a touch screen the same directions are the stick's. */
const touchSub = (s: string) => s.replace(/A\/D/g, '← →').replace(/\bW\b/g, '↑').replace(/\bS\b/g, '↓');
const UTILITY: [Cap, string][] = [['k:C', 'camera'], ['k:R', 'restart'], ['k:H', 'hide hud'], ['k:Tab', 'controls']];

/** The run-start strip: the eight things a new rider needs, one line. */
const STRIP_KEYS: [Cap[], string][] = [
  [['k:W'], 'pedal'], [['k:S'], 'brake'], [['k:A', 'k:D'], 'steer'], [['k:S', '+', 'k:A/D'], 'slide'],
  [['k:Space'], 'hop'], [['k:Shift'], 'pump'], [['k:LMB'], 'trick'], [['k:RMB'], 'spin / flip'], [['k:Tab'], 'controls'],
];
const STRIP_PAD: [Cap[], string][] = [
  [['t:RT'], 'pedal'], [['t:LT'], 'brake'], [['t:LS'], 'steer'], [['t:LT', '+', 't:LS'], 'slide'],
  [['p:A'], 'hop'], [['t:LB'], 'pump'], [['p:X'], 'trick'], [['p:Y'], 'spin / flip'],
];

/** Prompts that, while the strip is up, light the strip's own key instead. */
const PROMPT_CUE: Record<string, string> = { 'hold w to pedal': 'pedal', 'hold shift': 'pump' };
/** And the key they pulse on the live key legend. */
const PROMPT_KEY: Record<string, Action> = { 'hold w to pedal': 'up', 'hold shift': 'heavy' };
/** The same nudges for a rider on the touch controls. */
const PROMPT_TOUCH: Record<string, string> = { 'hold w to pedal': 'push the stick up to pedal', 'hold shift': 'hold pump down the dips' };

/** Seconds the run-start strip stays up at the least, and how long the rider must be moving. */
const KEYS_MIN = 7;

/** What a rail is for: shown under the rail chip on the first few grinds. */
const RAIL_HINT: Record<'k' | 'p' | 't', [Cap[], string][]> = {
  t: [[['k:Stick ← →'], 'carve & slide'], [['k:Hop'], 'hop'], [['k:Spin'], 'transfer']],
  k: [[['k:A', 'k:D'], 'carve & slide'], [['k:Space'], 'hop'], [['k:RMB'], 'transfer']],
  p: [[['t:LS'], 'carve & slide'], [['p:A'], 'hop'], [['p:Y'], 'transfer']],
};
/** The first jumps' air hint: the two trick buttons, and that a direction picks the trick. */
const AIR_HINT: Record<'k' | 'p', [Cap, Cap]> = { k: ['k:LMB', 'k:RMB'], p: ['p:X', 'p:Y'] };
/** Grinds the hint is shown for. */
const RAIL_HINT_GRINDS = 3;

// ------------------------------------------------------------------ trick & line indicator

/** What the rider is doing this frame, read from the sim by Game. */
export interface RideFrame {
  mode: 'ground' | 'air' | 'grind' | 'wall' | 'bail';
  airT: number;
  speed: number;
  /** In the air: the tricks in hand, already finished first, then the one being thrown. */
  chain: string[];
  /** Index in `chain` of the move being thrown right now, -1 if everything in it is finished. */
  live: number;
  manual: boolean;
  /** -1 not sliding, else the slide's charge 0..1. */
  drift: number;
  /** 0 building, 1 committed (a release pays a boost), 2 a super whip. */
  driftStage: number;
  lineOpen: boolean;
  mult: number;
  /** -1 off the rail; on it, 0 rolling, or a stone slide's charge (0..1). */
  rail: number;
  /** In a stone slide: 0 building, 1 committed (letting go snaps for a boost). */
  railStage: number;
}

type Tone = 'butter' | 'clean' | 'heavy' | 'slam' | 'sketchy' | 'boost' | 'super' | 'crown' | 'bail';
interface TrickView {
  chips: string[];
  live: number;
  /** Chips that were lost (a sketchy landing or a bail): struck through. */
  lost?: boolean;
  badge?: string;
  tone?: Tone;
  score?: string;
  mult?: number;
  /** Drift charge bar 0..1 and its stage. */
  bar?: number;
  /** A held ground state with no charge (wall ride, manual): the hairline shows, empty. */
  track?: boolean;
  stage?: number;
}

/** Callout texts the bottom indicator owns; Game keeps them out of the floating callouts. */
export const PILL_CALLOUTS = new Set([
  'BUTTER', 'BUTTER STOMP', 'SKETCHY', 'MANUAL', 'WALL RIDE', 'RAMPART CROWN', 'BAIL',
  'RAIL SNAP', 'END POP', 'WASH OFF', 'RAIL TRANSFER', 'TYRE TAP',
]);

/** Seconds a landing / boost result holds before it fades. */
const RESULT_HOLD = 1.9;

export class Hud {
  readonly root: HTMLElement;
  /** Live controller, bottom-right (shown while a pad is connected). */
  readonly inputViz: InputViz;
  /** Live keys and mouse buttons, in the same corner, for a rider on the keyboard. */
  private keyViz: KeyViz;
  /** Tab put the key legend away. */
  private keyVizOff = false;
  private run: HTMLElement;
  private clock: HTMLElement;
  private split: HTMLElement;
  private flowBar: HTMLElement;
  private line: HTMLElement;
  private lineVal: HTMLElement;
  private lineMult: HTMLElement;
  private callouts: HTMLElement;
  private prompt: HTMLElement;
  private keys: HTMLElement;
  private trick: HTMLElement;
  private pill: HTMLElement;
  private airHint: HTMLElement;
  private railHint: HTMLElement;
  private wipe: HTMLElement;
  private title: HTMLElement;
  private results: HTMLElement;
  private loading: HTMLElement;
  private modeBtns: HTMLButtonElement[] = [];
  private active: { el: HTMLElement; t: number }[] = [];
  private splitT = 0;
  private lineFade = 0;
  // run-start strip
  private keysT = -1;
  private keysPinned = false;
  private keysPad = false;
  private promptText: string | null = null;
  private cueEl: HTMLElement | null = null;
  // trick indicator
  private banked: { name: string; score: number }[] = [];
  private lastAirChain: string[] = [];
  private airMax = 0;
  private jumps = 0;
  private result: (TrickView & { t: number }) | null = null;
  private shownKey = '';
  private shownChips: string[] = [];
  private barEl: HTMLElement | null = null;
  private lastClockStr = '';
  private lastFlowPx = -1;
  private lastLineOpen = false;
  private lastLineVal = -1;
  private lastLineMult = '';
  private lastAirHint = false;
  private lastBarPct = -1;
  // the rail
  private grinds = 0;
  private railKind = '';
  /** The rail hint is on screen: the one-line nudge keeps out of its way. */
  private railUp = false;
  selected = 0;
  /** Where moment callouts sit (screen fraction), set each frame from the rider's projected position. */
  readonly anchor = { x: 0.5, y: 0.72 };
  onStart: ((m: ModeId) => void) | null = null;
  /** The results card's buttons: ride again, or back to the modes. */
  onResult: ((a: 'again' | 'modes') => void) | null = null;
  visible = true;
  /** Thumb stick and buttons, for a rider with no keys. */
  readonly touch: TouchControls;

  constructor(root: HTMLElement, private input: Input) {
    this.root = root;
    const rows = CONTROLS.map((c) => `
      <div class="cc-row">
        <span class="cc-k">${caps(c.k)}</span>
        <span class="cc-p">${caps(c.p)}</span>
        <span class="cc-t">${caps(c.t)}</span>
        <span class="cc-what">${c.what}${c.sub ? `<small class="cc-keys">${c.sub}</small><small class="cc-touch">${touchSub(c.sub)}</small>` : ''}</span>
      </div>`).join('');
    root.innerHTML = `
      <div class="hud-run">
        <div class="hud-clock"><span class="t">0:00.00</span><span class="hud-split"></span></div>
        <div class="hud-flow"><i></i><b style="left:30px"></b><b style="left:60px"></b><b style="left:90px"></b></div>
        <div class="hud-line"><span class="v">0</span><small class="m">×1</small></div>
        <div class="hud-callouts"></div>
        <div class="hud-trick"><div class="tk-pill"></div><div class="tk-hint tk-air"></div><div class="tk-hint tk-rail"></div></div>
        <div class="hud-prompt"></div>
        <div class="hud-keys"></div>
        <div class="hud-inputviz"></div>
        <div class="hud-keyviz"></div>
      </div>
      <div class="hud-wipe"></div>
      <div class="screen title">
        <div class="title-card">
          <h1><img src="${import.meta.env.BASE_URL}citadel.svg" alt="Citadel Downhill" width="520" height="224"></h1>
          <div class="modes"></div>
        </div>
        <div class="title-hint">
          <span class="th-choose"><kbd>↑ ↓</kbd> Choose</span>
          <button class="start"><kbd>Enter</kbd> Ride</button>
          <button class="help"><kbd>Tab</kbd> Controls</button>
        </div>
        <div class="guide" hidden>
          <div class="controls-card">
            <div class="cc-head"><span>Controls</span><button class="close" aria-label="Close controls">×</button></div>
            <div class="cc-row cc-legend"><span class="cc-k">Keyboard</span><span class="cc-p">Pad</span><span class="cc-t">Touch</span><span>Action</span></div>
            ${rows}
            <div class="cc-util">${UTILITY.map(([k, w]) => `<span>${cap(k)}${w}</span>`).join('')}</div>
          </div>
        </div>
      </div>
      <div class="screen results off"><div class="results"></div></div>
      <div class="loading"><img src="${import.meta.env.BASE_URL}citadel.svg" alt="Citadel Downhill"><i></i><span></span></div>`;
    const q = (s: string) => root.querySelector(s) as HTMLElement;
    this.run = q('.hud-run');
    this.clock = q('.hud-clock .t');
    this.split = q('.hud-split');
    this.flowBar = q('.hud-flow i');
    this.line = q('.hud-line');
    this.lineVal = q('.hud-line .v');
    this.lineMult = q('.hud-line .m');
    this.callouts = q('.hud-callouts');
    this.prompt = q('.hud-prompt');
    this.keys = q('.hud-keys');
    this.trick = q('.hud-trick');
    this.pill = q('.tk-pill');
    this.airHint = q('.tk-air');
    this.railHint = q('.tk-rail');
    this.wipe = q('.hud-wipe');
    this.inputViz = new InputViz(q('.hud-inputviz'));
    this.keyViz = new KeyViz(q('.hud-keyviz'));
    this.touch = new TouchControls(this.run, input);
    this.touch.onMode = () => this.touchChanged();

    this.title = q('.screen.title');
    this.results = q('.screen.results');
    this.loading = q('.loading');
    this.results.addEventListener('click', (e) => {
      const a = (e.target as Element).closest<HTMLElement>('[data-res]')?.dataset.res;
      if (a) this.onResult?.(a as 'again' | 'modes');
    });
    q('.help').onclick = q('.close').onclick = () => this.toggleGuide();
    q('.start').onclick = () => this.onStart?.(this.selectedMode);
    const modes = q('.modes');
    MODE_LABELS.forEach(([id, label], i) => {
      const b = document.createElement('button');
      const name = document.createElement('span');
      name.textContent = label;
      b.appendChild(name);
      b.onclick = () => { this.selected = i; this.refreshModes(); this.onStart?.(id); };
      // (the audio engine plays hover / click for every <button> itself)
      b.onpointerenter = () => { if (this.selected !== i) { this.selected = i; this.refreshModes(); } };
      modes.appendChild(b);
      this.modeBtns.push(b);
    });
    this.refreshModes();
    this.renderStrip(false);
    this.renderRailHint();
    this.root.classList.toggle('touch', this.touch.on);
    this.run.style.opacity = '0';
  }

  /** What the rider is holding: the touch controls, a pad, or keys. */
  private kind(): 'k' | 'p' | 't' { return this.touch.on ? 't' : this.padConnected() ? 'p' : 'k'; }

  /** The rider picked up or put down the touch controls: the glyphs and the layout follow. */
  private touchChanged() {
    this.root.classList.toggle('touch', this.touch.on);
    this.renderStrip(this.keysPad);
    this.renderRailHint();
  }

  private renderRailHint() {
    const kind = this.railKind = this.kind();
    this.railHint.innerHTML = RAIL_HINT[kind].map(([k, w]) => `${caps(k)}<span>${w}</span>`).join('<i class="tk-dot"></i>');
  }

  private refreshModes() { this.modeBtns.forEach((b, i) => b.classList.toggle('sel', i === this.selected)); }
  moveSelection(d: number) { this.selected = (this.selected + d + MODE_LABELS.length) % MODE_LABELS.length; this.refreshModes(); }
  get selectedMode(): ModeId { return MODE_LABELS[this.selected][0]; }

  setLoading(text: string | null) {
    if (text) this.loading.querySelector('span')!.textContent = text;
    this.loading.classList.toggle('ready', !text);
  }

  get guideOpen() { return !this.title.querySelector<HTMLElement>('.guide')!.hidden; }

  toggleGuide() {
    const guide = this.title.querySelector<HTMLElement>('.guide')!;
    guide.hidden = !guide.hidden;
  }

  showTitle(on: boolean) {
    if (this.guideOpen) this.toggleGuide();
    this.title.classList.toggle('off', !on);
    this.run.style.opacity = on ? '0' : '';
  }
  showResults(html: string | null) {
    this.results.classList.toggle('off', !html);
    if (html) {
      (this.results.firstElementChild as HTMLElement).innerHTML = `${html}
        <div class="res-actions"><button data-res="again"><kbd>Enter</kbd> Ride again</button><button data-res="modes"><kbd>Esc</kbd> Modes</button></div>`;
    }
  }
  toggle() { this.visible = !this.visible; this.root.classList.toggle('hidden', !this.visible); }
  flashWipe() { this.wipe.classList.remove('go'); void this.wipe.offsetWidth; this.wipe.classList.add('go'); }
  setClockVisible(v: boolean) { (this.clock.parentElement as HTMLElement).style.display = v ? '' : 'none'; }

  /**
   * The one-line nudge ("hold w to pedal"). While the controls strip is up the nudge lights its key
   * in the strip instead of stacking a second box on top of it.
   */
  setPrompt(text: string | null) {
    if (text === this.promptText) return;
    this.promptText = text;
    this.applyPrompt();
  }

  private applyPrompt() {
    const text = this.promptText;
    const stripUp = this.keys.classList.contains('show') && !this.touch.on;
    // on the keyboard the nudge also pulses its key on the live legend
    this.keyViz.cue(text ? PROMPT_KEY[text] ?? null : null);
    const cue = text && stripUp ? PROMPT_CUE[text] : undefined;
    const el = cue ? (this.keys.querySelector(`.ks[data-w="${cue}"]`) as HTMLElement | null) : null;
    if (el !== this.cueEl) { this.cueEl?.classList.remove('cue'); el?.classList.add('cue'); this.cueEl = el; }
    const show = !!text && !el && !this.railUp;
    this.prompt.classList.toggle('show', show);
    if (text && show) this.prompt.textContent = (this.touch.on && PROMPT_TOUCH[text]) || text;
  }

  // ---------------------------------------------------------------- run-start controls strip

  private renderStrip(pad: boolean) {
    this.keysPad = pad;
    const [trick, style] = AIR_HINT[pad ? 'p' : 'k'];
    this.airHint.innerHTML = this.touch.on
      ? `${cap('k:Trick')}<span>or</span>${cap('k:Spin')}<i class="tk-dot"></i><span class="tk-dir">+ a stick direction</span>`
      : `${cap(trick)}<span>trick</span><i class="tk-dot"></i>${cap(style)}<span>spin / flip</span><i class="tk-dot"></i><span class="tk-dir">+ a direction</span>`;
    const list = pad ? STRIP_PAD : STRIP_KEYS;
    this.keys.innerHTML = list.map(([k, w]) => `<span class="ks" data-w="${w}">${caps(k)}<span>${w}</span></span>`).join('');
    this.cueEl = null;
    this.applyPrompt();
  }

  private padConnected() {
    if (this.root.classList.contains('in-lab')) return this.input.padInUse;
    return this.input.padView.connected;
  }

  /** A run begins: the strip shows for at least KEYS_MIN seconds, and until the rider is moving. */
  showKeys() {
    const pad = this.padConnected();
    // on the keyboard the live key legend is up for the whole run, and says the same
    if (!pad) { this.keysT = -1; this.keys.classList.remove('show'); this.applyPrompt(); return; }
    if (pad !== this.keysPad) this.renderStrip(pad);
    this.keysT = 0;
    this.keys.classList.add('show');
    this.applyPrompt();
  }

  /** Tab / ?: pin the strip on, or put it away. */
  toggleKeys() {
    if (!this.padConnected()) { this.keyVizOff = !this.keyVizOff; return; }
    const on = this.keys.classList.contains('show');
    this.keysPinned = !on;
    this.keysT = -1;
    if (this.keysPinned) {
      const pad = this.padConnected();
      if (pad !== this.keysPad) this.renderStrip(pad);
    }
    this.keys.classList.toggle('show', this.keysPinned);
    this.applyPrompt();
  }

  /** A fresh run (start or restart): nothing carried over from the last one. */
  resetRide() {
    this.lineFade = this.splitT = 0;
    this.lastLineOpen = false;
    this.line.classList.remove('open');
    this.split.classList.remove('show');
    for (const event of this.active) event.el.remove();
    this.active.length = 0;
    this.banked.length = 0;
    this.lastAirChain = [];
    this.airMax = 0;
    this.result = null;
  }

  // ---------------------------------------------------------------- callouts

  callout(text: string, x: number, y: number, value?: number, quiet = false) {
    while (this.active.length >= 2) { const o = this.active.shift()!; o.el.remove(); }
    const el = document.createElement('div');
    el.className = 'hud-callout';
    // a quiet callout whispers: smaller and fainter than a payout
    if (quiet) { el.style.fontSize = '13px'; el.style.filter = 'opacity(0.6)'; }
    el.textContent = value ? `${text} ${value}` : text;
    el.style.left = `${Math.round(x * 100)}%`;
    el.style.top = `${Math.round(Math.max(0.72, y) * 100)}%`;
    this.callouts.appendChild(el);
    this.active.push({ el, t: 0.9 });
  }

  private showResult(v: TrickView) {
    this.result = { ...v, t: RESULT_HOLD };
  }

  onEvent(e: GameEvent) {
    if (e.type === 'zone' && e.index > 0) {
      this.split.textContent = ` ${e.name.toLowerCase()} ${fmt(e.split)}`;
      this.split.classList.add('show');
      this.splitT = 2;
    }
    if (e.type === 'lineBank') this.lineFade = 1.5;
    switch (e.type) {
      case 'trick': this.banked.push({ name: e.name, score: e.score }); break;
      case 'land': {
        const air = this.airMax;
        this.airMax = 0;
        if (air > 0.45) this.jumps++;
        const chips = this.banked.map((b) => b.name.toUpperCase());
        const score = this.banked.reduce((a, b) => a + b.score, 0);
        const g = e.grade;
        if (g === 'sketchy' && this.lastAirChain.length) {
          this.showResult({ chips: this.lastAirChain, live: -1, lost: true, badge: 'sketchy', tone: 'sketchy' });
        } else if (chips.length || g === 'butter' || g === 'sketchy' || (air > 0.9 && g !== 'clean') || air > 1.4) {
          const badge = g === 'butter' && e.stomp ? 'butter stomp' : g;
          this.showResult({ chips, live: -1, badge, tone: g, score: score > 0 ? `+${Math.round(score)}` : undefined });
        }
        this.banked.length = 0;
        this.lastAirChain = [];
        break;
      }
      case 'bail':
        this.showResult({ chips: this.lastAirChain, live: -1, lost: true, badge: 'bail', tone: 'bail' });
        this.banked.length = 0;
        this.lastAirChain = [];
        this.airMax = 0;
        break;
      case 'railSnap':
        this.showResult({ chips: [], live: -1, badge: 'rail snap', tone: 'boost', score: `+${e.gain.toFixed(1)} m/s` });
        break;
      case 'driftBoost':
        this.showResult({
          chips: [], live: -1, badge: e.tier === 'super' ? 'super whip' : 'drift boost', tone: e.tier === 'super' ? 'super' : 'boost',
          score: `+${e.gain.toFixed(1)} m/s`,
        });
        break;
      case 'callout':
        if (e.text === 'RAMPART CROWN') this.showResult({ chips: [], live: -1, badge: 'rampart crown', tone: 'crown', score: e.value ? `+${e.value}` : undefined });
        else if (e.text === 'END POP') this.showResult({ chips: [], live: -1, badge: 'end pop', tone: 'boost', score: e.value ? `+${e.value}` : undefined });
        else if (e.text === 'WASH OFF') this.showResult({ chips: [], live: -1, badge: 'wash off', tone: 'heavy' });
        else if (e.text === 'RAIL TRANSFER' || e.text === 'TYRE TAP') {
          this.showResult({ chips: [], live: -1, badge: e.text.toLowerCase(), tone: 'boost', score: e.value ? `+${e.value}` : undefined });
        }
        break;
      case 'latch': {
        this.grinds++;
        if (this.kind() !== this.railKind) this.renderRailHint();
        break;
      }
      case 'restart':
      case 'respawn':
        this.resetRide();
        break;
    }
  }

  // ---------------------------------------------------------------- per frame

  update(dt: number, s: { time: number; flow: number; lineOpen: boolean; lineTotal: number; mult: number; score: number; endless: boolean; distance: number }, ride?: RideFrame) {
    const clockStr = s.endless ? `${Math.round(s.distance)} m` : fmt(s.time);
    if (clockStr !== this.lastClockStr) { this.lastClockStr = clockStr; this.clock.textContent = clockStr; }
    const flowPx = Math.round(s.flow * 1.2);
    if (flowPx !== this.lastFlowPx) { this.lastFlowPx = flowPx; this.flowBar.style.width = `${flowPx}px`; }
    if (s.lineOpen) {
      if (!this.lastLineOpen) { this.lastLineOpen = true; this.line.classList.add('open'); }
      if (s.lineTotal !== this.lastLineVal) { this.lastLineVal = s.lineTotal; this.lineVal.textContent = String(s.lineTotal); }
      const multStr = `line ×${s.mult.toFixed(1)}`;
      if (multStr !== this.lastLineMult) { this.lastLineMult = multStr; this.lineMult.textContent = multStr; }
    } else {
      this.lineFade -= dt;
      if (this.lineFade <= 0 && this.lastLineOpen) { this.lastLineOpen = false; this.line.classList.remove('open'); }
    }
    if (this.splitT > 0) { this.splitT -= dt; if (this.splitT <= 0) this.split.classList.remove('show'); }
    for (let i = this.active.length - 1; i >= 0; i--) {
      this.active[i].t -= dt;
      if (this.active[i].t <= 0) { this.active[i].el.remove(); this.active.splice(i, 1); }
    }
    this.keyViz.update(this.input, !!ride && !this.keyVizOff && this.kind() === 'k');
    if (!ride) return;

    // run-start strip: up for KEYS_MIN s, and until the bike is rolling
    if (this.keysT >= 0 && !this.keysPinned) {
      this.keysT += dt;
      if (this.keysT >= KEYS_MIN && ride.speed > 4) { this.keysT = -1; this.keys.classList.remove('show'); this.applyPrompt(); }
    }

    // trick indicator
    const air = ride.mode === 'air';
    if (air) {
      this.airMax = Math.max(this.airMax, ride.airT);
      if (ride.chain.length) this.lastAirChain = ride.chain.slice();
    }
    if (this.result) this.result.t -= dt;
    const res = this.result && this.result.t > 0 ? this.result : null;
    let view: TrickView | null = null;
    if (air && ride.chain.length) view = { chips: ride.chain, live: ride.live, mult: ride.lineOpen ? ride.mult : undefined };
    else {
      let ground: TrickView | null = null;
      if (ride.mode === 'wall') ground = { chips: ['WALL RIDE'], live: 0, track: true };
      // a rail: RAIL rolling (RAIL MANUAL on the back wheel); thrown into a slide, RAIL SLIDE over the drift's own charge bar
      else if (ride.mode === 'grind') ground = ride.rail > 0 ? { chips: ['RAIL SLIDE'], live: 0, bar: ride.rail, stage: ride.railStage } : { chips: [ride.manual ? 'RAIL MANUAL' : 'RAIL'], live: 0, track: ride.manual };
      else if (ride.drift >= 0) ground = { chips: ['DRIFT'], live: 0, bar: ride.drift, stage: ride.driftStage };
      else if (ride.manual) ground = { chips: [this.root.classList.contains('in-lab') ? 'WHEELIE' : 'MANUAL'], live: 0, track: true };
      if (ground && ride.lineOpen) ground.mult = ride.mult;
      // a fresh result holds its moment; a slide or a wall ride started after it takes the slot
      view = res && (!ground || res.t > RESULT_HOLD - 0.7) ? res : ground;
      if (view === res && res) res.mult = ride.lineOpen ? ride.mult : undefined;
    }
    this.renderTrick(view);
    const hint = air && ride.airT > 0.15 && !view && (this.jumps < 2 || this.keysPinned);
    if (hint !== this.lastAirHint) { this.lastAirHint = hint; this.airHint.classList.toggle('show', hint); }
    const railUp = ride.mode === 'grind' && (this.grinds <= RAIL_HINT_GRINDS || this.keysPinned);
    if (railUp !== this.railUp) { this.railUp = railUp; this.railHint.classList.toggle('show', railUp); this.applyPrompt(); }
  }

  private renderTrick(v: TrickView | null) {
    if (!v || (!v.chips.length && !v.badge)) {
      if (this.shownKey !== '') { this.shownKey = ''; this.lastBarPct = -1; this.pill.classList.remove('show'); }
      return;
    }
    const key = `${v.chips.join('|')}#${v.live}#${v.lost ? 1 : 0}#${v.badge ?? ''}#${v.score ?? ''}#${v.mult?.toFixed(1) ?? ''}#${v.stage ?? ''}`;
    if (key !== this.shownKey) {
      // chips already on screen stay put; only the new ones pop in
      let same = 0;
      const wasShown = this.shownKey !== '';
      while (wasShown && same < v.chips.length && same < this.shownChips.length && v.chips[same] === this.shownChips[same]) same++;
      const parts: string[] = [];
      v.chips.forEach((c, i) => {
        if (i > 0) parts.push('<i class="tk-join">·</i>');
        const cls = ['tk-chip'];
        if (i === v.live) cls.push('live');
        if (v.lost) cls.push('lost');
        if (i >= same) cls.push('pop');
        const hasBar = (v.bar !== undefined || v.track) && i === 0;
        if (hasBar) cls.push(`s${v.stage ?? 0}`);
        const bar = hasBar ? `<b class="tk-bar s${v.stage ?? 0}"><b></b></b>` : '';
        parts.push(`<span class="${cls.join(' ')}">${c}${bar}</span>`);
      });
      if (v.badge) parts.push(`<span class="tk-badge t-${v.tone}${wasShown && this.shownKey.includes('#' + v.badge + '#') ? '' : ' pop'}">${v.badge}</span>`);
      if (v.score) parts.push(`<span class="tk-score">${v.score}</span>`);
      if (v.mult && v.mult > 1.001) parts.push(`<span class="tk-mult">line ×${v.mult.toFixed(1)}</span>`);
      this.pill.innerHTML = parts.join('');
      this.pill.classList.add('show');
      this.shownKey = key;
      this.shownChips = v.chips.slice();
      this.barEl = this.pill.querySelector('.tk-bar > b');
      this.lastBarPct = -1;
    }
    if (this.barEl && v.bar !== undefined) {
      const pct = Math.round(Math.min(1, Math.max(0, v.bar)) * 100);
      if (pct !== this.lastBarPct) { this.lastBarPct = pct; this.barEl.style.width = `${pct}%`; }
    }
  }
}

export { fmt };
