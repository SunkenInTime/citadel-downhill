// Where everything on Crown Island is. Metres; x is east, d is how far down the island (world z = -d).
export const TOP = 200;
export const outline = [[-60, -230], [60, -235], [150, -190], [215, -90], [250, 40], [290, 180], [330, 330], [355, 500], [350, 660], [325, 800], [290, 920], [250, 1030], [170, 1085], [128, 1064], [-128, 1064], [-160, 1078], [-270, 1062], [-345, 960], [-385, 820], [-395, 640], [-380, 460], [-345, 300], [-300, 150], [-255, 10], [-190, -120], [-130, -200]];
/** Height down the middle of the island: [d, y]. */
export const spine = [[-240, 210], [-120, 220], [-60, 202], [50, 199], [82, 188], [150, 170], [400, 128], [440, 122], [600, 100], [640, 95], [810, 67], [845, 60], [955, 7], [1064, 5]];

/** A road from round bends: [x, d, radius, way], way +1 turning toward the west coast's side first. The
 * straights between them follow. Every bend is one the bike can hold at speed (the web race's
 * tightest is 49 m). */
function road(start, bends, end) {
  const pts = [start], TAU = Math.PI * 2; let from = start;
  bends.forEach(([x, d, r, way], i) => {
    const next = bends[i + 1], inA = touch(from, [x, d, r, way]), out = next ? between([x, d, r, way], next)[0] : leave([x, d, r, way], end);
    let a = Math.atan2(inA[1] - d, inA[0] - x), sweep = ((Math.atan2(out[1] - d, out[0] - x) - a) * way) % TAU; if (sweep < 0) sweep += TAU;
    const n = Math.max(2, Math.ceil((sweep * r) / 14)); for (let k = 0; k <= n; k++) pts.push([x + Math.cos(a + (way * sweep * k) / n) * r, d + Math.sin(a + (way * sweep * k) / n) * r]);
    if (next) { from = { on: between([x, d, r, way], next)[1] }; const p = pts[pts.length - 1], q = from.on, l = Math.hypot(q[0] - p[0], q[1] - p[1]), m = Math.floor(l / 40); for (let k = 1; k < m; k++) pts.push([p[0] + ((q[0] - p[0]) * k) / m, p[1] + ((q[1] - p[1]) * k) / m]); }
  });
  pts.push(end); return pts;
}
/** Where a straight from (or to) a point meets a bend. */
const touch = (p, [x, d, r, way]) => { if (p.on) return p.on; const l = Math.hypot(p[0] - x, p[1] - d), t = Math.atan2(p[1] - d, p[0] - x) + way * Math.acos(Math.min(1, r / l)); return [x + Math.cos(t) * r, d + Math.sin(t) * r]; };
const leave = (c, p) => touch(p, [c[0], c[1], c[2], -c[3]]);
/** The straight from one bend to the next: where it leaves, where it arrives. */
function between([x, d, r, way], [X, D, R, Way]) {
  const l = Math.hypot(X - x, D - d), at = Math.atan2(D - d, X - x), same = way === Way, off = Math.acos((same ? r - R : r + R) / l), a = at - way * off, b = same ? a : a + Math.PI;
  return [[x + Math.cos(a) * r, d + Math.sin(a) * r], [X + Math.cos(b) * R, D + Math.sin(b) * R]];
}

/** Ridden trails. pts: [x, d]. half: half width. */
export const trails = {
  easy: { half: 6.2, name: 'Royal Road', pts: road([-32, 40], [[-86, 66, 50, 1], [-232, 226, 52, -1], [-112, 345, 49, 1], [-262, 531, 58, -1], [-90, 638, 49, 1], [-232, 824, 58, -1], [-98, 946, 48, 1]], [-50, 990]) },
  jumps: { half: 6, name: 'Dragon Run', pts: [[0, 40], [2, 80], [9, 160], [17, 240], [23, 310], [24, 360], [24, 420], [24, 620], [24, 840], [20, 960], [10, 1000]] },
  sky: { half: 5, name: 'Cloud Line', pts: [[32, 40], [34, 60], [38, 74]] },
};
/** Jumps on Dragon Run: d of the lip, which ramp, how long the hollow after it is. */
export const canyon = { d0: 397, d1: 441, perch: 420 };
export const jumps = [
  { d: 112, kind: 'M', gap: 24 }, { d: 300, kind: 'M', gap: 26 },
  { d: 394, kind: 'L', gap: 0 }, 
  // Onto the first roof. At 24 to 27 m/s it carries right over the village.
  { d: 620, kind: 'S', gap: 0 }, { d: 846, kind: 'L', gap: 0 },
];
export const kickers = { S: { half: 4, len: 9, lip: 2 }, M: { half: 5, len: 12, lip: 2.8 }, L: { half: 6, len: 15, lip: 4.2 } };
export const lake = { x: -160, d: 214, r: 40, drop: 5 };
/** The river out of the lake, and the canyon it cuts. [x, d, half width, depth below the rim]. */
export const river = [[-122, 226, 4, 4], [-60, 262, 5, 9], [-28, 318, 7, 15], [-16, 380, 12, 22], [4, 412, 15, 26], [60, 420, 15, 28], [130, 432, 15, 26], [215, 470, 14, 24], [290, 512, 14, 26], [380, 545, 16, 26]];
/** A side valley the Royal Road crosses on a viaduct. */
export const gully = [[-146, 500, 10, 8], [-146, 560, 20, 20], [-146, 600, 22, 24], [-140, 660, 14, 14], [-140, 710, 8, 3]];
export const viaduct = { x0: -194, x1: -98, d: 589, bays: 6 };
/** The dragon lies along Dragon Run; d is where its rib cage starts. Its frame leans with the hill. */
export const dragon = { x: 24, d: 506, from: 474, to: 598, spine: [[-26, 1.0], [-12, 4.5], [0, 8.2], [14, 10.6], [32, 11.4], [50, 11.0], [62, 9.6]] };
export const village = { x: 24, rows: [648, 684, 720, 756, 792], from: 620, to: 830, ledge: 633, cut: 5.2 };
export const plaza = { x0: -122, x1: 122, d0: 962, d1: 1060, y: 5 };
