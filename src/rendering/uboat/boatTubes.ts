import type { SubmarineState, TorpedoDoorState, TorpedoState } from '../../simulation/types.ts';
import {
  TorpedoTubeController,
  type TorpedoTubeAnimConfig,
  type TorpedoTubeIndex,
} from './torpedoTubeStateMachine.ts';

/** Follows a boat's door orders, reloads and launches with its per-tube animation. */
export class BoatTubes {
  readonly controller: TorpedoTubeController;
  #lastDoorState: TorpedoDoorState | null = null;

  constructor(config?: Partial<TorpedoTubeAnimConfig>) {
    this.controller = new TorpedoTubeController(config);
  }

  /** Call before the hull update, so a seated warhead hands over to its torpedo on one frame. */
  sync(boat: SubmarineState, paused: boolean): void {
    const tubes = this.controller;
    const doorState = boat.torpedoDoorState;
    const bowTubes = boat.torpedoSystem?.bowTubes;
    if (this.#lastDoorState === null) {
      const openNow = doorState === 'OPEN';
      for (let t = 1; t <= 5; t++) {
        const bowLoaded = t <= 4 && bowTubes ? bowTubes[t - 1]?.state === 'READY' : true;
        const loaded = t === 5 ? boat.sternTorpedoesRemaining > 0 : bowLoaded;
        if (openNow || !loaded) tubes.snapToState(t as TorpedoTubeIndex, openNow, loaded);
      }
    } else if (doorState !== this.#lastDoorState && !paused) {
      if (doorState === 'OPENING') tubes.openAll();
      else if (doorState === 'CLOSING') tubes.forceCloseAll();
    }
    this.#lastDoorState = doorState;
    if (!bowTubes) return;
    for (let i = 0; i < bowTubes.length; i++) {
      const slot = bowTubes[i];
      if (!slot || slot.state !== 'READY') continue;
      const tube = slot.id as TorpedoTubeIndex;
      if (!tubes.getTube(tube).loaded) tubes.reloadTube(tube);
    }
  }

  /** Fires the tube a new torpedo left from. */
  launched(torpedo: TorpedoState): void {
    const tube: TorpedoTubeIndex =
      torpedo.tubeIndex ?? (torpedo.tubeSide === 'stern' ? 5 : torpedo.tubeSide === 'port' ? 2 : 1);
    const snap = this.controller.getTube(tube);
    if (snap.state === 'CLOSED' || snap.state === 'OPENING') {
      this.controller.snapToState(tube, true, true);
    } else if (snap.state === 'EMPTY_OPEN') {
      // Defensive sync if a reload completed on the exact same tick as launch.
      this.controller.reloadTube(tube);
    }
    this.controller.fireTube(tube);
  }
}
