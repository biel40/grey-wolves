import type { EncounterTuning } from '../simulation/config.ts';
import type { EncounterDefinition } from '../simulation/encounters.ts';
import { DEG_TO_RAD, normalizeHeadingDeg } from '../simulation/math.ts';
import { createGClassDestroyer } from '../simulation/ships.ts';
import type { NavalShipState, Vec2 } from '../simulation/types.ts';
import type { VesselWaypoint } from '../simulation/vesselAi.ts';
import type { VesselFsmConfig } from '../simulation/vesselFsm.ts';

/**
 * Naval sandbox encounter layout: where the escort destroyer starts and patrols, how it
 * behaves once alerted, and which loss activates it. Pure scenario data; the generic
 * enemy logic lives in `src/simulation` (`encounters.ts`, `vesselFsm.ts`).
 */

export const SANDBOX_MERCHANT_ID = 'merchant-1';
export const SANDBOX_DESTROYER_ID = 'destroyer-1';
export const SANDBOX_ENCOUNTER_ID = 'sandbox-merchant-loss';

export interface SandboxEncounterConfig {
  /** Range from the submarine's start position to the centre of the destroyer patrol, m. */
  readonly destroyerRangeM: number;
  /** Compass bearing from the submarine's start position to the patrol centre, deg. */
  readonly destroyerBearingDeg: number;
  /** Length of the racetrack legs, laid across the line of sight (crossing the horizon), m. */
  readonly patrolLegM: number;
  /** Separation of the two racetrack legs, away from the submarine, m. */
  readonly patrolWidthM: number;
  /** Routine patrol speed, m/s. */
  readonly patrolSpeedMps: number;
  /** Behaviour profile once alerted (merged over the G-class FSM tuning). */
  readonly responderFsm: Partial<VesselFsmConfig>;
  /** Encounter tuning overrides (merged over `DEFAULT_ENCOUNTER_TUNING`). */
  readonly encounter: Partial<EncounterTuning>;
}

export const SANDBOX_ENCOUNTER_CONFIG: SandboxEncounterConfig = Object.freeze({
  destroyerRangeM: 2600,
  destroyerBearingDeg: 40,
  patrolLegM: 1600,
  patrolWidthM: 500,
  patrolSpeedMps: 6.2, // 12 kn
  responderFsm: Object.freeze({
    // Run in at ~28 kn and keep the alert until the datum is reached (bounded).
    alertSpeedFactor: 1.9,
    alertTransitMaxS: 420,
    alertArrivalRadiusM: 220,
    // Search the sinking area properly before standing down.
    searchDurationS: 240,
    searchLegLengthM: 320,
    searchMaxLegs: 8,
  }),
  encounter: Object.freeze({}),
});

function offset(origin: Vec2, bearingDeg: number, distM: number): Vec2 {
  const rad = bearingDeg * DEG_TO_RAD;
  return { x: origin.x + Math.sin(rad) * distM, z: origin.z + Math.cos(rad) * distM };
}

/** Racetrack patrol across the line of sight, starting at the centre heading along the first leg. */
export function sandboxDestroyerPatrol(
  config: SandboxEncounterConfig = SANDBOX_ENCOUNTER_CONFIG,
  origin: Vec2 = { x: 0, z: 0 },
): { readonly start: Vec2; readonly headingDeg: number; readonly waypoints: VesselWaypoint[] } {
  const start = offset(origin, config.destroyerBearingDeg, config.destroyerRangeM);
  const along = normalizeHeadingDeg(config.destroyerBearingDeg + 90);
  const half = config.patrolLegM / 2;
  const nearA = offset(start, along, half);
  const nearB = offset(start, along, -half);
  const farA = offset(nearA, config.destroyerBearingDeg, config.patrolWidthM);
  const farB = offset(nearB, config.destroyerBearingDeg, config.patrolWidthM);
  const speedMps = config.patrolSpeedMps;
  return {
    start,
    headingDeg: along,
    waypoints: [nearA, farA, farB, nearB].map((p) => ({ x: p.x, z: p.z, speedMps })),
  };
}

/** Fresh sandbox destroyer (initial spawn and restart). */
export function createSandboxEncounterDestroyer(
  config: SandboxEncounterConfig = SANDBOX_ENCOUNTER_CONFIG,
  origin: Vec2 = { x: 0, z: 0 },
): NavalShipState {
  const patrol = sandboxDestroyerPatrol(config, origin);
  return createGClassDestroyer({
    id: SANDBOX_DESTROYER_ID,
    name: 'HMS Griffin (H31)',
    positionM: patrol.start,
    headingDeg: patrol.headingDeg,
    speedMps: config.patrolSpeedMps,
    waypoints: patrol.waypoints,
    loopPatrol: true,
    initialAiState: 'PATROL',
    fsmOverrides: config.responderFsm,
  });
}

/** The merchant's loss alerts the destroyer. */
export function createSandboxEncounterDefinition(
  config: SandboxEncounterConfig = SANDBOX_ENCOUNTER_CONFIG,
): EncounterDefinition {
  return Object.freeze({
    id: SANDBOX_ENCOUNTER_ID,
    trigger: Object.freeze({
      kind: 'shipFoundering',
      shipIds: Object.freeze([SANDBOX_MERCHANT_ID]),
    }),
    responderIds: Object.freeze([SANDBOX_DESTROYER_ID]),
    tuning: config.encounter,
  });
}
