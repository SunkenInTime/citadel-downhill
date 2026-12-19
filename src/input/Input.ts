// Keyboard + mouse buttons + gamepad + touch -> one InputFrame per sim tick (edge flags latched until consumed).
import { KEYS, MOUSE, PAD, TOUCH, type Action } from '../config/controls';
import { emptyInput, type InputFrame } from '../sim/RiderState';

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Stick axis with the deadzone cut out and rescaled, so the whole throw is usable. */
const axis = (v: number) => {
  const a = Math.abs(v);
  return a <= PAD.deadzone ? 0 : Math.sign(v) * Math.min(1, (a - PAD.deadzone) / (1 - PAD.deadzone));
};
const trigger = (v: number | undefined) => {
  const t = v ?? 0;
  return t <= PAD.triggerDeadzone ? 0 : clamp01((t - PAD.triggerDeadzone) / (1 - PAD.triggerDeadzone));
};

/** A trigger's travel 0..1; some pads report digital triggers, pressed with no travel, which read as fully in. */
const travel = (b: GamepadButton | undefined) => (b ? Math.max(clamp01(b.value), b.pressed ? 1 : 0) : 0);

/** Standard-mapping button indices the visualizer draws (17, share, only on pads that report it). */
const STD = {
  a: 0, b: 1, x: 2, y: 3, lb: 4, rb: 5, view: 8, menu: 9, l3: 10, r3: 11,
  up: 12, down: 13, left: 14, right: 15, guide: 16, share: 17,
} as const;
/** Every digital button the visualizer draws (all of STD). */
export type PadButton = keyof typeof STD;
export type InputSource = 'keyboard' | 'mouse' | 'touch' | 'gamepad';
const BUTTONS = Object.keys(STD) as PadButton[];
const STICK_AXES = [...PAD.steerAxes, ...PAD.weightAxes];
const PAD_POLL_ACTIONS: readonly Action[] = ['light', 'trick', 'style', 'heavy', 'restart', 'backToGate', 'camera', 'hud', 'pause'];
const MENU_DIRS = [
  ['up', 'menu:up'],
  ['down', 'menu:down'],
  ['left', 'menu:left'],
  ['right', 'menu:right'],
] as const;

/** The pad as it is right now, raw (before deadzones): what the HUD's input visualizer draws. */
export interface PadView {
  connected: boolean;
  /** Sticks, -1..1 (y down, as the Gamepad API reports it). */
  lx: number; ly: number; rx: number; ry: number;
  /** Analog triggers, 0..1. */
  lt: number; rt: number;
  /** Digital buttons, held right now. */
  btn: Record<PadButton, boolean>;
}

/**
 * A click that belongs to the page, not the ride: anything a player can press or type into, and
 * any full-screen card (title, results) that is up.
 */
const UI_TARGET = 'button, a, input, select, textarea, label, .screen:not(.off)';
/** 0 below `from`, 1 at `full`. */
const ramp = (v: number, from: number, full: number) => clamp01((v - from) / (full - from));

const onUi = (t: EventTarget | null) => t instanceof Element && !!t.closest(UI_TARGET);

export class Input {
  private down = new Set<string>();
  /** Mouse buttons held as game inputs (only ever pressed while `gameplayMouse` was on). */
  private mouseDown = new Set<Action>();
  private mouseLive = false;
  /** On-screen buttons held (ui/TouchControls). */
  private touchDown = new Set<Action>();
  /** The on-screen stick: its throw -1..1 (y down, as a pad reports it), and whether a thumb is on it. */
  private stickX = 0;
  private stickY = 0;
  private stickOn = false;
  /** When a finger last touched the screen: the mouse events a browser makes up after a tap are not the mouse. */
  private touchAt = -1e9;
  private pressed = new Set<Action>();
  private released = new Set<Action>();
  private actionsByCode = new Map<string, Action[]>();
  private padPrev = new Map<string, boolean>();
  private padAnalog = 0;
  private activePad: Gamepad | null = null;
  /** Keep an idle controller from changing prompts for a rider using keys. */
  private lastSource?: InputSource;
  get padInUse() { return this.padView.connected && (!this.lastSource || this.lastSource === 'gamepad'); }
  /** Right stick (the rider's weight): when it was last pulled down, and a flick-hop waiting to be let go. */
  private weightDownAt = -1e9;
  private flickHeld = false;
  /** Scripted override for verification drives. */
  scripted: Partial<Record<Action, boolean>> | null = null;
  scriptedSteer = 0;
  anyInput = false;
  onAction: ((a: Action, source: InputSource) => void) | null = null;
  /** Filled by readPad(); one object, rewritten in place every frame. */
  readonly padView: PadView = {
    connected: false, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0,
    btn: Object.fromEntries(BUTTONS.map((k) => [k, false])) as Record<PadButton, boolean>,
  };

