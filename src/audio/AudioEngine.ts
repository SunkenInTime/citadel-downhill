// Web Audio mixer for real recorded samples (GAME_DESIGN §2.11). There is no synthesis anywhere in
// src/audio: every sound is a CC0 / public-domain recording from public/assets/audio/ (sources in
// public/assets/audio/CREDITS.md), or a file the user dropped into public/assets/audio/ui/.
// A slot whose recording is missing is silent.
//
//   bike  ─┐
//   world ─┼─> mix ─> HP 30 Hz ─> glue comp ─> master ─> limiter ─> out
//   ui    ─┘
//
// Continuous sounds are LoopVoices steered every frame from the sim (rate tracks wheel speed,
// the wind filter opens with velocity, tyre noise cuts within ~30 ms of take-off: the air hush).
// Moments (pop, land, gate, drift boost...) are one-shots whose pitch and level follow the event.
import type { GameEvent } from '../core/events';
import { LoopVoice, glide, playShot, type ShotOpts } from './mixer';
import { SampleBank, type UiSlot } from './SampleBank';

export interface AudioParams {
  speed: number;
  grounded: boolean;
  slide: number;
  pedaling: boolean;
  mode: string;
  flow: number;
  tier: number;
  capeFlutter: number;
  shadowed: boolean;
  boost: number;
  gliding: boolean;
  still: boolean;
  /** Power-slide depth 0..1 (|slip angle| over its max), and whether the tyres are on stone. */
  drift: number;
  stone: boolean;
  /** On a rail: the stone slide's angle (rad, unsigned), 0 rolling straight. */
  railYaw: number;
}

const MASTER = 0.85;
/** Rear-wheel circumference (m) and freehub engagement points: wheel speed -> ratchet click rate. */
const WHEEL_M = 2.3;
const ENGAGEMENT = 18;
/** Playback-rate range for the freehub loop: beyond this the ratchet stops sounding like a ratchet. */
const FREEHUB_RATE = [0.45, 2.2] as const;
/** Major pentatonic in semitones: the gate bells climb it as a gate chain grows. */
const PENTA = [0, 2, 4, 7, 9];

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const semis = (n: number) => Math.pow(2, n / 12);
const pentaRate = (step: number) => {
  const oct = Math.floor(step / PENTA.length);
  return semis(PENTA[((step % PENTA.length) + PENTA.length) % PENTA.length] + 12 * oct);
};

type LoopKey = 'freehub' | 'chain' | 'tireGrass' | 'tireStone' | 'skidDirt' | 'skidStone' | 'grind' | 'wind' | 'cloth' | 'birds';
const LOOP_SAMPLES: Record<LoopKey, string> = {
  freehub: 'bike/freehub', chain: 'bike/chain', tireGrass: 'bike/tireGrass', tireStone: 'bike/tireStone',
  skidDirt: 'bike/skidDirt', skidStone: 'bike/skidStone', grind: 'bike/grind',
  wind: 'world/wind', cloth: 'world/cloth', birds: 'world/birds',
};

export class AudioEngine {
  ctx: AudioContext | null = null;
  /** The context the graph lives on (an OfflineAudioContext in a verification harness). */
  private ac: BaseAudioContext | null = null;
  private master!: GainNode;
  private out!: AudioNode;
  private bikeBus!: GainNode;
  private worldBus!: GainNode;
  private uiBus!: GainNode;
  private analyser: AnalyserNode | null = null;
  private loops: Partial<Record<LoopKey, LoopVoice>> = {};
  readonly bank = new SampleBank();
  /** Resolves once samples are decoded and attached. */
  ready: Promise<void> = Promise.resolve();
  muted = false;

  private hush = 0;
  private duck = 0;
  private grinding = false;
  private gust = 0;
  private flap = 0;
  private lastMode = 'ground';
  private lastCallout = -1;
  private lastHover = -1;
  private lastMerlon = -1;
  private domHooked = false;

  /** Create on the first user gesture. */
  start() {
    if (this.ctx) { if (this.ctx.state === 'suspended') void this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC({ latencyHint: 'interactive' }));
    this.attach(ctx);
    this.hookDom();
  }

