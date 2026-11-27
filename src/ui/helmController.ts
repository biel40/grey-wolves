import type { ActionSource, HelmAction } from '../core/input/actions.ts';
import { HELM_ACTIONS } from '../core/input/actions.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import { clamp, normalizeHeadingDeg } from '../simulation/math.ts';
import type { Command, SimulationSnapshot } from '../simulation/types.ts';
import { knotsToMps, mpsToKnots } from './units.ts';

export interface HelmSettings {
  /** Ordered-speed increment per step, in knots (the player thinks in knots). */
  readonly speedStepKnots: number;
  readonly headingStepDeg: number;
  readonly depthStepM: number;
  /** Hold time before a held key starts repeating. */
  readonly repeatDelayS: number;
  /** Interval between repeats while held. */
  readonly repeatIntervalS: number;
}

export const DEFAULT_HELM_SETTINGS: HelmSettings = Object.freeze({
  speedStepKnots: 1,
  headingStepDeg: 5,
  depthStepM: 5,
  repeatDelayS: 0.35,
  repeatIntervalS: 0.1,
});

export interface HelmUpdateOptions {
  /**
   * When true (e.g. Free Roam camera active), WASD/QE inputs are reserved for the
   * camera and must not issue submarine helm orders. Non-conflicting boat controls
   * (periscope, torpedo door, torpedo launch) remain available for observation.
   */
  readonly suppressHelm?: boolean;
}

/**
 * UI-side helm: converts semantic helm actions into absolute simulation orders.
 * Runs once per fixed tick, so key repeat is deterministic and frame-rate independent.
 * Orders are snapped to the step grid (e.g. whole knots, multiples of 5deg) so the
 * ordered values stay readable.
 */