  constructor() {
    for (const [a, codes] of Object.entries(KEYS)) {
      for (const c of codes) {
        const arr = this.actionsByCode.get(c) ?? [];
        arr.push(a as Action);
        this.actionsByCode.set(c, arr);
      }
    }
    addEventListener('keydown', (e) => {
      if (e.code !== 'Escape' && e.target instanceof Element && e.target.closest('.lab input, .lab select, .lab button')) return;
      const acts = this.actionsByCode.get(e.code);
      if (acts && (e.code === 'Space' || e.code.startsWith('Arrow') || e.code === 'Backspace')) e.preventDefault();
      if (e.repeat) return;
      this.lastSource = 'keyboard';
      this.down.add(e.code);
      this.anyInput = true;
      if (acts) for (const a of acts) { this.pressed.add(a); this.onAction?.(a, 'keyboard'); }
    });
    addEventListener('keyup', (e) => {
      this.down.delete(e.code);
      const acts = this.actionsByCode.get(e.code);
      if (acts) for (const a of acts) this.released.add(a);
    });
    // The mouse buttons are the right hand's trick buttons: no pointer lock, the cursor stays free.
    // They only count during a run and never over a card or a button, so clicking a mode on the
    // title (or anything on the results) never throws a trick on the first tick of the run.
    addEventListener('mousedown', (e) => {
      const a = MOUSE[e.button];
      if (!a || !this.mouseLive || onUi(e.target) || performance.now() - this.touchAt < 500) return;
      e.preventDefault();
      if (this.mouseDown.has(a)) return;
      this.lastSource = 'mouse';
      this.mouseDown.add(a);
      this.anyInput = true;
      this.pressed.add(a);
      this.onAction?.(a, 'mouse');
    });
    addEventListener('mouseup', (e) => {
      const a = MOUSE[e.button];
      if (a && this.mouseDown.delete(a)) this.released.add(a);
    });
    // the right button is the spin: during a run it never opens the browser's context menu
    addEventListener('contextmenu', (e) => { if (this.mouseLive && !onUi(e.target)) e.preventDefault(); });
    addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') this.touchAt = performance.now(); }, { capture: true, passive: true });
    addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') this.touchAt = performance.now(); }, { capture: true, passive: true });
    addEventListener('blur', () => { this.down.clear(); this.releaseMouse(); this.releaseTouch(); });
  }

  /** An on-screen button went down or came up: the same edges a key makes. */
  touchAction(a: Action, down: boolean) {
    if (down) {
      if (this.touchDown.has(a)) return;
      this.lastSource = 'touch';
      this.touchDown.add(a);
      this.anyInput = true;
      this.pressed.add(a);
      this.onAction?.(a, 'touch');
    } else if (this.touchDown.delete(a)) this.released.add(a);
  }

  /** The on-screen stick's throw, -1..1 on each axis inside the unit circle (y down); `on` false is the thumb lifted. */
  touchStick(x: number, y: number, on: boolean) {
    this.stickX = on ? x : 0;
    this.stickY = on ? y : 0;
    this.stickOn = on;
    if (on) { this.anyInput = true; this.lastSource = 'touch'; }
  }

  /** Let go of everything the touch controls hold (they were hidden, or the page lost focus). */
  releaseTouch() {
    for (const a of this.touchDown) this.released.add(a);
    this.touchDown.clear();
    this.stickX = this.stickY = 0;
    this.stickOn = false;
  }

  /** Mouse buttons drive the ride only while this is on (Game: during a run). Turning it off lets go of any held. */
  set gameplayMouse(on: boolean) {
    if (on === this.mouseLive) return;
    this.mouseLive = on;
    if (!on) this.releaseMouse();
  }
  get gameplayMouse() { return this.mouseLive; }

  private releaseMouse() {
    for (const a of this.mouseDown) this.released.add(a);
    this.mouseDown.clear();
  }

  held(a: Action): boolean {
    if (this.scripted && this.scripted[a] !== undefined) return !!this.scripted[a];
    for (const c of KEYS[a]) if (this.down.has(c)) return true;
    if (this.mouseDown.has(a) || this.touchDown.has(a)) return true;
    return this.padHeld(a);
  }

  private pad(): Gamepad | null {
    return this.activePad;
  }

