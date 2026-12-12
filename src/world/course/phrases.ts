// Endless phrases (GAME_DESIGN §2.8): seeded recipes over the module catalog (world/modules), and a
// phrase grammar that strings them into a flowing, speed-aware run. A phrase is one module or a
// short combination; it starts where the last one ended and returns the length it used.
import {
  type LevelCtx, rollerRhythm, pumpTrack, bermChain, tabletopJump, stepDownJump, citadelKicker, gapJump, gateSlalom, parapetGrindLine, adaptiveViaduct,
  hipJump, tightBerms, drystoneWall, parallelRails, sideHit, cairnAt,
} from '../modules';
import { WALL_GUARD } from '../stamps';
import { WALL_X } from '../types';

export type PhraseCtx = LevelCtx;
/** Lays a phrase starting at z0 (uphill end) and returns its length (m). */
export type Phrase = (p: LevelCtx, z0: number) => number;

/** Rhythm role of each phrase: the grammar alternates them so speed is built before it is spent. */
export type PhraseKind = 'flow' | 'tech' | 'air' | 'rest';

const r = (p: LevelCtx, a: number, b: number) => a + (b - a) * p.rnd();
const ri = (p: LevelCtx, a: number, b: number) => Math.floor(r(p, a, b + 1));

export const PHRASES: Record<string, Phrase> = {
  /**
   * Sweeping banked S-curves (radius 60 m and up): the line rides an 18-24 deg banked face, to rail
   * at speed or drift round.
   */
  berms(p, z0) {
    const s = bermChain(p, z0 - 8, { turns: ri(p, 2, 4), turnLen: r(p, 76, 90), amp: r(p, 7, 9), height: r(p, 3.8, 5.2), halfW: 15, bank: r(p, 18, 24) });
    return z0 - s.z1 + 8;
  },
  /** Pump rollers on the line, long and tall enough to double at speed. */
  rollers(p, z0) {
    const s = rollerRhythm(p, z0 - 10, { count: ri(p, 4, 6), wavelength: r(p, 18, 23), amp: r(p, 1.0, 1.5), halfW: 24 });
    return z0 - s.z1 + 10;
  },
  /** Banked berms that hand into a pump track: carve the speed in, pump it on. */
  carveAndPump(p, z0) {
    const a = bermChain(p, z0 - 6, { turns: 2, turnLen: r(p, 74, 84), amp: r(p, 7, 9), height: r(p, 3.8, 4.8), halfW: 14, bank: r(p, 18, 22) });
    const b = pumpTrack(p, a.z1 - 6, { count: ri(p, 4, 6), wavelength: r(p, 20, 24), amp: r(p, 0.4, 0.55), halfW: 20 });
    return z0 - b.z1 + 6;
  },
  /**
   * Tabletop (or, half the time, a double) onto a 27 deg landing, sized for the speed the run carries
   * into it (a rider tucking down the Endless grade arrives at ~30-37 m/s).
   */
  tabletop(p, z0) {
    const v = r(p, 31, 34);
    const s = tabletopJump(p, z0 - 12, { lip: r(p, 2.4, 3.0), ramp: r(p, 12, 14), speed: v, band: [v - 2.5, v + 2.5], halfW: 7, offset: r(p, -6, 6), double: p.rnd() < 0.5 ? r(p, 1.2, 1.9) : 0, maxDrop: 7 });
    return z0 - s.z1 + 16;
  },
  /** Step-down off a kicker onto a 27 deg landing that falls below the slope. */
  stepDown(p, z0) {
    const v = r(p, 31, 34);
    const s = stepDownJump(p, z0 - 12, { lip: r(p, 2.2, 2.8), ramp: r(p, 11, 13), speed: v, band: [v - 2.5, v + 2.5], halfW: 7, drop: r(p, 1.6, 2.8), maxDrop: 7 });
    return z0 - s.z1 + 14;
  },
  /**
   * Citadel Drop: the dressed-stone kicker straight down the fall line, two-plus seconds of air over
   * the meadow onto a sculpted 27 deg landing hill. The big air of the run.
   */
  citadelDrop(p, z0) {
    const v = r(p, 33, 36);
    const s = citadelKicker(p, z0 - 10, { band: [v - 2.5, v + 2.5], maxDrop: 9 });
    return z0 - s.z1 + 16;
  },
  /** A long pump track: low, even rollers to pump for speed. */
  pumpTrack(p, z0) {
    const s = pumpTrack(p, z0 - 8, { count: ri(p, 6, 9), wavelength: r(p, 20, 26), amp: r(p, 0.35, 0.55), halfW: 18 });
    return z0 - s.z1 + 8;
  },
  /** Kicker over a ravine: a plain bike gap (the updraft only carries the birds). */
  gapJump(p, z0) {
    const s = gapJump(p, z0 - 10, { lip: 3.4, ramp: 12, gap: r(p, 18, 26), depth: r(p, 7, 10), halfW: 8, points: 400 });
    return z0 - s.z1 + 10;
  },
  /** A run of aqueduct spans over a ravine, sometimes with a broken span to jump. */
  viaduct(p, z0) {
    const n = ri(p, 5, 7);
    const broken = p.difficulty > 0.4 && p.rnd() < 0.7;
    const s = adaptiveViaduct(p, z0 - 24, {
      spans: n, depth: r(p, 9, 13), halfW: 18, bankSoft: 16,
      gaps: broken ? [{ after: 2, len: r(p, 10, 16), name: 'Broken Span', points: 300, updraft: true }] : [],
    });
    return z0 - s.z1 + 50;
  },
  /** Gates set square to a weaving line. */
  slalom(p, z0) {
    const turns = ri(p, 3, 5);
    const turnLen = r(p, 60, 70);
    const w = bermChain(p, z0 - 10, { turns, turnLen, amp: r(p, 4.5, 5.5), height: 2.2, halfW: 15, bank: 15, name: 'Slalom Berms' });
    gateSlalom(p, z0 - 10, { count: turns - 1, spacing: turnLen, swing: 0, lead: turnLen, name: 'Slalom' });
    return z0 - w.z1 + 10;
  },
  /** A parapet grind with a roller set after it. */
  parapet(p, z0) {
    const a = parapetGrindLine(p, z0, { len: r(p, 28, 44), offset: r(p, 12, 20) });
    const b = rollerRhythm(p, a.z1 - 4, { count: 4, wavelength: 16, amp: 0.7, halfW: 30 });
    return z0 - b.z1 + 6;
  },
  /** Tight linked turns (45-55 m a turn, 11-14 m of weave, banked 22-25 deg): carve hard, snap or slide. */
  tightBerms(p, z0) {
    const s = tightBerms(p, z0 - 8, { turns: ri(p, 3, 5), turnLen: r(p, 45, 55), amp: r(p, 11, 14) * (p.rnd() < 0.5 ? -1 : 1), bank: r(p, 22, 25), halfW: 15 });
    return z0 - s.z1 + 8;
  },
  /** Hip: one lip, two landing lanes turned 22-26 deg either way. Carve a little left or right up the kicker. */
  hip(p, z0) {
    const v = r(p, 31, 34);
    const s = hipJump(p, z0 - 10, { lip: r(p, 2.0, 2.6), ramp: r(p, 12, 14), band: [v - 2.5, v + 2.5], halfW: 7, hip: r(p, 22, 26), maxDrop: 7 });
    return z0 - s.z1 + 16;
  },
  /** A drystone field wall with one or two hop gaps off the line, rollers on the line beside it. */
  drystone(p, z0) {
    const len = r(p, 70, 140);
    // (the line's ground first: the wall's bed is graded on whatever it lies beside)
    rollerRhythm(p, z0 - 10, { count: Math.max(3, Math.floor((len + 10) / 20)), wavelength: 20, amp: 0.8, halfW: 7 });
    const a = drystoneWall(p, z0, { len, offset: vergeSide(p, z0, len + 30) * r(p, 15, 19), gaps: ri(p, 1, 2), gapLen: r(p, 3.5, 5.5), cairns: true });
    return z0 - a.z1 + 6;
  },
  /** Twin walls 2.6-3.2 m apart off the line: grind one, Space + A / D across to the other and back. A pump track beside them. */
  parallelRails(p, z0) {
    const len = r(p, 60, 110);
    pumpTrack(p, z0 - 10, { count: Math.max(3, Math.floor((len + 10) / 22)), wavelength: 22, amp: 0.45, halfW: 6 });
    const a = parallelRails(p, z0, { len, offset: vergeSide(p, z0, len + 40) * r(p, 16, 19), gap: r(p, 2.6, 3.2), stagger: r(p, -8, 8) });
    return z0 - a.z1 + 6;
  },
  /** Open meadow: let the view breathe (the cliff's wander opens vista bays on its own). */
  vista(p, z0) {
    void z0;
    return r(p, 70, 120);
  },
};

