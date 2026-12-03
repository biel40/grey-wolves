import type { ActionSource, EngineOrderAction, HelmAction } from '../core/input/actions.ts';
import { ENGINE_ORDER_ACTIONS, HELM_ACTIONS } from '../core/input/actions.ts';
import { t } from '../i18n/index.ts';
import { isSubmergedPhase } from '../simulation/diving.ts';
import type { SubmarineConfig } from '../simulation/config.ts';
import { clamp, normalizeHeadingDeg } from '../simulation/math.ts';
import {
  ENGINE_ORDER_IDS,
  orderSpeedMps,
  type EngineOrderId,
  type PropulsionMode,
} from '../simulation/propulsion.ts';
import type { Command, SimulationSnapshot } from '../simulation/types.ts';
import { knotsToMps, mpsToKnots } from './units.ts';

export interface HelmSettings {
  /** Ordered-speed increment per step, in knots (the player thinks in knots). */
  readonly speedStepKnots: number;
  readonly headingStepDeg: number;
  /** Direct rudder order increment, degrees. */
  readonly rudderStepDeg: number;
  readonly depthStepM: number;
  /** Hold time before a held key starts repeating. */
  readonly repeatDelayS: number;
  /** Interval between repeats while held. */
  readonly repeatIntervalS: number;
  /** Keel depth ordered by the "Dive" command when no deeper order exists, metres. */
  readonly diveOrderDepthM: number;
}

/** One engine-telegraph position and the simulation order it sends. */
export interface EngineOrder {
  readonly action: EngineOrderAction;
  readonly id: EngineOrderId;
  readonly label: string;
  /** Short dial engraving. */
  readonly mark: string;
}

/** Telegraph positions, back emergency to ahead flank (same order as `ENGINE_ORDER_IDS`). */
export const ENGINE_ORDERS: readonly EngineOrder[] = Object.freeze(
  ENGINE_ORDER_ACTIONS.map((action, i) => engineOrder(action, ENGINE_ORDER_IDS[i]!)),
);

/** Label and engraving are read through `t()` so they follow the active language. */
function engineOrder(action: EngineOrderAction, id: EngineOrderId): EngineOrder {
  return Object.freeze({
    action,
    id,
    get label(): string {
      return t(`engine.${action}`);
    },
    get mark(): string {
      return t(`engineMark.${action}`);
    },
  });
}

/** Steady speed a telegraph position is set up for in a drive, m/s. */
export function engineOrderSpeedMps(
  order: EngineOrder,
  config: SubmarineConfig,
  mode: PropulsionMode = 'diesel',
): number {
  return orderSpeedMps(order.id, mode, config.propulsion);
}

/**
 * Continuous telegraph position for an ordered speed: index into ENGINE_ORDERS, interpolated
 * between neighbouring positions so W/S speed steps move the handle between notches.
 */
export function engineOrderPosition(
  speedMps: number,
  config: SubmarineConfig,
  mode: PropulsionMode = 'diesel',
): number {
  const last = ENGINE_ORDERS.length - 1;
  if (speedMps <= engineOrderSpeedMps(ENGINE_ORDERS[0]!, config, mode)) return 0;
  for (let i = 1; i <= last; i++) {
    const hi = engineOrderSpeedMps(ENGINE_ORDERS[i]!, config, mode);
    if (speedMps <= hi) {
      const lo = engineOrderSpeedMps(ENGINE_ORDERS[i - 1]!, config, mode);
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
  rudderStepDeg: 5,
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
    rudderPort: 0,
    rudderStarboard: 0,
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
    const amidshipsPresses = input.consumePresses('rudderAmidships');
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

      const rudderSteps = steps.rudderStarboard - steps.rudderPort;
      if (rudderSteps !== 0 || amidshipsPresses > 0) {
        this.#commands.push({
          type: 'setRudder',
          rudderDeg: this.#rudderOrder(sub, rudderSteps, amidshipsPresses > 0),
        });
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
      this.#commands.push({ type: 'setEngineOrder', order: engineOrder.id });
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

  /**
   * Direct rudder order: steps from the current order (or, when the helmsman was steering a
   * course, from where the rudder stands), snapped to the step grid; amidships first if asked.
   */
  #rudderOrder(sub: SimulationSnapshot['submarine'], steps: number, amidships: boolean): number {
    const step = this.#settings.rudderStepDeg;
    const max = this.#config.steering.maxRudderDeg;
    const steering = sub.steering;
    const current = amidships
      ? 0
      : steering?.mode === 'manual'
        ? steering.rudderOrderDeg
        : (steering?.rudderAngleDeg ?? 0);
    return clamp(snapToStep(current, step) + steps * step, -max, max);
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
