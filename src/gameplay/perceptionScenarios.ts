import { DEFAULT_BATHYMETRY_CONFIG } from '../simulation/bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../simulation/config.ts';
import { createDiveDynamics } from '../simulation/diving.ts';
import { createGClassDestroyer } from '../simulation/ships.ts';
import type { PerceptionDifficultyId } from '../simulation/vesselPerception.ts';
import type { Scenario } from './trainingScenario.ts';

/**
 * Deterministic gameplay test scenarios for validating and inspecting the abstract
 * enemy perception system across surfaced, periscope, deep-silent and noisy evasion cases.
 */

export const PERCEPTION_SCENARIO_IDS = [
  'surfacedApproach',
  'periscopeStealth',
  'deepSilentEvasion',
  'noisySprintBreak',
] as const;
export type PerceptionScenarioId = (typeof PERCEPTION_SCENARIO_IDS)[number];

export interface PerceptionScenarioMeta {
  readonly id: PerceptionScenarioId;
  readonly label: string;
  readonly description: string;
}

export const PERCEPTION_SCENARIO_LIST: readonly PerceptionScenarioMeta[] = Object.freeze([
  Object.freeze({
    id: 'surfacedApproach',
    label: 'Surfaced Approach (Visual)',
    description:
      'Surfaced U-boat crossing ahead at 620 m: gradual visual detection -> ALERT -> ENCOUNTER.',
  }),
  Object.freeze({
    id: 'periscopeStealth',
    label: 'Periscope Stealth (13 m)',
    description:
      'Submerged at 13 m with raised periscope creeping slowly: faint visual tension, breakable by lowering mast or diving.',
  }),
  Object.freeze({
    id: 'deepSilentEvasion',
    label: 'Deep Silent Evasion (65 m)',
    description:
      'Deep at 65 m at dead-slow creep while escort passes 320 m away: proves non-omniscient fairness.',
  }),
  Object.freeze({
    id: 'noisySprintBreak',
    label: 'Noisy Sprint & Break Contact',
    description:
      'Submerged fast sprint draws acoustic alert; cutting speed and diving breaks contact into SEARCH -> PATROL.',
  }),
]);

export function isPerceptionScenarioId(value: string): value is PerceptionScenarioId {
  return (PERCEPTION_SCENARIO_IDS as readonly string[]).includes(value);
}

export interface CreatePerceptionScenarioOptions {
  readonly difficulty?: PerceptionDifficultyId;
  readonly visibilityFactor?: number;
  readonly seed?: number;
}

