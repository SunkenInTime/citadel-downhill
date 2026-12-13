// Live controller visualizer, bottom-right above the score. The artwork is Xelu's CC0 Xbox Series X
// diagram (see xboxSeriesDiagram.ts), split per control: buttons light up while held, the sticks'
// artwork travels with their axes over a faint copy left at rest, and the triggers fill from the
// bottom with their pressure. Shown while a gamepad is connected (or with `?debug=1&t.padViz=1`).
// The SVG is built once; each frame only rewrites what moved.
import type { PadButton, PadView } from '../input/Input';
import { PAD } from '../config/controls';
import { tweak } from '../debug/tweak';
import { XBOX_PARTS, XBOX_REGIONS, XBOX_REGION_BOX, XBOX_VIEWBOX, type XPart } from './xboxSeriesDiagram';

/** On-screen width (css px). The drawing is 684 units wide, so ~0.27 px per unit. */
const WIDTH = 184;
/** The source strokes (1–3 units) would land under a pixel at this size: thicken them, same proportions. */
const STROKE_SCALE = 1.6;
/** How far a stick's artwork travels at full throw (drawing units; the cap is ~42 across). */
const STICK_TRAVEL = 16;
/** Only rewrite a stick's transform when it moved more than this (drawing units). */
const EPS = 0.15;

type PartName = keyof typeof XBOX_PARTS;

/** A part's paths. `ring`: its first stroke is a closed outline that fills when the button is held. */
const paths = (p: XPart, ring = false) =>
  p.s.map(([[w, cap, join], d], i) =>
    `<path class="iv-s${ring && i === 0 ? ' iv-ring' : ''}" d="${d}" stroke-width="${+(w * STROKE_SCALE).toFixed(2)}" stroke-linecap="${cap}" stroke-linejoin="${join}"/>`,
  ).join('') + (p.f ? `<path class="iv-f" d="${p.f}"/>` : '');

/** Which part lights for each digital button. */
const BUTTON_PART: Partial<Record<PadButton, PartName>> = {
  a: 'a', b: 'b', x: 'x', y: 'y', view: 'view', menu: 'menu', guide: 'guide', share: 'share',
  up: 'dUp', down: 'dDown', left: 'dLeft', right: 'dRight', lb: 'lb', rb: 'rb', l3: 'ls', r3: 'rs',
};
const BUTTONS = Object.keys(BUTTON_PART) as PadButton[];
/** Buttons whose outline fills when held (the rest light their strokes, or their artwork for the guide). */
const RINGED: readonly PartName[] = ['a', 'b', 'x', 'y', 'view', 'menu', 'share', 'dUp', 'dDown', 'dLeft', 'dRight'];

const btn = (n: PartName) => `<g class="iv-btn iv-${n}" data-p="${n}">${paths(XBOX_PARTS[n], RINGED.includes(n))}</g>`;
const bumper = (n: 'lb' | 'rb') =>
  `<g class="iv-bump iv-${n}" data-p="${n}"><path class="iv-band" d="${XBOX_REGIONS[n]}"/>${paths(XBOX_PARTS[n])}</g>`;
const trigger = (n: 'lt' | 'rt') => {
  const [x, y, w, h] = XBOX_REGION_BOX[n];
  return `<g class="iv-trig iv-${n}" data-p="${n}">
    <g clip-path="url(#ivx-clip-${n})"><rect class="iv-tfill" x="${x}" y="${y}" width="${w}" height="${h}"/></g>
    ${paths(XBOX_PARTS[n])}</g>`;
};
const stick = (n: 'ls' | 'rs') =>
  `<g class="iv-stick iv-${n}" data-p="${n}"><g class="iv-ghost">${paths(XBOX_PARTS[n])}</g><g class="iv-move">${paths(XBOX_PARTS[n])}</g></g>`;

