// Adaptive quality profile: desktop runs the exact full-detail look; phones and tablets use a
// TBDR-friendly profile that cuts resolution-independent compute threads (~4x), triangle count
// (~6-8x), on-chip MSAA/MRT tile memory (96 -> 12 B/px), VRAM (~4x) and cape CPU substeps while
// preserving the exact art direction (palette, meadow feel, mossy ramparts, shadows, bloom, cape).
//
// Override with `?quality=mobile` or `?quality=desktop` for testing on any device.
import { GI, MOTION_BLUR } from './giLook';
import { MEADOW, POST, SHADOW } from './look';
import { tweak } from '../debug/tweak';

function detectMobile(): boolean {
  if (typeof window === 'undefined') return false;
  const q = new URLSearchParams(window.location.search).get('quality');
  if (q === 'mobile' || q === 'low') return true;
  if (q === 'desktop' || q === 'high') return false;
  const coarse = window.matchMedia?.('(hover: none) and (pointer: coarse)').matches ?? false;
  const ua = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  return coarse || ua;
}

const MOBILE = detectMobile();
const giOn = tweak('gi', MOBILE ? 0 : GI.enabled) > 0.5;
const mbOn = tweak('mb', MOBILE ? 0 : MOTION_BLUR.enabled) > 0.5;

export const QUALITY = {
  mobile: MOBILE,
  /** MSAA sample count for the scene pass (WebGPU permits 1 or 4). */
  msaa: MOBILE ? 1 : POST.msaa,
  /** Screen-space GTAO + one-bounce GI (needs `nrm` + `gbuf` MRT). */
  gi: giOn ? 1 : 0,
  /** Two-pass velocity speed blur (needs `gbuf` MRT). */
  motionBlur: mbOn ? 1 : 0,
  /** Whether the scene pass attaches auxiliary MRT targets (`gbuf` / `nrm`). */
  useMrt: giOn || mbOn,

  meadow: {
    /** Per-layer tuft/flower compute count multipliers. */
    heroScale: MOBILE ? 0.35 : 1,
    bladeScale: MOBILE ? 0.3 : 1,
    farScale: MOBILE ? 0.25 : 1,
    ridgeScale: MOBILE ? 0.25 : 1,
    flowerScale: MOBILE ? 0.25 : 1,
    /** Segment counts per blade (mobile keeps curved blades without exploding tris if indirect-first-instance is absent). */
    heroSegs: MOBILE ? 3 : 5,
    heroFarSegs: MOBILE ? 2 : 3,
    bladeSegs: MOBILE ? 2 : 3,
    bladeFarSegs: MOBILE ? 1 : 2,
    farSegs: MOBILE ? 1 : 2,
    /** Slight blade width compensation on mobile so sparser tufts read equally lush. */
    widthScale: MOBILE ? 1.25 : 1,
    /** GrassShells stack depth (Beer-Lambert optical depth auto-scales for identical canopy opacity). */
    shellLayers: MOBILE ? 4 : MEADOW.shellLayers,
    shellFarLayers: MOBILE ? 2 : 4,
    /** Toroidal MeadowCache texture resolution (512 on mobile = 4x less VRAM & compute). */
    cacheSize: MOBILE ? 512 : 1024,
  },

  wallMoss: {
    densityScale: MOBILE ? 0.45 : 1,
    radiusScale: MOBILE ? 1.3 : 1,
    windowCushion: MOBILE ? 200 : 340,
    windowTuft: MOBILE ? 110 : 220,
    nearLod: MOBILE ? 42 : 95,
    lodDist: MOBILE ? ([22, 50, 95] as const) : ([38, 82, 145] as const),
    lod3Cap: MOBILE ? 16384 : 49152,
    lod3Slots: MOBILE ? 6 : 8,
    drapeCap: MOBILE ? 768 : 1536,
    tuftCap: MOBILE ? 2048 : 4096,
  },

  shadow: {
    dynamicSize: MOBILE ? 1024 : SHADOW.dynamicSize,
    wideSize: MOBILE ? 1024 : SHADOW.wideSize,
    citadelSize: MOBILE ? 2048 : SHADOW.citadelSize,
    taps: MOBILE ? 4 : SHADOW.taps,
    groundTaps: MOBILE ? 3 : SHADOW.groundTaps,
    bladeTaps: MOBILE ? 2 : SHADOW.bladeTaps,
    wideTaps: MOBILE ? 3 : SHADOW.wideTaps,
  },

  /** Distant horizon pine stride & width compensation. */
  spruceStep: MOBILE ? 2 : 1,
  spruceWidthScale: MOBILE ? 1.2 : 1,

  /** Cloth simulation pacing (prevents fixed-timestep spiral of death on slower mobile JS cores). */
  cape: {
    hz: MOBILE ? 90 : 120,
    substeps: 2,
    iterations: MOBILE ? 3 : 5,
    maxStepsPerFrame: MOBILE ? 2 : 6,
  },
} as const;
