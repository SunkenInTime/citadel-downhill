// Only Web Audio's graph is replaced. Event routing, gain, rate, ramps,
// slide thresholds and bell chords are taken from src/audio/AudioEngine.
import type { GameEvent } from '../core/events';
// SOURCE CONSTANTS

export { LOOP_SAMPLES, MASTER };
type ShotOpts = { gain?:number; rate?:number; pan?:number; delay?:number; maxDur?:number; lowpass?:number };
interface LoopVoice {
  set(gain:number, speed:number, now:number, tau:number, cutoff?:number): void;
  cut(now:number): void;
}
interface Output {
  loops: Partial<Record<LoopKey, LoopVoice>>;
  currentTime: number;
  shot(key:string, opts:ShotOpts, dest:string):void;
  ui(slot:string):boolean;
  duck(gain:number):void;
  meta(key:string):{baseRate?:number}|undefined;
}

export class AudioEngine {
  // SOURCE STATE
  private readonly worldBus = 'world';
  private readonly bikeBus = 'bike';
  private readonly uiBus = 'ui';
  private readonly master = true;
  private readonly loops: Output['loops'];
  private readonly bank: Output;
  muted = false;
  constructor(private readonly ac: Output) {
    this.loops = ac.loops;
    this.bank = ac;
  }
  private shot(key: string, opts: ShotOpts, dest = this.bikeBus) { this.ac.shot(key, opts, dest); }
  private ui(key:string) { return this.ac.ui(key); }
  // SOURCE VOICES
}