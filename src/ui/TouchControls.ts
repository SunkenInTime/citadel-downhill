// Touch controls: a floating thumb stick on the left half of the screen (W A S D as one analog
// throw) and four buttons under the right thumb (hop, pump, trick, spin), plus restart and modes
// in the top corner. Shown once a finger touches the screen (or on a touch-only device from the
// start), put away again by the first key press. Everything goes through Input, so the sim sees
// the same frame it gets from keys or a pad.
import { TOUCH, type Action } from '../config/controls';
import type { Input } from '../input/Input';

/** The right thumb's buttons, in reach order from the corner. */
const BUTTONS: { a: Action; cls: string; label: string }[] = [
  { a: 'light', cls: 'hop', label: 'hop' },
  { a: 'heavy', cls: 'pump', label: 'pump' },
  { a: 'trick', cls: 'trick', label: 'trick' },
  { a: 'style', cls: 'spin', label: 'spin' },
];

/** Css px a thumb may miss a button's edge by and still press it, and how far past it a held thumb may wander. */
const SLOP = 12, HOLD_SLOP = 26;

interface Btn { a: Action; el: HTMLElement; x: number; y: number; r: number; fingers: number }

export class TouchControls {
  readonly el: HTMLElement;
  /** Touch controls are the way this player rides (the HUD reads this for its glyphs and layout). */
  on = false;
  /** Called when `on` changes. */
  onMode: ((on: boolean) => void) | null = null;
  private live = false;
  private stick: HTMLElement;
  private knob: HTMLElement;
  private btns: Btn[] = [];
  /** Each finger on the pad: the stick's, or the button it is on now (null between buttons). */
  private fingers = new Map<number, 'stick' | Btn | null>();
  private stickId = -1;
  /** Stick centre and knob, css px. */
  private cx = 0; private cy = 0;
  private scale = 1;
  /** When a finger last touched the screen. */
  private touchedAt = -1e9;

