import { DEFAULT_BATHYMETRY_CONFIG } from '../simulation/bathymetry.ts';
import { DEFAULT_SUBMARINE_CONFIG } from '../simulation/config.ts';
import { createDiveDynamics } from '../simulation/diving.ts';
import { createGClassDestroyer, createTribalClassDestroyer } from '../simulation/ships.ts';
import type { NavalShipState, ShipClass } from '../simulation/types.ts';
import type { VesselAiState, VesselWaypoint } from '../simulation/vesselAi.ts';
import type { PerceptionDifficultyId } from '../simulation/vesselPerception.ts';
import type { Scenario } from './trainingScenario.ts';

export const DESTROYER_ROUTE_PRESET_IDS = [
  'patrolBox',
  'passingRun',
  'wideSweep',
  'stationary',
] as const;
export type DestroyerRoutePresetId = (typeof DESTROYER_ROUTE_PRESET_IDS)[number];

export interface DestroyerRoutePreset {
  readonly id: DestroyerRoutePresetId;
  readonly label: string;
  readonly startPositionM: { readonly x: number; readonly z: number };
  readonly startHeadingDeg: number;
  readonly startSpeedMps: number;
  readonly loop: boolean;
  readonly initialAiState: VesselAiState;
  readonly waypoints: readonly VesselWaypoint[];
}

export const DESTROYER_ROUTE_PRESETS: Readonly<
  Record<DestroyerRoutePresetId, DestroyerRoutePreset>
> = Object.freeze({
  patrolBox: Object.freeze<DestroyerRoutePreset>({
    id: 'patrolBox',
    label: 'Patrol Box (14 kn)',
    startPositionM: Object.freeze({ x: 340, z: -220 }),
    startHeadingDeg: 0,
    startSpeedMps: 7.2,
    loop: true,
    initialAiState: 'PATROL',
    waypoints: Object.freeze([
      Object.freeze({ x: 340, z: 260, speedMps: 7.2 }),
      Object.freeze({ x: 680, z: 260, speedMps: 7.2 }),
      Object.freeze({ x: 680, z: -260, speedMps: 7.2 }),
      Object.freeze({ x: 340, z: -260, speedMps: 7.2 }),
    ]),
  }),
  passingRun: Object.freeze<DestroyerRoutePreset>({
    id: 'passingRun',
    label: 'Broadside Pass (12 kn)',
    startPositionM: Object.freeze({ x: 320, z: -340 }),
    startHeadingDeg: 0,
    startSpeedMps: 6.2,
    loop: true,
    initialAiState: 'PATROL',
    waypoints: Object.freeze([
      Object.freeze({ x: 320, z: 360, speedMps: 6.2 }),
      Object.freeze({ x: 560, z: 360, speedMps: 6.2 }),
      Object.freeze({ x: 560, z: -340, speedMps: 6.2 }),
      Object.freeze({ x: 320, z: -340, speedMps: 6.2 }),
    ]),
  }),
  wideSweep: Object.freeze<DestroyerRoutePreset>({
    id: 'wideSweep',
    label: 'High-Speed Sweep (22 kn)',
    startPositionM: Object.freeze({ x: 380, z: -120 }),
    startHeadingDeg: 25,
    startSpeedMps: 11.3,
    loop: true,
    initialAiState: 'PATROL',
    waypoints: Object.freeze([
      Object.freeze({ x: 520, z: 380, speedMps: 11.3 }),
      Object.freeze({ x: 960, z: 220, speedMps: 11.3 }),
      Object.freeze({ x: 960, z: -260, speedMps: 11.3 }),
      Object.freeze({ x: 420, z: -320, speedMps: 11.3 }),
    ]),
  }),
  stationary: Object.freeze<DestroyerRoutePreset>({
    id: 'stationary',
    label: 'Stationary Inspection (IDLE)',
    startPositionM: Object.freeze({ x: 260, z: 0 }),
    startHeadingDeg: 18,
    startSpeedMps: 0,
    loop: false,
    initialAiState: 'IDLE',
    waypoints: Object.freeze([]),
  }),
});

export function isDestroyerRoutePresetId(value: string): value is DestroyerRoutePresetId {
  return (DESTROYER_ROUTE_PRESET_IDS as readonly string[]).includes(value);
}

export interface DestroyerSandboxOptions {
  readonly preset?: DestroyerRoutePresetId;
  readonly shipClass?: Extract<ShipClass, 'gClassDestroyer' | 'tribalClassDestroyer'>;
  /** When true, spawns both G-class (HMS Griffin) and Tribal-class (HMS Cossack) side by side. */
  readonly compareBothClasses?: boolean;
  readonly waypoints?: readonly VesselWaypoint[];
  readonly loop?: boolean;
  readonly startSpeedMps?: number;
  readonly startHeadingDeg?: number;
  readonly perceptionEnabled?: boolean;
  readonly difficulty?: PerceptionDifficultyId;
}

