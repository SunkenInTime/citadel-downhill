// The shape of the race: where the track runs, how wide it is and where it splits. Pure numbers, so
// the terrain, the bots, the signs and the off-course rule all read the same line.
// `d` is metres down the hill from the start (along -Z) and x is the world's.

export const RACE = {
  z0: -1240, z1: -3205,
  grade: 0.085,
  riders: 8,
  /** Clean tricks pay this many times the practice boost. */
  trickGain: 2.2,
  /** And a dive onto a downslope keeps this much of the fall as speed. */
  slam: 0.38,
};
export const raceLength = RACE.z0 - RACE.z1;

export interface Track { name: 'main' | 'flow'; from: number; to: number; x: (d: number) => number; half: (d: number) => number }

/** [d, x]: straight between equal x's, an S-bend between different ones. */
const MAIN: readonly (readonly [number, number])[] = [
  [0, -34], [105, -34], [230, -98], [365, -98],
  // (the drop side of the fork runs straight on)
  // (down through Old Town, a street to the right at each square)
  [850, -98], [930, -76], [957, -76], [1037, -54], [1065, -54], [1145, -32], [1200, -32], [1310, -60], [1485, -60], [1600, -40], [1790, -40], [1850, -34], [raceLength, -34],
];
const FLOW: readonly (readonly [number, number])[] = [[385, -98], [520, -28], [545, -28], [680, -98]];

/** Smootherstep: no jump in curvature where a bend begins, so the banking can follow it. */
const ease = (t: number) => t * t * t * (t * (6 * t - 15) + 10);
function follow(knots: readonly (readonly [number, number])[], d: number) {
  if (d <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i++) {
    const [a, xa] = knots[i - 1], [b, xb] = knots[i];
    if (d <= b) return xa + (xb - xa) * ease((d - a) / (b - a));
  }
  return knots[knots.length - 1][1];
}
const smooth = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

export const tracks: readonly Track[] = [
  { name: 'main', from: -80, to: raceLength + 60, x: d => follow(MAIN, d),
    // The width the ground is shaped to. Nothing stops anybody riding wider.
    half: d => 19 - 5.5 * smooth(60, 130, d) - 5 * smooth(390, 430, d) * smooth(690, 650, d) - 8.5 * smooth(735, 750, d) * smooth(1190, 1172, d) + 3.5 * smooth(1800, 1880, d) },
  { name: 'flow', from: 385, to: 680, x: d => follow(FLOW, d), half: () => 9.5 },
];
export const fork = { from: 385, to: 680 };

/** dx per metre down the hill. */
export const trackSlope = (t: Track, d: number) => (t.x(d + 1) - t.x(d - 1)) / 2;
/** How sharply it bends, as d2x/dd2. Positive bends toward +X. */
export const trackBend = (t: Track, d: number) => (t.x(d + 5) - 2 * t.x(d) + t.x(d - 5)) / 25;

/** The branch nearest to (x, d), and how far across it that is: `w` metres square to the track, + right. */
export function nearest(x: number, d: number) {
  let best = tracks[0], w = Infinity;
  for (const t of tracks) {
    if (d < t.from || d > t.to) continue;
    const across = (x - t.x(d)) / Math.hypot(1, trackSlope(t, d));
    if (Math.abs(across) - t.half(d) < Math.abs(w) - best.half(d)) { w = across; best = t; }
  }
  return { track: best, w };
}
/** Metres past the edge of the riding surface. Negative on it. */
export function offTrack(x: number, z: number) {
  const d = RACE.z0 - z, { track, w } = nearest(x, d);
  return Math.abs(w) - track.half(d);
}

/** Each rider's place on the start line. Slot 0 is by the centre and later slots fan outwards. */
export function gridSlot(slot: number) {
  const k = slot % RACE.riders;
  return { x: tracks[0].x(0) + (k % 2 ? 1 : -1) * (1.9 + 3.8 * Math.floor(k / 2)), z: RACE.z0, heading: 0 };
}

export const raceSections = [
  { name: 'Scramble', d: 0 },
  { name: 'First Bend', d: 105 },
  { name: 'High and Low', d: 235 },
  { name: 'The Fork', d: 375 },
  { name: 'Old Town', d: 690 },
  { name: 'The Needle', d: 1185 },
  { name: 'Falling Road', d: 1330 },
  { name: 'The Rail', d: 1490 },
  { name: 'Gatehouse', d: 1790 },
] as const;