export class HelmController {
  readonly #settings: HelmSettings;
  readonly #config: SubmarineConfig;
  readonly #repeatTimers = new Map<HelmAction, number>();
  readonly #commands: Command[] = [];
  /** Reused per tick to keep the fixed-step path allocation-light. */
  readonly #steps: Record<HelmAction, number> = {
    speedUp: 0,
    speedDown: 0,
    turnPort: 0,
    turnStarboard: 0,
    depthUp: 0,
    depthDown: 0,
  };

  constructor(config: SubmarineConfig, settings: HelmSettings = DEFAULT_HELM_SETTINGS) {
    this.#config = config;
    this.#settings = settings;
  }

  /**
   * Reads the input for one tick and returns the orders to send to the simulation.
   * The returned array is reused between calls; consume it before the next update.
   */
  update(
    input: ActionSource,
    snapshot: SimulationSnapshot,
    dtS: number,
    options?: HelmUpdateOptions,
  ): readonly Command[] {
    this.#commands.length = 0;
    const discardHelm = snapshot.paused || Boolean(options?.suppressHelm);
    const steps = this.#collectSteps(input, dtS, discardHelm);
    const periscopePresses = input.consumePresses('togglePeriscope');
    const torpedoDoorPresses = input.consumePresses('toggleTorpedoDoor');
    const launchPresses = input.consumePresses('launchTorpedo');
    const launchSternPresses = input.consumePresses('launchSternTorpedo');
    const crashPresses = input.consumePresses('crashDive');
    if (snapshot.paused) return this.#commands;

    const sub = snapshot.submarine;
    if (!discardHelm) {
      const speedSteps = steps.speedUp - steps.speedDown;
      if (speedSteps !== 0) {
        const { speedStepKnots } = this.#settings;
        const currentKnots = snapToStep(mpsToKnots(sub.targetSpeedMps), speedStepKnots);
        const orderedKnots = currentKnots + speedSteps * speedStepKnots;
        const speedMps = clamp(
          knotsToMps(orderedKnots),
          -this.#config.maxReverseSpeedMps,
          this.#config.maxSpeedSurfacedMps,
        );
        if (speedMps !== sub.targetSpeedMps) this.#commands.push({ type: 'setSpeed', speedMps });
      }

      const headingSteps = steps.turnStarboard - steps.turnPort;
      if (headingSteps !== 0) {
        const { headingStepDeg } = this.#settings;
        const current = snapToStep(sub.targetHeadingDeg, headingStepDeg);
        const headingDeg = normalizeHeadingDeg(current + headingSteps * headingStepDeg);
        this.#commands.push({ type: 'setHeading', headingDeg });
      }

      const depthSteps = steps.depthDown - steps.depthUp;
      if (depthSteps !== 0) {
        const depthM = steppedDepthOrder(
          sub.targetDepthM,
          depthSteps,
          this.#settings.depthStepM,
          this.#config.dive.minSubmergedDepthM,
          this.#config.maxDepthM,
        );
        if (depthM !== sub.targetDepthM) this.#commands.push({ type: 'setDepth', depthM });
      }
    }

    if (crashPresses > 0) {
      const depthM = Math.max(sub.targetDepthM, this.#config.dive.crashDiveDepthM);
      this.#commands.push({ type: 'setDepth', depthM, emergency: true });
    }

    if (periscopePresses % 2 === 1) {
      this.#commands.push({ type: 'setPeriscope', raised: !sub.periscopeRaised });
    }
    if (torpedoDoorPresses > 0) {
      this.#commands.push({ type: 'toggleTorpedoDoor' });
    }
    if (launchPresses > 0) {
      this.#commands.push({ type: 'launchTorpedo' });
    }
    if (launchSternPresses > 0) {
      this.#commands.push({ type: 'launchSternTorpedo' });
    }
    return this.#commands;
  }

  /** Clears key-repeat timers (e.g. after a restart or camera transition). */
  reset(): void {
    this.#repeatTimers.clear();
  }

  #collectSteps(
    input: ActionSource,
    dtS: number,
    discard: boolean,
  ): Readonly<Record<HelmAction, number>> {
    const steps = this.#steps;
    const { repeatDelayS, repeatIntervalS } = this.#settings;
    for (const action of HELM_ACTIONS) {
      const presses = input.consumePresses(action);
      steps[action] = 0;
      if (discard) {
        this.#repeatTimers.delete(action);
        continue;
      }
      let count = presses;
      if (presses > 0) {
        this.#repeatTimers.set(action, repeatDelayS);
      } else if (input.isHeld(action)) {
        let timer = (this.#repeatTimers.get(action) ?? repeatDelayS) - dtS;
        while (timer <= 0) {
          count++;
          timer += repeatIntervalS;
        }
        this.#repeatTimers.set(action, timer);
      } else {
        this.#repeatTimers.delete(action);
      }
      steps[action] = count;
    }
    return steps;
  }
}

/**
 * Steps the ordered depth along the `stepM` grid. Surface (0) and periscope depth
 * (`minSubmergedM`) are the first two stops, so 0 -> 13 -> 15 -> 20 and back.
 */
export function steppedDepthOrder(
  currentM: number,
  steps: number,
  stepM: number,
  minSubmergedM: number,
  maxDepthM: number,
): number {
  let depthM = currentM;
  const deeper = steps > 0;
  for (let i = 0; i < Math.abs(steps); i++) {
    if (deeper) {
      depthM =
        depthM < minSubmergedM ? minSubmergedM : (Math.floor(depthM / stepM + 1e-9) + 1) * stepM;
    } else if (depthM <= minSubmergedM) {
      depthM = 0;
    } else {
      depthM = Math.max(minSubmergedM, (Math.ceil(depthM / stepM - 1e-9) - 1) * stepM);
    }
  }
  return clamp(depthM, 0, maxDepthM);
}

/** Rounds to the nearest multiple of `step`, tolerant of floating-point noise. */
function snapToStep(value: number, step: number): number {
  return Math.round(value / step) * step;
}