/** Creates a fresh sandbox destroyer entity (G-class by default, or Tribal-class when selected). */
export function createSandboxDestroyer(options: DestroyerSandboxOptions = {}): NavalShipState {
  const preset = DESTROYER_ROUTE_PRESETS[options.preset ?? 'patrolBox'];
  const waypoints = options.waypoints ?? preset.waypoints;
  const loop = options.loop ?? preset.loop;
  if (options.shipClass === 'tribalClassDestroyer') {
    return createTribalClassDestroyer({
      id: 'tribal-1',
      name: 'HMS Cossack (F03)',
      positionM: preset.startPositionM,
      headingDeg: options.startHeadingDeg ?? preset.startHeadingDeg,
      speedMps: options.startSpeedMps ?? preset.startSpeedMps,
      waypoints,
      loopPatrol: loop,
      initialAiState: waypoints.length > 0 ? 'PATROL' : preset.initialAiState,
    });
  }
  return createGClassDestroyer({
    id: 'destroyer-1',
    name: 'HMS Griffin (H31)',
    positionM: preset.startPositionM,
    headingDeg: options.startHeadingDeg ?? preset.startHeadingDeg,
    speedMps: options.startSpeedMps ?? preset.startSpeedMps,
    waypoints,
    loopPatrol: loop,
    initialAiState: waypoints.length > 0 ? 'PATROL' : preset.initialAiState,
  });
}

/**
 * Development-only enemy naval sandbox (`?destroyer` / `?enemysandbox`):
 * Player Type VIIC submarine, one Royal Navy destroyer (G-class or Tribal-class, or both side by side),
 * configurable patrol waypoints, free-roam camera support and live debug controls.
 */
export function createDestroyerSandboxScenario(options: DestroyerSandboxOptions = {}): Scenario {
  const cfg = DEFAULT_SUBMARINE_CONFIG;
  const presetId = options.preset ?? 'patrolBox';
  const preset = DESTROYER_ROUTE_PRESETS[presetId];
  const initialShips: NavalShipState[] = options.compareBothClasses
    ? [
        createTribalClassDestroyer({
          id: 'tribal-1',
          name: 'HMS Cossack (F03)',
          positionM: { x: 185, z: -20 },
          headingDeg: 0,
          speedMps: options.startSpeedMps ?? 0,
          waypoints: [],
          loopPatrol: false,
          initialAiState: 'IDLE',
        }),
        createGClassDestroyer({
          id: 'destroyer-1',
          name: 'HMS Griffin (H31)',
          positionM: { x: 255, z: -20 },
          headingDeg: 0,
          speedMps: options.startSpeedMps ?? 0,
          waypoints: [],
          loopPatrol: false,
          initialAiState: 'IDLE',
        }),
      ]
    : [createSandboxDestroyer(options)];
  const label = options.compareBothClasses
    ? 'HMS Cossack (F03) & HMS Griffin (H31)'
    : options.shipClass === 'tribalClassDestroyer'
      ? 'HMS Cossack (F03)'
      : 'HMS Griffin (H31)';
  return {
    id: 'dev-destroyer-sandbox',
    title: options.compareBothClasses
      ? 'Enemy Naval Sandbox — G-Class vs Tribal-Class (Dev)'
      : options.shipClass === 'tribalClassDestroyer'
        ? 'Enemy Naval Sandbox — Tribal-Class Destroyer (Dev)'
        : 'Enemy Naval Sandbox — G-Class Destroyer (Dev)',
    summary: `${label} · Route: ${preset.label} · Free Roam (C) & torpedoes active.`,
    initialSubmarine: {
      positionM: { x: 0, z: 0 },
      headingDeg: 90,
      speedMps: 0,
      depthM: cfg.dive.surfacedDraughtM,
      targetHeadingDeg: 90,
      targetSpeedMps: 0,
      targetDepthM: 0,
      periscopeRaised: false,
      periscopeExtension: 0,
      torpedoDoorState: 'CLOSED',
      torpedoDoorProgress: 0,
      torpedoesRemaining: cfg.initialTorpedoes,
      sternTorpedoesRemaining: cfg.initialSternTorpedoes,
      torpedoCooldownS: 0,
      dive: createDiveDynamics(cfg.dive.surfacedDraughtM, cfg.dive),
    },
    initialShips,
    bathymetry: DEFAULT_BATHYMETRY_CONFIG,
    perception: {
      enabled: options.perceptionEnabled ?? true,
      difficulty: options.difficulty ?? 'standard',
      visibilityFactor: 0.85,
      seed: 1941,
    },
  };
}
