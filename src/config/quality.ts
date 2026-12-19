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
  /**
   * Single-sample scene pass + FXAA by default across all devices: drops scene framebuffer tile
   * memory from 96 B/px (4x MSAA + 3 MRTs) to 16 B/px (RGBA16F + D32F + RGBA8 turf mask) so
   * Apple Silicon TBDR stays on-chip and integrated GPUs stop choking on MSAA/MRT bandwidth while
   * keeping full GI, speed blur, bloom and anti-aliased edges. Override with `?debug=1&t.msaa=4`.
   */
  msaa: Math.round(tweak('msaa', 1)),
  /** Screen-space GTAO + one-bounce GI (reconstructs world pos & facet normals from D32F depth). */
  gi: giOn ? 1 : 0,
  /** Two-pass velocity speed blur (reconstructs world pos from D32F depth + turf mask). */
  motionBlur: mbOn ? 1 : 0,
  /** Whether the scene pass attaches the lightweight 8-bit turf mask MRT (`mask`). */
  useMrt: giOn || mbOn,

  meadow: {
    /** Per-layer tuft/flower compute count multipliers (paired with width compensation for identical lushness). */
    heroScale: MOBILE ? 0.35 : 0.78,
    bladeScale: MOBILE ? 0.3 : 0.72,
    farScale: MOBILE ? 0.25 : 0.62,
    ridgeScale: MOBILE ? 0.25 : 0.65,
    flowerScale: MOBILE ? 0.45 : 1,
    /** Segment counts per blade: 3/2 near and 1-tri strokes beyond 10 m cut ~60% of blade geometry with identical silhouettes. */
    heroSegs: MOBILE ? 2 : 3,
    heroFarSegs: MOBILE ? 1 : 2,
    bladeSegs: MOBILE ? 2 : 2,
    bladeFarSegs: 1,
    farSegs: 1,
    /** Blade width compensation so leaner tuft counts read equally dense without sub-pixel sparkle. */
    widthScale: MOBILE ? 1.28 : 1.15,
    /** GrassShells stack depth (Beer-Lambert optical depth auto-scales for identical canopy opacity at half the overdraw). */
    shellLayers: MOBILE ? 3 : 4,
    shellFarLayers: 2,
    /** Toroidal MeadowCache texture resolution (512 on mobile = 4x less VRAM & compute). */
    cacheSize: MOBILE ? 512 : 1024,
  },

  wallMoss: {
    densityScale: MOBILE ? 0.45 : 1,
    radiusScale: MOBILE ? 1.3 : 1,
    windowCushion: MOBILE ? 180 : 280,
    windowTuft: MOBILE ? 110 : 220,
    nearLod: MOBILE ? 36 : 45,
    lodDist: MOBILE ? ([18, 44, 88] as const) : ([24, 58, 115] as const),
    lod3Cap: MOBILE ? 12288 : 32768,
    lod3Slots: MOBILE ? 8 : 10,
    drapeCap: MOBILE ? 384 : 768,
    tuftCap: MOBILE ? 1024 : 2048,
    growBudgetMs: 1.0,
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