export const PHRASE_KIND: Record<string, PhraseKind> = {
  berms: 'flow', rollers: 'flow', carveAndPump: 'flow', tightBerms: 'flow',
  slalom: 'tech', pumpTrack: 'tech', parapet: 'tech', drystone: 'tech', parallelRails: 'tech',
  tabletop: 'air', stepDown: 'air', citadelDrop: 'air', gapJump: 'air', viaduct: 'air', hip: 'air',
  vista: 'rest',
};

/**
 * The side of the line a verge feature `off` m out goes on over [z0, z0 - len]: the valley side
 * (-1) unless the wall side has room (the feature stays clear of the wall guard all the way).
 */
function vergeSide(p: LevelCtx, z0: number, len: number, off = 30): number {
  if (p.rnd() < 0.6) return -1;
  for (let z = z0; z >= z0 - len; z -= 10) if (p.spine.x(z) + off > p.spine.wallX(z) - (WALL_X - WALL_GUARD.far) - 3) return -1;
  return 1;
}

/** Phrases whose flanks are open meadow (no ravine, no stone kicker's apron, no hip's fanned lanes). */
const VERGE_OK = new Set(['berms', 'rollers', 'carveAndPump', 'tightBerms', 'tabletop', 'stepDown']);
/** Share of those that get a verge feature. */
const VERGE_RATE = 0.65;

