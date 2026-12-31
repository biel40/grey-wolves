import { applyBlastImpulses } from './blastHydrodynamics.ts';
import type { DepthChargeBlastImpulse } from './depthCharges.ts';
import { clamp } from './math.ts';
import { DEFAULT_DEPTH_CHARGE_CONFIG } from './navalAiConfig.ts';
import { applyExternalHullDamage, type SubmarineLossCause } from './pressure.ts';
import { STEERING_AT_REST } from './steering.ts';
import type { SubmarineCombatDamageState } from './submarineDamage.ts';
import {
  sanitizeTorpedoArmamentState,
  stepTorpedoArmament,
  totalRemainingBowTorpedoes,
  type TorpedoEvent,
} from './torpedoSystem.ts';
import type { SubmarineConfig } from './config.ts';
import type { SubmarineState } from './types.ts';

/** A U-boat as enemy sensors and weapons address it. */
export interface Boat {
  readonly id: string;
  readonly submarine: SubmarineState;
}

/** Runs tube states and the reload queue of a boat for one tick. */
export function stepBoatArmament(
  submarine: SubmarineState,
  config: SubmarineConfig,
  dtS: number,
  timeS: number,
  nextEventId: number,
): {
  readonly submarine: SubmarineState;
  readonly events: readonly TorpedoEvent[];
  readonly nextEventId: number;
} {
  const step = stepTorpedoArmament(
    sanitizeTorpedoArmamentState(
      submarine.torpedoSystem,
      submarine.torpedoesRemaining,
      submarine.torpedoCooldownS,
      config,
      submarine.damage,
    ),
    config,
    dtS,
    timeS,
    nextEventId,
    submarine.damage,
  );
  const changed =
    step.system !== submarine.torpedoSystem ||
    step.system.launchCooldownS !== submarine.torpedoCooldownS;
  return {
    submarine: changed
      ? {
          ...submarine,
          torpedoSystem: step.system,
          torpedoCooldownS: step.system.launchCooldownS,
          torpedoesRemaining: totalRemainingBowTorpedoes(step.system),
        }
      : submarine,
    events: step.events,
    nextEventId: step.nextEventId,
  };
}

export const NO_BOATS: readonly Boat[] = Object.freeze([]);

/** Everything one weapon system did to a boat during a tick. */
export interface BoatHarm {
  hull: number;
  flooding: number;
  stress: number;
  combat: SubmarineCombatDamageState | undefined;
  readonly impulses: DepthChargeBlastImpulse[];
}

export function createBoatHarm(submarine: SubmarineState): BoatHarm {
  return { hull: 0, flooding: 0, stress: 0, combat: submarine.damage, impulses: [] };
}

/** Lands a tick of weapon damage on a boat, the player's or an ally's alike. */
export function applyBoatHarm(
  boat: SubmarineState,
  harm: BoatHarm,
  cause: SubmarineLossCause,
  timeS: number,
  blastResponse = DEFAULT_DEPTH_CHARGE_CONFIG.blastResponse!,
): SubmarineState {
  let next = boat;
  if (harm.combat && harm.combat !== next.damage) next = { ...next, damage: harm.combat };
  if (harm.impulses.length > 0 && !next.pressure?.imploded) {
    const applied = applyBlastImpulses(next.blastDynamics, harm.impulses, blastResponse, {
      flooding: next.pressure?.flooding ?? 0,
      hullIntegrity: next.pressure?.hullIntegrity ?? 1,
    });
    const steering = next.steering ?? STEERING_AT_REST;
    next = {
      ...next,
      blastDynamics: applied.state,
      steering: {
        ...steering,
        swayMps: clamp(steering.swayMps + applied.coupledSwayMps, -1.8, 1.8),
      },
      dive: {
        ...next.dive,
        rollRateDegPerS: clamp(
          next.dive.rollRateDegPerS + applied.coupledDiveRollRateDegPerS,
          -14,
          14,
        ),
        pitchRateDegPerS: clamp(
          next.dive.pitchRateDegPerS + applied.coupledDivePitchRateDegPerS,
          -10,
          10,
        ),
      },
    };
  }
  if ((harm.hull > 0 || harm.flooding > 0 || harm.stress > 0) && next.pressure) {
    next = {
      ...next,
      pressure: applyExternalHullDamage(
        next.pressure,
        harm.hull,
        cause,
        timeS,
        next.depthM,
        next.positionM,
        { floodingAdded: harm.flooding, stressAdded: harm.stress },
      ),
    };
  }
  return next;
}
