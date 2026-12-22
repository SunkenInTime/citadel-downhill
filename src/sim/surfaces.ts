import { clamp, dampRate } from '../core/math';
import { PHYS } from '../config/tuning';
import type { Course } from '../world/Course';
import { surfaces, type Surface } from '../world/course/surfaces';
import type { RiderState } from './RiderState';

type Note = (message: string, missed?: boolean) => void;

// A belt drags the tyres with it. Ice lets gravity pull the bike down the
// bank. Dry tyres bite again over a short distance, or a hop carries the
// full sideways velocity into the air. Integrate this with the normal
// movement so collisions, landing prediction and the camera see it too.
export function skid(s: RiderState, tread: Surface | undefined, dt: number) {
  if (tread?.kind === 'belt') return s.skidX + clamp(tread.setting - s.skidX, -48 * dt, 48 * dt);
  if (tread?.kind === 'ice') {
    const grip = tread.setting / 100;
    const downhill = s.nx * PHYS.G * PHYS.gravRush * (1 - grip);
    return dampRate(s.skidX, 0, grip, dt) + downhill * dt;
  }
  return s.skidX - clamp(s.skidX, -18 * dt, 18 * dt);
}

function reset(m: Surface) {
  m.started = -1;
  m.velocity = 0;
  m.touching = m.fell = m.exited = false;
  for (const { deck, y } of m.boards) {
    deck.y0 = y;
    deck.slope = m.grade + (m.kind === 'seesaw' ? m.setting / deck.len : 0);
  }
}

export function resetSurfaces(c: Course, fromZ: number) {
  for (const m of surfaces(c)) if (m.z <= fromZ && (!m.shared || fromZ === Infinity)) reset(m);
}

// A rider on the far side applies torque proportional to the lever arm. A light
// return spring resets the plank once unloaded. The collision deck is also the mesh pose.
function seesaw(m: Surface, s: RiderState, dt: number, note: Note) {
  const { deck } = m.boards[0];
  const lever = deck.z - s.z;
  const on = s.mode === 'ground' && Math.abs(s.x - deck.x) <= deck.halfW && Math.abs(lever) <= deck.len &&
    Math.abs(s.y - deck.y0 - lever * deck.slope) < 0.05;
  if (!on && !m.touching && m.started < 0) return;
  if (on && !m.touching) {
    m.started = s.runTime;
    note('Yellow stripe · pivot');
  }
  const limit = m.setting / deck.len;
  const tilt = deck.slope - m.grade;
  if (m.touching && !on && s.mode === 'air') {
    // Take the velocity of the moving surface into flight, including a hop off the plank.
    s.vy += lever * m.velocity;
  }
  // A fast rider spends less than half a second on the far half. Tip
  // within that window, then let the empty board spring back gently.
  const torque = on ? -17 * lever / deck.len : 3.2 * (limit - tilt);
  m.velocity = clamp(m.velocity + (torque - 2.3 * m.velocity) * dt, -1.4, 1.4);
  const next = clamp(tilt + m.velocity * dt, -limit, limit);
  if (next === limit || next === -limit) m.velocity = 0;
  deck.slope = m.grade + next;
  if (on) {
    s.y += (next - tilt) * lever;
    s.ny = 1 / Math.hypot(1, deck.slope);
    s.nz = deck.slope * s.ny;
    if (next === -limit && !m.fell) {
      note('Board tipped down');
      m.fell = true;
    }
  } else if (m.touching && lever > 0) {
    note('Exit slope  ' + Math.round(Math.atan(tilt) * 180 / Math.PI) + '°');
  }
  m.touching = on;
}

export function panelDelay(m: Surface, i: number, t: number) {
  return m.started < 0 ? Infinity : m.started + 0.18 + (i * m.length / m.boards.length) / m.setting - t;
}

/** Put every panel where it has fallen to by race time `t`. */
function dropPanels(m: Surface, t: number) {
  for (let i = 0; i < m.boards.length; i++) {
    const { deck, y } = m.boards[i];
    const fall = Math.max(0, -panelDelay(m, i, t));
    deck.y0 = y - Math.min(5, PHYS.G * fall * fall * 0.5);
  }
}

function collapse(m: Surface, s: RiderState, d: number, over: boolean, note: Note) {
  const top = m.base + d * m.grade;
  if (m.started < 0) {
    if (!over || s.mode !== 'ground' || s.y < top - 0.1) return;
    m.started = s.runTime;
    note('Panels dropping · keep moving');
  }
  dropPanels(m, s.runTime);
  if (over && !m.fell && s.y < top - 1.4) {
    m.fell = true;
    note('Fell through · carry more speed or hop', true);
  }
  if (!m.exited && d >= m.length) {
    m.exited = true;
    if (!m.fell && Math.abs(s.x - m.x) <= m.halfW) note('Crossed in ' + (s.runTime - m.started).toFixed(2) + ' s');
  }
}

export function stepSurfaces(c: Course, s: RiderState, dt: number, note: Note) {
  for (const m of surfaces(c)) {
    const d = m.z - s.z;
    if (d < -8 && m.started >= 0 && !m.shared) reset(m);
    if (m.kind === 'seesaw') { seesaw(m, s, dt, note); continue; }
    const over = d >= 0 && d < m.length && Math.abs(s.x - m.x) <= m.halfW;
    if (m.kind === 'collapse') { collapse(m, s, d, over, note); continue; }
    const on = over && s.mode === 'ground';
    if (on && !m.touching) {
      m.started = s.runTime;
      note(m.kind === 'ice' ? 'Tyre grip  ' + m.setting + '%' : 'Belt moving ' + (m.setting > 0 ? 'right' : 'left'));
    }
    if (m.touching && !over && s.mode === 'ground') {
      const dx = s.x - m.x;
      note(Math.abs(dx) < 0.5 ? 'Straight exit' :
        'Exit  ' + Math.abs(dx).toFixed(1) + ' m ' + (dx > 0 ? 'right' : 'left'));
    }
    m.touching = on;
  }
}
