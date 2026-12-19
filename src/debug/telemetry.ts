// window.__telemetry for the verify harness (GAME_DESIGN §3.5).
import type { ResolutionTelemetry } from '../render/ResolutionScaler';

export interface Telemetry {
  backend: string;
  ready: boolean;
  shotReady: boolean;
  frames: number;
  fps: number;
  frameMs: { avg: number; p95: number; max: number };
  cpuRenderMs: number;
  simTickMs: number;
  ticks: number;
  drawCalls: number;
  /** Most draw calls any one frame has made since the frame window was last reset (a wide-map refresh frame is the peak). */
  drawCallsPeak: number;
  /** Times the wide fortress sun map has been drawn: once per `SHADOW.wideStep` of camera travel, not per frame. */
  wideRenders: number;
  triangles: number;
  rider: { x: number; y: number; z: number; speed: number; mode: string; flow: number; tier: number; score: number; airT: number; distance: number };
  nanCount: number;
  events: { t: number; type: string }[];
  errors: string[];
  assetErrors: string[];
  state: string;
  resolution: ResolutionTelemetry | null;
}

export const telemetry: Telemetry = {
  backend: 'unknown', ready: false, shotReady: false, frames: 0, fps: 0,
  frameMs: { avg: 0, p95: 0, max: 0 }, cpuRenderMs: 0, simTickMs: 0, ticks: 0, drawCalls: 0, drawCallsPeak: 0, wideRenders: 0, triangles: 0,
  rider: { x: 0, y: 0, z: 0, speed: 0, mode: '', flow: 0, tier: 0, score: 0, airT: 0, distance: 0 },
  nanCount: 0, events: [], errors: [], assetErrors: [], state: 'boot', resolution: null,
};

const WIN_CAP = 240;
const winRing = new Float64Array(WIN_CAP);
const sortBuf = new Float64Array(WIN_CAP);
let winCount = 0;
let winIdx = 0;
let winSum = 0;

/** Drop the samples gathered so far (asset decode, shader compile) so fps reads the settled frame. */
export function resetFrameWindow() {
  winCount = 0;
  winIdx = 0;
  winSum = 0;
  telemetry.drawCallsPeak = 0;
}

export function recordFrame(ms: number) {
  telemetry.frames++;
  if (winCount === WIN_CAP) winSum -= winRing[winIdx];
  else winCount++;
  winRing[winIdx] = ms;
  winSum += ms;
  winIdx = (winIdx + 1) % WIN_CAP;
  // Update immediately on the first 10 frames so short tests see valid FPS, then every 10 frames to avoid sorting 240 floats per frame.
  if (winCount <= 10 || telemetry.frames % 10 === 0) {
    const n = winCount;
    const avg = winSum / n;
    for (let i = 0; i < n; i++) sortBuf[i] = winRing[i];
    const slice = sortBuf.subarray(0, n);
    slice.sort();
    telemetry.frameMs.avg = +avg.toFixed(2);
    telemetry.frameMs.p95 = +slice[Math.floor(n * 0.95)].toFixed(2);
    telemetry.frameMs.max = +slice[n - 1].toFixed(2);
    telemetry.fps = +(1000 / avg).toFixed(1);
  }
}

(window as unknown as { __telemetry: Telemetry }).__telemetry = telemetry;
