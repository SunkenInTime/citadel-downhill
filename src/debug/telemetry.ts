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

const window120: number[] = [];

/** Drop the samples gathered so far (asset decode, shader compile) so fps reads the settled frame. */
export function resetFrameWindow() { window120.length = 0; telemetry.drawCallsPeak = 0; }

export function recordFrame(ms: number) {
  telemetry.frames++;
  window120.push(ms);
  if (window120.length > 240) window120.shift();
  const sorted = [...window120].sort((a, b) => a - b);
  const avg = window120.reduce((a, b) => a + b, 0) / window120.length;
  telemetry.frameMs.avg = +avg.toFixed(2);
  telemetry.frameMs.p95 = +sorted[Math.floor(sorted.length * 0.95)].toFixed(2);
  telemetry.frameMs.max = +sorted[sorted.length - 1].toFixed(2);
  telemetry.fps = +(1000 / avg).toFixed(1);
}

(window as unknown as { __telemetry: Telemetry }).__telemetry = telemetry;
