// Typed moment events (GAME_DESIGN §3.2 rule 3). Sim pushes, everyone else subscribes.
export type GameEvent =
  | { type: 'pop'; crest: 'none' | 'pop' | 'perfect'; speed: number }
  | { type: 'land'; grade: 'butter' | 'clean' | 'heavy' | 'slam' | 'sketchy'; impact: number; stomp: boolean }
  /** Onto a rail; `impact` is the drop onto the stone across the rail's line (m/s). */
  | { type: 'latch'; clean: boolean; rail: number; impact: number }
  | { type: 'unlatch'; endPop: boolean }
  /** A stone joint under the tyres on a rail (a merlon's gap, or a coping stone's), and how deep the slide is (0..1). */
  | { type: 'railJoint'; merlon: boolean; slide: number }
  /** A committed stone slide squared back up: the boost (m/s) and the charge it was paid from (0..1). */
  | { type: 'railSnap'; gain: number; charge: number }
  /** The tyres tapped a stone in the air (a cairn, a parapet's coping) and bounced off it. */
  | { type: 'bonk'; x: number; y: number; z: number; parapet: boolean }
  /** Space + A / D hopped the bike across to a parallel rail. */
  | { type: 'railTransfer'; dir: number }
  | { type: 'wallStart' }
  | { type: 'wallEnd'; crown: boolean }
  | { type: 'gate'; index: number; chain: number }
  | { type: 'ring'; index: number; chain: number }
  | { type: 'tierUp'; tier: number }
  | { type: 'tierDown'; tier: number }
  | { type: 'bail' }
  | { type: 'respawn' }
  | { type: 'trick'; name: string; score: number }
  | { type: 'trickBoost'; gain: number }
  | { type: 'pump'; good: boolean; streak: number }
  | { type: 'rhythm' }
  | { type: 'carveSnap'; gain: number }
  | { type: 'driftStart'; dir: number }
  /** A drift ended without a boost: released too early, stalled, left the ground, or hopped out early. */
  | { type: 'driftEnd'; reason: 'short' | 'slow' | 'air' | 'hop' | 'revert' }
  | { type: 'driftBoost'; gain: number; charge: number; tier: 'boost' | 'super'; stone: boolean }
  | { type: 'driftHop'; dir: number }
  | { type: 'glideStart' }
  | { type: 'glideEnd' }
  | { type: 'bell' }
  | { type: 'callout'; text: string; value?: number }
  | { type: 'lineBank'; score: number }
  | { type: 'lineLost' }
  | { type: 'zone'; index: number; name: string; split: number }
  | { type: 'finish'; time: number; score: number }
  | { type: 'thread' }
  /** Dived onto a downslope and kept the speed. */
  | { type: 'slam'; gain: number }
  /** Thrown back up off a canopy or a balloon, `n` in a row without touching down. */
  | { type: 'bounce'; n: number }
  | { type: 'stillness'; on: boolean }
  | { type: 'restart' };

type Handler = (e: GameEvent) => void;

export class EventBus {
  private handlers: Handler[] = [];
  /** Last 200 events for telemetry. */
  readonly recent: { t: number; type: string }[] = [];
  now = 0;
  on(h: Handler) {
    this.handlers.push(h);
    return () => {
      const i = this.handlers.indexOf(h);
      if (i >= 0) this.handlers.splice(i, 1);
    };
  }
  emit(e: GameEvent) {
    this.recent.push({ t: this.now, type: e.type });
    if (this.recent.length > 200) this.recent.shift();
    for (let i = 0; i < this.handlers.length; i++) this.handlers[i](e);
  }
}