const [vx, vy, vw, vh] = XBOX_VIEWBOX;
const SVG = `
<svg class="iv-pad" viewBox="${vx} ${vy} ${vw} ${vh}" width="${WIDTH}" height="${Math.round((WIDTH * vh) / vw)}" aria-hidden="true">
  <defs>
    <clipPath id="ivx-clip-lt"><path d="${XBOX_REGIONS.lt}"/></clipPath>
    <clipPath id="ivx-clip-rt"><path d="${XBOX_REGIONS.rt}"/></clipPath>
  </defs>
  <g class="iv-body">${paths(XBOX_PARTS.body)}${paths(XBOX_PARTS.dpadRing)}</g>
  ${trigger('lt')}${trigger('rt')}
  ${bumper('lb')}${bumper('rb')}
  ${btn('guide')}${btn('view')}${btn('menu')}${btn('share')}
  ${btn('dUp')}${btn('dDown')}${btn('dLeft')}${btn('dRight')}
  ${btn('a')}${btn('b')}${btn('x')}${btn('y')}
  ${stick('ls')}${stick('rs')}
</svg>`;

class StickView {
  private move: Element;
  private g: Element;
  private px = 0;
  private py = 0;
  private live = false;

  constructor(g: Element) {
    this.g = g;
    this.move = g.querySelector('.iv-move')!;
  }

  set(x: number, y: number) {
    // a square-gated stick reaches its corners past 1: keep the throw round
    const m = Math.hypot(x, y);
    if (m > 1) { x /= m; y /= m; }
    const tx = x * STICK_TRAVEL, ty = y * STICK_TRAVEL;
    const home = tx === 0 && ty === 0 && (this.px !== 0 || this.py !== 0);
    if (home || Math.abs(tx - this.px) > EPS || Math.abs(ty - this.py) > EPS) {
      this.px = tx; this.py = ty;
      this.move.setAttribute('transform', `translate(${tx.toFixed(1)} ${ty.toFixed(1)})`);
    }
    // past the deadzone the stick is doing something: its artwork brightens and the rest copy shows
    const live = m > PAD.deadzone;
    if (live !== this.live) { this.live = live; this.g.classList.toggle('live', live); }
  }
}

class TriggerView {
  private fill: SVGRectElement;
  private g: Element;
  private v = 0;
  private live = false;

  constructor(g: Element) {
    this.g = g;
    this.fill = g.querySelector('.iv-tfill')!;
  }

  set(v: number) {
    if (Math.abs(v - this.v) > 0.01 || (v === 0 && this.v !== 0) || (v === 1 && this.v !== 1)) {
      this.v = v;
      this.fill.style.transform = `scaleY(${v.toFixed(3)})`;
    }
    const live = v > PAD.triggerDeadzone;
    if (live !== this.live) { this.live = live; this.g.classList.toggle('live', live); }
  }
}

export class InputViz {
  readonly root: HTMLElement;
  private ls: StickView;
  private rs: StickView;
  private lt: TriggerView;
  private rt: TriggerView;
  private parts = new Map<PadButton, Element>();
  private was = new Map<PadButton, boolean>();
  private shown = false;
  /** `?debug=1&t.padViz=1`: always shown, for captures without a pad. */
  private readonly force = tweak('padViz', 0) > 0;

  constructor(root: HTMLElement) {
    this.root = root;
    root.innerHTML = SVG;
    const part = (n: PartName) => root.querySelector(`[data-p="${n}"]`)!;
    this.ls = new StickView(part('ls'));
    this.rs = new StickView(part('rs'));
    this.lt = new TriggerView(part('lt'));
    this.rt = new TriggerView(part('rt'));
    for (const b of BUTTONS) { this.parts.set(b, part(BUTTON_PART[b]!)); this.was.set(b, false); }
  }

  /** Once per rendered frame. */
  update(p: PadView, active = true) {
    const show = (active && p.connected) || this.force;
    if (show !== this.shown) { this.shown = show; this.root.classList.toggle('show', show); }
    if (!show) return;
    this.ls.set(p.lx, p.ly);
    this.rs.set(p.rx, p.ry);
    this.lt.set(p.lt);
    this.rt.set(p.rt);
    for (const b of BUTTONS) {
      const on = p.btn[b];
      if (on !== this.was.get(b)) { this.was.set(b, on); this.parts.get(b)!.classList.toggle('on', on); }
    }
  }
}
