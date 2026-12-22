// The Descent to the Citadel: a 3.2 km bench, six zones (GAME_DESIGN §2.7), assembled from the
// procedural engine: one TrackRecipe (world/spline) and a module script (world/modules).
// Travel is along -Z; the cliff and retaining wall are uphill on +X; the valley falls away on -X.
import { Course } from '../Course';
import { Heightfield } from '../Heightfield';
import { S } from '../stamps';
import { paintMap } from '../paint';
import { bakeSunCeiling } from '../sunCeiling';
import { buildAqueduct, buildRamp } from '../placement';
import { WALL_X, CLIFF_X } from '../types';
import {
  type TrackRecipe, type V3, TrackSpine, TerrainProfile, TerrainComposer, seatOnTerrain, gradeAlong, revealCliff, lineViewers, auditSeats,
} from '../spline';
import {
  type LevelCtx, rollerRhythm, pumpTrack, bermChain, carveLine, tabletopJump, stepDownJump, citadelKicker, gateSlalom, parapetGrindLine,
  adaptiveViaduct, rampartLeap, ridgeCorridor, fortressWall, escarpment, seatGate,
  drystoneWall, parallelRails, hipJump, sideHit, cairnAt,
} from '../modules';
import { CITADEL, CITADEL_PLACEMENT } from '../../config/look';
import { mulberry32, vnoise } from '../../core/rng';

export const CROSS = 0.14;
export const VALLEY_GRADE = 0.035;

