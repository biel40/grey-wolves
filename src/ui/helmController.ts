import type { ActionSource, EngineOrderAction, HelmAction } from '../core/input/actions.ts';
import { ENGINE_ORDER_ACTIONS, HELM_ACTIONS } from '../core/input/actions.ts';
import { isSubmergedPhase } from '../simulation/diving.ts';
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
  /** Keel depth ordered by the "Dive" command when no deeper order exists, metres. */
  readonly diveOrderDepthM: number;
}

/** One engine-telegraph position. `fraction` scales max ahead (> 0) or max astern (< 0) speed. */
export interface EngineOrder {
  readonly action: EngineOrderAction;
  readonly label: string;
  /** Short dial engraving. */
  readonly mark: string;
  readonly fraction: number;
}

/** Telegraph positions, astern full to ahead flank (provisional balance values). */
export const ENGINE_ORDERS: readonly EngineOrder[] = Object.freeze([
  { action: 'engineAsternFull', label: 'Full astern', mark: 'FULL', fraction: -1 },
  { action: 'engineAsternStandard', label: 'Standard astern', mark: 'STD', fraction: -0.75 },
  { action: 'engineAsternHalf', label: 'Half astern', mark: '½', fraction: -0.5 },
  { action: 'engineAsternSlow', label: 'Slow astern', mark: 'SLOW', fraction: -0.25 },
  { action: 'engineStop', label: 'All stop', mark: 'STOP', fraction: 0 },
  { action: 'engineAheadSlow', label: 'Ahead slow', mark: 'SLOW', fraction: 0.2 },
  { action: 'engineAheadHalf', label: 'Ahead half', mark: '½', fraction: 0.4 },
  { action: 'engineAheadStandard', label: 'Ahead standard', mark: 'STD', fraction: 0.6 },
  { action: 'engineAheadFull', label: 'Ahead full', mark: 'FULL', fraction: 0.8 },
  { action: 'engineAheadFlank', label: 'Ahead flank', mark: 'FLANK', fraction: 1 },
]);

/** Ordered speed of a telegraph position, m/s. */
export function engineOrderSpeedMps(order: EngineOrder, config: SubmarineConfig): number {
  return order.fraction >= 0
    ? order.fraction * config.maxSpeedSurfacedMps
    : order.fraction * config.maxReverseSpeedMps;
}

/**
 * Continuous telegraph position for an ordered speed: index into ENGINE_ORDERS, interpolated
 * between neighbouring positions so W/S speed steps move the handle between notches.
 */
export function engineOrderPosition(speedMps: number, config: SubmarineConfig): number {
  const last = ENGINE_ORDERS.length - 1;
  if (speedMps <= engineOrderSpeedMps(ENGINE_ORDERS[0]!, config)) return 0;
  for (let i = 1; i <= last; i++) {
    const hi = engineOrderSpeedMps(ENGINE_ORDERS[i]!, config);
    if (speedMps <= hi) {
      const lo = engineOrderSpeedMps(ENGINE_ORDERS[i - 1]!, config);
      return i - 1 + (hi === lo ? 1 : (speedMps - lo) / (hi - lo));
    }
  }
  return last;
}

/** Keel depth to hold right now: the current depth once under way down, the surface otherwise. */
export function holdDepthOrder(snapshot: SimulationSnapshot, config: SubmarineConfig): number {
  if (!isSubmergedPhase(snapshot.diveState) || snapshot.diveState === 'preparingDive') return 0;
  return clamp(
    Math.round(snapshot.submarine.depthM),
    config.dive.minSubmergedDepthM,
    config.maxDepthM,
  );
}

export const DEFAULT_HELM_SETTINGS: HelmSettings = Object.freeze({
  speedStepKnots: 1,
  headingStepDeg: 5,
  depthStepM: 5,
  repeatDelayS: 0.35,
  repeatIntervalS: 0.1,
  diveOrderDepthM: 30,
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
    let engineOrder: EngineOrder | null = null;
    for (let i = 0; i < ENGINE_ORDER_ACTIONS.length; i++) {
      if (input.consumePresses(ENGINE_ORDER_ACTIONS[i]!) > 0) engineOrder = ENGINE_ORDERS[i]!;
    }
    const surfacePresses = input.consumePresses('orderSurface');
    const divePresses = input.consumePresses('orderDive');
    const periscopeDepthPresses = input.consumePresses('orderPeriscopeDepth');
    const holdPresses = input.consumePresses('orderHoldDepth');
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

    if (engineOrder !== null) {
      const speedMps = engineOrderSpeedMps(engineOrder, this.#config);
      this.#commands.push({ type: 'setSpeed', speedMps });
    }
    if (surfacePresses > 0) {
      this.#commands.push({ type: 'setDepth', depthM: 0 });
    } else if (periscopeDepthPresses > 0) {
      this.#commands.push({ type: 'setDepth', depthM: this.#config.dive.minSubmergedDepthM });
    } else if (divePresses > 0) {
      const depthM = Math.max(sub.targetDepthM, this.#settings.diveOrderDepthM);
      this.#commands.push({ type: 'setDepth', depthM });
    } else if (holdPresses > 0) {
      this.#commands.push({ type: 'setDepth', depthM: holdDepthOrder(snapshot, this.#config) });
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
