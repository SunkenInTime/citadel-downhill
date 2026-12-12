import './park.css';
import { runLength, stations } from '../world/course/park';
import type { RiderState } from '../sim/RiderState';

const number = (i: number) => String(i + 1).padStart(2, '0');
const groups = ['Terrain', 'Stonework', 'Contraptions'];

export class ParkMenu {
  index = 0;
  private menu = document.createElement('div');
  private bar = document.createElement('div');
  private buttons: HTMLButtonElement[] = [];
  private label = document.createElement('button');
  private hint = document.createElement('div');
  private message = document.createElement('strong');
  private result = document.createElement('p');
  private progress = document.createElement('div');
  private until = 0;
  private air = 0;
  private best = new Map<number, number>();

  constructor(root: HTMLElement, ride: () => void, leave: () => void, browse: () => void) {
    this.menu.className = 'park-menu';
    this.bar.className = 'park-bar';
    this.hide();
    root.append(this.menu, this.bar);
    this.menu.innerHTML = `<section>
      <header><h2>Playground</h2><button>× &nbsp; Modes</button></header>
      <div class="park-list"></div>
      <footer><span></span><button>Ride &nbsp; ↵</button></footer>
    </section>`;
    this.menu.querySelector('header button')!.addEventListener('click', leave);
    this.menu.querySelector('footer button')!.addEventListener('click', ride);
    this.menu.querySelector('header')!.after(this.result);
    addEventListener('resize', () => {
      if (!this.menu.hidden) this.buttons[this.index].scrollIntoView({ block: 'nearest' });
    });
    for (const [g, name] of groups.entries()) {
      const col = document.createElement('div');
      col.innerHTML = '<h3>' + name + '</h3>';
      this.menu.querySelector('.park-list')!.append(col);
      for (let i = g * 10; i < (g + 1) * 10; i++) {
        const b = document.createElement('button');
        b.innerHTML = '<small>' + number(i) + '</small>' + stations[i].name;
        b.title = stations[i].hint;
        b.onclick = () => { this.select(i); ride(); };
        col.append(b);
        this.buttons.push(b);
      }
    }
    this.label.onclick = browse;
    this.label.title = 'All stations · Esc';
    const arrow = (delta: number, title: string, text: string) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.onclick = () => { this.move(delta); ride(); };
      return b;
    };
    const nav = document.createElement('nav');
    nav.append(arrow(-1, 'Previous station [', '‹'), this.label, arrow(1, 'Next station ]', '›'));
    this.bar.append(nav, this.hint, this.progress, this.message);
  }

  hide() { this.menu.hidden = this.bar.hidden = true; }

  open(summary?: RiderState) {
    this.menu.hidden = false;
    this.bar.hidden = true;
    let text = 'Choose a line   ·   ' + runLength + ' m each   ·   R to retry   ·   [ ] to switch lines';
    if (summary) {
      const t = summary.runTime;
      const best = Math.min(t, this.best.get(this.index) ?? Infinity);
      this.best.set(this.index, best);
      this.buttons[this.index].classList.add('ridden');
      text = [stations[this.index].name, t.toFixed(2) + ' s', summary.score + ' pts', this.air.toFixed(1) + ' s airborne',
        'Best ' + best.toFixed(2) + ' s', this.best.size + ' / ' + stations.length + ' ridden'].join('   ·   ');
    }
    this.result.textContent = text;
    this.select(this.index);
  }

  move(delta: number) { this.select((this.index + delta + stations.length) % stations.length); }

  select(index: number) {
    this.index = index;
    this.buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
    const s = stations[index];
    this.menu.querySelector('footer span')!.textContent = s.name + '  ·  ' + s.hint;
    if (!this.menu.hidden) this.buttons[index].scrollIntoView({ block: 'nearest' });
  }

  start() {
    this.bar.hidden = false;
    this.menu.hidden = true;
    this.air = this.until = 0;
    this.message.textContent = '';
    const station = stations[this.index];
    this.label.textContent = number(this.index) + '  /  ' + station.name + '  ▾';
    this.hint.textContent = station.hint;
    this.progress.style.transform = 'scaleX(0)';
    if (new URLSearchParams(location.search).get('park') === String(this.index + 1)) return;
    const url = new URL(location.href);
    url.searchParams.set('park', String(this.index + 1));
    history.replaceState(null, '', url);
  }

  feedback = (text: string) => {
    this.message.textContent = text;
    this.until = performance.now() + 1400;
  };

  tick(s: RiderState, dt: number) { if (s.mode === 'air') this.air += dt; }

  update(distance: number) {
    this.progress.style.transform = 'scaleX(' + Math.min(1, Math.max(0, distance / runLength)) + ')';
    if (this.until && performance.now() > this.until) {
      this.message.textContent = '';
      this.until = 0;
    }
  }
}
