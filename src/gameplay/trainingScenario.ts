import { t } from '../i18n/index.ts';
import { DEFAULT_BATHYMETRY_CONFIG, type BathymetryConfig } from '../simulation/bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../simulation/config.ts';
import { createDiveDynamics } from '../simulation/diving.ts';
import { createMerchantShip } from '../simulation/ships.ts';
import type { NavalShipState, SubmarineState } from '../simulation/types.ts';

/** Data describing a playable scenario. Missions/AI arrive in later milestones. */
export interface Scenario {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly initialSubmarine: SubmarineState;
  readonly initialShips: readonly NavalShipState[];
  /** Bathymetry preset & seed for this patrol area (default: deep North Atlantic). */
  readonly bathymetry?: BathymetryConfig;
  /** Optional vessel hull-resistance seed (default: deterministic per-session seed). */
  readonly vesselSeed?: number;
}

/**
 * Naval testing sandbox in a fictional stretch of the North Atlantic:
 * Type VIIC submarine, static merchant cargo target off the bow, free-roam
 * observation camera and test torpedoes.
 */
export const TRAINING_SCENARIO: Scenario = Object.freeze({
  id: 'training-m1',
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
      id: 'merchant-1',
      name: 'SS Northwood',
      positionM: { x: 380, z: 0 },
      headingDeg: 18,
      speedMps: 0,
      maxHits: 2,
    }),
  ]),
  bathymetry: DEFAULT_BATHYMETRY_CONFIG,
});