/**
 * Parallel verge overlay: a flow or air phrase just laid over [z0, z0 - len] often gets something
 * along one flank, clear of the line's deck and the wall guard: a drystone field wall (24-28 m out,
 * past a berm's back), a side hit with a cairn beside its lip, or a strip of cairns. Tech is then
 * a live option beside the line rather than only a slot in it.
 */
export function verge(p: LevelCtx, name: string, z0: number, len: number) {
  if (!VERGE_OK.has(name) || p.rnd() > VERGE_RATE) return;
  const pick = p.rnd();
  const air = PHRASE_KIND[name] === 'air';
  if (pick < 0.45 && len >= 110) {
    const wl = Math.min(140, len - 40);
    drystoneWall(p, z0 - 4, { len: wl, offset: vergeSide(p, z0, len) * r(p, 24, 28), gaps: ri(p, 1, 2), gapLen: r(p, 3.5, 5.5), cairns: p.rnd() < 0.5, name: 'Field Wall' });
  } else if (pick < 0.75 || air) {
    // a side hit on the flank two-thirds down the phrase (past a jump's landing face), a cairn beside its lip
    const side = vergeSide(p, z0, len);
    const z = z0 - len * r(p, 0.55, 0.7);
    const hit = sideHit(p, p.spine.x(z) + side * r(p, 17, 20), z, { lip: r(p, 1.2, 1.8), halfW: r(p, 3.5, 4.5), rotY: p.spine.heading(z) - side * 0.12 });
    cairnAt(p, hit.lipX + side * 5.5, hit.lipZ - 3, p.rnd() * 3);
  } else {
    // a strip of cairns out on the flank, 10-16 m apart
    const side = vergeSide(p, z0, len);
    const off = side * r(p, 22, 26);
    for (let z = z0 - 20; z > z0 - len + 20; z -= r(p, 10, 16)) cairnAt(p, p.spine.x(z) + off + r(p, -1.5, 1.5), z, p.rnd() * 3);
  }
}

/** Kept for callers that list the catalog. */
export const PHRASE_ORDER = Object.keys(PHRASES).filter((k) => k !== 'vista');

/**
 * The phrase grammar. A bar is flow -> tech|flow -> flow -> air, with a rest every few bars: air
 * is always entered with speed built by flow and left into flow or rest, never back-to-back.
 * Each kind draws from its own shuffled bag, so variety is even and nothing repeats twice running.
 */
export class PhraseComposer {
  private bags = new Map<PhraseKind, string[]>();
  private bar = 0;
  private slot = 0;
  private last = '';
  private readonly rnd: () => number;
  constructor(rnd: () => number) { this.rnd = rnd; }

  private draw(kind: PhraseKind): string {
    let bag = this.bags.get(kind);
    if (!bag || bag.length === 0) {
      bag = Object.keys(PHRASE_KIND).filter((k) => PHRASE_KIND[k] === kind);
      for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(this.rnd() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; }
      this.bags.set(kind, bag);
    }
    let pick = bag.pop()!;
    if (pick === this.last && bag.length) { const alt = bag.pop()!; bag.unshift(pick); pick = alt; }
    return pick;
  }

  next(): string {
    const bar: PhraseKind[] = ['flow', this.rnd() < 0.6 ? 'tech' : 'flow', 'flow', 'air'];
    if (this.slot >= bar.length) {
      this.slot = 0;
      this.bar++;
      if (this.bar % 3 === 0) { this.last = 'vista'; return 'vista'; }
    }
    const kind = bar[this.slot++];
    const p = this.draw(kind);
    this.last = p;
    return p;
  }
}