  private padHeld(a: Action): boolean {
    const p = this.activePad;
    if (!p) return false;
    if (a === 'light' && this.flickHeld) return true;
    const ids = (PAD as unknown as Record<string, readonly number[] | number | undefined>)[a];
    if (Array.isArray(ids)) return ids.some((i) => p.buttons[i]?.pressed);
    return false;
  }

  /** Poll gamepad edges (call once per rendered frame). */
  pollPad(browsing = false) {
    let p: Gamepad | null = null;
    const pads = navigator.getGamepads ? navigator.getGamepads() : null;
    if (pads) {
      for (let i = 0; i < pads.length; i++) {
        const cand = pads[i];
        if (cand && cand.connected) { p = cand; break; }
      }
    }
    this.activePad = p;
    this.padView.connected = !!p;
    if (!p) { this.padAnalog = 0; return; }
    // One bit per trigger, then one per stick axis. A held pedal cannot
    // reclaim keyboard hints or mask a new steering input.
    let analog = trigger(p.buttons[PAD.pedalButton]?.value) > 0 ? 1 : 0;
    if (trigger(p.buttons[PAD.brakeButton]?.value) > 0) analog |= 2;
    for (const i of STICK_AXES) if (axis(p.axes[i] ?? 0) !== 0) analog |= 4 << i;
    if (analog & ~this.padAnalog) this.lastSource = 'gamepad';
    this.padAnalog = analog;
    // Weight stick: pulled down is the crouch (see frame()); flicked up out of it is the hop, a
    // press now and its release on the next poll, so a long pull pops higher than a quick down-up.
    const wy = p.axes[PAD.weightAxes[1]] ?? 0;
    const now = performance.now();
    // (the edge loop below turns `flickHeld` into the press and the release)
    if (this.flickHeld) this.flickHeld = false;
    else if (wy > PAD.weightDown) this.weightDownAt = now;
    else if (wy < -PAD.weightUp && now - this.weightDownAt < PAD.flickWindow) {
      this.weightDownAt = -1e9;
      this.flickHeld = true;
    }
    for (let ai = 0; ai < PAD_POLL_ACTIONS.length; ai++) {
      const a = PAD_POLL_ACTIONS[ai];
      const nowHeld = this.padHeld(a);
      const was = this.padPrev.get(a) ?? false;
      if (browsing && (a === 'backToGate' || a === 'hud')) {
        this.padPrev.set(a, nowHeld);
        continue;
      }
      if (nowHeld && !was) {
        this.lastSource = 'gamepad';
        this.pressed.add(a); this.anyInput = true; this.onAction?.(a, 'gamepad');
      }
      if (!nowHeld && was) this.released.add(a);
      this.padPrev.set(a, nowHeld);
    }
    // menus: d-pad or the left stick (never a held input in a run: the triggers are the bike)
    const sx = p.axes[PAD.steerAxes[0]] ?? 0, sy = p.axes[PAD.steerAxes[1]] ?? 0;
    const menuUp = !!p.buttons[PAD.menuUp]?.pressed || sy < -0.6;
    const menuDown = !!p.buttons[PAD.menuDown]?.pressed || sy > 0.6;
    const menuLeft = !!p.buttons[STD.left]?.pressed || sx < -0.6;
    const menuRight = !!p.buttons[STD.right]?.pressed || sx > 0.6;
    for (let mi = 0; mi < MENU_DIRS.length; mi++) {
      const [a, key] = MENU_DIRS[mi];
      const active = mi === 0 ? menuUp : mi === 1 ? menuDown : mi === 2 ? menuLeft : menuRight;
      const was = this.padPrev.get(key) ?? false;
      if (active && !was && (browsing || mi < 2)) {
        this.lastSource = 'gamepad';
        this.onAction?.(a, 'gamepad');
      }
      this.padPrev.set(key, active);
    }
  }

  /** Snapshot the first connected pad into `padView` (raw values, no allocation). */
  readPad(): PadView {
    const v = this.padView, p = this.pad();
    v.connected = !!p;
    if (!p) {
      v.lx = v.ly = v.rx = v.ry = v.lt = v.rt = 0;
      for (const k of BUTTONS) v.btn[k] = false;
      return v;
    }
    const ax = p.axes, bt = p.buttons;
    v.lx = ax[PAD.steerAxes[0]] ?? 0; v.ly = ax[PAD.steerAxes[1]] ?? 0;
    v.rx = ax[PAD.weightAxes[0]] ?? 0; v.ry = ax[PAD.weightAxes[1]] ?? 0;
    v.lt = travel(bt[PAD.brakeButton]); v.rt = travel(bt[PAD.pedalButton]);
    for (const k of BUTTONS) v.btn[k] = !!bt[STD[k]]?.pressed;
    return v;
  }

