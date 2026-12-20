// Dynamic resolution scaling (DRS): detects the active WebGPU device tier & viewport pixel load,
// calibrates against a real culled warm-up frame, and adapts the drawing buffer resolution in
// closed loop during play while keeping the DOM HUD at native crispness.
//
// URL controls:
//   ?res=auto          default dynamic resolution scaling
//   ?res=0.45..1.0     fixed resolution scale (e.g. ?res=0.75)
//   ?drs=0 | ?res=1    lock to 1.0x CSS pixels (baseline)
//   ?targetFps=60|120  override inferred display refresh target
import type { WebGPURenderer } from 'three/webgpu';
import { QUALITY } from '../config/quality';

export type DeviceTier = 'discrete' | 'apple' | 'integrated' | 'mobile' | 'software' | 'unknown';

export interface ResolutionTelemetry {
  scale: number;
  width: number;
  height: number;
  cssWidth: number;
  cssHeight: number;
  targetFps: number;
  gpuMs: number | null;
  gpuRenderMs: number | null;
  gpuComputeMs: number | null;
  timestampsReliable: boolean;
  deviceTier: DeviceTier;
  gpuName: string;
  mode: 'auto' | 'fixed';
  resizes: number;
}

interface DeviceProfile {
  tier: DeviceTier;
  gpuName: string;
  /** Starting pixel ceiling (CSS pixels * scale^2) before warm-up calibration refines it. */
  initialMaxPixels: number;
  /** Lowest allowed linear scale for the hard 60 FPS floor. */
  minScale: number;
  /** Lowest allowed linear scale under severe GPU starvation (< 30 FPS). */
  emergencyMinScale: number;
  /** Minimum rendered pixel height floor (never crushed below this unless viewport is smaller). */
  minHeight: number;
}

const SCALE_LADDER = [0.40, 0.45, 0.50, 0.55, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85, 0.90, 0.95, 1.00] as const;

const MIN_BUFFER_W = 320;
const MIN_BUFFER_H = 180;

interface AdapterInfoLike {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
  isFallbackAdapter?: boolean;
}

function readAdapterInfo(renderer: WebGPURenderer): AdapterInfoLike | null {
  const backend = renderer.backend as unknown as {
    device?: { adapterInfo?: AdapterInfoLike };
    adapter?: { info?: AdapterInfoLike };
  };
  return backend.device?.adapterInfo ?? backend.adapter?.info ?? null;
}

function classifyDevice(info: AdapterInfoLike | null): DeviceProfile {
  const vendor = (info?.vendor ?? '').trim();
  const arch = (info?.architecture ?? '').trim();
  const dev = (info?.device ?? '').trim();
  const desc = (info?.description ?? '').trim();
  const raw = [vendor, arch, dev, desc].filter(Boolean).join(' ');
  const gpuName = desc || [vendor, arch, dev].filter(Boolean).join(' ') || 'unknown';

  if (info?.isFallbackAdapter || /swiftshader|llvmpipe|softpipe|basic render|warp/i.test(raw)) {
    return { tier: 'software', gpuName, initialMaxPixels: 0.42e6, minScale: 0.40, emergencyMinScale: 0.40, minHeight: 270 };
  }
  if (QUALITY.mobile) {
    return { tier: 'mobile', gpuName, initialMaxPixels: 1.40e6, minScale: 0.50, emergencyMinScale: 0.45, minHeight: 270 };
  }

  const isDiscrete = /nvidia|geforce|rtx|gtx|quadro|radeon\s*rx|radeon\s*pro|arc\s*[ab]\d|rtx\s*a\d/i.test(raw);
  if (isDiscrete) {
    return { tier: 'discrete', gpuName, initialMaxPixels: 3.70e6, minScale: 0.50, emergencyMinScale: 0.45, minHeight: 480 };
  }

  const isApple = vendor.toLowerCase() === 'apple' || /\bapple\b|metal/i.test(raw);
  if (isApple) {
    return { tier: 'apple', gpuName, initialMaxPixels: 3.70e6, minScale: 0.50, emergencyMinScale: 0.45, minHeight: 480 };
  }

  const isIntegrated = /intel|uhd|iris|xe\s*graphics|gen-\d|xe-lp|gcn-|renoir|lucienne|cezanne|barcelo|rembrandt|phoenix|hawk\s*point|strix|vega|radeon\(tm\)\s*graphics|radeon\s+graphics|adreno|mali|powervr|immortalis|qualcomm|\barm\b/i.test(raw);
  if (isIntegrated) {
    return { tier: 'integrated', gpuName, initialMaxPixels: 1.05e6, minScale: 0.45, emergencyMinScale: 0.40, minHeight: 360 };
  }

  // Privacy-masked / generic adapter (e.g. Safari, Firefox, or Linux RADV exposing only vendor+arch):
  // start near 1080p ceiling and let the culled warm-up probe + closed loop refine to this exact GPU.
  const cores = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 0) : 0;
  const mem = typeof navigator !== 'undefined' ? ((navigator as unknown as { deviceMemory?: number }).deviceMemory || 0) : 0;
  const weakHint = (cores > 0 && cores <= 4) || (mem > 0 && mem <= 4);
  return {
    tier: 'unknown',
    gpuName,
    initialMaxPixels: weakHint ? 1.15e6 : 2.10e6,
    minScale: 0.50,
    emergencyMinScale: 0.45,
    minHeight: 432,
  };
}

