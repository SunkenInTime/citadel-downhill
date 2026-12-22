/** One colour per slot: the rival's cape, name tag and dot on the progress line. */
export const RIVAL_COLORS = [0xf2b134, 0xe4573d, 0x2fb390, 0xb565e8, 0xf07fb4, 0x3f8cf0, 0xf3f0e4, 0x8fce3c];
export const css = (slot: number) => '#' + RIVAL_COLORS[slot % RIVAL_COLORS.length].toString(16).padStart(6, '0');