  consumePressed(a: Action) {
    const v = this.pressed.has(a);
    this.pressed.delete(a);
    return v;
  }

  /** Build the frame for one sim tick; edges are consumed by the first tick that sees them. */
  frame(out: InputFrame = emptyInput()): InputFrame {
    const p = this.pad();
    let steer = (this.held('right') ? 1 : 0) - (this.held('left') ? 1 : 0);
    let up = this.held('up') ? 1 : 0, down = this.held('down') ? 1 : 0;
    let heavy = this.held('heavy') ? 1 : 0;
    // in the air the same two keys lean the bike: W nose down, S nose up
    let pitch = down - up;
    let bikeX = 0;
    if (p) {
      const sx = axis(p.axes[PAD.steerAxes[0]] ?? 0), sy = axis(p.axes[PAD.steerAxes[1]] ?? 0);
      if (sx !== 0) steer = Math.sign(sx) * Math.pow(Math.abs(sx), PAD.steerCurve);
      if (sy !== 0) pitch = sy; // stick back = nose up
      up = Math.max(up, trigger(p.buttons[PAD.pedalButton]?.value));
      down = Math.max(down, trigger(p.buttons[PAD.brakeButton]?.value));
      // weight stick pulled down, or still on its way up into a flick: the crouch
      const wy = p.axes[PAD.weightAxes[1]] ?? 0;
      if (wy > PAD.weightDown || this.flickHeld || performance.now() - this.weightDownAt < PAD.flickWindow * 0.6) heavy = 1;
      // and thrown sideways it is the bike under the rider (the air whip). A pull or a flick is
      // never a whip: X only counts while it is the stick's main direction.
      const wx = axis(p.axes[PAD.weightAxes[0]] ?? 0);
      bikeX = Math.abs(wx) > Math.abs(axis(wy)) * PAD.whipDominance ? Math.sign(wx) * Math.pow(Math.abs(wx), PAD.steerCurve) : 0;
    }
    if (this.stickOn) {
      // the thumb stick is W A S D as one analog throw: sideways steers, up pedals, down brakes,
      // and in the air its up / down leans the bike and picks the trick's direction
      const m = Math.hypot(this.stickX, this.stickY);
      const k = m <= TOUCH.deadzone ? 0 : Math.min(1, (m - TOUCH.deadzone) / (1 - TOUCH.deadzone)) / m;
      const tx = this.stickX * k, ty = this.stickY * k;
      if (tx !== 0) steer = Math.sign(tx) * Math.pow(Math.min(1, Math.abs(tx) / TOUCH.steerFull), TOUCH.steerCurve);
      up = Math.max(up, ramp(-ty, TOUCH.pedalFrom, TOUCH.pedalFull));
      down = Math.max(down, ramp(ty, TOUCH.pedalFrom, TOUCH.pedalFull));
      if (ty !== 0) pitch = Math.sign(ty) * ramp(Math.abs(ty), 0, TOUCH.pedalFull);
    }
    if (this.scripted) steer += this.scriptedSteer;
    out.steer = Math.max(-1, Math.min(1, steer));
    out.up = up; out.down = down; out.heavy = heavy;
    out.pitch = Math.max(-1, Math.min(1, pitch));
    out.bikeX = Math.max(-1, Math.min(1, bikeX));
    out.light = this.held('light');
    // a tap that went down and came up between two ticks (a slow frame) still counts as held for one:
    // the rotations and the held tricks read the button, not its edge
    out.trick = this.held('trick') || this.pressed.has('trick');
    out.style = this.held('style') || this.pressed.has('style');
    out.lightPressed = this.pressed.has('light');
    out.lightReleased = this.released.has('light');
    out.trickPressed = this.pressed.has('trick');
    out.stylePressed = this.pressed.has('style');
    this.pressed.delete('light'); this.pressed.delete('trick'); this.pressed.delete('style');
    this.released.delete('light'); this.released.delete('trick'); this.released.delete('style');
    return out;
  }

  /** A menu selection must not preload a hop on the first physics tick. */
  clearEdges() {
    this.pressed.clear();
    this.released.clear();
  }

  /** Synthesise an edge (verification scripts). */
  press(a: Action) { this.pressed.add(a); this.anyInput = true; }
  release(a: Action) { this.released.add(a); }
}
