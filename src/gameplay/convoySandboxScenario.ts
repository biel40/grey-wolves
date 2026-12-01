import { DEFAULT_BATHYMETRY_CONFIG } from '../simulation/bathymetry.ts';
import {
  DEFAULT_NAVAL_GROUP_CONFIG,
  DEFAULT_SUBMARINE_CONFIG,
  type NavalGroupConfig,
} from '../simulation/config.ts';
import { createDiveDynamics } from '../simulation/diving.ts';
import {
  spawnNavalGroup,
  type GroupMemberSpec,
  type NavalGroupComposition,
} from '../simulation/navalGroups.ts';
import type { PerceptionDifficultyId } from '../simulation/vesselPerception.ts';
import type { Scenario } from './trainingScenario.ts';

/**
 * Development-only Atlantic Convoy & Escort Sandbox (`?convoy`):
 * Three WWII merchant freighters escorted by two British Royal Navy G-class destroyers,
 * built purely through the data-driven `spawnNavalGroup` composition API.
 */

export interface ConvoySandboxOptions {
  readonly difficulty?: PerceptionDifficultyId;
  readonly perceptionEnabled?: boolean;
  readonly visibilityFactor?: number;
  readonly startFormed?: boolean;
  readonly wreckRetentionS?: number;
  /** Optional override for custom convoy compositions without editing simulation code. */
  readonly members?: readonly GroupMemberSpec[];
  readonly groupConfig?: NavalGroupConfig;
}

/** Default 3-merchant + 2-destroyer Atlantic convoy composition. */
export const DEFAULT_CONVOY_MEMBERS: readonly GroupMemberSpec[] = Object.freeze([
  Object.freeze({
    id: 'merchant-1',
    name: 'SS Northwood',
    shipClass: 'merchantCargo',
    role: 'merchant',
    slot: Object.freeze({ rightM: 0, forwardM: 120 }),
    maxHits: 2,
    tonnageGrt: 5500,
  }),
  Object.freeze({
    id: 'merchant-2',
    name: 'SS Aldergrove',
    shipClass: 'merchantCargo',
    role: 'merchant',
    slot: Object.freeze({ rightM: 280, forwardM: -140 }),
    maxHits: 2,
    tonnageGrt: 5200,
  }),
  Object.freeze({
    id: 'merchant-3',
    name: 'SS Westmere',
    shipClass: 'merchantCargo',
    role: 'merchant',
    slot: Object.freeze({ rightM: -280, forwardM: -140 }),
    maxHits: 2,
    tonnageGrt: 5800,
  }),
  Object.freeze({
    id: 'destroyer-1',
    name: 'HMS Griffin (H31)',
    shipClass: 'gClassDestroyer',
    role: 'escort',
    slot: Object.freeze({ rightM: 480, forwardM: 340 }),
    maxHits: 2,
  }),
  Object.freeze({
    id: 'destroyer-2',
    name: 'HMS Glowworm (H92)',
    shipClass: 'gClassDestroyer',
    role: 'escort',
    slot: Object.freeze({ rightM: -480, forwardM: 260 }),
    maxHits: 2,
  }),
]);

export function createConvoySandboxScenario(options: ConvoySandboxOptions = {}): Scenario {
  const cfg = DEFAULT_SUBMARINE_CONFIG;
  const groupConfig = options.groupConfig ?? DEFAULT_NAVAL_GROUP_CONFIG;
  const composition: NavalGroupComposition = {
    id: 'convoy-hx-14',
    name: 'Convoy HX-14 (3M + 2DD)',
    originM: { x: 950, z: -480 },
    headingDeg: 0,
    cruiseSpeedMps: 4.5,
    startFormed: options.startFormed ?? true,
    route: [
      { x: 950, z: 1200 },
      { x: 2400, z: 1200 },
      { x: 2400, z: -1200 },
      { x: 950, z: -1200 },
    ],
    loop: true,
    members: options.members ?? DEFAULT_CONVOY_MEMBERS,
  };

  const spawned = spawnNavalGroup(composition, groupConfig);
  const startDepthM = 13; // Periscope depth for tactical convoy observation & approach.

  return {
    id: 'dev-convoy-sandbox',
    title: 'Convoy & Escort Sandbox — 3 Merchants + 2 G-Class Destroyers (Dev)',
    summary:
      'Convoy HX-14: 3 cargo ships + 2 Royal Navy G-class destroyers with formation movement, collision avoidance & group alerts.',
    initialSubmarine: {
      positionM: { x: 0, z: 0 },
      headingDeg: 90,
      speedMps: 1.5,
      depthM: startDepthM,
      targetHeadingDeg: 90,
      targetSpeedMps: 1.5,
      targetDepthM: startDepthM,
      periscopeRaised: true,
      periscopeExtension: 1,
      torpedoDoorState: 'CLOSED',
      torpedoDoorProgress: 0,
      torpedoesRemaining: cfg.initialTorpedoes,
      sternTorpedoesRemaining: cfg.initialSternTorpedoes,
      torpedoCooldownS: 0,
      dive: createDiveDynamics(startDepthM, cfg.dive),
    },
    initialShips: spawned.ships,
    initialGroups: [spawned.group],
    groupConfig,
    ...(options.wreckRetentionS !== undefined ? { wreckRetentionS: options.wreckRetentionS } : {}),
    bathymetry: DEFAULT_BATHYMETRY_CONFIG,
    perception: {
      enabled: options.perceptionEnabled ?? true,
      difficulty: options.difficulty ?? 'standard',
      visibilityFactor: options.visibilityFactor ?? 0.85,
      seed: 1941,
    },
  };
}
