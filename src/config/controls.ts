// Default bindings (GAME_DESIGN §2.2). Codes are KeyboardEvent.code values.
//
// Keyboard: W pedals (nothing pedals for you), S brakes and, with A / D, kicks the rear out into a
// slide. Shift is the attack stance: crouch to pump a back-side, stand tall into the next face.
// Space is the hop (hold to preload, let go to pop). The right hand has the two trick buttons:
// the left mouse button (or J) + a direction is the trick in hand, the right mouse button (or K) +
// a direction flies a spin or a flip. E / F still work for anyone who learned them. In the air
// W / S lean the bike nose down / nose up to meet the landing.
export const KEYS = {
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  up: ['KeyW', 'ArrowUp'],
  down: ['KeyS', 'ArrowDown'],
  heavy: ['ShiftLeft', 'ShiftRight'],
  light: ['Space'],
  trick: ['KeyJ', 'KeyE'],
  style: ['KeyK', 'KeyF'],
  restart: ['KeyR'],
  backToGate: ['Backspace'],
  camera: ['KeyC'],
  hud: ['KeyH'],
  pause: ['Escape'],
  // The light action also accepts menus. Binding Space twice would accept two screens.
  confirm: ['Enter'],
} as const;

export type Action = keyof typeof KEYS;

/** Mouse buttons (MouseEvent.button) that drive an action during a run: left the trick, right the spin / flip. */
export const MOUSE: Partial<Record<number, Action>> = { 0: 'trick', 2: 'style' };

/**
 * Gamepad, standard mapping. Triggers are the bike: RT pedals and LT brakes (and slides), both
 * analog. The left stick steers and, in the air, leans. LB or B crouches (pump / attack stance),
 * A hops and glides, X is the trick button and Y the style button (spins, flips, the bell).
 * The right stick is the rider's weight: pull it down to crouch and preload, flick it up to hop,
 * and throw it sideways in the air to whip the bike under you (the left stick still steers the arc).
 */
export const PAD = {
  light: [0],
  heavy: [4, 1],
  trick: [2],
  style: [3],
  restart: [8],
  pause: [9],
  camera: [10],
  backToGate: [14],
  hud: [15],
  /** Analog triggers (button index; `.value` is the travel). */
  pedalButton: 7,
  brakeButton: 6,
  /** Menus: d-pad up / down. */
  menuUp: 12,
  menuDown: 13,
  /** Sticks: [x, y] axis indices. */
  steerAxes: [0, 1],
  weightAxes: [2, 3],
  /** Stick deadzone, and the response curve's exponent (1 = linear; above 1 is finer near centre). */
  deadzone: 0.16,
  steerCurve: 1.4,
  /** Trigger travel below this is rest. */
  triggerDeadzone: 0.06,
  /** Right stick: past `weightDown` (pulled back) is the crouch; a flick up past `weightUp` within `flickWindow` ms of it is the hop. */
  weightDown: 0.5,
  weightUp: 0.35,
  flickWindow: 220,
  /** Right stick X is the whip only while it beats this share of the stick's Y (a pull or a flick is not a whip). */
  whipDominance: 0.8,
} as const;

/**
 * Touch: the left thumb is a floating stick that stands in for W A S D (it appears wherever the
 * thumb lands and follows a thumb that drags past its rim), the right thumb has the four buttons.
 * Stick up pedals and down brakes, so down-and-sideways is the power-slide and, in the air, the
 * stick picks the trick's direction exactly as the keys do.
 */
export const TOUCH = {
  /** Stick throw, css px from its centre to the rim. */
  radius: 56,
  /** Share of the throw around the centre that is rest. */
  deadzone: 0.14,
  /** Sideways throw at which the steer is full, and its response exponent (above 1 is finer near centre). */
  steerFull: 0.76,
  steerCurve: 1.25,
  /** Up / down throw where the pedal or brake starts, and where it is fully in: the band between -pedalFrom and +pedalFrom is steering alone. */
  pedalFrom: 0.28,
  pedalFull: 0.65,
  /** Milliseconds of buzz when a button goes down (where the device has a motor). */
  buzz: 8,
} as const;