  constructor(parent: HTMLElement, private input: Input) {
    const el = this.el = document.createElement('div');
    el.className = 'tc';
    el.innerHTML = `
      <div class="tc-pad"></div>
      <div class="tc-stick"><i class="tc-ring"><em>pedal</em><em>brake</em></i><i class="tc-knob"></i></div>
      ${BUTTONS.map((b) => `<div class="tc-btn tc-${b.cls}">${b.label}</div>`).join('')}
      <div class="tc-utils">
        <button class="tc-util" data-a="restart" aria-label="Restart"><svg viewBox="0 0 24 24"><path d="M5.5 12a6.5 6.5 0 1 0 2.2-4.9M5 4.5v3.4h3.4"/></svg></button>
        <button class="tc-util" data-a="pause" aria-label="Back to modes"><svg viewBox="0 0 24 24"><path d="M9 6.5v11M15 6.5v11"/></svg></button>
      </div>`;
    parent.appendChild(el);
    this.stick = el.querySelector('.tc-stick') as HTMLElement;
    this.knob = el.querySelector('.tc-knob') as HTMLElement;
    BUTTONS.forEach((b) => this.btns.push({ a: b.a, el: el.querySelector(`.tc-${b.cls}`) as HTMLElement, x: 0, y: 0, r: 0, fingers: 0 }));

    const pad = el.querySelector('.tc-pad') as HTMLElement;
    pad.addEventListener('pointerdown', (e) => this.down(e, pad));
    pad.addEventListener('pointermove', (e) => this.move(e));
    for (const t of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) pad.addEventListener(t, (e) => this.up(e));
    // a long press is a held button, never the browser's menu, a text selection or a magnifier
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('touchstart', (e) => { if (e.cancelable && !(e.target as Element).closest('button')) e.preventDefault(); }, { passive: false });
    for (const b of el.querySelectorAll<HTMLElement>('.tc-util')) {
      b.addEventListener('click', () => { const a = b.dataset.a as Action; input.touchAction(a, true); input.touchAction(a, false); });
    }

    // a finger on the glass brings the controls up; a key puts them away
    // (and so does a real mouse button: on a touchscreen laptop the mouse buttons are the tricks again)
    addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') { this.touchedAt = performance.now(); this.setOn(true); }
      else if (e.pointerType === 'mouse' && !(e.target as Element).closest?.('button')) this.setOn(false);
    }, { capture: true, passive: true });
    addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') this.touchedAt = performance.now(); }, { capture: true, passive: true });
    addEventListener('keydown', (e) => { if (!e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) this.setOn(false); });
    addEventListener('resize', () => this.layout());
    addEventListener('blur', () => this.letGo());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.letGo(); });
    const forced = new URLSearchParams(location.search).get('touch');
    if (forced === '1' || (forced !== '0' && matchMedia('(hover: none) and (pointer: coarse)').matches)) this.setOn(true);
    this.layout();
  }

  private setOn(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    if (!on) this.letGo();
    this.sync();
    this.onMode?.(on);
  }

  /** The controls take input only during a run; on the title and the results a tap is a tap. */
  setLive(live: boolean) {
    if (live === this.live) return;
    this.live = live;
    if (!live) this.letGo();
    this.sync();
  }

  private sync() {
    const show = this.on && this.live;
    this.el.classList.toggle('show', show);
    if (show) this.layout();
  }

  /**
   * A run is starting from a tap: take the whole screen and turn it sideways where the browser
   * lets a page do that (Android; iOS has neither, and plays in whichever way the phone is held).
   */
  immerse() {
    // (only for a run started by a finger: Enter on a hybrid laptop is not asking for the whole screen)
    if (!this.on || document.fullscreenElement || performance.now() - this.touchedAt > 1500) return;
    const root = document.documentElement;
    if (!root.requestFullscreen) return;
    root.requestFullscreen({ navigationUI: 'hide' })
      .then(() => (screen.orientation as unknown as { lock?: (o: string) => Promise<void> }).lock?.('landscape'))
      .catch(() => {});
  }

  private layout() {
    // sized for a phone held sideways (390 css px tall), a little larger on a tablet
    this.scale = Math.min(1.3, Math.max(0.82, Math.min(innerWidth, innerHeight) / 390));
    (this.el.parentElement ?? this.el).style.setProperty('--tc-u', `${this.scale}`);
    for (const b of this.btns) {
      const r = b.el.getBoundingClientRect();
      b.x = r.left + r.width / 2; b.y = r.top + r.height / 2; b.r = r.width / 2;
    }
  }

  private letGo() {
    for (const b of this.btns) { b.fingers = 0; b.el.classList.remove('on'); }
    this.fingers.clear();
    this.stickId = -1;
    this.stick.classList.remove('on');
    this.stick.style.transform = this.knob.style.transform = '';
    this.input.releaseTouch();
  }

  /** The button under a point; a finger already on `cur` keeps it until it is well clear. */
  private hit(x: number, y: number, cur: Btn | null): Btn | null {
    let best: Btn | null = null, bestD = Infinity;
    for (const b of this.btns) {
      const d = Math.hypot(x - b.x, y - b.y) - b.r;
      if (d < bestD) { bestD = d; best = b; }
    }
    // held: it stays down across the gap, and hands over only once the thumb is on another button
    if (cur && (best === cur || bestD >= 0) && Math.hypot(x - cur.x, y - cur.y) - cur.r < HOLD_SLOP) return cur;
    return bestD < SLOP ? best : null;
  }

  private setBtn(id: number, next: Btn | null) {
    const cur = this.fingers.get(id);
    if (cur === next || cur === 'stick') return;
    if (cur && --cur.fingers === 0) { cur.el.classList.remove('on'); this.input.touchAction(cur.a, false); }
    if (next && next.fingers++ === 0) {
      next.el.classList.add('on');
      this.input.touchAction(next.a, true);
      try { navigator.vibrate?.(TOUCH.buzz); } catch { /* no motor */ }
    }
    this.fingers.set(id, next);
  }

  private down(e: PointerEvent, pad: HTMLElement) {
    if (!this.live || !this.on || e.pointerType === 'mouse') return;
    e.preventDefault();
    try { pad.setPointerCapture(e.pointerId); } catch { /* the finger already lifted */ }
    // a button wherever it sits (held upright, Pump reaches past the middle of a narrow phone);
    // anywhere else on the left half is the stick
    const b = this.hit(e.clientX, e.clientY, null);
    if (!b && e.clientX < innerWidth / 2) {
      if (this.stickId >= 0) return;
      this.stickId = e.pointerId;
      this.fingers.set(e.pointerId, 'stick');
      // the stick is centred exactly where the thumb landed: at rest until the thumb moves
      this.cx = e.clientX; this.cy = e.clientY;
      this.stick.classList.add('on');
      this.stickTo(e.clientX, e.clientY);
    } else {
      this.fingers.set(e.pointerId, null);
      this.setBtn(e.pointerId, b);
    }
  }

  private move(e: PointerEvent) {
    const f = this.fingers.get(e.pointerId);
    if (f === undefined) return;
    if (f === 'stick') this.stickTo(e.clientX, e.clientY);
    // a thumb rolls from one button onto the next without lifting
    else this.setBtn(e.pointerId, this.hit(e.clientX, e.clientY, f));
  }

  private up(e: PointerEvent) {
    const f = this.fingers.get(e.pointerId);
    if (f === undefined) return;
    if (f === 'stick') {
      this.stickId = -1;
      this.stick.classList.remove('on');
      this.stick.style.transform = this.knob.style.transform = '';
      this.input.touchStick(0, 0, false);
    } else this.setBtn(e.pointerId, null);
    this.fingers.delete(e.pointerId);
  }

  private stickTo(x: number, y: number) {
    const R = TOUCH.radius * this.scale;
    let dx = x - this.cx, dy = y - this.cy;
    const d = Math.hypot(dx, dy);
    if (d > R) {
      // past the rim the stick follows the thumb, so a long drag never runs out of throw
      this.cx += dx * (1 - R / d); this.cy += dy * (1 - R / d);
      dx *= R / d; dy *= R / d;
    }
    const home = this.stick.offsetParent as HTMLElement | null;
    const hx = this.stick.offsetLeft + this.stick.offsetWidth / 2, hy = this.stick.offsetTop + this.stick.offsetHeight / 2;
    const ox = home ? home.getBoundingClientRect().left : 0, oy = home ? home.getBoundingClientRect().top : 0;
    this.stick.style.transform = `translate(${(this.cx - ox - hx).toFixed(1)}px,${(this.cy - oy - hy).toFixed(1)}px)`;
    this.knob.style.transform = `translate(${dx.toFixed(1)}px,${dy.toFixed(1)}px)`;
    this.input.touchStick(dx / R, dy / R, true);
  }
}
