// Target binding for Particles.ts. All spawn rates, impulses, colours,
// integration and lifetimes stay in the shared game code.
import { FX } from '../../config/look';
import { PHYS, DRIFT } from '../../config/tuning';
import type { RiderState, RiderSnapshot } from '../../sim/RiderState';
import type { GameEvent } from '../../core/events';
import type { CameraDirector } from '../camera/CameraDirector';

type Tyre = { x: number; y: number; z: number };
type Rail = { sparks: number; snapBurst: number; dust: number };

// TYPES
export class Particles {
  wisps: Wisp[] = [];
  plumes: Puff[] = [];
  private sprayAcc = 0;
  private sparkAcc = 0;
  private dustAcc = 0;
  private snapWas = 0;
  private dust = 0;
  private gripWas = 0;
  private s!: RiderState;
  constructor(private maxW = 240, private maxP = 96) {}

  clear() {
    this.wisps.length = this.plumes.length = 0;
    this.sprayAcc = this.sparkAcc = this.dustAcc = this.snapWas = 0;
    this.dust = this.gripWas = 0;
  }
  // EMITTERS

  update(s: RiderState, snap: RiderSnapshot, dt: number, active: boolean) {
    this.s = s;
    if (active) this.slideSpray(snap, dt);
    // WISPS
    // DUST
  }

  event(e: GameEvent, s: RiderState, director: CameraDirector) {
    switch (e.type) {
      // MOMENTS
    }
  }
  stone(s: RiderSnapshot, dt: number, RAIL: Rail, rear: Tyre, front: Tyre) {
    const fx = this, speed = s.speed, wall = Math.min(1, s.wallRoll), railYaw = s.railYaw;
    // STONE
  }

  // CONTACT
}