/** Builds a deterministic scenario for automated testing and `?destroyer` sandbox inspection. */
export function createPerceptionScenario(
  id: PerceptionScenarioId,
  options: CreatePerceptionScenarioOptions = {},
): Scenario {
  const cfg = DEFAULT_SUBMARINE_CONFIG;
  const difficulty = options.difficulty ?? 'standard';
  const visibilityFactor = options.visibilityFactor ?? 0.9;
  const seed = options.seed ?? 1941;

  const baseSub = {
    positionM: { x: 0, z: 0 },
    headingDeg: 90,
    speedMps: 0,
    depthM: cfg.dive.surfacedDraughtM,
    targetHeadingDeg: 90,
    targetSpeedMps: 0,
    targetDepthM: 0,
    periscopeRaised: false,
    periscopeExtension: 0,
    torpedoDoorState: 'CLOSED' as const,
    torpedoDoorProgress: 0,
    torpedoesRemaining: cfg.initialTorpedoes,
    sternTorpedoesRemaining: cfg.initialSternTorpedoes,
    torpedoCooldownS: 0,
  };

  switch (id) {
    case 'surfacedApproach': {
      return {
        id: 'dev-perception-surfaced',
        title: 'Perception Test — Surfaced Approach (Dev)',
        summary: 'Surfaced U-boat at 620 m from patrolling HMS Griffin (H31).',
        initialSubmarine: {
          ...baseSub,
          speedMps: 4.5,
          targetSpeedMps: 4.5,
          dive: createDiveDynamics(cfg.dive.surfacedDraughtM, cfg.dive),
        },
        initialShips: [
          createGClassDestroyer({
            id: 'destroyer-1',
            positionM: { x: 620, z: -120 },
            headingDeg: 0,
            speedMps: 7.2,
            waypoints: [
              { x: 620, z: 320, speedMps: 7.2 },
              { x: 960, z: 320, speedMps: 7.2 },
              { x: 960, z: -320, speedMps: 7.2 },
              { x: 620, z: -320, speedMps: 7.2 },
            ],
            loopPatrol: true,
          }),
        ],
        bathymetry: DEFAULT_BATHYMETRY_CONFIG,
        perception: { enabled: true, difficulty, visibilityFactor, seed },
      };
    }

    case 'periscopeStealth': {
      const depthM = 13;
      return {
        id: 'dev-perception-periscope',
        title: 'Perception Test — Periscope Stealth (Dev)',
        summary: 'Periscope depth (13 m), mast raised, slow creep at 420 m range.',
        initialSubmarine: {
          ...baseSub,
          depthM,
          targetDepthM: depthM,
          speedMps: 1.8,
          targetSpeedMps: 1.8,
          periscopeRaised: true,
          periscopeExtension: 1,
          dive: createDiveDynamics(depthM, cfg.dive),
        },
        initialShips: [
          createGClassDestroyer({
            id: 'destroyer-1',
            positionM: { x: 420, z: -220 },
            headingDeg: 0,
            speedMps: 6.5,
            waypoints: [
              { x: 420, z: 260, speedMps: 6.5 },
              { x: 760, z: 260, speedMps: 6.5 },
              { x: 760, z: -260, speedMps: 6.5 },
              { x: 420, z: -260, speedMps: 6.5 },
            ],
            loopPatrol: true,
          }),
        ],
        bathymetry: DEFAULT_BATHYMETRY_CONFIG,
        perception: { enabled: true, difficulty, visibilityFactor, seed },
      };
    }

    case 'deepSilentEvasion': {
      const depthM = 65;
      return {
        id: 'dev-perception-deep-silent',
        title: 'Perception Test — Deep Silent Evasion (Dev)',
        summary: 'Deep at 65 m, silent creep (0.5 m/s) while escort passes 320 m away.',
        initialSubmarine: {
          ...baseSub,
          depthM,
          targetDepthM: depthM,
          speedMps: 0.5,
          targetSpeedMps: 0.5,
          dive: createDiveDynamics(depthM, cfg.dive),
        },
        initialShips: [
          createGClassDestroyer({
            id: 'destroyer-1',
            positionM: { x: 320, z: -260 },
            headingDeg: 0,
            speedMps: 8.5,
            waypoints: [
              { x: 320, z: 320, speedMps: 8.5 },
              { x: 640, z: 320, speedMps: 8.5 },
              { x: 640, z: -320, speedMps: 8.5 },
              { x: 320, z: -320, speedMps: 8.5 },
            ],
            loopPatrol: true,
          }),
        ],
        bathymetry: DEFAULT_BATHYMETRY_CONFIG,
        perception: { enabled: true, difficulty, visibilityFactor, seed },
      };
    }

    case 'noisySprintBreak': {
      const depthM = 24;
      return {
        id: 'dev-perception-noisy-sprint',
        title: 'Perception Test — Noisy Sprint & Break Contact (Dev)',
        summary:
          'Submerged at 24 m running fast (3.9 m/s) 360 m from escort: acoustic alert & break-contact drill.',
        initialSubmarine: {
          ...baseSub,
          depthM,
          targetDepthM: depthM,
          speedMps: 3.9,
          targetSpeedMps: 3.9,
          dive: createDiveDynamics(depthM, cfg.dive),
        },
        initialShips: [
          createGClassDestroyer({
            id: 'destroyer-1',
            positionM: { x: 360, z: -140 },
            headingDeg: 0,
            speedMps: 6.2,
            waypoints: [
              { x: 360, z: 320, speedMps: 6.2 },
              { x: 740, z: 320, speedMps: 6.2 },
              { x: 740, z: -320, speedMps: 6.2 },
              { x: 360, z: -320, speedMps: 6.2 },
            ],
            loopPatrol: true,
          }),
        ],
        bathymetry: DEFAULT_BATHYMETRY_CONFIG,
        perception: { enabled: true, difficulty, visibilityFactor, seed },
      };
    }
  }
}