  /** Build the whole graph on any context. Public so an OfflineAudioContext can render it. */
  attach(ctx: BaseAudioContext) {
    this.ac = ctx;
    const mix = ctx.createGain();
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 30; hp.Q.value = 0.6;
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -18; glue.ratio.value = 2.5; glue.knee.value = 10; glue.attack.value = 0.01; glue.release.value = 0.25;
    this.master = ctx.createGain(); this.master.gain.value = this.muted ? 0 : MASTER;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20; limiter.attack.value = 0.002; limiter.release.value = 0.1;
    mix.connect(hp).connect(glue).connect(this.master).connect(limiter).connect(ctx.destination);
    this.out = limiter;

    const bus = (v: number) => { const g = ctx.createGain(); g.gain.value = v; g.connect(mix); return g; };
    this.bikeBus = bus(1);
    this.worldBus = bus(1);
    this.uiBus = bus(0.8);

    const L = this.loops;
    L.freehub = new LoopVoice(ctx, this.bikeBus, { highpass: 120 });
    L.chain = new LoopVoice(ctx, this.bikeBus, { highpass: 80 });
    // meadow grass is soft: its tyre and drift voices get a warm lowpass that the update steers
    L.tireGrass = new LoopVoice(ctx, this.bikeBus, { lowpass: 1000 });
    L.tireStone = new LoopVoice(ctx, this.bikeBus, { lowpass: 6000 });
    L.skidDirt = new LoopVoice(ctx, this.bikeBus, { lowpass: 1200 });
    L.skidStone = new LoopVoice(ctx, this.bikeBus);
    L.grind = new LoopVoice(ctx, this.bikeBus, { lowpass: 9000 });
    L.wind = new LoopVoice(ctx, this.worldBus, { lowpass: 600 });
    L.cloth = new LoopVoice(ctx, this.worldBus, { lowpass: 5000 });
    L.birds = new LoopVoice(ctx, this.worldBus, { lowpass: 9000 });

    this.ready = this.bank.load(ctx).then(() => {
      for (const k in LOOP_SAMPLES) L[k as LoopKey]!.setBuffer(this.bank.pick(LOOP_SAMPLES[k as LoopKey]));
    }).catch(() => {});
  }

  /** Menu sounds without touching the HUD: any <button> hover/click plays the UI slots. */
  private hookDom() {
    if (this.domHooked || typeof document === 'undefined') return;
    this.domHooked = true;
    document.addEventListener('pointerover', (e) => {
      const b = (e.target as Element | null)?.closest?.('button');
      if (!b || (e.relatedTarget as Element | null)?.closest?.('button') === b) return;
      this.ui('hover');
    }, { passive: true });
    document.addEventListener('click', (e) => {
      if ((e.target as Element | null)?.closest?.('button')) this.ui('click');
    }, { passive: true });
    const fade = (out: boolean) => {
      const c = this.ctx;
      if (!c) return;
      if (out) {
        glide(this.master.gain, 0, c.currentTime, 0.02);
        setTimeout(() => { if (document.hidden || !document.hasFocus()) void c.suspend(); }, 150);
      } else {
        void c.resume().then(() => glide(this.master.gain, this.muted ? 0 : MASTER, c.currentTime, 0.05));
      }
    };
    document.addEventListener('visibilitychange', () => fade(document.hidden));
    window.addEventListener('blur', () => fade(true));
    window.addEventListener('focus', () => fade(false));
  }

  private shot(key: string, o: ShotOpts = {}, dest: AudioNode = this.bikeBus) {
    const ctx = this.ac;
    if (!ctx || this.muted) return false;
    const b = this.bank.pick(key);
    if (!b) return false;
    playShot(ctx, dest, b, { ...o, gain: (o.gain ?? 1) * (this.bank.meta(key)?.gain ?? 1) });
    return true;
  }

  /** Play a UI slot from the dropped-in pack. Returns false (silently) when the slot is empty. */
  ui(slot: UiSlot): boolean {
    const ctx = this.ac;
    if (!ctx || this.muted) return false;
    const now = ctx.currentTime;
    if (slot === 'hover') { if (now - this.lastHover < 0.05) return false; this.lastHover = now; }
    if (slot === 'callout') { if (now - this.lastCallout < 0.15) return false; this.lastCallout = now; }
    return this.shot('ui/' + slot, {}, this.uiBus);
  }

  /** A flock bursting into the air (hook for the bird system; pan -1..1). */
  birdFlush(intensity = 1, pan = 0) {
    this.shot('world/birdFlush', { gain: 0.35 + 0.65 * clamp01(intensity), pan, rate: 0.94 + Math.random() * 0.12 }, this.worldBus);
  }

