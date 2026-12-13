// Bind Hud's live trick indicator and Game's RideFrame without a DOM.
// The generated module exposes the view model. Studio draws the labels.
import type { GameEvent } from '../core/events';
import type { RiderState } from '../sim/RiderState';
import { DRIFT, GRIND } from '../config/tuning';
import { spinName } from '../sim/tricks';

// VIEW TYPES
export class Indicator {
  // INDICATOR STATE
  // RIDE STATE
  private grinds = 0;
  private keysPinned = false;
  view: TrickView | null = null;
  airHint = false;
  railHint = false;

  resetRide() {
    this.banked.length = 0;
    this.lastAirChain = [];
    this.airMax = 0;
    this.result = this.view = null;
    this.airHint = this.railHint = false;
  }

  // MOMENTS
  // RIDE FRAME

  update(s: RiderState, dt: number, practice: boolean) {
    const ride = this.rideFrame(s);
    // INDICATOR VIEW
    this.view = view;
    // HINTS
    this.airHint = hint;
    this.railHint = railUp;
  }
}