const ss = (a: number, b: number, v: number) => {
  let t = (v - a) / (b - a);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

/** Where the Mega-Arch stands in the world, from the Citadel's own placement (config/look). */
export function megaArch(): { center: V3; right: V3; left: V3; points: V3[] } {
  const P = CITADEL_PLACEMENT, A = CITADEL.portal;
  const s = P.scale, co = Math.cos(P.rotY), si = Math.sin(P.rotY);
  const W = (mx: number, my: number, mz: number): V3 => {
    const x = mx * s, z = mz * s;
    return { x: P.pos[0] + x * co + z * si, y: P.pos[1] + my * s, z: P.pos[2] - x * si + z * co };
  };
  const front = A.z[1];
  const points: V3[] = [];
  // the outer order: both jambs from just above their feet, round the crown
  for (const side of [-1, 1]) for (const my of [A.base + 25, (A.base + A.spring) / 2, A.spring]) points.push(W(A.x + side * A.outer, my, front));
  for (let k = 1; k < 8; k++) {
    const a = (k / 8) * Math.PI;
    points.push(W(A.x + Math.cos(a) * A.outer, A.spring + Math.sin(a) * A.outer, front));
  }
  // and the opening itself
  points.push(W(A.x, A.base + 40, front), W(A.x, A.spring, front));
  return { center: W(A.x, A.spring, front), right: W(A.x + A.outer, A.base, front), left: W(A.x - A.outer, A.base, front), points };
}

/** The line the escarpment must stay right of to clear the arch's right pier from the start gate. */
function revealRay(): (z: number) => number {
  const arch = megaArch();
  // a viewer standing a little right of the start line, aiming past the pier with room to spare
  const V = { x: 6, z: -14 }, P = { x: arch.right.x + 45, z: arch.right.z };
  return (z) => V.x + ((P.x - V.x) * (V.z - z)) / (V.z - P.z);
}

export const DESCENT_RECIPE: TrackRecipe = {
  name: 'Descent to the Citadel',
  seed: 7,
  elevation: {
    // distance down-course -> height (zone table in §2.7). Three alpine chutes (12-15 deg at their
    // steepest) break the long grade: off the start knoll through the Swell Doubles, down the Rampart
    // into the gorge, and off the Reveal slalom into the Reveal Table. Gravity hands the rider speed there; the flatter runs between
    // carry the jumps and the berms that spend it.
    knots: [
      [-400, 318], [-200, 306], [0, 300], [70, 296], [110, 292], [210, 270], [330, 259], [460, 250], [700, 236],
      [1000, 212], [1090, 203], [1190, 181], [1400, 165], [2050, 112], [2240, 95], [2340, 73], [2420, 65],
      [2720, 60], [3200, 30], [3500, 20], [4200, 6],
    ],
    // The Reveal's blind crest is part of the profile so the wall follows it.
    crests: [{ z: -2050, height: 4.5, len: 48 }],
  },
  line: {
    // The Grand S. The start gate sits on the apex of the first bend, square to the Citadel; the line
    // then sweeps out across the Swells to the valley side (-62), back across the meadow to the
    // Rampart's shadow (+4, the bastions a short cut to the right), out again to the aqueduct
    // (straight over its spans), wide round the Reveal crest (-72) and home up the causeway deck.
    knots: [
      [260, -14], [0, -8], [-380, -62], [-820, 4], [-1370, -40], [-1790, -40], [-2080, -72], [-2560, -16],
      [-2700, -17], [-2900, -24], [-2990, -12], [-3240, -12],
    ],
    clamp: [-120, 8],
  },
  width: 30,
  crossSlope: CROSS,
  valleyGrade: VALLEY_GRADE,
  wall: { spans: [[-300, -3168]], approach: 130, inset: 30, shoulder: 28 },
  cliff: { offset: CLIFF_X - WALL_X },
  ridge: {
    x: -196, half: 78, height: [11, 22], wavelength: 230, seed: 13,
    far: { x: -335, half: 85, height: [18, 36], wavelength: 410 },
  },
};

// Legacy names kept for anything that still imports them.
const SPINE = new TrackSpine(DESCENT_RECIPE);
export const baseY = SPINE.y;
export const WALL_SPANS = DESCENT_RECIPE.wall.spans;

/**
 * The escarpment's foot. Near the start it stands 36 m behind the wall; from The Swells on it
 * sweeps away to the right along the sight line from the start gate past the Mega-Arch's right
 * pier, so from anywhere on the meadow the rock closes the right of the frame and recedes toward
 * the Citadel without ever standing in front of the arch (reference frame 01's rising lines).
 */
export function cliffSweep(): [number, number][] {
  const ray = revealRay();
  const out: [number, number][] = [];
  for (let z = 200; z >= -3900; z -= 100) {
    // a piece's far corner reaches ~50 m down-course of its slot; ease onto the ray with softplus
    const need = ray(z - 55) - CLIFF_X;
    const k = 18;
    // The wall rises out of a wide grassy shoulder in the Swells. Keep that
    // terrace open for riders as the new, broader rock spurs turn the corner.
    const shoulder = (z - WALL_SPANS[0][0] + 100) / 165;
    out.push([z, k * Math.log1p(Math.exp(need / k)) + 16 * Math.exp(-shoulder * shoulder)]);
  }
  return out;
}

export const GORGE = { x: -40, z0: -1400 };
export const AQUEDUCT_X = GORGE.x;

export function buildDescent(): Course {
  const hf = new Heightfield(641, 3801, 1, -420, 200);
  const c = new Course('descent', hf);
  const recipe: TrackRecipe = { ...DESCENT_RECIPE, cliff: { ...DESCENT_RECIPE.cliff, sweep: cliffSweep() } };
  const spine = new TrackSpine(recipe);
  const profile = new TerrainProfile(spine);
  const g = new TerrainComposer(profile, hf);
  c.spine = spine;
  c.wallBase = spine.y;
  c.placeHeight = g.height;
  c.start = { x: -8, z: -14, heading: spine.heading(-14) };
  c.finishZ = -3205;
  c.lineX = spine.x;
  c.zones = [
    { name: 'Knoll', z0: 400, z1: -120 },
    { name: 'The Swells', z0: -120, z1: -700 },
    { name: 'The Rampart', z0: -700, z1: -1400 },
    { name: 'Viaduct Gorge', z0: -1400, z1: -2050 },
    { name: 'The Reveal', z0: -2050, z1: -2750 },
    { name: 'Causeway & Gatehouse', z0: -2750, z1: -9999 },
  ];
  c.hints = [
    { z0: -2030, z1: -2130, kind: 'grandeur', amount: 1 },
    { z0: -1395, z1: -1440, kind: 'raise', amount: 1.0 },
  ];
  // gate chains 0-2 and 9 are the authored slaloms below; rings take ids from 10
  let chain = 10;
  const ctx: LevelCtx = { c, spine, ground: g, rnd: mulberry32(recipe.seed), chain: () => chain++, difficulty: 0 };

  // ---------------- frame: the western rim corridor ----------------
  ridgeCorridor(ctx, 320, -3500, { seed: 61 });

  // Three lines run the whole way down. The centre line carries the big air, the pump tracks and
  // the gates; out wide on either side the carve lines string banked berms for drifting. Each zone
  // shapes its ground first (berms, rollers, tables) and seats its kit after, so nothing is
  // unseated by a later stamp. Every jump's landing is a straight 27 deg face sized on the sim's
  // gravity for the speeds riders really carry into it (a line-following bot: 24 m/s through the
  // Swells, 30-45 m/s from the Rampart down).

  // ---------------- Zone 0: Knoll ----------------
  rollerRhythm(ctx, -34, { count: 3, wavelength: 16, amp: 0.6, halfW: 30, name: 'Knoll Rollers' });

  // ---------------- Zone 1: The Swells ----------------
  // over the brow and into the first chute: doubles to pump or clear, then three tall banked turns
  rollerRhythm(ctx, -104, { count: 5, wavelength: 22, amp: 1.4, halfW: 22, name: 'Swell Doubles' });
  bermChain(ctx, -228, { turns: 3, turnLen: 82, amp: 12, height: 5.0, halfW: 16, bank: 22, name: 'Bell Berms' });
  carveLine(ctx, -484, { turns: 3, turnLen: 62, amp: 9, height: 4.5, halfW: 13, offset: 34, bank: 18, name: 'Meadow Carve' });
  const swellPump = pumpTrack(ctx, -520, { count: 3, wavelength: 22, amp: 0.5, halfW: 16, name: 'Swell Pump' });
  const swellTable = tabletopJump(ctx, swellPump.z1 - 2, { lip: 2.6, ramp: 13, speed: 22, band: [19, 24], halfW: 7, maxDrop: 6, name: 'Swell Table' });
  const rampartDoubles = rollerRhythm(ctx, swellTable.z1 - 4, { count: 4, wavelength: 22, amp: 1.5, halfW: 14, name: 'Rampart Doubles' });
  // kit: the Bell Gates at the changes of direction (the parapet grind off the line is laid with the
  // verge, below)
  gateSlalom(ctx, -228, { count: 3, spacing: 82, swing: 0, lead: 82, name: 'Bell Gate', chain: 0 });

  // ---------------- Zone 2: The Rampart ----------------
  // The S swings right under the wall. The centre line runs a pump track in the wall's shadow,
  // clears the Rampart Double, then launches off the Rampart Drop: a dressed-stone kicker on the
  // second chute, two-plus seconds of air over the meadow onto a 27 deg landing cut into it, whose
  // run-out carries on down to the aqueduct. The carve line runs wide on the valley side.
  // (tight linked turns: 50 m a turn, 12 m of weave, banked 24 deg: carve hard, snap or slide them)
  carveLine(ctx, -842, { turns: 4, turnLen: 50, amp: 12, height: 5, halfW: 13, offset: -38, bank: 24, name: 'Rampart Carve' });
  const rampartPump = pumpTrack(ctx, Math.min(-770, rampartDoubles.z1 - 4), { count: 6, wavelength: 22, amp: 0.45, halfW: 12, name: 'Rampart Pump Track' });
  const rampartDouble = tabletopJump(ctx, rampartPump.z1 - 6, { lip: 2.8, ramp: 14, speed: 29, band: [26, 31], halfW: 7, double: 1.8, maxDrop: 6, name: 'Rampart Double' });
  const rampartDrop = citadelKicker(ctx, Math.min(-1010, rampartDouble.z1 - 4), { band: [34, 39], runIn: 24, maxDrop: 9, name: 'Rampart Drop' });
  // gates: two on the pump track, one at the Drop's run-in, one on its run-out
  const pumpMid = (rampartPump.z0 + rampartPump.z1) / 2;
  gateSlalom(ctx, -770, {
    count: 4, spacing: 0, swing: 0, name: 'Rampart Gates', chain: 1,
    at: [pumpMid + 33, pumpMid - 33, rampartDrop.z0 + 8, Math.max(rampartDrop.z1 + 12, -1330)],
  });

  // ---------------- Zone 3: Viaduct Gorge ----------------
  // the broken spans are bike gaps: a tap hop clears them at any speed the deck carries (14-34 m/s)
  adaptiveViaduct(ctx, GORGE.z0, {
    x: GORGE.x, spans: 9, depth: 13, halfW: 24, bankSoft: 18, floorBerms: 4, name: 'Aqueduct',
    gaps: [
      { after: 2, len: 12, name: 'Broken Span', points: 250 },
      { after: 5, len: 20, name: 'Fallen Arch', points: 500, updraft: true },
    ],
  });
  // on the wall-walk: 18 m of battlements, cleared on what the bike carries off the ramp at
  // wall-walk speeds (20 m/s and up), no glide
  rampartLeap(ctx, -1502, { gap: 18, clearTo: -1610, name: 'The Leap' });
  const gorgeDoubles = rollerRhythm(ctx, -1800, { count: 4, wavelength: 20, amp: 1.3, halfW: 24, name: 'Gorge Doubles' });
  stepDownJump(ctx, gorgeDoubles.z1 - 12, { lip: 2.4, ramp: 12, speed: 37, band: [34, 40], halfW: 8, drop: 2.6, maxDrop: 8, name: 'Gorge Drop' });

  // ---------------- Zone 4: The Reveal ----------------
  // round the crest wide on the valley side through a berm slalom, then the third chute drops
  // straight onto the Reveal Table: the biggest air on the course, landing toward the Citadel
  bermChain(ctx, -2078, { turns: 3, turnLen: 70, amp: 6, height: 4.0, halfW: 13, bank: 20, name: 'Reveal Berms' });
  // two big tables with broad shoulders: from up the meadow each is a swell of the hill
  tabletopJump(ctx, -2352, { lip: 3.0, ramp: 15, speed: 37, band: [35, 40], halfW: 7, maxDrop: 8, name: 'Reveal Table' });
  // (the vista from -2460 to -2600 is left open: the establishing view and the title card)
  tabletopJump(ctx, -2620, { lip: 2.4, ramp: 13, speed: 24, band: [22, 27], halfW: 7, x: -16, maxDrop: 4, name: 'Citadel Table' });
  gateSlalom(ctx, -2078, { count: 2, spacing: 70, swing: 0, lead: 70, scale: 1.3, name: 'Reveal Slalom', chain: 2 });

  // ---------------- the verge: things beside the line ----------------
  // Laid after every zone has shaped its ground, off the line and clear of every gate's throat and
  // pillars: drystone field walls with hop gaps, twin walls to transfer between, cairns to tap, side
  // hits on the jumps' shoulders and the Rampart Hip. The line never needs any of it; each is a few
  // metres of carve away from it and hands back into it.
  // Zone 1: a field wall down the valley flank of the Swell Doubles, its run-out handing into the
  // Bell Berms; the parapet grind just past the last Bell Gate, its run-in through the gate's throat
  drystoneWall(ctx, -100, { len: 104, offset: -27, gaps: 2, gapLen: 4.5, cairns: true, name: 'Swell Wall' });
  parapetGrindLine(ctx, -496, { len: 34, offset: -12, name: 'First Swell' });
  {
    // a side hit on the valley shoulder of the Swell Table's landing, a cairn beside its lip
    const z = -630, h = spine.heading(z) + 0.14;
    sideHit(ctx, spine.x(z) - 21, z, { lip: 1.5, halfW: 4, rotY: h });
    cairnAt(ctx, spine.x(z - 6) - 27.5, z - 6, 0.3);
  }
  // Zone 2: twin walls on the valley side of the Rampart Pump Track, ending where the Rampart Carve's
  // tight turns begin; a hip on the line between the Rampart Drop's run-out and the gorge, a side
  // hit on its shoulder, and cairns out on both lanes' flanks
  parallelRails(ctx, -754, { len: 68, offset: -25, gap: 2.9, stagger: 6, name: 'Rampart Twins' });
  const hip = hipJump(ctx, -1196, { lip: 2.0, ramp: 12, band: [30, 36], halfW: 7, maxDrop: 7, name: 'Rampart Hip' });
  sideHit(ctx, spine.x(-1184) - 22, -1184, { lip: 1.6, halfW: 4, rotY: spine.heading(-1184) + 0.12 });
  for (const [i, lane] of hip.lanes.entries()) {
    // out past each lane's landing face (left of the left lane, right of the right), on the bank
    // its dig lies back into
    const d = (lane.face![0] + lane.face![1]) / 2, k = i === 0 ? -1 : 1;
    cairnAt(ctx, lane.lipX + lane.gx * d - k * lane.gz * 13, lane.lipZ + lane.gz * d + k * lane.gx * 13, 0.5 * i);
  }
  // Zone 3: a field wall on the wall side of the Gorge Doubles whose run-out hands onto a side hit
  // over the Gorge Drop's shoulder
  drystoneWall(ctx, -1794, { len: 80, offset: 30, gaps: 1, gapLen: 4, cairns: true, name: 'Gorge Wall' });
  sideHit(ctx, spine.x(-1900) + 29, -1900, { lip: 1.4, halfW: 3.8, rotY: spine.heading(-1900) - 0.1 });
  // Zone 4: a short field wall out of the Reveal Berms on the valley side, ending at the Reveal
  // Table's shoulder (the vista beyond -2440 is left as it is)
  drystoneWall(ctx, -2280, { len: 52, offset: -24, gaps: 1, gapLen: 4, cairns: true, name: 'Reveal Wall' });

  // ---------------- Zone 5: Causeway & Gatehouse ----------------
  ctx.alabaster = true;
  for (let i = 0; i < 4; i++) g.add(S.stairs(-30, 9, -2800 - i * 60, -2830 - i * 60, 3));
  g.add(S.hollow(-12, -3100, 44, 7, 2.2));
  // Colonnade: a seated ramp onto a raised span run
  {
    const x = 12, z = -2770;
    const slope = gradeAlong(g.height, x, z, 0, 18);
    const yc = seatOnTerrain(g, { x, z: z - 9, r: 4.6, halfL: 9.6, skirt: 4, slope, bury: 0.12, tag: 'colonnade-ramp' });
    buildRamp(c, x, z, 0, { y: yc - 9 * slope - 0.05, slope, name: 'Colonnade' });
    const colY = (zz: number) => g.height(12, zz) + 3.6;
    const y0 = colY(-2789), y1 = colY(-2933);
    buildAqueduct(c, 12, [[-2789, -2825], [-2825, -2861], [-2861, -2897], [-2897, -2933]], (zz) => y0 + ((zz + 2789) / (-2933 + 2789)) * (y1 - y0), 'Colonnade', { alabaster: true, threadPiers: false });
  }
  {
    const y0 = profile.height(-12, -3010) + 0.5, y1 = profile.height(-12, -3190) + 0.5;
    buildAqueduct(c, -12, [[-3010, -3046], [-3046, -3082], [-3082, -3118], [-3118, -3154], [-3154, -3190]], (zz) => y0 + ((zz + 3010) / (-3190 + 3010)) * (y1 - y0), 'Causeway', { alabaster: true, threadPiers: false });
  }
  seatGate(ctx, -12, -3205, 0, 9, { scale: 1.5, finish: true, name: 'Gatehouse', alabaster: true });
  ctx.alabaster = false;

  // ---------------- the fortress and the escarpment ----------------
  // From the Rampart down the wall carries the frame-01 rhythm: a large turret every fourth bay
  // with slim watch turrets nested at the joints between. The Swells keep the open seven-bay
  // spacing with a watch turret at every other joint. Both heads are buried in the hillside.
  fortressWall(ctx, { rhythm: (z) => (z < -700 ? 4 : 7), watch: (z) => (z < -700 ? 1 : 2) });
  escarpment(ctx, 120, -3700);
  for (const p of c.placements) if (p.z < -2750 && (p.asset === 'aqueduct' || p.asset === 'gate' || p.asset === 'ramp')) p.alabaster = true;

  // the arch stays clear: pieces that still cross a sight line step down, then back
  const arch = megaArch();
  const viewers = lineViewers(spine, g.height, -14, -3190, 60, [-14, 0, 14]);
  revealCliff(c, g.height, viewers, arch.points, { minScale: 0.62, step: 12 });

  rasterise(c, g);
  c.placeHeight = null;
  c.seatReport = auditSeats(c, (x, z) => hf.heightAt(x, z));
  c.reindex();

  // ---------------- course map + sun ceiling ----------------
  paintMap(c, 0, hf.nz, {
    stone: (x, zz) => {
      if (zz > -2748 || zz < -3236 || x > WALL_X - 1) return 0;
      const edge = -46 + (vnoise(x / 7, zz / 7, 4) - 0.5) * 6;
      return ss(edge - 1.5, edge + 1.5, x);
    },
    lineX: c.lineX,
    meanGrade: 0.094,
  });
  bakeSunCeiling(c, c.casters, 0, hf.nz);
  return c;
}

function rasterise(c: Course, g: TerrainComposer) {
  g.rasterise(0, c.hf.nz);
}