function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function percentile(values: readonly number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.floor(s.length * p)));
  return s[idx];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class ResolutionScaler {
  readonly mode: 'auto' | 'fixed';
  readonly profile: DeviceProfile;
  readonly hasTimestamps: boolean;
  private readonly targetFpsOverride: number | null;
  private scaleIdx: number;
  private fixedScale: number;
  private cssW = 1920;
  private cssH = 1080;
  private renderW = 1920;
  private renderH = 1080;
  private resizes = 0;

  // Frame / GPU rolling windows
  private wallWindow: number[] = [];
  private cadenceWindow: number[] = [];
  private gpuWindow: number[] = [];
  private lastGpuRenderMs: number | null = null;
  private lastGpuComputeMs: number | null = null;
  private lastGpuTotalMs: number | null = null;
  /**
   * Apple Metal TBDR drivers overlap concurrent render/compute encoders, so summing per-pass
   * timestamp durations can report 3x-5x the real wall frame time. When detected, we automatically
   * switch to the wall-time control path so overlapped sums never over-downscale.
   */
  private timestampsReliable: boolean;
  private overlapStrikes = 0;
  private detectedTargetFps = 60;

  // Adaptation pacing & anti-thrashing
  private lastChangeAt = 0;
  private framesSinceChange = 0;
  private upBackoffMs = 3500;
  /** Optional hook invoked if GPU timestamps prove unreliable so Pipeline stops issuing mapAsync readbacks. */
  onTimestampsDisabled?: () => void;
  private pendingDownCheck: { prevIdx: number; beforeMs: number; usingGpu: boolean } | null = null;
  private floorLock: { idx: number; untilMs: number } | null = null;
  private fallbackProbeAt = 0;

  constructor(renderer: WebGPURenderer) {
    this.profile = classifyDevice(readAdapterInfo(renderer));
    // Apple Metal TBDR drivers overlap concurrent pass timestamps (3-5x wall time) and mapAsync
    // readbacks can stall the main thread for 130-216 ms on macOS — skip timestamp queries on Apple.
    this.hasTimestamps = this.profile.tier !== 'apple' && renderer.hasFeature('timestamp-query');
    this.timestampsReliable = this.hasTimestamps;

    const params = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
    const resParam = params?.get('res')?.trim().toLowerCase() ?? null;
    const drsParam = params?.get('drs')?.trim().toLowerCase() ?? null;
    const shotParam = params?.get('shot');
    const fpsParam = params?.get('targetFps');

    const parsedFps = fpsParam ? Number(fpsParam) : NaN;
    this.targetFpsOverride = Number.isFinite(parsedFps) && parsedFps >= 30 && parsedFps <= 240 ? parsedFps : null;
    if (this.targetFpsOverride) this.detectedTargetFps = this.targetFpsOverride;

    let fixed: number | null = null;
    if (resParam && resParam !== 'auto') {
      if (resParam === 'native' || resParam === 'full') fixed = 1.0;
      else {
        const n = Number(resParam);
        if (Number.isFinite(n) && n > 0) fixed = clamp(n, 0.35, 1.0);
      }
    } else if (drsParam === '0' || drsParam === 'false' || drsParam === 'off') {
      fixed = 1.0;
    } else if (shotParam) {
      // Deterministic ground-truth verification stills run at native resolution unless ?res= overrides.
      fixed = 1.0;
    }

    if (fixed !== null) {
      this.mode = 'fixed';
      this.fixedScale = fixed;
      this.scaleIdx = this.nearestLadderIndex(fixed);
    } else {
      this.mode = 'auto';
      this.fixedScale = 1.0;
      const w = typeof innerWidth === 'number' ? innerWidth : 1920;
      const h = typeof innerHeight === 'number' ? innerHeight : 1080;
      this.cssW = Math.max(1, w);
      this.cssH = Math.max(1, h);
      this.scaleIdx = this.initialScaleIndex(this.cssW, this.cssH);
    }
    this.recomputeSize();
  }

  get scale(): number {
    return this.mode === 'fixed' ? this.fixedScale : SCALE_LADDER[this.scaleIdx];
  }

  /** Whether Pipeline should run periodic GPU timestamp queries for this device. */
  get wantsGpuTimestamps(): boolean {
    return this.mode === 'auto' && this.timestampsReliable;
  }

  get width(): number { return this.renderW; }
  get height(): number { return this.renderH; }

  /** Compute exact even drawing buffer dimensions for the given CSS viewport size. */
  setViewport(cssW: number, cssH: number): { width: number; height: number; changed: boolean } {
    const prevW = this.renderW, prevH = this.renderH;
    this.cssW = Math.max(1, Math.round(cssW));
    this.cssH = Math.max(1, Math.round(cssH));
    if (this.mode === 'auto') {
      const minIdx = this.minLadderIndex(false);
      if (this.scaleIdx < minIdx) this.scaleIdx = minIdx;
    }
    this.recomputeSize();
    return { width: this.renderW, height: this.renderH, changed: this.renderW !== prevW || this.renderH !== prevH };
  }

  /** Feed hardware GPU timing (render + compute ms) resolved asynchronously from WebGPU timestamps. */
  recordGpuTime(renderMs: number, computeMs = 0) {
    if (!(renderMs > 0) || !Number.isFinite(renderMs)) return;
    const comp = computeMs > 0 && Number.isFinite(computeMs) ? computeMs : 0;
    const total = renderMs + comp;
    if (total > 250) return; // ignore pipeline compile / tab-switch stalls
    this.lastGpuRenderMs = renderMs;
    this.lastGpuComputeMs = comp;
    this.lastGpuTotalMs = total;
    this.gpuWindow.push(total);
    if (this.gpuWindow.length > 24) this.gpuWindow.shift();
  }

  /**
   * Called once per rendered frame. Returns true when the target drawing buffer size changed and
   * the caller should call `renderer.setSize(scaler.width, scaler.height, false)`.
   */
  onFrame(dtMs: number, nowMs: number, active: boolean): boolean {
    if (this.mode !== 'auto' || !active) return false;
    // Ignore tab-switch / pause / shader-compile spikes
    if (!(dtMs > 0.5 && dtMs < 140)) return false;

    this.wallWindow.push(dtMs);
    if (this.wallWindow.length > 30) this.wallWindow.shift();

    this.cadenceWindow.push(dtMs);
    if (this.cadenceWindow.length > 48) this.cadenceWindow.shift();
    if (!this.targetFpsOverride && this.cadenceWindow.length >= 16) {
      const p15 = percentile(this.cadenceWindow, 0.15);
      const med = median(this.cadenceWindow);
      // Only switch into high-refresh (120 Hz) trimming when the device is actually running in the
      // high-refresh regime (fast p15 AND median already faster than ~83 FPS); prevents a 60-75 FPS
      // laptop from crushing resolution to chase 120 Hz.
      if (p15 < 9.2 && med < 12.2) this.detectedTargetFps = 120;
      else if (p15 > 12.5 || med > 14.5) this.detectedTargetFps = 60;
    }

    this.framesSinceChange++;

    const medWall = this.wallWindow.length >= 12 ? median(this.wallWindow) : 0;
    if (medWall <= 0) return false;

    const rawGpuReady = this.gpuWindow.length >= 4;
    const medGpu = rawGpuReady ? median(this.gpuWindow) : 0;

    // Detect overlapped/non-exclusive driver timestamps (e.g. Apple Metal TBDR summing concurrent passes)
    if (this.timestampsReliable && rawGpuReady) {
      if (medGpu > medWall * 1.35) {
        this.overlapStrikes++;
        if (this.overlapStrikes >= 2) {
          this.timestampsReliable = false;
          this.onTimestampsDisabled?.();
        }
      } else {
        this.overlapStrikes = Math.max(0, this.overlapStrikes - 1);
      }
    }

    const useGpu = this.timestampsReliable && this.gpuWindow.length >= 6;
    // True exclusive GPU time cannot exceed steady-state wall frame time
    const effGpu = useGpu ? Math.min(medGpu, medWall) : 0;

    // Evaluate diminishing-returns check after stepping down
    if (this.pendingDownCheck && this.framesSinceChange >= 18) {
      const check = this.pendingDownCheck;
      this.pendingDownCheck = null;
      const curMs = check.usingGpu && useGpu ? effGpu : medWall;
      // If dropping resolution yielded < 4% improvement, we hit a CPU or fixed-GPU floor: revert 1 step
      if (curMs > check.beforeMs * 0.96) {
        this.floorLock = { idx: check.prevIdx, untilMs: nowMs + 10000 };
        return this.applyIndex(check.prevIdx, nowMs, true);
      }
    }

    const elapsed = nowMs - this.lastChangeAt;
    const emergency = medWall > 33.0; // severely under 30 FPS: allow emergencyMinScale (e.g. 0.45x)
    const minIdx = this.effectiveMinIndex(nowMs, emergency);
    const hiRefresh = this.detectedTargetFps >= 100;
    const hiFloorIdx = this.hiRefreshFloorIndex();

    if (useGpu) {
      // --- Reliable hardware GPU timestamp path (immune to VSync clamping and CPU stalls) ---
      // 1. Hard 60 FPS floor (allowed down to minIdx)
      const hardOver = effGpu > 14.0 || (medWall > 18.2 && effGpu > 11.2);
      if (hardOver && this.scaleIdx > minIdx && elapsed >= 1200 && this.framesSinceChange >= 16) {
        const step = effGpu > 36.0 ? 3 : effGpu > 22.0 ? 2 : 1;
        const targetIdx = Math.max(minIdx, this.scaleIdx - step);
        this.pendingDownCheck = { prevIdx: this.scaleIdx, beforeMs: effGpu, usingGpu: true };
        return this.applyIndex(targetIdx, nowMs, true);
      }

      // 2. High-refresh 120 FPS tier (trims gently down to hiFloorIdx so desktop stays >= ~756p/1008p)
      const softFloor = Math.max(minIdx, hiFloorIdx);
      const softOver = hiRefresh && (effGpu > 7.6 || (medWall > 9.6 && effGpu > 6.4));
      if (softOver && this.scaleIdx > softFloor && elapsed >= 1500 && this.framesSinceChange >= 24) {
        const targetIdx = Math.max(softFloor, this.scaleIdx - 1);
        this.pendingDownCheck = { prevIdx: this.scaleIdx, beforeMs: effGpu, usingGpu: true };
        return this.applyIndex(targetIdx, nowMs, true);
      }

      // 3. Upscale when comfortably under budget with hysteresis
      const canUp = this.scaleIdx < SCALE_LADDER.length - 1 && elapsed >= this.upBackoffMs && this.framesSinceChange >= 30;
      if (canUp) {
        const under = hiRefresh
          ? (effGpu < 5.5 && medWall < 8.8)
          : (effGpu < 10.5 && medWall < 17.5);
        if (under) {
          return this.applyIndex(this.scaleIdx + 1, nowMs, true);
        }
      }
    } else {
      // --- Universal wall-time path (Safari / iOS / Metal overlapped timestamps) ---
      const hardOver = medWall > 18.2;
      if (hardOver && this.scaleIdx > minIdx && elapsed >= 1200 && this.framesSinceChange >= 16) {
        const step = medWall > 40.0 ? 3 : medWall > 26.0 ? 2 : 1;
        const targetIdx = Math.max(minIdx, this.scaleIdx - step);
        if (nowMs - this.fallbackProbeAt < 4000) this.upBackoffMs = Math.min(20000, Math.round(this.upBackoffMs * 1.7));
        this.pendingDownCheck = { prevIdx: this.scaleIdx, beforeMs: medWall, usingGpu: false };
        return this.applyIndex(targetIdx, nowMs, true);
      }

      const softFloor = Math.max(minIdx, hiFloorIdx);
      const softOver = hiRefresh && medWall > 9.8;
      if (softOver && this.scaleIdx > softFloor && elapsed >= 1500 && this.framesSinceChange >= 24) {
        if (nowMs - this.fallbackProbeAt < 4000) this.upBackoffMs = Math.min(20000, Math.round(this.upBackoffMs * 1.7));
        this.pendingDownCheck = { prevIdx: this.scaleIdx, beforeMs: medWall, usingGpu: false };
        return this.applyIndex(Math.max(softFloor, this.scaleIdx - 1), nowMs, true);
      }

      // Gentle upscale probe when smoothly holding well under target frame time
      const upTargetMs = hiRefresh ? 7.8 : 15.8;
      if (this.scaleIdx < SCALE_LADDER.length - 1 && medWall <= upTargetMs && elapsed >= this.upBackoffMs && this.framesSinceChange >= 32) {
        this.fallbackProbeAt = nowMs;
        return this.applyIndex(this.scaleIdx + 1, nowMs, true);
      }
    }

    return false;
  }

  snapshot(): ResolutionTelemetry {
    const gpuMed = this.gpuWindow.length ? +median(this.gpuWindow).toFixed(2) : (this.lastGpuTotalMs !== null ? +this.lastGpuTotalMs.toFixed(2) : null);
    return {
      scale: +this.scale.toFixed(2),
      width: this.renderW,
      height: this.renderH,
      cssWidth: this.cssW,
      cssHeight: this.cssH,
      targetFps: this.detectedTargetFps,
      gpuMs: gpuMed,
      gpuRenderMs: this.lastGpuRenderMs !== null ? +this.lastGpuRenderMs.toFixed(2) : null,
      gpuComputeMs: this.lastGpuComputeMs !== null ? +this.lastGpuComputeMs.toFixed(2) : null,
      timestampsReliable: this.timestampsReliable,
      deviceTier: this.profile.tier,
      gpuName: this.profile.gpuName,
      mode: this.mode,
      resizes: this.resizes,
    };
  }

  private applyIndex(nextIdx: number, nowMs: number, countResize: boolean): boolean {
    const prevW = this.renderW, prevH = this.renderH;
    this.scaleIdx = clamp(nextIdx, 0, SCALE_LADDER.length - 1);
    this.recomputeSize();
    this.lastChangeAt = nowMs;
    this.framesSinceChange = 0;
    this.wallWindow.length = 0;
    this.gpuWindow.length = 0;
    const changed = this.renderW !== prevW || this.renderH !== prevH;
    if (changed && countResize) this.resizes++;
    return changed;
  }

  private recomputeSize() {
    const s = this.scale;
    // Always even dimensions so half-res GI passes (floor(size * 0.5)) match 2:1 with zero edge drift
    const maxW = Math.max(MIN_BUFFER_W, Math.round(this.cssW / 2) * 2);
    const maxH = Math.max(MIN_BUFFER_H, Math.round(this.cssH / 2) * 2);
    const w = Math.round((this.cssW * s) / 2) * 2;
    const h = Math.round((this.cssH * s) / 2) * 2;
    this.renderW = clamp(w, Math.min(MIN_BUFFER_W, maxW), maxW);
    this.renderH = clamp(h, Math.min(MIN_BUFFER_H, maxH), maxH);
  }

  private minLadderIndex(emergency: boolean): number {
    const minH = emergency ? Math.min(this.profile.minHeight, 432) : this.profile.minHeight;
    const hFloor = Math.min(this.cssH, minH);
    const minByHeight = hFloor / Math.max(1, this.cssH);
    const baseMin = emergency ? this.profile.emergencyMinScale : this.profile.minScale;
    const floor = clamp(Math.max(baseMin, minByHeight), SCALE_LADDER[0], 1.0);
    for (let i = 0; i < SCALE_LADDER.length; i++) {
      if (SCALE_LADDER[i] >= floor - 1e-4) return i;
    }
    return SCALE_LADDER.length - 1;
  }

  private effectiveMinIndex(nowMs: number, emergency: boolean): number {
    const base = this.minLadderIndex(emergency);
    if (this.floorLock && nowMs < this.floorLock.untilMs) return Math.max(base, this.floorLock.idx);
    this.floorLock = null;
    return base;
  }

  /**
   * High-refresh (120 Hz) quality floor: keeps desktop crisp (>= 75% at 1080p, >= 70% at 1440p,
   * >= 55% at 4K) so chasing 120 FPS never softens a sharp display below ~810p.
   */
  private hiRefreshFloorIndex(): number {
    const minH = QUALITY.mobile ? Math.min(this.cssH, 480) : Math.min(this.cssH, 810);
    const scaleByH = minH / Math.max(1, this.cssH);
    const floor = clamp(Math.max(0.55, scaleByH), SCALE_LADDER[0], 1.0);
    for (let i = 0; i < SCALE_LADDER.length; i++) {
      if (SCALE_LADDER[i] >= floor - 1e-4) return i;
    }
    return SCALE_LADDER.length - 1;
  }

  private initialScaleIndex(cssW: number, cssH: number): number {
    const px = Math.max(1, cssW * cssH);
    const raw = px > this.profile.initialMaxPixels ? Math.sqrt(this.profile.initialMaxPixels / px) : 1.0;
    const minIdx = this.minLadderIndex(false);
    return Math.max(minIdx, this.nearestLadderIndex(raw));
  }

  private nearestLadderIndex(s: number): number {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < SCALE_LADDER.length; i++) {
      const d = Math.abs(SCALE_LADDER[i] - s);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
}