  private bell(step: number, gain: number, opts: ShotOpts = {}) {
    this.shot('world/bellGate', { gain, rate: pentaRate(step), ...opts }, this.worldBus);
  }

  onEvent(e: GameEvent) {
    if (!this.ac || this.muted) return;
    const now = this.ac.currentTime;
    const L = this.loops;
    switch (e.type) {
      case 'pop':
        // the air hush: tyres and skids vanish instantly, the wind drops away
        this.hush = 1;
        for (const k of ['tireGrass', 'tireStone', 'skidDirt', 'skidStone', 'chain'] as const) L[k]?.cut(now);
        this.shot('bike/hop', { gain: e.crest === 'perfect' ? 0.9 : e.crest === 'pop' ? 0.75 : 0.6, rate: 0.95 + Math.random() * 0.1 });
        if (e.speed > 12) this.flap = Math.max(this.flap, 0.5);
        break;
      case 'land': {
        this.hush = 0;
        const hard = e.grade === 'heavy' || e.grade === 'slam' || e.impact > 0.7 || e.stomp;
        const imp = clamp01(e.impact);
        // a heavier hit is louder and a touch lower
        this.shot(hard ? 'bike/landHard' : 'bike/landSoft', {
          gain: (hard ? 0.55 : 0.35) + imp * 0.45,
          rate: (hard ? 1.04 : 1.1) - imp * 0.14 + (Math.random() - 0.5) * 0.04,
        });
        if (e.grade === 'butter') this.bell(4, 0.12, { delay: 0.04, maxDur: 2.5 });
        if (e.stomp) this.flap = Math.max(this.flap, 0.6);
        break;
      }
      case 'gate':
        // bronze bell climbing the pentatonic scale along a gate chain
        this.bell(Math.min(e.chain, 9) - 2, 0.6, { maxDur: 5 });
        break;
      case 'ring': this.bell(Math.min(e.chain, 7) + 5, 0.25, { maxDur: 2.5 }); break;
      // a low bronze toll marks a new zone; kept short and under the bike so it never masks the ride
      case 'zone': this.shot('world/bellDeep', { gain: 0.2, maxDur: 5 }, this.worldBus); break;
      case 'latch': {
        // the tyres meet the coping: the landing's own recording, sized (and pitched) by the drop onto it
        this.hush = 0; this.grinding = true;
        const imp = clamp01(e.impact / 6);
        this.shot(imp > 0.55 ? 'bike/landHard' : 'bike/landSoft', { gain: 0.3 + 0.45 * imp, rate: 1.3 - 0.2 * imp + (Math.random() - 0.5) * 0.04, maxDur: 0.6 });
        break;
      }
      case 'unlatch':
        this.grinding = false;
        if (e.endPop) this.shot('bike/hop', { gain: 0.5, rate: 1.05 });
        break;
      case 'railJoint':
        // a stone joint under the tyres: a short knock, a crisper clack across the stone in a slide
        if (now - this.lastMerlon > 0.06) {
          this.lastMerlon = now;
          this.shot('bike/landHard', { gain: 0.1 + 0.16 * e.slide + (e.merlon ? 0.04 : 0), rate: 1.55 + 0.2 * e.slide + Math.random() * 0.12, maxDur: 0.18 });
        }
        break;
      case 'railSnap': {
        // the rear bites back square: the drift boost's slot (a recorded whoosh) with the hop's snap under it
        const k = 0.5 + 0.5 * e.charge;
        if (!this.ui('driftBoost')) this.gust = Math.max(this.gust, 0.4 + 0.4 * k);
        else this.gust = Math.max(this.gust, 0.25 + 0.25 * k);
        this.shot('bike/hop', { gain: 0.25 + 0.2 * k, rate: 1.2 + Math.random() * 0.06, maxDur: 0.3 });
        this.flap = Math.max(this.flap, 0.5 * k);
        break;
      }
      case 'wallStart': this.shot('bike/landSoft', { gain: 0.3, rate: 1.2 }); break;
      case 'bonk':
        // the tyres knock the stone: the hard landing's recorded thump, pitched up and short, with the
        // hop's snap over it (real samples only)
        this.hush = 0;
        this.shot('bike/landHard', { gain: 0.42, rate: 1.38 + Math.random() * 0.08, maxDur: 0.35 });
        this.shot('bike/hop', { gain: 0.3, rate: 1.16 + Math.random() * 0.06 });
        break;
      case 'wallEnd': if (e.crown) this.gust = Math.max(this.gust, 0.5); break;
      case 'bell': this.shot('bike/bell', { gain: 0.5, rate: 0.98 + Math.random() * 0.04 }); break;
      case 'bail':
        this.duck = 1; this.grinding = false;
        this.shot('bike/landHard', { gain: 1, rate: 0.86 });
        break;
      case 'respawn': this.gust = Math.max(this.gust, 0.4); break;
      case 'pump': this.shot('bike/landSoft', { gain: e.good ? 0.14 : 0.08, rate: 0.85, lowpass: 900 }); break;
      case 'carveSnap': this.gust = Math.max(this.gust, Math.min(0.3, 0.1 * e.gain)); break;
      case 'driftBoost': {
        const sup = e.tier === 'super';
        if (!this.ui('driftBoost')) this.gust = Math.max(this.gust, sup ? 1 : 0.6);
        else this.gust = Math.max(this.gust, sup ? 0.6 : 0.35);
        this.flap = Math.max(this.flap, sup ? 1 : 0.6);
        break;
      }
      case 'driftHop': this.shot('bike/hop', { gain: 0.4, rate: 1.1 }); break;
      case 'tierUp': if (!this.ui('tierUp')) this.bell(5 + Math.min(e.tier, 4), 0.3, { maxDur: 3 }); break;
      case 'trick': this.gust = Math.max(this.gust, 0.35); this.flap = Math.max(this.flap, 0.4); break;
      case 'thread': this.ui('thread'); this.gust = Math.max(this.gust, 0.7); this.flap = Math.max(this.flap, 0.7); break;
      case 'callout': this.ui('callout'); break;
      case 'lineBank':
        // Even a short roll off a kerb banks a line. Keep that quiet and
        // give a substantial combo a single, soft accent under the bike.
        if (e.score >= 200) this.shot('ui/lineBank', { gain: 0.7, maxDur: 0.22 }, this.uiBus);
        break;
      case 'stillness': if (e.on) this.flap = 0; break;
      case 'finish':
        // the finish gate rings out; the UI pack (if any) adds its flourish on top
        if (this.ui('finish')) this.shot('world/bellDeep', { gain: 0.2, maxDur: 6 }, this.worldBus);
        else [0, 2, 4, 7].forEach((s, i) => this.bell(s, 0.45 - i * 0.05, { delay: i * 0.28, maxDur: 6 }));
        break;
      case 'restart':
        this.hush = 0; this.duck = 0; this.grinding = false; this.gust = 0; this.flap = 0;
        if (!this.ui('transition')) this.ui('confirm');
        break;
    }
  }

