import { hash2, vnoise } from '../core/rng';

// Cells only decide which streaming window owns a formation. Neighbours
// evaluate the same displaced boundary, even across a chunk or a restart.
export const CLIFF_STEP = 58;
export const cliffCell = (z: number) => Math.round(-z / CLIFF_STEP);

export function formation(seed: number, k: number) {
  const sample = (channel: number) => hash2(k, channel, seed);
  const boundary = (i: number) => (i - 0.5) * CLIFF_STEP + (hash2(i, 0, seed) - 0.5) * 28;
  const a = boundary(k), b = boundary(k + 1);
  const z = -(a + b) / 2;
  // The same bed runs through several neighbouring pieces. Sample smaller
  // faults along it to break out individual shoulders, fins and saddles.
  const field = (length: number, channel: number) => vnoise(-z / length, channel, seed);
  const uplift = field(262, 14) * 0.64 + field(103, 89) * 0.36;
  const rise = Math.min(1, Math.max(0, (uplift - 0.23) / 0.55));
  const relief = rise * rise * (3 - 2 * rise);
  const bedding = field(172, 90);
  const lean = field(198, 91) * 2 - 1;
  const wet = field(193, 92);
  const rubble = field(122, 93);
  return {
    z, width: b - a, relief, bedding, lean, wet, rubble,
    height: 0.5 + 0.67 * relief + (sample(6) - 0.5) * 0.24,
    hasSpur: sample(16) < 0.1 + rubble * 0.63,
  };
}

// Each stretch drains at the strongest spring in its neighbourhood. No
// course-wide list or previous random draw is needed to decide ownership.
export function springAt(seed: number, k: number) {
  const score = (i: number) => {
    const f = formation(seed, i);
    return f.wet * 0.45 + hash2(i, 81, seed) * 0.55 + f.relief * 0.08;
  };
  const value = score(k);
  if (value < 0.55) return false;
  for (let n = 1; n <= 3; n++) {
    if (score(k - n) >= value || score(k + n) > value) return false;
  }
  return true;
}
