// Target binding for Particles.ts. All spawn rates, impulses, colours,
// integration and lifetimes stay in the shared game code.
import { FX } from '../../config/look';
import { PHYS, DRIFT } from '../../config/tuning';
import type { RiderState, RiderSnapshot } from '../../sim/RiderState';
import type { GameEvent } from '../../core/events';
import type { CameraDirector } from '../camera/CameraDirector';

// TYPES
export class Particles {
  wisps: Wisp[] = [];
  plumes: Puff[] = [];
  private sprayAcc = 0;
  private s!: RiderState;
  constructor(private maxW = 240, private maxP = 96) {}

  clear() { this.wisps.length = 0; this.plumes.length = 0; this.sprayAcc = 0; }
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
  // CONTACT
}