  update(p: AudioParams, dt: number) {
    const ctx = this.ac;
    if (!ctx || !this.master) return;
    dt = Math.min(0.1, Math.max(0, dt));
    const now = ctx.currentTime;
    const L = this.loops;
    const air = p.mode === 'air';
    const ground = p.grounded || p.mode === 'wall';
    if (air && this.lastMode !== 'air') this.hush = 1;
    this.lastMode = p.mode;
    if (!air) this.hush = Math.max(0, this.hush - dt * 6);
    this.grinding = p.mode === 'grind';
    this.duck = Math.max(0, this.duck - dt * 0.8);
    this.gust = Math.max(0, this.gust - dt * 1.4);
    this.flap = Math.max(0, this.flap - dt * 1.2);
    const live = p.mode !== 'bail' ? 1 - this.duck * 0.85 : 0.15;
    const v = Math.max(0, p.speed);
    const sp = smooth(1, 14, v);

    // freehub: ticks whenever the wheel outruns the cranks (coasting, and in the air)
    const fh = this.bank.meta('bike/freehub');
    const clickHz = (v / WHEEL_M) * ENGAGEMENT;
    const fhGain = p.pedaling ? 0 : smooth(0.6, 3, v) * (0.45 + 0.25 * (1 - smooth(10, 24, v))) * (air ? 1.15 : 1) * live;
    const fhRate = Math.min(FREEHUB_RATE[1], Math.max(FREEHUB_RATE[0], clickHz / (fh?.baseRate ?? 53)));
    L.freehub?.set(fhGain, fhRate, now, p.pedaling ? 0.06 : 0.12);

    // chain under load, only while pedalling with the wheels down
    L.chain?.set(p.pedaling && ground ? (0.35 + 0.3 * sp) * live : 0, 0.75 + v / 28, now, 0.08);

    // tyres: crossfade grass vs stone; the air hush cuts them within ~30 ms.
    // Thick meadow grass damps the roll: a warm ~900-1400 Hz lowpass and a lower level, so the
    // gravel crunch in the recording stays buried. Dressed stone stays open and bright.
    // (on a rail the tyres roll on stone too: rolled straight it is their sound, a slide scrapes over it)
    const rail = p.mode === 'grind';
    const slideK = rail ? smooth(10 * Math.PI / 180, 45 * Math.PI / 180, p.railYaw) : 0;
    const tyre = (ground || rail) && !air ? (0.12 + 0.7 * sp) * live * (1 - 0.6 * slideK) : 0;
    const stone = p.stone || p.mode === 'wall' || rail ? 1 : 0;
    const tyreRate = 0.8 + Math.min(v, 30) / 38;
    const tTau = air ? 0.01 : 0.06;
    L.tireGrass?.set(tyre * (1 - stone) * 0.6, tyreRate * 0.94, now, tTau, 900 + 500 * sp);
    L.tireStone?.set(tyre * stone * 0.9, tyreRate, now, tTau, 1500 + 10000 * sp);

    // skids follow |drift angle| and speed (slide = lateral scrub); deep in a stone slide the rear
    // tyre skids across the coping too
    const slip = Math.max(p.drift, clamp01(p.slide) * 0.6, rail ? smooth(25 * Math.PI / 180, 50 * Math.PI / 180, p.railYaw) * 0.8 : 0);
    const skid = (ground || rail) && !air ? slip * smooth(2, 10, v) * live : 0;
    const skidRate = 0.9 + slip * 0.15 + Math.min(v, 25) / 120;
    L.skidDirt?.set(skid * (1 - stone) * 0.6, skidRate * 0.95, now, 0.05, 1000 + 500 * sp);
    L.skidStone?.set(skid * stone * 0.8, skidRate, now, 0.05);

    // the stone scrape: comes in with the slide (rolled straight, it is only the tyres)
    L.grind?.set(this.grinding ? (0.08 + 0.8 * slideK) * (0.5 + 0.5 * sp) * live : 0, 0.8 + 0.15 * slideK + Math.min(v, 25) / 50, now, 0.04);

    // wind: level and brightness with speed; in the air it drops an octave and opens up
    const rush = smooth(0, 26, v + p.boost * 6 + (p.gliding ? 4 : 0));
    const windGain = (0.1 + 0.65 * rush + 0.35 * this.gust) * (p.shadowed ? 0.7 : 1) * (p.still ? 0.5 : 1);
    const windCut = air ? 350 + 2500 * rush : 400 + 7000 * rush + 3000 * this.gust;
    L.wind?.set(windGain * (air ? 0.85 : 1), (air ? 0.8 : 0.9) + rush * 0.25, now, air ? 0.03 : 0.15, windCut);

    // cape / cloth: flaps faster and louder with speed, snaps on moments
    const cape = smooth(5, 24, p.capeFlutter) * 0.55 + this.flap * 0.5;
    L.cloth?.set(cape * (p.still ? 0 : 1), 0.8 + smooth(5, 30, p.capeFlutter) * 0.5, now, 0.12, 2500 + 6000 * smooth(5, 25, v));

    // birds: the valley's bed, masked as the wind rises
    L.birds?.set((0.22 + (p.still ? 0.2 : 0)) * (1 - 0.75 * rush), 1, now, 0.6);

    glide(this.bikeBus.gain, 1 - this.duck * 0.5, now, 0.1);
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ac) glide(this.master.gain, m ? 0 : MASTER, this.ac.currentTime, 0.02);
  }

  /** Live output meter (peak and RMS of the last ~20 ms) for verification. */
  meter() {
    if (!this.ac || !this.out) return null;
    if (!this.analyser) { this.analyser = this.ac.createAnalyser(); this.analyser.fftSize = 1024; this.out.connect(this.analyser); }
    const d = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(d);
    let pk = 0, s = 0;
    for (let i = 0; i < d.length; i++) { const x = d[i]; pk = Math.max(pk, Math.abs(x)); s += x * x; }
    return { peak: pk, rms: Math.sqrt(s / d.length) };
  }

  /** The final output node (after the limiter), for recording in a harness. */
  get output(): AudioNode | null { return this.out ?? null; }

  /** Which slots have recordings (for the debug report and verification). */
  report() { return this.bank.report(); }
}
