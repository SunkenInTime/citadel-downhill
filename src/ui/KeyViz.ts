// Live keyboard + mouse legend, bottom-right above the score: the pad visualizer's counterpart for
// a rider on keys. Every control that rides the bike is drawn where the hand finds it (Shift, the
// W A S D cluster, Space, the two mouse buttons) with what it does under it, and lights the pad
// visualizer's gold while held. It stays up for the whole run; Tab puts it away and brings it back.
import type { Action } from '../config/controls';
import type { Input } from '../input/Input';

const key = (a: Action, label: string, cls = '') => `<kbd class="kv-k${cls ? ' ' + cls : ''}" data-a="${a}">${label}</kbd>`;

export class KeyViz {
  private keys: { el: HTMLElement; a: Action; on: boolean }[] = [];
  private shown = false;
  private cued: HTMLElement | null = null;

  constructor(private el: HTMLElement) {
    el.innerHTML = `
      <div class="kv-g">${key('heavy', 'Shift', 'kv-shift')}<span>pump</span></div>
      <div class="kv-g">
        <span>pedal</span>
        ${key('up', 'W')}
        <div class="kv-row">${key('left', 'A')}${key('down', 'S')}${key('right', 'D')}</div>
        <span>steer · <i>S</i> brake<b class="kv-lab"> / reverse</b></span>
      </div>
      <div class="kv-g">${key('light', 'Space', 'kv-space')}<span>hop</span></div>
      <div class="kv-g"><div class="kv-row kv-mouse">${key('trick', 'L')}${key('style', 'R')}</div>
        <div class="kv-row kv-lab">${key('trick', 'J')}${key('style', 'K')}</div><span>trick · spin</span></div>`;
    for (const k of el.querySelectorAll<HTMLElement>('.kv-k')) this.keys.push({ el: k, a: k.dataset.a as Action, on: false });
  }

  /** Per frame: show or hide, and light whatever is held (only rewrites a key that changed). */
  update(input: Input, show: boolean) {
    if (show !== this.shown) { this.shown = show; this.el.classList.toggle('show', show); }
    if (!show) return;
    for (const k of this.keys) {
      const on = input.held(k.a);
      if (on !== k.on) { k.on = on; k.el.classList.toggle('on', on); }
    }
  }

  /** A nudge ("hold w to pedal") pulses its own key; null clears it. */
  cue(a: Action | null) {
    const el = a ? this.keys.find((k) => k.a === a)?.el ?? null : null;
    if (el === this.cued) return;
    this.cued?.classList.remove('cue');
    el?.classList.add('cue');
    this.cued = el;
  }
}
