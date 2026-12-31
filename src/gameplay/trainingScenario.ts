import type { LightingPreset } from '../core/visualSettings.ts';
import { PATROL_AIR, type AirMission } from '../simulation/aviationConfig.ts';
import { t } from '../i18n/index.ts';
import { DEFAULT_BATHYMETRY_CONFIG, type BathymetryConfig } from '../simulation/bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG, type NavalGroupConfig } from '../simulation/config.ts';
import { createDiveDynamics } from '../simulation/diving.ts';
import type { EncounterDefinition } from '../simulation/encounters.ts';
import type { NavalGroupState } from '../simulation/navalGroups.ts';
import { createMerchantShip } from '../simulation/ships.ts';
import type { NavalShipState, SubmarineState } from '../simulation/types.ts';
import type { VesselPerceptionConfig } from '../simulation/vesselPerception.ts';
import {
  createSandboxEncounterDefinition,
  createSandboxEncounterDestroyer,
  SANDBOX_MERCHANT_ID,
} from './sandboxEncounter.ts';
import type { WolfpackSetup } from '../simulation/wolfpack.ts';
import type { MissionDefinition } from './missions.ts';
export interface Scenario {
  readonly aviation?: AirMission;
  readonly wolfpack?: WolfpackSetup;
  readonly mission?: MissionDefinition;
  readonly id: string;
  readonly initialLighting?: LightingPreset;
  readonly title: string;
  readonly summary: string;
  readonly initialSubmarine: SubmarineState;
  readonly initialShips: readonly NavalShipState[];
  /** Bathymetry preset & seed for this patrol area (default: deep North Atlantic). */
  readonly bathymetry?: BathymetryConfig;
  /** Optional vessel hull-resistance seed (default: deterministic per-session seed). */
  readonly vesselSeed?: number;
  /** Optional abstract enemy perception configuration for scenarios with active escorts. */
  readonly perception?: Partial<VesselPerceptionConfig>;
  /** Optional convoy / escort groups whose members are listed in `initialShips`. */
  readonly initialGroups?: readonly NavalGroupState[];
  /** Optional group formation / collision-avoidance / alert tuning. */
  readonly groupConfig?: NavalGroupConfig;
  /** Optional seconds a sunk vessel stays in `ships` before moving to `wrecks`. */
  readonly wreckRetentionS?: number;
  /** Optional encounters activated by gameplay events (e.g. a ship's loss alerting an escort). */
  readonly encounters?: readonly EncounterDefinition[];
}

/**
 * Naval testing sandbox in a fictional stretch of the North Atlantic:
 * Type VIIC submarine, static merchant cargo target off the bow, a G-class destroyer
 * patrolling on the horizon (alerted by the merchant's loss, see `sandboxEncounter.ts`),
 * free-roam observation camera and test torpedoes.
 */
export const TRAINING_SCENARIO: Scenario = Object.freeze({
  id: 'training-m1',
  aviation: PATROL_AIR,
  initialLighting: 'night',
  // Player-facing text follows the active language (read when a patrol is built).
  get title(): string {
    return t('scenario.training.title');
  },
  get summary(): string {
    return t('scenario.training.summary');
  },
  initialSubmarine: Object.freeze({
    positionM: Object.freeze({ x: 0, z: 0 }),
    headingDeg: 90,
    speedMps: 0,
    depthM: DEFAULT_SUBMARINE_CONFIG.dive.surfacedDraughtM,
    targetHeadingDeg: 90,
    targetSpeedMps: 0,
    targetDepthM: 0,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED',
    torpedoDoorProgress: 0,
    torpedoesRemaining: DEFAULT_SUBMARINE_CONFIG.initialTorpedoes,
    sternTorpedoesRemaining: DEFAULT_SUBMARINE_CONFIG.initialSternTorpedoes,
    torpedoCooldownS: 0,
    dive: createDiveDynamics(
      DEFAULT_SUBMARINE_CONFIG.dive.surfacedDraughtM,
      DEFAULT_SUBMARINE_CONFIG.dive,
    ),
  }),
  initialShips: Object.freeze([
    createMerchantShip({
      id: SANDBOX_MERCHANT_ID,
      name: 'SS Northwood',
      positionM: { x: 380, z: 0 },
      headingDeg: 18,
      speedMps: 0,
      maxHits: 2,
    }),
    createSandboxEncounterDestroyer(),
  ]),
  bathymetry: DEFAULT_BATHYMETRY_CONFIG,
  // Autonomous naval perception active during patrol (bounded, non-omniscient).
  perception: Object.freeze({
    enabled: true,
    lightingPreset: 'overcast',
    visibilityFactor: 0.82,
  }),
  encounters: Object.freeze([createSandboxEncounterDefinition()]),
});
